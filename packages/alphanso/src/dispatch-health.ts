/** Session-only transport admission policy. This is neither an execution/egress grant nor a
 * reconciliation record: an unknown external outcome must retain its independent journal claim.
 * Callers own and serialize replacement of the returned state; no storage, timers or retries exist here.
 */
export const DISPATCH_FAILURE_THRESHOLD = 3;
export const DISPATCH_CIRCUIT_OPEN_MS = 30000;
export const MAXIMUM_DISPATCH_HEALTH_ENTRIES = 1024;
export const MAXIMUM_DISPATCH_ATTEMPTS = 16;
const maximumStateBytes = 512 * 1024;
const maximumTimestampMs = Date.parse('9999-12-31T23:59:59.999Z');

export type DispatchHealthAttempt = Readonly<{
  attemptId: string;
  startedUtc: string;
  probe: boolean
}>;
export type DispatchHealthEntry = Readonly<{
  providerFingerprint: string;
  consecutiveFailures: number;
  blockedUntilUtc: string | null;
  activeAttempts: readonly DispatchHealthAttempt[]
}>;
export type DispatchHealthState = Readonly<{
  schemaVersion: 2;
  maximumEntries: number;
  /** Attempts that may run together for one fingerprint while its circuit is closed. An open circuit allows one probe. */
  maximumAttempts: number;
  clockHighWaterUtc: string | null;
  entries: Readonly<Record<string, DispatchHealthEntry>>
}>;
export type DispatchHealthDecision = Readonly<{
  allowed: boolean;
  phase: 'closed' | 'probe-available' | 'open' | 'in-flight' | 'clock-rollback' | 'capacity';
  retryAfterMs: number | null;
  reason: string
}>;
export type DispatchAttemptInput = Readonly<{
  providerFingerprint: string;
  attemptId: string;
  observedUtc: string
}>;
export type DispatchOutcomeInput = DispatchAttemptInput & Readonly<{
  outcome: 'returned' | 'dispatched-failure' | 'not-dispatched'
}>;

function object(input: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input) || ![Object.prototype, null].includes(Object.getPrototypeOf(input)) ||
    keys.some(key => !Object.hasOwn(input, key)) || Reflect.ownKeys(input).some(key => typeof key !== 'string' || !keys.includes(key) ||
      !Object.hasOwn(Object.getOwnPropertyDescriptor(input, key)!, 'value')))
    throw new Error('Invalid dispatch-health fields');
  return input as Record<string, unknown>;
}

function fingerprint(input: unknown): string {
  if (typeof input !== 'string' || !/^[a-f0-9]{64}$/.test(input))
    throw new Error('Invalid exact provider fingerprint');
  return input;
}

function attemptId(input: unknown): string {
  if (typeof input !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(input) ||
    ['constructor', 'prototype', '__proto__'].includes(input))
    throw new Error('Invalid dispatch attempt identity');
  return input;
}

function timestamp(input: unknown, deadline = false): string {
  if (typeof input !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(input) ||
    !Number.isFinite(Date.parse(input)) || new Date(input).toISOString() !== input ||
    Date.parse(input) > maximumTimestampMs - (deadline ? 0 : DISPATCH_CIRCUIT_OPEN_MS))
    throw new Error('Invalid bounded canonical UTC timestamp');
  return input;
}

function freeze<Value>(input: Value): Value {
  if (input && typeof input === 'object') {
    for (const value of Object.values(input))
      freeze(value);
    Object.freeze(input);
  }
  return input;
}

function limit(input: unknown, maximum = MAXIMUM_DISPATCH_HEALTH_ENTRIES): number {
  if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < 1 || input > maximum)
    throw new Error('Invalid dispatch-health capacity');
  return input;
}

/** Validate detached host-owned state, not evidence that dispatches happened. No old/new schema migration or eviction. */
export function decodeDispatchHealthState(input: unknown): DispatchHealthState {
  const record = object(input, ['schemaVersion', 'maximumEntries', 'maximumAttempts', 'clockHighWaterUtc', 'entries']);
  if (record.schemaVersion !== 2)
    throw new Error('Unsupported dispatch-health schema');
  const maximumEntries = limit(record.maximumEntries);
  const maximumAttempts = limit(record.maximumAttempts, MAXIMUM_DISPATCH_ATTEMPTS);
  const clockHighWaterUtc = record.clockHighWaterUtc === null ? null : timestamp(record.clockHighWaterUtc);
  const values = record.entries;
  if (!values || typeof values !== 'object' || Array.isArray(values) || ![Object.prototype, null].includes(Object.getPrototypeOf(values)) ||
    Reflect.ownKeys(values).length > maximumEntries)
    throw new Error('Invalid bounded dispatch-health registry');
  const entries: Record<string, DispatchHealthEntry> = {};
  for (const key of Reflect.ownKeys(values)) {
    const identity = fingerprint(key);
    const descriptor = Object.getOwnPropertyDescriptor(values, key)!;
    if (!Object.hasOwn(descriptor, 'value'))
      throw new Error('Dispatch-health getters are not state');
    const entry = object(descriptor.value, ['providerFingerprint', 'consecutiveFailures', 'blockedUntilUtc', 'activeAttempts']);
    if (fingerprint(entry.providerFingerprint) !== identity || typeof entry.consecutiveFailures !== 'number' ||
      !Number.isSafeInteger(entry.consecutiveFailures) || entry.consecutiveFailures < 0 || entry.consecutiveFailures > DISPATCH_FAILURE_THRESHOLD)
      throw new Error('Invalid dispatch failure count or identity');
    const blockedUntilUtc = entry.blockedUntilUtc === null ? null : timestamp(entry.blockedUntilUtc, true);
    if ((entry.consecutiveFailures === DISPATCH_FAILURE_THRESHOLD) !== (blockedUntilUtc !== null) || !clockHighWaterUtc ||
      (blockedUntilUtc !== null && Date.parse(blockedUntilUtc) > Date.parse(clockHighWaterUtc) + DISPATCH_CIRCUIT_OPEN_MS))
      throw new Error('Invalid circuit deadline or clock relationship');
    if (!Array.isArray(entry.activeAttempts) || entry.activeAttempts.length > maximumAttempts + 1)
      throw new Error('Invalid bounded dispatch attempts');
    const activeAttempts = entry.activeAttempts.map((item): DispatchHealthAttempt => {
      const active = object(item, ['attemptId', 'startedUtc', 'probe']);
      // An attempt that began before the circuit opened may still run. Only a probe begins after it.
      if (typeof active.probe !== 'boolean' || active.probe && blockedUntilUtc === null)
        throw new Error('Invalid dispatch probe');
      const startedUtc = timestamp(active.startedUtc);
      if (startedUtc > clockHighWaterUtc || active.probe && startedUtc < blockedUntilUtc!)
        throw new Error('Dispatch attempt precedes its admission');
      return { attemptId: attemptId(active.attemptId), startedUtc, probe: active.probe };
    });
    if (activeAttempts.filter(active => active.probe).length > 1 || activeAttempts.filter(active => !active.probe).length > maximumAttempts ||
      new Set(activeAttempts.map(active => active.attemptId)).size !== activeAttempts.length)
      throw new Error('Invalid bounded dispatch attempts');
    entries[identity] = { providerFingerprint: identity, consecutiveFailures: entry.consecutiveFailures, blockedUntilUtc, activeAttempts };
  }
  const result: DispatchHealthState = { schemaVersion: 2, maximumEntries, maximumAttempts, clockHighWaterUtc, entries };
  if (Buffer.byteLength(JSON.stringify(result)) > maximumStateBytes)
    throw new Error('Dispatch-health state exceeds byte bound');
  return freeze(result);
}

/**
 * A caller may choose a lower cap. Full state refuses a new fingerprint instead of silently dropping failures. Attempts of
 * one fingerprint run one after the other unless the caller allows more together.
 */
export function createDispatchHealthState(maximumEntries = 64, maximumAttempts = 1): DispatchHealthState {
  return decodeDispatchHealthState({ schemaVersion: 2, maximumEntries, maximumAttempts, clockHighWaterUtc: null, entries: {} });
}

function decision(state: DispatchHealthState, identity: string, observedUtc: string): DispatchHealthDecision {
  const current = state.entries[identity];
  const now = Date.parse(observedUtc);
  if (state.clockHighWaterUtc !== null && observedUtc < state.clockHighWaterUtc)
    return {
      allowed: false, phase: 'clock-rollback',
      retryAfterMs: Date.parse(state.clockHighWaterUtc) - now, reason: 'Host clock moved backwards; retain state and wait for its high-water time'
    };
  const attempts = current?.activeAttempts ?? [];
  if (attempts.some(attempt => attempt.probe) || !current?.blockedUntilUtc && attempts.length >= state.maximumAttempts)
    return { allowed: false, phase: 'in-flight', retryAfterMs: null, reason: 'Every caller-owned attempt that may run together is already reserved for this exact fingerprint' };
  if (current?.blockedUntilUtc !== null && current?.blockedUntilUtc !== undefined) {
    const remaining = Date.parse(current.blockedUntilUtc) - now;
    if (remaining > 0)
      return { allowed: false, phase: 'open', retryAfterMs: remaining, reason: 'Three consecutive dispatched failures opened a 30-second transport circuit' };
    return { allowed: true, phase: 'probe-available', retryAfterMs: null, reason: 'Circuit interval elapsed; one explicit attempt may be reserved, without retrying any previous call' };
  }
  if (!current && Object.keys(state.entries).length >= state.maximumEntries)
    return {
      allowed: false, phase: 'capacity', retryAfterMs: null,
      reason: 'Caller-owned health registry is full; no failure history was evicted'
    };
  return { allowed: true, phase: 'closed', retryAfterMs: null, reason: 'Transport circuit permits an explicit attempt; all other host admission remains required' };
}

/** Read-only eligibility, never a reservation, retry, grant, endpoint diagnosis or model-quality judgement. */
export function inspectDispatchHealth(input: DispatchHealthState, providerFingerprint: string, observedUtc: string): DispatchHealthDecision {
  return freeze(decision(decodeDispatchHealthState(input), fingerprint(providerFingerprint), timestamp(observedUtc)));
}

/** Refusal preserves the supplied state. Serialize replacement with other callers before invoking transport.
 * One probe per fingerprint prevents simultaneous trials after an interval. Cancellation before dispatch must finish as not-dispatched.
 */
export function beginDispatchAttempt(input: DispatchHealthState, request: DispatchAttemptInput): Readonly<{
  state: DispatchHealthState;
  decision: DispatchHealthDecision
}> {
  const previous = decodeDispatchHealthState(input);
  const value = object(request, ['providerFingerprint', 'attemptId', 'observedUtc']);
  const identity = fingerprint(value.providerFingerprint);
  const identityOfAttempt = attemptId(value.attemptId);
  const observedUtc = timestamp(value.observedUtc);
  const admission = decision(previous, identity, observedUtc);
  if (!admission.allowed)
    return freeze({ state: previous, decision: admission });
  const entries = { ...previous.entries };
  const current = entries[identity];
  if (current?.activeAttempts.some(attempt => attempt.attemptId === identityOfAttempt))
    throw new Error('Invalid dispatch attempt identity');
  entries[identity] = {
    providerFingerprint: identity, consecutiveFailures: current?.consecutiveFailures ?? 0,
    blockedUntilUtc: current?.blockedUntilUtc ?? null,
    activeAttempts: [...current?.activeAttempts ?? [], { attemptId: identityOfAttempt, startedUtc: observedUtc, probe: admission.phase === 'probe-available' }]
  };
  const clockHighWaterUtc = previous.clockHighWaterUtc === null || observedUtc > previous.clockHighWaterUtc ? observedUtc : previous.clockHighWaterUtc;
  return freeze({ state: decodeDispatchHealthState({ ...previous, clockHighWaterUtc, entries }), decision: admission });
}

/** Finish only the matching reservation. dispatched-failure means an actual attempted transport did not
 * return an accepted result; it does not assert that a remote operation failed or resolve an unknown journal effect.
 * Logical cooldown deadlines use the high-water clock, so a rollback never shortens the waiting interval.
 * A failure that arrives while a probe runs leaves the interval to that probe. An accepted result closes the circuit.
 */
export function finishDispatchAttempt(input: DispatchHealthState, result: DispatchOutcomeInput): DispatchHealthState {
  const previous = decodeDispatchHealthState(input);
  const value = object(result, ['providerFingerprint', 'attemptId', 'observedUtc', 'outcome']);
  const identity = fingerprint(value.providerFingerprint);
  const identityOfAttempt = attemptId(value.attemptId);
  const observedUtc = timestamp(value.observedUtc);
  const current = previous.entries[identity];
  if (!current?.activeAttempts.some(attempt => attempt.attemptId === identityOfAttempt) ||
    typeof value.outcome !== 'string' || !['returned', 'dispatched-failure', 'not-dispatched'].includes(value.outcome))
    throw new Error('Outcome does not match a reserved dispatch attempt');
  const clockHighWaterUtc = previous.clockHighWaterUtc === null || observedUtc > previous.clockHighWaterUtc ? observedUtc : previous.clockHighWaterUtc;
  const consecutiveFailures = value.outcome === 'returned' ? 0 : value.outcome === 'dispatched-failure'
    ? Math.min(DISPATCH_FAILURE_THRESHOLD, current.consecutiveFailures + 1) : current.consecutiveFailures;
  const others = current.activeAttempts.filter(attempt => attempt.attemptId !== identityOfAttempt);
  const blockedUntilUtc = value.outcome === 'returned' ? null : value.outcome === 'dispatched-failure' && consecutiveFailures === DISPATCH_FAILURE_THRESHOLD && !others.some(attempt => attempt.probe)
    ? new Date(Date.parse(clockHighWaterUtc) + DISPATCH_CIRCUIT_OPEN_MS).toISOString() : current.blockedUntilUtc;
  return decodeDispatchHealthState({
    ...previous, clockHighWaterUtc, entries: {
      ...previous.entries,
      [identity]: { providerFingerprint: identity, consecutiveFailures, blockedUntilUtc, activeAttempts: blockedUntilUtc ? others : others.map(attempt => ({ ...attempt, probe: false })) }
    }
  });
}

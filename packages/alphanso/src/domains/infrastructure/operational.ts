/** A bounded observation of the process owning a selected local listener. */
export interface OperationalListener {
  readonly address: '127.0.0.1' | '0.0.0.0';
  readonly executable: string;
  readonly executablePathSha256?: string;
  readonly parent?: {
    readonly executable: string;
    readonly pid: number
  };
  readonly pid: number;
  readonly services?: readonly string[];
  readonly startTime: string;
  readonly startToken?: string;
  readonly workingSetBytes?: number;
}

/** Host and execution context fingerprints are correlation anchors, not authenticated identities. */
export interface OperationalEnvironment {
  readonly fingerprint: string;
  readonly platform: 'linux' | 'win32';
}

/** Discovery contract for local and independently authorized host adapters. */
export interface OperationalListenerAdapter {
  observe(port: number, selectedPid?: number): Promise<OperationalListenerObservation>;
}

/** No discovery result authorizes control of the owning process or its dependencies. */
export type OperationalListenerObservation =
  | {
    readonly environment?: OperationalEnvironment;
    readonly listener: OperationalListener;
    readonly observedAt: string;
    readonly source: string;
    readonly status: 'observed'
  }
  | {
    readonly observedAt: string;
    readonly source: string;
    readonly status: 'unavailable' | 'unsupported'
  };

/** A measurement is comparable only within its declared resource identity. */
export interface OperationalSample {
  readonly identity: string;
  readonly observedAt: string;
  readonly value: number;
}

function sameIdentity(left: OperationalListener, right: OperationalListener): boolean {
  return left.address === right.address && left.pid === right.pid && left.startTime === right.startTime && left.startToken === right.startToken &&
    left.executable === right.executable && left.executablePathSha256 === right.executablePathSha256;
}

/** Require the same listener and process identity in observations bracketing a behavior probe. */
export function reconcileOperationalListener(before: OperationalListenerObservation, after: OperationalListenerObservation) {
  if (before.status !== 'observed' || after.status !== 'observed' || before.source !== after.source ||
    !Number.isFinite(Date.parse(before.observedAt)) || !(Date.parse(before.observedAt) <= Date.parse(after.observedAt))) {
    return { status: before.status === 'unsupported' && after.status === 'unsupported' ? 'unsupported' as const : 'unavailable' as const };
  }
  if (before.environment?.fingerprint !== after.environment?.fingerprint || before.environment?.platform !== after.environment?.platform || !sameIdentity(before.listener, after.listener)) {
    return { status: 'changed' as const };
  }
  return { status: 'consistent' as const, listener: after.listener, observedAt: after.observedAt, source: after.source, environment: after.environment };
}

/** Give a same-pace estimate from comparable observations within a bounded history window. */
export function resourceRunway(prior: OperationalSample | undefined, current: OperationalSample, floor: number) {
  const elapsedMs = prior ? Date.parse(current.observedAt) - Date.parse(prior.observedAt) : NaN;
  if (!prior || prior.identity !== current.identity || !Number.isFinite(elapsedMs) ||
    elapsedMs < 30_000 || elapsedMs > 7 * 86400_000 ||
    ![floor, prior.value, current.value].every(value => Number.isSafeInteger(value) && value >= 0)) {
    return undefined;
  }
  const change = current.value - prior.value;
  const remaining = current.value - floor;
  const hoursToFloor = change < 0 && remaining > 0 ? Number((remaining / -change * elapsedMs / 3600_000).toPrecision(3)) : undefined;
  return { change, elapsedMs, ...(hoursToFloor === undefined ? {} : { hoursToFloor }) };
}

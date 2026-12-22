import { createHash } from 'node:crypto';
import { decodeStore } from './codec.js';
import { providerFingerprint, validateProvider } from './configuration.js';
import { conditionState, sameSnapshot } from './engine.js';
import { rankRoutes } from './routing.js';
import type { EvidenceKind, Provider, RouteRequest, Snapshot, StoreState, TaskPolicy } from './protocol.js';
import type { RouteObservation } from './routing.js';

export const MAXIMUM_OUTCOME_RECORDS = 512;
export const MAXIMUM_OUTCOME_MEMORY_BYTES = 1024 * 1024;
export type OutcomeTaskClass = 'inspection' | 'planning' | 'feature' | 'bug-fix' | 'refactor' | 'review' | 'other';
export type OutcomeCohort = Readonly<{
  taskClass: OutcomeTaskClass;
  policy: TaskPolicy;
  projectSha256: string;
  toolSha256: string;
  analysisTargetSha256: string;
  requiredEvidence: readonly EvidenceKind[]
}>;
type Reference = Readonly<{
  id: string;
  sha256: string
}>;
type TransportState = 'completed' | 'failed' | 'unknown' | 'not-dispatched';
type ProposalState = 'valid' | 'invalid' | 'not-observed';
type HumanState = 'accepted' | 'rejected' | 'pending' | 'not-requested';
type AcceptanceState = 'missing' | 'stale' | 'failed' | 'unknown' | 'passed';
export type OutcomeAcceptance = Readonly<{
  kind: EvidenceKind;
  state: AcceptanceState;
  reference: Reference | null
}>;
export type EngineeringOutcome = Readonly<{
  schemaVersion: 1;
  id: string;
  supersedes: string | null;
  runSha256: string;
  taskSha256: string;
  providerFingerprint: string;
  modelRevisionSha256: string | null;
  cohort: OutcomeCohort;
  snapshotSha256: string;
  prerequisiteSha256: string | null;
  acceptanceBound: boolean;
  observedUtc: string;
  transport: Readonly<{
    state: TransportState;
    reference: Reference | null;
    elapsedMs: number | null
  }>;
  proposal: Readonly<{
    state: ProposalState;
    reference: Reference | null
  }>;
  acceptance: readonly OutcomeAcceptance[];
  human: Readonly<{
    state: HumanState;
    reference: Reference | null
  }>;
  repairs: number | null
}>;
export type OutcomeMemory = Readonly<{
  schemaVersion: 1;
  role: 'host-supplied-references';
  records: readonly EngineeringOutcome[]
}>;
export type CaptureOutcomeInput = {
  id: string;
  supersedes: string | null;
  runSha256: string;
  taskId: string;
  provider: Provider;
  modelRevisionSha256: string | null;
  taskClass: OutcomeTaskClass;
  projectSha256: string;
  observedUtc: string;
  transport: EngineeringOutcome['transport'];
  proposal: EngineeringOutcome['proposal'];
  human: EngineeringOutcome['human'];
  repairs: number | null;
  acceptanceBinding: {
    snapshot: Snapshot;
    prerequisiteSha256?: string
  } | null
};
export type OutcomeFacetCounts = {
  samples: number;
  earlierAttempts: number;
  transport: Record<TransportState, number>;
  proposal: Record<ProposalState, number>;
  human: Record<HumanState, number>;
  acceptance: Record<EvidenceKind, Record<AcceptanceState, number>>;
  recordedAcceptedWithEvidence: number;
  totalRepairs: number;
  unknownRepairSamples: number;
  meanElapsedMs: number | null
};
export type OutcomeSummary = OutcomeFacetCounts & {
  providerFingerprint: string;
  modelRevisionSha256: string | null
};
export type OutcomeQuery = {
  cohort: OutcomeCohort;
  now?: number;
  maximumAgeMs?: number
};
export type OutcomeReplayRequest = OutcomeQuery & {
  providers: Record<string, Provider>;
  route: RouteRequest;
  allowedAdapters: readonly Provider['adapter'][];
  observations?: Record<string, RouteObservation>;
  modelRevisions: Record<string, string | null>;
  minimumSamples?: number
};

const evidenceKinds: EvidenceKind[] = ['compiler', 'tests', 'visual', 'review', 'plan'];
const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function object(value: unknown, required: string[], optional: string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    required.some(key => !Object.hasOwn(value, key)) || Object.keys(value).some(key => ![...required, ...optional].includes(key)))
    throw new Error('Unknown or missing outcome fields');
  return value as Record<string, unknown>;
}

function choice<Value extends string>(value: unknown, choices: readonly Value[]): Value {
  if (typeof value !== 'string' || !choices.includes(value as Value))
    throw new Error('Unsupported outcome value');
  return value as Value;
}

function identity(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/.test(value) || ['constructor', 'prototype', '__proto__'].includes(value))
    throw new Error('Invalid outcome reference identity');
  return value;
}

function sha256(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value))
    throw new Error('Invalid outcome SHA256 reference');
  return value;
}

function count(value: unknown, maximum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > maximum)
    throw new Error('Invalid bounded outcome count');
  return value;
}

function utc(value: unknown): string {
  if (typeof value !== 'string' || value.length !== 24 || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value)
    throw new Error('Outcome observation requires a canonical UTC timestamp');
  return value;
}

function reference(value: unknown): Reference | null {
  if (value === null)
    return null;
  const entry = object(value, ['id', 'sha256']);
  return Object.freeze({ id: identity(entry.id), sha256: sha256(entry.sha256) });
}

function cohort(value: unknown): OutcomeCohort {
  const entry = object(value, ['taskClass', 'policy', 'projectSha256', 'toolSha256', 'analysisTargetSha256', 'requiredEvidence']);
  if (!Array.isArray(entry.requiredEvidence) || !entry.requiredEvidence.length || entry.requiredEvidence.length > evidenceKinds.length)
    throw new Error('Invalid outcome acceptance kinds');
  const requiredEvidence = Array.from(entry.requiredEvidence, value => choice(value, evidenceKinds)).sort();
  if (new Set(requiredEvidence).size !== requiredEvidence.length)
    throw new Error('Duplicate outcome acceptance kind');
  return Object.freeze({
    taskClass: choice(entry.taskClass, ['inspection', 'planning', 'feature', 'bug-fix', 'refactor', 'review', 'other']),
    policy: choice(entry.policy, ['inspect', 'plan', 'implement', 'review']), projectSha256: sha256(entry.projectSha256),
    toolSha256: sha256(entry.toolSha256), analysisTargetSha256: sha256(entry.analysisTargetSha256), requiredEvidence: Object.freeze(requiredEvidence)
  });
}

function decodeOutcome(value: unknown): EngineeringOutcome {
  const entry = object(value, ['schemaVersion', 'id', 'supersedes', 'runSha256', 'taskSha256', 'providerFingerprint', 'modelRevisionSha256', 'cohort',
    'snapshotSha256', 'prerequisiteSha256', 'acceptanceBound', 'observedUtc', 'transport', 'proposal', 'acceptance', 'human', 'repairs']);
  if (entry.schemaVersion !== 1)
    throw new Error('Unsupported outcome version');
  const group = cohort(entry.cohort);
  const transport = object(entry.transport, ['state', 'reference', 'elapsedMs']);
  const transportState = choice(transport.state, ['completed', 'failed', 'unknown', 'not-dispatched']);
  const transportReference = reference(transport.reference);
  if (transportState === 'completed' && !transportReference)
    throw new Error('Completed transport requires its actual receipt');
  if (typeof entry.acceptanceBound !== 'boolean')
    throw new Error('Outcome acceptance binding must be explicit');
  const proposal = object(entry.proposal, ['state', 'reference']);
  const proposalState = choice(proposal.state, ['valid', 'invalid', 'not-observed']);
  const proposalReference = reference(proposal.reference);
  if (proposalState === 'not-observed' ? proposalReference !== null : !proposalReference || transportState !== 'completed')
    throw new Error('Proposal observation requires completed transport and a receipt');
  const human = object(entry.human, ['state', 'reference']);
  const humanState = choice(human.state, ['accepted', 'rejected', 'pending', 'not-requested']);
  const humanReference = reference(human.reference);
  if (['accepted', 'rejected'].includes(humanState) ? !humanReference : humanReference !== null)
    throw new Error('Explicit developer decisions require their own receipt');
  if (!Array.isArray(entry.acceptance) || entry.acceptance.length !== group.requiredEvidence.length)
    throw new Error('Outcome acceptance must cover its exact required kinds');
  const acceptance = Array.from(entry.acceptance, value => {
    const fact = object(value, ['kind', 'state', 'reference']);
    const state = choice(fact.state, ['missing', 'stale', 'failed', 'unknown', 'passed']);
    const evidenceReference = reference(fact.reference);
    if (state === 'missing' ? evidenceReference !== null : evidenceReference === null)
      throw new Error('Observed acceptance requires an actual evidence receipt ID and hash');
    if (!entry.acceptanceBound && !['missing', 'stale'].includes(state))
      throw new Error('Unbound outcomes cannot claim current acceptance');
    return Object.freeze({ kind: choice(fact.kind, evidenceKinds), state, reference: evidenceReference });
  }).sort((left, right) => left.kind.localeCompare(right.kind));
  if (acceptance.some((fact, index) => fact.kind !== group.requiredEvidence[index]))
    throw new Error('Duplicate or unmatched outcome acceptance kind');
  return Object.freeze({
    schemaVersion: 1, id: identity(entry.id), supersedes: entry.supersedes === null ? null : identity(entry.supersedes),
    runSha256: sha256(entry.runSha256), taskSha256: sha256(entry.taskSha256), providerFingerprint: sha256(entry.providerFingerprint),
    modelRevisionSha256: entry.modelRevisionSha256 === null ? null : sha256(entry.modelRevisionSha256), cohort: group,
    snapshotSha256: sha256(entry.snapshotSha256), prerequisiteSha256: entry.prerequisiteSha256 === null ? null : sha256(entry.prerequisiteSha256),
    acceptanceBound: entry.acceptanceBound, observedUtc: utc(entry.observedUtc),
    transport: Object.freeze({ state: transportState, reference: transportReference, elapsedMs: transport.elapsedMs === null ? null : count(transport.elapsedMs, 86400000) }),
    proposal: Object.freeze({ state: proposalState, reference: proposalReference }), acceptance: Object.freeze(acceptance),
    human: Object.freeze({ state: humanState, reference: humanReference }), repairs: entry.repairs === null ? null : count(entry.repairs, 1000)
  });
}
const runIdentity = (record: EngineeringOutcome) => JSON.stringify([record.runSha256, record.taskSha256, record.providerFingerprint, record.modelRevisionSha256]);

/** Structural validation of content-minimized host references, NOT authentication or evidence admission.
 * Imported metrics never become native tool proof, task acceptance, provider billing or effect authority.
 * No eviction, persistence, network, model calls or routing policy changes occur in this module.
 */
export function decodeOutcomeMemory(value: unknown): OutcomeMemory {
  if (typeof value === 'string') {
    if (Buffer.byteLength(value) > MAXIMUM_OUTCOME_MEMORY_BYTES)
      throw new Error('Outcome memory byte bound exceeded');
    value = JSON.parse(value);
  }
  const entry = object(value, ['schemaVersion', 'role', 'records']);
  if (entry.schemaVersion !== 1 || entry.role !== 'host-supplied-references' || !Array.isArray(entry.records) || entry.records.length > MAXIMUM_OUTCOME_RECORDS)
    throw new Error('Unsupported outcome memory or record bound');
  const records: EngineeringOutcome[] = [];
  const byId = new Map<string, EngineeringOutcome>();
  const tips = new Map<string, string>();
  for (const value of Array.from(entry.records)) {
    const record = decodeOutcome(value);
    const key = runIdentity(record);
    if (byId.has(record.id))
      throw new Error('Duplicate outcome record identity');
    const previous = record.supersedes === null ? undefined : byId.get(record.supersedes);
    if (record.supersedes === null ? tips.has(key) : !previous || runIdentity(previous) !== key || tips.get(key) !== previous.id ||
      digest(previous.cohort) !== digest(record.cohort) || previous.snapshotSha256 !== record.snapshotSha256 || previous.prerequisiteSha256 !== record.prerequisiteSha256 ||
      Date.parse(previous.observedUtc) > Date.parse(record.observedUtc))
      throw new Error('Outcome correction must extend the current matching run without changing its cohort or originating snapshot');
    records.push(record);
    byId.set(record.id, record);
    tips.set(key, record.id);
  }
  const result: OutcomeMemory = Object.freeze({ schemaVersion: 1, role: 'host-supplied-references', records: Object.freeze(records) });
  if (Buffer.byteLength(JSON.stringify(result)) > MAXIMUM_OUTCOME_MEMORY_BYTES)
    throw new Error('Outcome memory byte bound exceeded');
  return result;
}

/** Capture core acceptance facts from the actual decoded task store; host transport/proposal/human
 * references remain explicit claims of those adapters. Review-ready/model text never means human acceptance.
 * A null binding records task scope only, without attributing any current acceptance to that run.
 */
export function captureEngineeringOutcome(state: StoreState, input: CaptureOutcomeInput): EngineeringOutcome {
  object(input, ['id', 'supersedes', 'runSha256', 'taskId', 'provider', 'modelRevisionSha256', 'taskClass', 'projectSha256', 'observedUtc', 'transport', 'proposal', 'human', 'repairs', 'acceptanceBinding']);
  const checked = decodeStore(state);
  const task = checked.tasks[identity(input.taskId)];
  if (!task)
    throw new Error('Outcome task is unavailable');
  validateProvider(input.provider);
  let origin = task.snapshot;
  let prerequisiteSha256: string | null = null;
  let acceptanceBound = false;
  if (input.acceptanceBinding !== null) {
    const binding = object(input.acceptanceBinding, ['snapshot'], ['prerequisiteSha256']);
    const snapshot = object(binding.snapshot, ['uri', 'documentVersion', 'sourceSha256', 'toolSha256', 'analysisTarget', 'contextSha256']);
    if (typeof snapshot.uri !== 'string' || !/^(file|untitled):/.test(snapshot.uri) || Buffer.byteLength(snapshot.uri) > 8192 ||
      typeof snapshot.analysisTarget !== 'string' || !snapshot.analysisTarget.trim() || Buffer.byteLength(snapshot.analysisTarget) > 200)
      throw new Error('Invalid originating outcome snapshot');
    origin = {
      uri: snapshot.uri, documentVersion: count(snapshot.documentVersion, Number.MAX_SAFE_INTEGER),
      sourceSha256: sha256(snapshot.sourceSha256), toolSha256: sha256(snapshot.toolSha256), contextSha256: sha256(snapshot.contextSha256), analysisTarget: snapshot.analysisTarget
    };
    prerequisiteSha256 = binding.prerequisiteSha256 === undefined ? null : sha256(binding.prerequisiteSha256);
    acceptanceBound = sameSnapshot(origin, task.snapshot) && prerequisiteSha256 === (task.prerequisiteSha256 ?? null);
  }
  const requiredEvidence = [...task.requiredEvidence].sort();
  const acceptance = requiredEvidence.map(kind => {
    if (input.acceptanceBinding === null)
      return { kind, state: 'missing', reference: null };
    const matching = task.evidence.filter(evidence => evidence.kind === kind && sameSnapshot(evidence.snapshot, task.snapshot)).at(-1);
    const evidence = matching ?? task.evidence.filter(evidence => evidence.kind === kind).at(-1);
    return { kind, state: acceptanceBound ? conditionState(task, kind) : evidence ? 'stale' : 'missing', reference: evidence ? { id: evidence.id, sha256: digest(evidence) } : null };
  });
  return decodeOutcome({
    schemaVersion: 1, id: input.id, supersedes: input.supersedes, runSha256: input.runSha256, taskSha256: digest(task.id),
    providerFingerprint: providerFingerprint(input.provider), modelRevisionSha256: input.modelRevisionSha256,
    cohort: {
      taskClass: input.taskClass, policy: task.policy, projectSha256: input.projectSha256, toolSha256: origin.toolSha256,
      analysisTargetSha256: digest(origin.analysisTarget), requiredEvidence
    }, snapshotSha256: digest(origin), prerequisiteSha256, acceptanceBound, observedUtc: input.observedUtc,
    transport: input.transport, proposal: input.proposal, acceptance, human: input.human, repairs: input.repairs
  });
}

/** Append one immutable observation or correcting event; duplicate exact records are idempotent. */
export function appendEngineeringOutcome(memory: OutcomeMemory, value: EngineeringOutcome): OutcomeMemory {
  const current = decodeOutcomeMemory(memory);
  const record = decodeOutcome(value);
  const duplicate = current.records.find(candidate => candidate.id === record.id);
  if (duplicate) {
    if (JSON.stringify(duplicate) !== JSON.stringify(record))
      throw new Error('Outcome identity reused with changed content');
    return current;
  }
  return decodeOutcomeMemory({ ...current, records: [...current.records, record] });
}

function query(value: OutcomeQuery): {
  cohort: OutcomeCohort;
  now: number;
  maximumAgeMs: number
} {
  const now = value.now ?? Date.now();
  const maximumAgeMs = value.maximumAgeMs ?? 30 * 86400000;
  count(now, 8640000000000000);
  count(maximumAgeMs, 365 * 86400000);
  if (!maximumAgeMs)
    throw new Error('Outcome history window must be positive');
  return { cohort: cohort(value.cohort), now, maximumAgeMs };
}

function selectedRecords(memory: OutcomeMemory, options: ReturnType<typeof query>) {
  const superseded = new Set(memory.records.flatMap(record => record.supersedes === null ? [] : [record.supersedes]));
  const current = memory.records.filter(record => !superseded.has(record.id));
  const exclusions = { cohort: 0, future: 0, expired: 0 };
  const matched = current.filter(record => {
    if (digest(record.cohort) !== digest(options.cohort)) {
      exclusions.cohort++;
      return false;
    }
    const age = options.now - Date.parse(record.observedUtc);
    if (age < 0) {
      exclusions.future++;
      return false;
    }
    if (age > options.maximumAgeMs) {
      exclusions.expired++;
      return false;
    }
    return true;
  });
  return { matched, exclusions, superseded: superseded.size };
}

function latestTasks(records: readonly EngineeringOutcome[]): EngineeringOutcome[] {
  const latest = new Map<string, EngineeringOutcome>();
  for (const record of records) {
    const previous = latest.get(record.taskSha256);
    if (!previous || Date.parse(record.observedUtc) >= Date.parse(previous.observedUtc))
      latest.set(record.taskSha256, record);
  }
  return [...latest.values()];
}

function facets(records: readonly EngineeringOutcome[]): OutcomeFacetCounts {
  const latest = latestTasks(records);
  const acceptance = Object.fromEntries(evidenceKinds.map(kind => [kind, { missing: 0, stale: 0, failed: 0, unknown: 0, passed: 0 }])) as OutcomeFacetCounts['acceptance'];
  const result: OutcomeFacetCounts = {
    samples: latest.length, earlierAttempts: records.length - latest.length,
    transport: { completed: 0, failed: 0, unknown: 0, 'not-dispatched': 0 }, proposal: { valid: 0, invalid: 0, 'not-observed': 0 },
    human: { accepted: 0, rejected: 0, pending: 0, 'not-requested': 0 }, acceptance, recordedAcceptedWithEvidence: 0, totalRepairs: 0, unknownRepairSamples: 0, meanElapsedMs: null
  };
  let elapsed = 0;
  let durations = 0;
  for (const record of latest) {
    result.transport[record.transport.state]++;
    result.proposal[record.proposal.state]++;
    result.human[record.human.state]++;
    for (const fact of record.acceptance)
      result.acceptance[fact.kind][fact.state]++;
    if (record.acceptanceBound && record.transport.state === 'completed' && record.proposal.state === 'valid' && record.human.state === 'accepted' &&
      record.acceptance.every(fact => fact.state === 'passed' && fact.reference !== null))
      result.recordedAcceptedWithEvidence++;
    if (record.repairs === null)
      result.unknownRepairSamples++; else
      result.totalRepairs += record.repairs;
    if (record.transport.elapsedMs !== null) {
      elapsed += record.transport.elapsedMs;
      durations++;
    }
  }
  if (durations)
    result.meanElapsedMs = elapsed / durations;
  return result;
}

/** Descriptive counts only: one latest observation per task/route/revision, never model quality proof. */
export function inspectEngineeringOutcomes(value: OutcomeMemory, options: OutcomeQuery) {
  object(options, ['cohort'], ['now', 'maximumAgeMs']);
  const memory = decodeOutcomeMemory(value);
  const selection = selectedRecords(memory, query(options));
  const grouped = new Map<string, EngineeringOutcome[]>();
  for (const record of selection.matched) {
    const key = JSON.stringify([record.providerFingerprint, record.modelRevisionSha256]);
    grouped.set(key, [...(grouped.get(key) ?? []), record]);
  }
  const summaries: OutcomeSummary[] = [...grouped.values()].map(records => ({
    providerFingerprint: records[0].providerFingerprint,
    modelRevisionSha256: records[0].modelRevisionSha256, ...facets(records)
  }));
  return {
    scope: 'host-supplied-references' as const, records: memory.records.length, superseded: selection.superseded,
    matched: selection.matched.length, unmatched: selection.exclusions, summaries,
    limitation: 'Receipt references are not independently authenticated native evidence. Counts do not admit task evidence or establish model quality.'
  };
}

/** Offline observational replay against unchanged rankRoutes. Descriptor matching is not egress,
 * account or execution admission. No exploration, counterfactual inference or policy replacement.
 */
export function replayEngineeringRoutes(value: OutcomeMemory, request: OutcomeReplayRequest) {
  object(request, ['cohort', 'providers', 'route', 'allowedAdapters', 'modelRevisions'], ['now', 'maximumAgeMs', 'observations', 'minimumSamples']);
  const options = query(request);
  const memory = decodeOutcomeMemory(value);
  const selection = selectedRecords(memory, options);
  const minimumSamples = request.minimumSamples ?? 5;
  if (count(minimumSamples, 100) < 3)
    throw new Error('Offline comparison requires at least three distinct task samples per route');
  const providerEntries = Object.entries(request.providers);
  if (providerEntries.length > 64)
    throw new Error('Replay provider bound exceeded');
  for (const [id, provider] of providerEntries) {
    identity(id);
    if (id !== provider.id)
      throw new Error('Replay provider key does not match its identity');
    validateProvider(provider);
  }
  const route = object(request.route, ['capabilities'], ['reasoning', 'pinnedProvider', 'providerPool', 'routingPreference']);
  if (!Array.isArray(route.capabilities) || !route.capabilities.length || route.capabilities.length > 3 || new Set(route.capabilities).size !== route.capabilities.length)
    throw new Error('Invalid replay capabilities');
  for (const capability of route.capabilities)
    choice(capability, ['text', 'tools', 'image-input']);
  if (route.reasoning !== undefined)
    choice(route.reasoning, ['low', 'medium', 'high']);
  if (route.pinnedProvider !== undefined)
    identity(route.pinnedProvider);
  if (!Array.isArray(request.allowedAdapters) || request.allowedAdapters.length > 8 || new Set(request.allowedAdapters).size !== request.allowedAdapters.length)
    throw new Error('Invalid replay adapter policy');
  for (const adapter of request.allowedAdapters)
    choice(adapter, ['ollama', 'openai-chat-local', 'openai-responses-local', 'openai-responses', 'openai-chat', 'anthropic-messages', 'gemini-generate-content', 'simulator']);
  const revisions = Object.entries(request.modelRevisions);
  if (revisions.length > 64 || revisions.some(([id]) => !Object.hasOwn(request.providers, id)))
    throw new Error('Unmatched replay model revision');
  for (const [id, revision] of revisions) {
    identity(id);
    if (revision !== null)
      sha256(revision);
  }
  const baseline = rankRoutes(request.providers, request.route, { allowedAdapters: request.allowedAdapters, observations: request.observations, now: options.now });
  const matchedIds = new Set<string>();
  const routes = baseline.ranked.map(entry => {
    const fingerprint = providerFingerprint(entry.provider);
    const revision = request.modelRevisions[entry.provider.id] ?? null;
    const matched = selection.matched.filter(record => record.providerFingerprint === fingerprint && record.modelRevisionSha256 === revision);
    for (const record of matched)
      matchedIds.add(record.id);
    const summary = facets(matched);
    return {
      providerId: entry.provider.id, fingerprint, modelRevisionSha256: revision, ...summary,
      sufficientSamples: revision !== null && summary.samples >= minimumSamples
    };
  });
  let comparison: 'no-eligible-routes' | 'one-eligible-route' | 'insufficient-samples' | 'tied' | 'same-descriptive-leader' | 'different-descriptive-leader';
  let descriptiveCandidateId: string | null = null;
  if (!routes.length)
    comparison = 'no-eligible-routes';
  else if (routes.length === 1)
    comparison = 'one-eligible-route';
  else if (routes.some(route => !route.sufficientSamples))
    comparison = 'insufficient-samples';
  else {
    const ranked = [...routes].sort((left, right) => right.recordedAcceptedWithEvidence / right.samples - left.recordedAcceptedWithEvidence / left.samples);
    if (ranked[0].recordedAcceptedWithEvidence * ranked[1].samples === ranked[1].recordedAcceptedWithEvidence * ranked[0].samples)
      comparison = 'tied';
    else {
      descriptiveCandidateId = ranked[0].providerId;
      comparison = descriptiveCandidateId === baseline.selected?.id ? 'same-descriptive-leader' : 'different-descriptive-leader';
    }
  }
  const taskSets = routes.map(route => new Set(selection.matched.filter(record => record.providerFingerprint === route.fingerprint && record.modelRevisionSha256 === route.modelRevisionSha256).map(record => record.taskSha256)));
  const sharedTasks = taskSets.length ? [...taskSets[0]].filter(task => taskSets.every(tasks => tasks.has(task))).length : 0;
  return {
    scope: 'descriptive-offline-only' as const, policyChanged: false as const, selectionBias: true as const, counterfactualOutcomes: 'not-observed' as const,
    baseline: { selectedProviderId: baseline.selected?.id ?? null, rankedProviderIds: baseline.ranked.map(entry => entry.provider.id), rejected: baseline.rejected },
    comparison, descriptiveCandidateId, minimumSamples, routes, sharedTasks, unmatched: { ...selection.exclusions, routeOrRevision: selection.matched.length - matchedIds.size },
    limitations: ['Host receipt references are not independently authenticated tool proof.', 'Historical route selection is biased; different tasks and projects are not controlled experiments.',
      'Unknown model revisions and insufficient distinct tasks cannot establish a descriptive leader.', 'Descriptor capability/adapter matching is not provider entitlement, billing, egress or execution authority.',
      'No automatic ranking replacement or production exploration is authorized by this replay.']
  };
}

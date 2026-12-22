import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, opendir, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { ModelWorkEffect, ModelWorkJournalEntry, ModelWorkOutcome } from './model-work.js';
import type { Snapshot } from './protocol.js';
import { decodeExecutionGrant } from './execution-authority.js';
import type { ExecutionGrant } from './execution-authority.js';
import { decodeTaskIntelligence } from './task-profile.js';
import type { TaskIntelligenceCapture } from './task-profile.js';
import { decodeExecutionIdentity, decodeIdentity } from './identity.js';
import type { ExecutionIdentity } from './identity.js';
import { decodeTaskExecutionContract } from './execution-context.js';
import type { TaskExecutionContract } from './execution-context.js';
import { ModelExecutionScope, projectExecutionSessions, reconnectExecutionSession } from './execution-sessions.js';
import type { ExecutionSessionAttachment, ExecutionSessionProjection } from './execution-sessions.js';

import { ExternalOperationLedger } from './external-operations.js';
import { previewRecoveryClosure, recoveryClosureEntries } from './recovery-closure.js';
import type { ExecutionRecoveryClosure, ExecutionRecoveryClosureReceipt, ExecutionRecoveryClosureRequest } from './recovery-closure.js';
import { processAlive, replaceFile } from './locked-file.js';
import { captureProcessOwner, decodeProcessOwner, observeProcessOwner } from './process-ownership.js';
import type { ProcessOwner } from './process-ownership.js';
import { previewOwnershipRetirement } from './recovery-retirement.js';
import type { ExecutionOwnershipRetirement, ExecutionOwnershipRetirementReceipt, ExecutionOwnershipRetirementRequest } from './recovery-retirement.js';

export type ModelRunMetadata = {
  providerFingerprint: string;
  origin: string;
  maximumIterations: number;
  maximumRepairs: number;
  purpose?: 'task-discussion';
  intelligence?: TaskIntelligenceCapture;
  executionContract?: TaskExecutionContract;
  executionIdentity?: ExecutionIdentity;
  authorityGrant?: ExecutionGrant
};
export type ModelJournalLimits = {
  maximumRuns: number;
  maximumEntries: number;
  maximumRunBytes: number;
  maximumTotalBytes: number
};
export type ModelRunReview = Readonly<{
  schemaVersion: 1;
  reviewId: string;
  actor: 'local-developer';
  decision: 'accepted' | 'rejected';
  reviewedUtc: string;
  runSha256: string;
  binding: Readonly<{
    snapshot: Snapshot;
    prerequisiteSha256?: string;
    planInputSha256?: string;
    basisEffectId: string
  }>
}>;
/** One uncertain effect as the developer reconciled it. The current source hash is what the host
 * observed for the effect's file at reconciliation, or null when it could not be read. */
export type ModelRunReconciledEffect = Readonly<{
  currentSourceSha256: string | null;
  effectId: string;
  kind: ModelWorkEffect['kind'];
}>;
/** An explicit local developer acknowledgement of every uncertain effect of a stopped run.
 * It never resolves the run or turns an unknown outcome into a known one; it only stops the run
 * from blocking new work, which still needs its own native approval. */
export type ModelRunReconciliation = Readonly<{
  actor: 'local-developer';
  effects: readonly ModelRunReconciledEffect[];
  reconciledUtc: string;
  runSha256: string;
  schemaVersion: 1;
}>;
export type ModelRunRecord = {
  schemaVersion: 1;
  runId: string;
  taskId: string;
  metadata: ModelRunMetadata;
  startedUtc: string;
  updatedUtc: string;
  state: 'active' | 'resolved' | 'unresolved';
  outcome?: ModelWorkOutcome;
  entries: ModelWorkJournalEntry[];
  reviews?: ModelRunReview[];
  reconciliation?: ModelRunReconciliation
};
/** Why a run left behind by an ended process cannot be stopped yet. */
export type OrphanBlocker = 'not-active' | 'other-claim' | 'owner-unproven' | 'request-running' | 'retirement-retained' | 'unbound' | 'write-unfinished';

/** What is known about a run whose process ended before recording a stop. Eligible only when nothing it started can still run. */
export type OrphanedRun = Readonly<{
  runId: string;
  taskId: string;
  eligible: boolean;
  blocker: OrphanBlocker | null;
  /** Binds the decision to the exact claim, journal and request records that were inspected. */
  evidenceSha256: string;
}>;
export type ModelJournalInspection = {
  active: {
    runId: string;
    taskId: string
  } | null;
  records: ModelRunRecord[];
  retainedBytes: number
};
type Claim = {
  nonce: string;
  owner?: ProcessOwner;
  runId: string;
  taskId: string
};
const DEFAULT_LIMITS: ModelJournalLimits = { maximumRuns: 32, maximumEntries: 512, maximumRunBytes: 1024 * 1024, maximumTotalBytes: 8 * 1024 * 1024 };
const outcomes: ModelWorkOutcome[] = ['review-ready', 'paused', 'cancelled', 'blocked', 'limit', 'unknown', 'failed'];
const identifier = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(value) && !['constructor', 'prototype', '__proto__', 'active'].includes(value);
const sha256 = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const missing = (error: unknown): boolean => error instanceof Error && 'code' in error && error.code === 'ENOENT';
const serialize = (value: unknown): string => JSON.stringify(value, null, 2) + '\n';
const equal = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);
const maximumReviews = 8;
const claimNonce = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
/** Stable original execution identity. Pass a validated retained record; reviews never replace execution facts. */
export function modelRunIdentity(record: ModelRunRecord): string {
  const { reviews, reconciliation, ...execution } = record;
  return createHash('sha256').update(JSON.stringify(execution)).digest('hex');
}

function exactObject(input: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  const value = object(input);
  if (![Object.prototype, null].includes(Object.getPrototypeOf(value)) || required.some(key => !Object.hasOwn(value, key)) ||
    Reflect.ownKeys(value).some(key => typeof key !== 'string' || ![...required, ...optional].includes(key) ||
      !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!, 'value')))
    throw new Error('Invalid model review fields');
  return value;
}

function canonicalUtc(input: unknown): string {
  if (typeof input !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(input) ||
    !Number.isFinite(Date.parse(input)) || new Date(input).toISOString() !== input)
    throw new Error('Invalid canonical model review timestamp');
  return input;
}

function reviewText(input: unknown, maximumBytes: number): string {
  if (typeof input !== 'string' || !input.trim() || Buffer.byteLength(input) > maximumBytes ||
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(input))
    throw new Error('Invalid bounded model review text');
  return input;
}

function reviewSnapshot(input: unknown): Snapshot {
  const value = exactObject(input, ['uri', 'documentVersion', 'sourceSha256', 'toolSha256', 'contextSha256', 'analysisTarget']);
  const uri = reviewText(value.uri, 8192);
  const analysisTarget = reviewText(value.analysisTarget, 200);
  if (!/^(file|untitled):/.test(uri) || typeof value.documentVersion !== 'number' || !Number.isSafeInteger(value.documentVersion) || value.documentVersion < 0 ||
    !sha256(value.sourceSha256) || !sha256(value.toolSha256) || !sha256(value.contextSha256))
    throw new Error('Invalid model review snapshot');
  return { uri, documentVersion: value.documentVersion, sourceSha256: value.sourceSha256, toolSha256: value.toolSha256, contextSha256: value.contextSha256, analysisTarget };
}

function freeze<Value>(input: Value): Value {
  if (input && typeof input === 'object') {
    for (const value of Object.values(input))
      freeze(value);
    Object.freeze(input);
  }
  return input;
}

function decodeReview(input: unknown): ModelRunReview {
  const value = exactObject(input, ['schemaVersion', 'reviewId', 'actor', 'decision', 'reviewedUtc', 'runSha256', 'binding']);
  const binding = exactObject(value.binding, ['snapshot', 'basisEffectId'], ['prerequisiteSha256', 'planInputSha256']);
  if (value.schemaVersion !== 1 || !identifier(value.reviewId) || value.actor !== 'local-developer' || (value.decision !== 'accepted' && value.decision !== 'rejected') ||
    !sha256(value.runSha256) || typeof binding.basisEffectId !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(binding.basisEffectId) ||
    (Object.hasOwn(binding, 'prerequisiteSha256') && !sha256(binding.prerequisiteSha256)) ||
    (Object.hasOwn(binding, 'planInputSha256') && !sha256(binding.planInputSha256)))
    throw new Error('Invalid model review identity or decision');
  const prerequisiteSha256 = binding.prerequisiteSha256;
  const planInputSha256 = binding.planInputSha256;
  if ((prerequisiteSha256 !== undefined && !sha256(prerequisiteSha256)) || (planInputSha256 !== undefined && !sha256(planInputSha256)))
    throw new Error('Invalid review binding hashes');
  const result: ModelRunReview = {
    schemaVersion: 1, reviewId: value.reviewId, actor: 'local-developer', decision: value.decision,
    reviewedUtc: canonicalUtc(value.reviewedUtc), runSha256: value.runSha256, binding: {
      snapshot: reviewSnapshot(binding.snapshot), basisEffectId: binding.basisEffectId,
      ...(prerequisiteSha256 !== undefined ? { prerequisiteSha256 } : {}), ...(planInputSha256 !== undefined ? { planInputSha256 } : {})
    }
  };
  if (Buffer.byteLength(JSON.stringify(result)) > 16384)
    throw new Error('Model review exceeds its byte bound');
  return freeze(result);
}

function validateReview(review: ModelRunReview, run: ModelRunRecord): void {
  if (run.metadata.purpose === 'task-discussion')
    throw new Error('Task discussion is not an engineering result for human review');
  if (run.state !== 'resolved' || run.outcome === 'unknown' || pendingEffects(run).size || review.runSha256 !== modelRunIdentity(run) ||
    Date.parse(review.reviewedUtc) < Date.parse(run.updatedUtc))
    throw new Error('Review requires the exact completed resolved run');
  const returned = run.entries.filter(entry => entry.type === 'observed' && entry.outcome === 'returned');
  const verification = returned.filter(entry => entry.effect?.kind === 'verify').at(-1);
  const plan = returned.filter(entry => entry.effect?.kind === 'plan').at(-1);
  const basis = verification ?? plan;
  if (!basis?.effect || review.binding.basisEffectId !== basis.effect.effectId ||
    !equal(review.binding.snapshot, reviewSnapshot(basis.effect.snapshot)) || review.binding.prerequisiteSha256 !== basis.effect.prerequisiteSha256 ||
    (review.binding.planInputSha256 !== undefined && review.binding.planInputSha256 !== plan?.effect?.inputSha256) ||
    (!verification && review.binding.planInputSha256 === undefined) ||
    run.entries.slice(run.entries.indexOf(basis) + 1).some(entry => entry.effect?.kind === 'apply'))
    throw new Error('Model review basis is missing, stale or not a returned verification/plan');
}

/** A run awaits reconciliation while it is not resolved and no developer reconciliation is retained.
 * Reconciliation never resolves the run: its unknown outcomes stay unknown in the evidence. */
export function awaitsReconciliation(run: ModelRunRecord): boolean {
  return run.state !== 'resolved' && !run.reconciliation;
}

/** The effects a stopped run left uncertain, in preparation order, with their kinds. */
export function uncertainEffects(run: ModelRunRecord): {
  effectId: string;
  kind: ModelWorkEffect['kind'];
  uri: string;
  sourceSha256: string
}[] {
  const pending = pendingEffects(run);
  return run.entries.filter(entry => entry.type === 'prepared' && entry.effect && pending.has(entry.effect.effectId))
    .map(entry => ({ effectId: entry.effect!.effectId, kind: entry.effect!.kind, uri: entry.effect!.snapshot.uri, sourceSha256: entry.effect!.snapshot.sourceSha256 }));
}

function decodeReconciliation(input: unknown, run: ModelRunRecord): ModelRunReconciliation {
  const value = exactObject(input, ['schemaVersion', 'actor', 'reconciledUtc', 'runSha256', 'effects']);
  const expected = uncertainEffects(run);
  if (value.schemaVersion !== 1 || value.actor !== 'local-developer' || !sha256(value.runSha256) || value.runSha256 !== modelRunIdentity(run) ||
    run.state !== 'unresolved' || run.entries.at(-1)?.type !== 'stopped' || !Array.isArray(value.effects) || value.effects.length !== expected.length ||
    Reflect.ownKeys(value.effects).length !== value.effects.length + 1)
    throw new Error('Reconciliation requires the exact stopped unresolved run');
  const reconciledUtc = canonicalUtc(value.reconciledUtc);
  if (Date.parse(reconciledUtc) < Date.parse(run.updatedUtc))
    throw new Error('Reconciliation precedes the run it reconciles');
  const retained: unknown[] = value.effects;
  const effects = expected.map((uncertain, index) => {
    const effect = exactObject(retained[index], ['effectId', 'kind', 'currentSourceSha256']);
    if (effect.effectId !== uncertain.effectId || effect.kind !== uncertain.kind ||
      (effect.currentSourceSha256 !== null && !sha256(effect.currentSourceSha256)))
      throw new Error('Reconciliation must name every uncertain effect of the run, in order');
    return Object.freeze({ effectId: uncertain.effectId, kind: uncertain.kind, currentSourceSha256: effect.currentSourceSha256 as string | null });
  });
  return Object.freeze({ schemaVersion: 1, actor: 'local-developer', reconciledUtc, runSha256: value.runSha256, effects: Object.freeze(effects) });
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid journal object');
  return value as Record<string, unknown>;
}

function metadata(input: unknown): ModelRunMetadata {
  const value = object(input);
  const fields = ['providerFingerprint', 'origin', 'maximumIterations', 'maximumRepairs',
    ...(Object.hasOwn(value, 'purpose') ? ['purpose'] : []), ...(Object.hasOwn(value, 'intelligence') ? ['intelligence'] : []),
    ...(Object.hasOwn(value, 'executionIdentity') ? ['executionIdentity'] : []),
    ...(Object.hasOwn(value, 'authorityGrant') ? ['authorityGrant'] : []),
    ...(Object.hasOwn(value, 'executionContract') ? ['executionContract'] : [])].sort();
  if (![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Reflect.ownKeys(value).length !== fields.length ||
    Reflect.ownKeys(value).some(key => typeof key !== 'string' || !fields.includes(key) || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!, 'value')) ||
    Object.keys(value).sort().join(',') !== fields.join(','))
    throw new Error('Invalid bounded model run metadata');
  if (!sha256(value.providerFingerprint) || typeof value.origin !== 'string' ||
    typeof value.maximumIterations !== 'number' || !Number.isSafeInteger(value.maximumIterations) || value.maximumIterations < 1 || value.maximumIterations > 16 ||
    typeof value.maximumRepairs !== 'number' || !Number.isSafeInteger(value.maximumRepairs) || value.maximumRepairs < 0 || value.maximumRepairs > 8 ||
    Object.hasOwn(value, 'purpose') && value.purpose !== 'task-discussion')
    throw new Error('Invalid bounded model run metadata');
  const endpoint = new URL(value.origin);
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.origin !== value.origin)
    throw new Error('Invalid model run origin');
  const executionIdentity = Object.hasOwn(value, 'executionIdentity') ? decodeIdentity(value.executionIdentity) : undefined;
  if (executionIdentity && executionIdentity.kind !== 'execution') {
    throw new Error('Invalid journal execution identity');
  }
  const contract = Object.hasOwn(value, 'executionContract') ? decodeTaskExecutionContract(value.executionContract) : undefined;
  const grant = Object.hasOwn(value, 'authorityGrant') ? decodeExecutionGrant(value.authorityGrant) : undefined;
  if (grant && (!executionIdentity || !contract || !equal(grant.execution, executionIdentity) || grant.contract.sha256 !== contract.sha256 ||
    grant.providerFingerprint !== value.providerFingerprint || grant.origin !== value.origin || grant.maximumRequests !== value.maximumIterations ||
    grant.purpose !== (value.purpose ?? 'engineering'))) {
    throw new Error('Execution grant does not bind this journal metadata');
  }
  return {
    providerFingerprint: value.providerFingerprint, origin: value.origin, maximumIterations: value.maximumIterations, maximumRepairs: value.maximumRepairs,
    ...(value.purpose === 'task-discussion' ? { purpose: 'task-discussion' as const } : {}),
    ...(Object.hasOwn(value, 'intelligence') ? { intelligence: decodeTaskIntelligence(value.intelligence) } : {}),
    ...(contract ? { executionContract: contract } : {}),
    ...(executionIdentity ? { executionIdentity } : {}), ...(grant ? { authorityGrant: grant } : {})
  };
}
const isOutcome = (value: unknown): value is ModelWorkOutcome => typeof value === 'string' && outcomes.some(outcome => outcome === value);
function validateEffect(effect: ModelWorkEffect, run: ModelRunRecord): void {
  if (run.metadata.purpose === 'task-discussion' && effect.kind !== 'infer')
    throw new Error('Task discussion journal permits inference references only');
  const snapshot = effect.snapshot;
  if (effect.runId !== run.runId || effect.taskId !== run.taskId || typeof effect.effectId !== 'string' || effect.effectId.length > 120 ||
    Object.keys(effect).some(key => !['runId', 'taskId', 'effectId', 'kind', 'snapshot', 'prerequisiteSha256', 'inputSha256'].includes(key)) ||
    !['infer', 'plan', 'apply', 'verify'].includes(effect.kind) || !sha256(effect.inputSha256) ||
    !snapshot || typeof snapshot.uri !== 'string' || !/^(file|untitled):/.test(snapshot.uri) || snapshot.uri.length > 8192 ||
    !Number.isSafeInteger(snapshot.documentVersion) || snapshot.documentVersion < 0 ||
    Object.keys(snapshot).some(key => !['uri', 'documentVersion', 'sourceSha256', 'toolSha256', 'analysisTarget', 'contextSha256'].includes(key)) ||
    ![snapshot.sourceSha256, snapshot.toolSha256, snapshot.contextSha256].every(sha256) || typeof snapshot.analysisTarget !== 'string' ||
    !snapshot.analysisTarget || snapshot.analysisTarget.length > 200 || (effect.prerequisiteSha256 !== undefined && !sha256(effect.prerequisiteSha256)))
    throw new Error('Invalid journal effect identity or snapshot');
}

function pendingEffects(run: ModelRunRecord): Set<string> {
  const pending = new Set<string>();
  for (const entry of run.entries) {
    if (entry.type === 'prepared' && entry.effect)
      pending.add(entry.effect.effectId);
    if (entry.type === 'observed' && entry.effect && ['returned', 'not-dispatched'].includes(entry.outcome ?? ''))
      pending.delete(entry.effect.effectId);
  }
  return pending;
}

function validateInferenceFacts(entry: ModelWorkJournalEntry, run: ModelRunRecord): void {
  if (entry.inferenceFacts === undefined)
    return;
  const facts = object(entry.inferenceFacts);
  const required = ['schemaVersion', 'providerFingerprint', 'requestedModel', 'providerReportedModel', 'effectInputSha256',
    'requestSha256', 'responseSha256', 'resultArtifactSha256', 'elapsedMs', 'observedUtc'];
  const validModel = (value: unknown): boolean => typeof value === 'string' && !!value.trim() && Buffer.byteLength(value) <= 200 &&
    !/[\u0000-\u001f\u007f]/u.test(value) && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value);
  if (entry.type !== 'observed' || entry.effect?.kind !== 'infer' || entry.outcome !== 'returned' ||
    required.some(key => !Object.hasOwn(facts, key)) || Object.keys(facts).some(key => ![...required, 'usage'].includes(key)) ||
    facts.schemaVersion !== 1 || !sha256(facts.providerFingerprint) || facts.providerFingerprint !== run.metadata.providerFingerprint ||
    !sha256(facts.effectInputSha256) || facts.effectInputSha256 !== entry.effect.inputSha256 ||
    ![facts.requestSha256, facts.responseSha256, facts.resultArtifactSha256].every(sha256) || facts.resultArtifactSha256 !== entry.artifactSha256 ||
    !validModel(facts.requestedModel) || !validModel(facts.providerReportedModel) ||
    typeof facts.elapsedMs !== 'number' || !Number.isSafeInteger(facts.elapsedMs) || facts.elapsedMs < 0 || facts.elapsedMs > 600000 ||
    typeof facts.observedUtc !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(facts.observedUtc) ||
    !Number.isFinite(Date.parse(facts.observedUtc)) || new Date(facts.observedUtc).toISOString() !== facts.observedUtc)
    throw new Error('Invalid inference facts or effect binding');
  if (Object.hasOwn(facts, 'usage')) {
    const usage = object(facts.usage);
    if (Object.keys(usage).sort().join(',') !== 'inputTokens,outputTokens' ||
      typeof usage.inputTokens !== 'number' || !Number.isSafeInteger(usage.inputTokens) || usage.inputTokens < 0 || usage.inputTokens > 1000000 ||
      typeof usage.outputTokens !== 'number' || !Number.isSafeInteger(usage.outputTokens) || usage.outputTokens < 0 || usage.outputTokens > 8192)
      throw new Error('Invalid bounded inference usage');
  }
  if (Buffer.byteLength(JSON.stringify(facts)) > 2048)
    throw new Error('Inference facts exceed byte bound');
}

function validateEntry(entry: ModelWorkJournalEntry, run: ModelRunRecord): void {
  if (entry.runId !== run.runId || entry.taskId !== run.taskId || !Number.isSafeInteger(entry.sequence) || entry.sequence !== run.entries.length ||
    !['started', 'prepared', 'observed', 'stopped'].includes(entry.type) ||
    Object.keys(entry).some(key => !['runId', 'taskId', 'sequence', 'type', 'effect', 'admissionId', 'outcome', 'artifactSha256', 'reason', 'inferenceFacts'].includes(key)) ||
    (entry.reason !== undefined && (typeof entry.reason !== 'string' || entry.reason.length > 2000)) ||
    (entry.artifactSha256 !== undefined && !sha256(entry.artifactSha256)))
    throw new Error('Invalid journal entry sequence or fields');
  validateInferenceFacts(entry, run);
  if (run.entries.at(-1)?.type === 'stopped')
    throw new Error('Stopped run accepts no further effects');
  if (entry.type === 'started') {
    if (run.entries.length || entry.effect || entry.admissionId || entry.outcome)
      throw new Error('Started must be the first journal entry');
  } else if (!run.entries.length)
    throw new Error('Journal must start before recording effects');
  if (entry.type === 'prepared' || entry.type === 'observed') {
    if (!entry.effect)
      throw new Error('Effect journal entry requires an effect');
    validateEffect(entry.effect, run);
    const previous = run.entries.find(candidate => candidate.type === 'prepared' && candidate.effect?.effectId === entry.effect?.effectId);
    if (entry.type === 'prepared') {
      if (previous || !identifier(entry.admissionId) || entry.outcome !== undefined || entry.artifactSha256 !== undefined ||
        entry.reason !== undefined || pendingEffects(run).size)
        throw new Error('Effect already prepared, admission invalid or another effect unresolved');
    } else if (!previous || !equal(previous.effect, entry.effect) || !pendingEffects(run).has(entry.effect.effectId) ||
      !['returned', 'not-dispatched', 'unknown'].includes(entry.outcome ?? ''))
      throw new Error('Observation must match one unresolved prepared effect');
  } else if (entry.effect || entry.admissionId)
    throw new Error('Non-effect journal entry contains effect fields');
  if (entry.type === 'stopped' && !outcomes.includes(entry.outcome as ModelWorkOutcome))
    throw new Error('Invalid stopped outcome');
}

async function boundedRead(path: string, maximumBytes: number): Promise<string> {
  const handle = await open(path, 'r');
  try {
    if ((await handle.stat()).size > maximumBytes)
      throw new Error('Journal input exceeds storage bound');
    return await handle.readFile('utf8');
  }
  finally {
    await handle.close();
  }
}

/** Portable single-store run authority. Use a dedicated journal directory per Suite task store.
 * Exclusive creation coordinates cooperating local processes. Only explicit process-exit
 * retirement of qualified execution claims is supported; living owners are never superseded.
 * File contents are synchronized before atomic replacement; POSIX directory entries are synchronized too.
 * Windows does not expose portable directory fsync here: no universal power-loss/filesystem guarantee is claimed.
 * Failed candidate writes are preserved; no record, pending file or unknown liability is automatically evicted.
 */
export class ModelRunJournal {
  readonly directory: string;
  readonly limits: ModelJournalLimits;
  private claim?: Claim;
  private active?: ModelRunRecord;
  private readonly scope?: ModelExecutionScope;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(directory: string, limits: Partial<ModelJournalLimits> = {}, scope?: ModelExecutionScope) {
    this.scope = scope;
    this.directory = resolve(directory);
    this.limits = { ...DEFAULT_LIMITS, ...limits };
    if (Object.keys(limits).some(key => !Object.hasOwn(DEFAULT_LIMITS, key)) || !Object.values(this.limits).every(Number.isSafeInteger) || this.limits.maximumRuns < 1 || this.limits.maximumRuns > 128 ||
      this.limits.maximumEntries < 1 || this.limits.maximumEntries > 2048 || this.limits.maximumRunBytes < 1024 || this.limits.maximumRunBytes > 4 * 1024 * 1024 ||
      this.limits.maximumTotalBytes < this.limits.maximumRunBytes || this.limits.maximumTotalBytes > 32 * 1024 * 1024)
      throw new Error('Invalid model journal storage limits');
  }
  private serial<Result>(operation: () => Promise<Result>): Promise<Result> {
    const result = this.tail.then(operation);
    this.tail = result.catch(() => undefined);
    return result;
  }

  private path(runId: string): string {
    if (!identifier(runId))
      throw new Error('Invalid run identity');
    return resolve(this.directory, `${runId}.json`);
  }

  private async inventory(): Promise<{
    runs: number;
    bytes: number
  }> {
    let runs = 0;
    let bytes = 0;
    let count = 0;
    try {
      const directory = await opendir(this.directory);
      for await (const entry of directory) {
        if (++count > this.limits.maximumRuns * 2 + 8 || !entry.isFile())
          throw new Error('Journal directory contains unqualified or excessive entries');
        const handle = await open(resolve(this.directory, entry.name), 'r');
        try {
          bytes += (await handle.stat()).size;
        } finally {
          await handle.close();
        }
        if (entry.name.endsWith('.json'))
          runs++;
        else if (entry.name !== 'active.lock' && !/^[a-f0-9-]+\.pending$/.test(entry.name) &&
          !/^retired-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.claim$/.test(entry.name))
          throw new Error('Unknown journal file preserved; inspection required');
      }
    } catch (error) {
      if (!missing(error))
        throw error;
    }
    return { runs, bytes };
  }

  private async owned(): Promise<Claim> {
    if (!this.claim || !this.active)
      throw new Error('No model run is owned by this journal instance');
    const persisted = JSON.parse(await boundedRead(resolve(this.directory, 'active.lock'), 4096));
    if (!equal(persisted, this.claim))
      throw new Error('Active journal claim changed; refusing mutation');
    if (this.scope) {
      const binding = this.active.metadata.executionIdentity;
      if (!binding) {
        throw new Error('Owned scoped journal run has no execution identity');
      }
      await this.scope.verify(binding);
    }
    return this.claim;
  }

  private async syncDirectory(): Promise<void> {
    if (process.platform === 'win32')
      return;
    const directory = await open(this.directory, 'r');
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }

  private async persist(record: ModelRunRecord, previousBytes: number): Promise<void> {
    const data = serialize(record);
    const bytes = Buffer.byteLength(data);
    const inventory = await this.inventory();
    if (record.entries.length > this.limits.maximumEntries || bytes > this.limits.maximumRunBytes ||
      inventory.bytes - previousBytes + bytes > this.limits.maximumTotalBytes)
      throw new Error('Model journal storage bound reached; no evidence evicted');
    const candidate = resolve(this.directory, `${randomUUID()}.pending`);
    const handle = await open(candidate, 'wx', 0o600);
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await replaceFile(candidate, this.path(record.runId));
    await this.syncDirectory();
  }

  private async recoveryCapture(runId: string, maintenance?: Claim): Promise<{
    history: ModelJournalInspection;
    preview: ExecutionRecoveryClosure;
  }> {
    if (!this.scope || resolve(this.scope.directory, 'model-work') !== this.directory || !identifier(runId)) {
      throw new Error('Recovery closure requires a workspace-bound journal and valid run identity');
    }
    const ledger = new ExternalOperationLedger(this.scope.directory);
    const firstWire = ledger.inspect();
    const firstHistory = await this.inspect();
    const external = ledger.inspect();
    const history = await this.inspect();
    if (!equal(firstWire, external) || !equal(firstHistory, history)) {
      throw new Error('Recovery evidence changed during capture; inspect again');
    }
    if (maintenance) {
      if (!equal(JSON.parse(await boundedRead(resolve(this.directory, 'active.lock'), 4096)), maintenance) ||
        history.active?.runId !== maintenance.runId || history.active.taskId !== maintenance.taskId) {
        throw new Error('Recovery maintenance claim changed; no claim was stolen');
      }
      // Exclude only the maintenance claim we just acquired. It deliberately uses a
      // different run identity so no old supervised operation can adopt it.
      history.active = null;
    }
    // A failed journal candidate may contain additional evidence. Never close across it.
    const directory = await opendir(this.directory);
    for await (const entry of directory) {
      if (entry.name.endsWith('.pending')) {
        throw new Error('Retained pending journal candidate requires separate inspection');
      }
    }
    const workspace = await this.scope.workspace();
    return { history, preview: previewRecoveryClosure(workspace.id, history, external, runId) };
  }

  private async retirementCapture(ownArchive?: string): Promise<{
    claim: Claim;
    claimBytes: string;
    archive: string | null;
    preview: ExecutionOwnershipRetirement;
  }> {
    if (!this.scope || resolve(this.scope.directory, 'model-work') !== this.directory) {
      throw new Error('Ownership retirement requires a workspace-bound journal');
    }
    const path = resolve(this.directory, 'active.lock');
    if (!(await lstat(path)).isFile()) {
      throw new Error('Active claim is not a regular file');
    }
    const claimBytes = await boundedRead(path, 4096);
    const value = object(JSON.parse(claimBytes));
    if (!identifier(value.runId) || !identifier(value.taskId) || typeof value.nonce !== 'string' ||
      Object.keys(value).some(key => !['nonce', 'runId', 'taskId', 'owner'].includes(key))) {
      throw new Error('Unqualified active claim preserved');
    }
    const claim: Claim = {
      nonce: value.nonce, runId: value.runId, taskId: value.taskId,
      ...(Object.hasOwn(value, 'owner') ? { owner: decodeProcessOwner(value.owner) } : {})
    };
    const archive = claimNonce.test(claim.nonce) ? resolve(this.directory, `retired-${claim.nonce}.claim`) : null;
    let retirementRetained = false;
    if (archive && archive !== ownArchive) {
      try {
        await lstat(archive);
        retirementRetained = true;
      } catch (error) {
        if (!missing(error)) {
          throw error;
        }
      }
    }
    const ledger = new ExternalOperationLedger(this.scope.directory);
    const firstWire = ledger.inspect();
    const firstHistory = await this.inspect();
    const external = ledger.inspect();
    const history = await this.inspect();
    const directory = await opendir(this.directory);
    for await (const entry of directory) {
      if (entry.name.endsWith('.pending')) {
        throw new Error('Retained pending journal candidate prevents ownership retirement');
      }
    }
    const workspace = await this.scope.workspace();
    const owner = await observeProcessOwner(claim.owner);
    if (!equal(firstWire, external) || !equal(firstHistory, history) ||
      history.active?.runId !== claim.runId || history.active.taskId !== claim.taskId ||
      await boundedRead(path, 4096) !== claimBytes) {
      throw new Error('Ownership retirement evidence changed during capture');
    }
    return { claim, claimBytes, archive, preview: previewOwnershipRetirement(workspace.id, history, external, claimBytes, owner, !!archive && !!claim.owner, retirementRetained) };
  }

  private async sessionObservation(): Promise<{
    history: ModelJournalInspection;
    projection: ExecutionSessionProjection;
  }> {
    if (!this.scope) {
      throw new Error('Session reattachment requires a workspace-bound model journal');
    }
    const history = await this.inspect();
    const workspace = await this.scope.workspace();
    let localRunId: string | undefined;
    if (this.claim && this.active?.state === 'active') {
      try {
        localRunId = (await this.owned()).runId;
      } catch {
        // Lost/changed claim: never report a different process as locally owned.
      }
    }
    return { history, projection: projectExecutionSessions(workspace.id, history, localRunId) };
  }

  /** Whether any claim exists, even one whose body is not written yet. */
  private async locked(): Promise<boolean> {
    try {
      await lstat(resolve(this.directory, 'active.lock'));
      return true;
    } catch (error) {
      if (missing(error))
        return false;
      throw error;
    }
  }

  begin(input: {
    runId: string;
    taskId: string;
    metadata: ModelRunMetadata;
    /** Host scope: whether an unreconciled run of another objective blocks this one. Without it every
     * unreconciled run blocks. A run of the same objective always blocks. */
    conflicts?: (run: ModelRunRecord) => boolean
  }): Promise<{
    claimed: boolean;
    reason?: string
  }> {
    const runId = input.runId;
    const taskId = input.taskId;
    const conflicts = input.conflicts;
    const blocking = (record: ModelRunRecord): boolean =>
      awaitsReconciliation(record) && (record.taskId === taskId || !conflicts || conflicts(record));
    return this.serial(async () => {
      if (!identifier(runId) || !identifier(taskId))
        throw new Error('Invalid model run or task identity');
      let runMetadata = metadata(input.metadata);
      if (runMetadata.authorityGrant && !this.scope) {
        throw new Error('Execution grant requires a scoped journal');
      }
      if (runMetadata.executionContract && runMetadata.executionContract.taskId !== taskId)
        throw new Error('Execution contract belongs to another task');
      if (runMetadata.executionIdentity) {
        decodeExecutionIdentity(runMetadata.executionIdentity, runId, taskId);
      }
      if (this.claim)
        return { claimed: false, reason: 'This journal already owns a run' };
      await mkdir(this.directory, { recursive: true });
      if (this.scope && runMetadata.executionIdentity && !equal(runMetadata.executionIdentity, await this.scope.expected(runId, taskId)))
        throw new Error('Execution identity belongs to another workspace or conversation');
      const occupied = { claimed: false, reason: 'An existing active lock requires completion or explicit reconciliation; it was not stolen' };
      // The lock may be visible before its writer has published the claim body.
      // Existing claims are never acquired by a reader, even if malformed.
      if (await this.locked())
        return occupied;
      let retained: ModelJournalInspection;
      try {
        retained = await this.inspect();
      } catch (error) {
        // Another process may have taken the lock meanwhile and not finished writing it.
        if (await this.locked())
          return occupied;
        throw error;
      }
      if (retained.active)
        return occupied;
      const held = retained.records.find(blocking);
      if (held)
        return {
          claimed: false, reason: held.taskId === taskId
            ? 'This objective has an earlier run with an uncertain outcome. Reconcile it before starting again; nothing was repeated'
            : 'An earlier run with an uncertain outcome shares files or prerequisites with this objective. Reconcile it first; nothing was repeated'
        };
      const initialInventory = await this.inventory();
      if (initialInventory.runs >= this.limits.maximumRuns)
        throw new Error('Retained model run count reached; no records evicted');
      try {
        await boundedRead(this.path(runId), this.limits.maximumRunBytes);
        throw new Error('Run identity already retained; replay refused');
      }
      catch (error) {
        if (!missing(error))
          throw error;
      }
      const owner = this.scope ? await captureProcessOwner() : undefined;
      let lock;
      try {
        lock = await open(resolve(this.directory, 'active.lock'), 'wx', 0o600);
      }
      catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'EEXIST')
          return { claimed: false, reason: 'An existing active lock requires completion or explicit reconciliation; it was not stolen' };
        throw error;
      }
      const claim: Claim = { nonce: randomUUID(), runId, taskId, ...(owner ? { owner } : {}) };
      try {
        await lock.writeFile(serialize(claim));
        await lock.sync();
      } finally {
        await lock.close();
      }
      await this.syncDirectory();
      // Once a claim exists, every failure leaves it intact for read-only inspection.
      const inventory = await this.inventory();
      if (inventory.runs >= this.limits.maximumRuns)
        throw new Error('Retained model run count reached; no records evicted');
      try {
        await boundedRead(this.path(runId), this.limits.maximumRunBytes);
        throw new Error('Run identity already retained; replay refused');
      }
      catch (error) {
        if (!missing(error))
          throw error;
      }
      if (this.scope) {
        // Recheck after acquisition: another cooperating writer may have completed
        // between the preliminary read and the exclusive claim. A failed binding
        // preserves this claim; it cannot permit an unbound effect.
        const retained = await this.inspect();
        if (retained.records.some(blocking)) {
          throw new Error('Retained nonterminal or unresolved history requires reconciliation');
        }
        const executionIdentity = await this.scope.register(runId, taskId, runMetadata.executionIdentity);
        runMetadata = { ...runMetadata, executionIdentity };
      }
      const now = new Date().toISOString();
      const record: ModelRunRecord = {
        schemaVersion: 1, runId, taskId, metadata: runMetadata,
        startedUtc: now, updatedUtc: now, state: 'active', entries: []
      };
      await this.persist(record, 0);
      this.claim = claim;
      this.active = record;
      return { claimed: true };
    });
  }

  /** Cancel a known, unclaimed run under a new exclusive maintenance claim. Never acquire or
   * delete an existing claim; never convert an unknown effect into a returned or refused one.
   * This is a trusted native API, not an endpoint for model-provided authorization.
   */
  public closeRecoveryRun(input: ExecutionRecoveryClosureRequest): Promise<ExecutionRecoveryClosureReceipt> {
    const value = exactObject(input, ['expectedClosureSha256', 'runId']);
    const { expectedClosureSha256, runId } = value;
    if (!identifier(runId) || !sha256(expectedClosureSha256)) {
      throw new Error('Invalid recovery closure request');
    }
    return this.serial(async () => {
      if (this.claim) {
        throw new Error('This journal already owns a run; recovery refused');
      }
      const initial = (await this.recoveryCapture(runId)).preview;
      if (!initial.eligible || initial.closureSha256 !== expectedClosureSha256) {
        throw new Error('Recovery closure is blocked or its evidence changed');
      }
      const path = resolve(this.directory, 'active.lock');
      const claim: Claim = { nonce: randomUUID(), runId: `recovery-${randomUUID()}`, taskId: initial.plan.taskId };
      let lock;
      try {
        lock = await open(path, 'wx', 0o600);
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
          throw new Error('A competing claim prevents recovery; it was not stolen');
        }
        throw error;
      }
      try {
        await lock.writeFile(serialize(claim));
        await lock.sync();
      } finally {
        await lock.close();
      }
      await this.syncDirectory();
      const assertOwned = async () => {
        if (!equal(JSON.parse(await boundedRead(path, 4096)), claim)) {
          throw new Error('Recovery maintenance claim changed; refusing mutation or release');
        }
      };
      const release = async () => {
        await assertOwned();
        await unlink(path);
        await this.syncDirectory();
      };
      let definite = true;
      try {
        const { history, preview } = await this.recoveryCapture(runId, claim);
        if (!preview.eligible || preview.closureSha256 !== expectedClosureSha256) {
          throw new Error('Recovery closure is blocked or its evidence changed under the maintenance claim');
        }
        const current = history.records.find(record => record.runId === runId)!;
        const next: ModelRunRecord = { ...current, entries: [...current.entries] };
        for (const entry of recoveryClosureEntries(preview, current.entries)) {
          validateEntry(entry, next);
          next.entries.push(entry);
        }
        if (pendingEffects(next).size) {
          throw new Error('Recovery closure cannot discard pending effects');
        }
        next.state = 'resolved';
        next.outcome = 'cancelled';
        next.updatedUtc = new Date(Math.max(Date.now(), Date.parse(current.updatedUtc))).toISOString();
        const previousBytes = Buffer.byteLength(await boundedRead(this.path(runId), this.limits.maximumRunBytes));
        const bytes = Buffer.byteLength(serialize(next));
        const inventory = await this.inventory();
        if (next.entries.length > this.limits.maximumEntries || bytes > this.limits.maximumRunBytes ||
          inventory.bytes - previousBytes + bytes > this.limits.maximumTotalBytes) {
          throw new Error('Recovery closure exceeds journal bounds; no evidence evicted');
        }
        await assertOwned();
        // Any failure from the write or release onward is uncertain. Preserve the claim.
        definite = false;
        await this.persist(next, previousBytes);
        await release();
        return Object.freeze({ schemaVersion: 1, closureSha256: preview.closureSha256, runId, taskId: current.taskId, outcome: 'cancelled' });
      } catch (error) {
        if (definite) {
          await release();
        }
        throw error;
      }
    });
  }

  /** Predict identity for native approval; does not register a run or issue authority. */
  async expectedExecutionIdentity(runId: string, taskId: string): Promise<ExecutionIdentity> {
    if (!this.scope) {
      throw new Error('Execution identity requires a scoped journal');
    }
    return this.scope.expected(runId, taskId);
  }

  /** Confirm the live owned claim and exact durable prepared effect before host dispatch. */
  assertPrepared(effect: ModelWorkEffect, admissionId: string, grant: ExecutionGrant): Promise<void> {
    return this.serial(async () => {
      await this.owned();
      const record = this.active!;
      const persisted = JSON.parse(await boundedRead(this.path(record.runId), this.limits.maximumRunBytes));
      const prepared = record.entries.at(-1);
      if (!equal(persisted, record) || !record.metadata.authorityGrant || !equal(record.metadata.authorityGrant, grant) || prepared?.type !== 'prepared' ||
        prepared.admissionId !== admissionId || !equal(prepared.effect, effect)) {
        throw new Error('Prepared journal effect does not match the execution grant');
      }
    });
  }

  append(entry: ModelWorkJournalEntry): Promise<void> {
    const candidate = structuredClone(entry);
    return this.serial(async () => {
      await this.owned();
      const current = this.active!;
      validateEntry(candidate, current);
      const next: ModelRunRecord = { ...current, updatedUtc: new Date().toISOString(), entries: [...current.entries, candidate] };
      await this.persist(next, Buffer.byteLength(serialize(current)));
      this.active = next;
    });
  }

  end(input: {
    runId: string;
    taskId: string;
    outcome: ModelWorkOutcome
  }): Promise<void> {
    return this.serial(async () => {
      const claim = await this.owned();
      const current = this.active!;
      if (input.runId !== claim.runId || input.taskId !== claim.taskId || !outcomes.includes(input.outcome) ||
        current.entries.at(-1)?.type !== 'stopped' || current.entries.at(-1)?.outcome !== input.outcome)
        throw new Error('Terminal outcome must match the durable stopped entry');
      const unresolved = input.outcome === 'unknown' || pendingEffects(current).size > 0;
      const next: ModelRunRecord = { ...current, state: unresolved ? 'unresolved' : 'resolved', outcome: input.outcome, updatedUtc: new Date().toISOString() };
      await this.persist(next, Buffer.byteLength(serialize(current)));
      this.active = next;
      // The stopped run is durable, so this process no longer acts for it. Release the claim even when
      // an outcome is uncertain: the retained unresolved record blocks its own objective and related
      // ones until it is reconciled, and unrelated safe work may continue.
      await this.owned();
      await unlink(resolve(this.directory, 'active.lock'));
      await this.syncDirectory();
      this.claim = undefined;
      this.active = undefined;
    });
  }
  /** Append an explicit local developer decision, never task acceptance or execution authority.
   * Native hosts must recheck the actual current editor/store binding; this journal only validates retained facts.
   * Unknown outcomes/foreign claims are never reconciled or stolen. A failed uncertain write keeps its claim.
   */
  async review(input: {
    runId: string;
    taskId: string;
    expectedRunSha256: string;
    review: ModelRunReview
  }): Promise<ModelRunRecord> {
    const request = exactObject(input, ['runId', 'taskId', 'expectedRunSha256', 'review']);
    if (!identifier(request.runId) || !identifier(request.taskId) || !sha256(request.expectedRunSha256))
      throw new Error('Invalid model review request identity');
    const runId = request.runId;
    const taskId = request.taskId;
    const expectedRunSha256 = request.expectedRunSha256;
    const candidate = decodeReview(request.review);
    return this.serial(async () => {
      if (this.claim)
        throw new Error('An existing owned model claim prevents review');
      const path = resolve(this.directory, 'active.lock');
      let lock;
      try {
        lock = await open(path, 'wx', 0o600);
      }
      catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'EEXIST')
          throw new Error('An existing active/unknown claim prevents review; it was not stolen');
        throw error;
      }
      const claim: Claim = { nonce: randomUUID(), runId, taskId };
      try {
        await lock.writeFile(serialize(claim));
        await lock.sync();
      } finally {
        await lock.close();
      }
      await this.syncDirectory();
      const assertOwned = async () => {
        if (!equal(JSON.parse(await boundedRead(path, 4096)), claim))
          throw new Error('Review claim changed; refusing mutation or release');
      };
      const release = async () => {
        await assertOwned();
        await unlink(path);
        await this.syncDirectory();
      };
      let definite = false;
      try {
        const history = await this.inspect();
        definite = true;
        if (history.records.some(record => record.taskId === taskId && awaitsReconciliation(record))) {
          throw new Error('Retained nonterminal or unresolved history of this objective prevents review');
        }
        const current = history.records.find(record => record.runId === runId);
        if (!current || current.taskId !== taskId || modelRunIdentity(current) !== expectedRunSha256)
          throw new Error('Model review compare-and-write identity changed');
        validateReview(candidate, current);
        const duplicate = current.reviews?.find(review => review.reviewId === candidate.reviewId);
        if (duplicate) {
          if (!equal(duplicate, candidate))
            throw new Error('Model review identity reused with different content');
          definite = false;
          await release();
          return freeze(structuredClone(current));
        }
        const latest = history.records.filter(record => record.taskId === taskId && record.metadata.purpose !== 'task-discussion').sort((left, right) => {
          for (const key of ['updatedUtc', 'startedUtc', 'runId'] as const) {
            if (left[key] !== right[key])
              return left[key] < right[key] ? -1 : 1;
          }
          return 0;
        }).at(-1);
        if (latest?.runId !== runId)
          throw new Error('A newer task run prevents review of this historical result');
        if ((current.reviews?.length ?? 0) >= maximumReviews)
          throw new Error('Model review count reached; no decisions evicted');
        if (current.reviews?.at(-1) && candidate.reviewedUtc < current.reviews.at(-1)!.reviewedUtc)
          throw new Error('Review timestamp precedes the last retained decision');
        const next: ModelRunRecord = { ...current, reviews: [...(current.reviews ?? []), candidate] };
        const previousBytes = Buffer.byteLength(await boundedRead(this.path(runId), this.limits.maximumRunBytes));
        const bytes = Buffer.byteLength(serialize(next));
        const inventory = await this.inventory();
        if (bytes > this.limits.maximumRunBytes || inventory.bytes - previousBytes + bytes > this.limits.maximumTotalBytes)
          throw new Error('Model review storage bound reached; no decisions evicted');
        await assertOwned();
        definite = false;
        await this.persist(next, previousBytes);
        await release();
        return freeze(structuredClone(next));
      } catch (error) {
        if (definite) {
          definite = false;
          await release();
        }
        throw error;
      }
    });
  }

  private async unfinishedWrite(): Promise<boolean> {
    const directory = await opendir(this.directory);
    for await (const entry of directory)
      if (entry.name.endsWith('.pending'))
        return true;
    return false;
  }

  /** Read the claim of an active run, or undefined when its owner's claim was retired earlier. */
  private async retainedClaim(): Promise<{
    claim: Claim;
    bytes: string
  } | undefined> {
    try {
      const bytes = await boundedRead(resolve(this.directory, 'active.lock'), 4096);
      const value = object(JSON.parse(bytes));
      if (!identifier(value.runId) || !identifier(value.taskId) || typeof value.nonce !== 'string')
        throw new Error('Unqualified active claim preserved');
      return { bytes, claim: { nonce: value.nonce, runId: value.runId, taskId: value.taskId, ...(Object.hasOwn(value, 'owner') ? { owner: decodeProcessOwner(value.owner) } : {}) } };
    } catch (error) {
      if (missing(error))
        return undefined;
      throw error;
    }
  }

  private async orphanCapture(runId: string, maintenance?: Claim): Promise<{
    run: ModelRunRecord;
    held?: {
      claim: Claim;
      bytes: string
    };
    orphan: OrphanedRun
  }> {
    if (!this.scope || resolve(this.scope.directory, 'model-work') !== this.directory || !identifier(runId))
      throw new Error('An ended run can be stopped only in its own workspace journal');
    const history = await this.inspect();
    const run = history.records.find(record => record.runId === runId);
    if (!run)
      throw new Error('That run is not in the journal');
    const retained = await this.retainedClaim();
    const held = maintenance && retained && equal(retained.claim, maintenance) ? undefined : retained;
    const external = new ExternalOperationLedger(this.scope.directory).inspect()
      .filter(record => record.prepared.intent.binding.kind === 'task' && record.prepared.intent.binding.execution.id === runId);
    const archive = held && claimNonce.test(held.claim.nonce) ? resolve(this.directory, `retired-${held.claim.nonce}.claim`) : undefined;
    // A request handed to a separate worker outlives the editor. Its own deadline and its own process must both be over.
    const running = external.some(({ observation, prepared, worker }) => !observation && prepared.handoff &&
      (Date.now() < Date.parse(prepared.handoff.deadlineUtc) || worker?.role === 'worker' && processAlive(worker.pid)));
    const blocker: OrphanBlocker | null = run.state !== 'active' || run.entries.at(-1)?.type === 'stopped' ? 'not-active'
      : run.metadata.executionIdentity?.workspaceId !== (await this.scope.workspace()).id ? 'unbound'
        : held && held.claim.runId !== runId ? 'other-claim'
          : held && (!archive || await observeProcessOwner(held.claim.owner) !== 'exited') ? 'owner-unproven'
            : archive && await lstat(archive).then(() => true, error => {
              if (missing(error))
                return false;
              throw error;
            }) ? 'retirement-retained' : running ? 'request-running' : await this.unfinishedWrite() ? 'write-unfinished' : null;
    const evidenceSha256 = createHash('sha256').update(JSON.stringify(['alphanso.orphaned-run.v1', run, held?.bytes ?? null, external])).digest('hex');
    return { run, held, orphan: Object.freeze({ runId, taskId: run.taskId, eligible: blocker === null, blocker, evidenceSha256 }) };
  }

  /** Inspect a run whose process may have ended without recording a stop. Reads only. */
  inspectOrphanedRun(runId: string): Promise<OrphanedRun> {
    return this.serial(async () => (await this.orphanCapture(runId)).orphan);
  }

  /** Record the missing stop of a run whose process ended. An effect without a known outcome stays unknown, so the run
   * becomes unresolved and still needs the developer's reconciliation. With no such effect it ends as cancelled.
   * A live process is never displaced, nothing is repeated, and changed evidence is refused.
   */
  stopOrphanedRun(input: {
    runId: string;
    evidenceSha256: string
  }): Promise<ModelRunRecord> {
    const { evidenceSha256, runId } = exactObject(input, ['runId', 'evidenceSha256']);
    if (!identifier(runId) || !sha256(evidenceSha256))
      throw new Error('Invalid ended-run request');
    return this.serial(async () => {
      if (this.claim)
        throw new Error('This journal owns a run');
      const { held, orphan, run } = await this.orphanCapture(runId);
      if (!orphan.eligible || orphan.evidenceSha256 !== evidenceSha256)
        throw new Error('The run is still active or its evidence changed. Review it again.');
      const path = resolve(this.directory, 'active.lock');
      if (held) {
        // The archive is created once per claim, so two windows cannot both retire it.
        const handle = await open(resolve(this.directory, `retired-${held.claim.nonce}.claim`), 'wx', 0o600);
        try {
          await handle.writeFile(serialize({ schemaVersion: 1, role: 'prepared-ownership-retirement', retirementSha256: evidenceSha256, claimBytes: held.bytes }));
          await handle.sync();
        } finally {
          await handle.close();
        }
        await this.syncDirectory();
        if (await boundedRead(path, 4096) !== held.bytes)
          throw new Error('The run claim changed; both claims were preserved');
        await unlink(path);
      }
      const claim: Claim = { nonce: randomUUID(), runId: `ended-${randomUUID()}`, taskId: run.taskId };
      const lock = await open(path, 'wx', 0o600);
      try {
        await lock.writeFile(serialize(claim));
        await lock.sync();
      } finally {
        await lock.close();
      }
      await this.syncDirectory();
      const release = async () => {
        if (!equal(JSON.parse(await boundedRead(path, 4096)), claim))
          throw new Error('Maintenance claim changed; refusing release');
        await unlink(path);
        await this.syncDirectory();
      };
      let definite = true;
      try {
        const current = await this.orphanCapture(runId, claim);
        if (!current.orphan.eligible || !equal(current.run, run))
          throw new Error('The run changed while it was being stopped. Review it again.');
        const reason = 'The process of this run ended before it recorded a stop. Added after confirming that it no longer runs.';
        const outcome: ModelWorkOutcome = pendingEffects(run).size ? 'unknown' : 'cancelled';
        const next: ModelRunRecord = { ...run, entries: [...run.entries] };
        if (!next.entries.length)
          next.entries.push({ runId, taskId: run.taskId, sequence: 0, type: 'started', reason });
        next.entries.push({ runId, taskId: run.taskId, sequence: next.entries.length, type: 'stopped', outcome, reason });
        next.state = outcome === 'unknown' ? 'unresolved' : 'resolved';
        next.outcome = outcome;
        next.updatedUtc = new Date(Math.max(Date.now(), Date.parse(run.updatedUtc))).toISOString();
        const previousBytes = Buffer.byteLength(await boundedRead(this.path(runId), this.limits.maximumRunBytes));
        definite = false;
        await this.persist(next, previousBytes);
        await release();
        // Read back what is stored, so its identity is the one a reconciliation will name.
        return freeze((await this.inspect()).records.find(record => record.runId === runId)!);
      } catch (error) {
        if (definite)
          await release();
        throw error;
      }
    });
  }

  /** Record the local developer's reconciliation of a stopped run's uncertain effects under an
   * exclusive maintenance claim. The run stays unresolved and its unknown outcomes stay unknown; the
   * reconciliation only lets new work start, each run still under its own native approval. Nothing is
   * repeated, and no existing claim is stolen. A failed write keeps the maintenance claim for inspection.
   */
  reconcile(input: {
    runId: string;
    taskId: string;
    expectedRunSha256: string;
    reconciliation: unknown
  }): Promise<ModelRunRecord> {
    const request = exactObject(input, ['runId', 'taskId', 'expectedRunSha256', 'reconciliation']);
    if (!identifier(request.runId) || !identifier(request.taskId) || !sha256(request.expectedRunSha256))
      throw new Error('Invalid reconciliation request identity');
    const runId = request.runId;
    const taskId = request.taskId;
    const expectedRunSha256 = request.expectedRunSha256;
    const candidate = structuredClone(request.reconciliation);
    return this.serial(async () => {
      if (this.claim)
        throw new Error('This journal owns a run; reconciliation refused');
      const path = resolve(this.directory, 'active.lock');
      let lock;
      try {
        lock = await open(path, 'wx', 0o600);
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'EEXIST')
          throw new Error('Another run or maintenance claim is active; it was not stolen');
        throw error;
      }
      const claim: Claim = { nonce: randomUUID(), runId: `reconcile-${randomUUID()}`, taskId };
      try {
        await lock.writeFile(serialize(claim));
        await lock.sync();
      } finally {
        await lock.close();
      }
      await this.syncDirectory();
      const release = async () => {
        if (!equal(JSON.parse(await boundedRead(path, 4096)), claim))
          throw new Error('Reconciliation claim changed; refusing release');
        await unlink(path);
        await this.syncDirectory();
      };
      let definite = true;
      try {
        const history = await this.inspect();
        const current = history.records.find(record => record.runId === runId);
        if (!current || current.taskId !== taskId || modelRunIdentity(current) !== expectedRunSha256)
          throw new Error('The run changed since it was shown; review it again');
        if (current.reconciliation)
          throw new Error('This run is already reconciled');
        const next: ModelRunRecord = { ...current, reconciliation: decodeReconciliation(candidate, current) };
        const previousBytes = Buffer.byteLength(await boundedRead(this.path(runId), this.limits.maximumRunBytes));
        const bytes = Buffer.byteLength(serialize(next));
        const inventory = await this.inventory();
        if (bytes > this.limits.maximumRunBytes || inventory.bytes - previousBytes + bytes > this.limits.maximumTotalBytes)
          throw new Error('Reconciliation exceeds journal storage bounds; no evidence evicted');
        definite = false;
        await this.persist(next, previousBytes);
        await release();
        return freeze(structuredClone(next));
      } catch (error) {
        if (definite)
          await release();
        throw error;
      }
    });
  }

  /** Read the exact retained execution claim and local process-exit evidence. No effect or mutation. */
  public inspectOwnershipRetirement(): Promise<ExecutionOwnershipRetirement> {
    return this.serial(async () => (await this.retirementCapture()).preview);
  }

  /** Retire a dead, qualified execution owner under explicit native approval. The exclusive,
   * durable per-nonce archive reserves this retirement once. No live process is displaced.
   * A failed archive/write/release is retained; no automatic repair or replay is authorized.
   */
  public retireExecutionOwnership(input: ExecutionOwnershipRetirementRequest): Promise<ExecutionOwnershipRetirementReceipt> {
    const value = exactObject(input, ['expectedRetirementSha256', 'runId']);
    const { expectedRetirementSha256, runId } = value;
    if (!identifier(runId) || !sha256(expectedRetirementSha256)) {
      throw new Error('Invalid ownership retirement request');
    }
    return this.serial(async () => {
      if (this.claim) {
        throw new Error('This journal already owns a run; retirement refused');
      }
      const { claim, claimBytes, archive, preview } = await this.retirementCapture();
      if (!archive || !preview.eligible || claim.runId !== runId || preview.retirementSha256 !== expectedRetirementSha256) {
        throw new Error('Ownership retirement is blocked or its evidence changed');
      }
      const data = serialize({ schemaVersion: 1, role: 'prepared-ownership-retirement', retirementSha256: expectedRetirementSha256, claimBytes });
      const inventory = await this.inventory();
      if (inventory.bytes + Buffer.byteLength(data) > this.limits.maximumTotalBytes) {
        throw new Error('Ownership retirement exceeds journal storage bound');
      }
      // Atomic no-replace reservation of this exact nonce. A concurrent or interrupted
      // retirement cannot obtain a second reservation, even if its approval is identical.
      const handle = await open(archive, 'wx', 0o600);
      try {
        await handle.writeFile(data);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await this.syncDirectory();
      const checked = await this.retirementCapture(archive);
      if (checked.archive !== archive || checked.claimBytes !== claimBytes || !checked.preview.eligible ||
        checked.preview.retirementSha256 !== expectedRetirementSha256 || await boundedRead(archive, 16384) !== data) {
        throw new Error('Ownership retirement evidence changed after reservation; original claim and archive preserved');
      }
      // The original process is absent in its own runtime realm, and there is no
      // unfinished delegated effect. Only this reservation holder may remove this
      // nonce. New owners cannot acquire active.lock until this one unlink succeeds.
      // Never retry an unlink or remove a different owner's path after publication.
      await unlink(resolve(this.directory, 'active.lock'));
      await this.syncDirectory();
      return Object.freeze({ schemaVersion: 1, runId, taskId: claim.taskId, retirementSha256: expectedRetirementSha256, outcome: 'retired' });
    });
  }

  /** Read-only proposal, not an authority token. The native owner must approve the exact digest. */
  public inspectRecoveryClosure(runId: string): Promise<ExecutionRecoveryClosure> {
    return this.serial(async () => (await this.recoveryCapture(runId)).preview);
  }

  /** Observe retained sessions without acquiring ownership, replaying work or creating storage. */
  public observeSessions(): Promise<ExecutionSessionProjection> {
    return this.serial(async () => (await this.sessionObservation()).projection);
  }

  /** Reattach to an existing execution at a validated retained checkpoint. No effects are authorized. */
  public reconnectSession(runId: string, cursor?: unknown): Promise<ExecutionSessionAttachment> {
    // Detach the client checkpoint before awaiting storage; validation rejects unknown fields.
    // Do not invoke a client-supplied getter while copying it.
    const checkpoint = cursor && typeof cursor === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(cursor))
      ? Object.freeze(Object.create(Object.getPrototypeOf(cursor), Object.getOwnPropertyDescriptors(cursor)))
      : cursor;
    return this.serial(async () => {
      const { history, projection } = await this.sessionObservation();
      return reconnectExecutionSession(projection, history, runId, checkpoint);
    });
  }

  async inspect(runId?: string): Promise<ModelJournalInspection> {
    const inventory = await this.inventory();
    if (this.scope && (inventory.runs > this.limits.maximumRuns || inventory.bytes > this.limits.maximumTotalBytes)) {
      throw new Error('Retained journal exceeds configured storage bounds');
    }
    const records: ModelRunRecord[] = [];
    let active: ModelJournalInspection['active'] = null;
    try {
      const claim = object(JSON.parse(await boundedRead(resolve(this.directory, 'active.lock'), 4096)));
      if (!identifier(claim.runId) || !identifier(claim.taskId) || typeof claim.nonce !== 'string')
        throw new Error('Corrupt active journal claim preserved');
      if (Object.hasOwn(claim, 'owner')) {
        decodeProcessOwner(claim.owner);
      }
      active = { runId: claim.runId, taskId: claim.taskId };
    } catch (error) {
      if (!missing(error))
        throw error;
    }
    let names: string[];
    if (runId !== undefined)
      names = [this.path(runId)];
    else {
      names = [];
      try {
        const directory = await opendir(this.directory);
        for await (const entry of directory)
          if (entry.name.endsWith('.json'))
            names.push(resolve(this.directory, entry.name));
      }
      catch (error) {
        if (!missing(error))
          throw error;
      }
    }
    for (const name of names.sort()) {
      const record = object(JSON.parse(await boundedRead(name, this.limits.maximumRunBytes)));
      if (record.schemaVersion !== 1 || !identifier(record.runId) || !identifier(record.taskId) || !Array.isArray(record.entries) ||
        record.entries.length > this.limits.maximumEntries || (record.state !== 'active' && record.state !== 'resolved' && record.state !== 'unresolved') ||
        (record.outcome !== undefined && !isOutcome(record.outcome)) ||
        typeof record.startedUtc !== 'string' || !Number.isFinite(Date.parse(record.startedUtc)) ||
        typeof record.updatedUtc !== 'string' || !Number.isFinite(Date.parse(record.updatedUtc)) ||
        Object.keys(record).some(key => !['schemaVersion', 'runId', 'taskId', 'metadata', 'startedUtc', 'updatedUtc', 'state', 'outcome', 'entries', 'reviews', 'reconciliation'].includes(key)))
        throw new Error('Corrupt model run preserved');
      const checked: ModelRunRecord = {
        schemaVersion: 1, runId: record.runId, taskId: record.taskId, metadata: metadata(record.metadata),
        startedUtc: record.startedUtc, updatedUtc: record.updatedUtc, state: record.state,
        ...(record.outcome !== undefined ? { outcome: record.outcome } : {}), entries: []
      };
      if (checked.metadata.executionContract && checked.metadata.executionContract.taskId !== checked.taskId)
        throw new Error('Retained execution contract belongs to another task');
      if (name !== this.path(checked.runId)) {
        throw new Error('Retained run identity does not match its journal filename');
      }
      if (checked.metadata.executionIdentity) {
        const binding = decodeExecutionIdentity(checked.metadata.executionIdentity, checked.runId, checked.taskId);
        if (this.scope) {
          await this.scope.verify(binding);
        }
      } else if (this.scope) {
        await this.scope.verifyUnbound(checked.runId);
      }
      for (const entry of record.entries) {
        validateEntry(entry, checked);
        checked.entries.push(entry);
      }
      if (checked.state !== 'active' && (!checked.outcome || !outcomes.includes(checked.outcome) ||
        checked.entries.at(-1)?.type !== 'stopped' || checked.entries.at(-1)?.outcome !== checked.outcome ||
        checked.state === 'resolved' && (checked.outcome === 'unknown' || pendingEffects(checked).size)))
        throw new Error('Corrupt model run terminal state preserved');
      if (Object.hasOwn(record, 'reviews')) {
        const retainedReviews = record.reviews;
        if (checked.state !== 'resolved' || !Array.isArray(retainedReviews) || retainedReviews.length > maximumReviews || Reflect.ownKeys(retainedReviews).length !== retainedReviews.length + 1 ||
          Array.from({ length: retainedReviews.length }, (unused, index) => index).some(index => !Object.hasOwn(retainedReviews, index)))
          throw new Error('Invalid bounded model reviews preserved');
        const reviews: ModelRunReview[] = [];
        for (const input of retainedReviews) {
          const review = decodeReview(input);
          validateReview(review, checked);
          if (reviews.some(previous => previous.reviewId === review.reviewId) || (reviews.at(-1) && review.reviewedUtc < reviews.at(-1)!.reviewedUtc))
            throw new Error('Invalid model review order or identity preserved');
          reviews.push(review);
        }
        checked.reviews = reviews;
      }
      if (Object.hasOwn(record, 'reconciliation')) {
        checked.reconciliation = decodeReconciliation(record.reconciliation, checked);
      }
      records.push(checked);
    }
    return { active, records, retainedBytes: inventory.bytes };
  }
}

/** Use the existing model-work journal inside a host-owned task-store namespace.
 * Opening/observing this handle creates no storage or execution. Legacy journal records remain unbound.
 * All writers of a workspace must use this scoped API; the older unscoped API remains for independent consumers.
 */
export function openWorkspaceModelJournal(taskStoreDirectory: string, limits: Partial<ModelJournalLimits> = {}): ModelRunJournal {
  return new ModelRunJournal(resolve(taskStoreDirectory, 'model-work'), limits, new ModelExecutionScope(taskStoreDirectory));
}

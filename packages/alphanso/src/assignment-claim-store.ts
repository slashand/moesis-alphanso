import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { assignmentClaimRecordName, canonicalAssignmentClaimDirectory, listAssignmentClaimDirectory, publishAssignmentClaimRecord, readAssignmentClaimFile } from './assignment-claim-files.js';
import { assignmentClaimBounds, assignmentClaimCheckpoint, assignmentClaimInput, createAssignmentClaimDescriptor, createAssignmentClaimRecord, createAssignmentOutcomeRecord, decodeAssignmentClaimRecord, encodeAssignmentClaimRecord, isClaimIdentifier, isSha256, normalizeAssignmentClaimLimits, replayAssignmentClaims } from './assignment-claim-format.js';
import type { AssignmentClaimChainRecord, AssignmentClaimCheckpoint, AssignmentClaimLedger, AssignmentClaimRecord, AssignmentClaimStoreLimits, AssignmentOutcomeRecord } from './assignment-claim-format.js';
import type { AssignmentDispatchClaim } from './domains/scheduling/dispatch-claim.js';
import { planParallelAssignments } from './domains/scheduling/index.js';
import type { AssignmentOutcome, AssignmentState, ParallelAssignmentInput, ParallelAssignmentPlan } from './domains/scheduling/index.js';

/** Host-owned effect boundary, invoked at most once and only after its claim is durably published. */
export type AssignmentClaimAdapter = (execution: AssignmentClaimExecution) => AssignmentClaimReport | PromiseLike<AssignmentClaimReport>;
/** `stale-head`: the store moved past the expected head. `contended`: another writer published that sequence first. `outcome-recorded`: a different outcome already exists. */
export type AssignmentClaimConflictReason = 'contended' | 'outcome-recorded' | 'stale-head';

/** One durable claim and its outcome, if one was recorded. A claim with no outcome is unresolved and keeps its scope. */
export type AssignmentClaimDispatch = Readonly<{
  assignmentId: string;
  claimSequence: number;
  claimSha256: string;
  dispatchId: string;
  evidenceSha256: string | null;
  outcome: AssignmentOutcome | null;
  planSha256: string;
  workerId: string;
}>;

/** Exactly what the adapter receives. `dispatchId` is stable for the store's fixed inventory and assignment. */
export type AssignmentClaimExecution = Readonly<{
  assignmentId: string;
  claimSha256: string;
  dispatchId: string;
  planSha256: string;
  realm: string;
  signal: AbortSignal;
  storeId: string;
  workerId: string;
}>;

/** A read-only observation: nothing was claimed. `blocked` still has pending work; `idle` has none. */
export type AssignmentClaimIdle = Readonly<{
  head: AssignmentClaimCheckpoint;
  plan: ParallelAssignmentPlan;
  status: 'blocked' | 'idle';
}>;

/** A well-formed adapter report: exact outcome plus a host-chosen SHA-256 evidence digest. */
export type AssignmentClaimReport = Readonly<{
  evidenceSha256: string;
  outcome: AssignmentOutcome;
}>;
/** Admission from one exact observed head by one worker instance identity (a planner-style identifier). */
export type AssignmentClaimRequest = Readonly<{
  expectedHead: AssignmentClaimCheckpoint;
  workerId: string;
}>;
/** Either a newly published claim with its checkpoint, or a read-only observation when nothing is selectable. */
export type AssignmentClaimResult = AssignmentClaimIdle | Readonly<{
  claim: AssignmentDispatchClaim;
  head: AssignmentClaimCheckpoint;
  status: 'claimed';
}>;

/** Independently retained identity used to reopen a store. The trusted checkpoint must remain in the verified chain. */
export type AssignmentClaimStoreAnchor = Readonly<{
  realm: string;
  storeId: string;
  trusted: AssignmentClaimCheckpoint;
}>;
/** Fixed W01 inventory for the store's lifetime, plus optional bounds within `assignmentClaimBounds`. */
export type AssignmentClaimStoreConfiguration = Readonly<{
  inventory: ParallelAssignmentInput;
  limits?: Partial<AssignmentClaimStoreLimits>;
}>;

/** Current verified observation, distinct from the trusted checkpoint supplied when the store was opened or created. */
export type AssignmentClaimStoreSnapshot = Readonly<{
  dispatches: readonly AssignmentClaimDispatch[];
  head: AssignmentClaimCheckpoint;
  inventorySha256: string;
  limits: AssignmentClaimStoreLimits;
  plan: ParallelAssignmentPlan;
  realm: string;
  retained: readonly string[];
  schemaVersion: 1;
  stagingRemnants: number;
  states: Readonly<Record<string, AssignmentState>>;
  storeId: string;
  trusted: AssignmentClaimCheckpoint;
}>;

export type { AssignmentDispatchClaim } from './domains/scheduling/dispatch-claim.js';
/** The durable outcome of one claim. `already-recorded` is an idempotent inspection of an identical earlier report. */
export type AssignmentOutcomeReceipt = Readonly<{
  claim: AssignmentDispatchClaim;
  evidenceSha256: string;
  head: AssignmentClaimCheckpoint;
  outcome: AssignmentOutcome;
  outcomeSha256: string;
  sequence: number;
  status: 'already-recorded' | 'recorded';
}>;
/** An exact claim receipt and the report to bind to it. */
export type AssignmentOutcomeRequest = Readonly<{
  claim: AssignmentDispatchClaim;
  report: AssignmentClaimReport;
}>;
/** Nothing claimed, a claim with its recorded outcome, or a claim left unresolved and retained. */
export type AssignmentRunReceipt = AssignmentClaimIdle | Readonly<{
  claim: AssignmentDispatchClaim;
  outcome: AssignmentOutcomeReceipt;
  status: 'recorded';
}> | Readonly<{
  claim: AssignmentDispatchClaim;
  reason: AssignmentRunUnresolvedReason;
  status: 'unresolved';
}>;
/** One admission plus the trusted adapter to invoke once if, and only if, a new claim is published. */
export type AssignmentRunRequest = Readonly<{
  adapter: AssignmentClaimAdapter;
  expectedHead: AssignmentClaimCheckpoint;
  signal?: AbortSignal;
  workerId: string;
}>;

/** Every unresolved reason leaves the claim running: it keeps its scope and resources and is never dispatched again. */
export type AssignmentRunUnresolvedReason = 'adapter-rejected' | 'cancelled' | 'invalid-result' | 'outcome-not-recorded';
type VerifiedStore = Readonly<{
  ledger: AssignmentClaimLedger;
  staging: number;
}>;

const claimReceiptFields = Object.freeze(['assignmentId', 'claimSha256', 'dispatchId', 'planSha256', 'realm', 'sequence', 'storeId', 'workerId'] as const);
const maximumOutcomeAttempts = 16;
const outcomes: readonly string[] = Object.freeze(['completed', 'failed', 'unknown']);

function checkpointInput(value: unknown): AssignmentClaimCheckpoint {
  const data = plainFields(value, ['sequence', 'sha256']);
  if (typeof data.sequence !== 'number' || !Number.isSafeInteger(data.sequence) || data.sequence < 0 || !isSha256(data.sha256)) {
    throw new TypeError('Invalid assignment claim checkpoint');
  }

  return Object.freeze({ sequence: data.sequence, sha256: data.sha256 });
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function dispatchClaim(record: AssignmentClaimRecord): AssignmentDispatchClaim {
  return Object.freeze({
    assignmentId: record.assignmentId,
    claimSha256: record.sha256,
    dispatchId: record.dispatchId,
    planSha256: record.planSha256,
    realm: record.realm,
    sequence: record.sequence,
    storeId: record.storeId,
    workerId: record.workerId
  });
}

function outcomeReceipt(status: AssignmentOutcomeReceipt['status'], claim: AssignmentDispatchClaim, record: AssignmentOutcomeRecord, head: AssignmentClaimCheckpoint): AssignmentOutcomeReceipt {
  return Object.freeze({ claim, evidenceSha256: record.evidenceSha256, head, outcome: record.outcome, outcomeSha256: record.sha256, sequence: record.sequence, status });
}

/** Own data properties only, on a plain object, with every required and no unlisted field. Accessors are refused unread. */
function plainFields(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new TypeError('Invalid assignment claim store input');
  }

  const keys = Reflect.ownKeys(value);
  if (!required.every(key => Object.hasOwn(value, key)) || keys.some(key => typeof key !== 'string' || (!required.includes(key) && !optional.includes(key)) || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!, 'value'))) {
    throw new TypeError('Invalid assignment claim store input fields');
  }

  return value as Record<string, unknown>;
}

/** Exact `{ outcome, evidenceSha256 }` data, or undefined. Never throws for hostile adapter results. */
function reportedOutcome(value: unknown): AssignmentClaimReport | undefined {
  try {
    const data = plainFields(value, ['evidenceSha256', 'outcome']);
    return outcomes.includes(data.outcome as string) && isSha256(data.evidenceSha256) ? Object.freeze({ evidenceSha256: data.evidenceSha256, outcome: data.outcome as AssignmentOutcome }) : undefined;
  } catch {
    return undefined;
  }
}

function sameCheckpoint(left: AssignmentClaimCheckpoint, right: AssignmentClaimCheckpoint): boolean {
  return left.sequence === right.sequence && left.sha256 === right.sha256;
}

function unresolved(claim: AssignmentDispatchClaim, reason: AssignmentRunUnresolvedReason): AssignmentRunReceipt {
  return Object.freeze({ claim, reason, status: 'unresolved' });
}

/** Refused claim admission or outcome publication. Observe the store again; a claimed dispatch is never rerun. */
export class AssignmentClaimConflict extends Error {
  constructor(public readonly reason: AssignmentClaimConflictReason, public readonly head: AssignmentClaimCheckpoint) {
    super(reason === 'stale-head' ? 'Assignment claim store head differs from the expected observation; observe again before admission' :
      reason === 'contended' ? 'Another writer published the next assignment claim record first; observe again' :
        'Assignment claim already has a different recorded outcome');
    this.name = 'AssignmentClaimConflict';
  }
}

/**
 * Durable append-only assignment claims for cooperating local hosts over one fixed realm inventory.
 *
 * A caller-owned empty directory receives an immutable descriptor binding schema 1, a nonce, the host-observed realm,
 * a plain-data snapshot of the W01 `ParallelAssignmentInput`, its planner input digest and explicit record and byte
 * bounds. The descriptor's record digest is the store identity. Every later record binds its sequence, predecessor
 * digest and own digest, and is published by staging complete bytes, fsyncing them and hard-linking a new name, so two
 * writers from the same predecessor cannot both publish its successor. Every operation re-reads and verifies the
 * complete committed chain, including each planner-admitted claim, and refuses history that no longer contains the
 * trusted checkpoint or any checkpoint this instance has already observed.
 *
 * A claim reserves the planner's first selected pending assignment and counts as running at once. Only a reported
 * `completed` or `failed` outcome releases its scope and resources; `unknown`, a missing report, a crash, a rejected or
 * malformed adapter result, cancellation and ambiguous persistence keep the claim. There is no timeout, PID or
 * automatic recovery and no unlock: host-authenticated reconciliation of retained claims is outside this store.
 *
 * Limits: this is a local filesystem protocol for cooperating writers that use this implementation on a filesystem
 * with atomic hard-link creation. It is not distributed consensus, an authenticated log, rollback or power-loss proof
 * on unqualified filesystems, a scope enforcer or an authority grant. Its chain is evidence, not proof of owner
 * authority; a writer with direct access can append, delete or replace files. Staging remnants from interrupted
 * writers are retained and counted, never reclaimed. No prompts, credentials, model output or file contents are stored.
 */
export class FileAssignmentClaimStore {
  readonly #directory: string;
  #observed: AssignmentClaimCheckpoint;
  readonly #realm: string;
  readonly #requested: string;
  readonly #storeId: string;
  readonly #trusted: AssignmentClaimCheckpoint;

  /** Publish one record; false means another writer took that sequence. Unconfirmed publication throws as ambiguous. */
  #append(ledger: AssignmentClaimLedger, record: AssignmentClaimChainRecord): boolean {
    const text = encodeAssignmentClaimRecord(record);
    if (Buffer.byteLength(text) > ledger.descriptor.limits.maximumRecordBytes) {
      throw new RangeError('Assignment claim record exceeds the store record byte bound');
    }

    let published: boolean;
    try {
      published = publishAssignmentClaimRecord(this.#directory, assignmentClaimRecordName(record.sequence), text);
    } catch (error) {
      throw new Error('Assignment claim publication is ambiguous; inspect the store before any dispatch or retry', { cause: error });
    }

    if (!published) {
      return false;
    }

    const { ledger: current } = this.#verify();
    if (current.records[record.sequence]?.sha256 !== record.sha256) {
      throw new Error('Published assignment claim record could not be confirmed; inspect the store before any dispatch or retry');
    }

    return true;
  }

  #requireCapacity(ledger: AssignmentClaimLedger): void {
    if (ledger.records.length >= ledger.descriptor.limits.maximumRecords) {
      throw new RangeError('Assignment claim store reached its record bound; owner review is required');
    }
  }

  /** Re-read and verify the complete committed prefix and both retained checkpoints. */
  #verify(): VerifiedStore {
    const directory = canonicalAssignmentClaimDirectory(this.#requested);
    if (directory !== this.#directory) {
      throw new Error('Assignment claim store directory changed identity');
    }

    const listing = listAssignmentClaimDirectory(directory, assignmentClaimBounds.maximumRecords, assignmentClaimBounds.maximumStagingEntries);
    if (!listing.records) {
      throw new Error('Assignment claim store has no descriptor');
    }

    const descriptorBytes = readAssignmentClaimFile(join(directory, assignmentClaimRecordName(0)), assignmentClaimBounds.maximumRecordBytes);
    const descriptor = decodeAssignmentClaimRecord(descriptorBytes);
    if (descriptor.kind !== 'descriptor' || descriptor.sha256 !== this.#storeId || descriptor.realm !== this.#realm) {
      throw new Error('Assignment claim store belongs to another store identity or realm');
    }

    const { maximumRecordBytes, maximumRecords } = descriptor.limits;
    if (descriptorBytes.length > maximumRecordBytes || listing.records > maximumRecords) {
      throw new Error('Assignment claim store exceeds its own declared bounds');
    }

    const records: AssignmentClaimChainRecord[] = [descriptor];
    for (let sequence = 1; sequence < listing.records; sequence += 1) {
      records.push(decodeAssignmentClaimRecord(readAssignmentClaimFile(join(directory, assignmentClaimRecordName(sequence)), maximumRecordBytes)));
    }

    const ledger = replayAssignmentClaims(records);
    for (const checkpoint of [this.#trusted, this.#observed]) {
      if (ledger.records[checkpoint.sequence]?.sha256 !== checkpoint.sha256) {
        throw new Error('Assignment claim history no longer contains a trusted or previously observed checkpoint; it was rewritten or truncated');
      }
    }

    this.#observed = ledger.head;
    return Object.freeze({ ledger, staging: listing.staging.length });
  }

  private constructor(requested: string, directory: string, anchor: AssignmentClaimStoreAnchor) {
    this.#directory = directory;
    this.#observed = anchor.trusted;
    this.#realm = anchor.realm;
    this.#requested = requested;
    this.#storeId = anchor.storeId;
    this.#trusted = anchor.trusted;
    this.#verify();
  }

  /** Create a store in an existing empty caller-owned directory. Retain the returned store identity and head independently. */
  static create(directory: string, configuration: AssignmentClaimStoreConfiguration): FileAssignmentClaimStore {
    const data = plainFields(configuration, ['inventory'], ['limits']);
    const requested: Record<string, unknown> = data.limits === undefined ? {} : plainFields(data.limits, [], ['maximumRecordBytes', 'maximumRecords']);
    const limits = normalizeAssignmentClaimLimits({
      maximumRecordBytes: requested.maximumRecordBytes ?? assignmentClaimBounds.defaultRecordBytes,
      maximumRecords: requested.maximumRecords ?? assignmentClaimBounds.defaultRecords
    });
    const canonical = canonicalAssignmentClaimDirectory(directory);
    if (readdirSync(canonical).length) {
      throw new Error('Assignment claim store directory must be empty when created');
    }

    const descriptor = createAssignmentClaimDescriptor(data.inventory, limits, randomUUID());
    if (!publishAssignmentClaimRecord(canonical, assignmentClaimRecordName(0), encodeAssignmentClaimRecord(descriptor))) {
      throw new Error('Assignment claim store was created concurrently');
    }

    return new FileAssignmentClaimStore(resolve(directory), canonical, { realm: descriptor.realm, storeId: descriptor.sha256, trusted: assignmentClaimCheckpoint(descriptor) });
  }

  /** Open an existing store against its independently retained identity, realm and trusted checkpoint. */
  static open(directory: string, anchor: AssignmentClaimStoreAnchor): FileAssignmentClaimStore {
    const data = plainFields(anchor, ['realm', 'storeId', 'trusted']);
    if (!isClaimIdentifier(data.realm) || !isSha256(data.storeId)) {
      throw new TypeError('Invalid assignment claim store anchor');
    }

    const trusted = checkpointInput(data.trusted);
    return new FileAssignmentClaimStore(resolve(directory), canonicalAssignmentClaimDirectory(directory), { realm: data.realm, storeId: data.storeId, trusted });
  }

  /**
   * Claim the planner's first selected pending assignment in one atomic append from the exact expected head.
   * With no selection this is a read-only `blocked` or `idle` observation. A moved head or a lost race throws
   * `AssignmentClaimConflict`; the caller may observe again and request another admission.
   */
  claimNext(request: AssignmentClaimRequest): AssignmentClaimResult {
    const data = plainFields(request, ['expectedHead', 'workerId']);
    const expectedHead = checkpointInput(data.expectedHead);
    if (!isClaimIdentifier(data.workerId)) {
      throw new TypeError('Invalid assignment claim worker identity');
    }

    const { ledger } = this.#verify();
    if (!sameCheckpoint(ledger.head, expectedHead)) {
      throw new AssignmentClaimConflict('stale-head', ledger.head);
    }

    const plan = planParallelAssignments(assignmentClaimInput(ledger));
    const assignmentId = plan.selected[0];
    if (assignmentId === undefined) {
      return Object.freeze({ head: ledger.head, plan, status: [...ledger.states.values()].includes('pending') ? 'blocked' : 'idle' });
    }

    this.#requireCapacity(ledger);
    const record = createAssignmentClaimRecord(ledger, assignmentId, plan.sha256, data.workerId);
    if (!this.#append(ledger, record)) {
      throw new AssignmentClaimConflict('contended', this.#verify().ledger.head);
    }

    return Object.freeze({ claim: dispatchClaim(record), head: assignmentClaimCheckpoint(record), status: 'claimed' });
  }

  /** Verified read-only observation. Reading creates no claim, permission or recovery. */
  inspect(): AssignmentClaimStoreSnapshot {
    const { ledger, staging } = this.#verify();
    const { descriptor } = ledger;
    const ids = [...ledger.states.keys()].sort(compare);
    const dispatches = [...ledger.dispatches.values()].sort((left, right) => left.claim.sequence - right.claim.sequence).map(({ claim, outcome }) => Object.freeze({
      assignmentId: claim.assignmentId,
      claimSequence: claim.sequence,
      claimSha256: claim.sha256,
      dispatchId: claim.dispatchId,
      evidenceSha256: outcome?.evidenceSha256 ?? null,
      outcome: outcome?.outcome ?? null,
      planSha256: claim.planSha256,
      workerId: claim.workerId
    }));
    return Object.freeze({
      dispatches: Object.freeze(dispatches),
      head: ledger.head,
      inventorySha256: descriptor.inventorySha256,
      limits: Object.freeze({ maximumRecordBytes: descriptor.limits.maximumRecordBytes, maximumRecords: descriptor.limits.maximumRecords }),
      plan: planParallelAssignments(assignmentClaimInput(ledger)),
      realm: descriptor.realm,
      retained: Object.freeze(ids.filter(id => ledger.states.get(id) === 'running' || ledger.states.get(id) === 'unknown')),
      schemaVersion: 1,
      stagingRemnants: staging,
      states: Object.freeze(Object.fromEntries(ids.map(id => [id, ledger.states.get(id)!]))),
      storeId: descriptor.sha256,
      trusted: this.#trusted
    });
  }

  /**
   * Record the single outcome of an exact open claim. Local publication contention is retried only after re-reading
   * the original claim and confirming it still has no outcome. An identical repeated report returns `already-recorded`;
   * a different one throws. This never invokes an adapter.
   */
  recordOutcome(request: AssignmentOutcomeRequest): AssignmentOutcomeReceipt {
    const data = plainFields(request, ['claim', 'report']);
    const claim = plainFields(data.claim, claimReceiptFields);
    const report = reportedOutcome(data.report);
    if (!report || !isClaimIdentifier(claim.assignmentId)) {
      throw new TypeError('Invalid assignment outcome report or claim');
    }

    for (let attempt = 0; attempt < maximumOutcomeAttempts; attempt += 1) {
      const { ledger } = this.#verify();
      const dispatch = ledger.dispatches.get(claim.assignmentId);
      const retained = dispatch && dispatchClaim(dispatch.claim);
      if (!dispatch || !retained || claimReceiptFields.some(field => claim[field] !== retained[field])) {
        throw new Error('Assignment claim is stale, forged or belongs to another worker');
      }

      if (dispatch.outcome) {
        if (dispatch.outcome.outcome === report.outcome && dispatch.outcome.evidenceSha256 === report.evidenceSha256) {
          return outcomeReceipt('already-recorded', retained, dispatch.outcome, ledger.head);
        }

        throw new AssignmentClaimConflict('outcome-recorded', ledger.head);
      }

      this.#requireCapacity(ledger);
      const record = createAssignmentOutcomeRecord(ledger, dispatch.claim, report.outcome, report.evidenceSha256);
      if (this.#append(ledger, record)) {
        return outcomeReceipt('recorded', retained, record, assignmentClaimCheckpoint(record));
      }
    }

    throw new AssignmentClaimConflict('contended', this.#verify().ledger.head);
  }

  /**
   * Obtain a newly published claim, then invoke the trusted host adapter exactly once outside publication.
   * Nothing is invoked without a new claim. A thrown, rejected, malformed or cancelled report, or a report that cannot
   * be recorded, returns `unresolved` and keeps the claim; the assignment is never dispatched again by this store.
   */
  async runNextAssignment(request: AssignmentRunRequest): Promise<AssignmentRunReceipt> {
    const data = plainFields(request, ['adapter', 'expectedHead', 'workerId'], ['signal']);
    if (typeof data.adapter !== 'function' || (data.signal !== undefined && !(data.signal instanceof AbortSignal))) {
      throw new TypeError('Invalid assignment run adapter or signal');
    }

    const adapter = data.adapter as AssignmentClaimAdapter;
    const signal = data.signal as AbortSignal | undefined;

    if (signal?.aborted) {
      throw new Error('Assignment run was cancelled before admission');
    }

    const admission = this.claimNext({ expectedHead: data.expectedHead as AssignmentClaimCheckpoint, workerId: data.workerId as string });
    if (admission.status !== 'claimed') {
      return admission;
    }

    const { claim } = admission;
    if (signal?.aborted) {
      return unresolved(claim, 'cancelled');
    }

    const execution: AssignmentClaimExecution = Object.freeze({
      assignmentId: claim.assignmentId,
      claimSha256: claim.claimSha256,
      dispatchId: claim.dispatchId,
      planSha256: claim.planSha256,
      realm: claim.realm,
      signal: signal ?? new AbortController().signal,
      storeId: claim.storeId,
      workerId: claim.workerId
    });
    let reported: unknown;
    try {
      reported = await adapter(execution);
    } catch {
      return unresolved(claim, 'adapter-rejected');
    }

    if (signal?.aborted) {
      return unresolved(claim, 'cancelled');
    }

    const report = reportedOutcome(reported);
    if (signal?.aborted) {
      return unresolved(claim, 'cancelled');
    }

    if (!report) {
      return unresolved(claim, 'invalid-result');
    }

    try {
      return Object.freeze({ claim, outcome: this.recordOutcome({ claim, report }), status: 'recorded' });
    } catch {
      return unresolved(claim, 'outcome-not-recorded');
    }
  }
}

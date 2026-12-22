import { createHash } from 'node:crypto';
import { planParallelAssignments } from './domains/scheduling/index.js';
import type { AssignmentOutcome, AssignmentState, ParallelAssignmentInput } from './domains/scheduling/index.js';

/** One immutable chain record: the store descriptor, a dispatch claim or the claim's single outcome. */
export type AssignmentClaimChainRecord = AssignmentClaimDescriptorRecord | AssignmentClaimRecord | AssignmentOutcomeRecord;

/** A position in one store's verified chain. Retain it independently to detect rewritten or truncated history. */
export type AssignmentClaimCheckpoint = Readonly<{
  sequence: number;
  sha256: string;
}>;

/**
 * Sequence 0. Its record digest is the store identity; it binds the realm, fixed inventory, planner digest and bounds.
 * Members are listed alphabetically; the serialized member order is `descriptorFields`, as for every record kind.
 */
export type AssignmentClaimDescriptorRecord = Readonly<{
  inventory: ParallelAssignmentInput;
  inventorySha256: string;
  kind: 'descriptor';
  limits: AssignmentClaimStoreLimits;
  nonce: string;
  previousSha256: null;
  realm: string;
  schemaVersion: 1;
  sequence: 0;
  sha256: string;
}>;

/** Verified replay of a complete committed prefix. */
export type AssignmentClaimLedger = Readonly<{
  descriptor: AssignmentClaimDescriptorRecord;
  dispatches: ReadonlyMap<string, AssignmentClaimLedgerDispatch>;
  head: AssignmentClaimCheckpoint;
  records: readonly AssignmentClaimChainRecord[];
  states: ReadonlyMap<string, AssignmentState>;
}>;
export type AssignmentClaimLedgerDispatch = Readonly<{
  claim: AssignmentClaimRecord;
  outcome: AssignmentOutcomeRecord | null;
}>;

/** A claim reserves the planner's first selected pending assignment for one worker instance. */
export type AssignmentClaimRecord = Readonly<{
  assignmentId: string;
  dispatchId: string;
  kind: 'claim';
  planSha256: string;
  previousSha256: string;
  realm: string;
  schemaVersion: 1;
  sequence: number;
  sha256: string;
  storeId: string;
  workerId: string;
}>;

/** Explicit per-store bounds, fixed in the descriptor. */
export type AssignmentClaimStoreLimits = Readonly<{
  maximumRecordBytes: number;
  maximumRecords: number;
}>;

/** The single reported outcome of one claim. `unknown` keeps the claim's scope and resources. */
export type AssignmentOutcomeRecord = Readonly<{
  assignmentId: string;
  claimSha256: string;
  dispatchId: string;
  evidenceSha256: string;
  kind: 'outcome';
  outcome: AssignmentOutcome;
  previousSha256: string;
  schemaVersion: 1;
  sequence: number;
  sha256: string;
  storeId: string;
  workerId: string;
}>;

/** A record body with the digest of its canonical compact serialization appended last. */
type Sealed<T> = Readonly<T & {
  sha256: string;
}>;

const claimFields = Object.freeze(['schemaVersion', 'kind', 'storeId', 'sequence', 'previousSha256', 'realm', 'assignmentId', 'dispatchId', 'planSha256', 'workerId', 'sha256']);
const descriptorFields = Object.freeze(['schemaVersion', 'kind', 'sequence', 'previousSha256', 'nonce', 'realm', 'inventorySha256', 'limits', 'inventory', 'sha256']);
const limitFields = Object.freeze(['maximumRecordBytes', 'maximumRecords']);
const outcomeFields = Object.freeze(['schemaVersion', 'kind', 'storeId', 'sequence', 'previousSha256', 'assignmentId', 'dispatchId', 'claimSha256', 'workerId', 'outcome', 'evidenceSha256', 'sha256']);
const outcomes: readonly string[] = Object.freeze(['completed', 'failed', 'unknown']);

/** Hard bounds for every store. A descriptor may choose smaller record and byte limits. */
export const assignmentClaimBounds = Object.freeze({
  defaultRecordBytes: 1024 * 1024,
  defaultRecords: 1024,
  maximumRecordBytes: 4 * 1024 * 1024,
  maximumRecords: 4096,
  maximumStagingEntries: 64,
  minimumRecordBytes: 4096,
  minimumRecords: 2
});

/** Exactly the listed own data fields, in order, on a plain object. */
function closedRecord(value: unknown, fields: readonly string[], message: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new TypeError(message);
  }

  const keys = Reflect.ownKeys(value);
  if (keys.length !== fields.length || keys.some((key, index) => key !== fields[index] || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!, 'value'))) {
    throw new TypeError(message);
  }

  return value as Record<string, unknown>;
}

function decodeClaim(value: unknown): AssignmentClaimRecord {
  const data = closedRecord(value, claimFields, 'Invalid assignment claim record fields');
  if (data.schemaVersion !== 1 || !isSha256(data.storeId) || !sequence(data.sequence, 1) || !isSha256(data.previousSha256) || !isClaimIdentifier(data.realm) || !isClaimIdentifier(data.assignmentId) || !isSha256(data.dispatchId) || !isSha256(data.planSha256) || !isClaimIdentifier(data.workerId)) {
    throw new TypeError('Invalid assignment claim record');
  }

  return verifiedDigest(data) as AssignmentClaimRecord;
}

function decodeDescriptor(value: unknown): AssignmentClaimDescriptorRecord {
  const data = closedRecord(value, descriptorFields, 'Invalid assignment claim descriptor fields');
  if (data.schemaVersion !== 1 || data.sequence !== 0 || data.previousSha256 !== null || typeof data.nonce !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(data.nonce) || !isClaimIdentifier(data.realm) || !isSha256(data.inventorySha256)) {
    throw new TypeError('Invalid assignment claim descriptor');
  }

  normalizeAssignmentClaimLimits(data.limits);
  const plan = planParallelAssignments(data.inventory as ParallelAssignmentInput);
  if (plan.inputSha256 !== data.inventorySha256 || (data.inventory as ParallelAssignmentInput).realm !== data.realm) {
    throw new TypeError('Assignment claim descriptor does not bind its inventory');
  }

  return verifiedDigest(data) as AssignmentClaimDescriptorRecord;
}

function decodeOutcome(value: unknown): AssignmentOutcomeRecord {
  const data = closedRecord(value, outcomeFields, 'Invalid assignment outcome record fields');
  if (data.schemaVersion !== 1 || !isSha256(data.storeId) || !sequence(data.sequence, 2) || !isSha256(data.previousSha256) || !isClaimIdentifier(data.assignmentId) || !isSha256(data.dispatchId) || !isSha256(data.claimSha256) || !isClaimIdentifier(data.workerId) || !outcomes.includes(data.outcome as string) || !isSha256(data.evidenceSha256)) {
    throw new TypeError('Invalid assignment outcome record');
  }

  return verifiedDigest(data) as AssignmentOutcomeRecord;
}

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function integer(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

/** Append the digest of the body's canonical compact serialization; the body's field order is the schema order. */
function sealed<T extends object>(body: T): Sealed<T> {
  return Object.freeze({ ...body, sha256: digest(JSON.stringify(body)) });
}

function sequence(value: unknown, minimum: number): value is number {
  return integer(value, minimum, assignmentClaimBounds.maximumRecords - 1);
}

function verifiedDigest(data: Record<string, unknown>): Record<string, unknown> {
  const { sha256: recorded, ...body } = data;
  if (!isSha256(recorded) || digest(JSON.stringify(body)) !== recorded) {
    throw new TypeError('Assignment claim record digest mismatch');
  }

  return Object.freeze(data);
}

export function assignmentClaimCheckpoint(record: AssignmentClaimChainRecord): AssignmentClaimCheckpoint {
  return Object.freeze({ sequence: record.sequence, sha256: record.sha256 });
}

/** The fixed inventory with every assignment's current replayed state. */
export function assignmentClaimInput(ledger: AssignmentClaimLedger): ParallelAssignmentInput {
  const { inventory } = ledger.descriptor;
  return { ...inventory, assignments: inventory.assignments.map(assignment => ({ ...assignment, state: ledger.states.get(assignment.id)! })) };
}

/** Same schema-1 derivation as the in-process coordinator: initial planner input digest plus assignment identity. */
export function assignmentDispatchIdentity(inventorySha256: string, assignmentId: string): string {
  return digest(JSON.stringify({ schemaVersion: 1, inputSha256: inventorySha256, assignmentId }));
}

/** Snapshot the caller's inventory as plain data, validate it with the planner and bind it with the chosen bounds. */
export function createAssignmentClaimDescriptor(inventory: unknown, limits: AssignmentClaimStoreLimits, nonce: string): AssignmentClaimDescriptorRecord {
  let snapshot: ParallelAssignmentInput;
  try {
    snapshot = JSON.parse(JSON.stringify(inventory)) as ParallelAssignmentInput;
  } catch {
    throw new TypeError('Assignment claim inventory is not plain serializable data');
  }

  const plan = planParallelAssignments(snapshot);
  const descriptor = sealed({
    schemaVersion: 1 as const,
    kind: 'descriptor' as const,
    sequence: 0 as const,
    previousSha256: null,
    nonce,
    realm: snapshot.realm,
    inventorySha256: plan.inputSha256,
    limits,
    inventory: snapshot
  });
  if (Buffer.byteLength(encodeAssignmentClaimRecord(descriptor)) > limits.maximumRecordBytes) {
    throw new RangeError('Assignment claim descriptor exceeds the store record byte bound');
  }

  return descriptor;
}

export function createAssignmentClaimRecord(ledger: AssignmentClaimLedger, assignmentId: string, planSha256: string, workerId: string): AssignmentClaimRecord {
  const { descriptor, head } = ledger;
  return sealed({
    schemaVersion: 1 as const,
    kind: 'claim' as const,
    storeId: descriptor.sha256,
    sequence: head.sequence + 1,
    previousSha256: head.sha256,
    realm: descriptor.realm,
    assignmentId,
    dispatchId: assignmentDispatchIdentity(descriptor.inventorySha256, assignmentId),
    planSha256,
    workerId
  });
}

export function createAssignmentOutcomeRecord(ledger: AssignmentClaimLedger, claim: AssignmentClaimRecord, outcome: AssignmentOutcome, evidenceSha256: string): AssignmentOutcomeRecord {
  const { descriptor, head } = ledger;
  return sealed({
    schemaVersion: 1 as const,
    kind: 'outcome' as const,
    storeId: descriptor.sha256,
    sequence: head.sequence + 1,
    previousSha256: head.sha256,
    assignmentId: claim.assignmentId,
    dispatchId: claim.dispatchId,
    claimSha256: claim.sha256,
    workerId: claim.workerId,
    outcome,
    evidenceSha256
  });
}

/** Accept only the one canonical compact serialization, so duplicate members or alternative spellings cannot hide meaning. */
export function decodeAssignmentClaimRecord(bytes: Uint8Array): AssignmentClaimChainRecord {
  let text = '';
  let value: unknown;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    value = JSON.parse(text);
  } catch {
    throw new TypeError('Assignment claim record is not valid UTF-8 JSON');
  }

  if (`${JSON.stringify(value)}\n` !== text || value === null || typeof value !== 'object') {
    throw new TypeError('Assignment claim record is not canonical');
  }

  const kind = (value as Record<string, unknown>).kind;
  if (kind === 'descriptor') {
    return decodeDescriptor(value);
  }

  if (kind === 'claim') {
    return decodeClaim(value);
  }

  if (kind === 'outcome') {
    return decodeOutcome(value);
  }

  throw new TypeError('Unknown assignment claim record kind');
}

export function encodeAssignmentClaimRecord(record: AssignmentClaimChainRecord): string {
  return `${JSON.stringify(record)}\n`;
}

/** Same identity rule as the scheduling planner. */
export function isClaimIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value);
}

export function isSha256(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

/** Validate complete limits against the hard store bounds. */
export function normalizeAssignmentClaimLimits(value: unknown): AssignmentClaimStoreLimits {
  const data = closedRecord(value, limitFields, 'Invalid assignment claim store limits');
  if (!integer(data.maximumRecordBytes, assignmentClaimBounds.minimumRecordBytes, assignmentClaimBounds.maximumRecordBytes) || !integer(data.maximumRecords, assignmentClaimBounds.minimumRecords, assignmentClaimBounds.maximumRecords)) {
    throw new RangeError('Assignment claim store limits are outside the supported bounds');
  }

  return Object.freeze({ maximumRecordBytes: data.maximumRecordBytes, maximumRecords: data.maximumRecords });
}

/**
 * Verify sequence, predecessor digest, store identity and every state transition from the descriptor onward.
 * A claim is valid only for the planner's first selected pending assignment at that point, with the exact plan digest.
 * An outcome is valid only once, for a still-running claim, with the claim's dispatch and worker identities.
 */
export function replayAssignmentClaims(records: readonly AssignmentClaimChainRecord[]): AssignmentClaimLedger {
  const [descriptor, ...transitions] = records;
  if (!descriptor || descriptor.kind !== 'descriptor') {
    throw new TypeError('Assignment claim chain does not start with its descriptor');
  }

  const states = new Map<string, AssignmentState>(descriptor.inventory.assignments.map(assignment => [assignment.id, assignment.state]));
  const dispatches = new Map<string, AssignmentClaimLedgerDispatch>();
  let previous: AssignmentClaimChainRecord = descriptor;
  for (const record of transitions) {
    if (record.kind === 'descriptor' || record.storeId !== descriptor.sha256 || record.sequence !== previous.sequence + 1 || record.previousSha256 !== previous.sha256) {
      throw new TypeError(`Assignment claim chain is broken at sequence ${record.sequence}`);
    }

    if (record.kind === 'claim') {
      const ledger: AssignmentClaimLedger = { descriptor, dispatches, head: assignmentClaimCheckpoint(previous), records, states };
      const plan = planParallelAssignments(assignmentClaimInput(ledger));
      if (record.realm !== descriptor.realm || plan.selected[0] !== record.assignmentId || record.planSha256 !== plan.sha256 || states.get(record.assignmentId) !== 'pending' || record.dispatchId !== assignmentDispatchIdentity(descriptor.inventorySha256, record.assignmentId)) {
        throw new TypeError(`Assignment claim at sequence ${record.sequence} was not admitted by the planner`);
      }

      states.set(record.assignmentId, 'running');
      dispatches.set(record.assignmentId, Object.freeze({ claim: record, outcome: null }));
    } else {
      const dispatch = dispatches.get(record.assignmentId);
      if (!dispatch || dispatch.outcome || states.get(record.assignmentId) !== 'running' || dispatch.claim.sha256 !== record.claimSha256 || dispatch.claim.dispatchId !== record.dispatchId || dispatch.claim.workerId !== record.workerId) {
        throw new TypeError(`Assignment outcome at sequence ${record.sequence} does not match one open claim`);
      }

      states.set(record.assignmentId, record.outcome);
      dispatches.set(record.assignmentId, Object.freeze({ claim: dispatch.claim, outcome: record }));
    }

    previous = record;
  }

  return Object.freeze({ descriptor, dispatches, head: assignmentClaimCheckpoint(previous), records: Object.freeze([...records]), states });
}

import { createHash } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { decodeExecutionIdentity, decodeIdentity, IdentityStore } from './identity.js';
import type { ConversationIdentity, ExecutionIdentity, WorkspaceIdentity } from './identity.js';
import type { ModelJournalInspection, ModelRunRecord } from './model-journal.js';
import type { ModelWorkEffect, ModelWorkJournalEntry, ModelWorkOutcome } from './model-work.js';

/** A versioned checkpoint of retained facts, not an authorization or execution token. */
export type ExecutionSessionCursor = Readonly<{
  entryCount: number;
  prefixSha256: string;
  reviewCount: number;
  runId: string;
  schemaVersion: 1;
  state: ModelRunRecord['state'];
  workspaceId: string;
}>;

/** A compact, content-free projection of one retained execution. Legacy history is explicitly unbound. */
export type ExecutionSession = Readonly<{
  claim: 'none' | 'local-journal' | 'unconfirmed';
  cursor: ExecutionSessionCursor;
  identity: ExecutionIdentity | null;
  outcome: ModelWorkOutcome | null;
  purpose: 'engineering' | 'task-discussion';
  /** The developer reconciled this run's uncertain effects; its outcome stays as recorded. */
  reconciled: boolean;
  runId: string;
  state: ModelRunRecord['state'];
  taskId: string;
}>;

/** A projection of observed journal state, not proof that another process is alive or stopped. */
export type ExecutionSessionProjection = Readonly<{
  claim: Readonly<{
    owner: 'local-journal' | 'unconfirmed';
    runId: string;
    taskId: string;
  }> | null;
  recoveryRequired: boolean;
  role: 'read-only-execution-sessions';
  runs: readonly ExecutionSession[];
  schemaVersion: 1;
  workspaceId: string;
}>;

/** An event reference intentionally excludes source, credentials, provider content, plans and reasons. */
export type ExecutionSessionEvent = Readonly<{
  effectId: string | null;
  effectKind: ModelWorkEffect['kind'] | null;
  outcome: ModelWorkJournalEntry['outcome'] | null;
  sequence: number;
  type: ModelWorkJournalEntry['type'];
}>;

/** A read-only reattachment result. Only entries after the validated checkpoint are returned. */
export type ExecutionSessionAttachment = Readonly<{
  events: readonly ExecutionSessionEvent[];
  recoveryRequired: boolean;
  schemaVersion: 1;
  session: ExecutionSession;
}>;

async function canonicalDirectory(directory: string): Promise<string> {
  // An unopened workspace may not have a task-store directory yet. Resolve its
  // existing ancestor without creating anything merely to display a view.
  const suffix: string[] = [];
  let candidate = resolve(directory);
  for (; ;) {
    try {
      const canonical = await realpath(candidate);
      if (!(await stat(canonical)).isDirectory()) {
        throw new Error('Execution workspace storage ancestor is not a directory');
      }
      return resolve(canonical, ...suffix);
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') {
        throw error;
      }
      const parent = dirname(candidate);
      if (parent === candidate) {
        throw error;
      }
      suffix.unshift(basename(candidate));
      candidate = parent;
    }
  }
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function equal(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function identityText(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(value) &&
    !['active', 'constructor', 'prototype', '__proto__'].includes(value);
}

function prefixDigest(workspaceId: string, run: ModelRunRecord, entryCount: number,
  reviewCount: number, state: ModelRunRecord['state']): string {
  return digest(['alphanso.execution-session.cursor.v1', workspaceId, run.runId, run.taskId, run.startedUtc,
    run.metadata, run.entries.slice(0, entryCount), (run.reviews ?? []).slice(0, reviewCount), state]);
}

function sessionCursor(workspaceId: string, run: ModelRunRecord): ExecutionSessionCursor {
  const entryCount = run.entries.length;
  const reviewCount = run.reviews?.length ?? 0;
  return Object.freeze({
    schemaVersion: 1,
    workspaceId,
    runId: run.runId,
    entryCount,
    reviewCount,
    state: run.state,
    prefixSha256: prefixDigest(workspaceId, run, entryCount, reviewCount, run.state)
  });
}

function validateCursor(input: unknown, workspaceId: string, run: ModelRunRecord): number {
  if (!input || typeof input !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) {
    throw new Error('Invalid execution session checkpoint');
  }
  const fields = ['schemaVersion', 'workspaceId', 'runId', 'entryCount', 'reviewCount', 'state', 'prefixSha256'];
  const keys = Reflect.ownKeys(input);
  if (keys.length !== fields.length || fields.some(key => !Object.hasOwn(input, key) ||
    !Object.hasOwn(Object.getOwnPropertyDescriptor(input, key)!, 'value'))) {
    throw new Error('Invalid execution session checkpoint fields');
  }
  const value = input as Record<string, unknown>;
  const count = value.entryCount;
  const reviews = value.reviewCount;
  const state = value.state;
  if (value.schemaVersion !== 1 || value.workspaceId !== workspaceId || value.runId !== run.runId ||
    typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 || count > run.entries.length ||
    typeof reviews !== 'number' || !Number.isSafeInteger(reviews) || reviews < 0 || reviews > (run.reviews?.length ?? 0) ||
    (state !== 'active' && state !== 'resolved' && state !== 'unresolved') ||
    (state !== 'active' && state !== run.state) ||
    (state === 'active' && reviews !== 0) ||
    value.prefixSha256 !== prefixDigest(workspaceId, run, count, reviews, state)) {
    throw new Error('Execution session checkpoint is stale, foreign or inconsistent; inspect retained history');
  }
  return count;
}

/** Bind a journal to its host-owned task-store namespace, rather than the selected editor or branch.
 * The canonical storage path is a local namespace reference, not a source-root authorization.
 * Moving/copying storage does not automatically adopt bound history. Separate workspace roots,
 * process supervision, cross-machine migration and OS isolation require their own contracts.
 */
export class ModelExecutionScope {
  readonly directory: string;

  constructor(directory: string) {
    this.directory = resolve(directory);
  }

  private async identities(runId: string, taskId: string): Promise<{
    conversation: ConversationIdentity;
    execution: ExecutionIdentity;
    workspace: WorkspaceIdentity;
  }> {
    const workspace = await this.workspace();
    const conversation = decodeIdentity({
      schemaVersion: 1,
      kind: 'conversation',
      id: `conversation-${digest(['alphanso.conversation.task.v1', workspace.id, taskId])}`,
      workspaceId: workspace.id
    }) as ConversationIdentity;
    const execution = decodeExecutionIdentity({
      schemaVersion: 1,
      kind: 'execution',
      id: runId,
      workspaceId: workspace.id,
      conversationId: conversation.id,
      taskId
    }, runId, taskId);
    return { workspace, conversation, execution };
  }

  /** Derive the expected binding without creating storage or granting authority. */
  public async expected(runId: string, taskId: string): Promise<ExecutionIdentity> {
    return (await this.identities(runId, taskId)).execution;
  }

  /** Called only under the journal's exclusive claim, before publishing or dispatching a run. */
  public async register(runId: string, taskId: string, supplied?: ExecutionIdentity): Promise<ExecutionIdentity> {
    const { workspace, conversation, execution } = await this.identities(runId, taskId);
    if (supplied && !equal(execution, decodeExecutionIdentity(supplied, runId, taskId))) {
      throw new Error('Execution identity belongs to another workspace or conversation');
    }
    const store = new IdentityStore(resolve(this.directory, 'execution-identities-v1'));
    await store.register(workspace);
    await store.register(conversation);
    await store.register(execution);
    return execution;
  }

  /** Revalidate retained identity and immutable parent records without creating or repairing them. */
  public async verify(binding: ExecutionIdentity): Promise<void> {
    const { workspace, conversation, execution } = await this.identities(binding.id, binding.taskId);
    if (!equal(binding, execution)) {
      throw new Error('Retained execution belongs to another workspace or conversation');
    }
    const store = new IdentityStore(resolve(this.directory, 'execution-identities-v1'));
    for (const expected of [workspace, conversation, execution]) {
      if (!equal(await store.read(expected.kind, expected.id), expected)) {
        throw new Error('Retained execution identity or parent binding changed');
      }
    }
  }

  /** A bound run must not silently become legacy history if its binding disappears. */
  public async verifyUnbound(runId: string): Promise<void> {
    const store = new IdentityStore(resolve(this.directory, 'execution-identities-v1'));
    try {
      await store.read('execution', runId);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return;
      }
      throw error;
    }
    throw new Error('Retained execution binding is missing from its journal');
  }

  /** Stable identity of the current storage namespace; discovery does not create directories. */
  public async workspace(): Promise<WorkspaceIdentity> {
    const rootKey = digest(['alphanso.workspace.storage.v1', await canonicalDirectory(this.directory)]);
    return decodeIdentity({ schemaVersion: 1, kind: 'workspace', id: `workspace-${rootKey}`, rootKey }) as WorkspaceIdentity;
  }
}

/** Build a bounded presentation from validated journal facts. A local claim is not a heartbeat. */
export function projectExecutionSessions(workspaceId: string, history: ModelJournalInspection,
  localRunId?: string): ExecutionSessionProjection {
  const matches = (run: ModelRunRecord): boolean => history.active?.runId === run.runId && history.active.taskId === run.taskId;
  const locallyOwned = history.records.some(run => matches(run) && run.runId === localRunId && run.state === 'active');
  const claim = history.active ? Object.freeze({
    ...history.active,
    owner: locallyOwned ? 'local-journal' as const : 'unconfirmed' as const
  }) : null;
  const ordered = [...history.records].sort((left, right) =>
    left.startedUtc.localeCompare(right.startedUtc) || left.runId.localeCompare(right.runId));
  const runs = ordered.map(run => Object.freeze({
    runId: run.runId,
    taskId: run.taskId,
    identity: run.metadata.executionIdentity ?? null,
    purpose: run.metadata.purpose ?? 'engineering' as const,
    state: run.state,
    claim: matches(run) ? claim!.owner : 'none' as const,
    outcome: run.outcome ?? null,
    reconciled: Boolean(run.reconciliation),
    cursor: sessionCursor(workspaceId, run)
  }));
  const recoveryRequired = Boolean(claim && !locallyOwned) || runs.some(run =>
    (run.state === 'unresolved' && !run.reconciled) || (run.state === 'active' && run.claim !== 'local-journal'));
  return Object.freeze({
    schemaVersion: 1, role: 'read-only-execution-sessions', workspaceId,
    claim, recoveryRequired, runs: Object.freeze(runs)
  });
}

/** Return a consistent per-record projection and a suffix of metadata-only events.
 * A bad or foreign checkpoint is an explicit error; it never starts work or falls back to replay.
 */
export function reconnectExecutionSession(projection: ExecutionSessionProjection, history: ModelJournalInspection,
  runId: string, cursor?: unknown): ExecutionSessionAttachment {
  if (!identityText(runId)) {
    throw new Error('Invalid execution session identity');
  }
  const run = history.records.find(record => record.runId === runId);
  const session = projection.runs.find(record => record.runId === runId);
  if (!run || !session) {
    throw new Error('Execution session is not retained in this workspace');
  }
  const start = cursor === undefined ? 0 : validateCursor(cursor, projection.workspaceId, run);
  const events = run.entries.slice(start).map(entry => Object.freeze({
    sequence: entry.sequence,
    type: entry.type,
    effectId: entry.effect?.effectId ?? null,
    effectKind: entry.effect?.kind ?? null,
    outcome: entry.outcome ?? null
  }));
  return Object.freeze({ schemaVersion: 1, session, events: Object.freeze(events), recoveryRequired: projection.recoveryRequired });
}

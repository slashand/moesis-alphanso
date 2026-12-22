import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';

/** Stable workspace identity; rootKey is a host-validated opaque root reference, not a path grant. */
export type WorkspaceIdentity = Readonly<{
  schemaVersion: 1;
  kind: 'workspace';
  id: string;
  rootKey: string;
}>;

/** Conversation membership is immutable and independent of a view or selected branch. */
export type ConversationIdentity = Readonly<{
  schemaVersion: 1;
  kind: 'conversation';
  id: string;
  workspaceId: string;
}>;

/** Existing task and run IDs are retained; this binding adds explicit parent identity. */
export type ExecutionIdentity = Readonly<{
  schemaVersion: 1;
  kind: 'execution';
  id: string;
  workspaceId: string;
  conversationId: string;
  taskId: string;
}>;

export type Identity = WorkspaceIdentity | ConversationIdentity | ExecutionIdentity;

const maximumBytes = 4096;

function identifier(value: unknown): value is string {
  return typeof value === 'string' &&
    /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(value) &&
    !['active', 'constructor', 'prototype', '__proto__'].includes(value);
}

/** Validate detached version-one data. Decoding never grants authority. */
export function decodeIdentity(input: unknown): Identity {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input))) {
    throw new Error('Invalid identity object');
  }

  const descriptors = Object.getOwnPropertyDescriptors(input);
  const keys = Reflect.ownKeys(input);
  if (keys.some(key => typeof key !== 'string' || !Object.hasOwn(descriptors[key], 'value'))) {
    throw new Error('Invalid identity fields');
  }

  const value = input as Record<string, unknown>;
  const common = ['schemaVersion', 'kind', 'id'];
  const fields = value.kind === 'workspace' ? [...common, 'rootKey'] :
    value.kind === 'conversation' ? [...common, 'workspaceId'] :
      value.kind === 'execution' ? [...common, 'workspaceId', 'conversationId', 'taskId'] : [];

  if (value.schemaVersion !== 1 || !identifier(value.id) || !fields.length ||
    keys.length !== fields.length || fields.some(key => !Object.hasOwn(value, key))) {
    throw new Error('Invalid identity version or fields');
  }

  const id = value.id;
  if (value.kind === 'workspace' && typeof value.rootKey === 'string' && /^[a-f0-9]{64}$/.test(value.rootKey)) {
    return Object.freeze({ schemaVersion: 1, kind: 'workspace', id, rootKey: value.rootKey });
  }

  if (value.kind === 'conversation' && identifier(value.workspaceId)) {
    return Object.freeze({ schemaVersion: 1, kind: 'conversation', id, workspaceId: value.workspaceId });
  }

  if (value.kind === 'execution' && identifier(value.workspaceId) &&
    identifier(value.conversationId) && identifier(value.taskId)) {
    return Object.freeze({
      schemaVersion: 1, kind: 'execution', id, workspaceId: value.workspaceId,
      conversationId: value.conversationId, taskId: value.taskId
    });
  }

  throw new Error('Invalid identity binding');
}

/** Validate an execution binding against existing run/task identities. */
export function decodeExecutionIdentity(input: unknown, runId: string, taskId: string): ExecutionIdentity {
  const identity = decodeIdentity(input);
  if (identity.kind !== 'execution' || identity.id !== runId || identity.taskId !== taskId) {
    throw new Error('Execution identity does not match run and task');
  }

  return identity;
}

/** Immutable identity records in a host-owned directory. No deletion, migration or effect authority.
 * Atomic no-replace publication requires a filesystem supporting hard links. Failed publication
 * never falls back to overwriting an identity. Crash-left candidates require owner reconciliation.
 */
export class IdentityStore {
  private readonly directory: string;

  constructor(directory: string) {
    this.directory = resolve(directory);
  }

  private path(kind: Identity['kind'], id: string): string {
    if (!['workspace', 'conversation', 'execution'].includes(kind) || !identifier(id)) {
      throw new Error('Invalid identity lookup');
    }

    return resolve(this.directory, `${kind}-${id}.json`);
  }

  /** Reopen retained identity without creating a new execution or granting permission. */
  public async read(kind: Identity['kind'], id: string): Promise<Identity> {
    const path = this.path(kind, id);
    const observed = await lstat(path);
    if (!observed.isFile()) {
      throw new Error('Identity record is not a regular file');
    }
    const handle = await open(path, 'r');

    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.dev !== observed.dev || opened.ino !== observed.ino) {
        throw new Error('Identity record changed while opening');
      }
      const buffer = Buffer.alloc(maximumBytes + 1);
      let bytesRead = 0;
      while (bytesRead < buffer.length) {
        const result = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
        if (result.bytesRead === 0) {
          break;
        }

        bytesRead += result.bytesRead;
      }
      if (bytesRead > maximumBytes || (await handle.stat()).size > maximumBytes) {
        throw new Error('Identity record exceeds bound');
      }

      const identity = decodeIdentity(JSON.parse(buffer.subarray(0, bytesRead).toString('utf8')));
      if (identity.kind !== kind || identity.id !== id) {
        throw new Error('Retained identity does not match lookup');
      }

      return identity;
    } finally {
      await handle.close();
    }
  }

  /** Publish an immutable record after validating retained parent membership. */
  public async register(input: unknown): Promise<Identity> {
    const identity = decodeIdentity(input);
    if (identity.kind !== 'workspace') {
      await this.read('workspace', identity.workspaceId);
    }

    if (identity.kind === 'execution') {
      const conversation = await this.read('conversation', identity.conversationId);
      if (conversation.kind !== 'conversation' || conversation.workspaceId !== identity.workspaceId) {
        throw new Error('Conversation belongs to another workspace');
      }
    }

    await mkdir(this.directory, { recursive: true });
    const destination = this.path(identity.kind, identity.id);
    const candidate = resolve(this.directory, `${randomUUID()}.pending`);
    const handle = await open(candidate, 'wx', 0o600);

    try {
      try {
        await handle.writeFile(JSON.stringify(identity) + '\n');
        await handle.sync();
      } finally {
        await handle.close();
      }

      try {
        await link(candidate, destination);
      } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') {
          throw error;
        }

        const retained = await this.read(identity.kind, identity.id);
        if (JSON.stringify(retained) !== JSON.stringify(identity)) {
          throw new Error('Identity already bound to different data');
        }
      }

      if (process.platform !== 'win32') {
        const directory = await open(this.directory, 'r');
        try {
          await directory.sync();
        } finally {
          await directory.close();
        }
      }
      return identity;
    } finally {
      await unlink(candidate);
    }
  }
}

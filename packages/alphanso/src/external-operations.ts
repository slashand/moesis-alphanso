import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { closeSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodeIdentity } from './identity.js';
import type { ExecutionIdentity } from './identity.js';

/** Private host provenance. An operation binding is not permission to send anything. */
export type ExternalOperationBinding = Readonly<{
  id: string;
  kind: 'native';
  purpose: 'manual-text' | 'model-inventory';
} | {
  admissionId: string;
  effectId: string;
  execution: ExecutionIdentity;
  grantId: string;
  inputSha256: string;
  kind: 'task';
}>;

export type LocalOperationAdapter = 'ollama' | 'openai-chat-local' | 'openai-responses-local';

/** Exact bounded wire intent, without prompts, responses, credentials or executable authority. */
export type ExternalOperationIntent = Readonly<{
  adapter: LocalOperationAdapter;
  binding: ExternalOperationBinding;
  method: 'GET' | 'POST';
  operationId: string;
  origin: string;
  path: string;
  providerFingerprint: string;
  requestBytes: number;
  requestSha256: string;
  schemaVersion: 1;
}>;

/** A one-use handoff commitment; the random capability itself exists only in live process memory. */
export type ExternalOperationHandoff = Readonly<{
  capabilitySha256: string;
  deadlineUtc: string;
}>;

/** A durable claim records that a worker received the handoff, not that its PID is alive. */
export type ExternalOperationWorker = Readonly<{
  claimedUtc: string;
  instanceId: string;
  pid: number;
  preparedSha256: string;
  role: 'worker' | 'abandoned';
  schemaVersion: 1;
}>;

export type PreparedExternalOperation = Readonly<{
  handoff?: ExternalOperationHandoff;
  intent: ExternalOperationIntent;
  namespaceSha256: string;
  preparedUtc: string;
  schemaVersion: 1;
}>;

/** A bounded wire response is NOT an accepted model result or proof of remote business completion. */
export type ExternalOperationOutcome = Readonly<{
  kind: 'not-dispatched' | 'unknown';
} | {
  kind: 'wire-response';
  responseBytes: number;
  responseSha256: string;
}>;

export type ObservedExternalOperation = Readonly<{
  observedUtc: string;
  outcome: ExternalOperationOutcome;
  preparedSha256: string;
  schemaVersion: 1;
}>;

/** Repeated identities are refused even for byte-identical parameters. */
export class ExternalOperationConflict extends Error {
  constructor(public readonly reason: 'duplicate' | 'different-intent') {
    super(reason === 'duplicate' ? 'External operation identity already exists; inspect retained outcome instead of replaying' :
      'External operation identity conflicts with different retained parameters');
  }
}

export type ExternalOperationRecord = Readonly<{
  observation?: ObservedExternalOperation;
  prepared: PreparedExternalOperation;
  state: ExternalOperationOutcome['kind'] | 'prepared-unresolved';
  worker?: ExternalOperationWorker;
}>;

const namespaceName = 'namespace.json';
const maximumRecordBytes = 4096;
const maximumRecords = 2048;

function assertNamespace(intent: ExternalOperationIntent, namespaceSha256: string): void {
  if (intent.binding.kind === 'task') {
    const { execution } = intent.binding;
    if (execution.workspaceId !== `workspace-${namespaceSha256}` ||
      execution.conversationId !== `conversation-${digest(JSON.stringify(['alphanso.conversation.task.v1', execution.workspaceId, execution.taskId]))}`) {
      throw new Error('External operation belongs to another workspace or conversation');
    }
  }
}

function decodeHandoff(input: unknown, preparedUtc: string): ExternalOperationHandoff {
  const value = record(input, ['capabilitySha256', 'deadlineUtc']);
  if (!sha256(value.capabilitySha256) || !utc(value.deadlineUtc) ||
    Date.parse(value.deadlineUtc) <= Date.parse(preparedUtc) || Date.parse(value.deadlineUtc) - Date.parse(preparedUtc) > 120000) {
    throw new Error('Invalid external operation handoff deadline or commitment');
  }
  return Object.freeze({ capabilitySha256: value.capabilitySha256, deadlineUtc: value.deadlineUtc });
}

function decodeObservation(input: unknown, prepared: PreparedExternalOperation): ObservedExternalOperation {
  const value = record(input, ['schemaVersion', 'preparedSha256', 'observedUtc', 'outcome']);
  const preparedSha256 = digest(JSON.stringify(prepared));
  if (value.schemaVersion !== 1 || value.preparedSha256 !== preparedSha256 || !utc(value.observedUtc)) {
    throw new Error('External operation observation does not bind its preparation');
  }
  return Object.freeze({ schemaVersion: 1, preparedSha256, observedUtc: value.observedUtc, outcome: decodeOutcome(value.outcome) });
}

function decodeOutcome(input: unknown): ExternalOperationOutcome {
  const kind = input && typeof input === 'object' ? Object.getOwnPropertyDescriptor(input, 'kind')?.value : undefined;
  if (kind === 'not-dispatched' || kind === 'unknown') {
    record(input, ['kind']);
    return Object.freeze({ kind });
  }
  const value = record(input, ['kind', 'responseSha256', 'responseBytes']);
  if (kind !== 'wire-response' || !sha256(value.responseSha256) || !integer(value.responseBytes, 1024 * 1024)) {
    throw new Error('Invalid external operation observation');
  }
  return Object.freeze({ kind, responseSha256: value.responseSha256, responseBytes: value.responseBytes });
}

function decodePrepared(input: unknown, namespaceSha256: string): PreparedExternalOperation {
  const value = record(input, ['schemaVersion', 'namespaceSha256', 'intent', 'preparedUtc', ...(input && typeof input === 'object' && Object.hasOwn(input, 'handoff') ? ['handoff'] : [])]);
  if (value.schemaVersion !== 1 || value.namespaceSha256 !== namespaceSha256 || !utc(value.preparedUtc)) {
    throw new Error('External operation history is foreign or invalid');
  }
  const intent = decodeExternalOperationIntent(value.intent);
  assertNamespace(intent, namespaceSha256);
  return Object.freeze({
    schemaVersion: 1, namespaceSha256, intent, preparedUtc: value.preparedUtc,
    ...(Object.hasOwn(value, 'handoff') ? { handoff: decodeHandoff(value.handoff, value.preparedUtc) } : {})
  });
}

function decodeWorker(input: unknown, prepared: PreparedExternalOperation): ExternalOperationWorker {
  const value = record(input, ['schemaVersion', 'preparedSha256', 'claimedUtc', 'instanceId', 'pid', 'role']);
  if (!prepared.handoff || value.schemaVersion !== 1 || value.preparedSha256 !== digest(JSON.stringify(prepared)) ||
    (value.role !== 'worker' && value.role !== 'abandoned') || !utc(value.claimedUtc) || !identifier(value.instanceId) || !integer(value.pid, 2147483647) || value.pid === 0) {
    throw new Error('External operation worker does not bind its preparation');
  }
  return Object.freeze({ schemaVersion: 1, preparedSha256: value.preparedSha256, claimedUtc: value.claimedUtc, instanceId: value.instanceId, pid: value.pid, role: value.role });
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function identifier(value: unknown, maximum = 101): value is string {
  return typeof value === 'string' && value.length <= maximum && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value) &&
    !['constructor', 'prototype', '__proto__', 'active'].includes(value);
}

function integer(value: unknown, maximum: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= maximum;
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

function readRecord(path: string): unknown {
  const observed = lstatSync(path);
  if (!observed.isFile() || observed.size > maximumRecordBytes) {
    throw new Error('External operation record is not a bounded regular file');
  }
  const handle = openSync(path, 'r');
  try {
    const opened = fstatSync(handle);
    if (!opened.isFile() || opened.dev !== observed.dev || opened.ino !== observed.ino || opened.size !== observed.size) {
      throw new Error('External operation record changed while opening');
    }
    const buffer = Buffer.alloc(maximumRecordBytes + 1);
    let bytes = 0;
    while (bytes < buffer.length) {
      const count = readSync(handle, buffer, bytes, buffer.length - bytes, bytes);
      if (!count) {
        break;
      }
      bytes += count;
    }
    if (bytes !== opened.size || bytes > maximumRecordBytes || fstatSync(handle).size !== opened.size) {
      throw new Error('External operation record changed while reading');
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytes)));
  } finally {
    closeSync(handle);
  }
}

function record(input: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(input)) ||
    Reflect.ownKeys(input).length !== fields.length || fields.some(key => !Object.hasOwn(input, key) ||
      !Object.hasOwn(Object.getOwnPropertyDescriptor(input, key)!, 'value'))) {
    throw new Error('Invalid closed external operation record');
  }
  return input as Record<string, unknown>;
}

function sha256(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function syncDirectory(directory: string): void {
  // Windows does not expose portable directory fsync. File contents are still fsynced.
  if (process.platform !== 'win32') {
    const handle = openSync(directory, 'r');
    try {
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
  }
}

function utc(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function writeOnce(directory: string, path: string, value: unknown): void {
  const data = JSON.stringify(value) + '\n';
  if (Buffer.byteLength(data) > maximumRecordBytes) {
    throw new Error('External operation record exceeds byte bound');
  }
  const candidate = resolve(directory, `.candidate-${randomUUID()}.tmp`);
  const handle = openSync(candidate, 'wx', 0o600);
  try {
    try {
      writeFileSync(handle, data, 'utf8');
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    // No replacement, including concurrent preparation of the same operation key.
    linkSync(candidate, path);
    syncDirectory(directory);
  } finally {
    // A failed publication never falls back to overwrite or permits dispatch.
    unlinkSync(candidate);
  }
}

/** Strictly decode metadata; no deserialized record can recover a live approval. */
export function decodeExternalOperationBinding(input: unknown): ExternalOperationBinding {
  // Inspect the discriminator without executing a getter on untrusted input.
  const kind = input && typeof input === 'object' ? Object.getOwnPropertyDescriptor(input, 'kind')?.value : undefined;
  if (kind === 'native') {
    const value = record(input, ['kind', 'id', 'purpose']);
    if (!identifier(value.id) || (value.purpose !== 'manual-text' && value.purpose !== 'model-inventory')) {
      throw new Error('Invalid native external operation binding');
    }
    return Object.freeze({ kind, id: value.id, purpose: value.purpose });
  }
  if (kind !== 'task') {
    throw new Error('Invalid external operation binding kind');
  }
  const value = record(input, ['kind', 'execution', 'effectId', 'admissionId', 'grantId', 'inputSha256']);
  const execution = decodeIdentity(value.execution);
  if (execution.kind !== 'execution' || !identifier(value.effectId, 128) || !value.effectId.startsWith(`${execution.id}.`) ||
    !/^(0|[1-9][0-9]{0,7})$/.test(value.effectId.slice(execution.id.length + 1)) || !identifier(value.admissionId) ||
    !identifier(value.grantId) || !sha256(value.inputSha256)) {
    throw new Error('Invalid task external operation binding');
  }
  return Object.freeze({ kind, execution, effectId: value.effectId, admissionId: value.admissionId, grantId: value.grantId, inputSha256: value.inputSha256 });
}

/** Canonical wire intent validation is independent of provider response decoders. */
export function decodeExternalOperationIntent(input: unknown): ExternalOperationIntent {
  const value = record(input, ['schemaVersion', 'binding', 'operationId', 'adapter', 'providerFingerprint', 'origin', 'method', 'path', 'requestSha256', 'requestBytes']);
  const binding = decodeExternalOperationBinding(value.binding);
  const operationId = binding.kind === 'task' ? binding.effectId : binding.id;
  if (value.schemaVersion !== 1 || value.operationId !== operationId || !sha256(value.providerFingerprint) || !sha256(value.requestSha256) ||
    !integer(value.requestBytes, 512 * 1024) || typeof value.origin !== 'string' || value.origin.length > 128 ||
    (value.adapter !== 'ollama' && value.adapter !== 'openai-chat-local' && value.adapter !== 'openai-responses-local')) {
    throw new Error('Invalid external operation intent');
  }
  const endpoint = new URL(value.origin);
  const route = externalOperationRoute(value.adapter, binding.kind === 'native' && binding.purpose === 'model-inventory' ? 'inventory' : 'infer');
  if (endpoint.origin !== value.origin || endpoint.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(endpoint.hostname) ||
    value.method !== route.method || value.path !== route.path || (route.method === 'GET' ? value.requestBytes !== 0 || value.requestSha256 !== digest('') : value.requestBytes === 0)) {
    throw new Error('External operation exceeds the literal loopback route contract');
  }
  return Object.freeze({
    schemaVersion: 1, binding, operationId, adapter: value.adapter, providerFingerprint: value.providerFingerprint,
    origin: value.origin, method: route.method, path: route.path, requestSha256: value.requestSha256, requestBytes: value.requestBytes
  });
}

/** Derive the only admissible local route from the adapter and the host-selected purpose. */
export function externalOperationRoute(adapter: LocalOperationAdapter, purpose: 'infer' | 'inventory'): Readonly<{
  method: 'GET' | 'POST';
  path: string
}> {
  if (!['ollama', 'openai-chat-local', 'openai-responses-local'].includes(adapter) || !['infer', 'inventory'].includes(purpose)) {
    throw new Error('Unsupported local egress route');
  }
  if (purpose === 'inventory') {
    return Object.freeze({ method: 'GET', path: adapter === 'ollama' ? '/api/tags' : '/v1/models' });
  }
  return Object.freeze({ method: 'POST', path: adapter === 'ollama' ? '/api/chat' : adapter === 'openai-chat-local' ? '/v1/chat/completions' : '/v1/responses' });
}

/** Private append-only intent/observation journal. Each key can be prepared once.
 * Missing terminal evidence is unresolved, never proof that a remote effect did not occur.
 * Requires a trusted host-owned local filesystem with hard-link publication; not rollback-proof,
 * an OS sandbox, an authenticated audit log or global multi-process capacity fencing.
 */
export class ExternalOperationLedger {
  private readonly directory: string;

  constructor(taskStoreDirectory: string) {
    this.directory = resolve(taskStoreDirectory);
  }

  private location(create: boolean): {
    directory: string;
    namespaceSha256: string
  } | undefined {
    let root: string;
    let directory: string;
    try {
      // The host owns and establishes the task-store root. Never create arbitrary
      // ancestor directories during egress or inspection.
      root = realpathSync.native(this.directory);
      directory = resolve(root, 'external-operations-v1');
      if (create) {
        mkdirSync(directory, { recursive: true, mode: 0o700 });
      }
      if (!lstatSync(directory).isDirectory() || realpathSync.native(directory) !== directory) {
        throw new Error('External operation history directory is not canonical');
      }
    } catch (error) {
      if (!create && missing(error)) {
        return undefined;
      }
      throw error;
    }
    const namespaceSha256 = digest(JSON.stringify(['alphanso.workspace.storage.v1', root]));
    const markerPath = resolve(directory, namespaceName);
    if (create) {
      syncDirectory(root);
      try {
        lstatSync(markerPath);
      } catch (error) {
        if (!missing(error)) {
          throw error;
        }
        if (readdirSync(directory).length) {
          throw new Error('External operation history has no namespace marker; owner review is required');
        }
        try {
          writeOnce(directory, markerPath, { schemaVersion: 1, namespaceSha256 });
        } catch (publication) {
          if ((publication as NodeJS.ErrnoException)?.code !== 'EEXIST') {
            throw publication;
          }
          // A concurrent creator may have published the same namespace first.
        }
      }
    }
    const marker = record(readRecord(markerPath), ['schemaVersion', 'namespaceSha256']);
    if (marker.schemaVersion !== 1 || marker.namespaceSha256 !== namespaceSha256) {
      throw new Error('External operation history belongs to another workspace namespace');
    }
    return { directory, namespaceSha256 };
  }

  private observationWriter(prepared: PreparedExternalOperation, worker?: ExternalOperationWorker): (outcome: ExternalOperationOutcome) => void {
    const preparedSha256 = digest(JSON.stringify(prepared));
    const key = digest(prepared.intent.operationId);
    let closed = false;
    return outcome => {
      if (closed) {
        throw new Error('External operation observation is already closed');
      }
      closed = true;
      const current = this.location(false);
      if (!current || current.namespaceSha256 !== prepared.namespaceSha256 ||
        digest(JSON.stringify(decodePrepared(readRecord(resolve(current.directory, `${key}.intent.json`)), current.namespaceSha256))) !== preparedSha256) {
        throw new Error('External operation preparation changed before observation');
      }
      if (worker && JSON.stringify(decodeWorker(readRecord(resolve(current.directory, `${key}.worker.json`)), prepared)) !== JSON.stringify(worker)) {
        throw new Error('External operation worker claim changed before observation');
      }
      const observed: ObservedExternalOperation = Object.freeze({ schemaVersion: 1, preparedSha256, observedUtc: new Date().toISOString(), outcome: decodeOutcome(outcome) });
      writeOnce(current.directory, resolve(current.directory, `${key}.observation.json`), observed);
    };
  }

  private prepareRecord(input: ExternalOperationIntent, handoff?: ExternalOperationHandoff): PreparedExternalOperation {
    const intent = decodeExternalOperationIntent(input);
    const location = this.location(true)!;
    assertNamespace(intent, location.namespaceSha256);
    const names = readdirSync(location.directory);
    const key = digest(intent.operationId);
    const preparedName = `${key}.intent.json`;
    const preparedPath = resolve(location.directory, preparedName);
    const refuseExisting = (): never => {
      const previous = decodePrepared(readRecord(preparedPath), location.namespaceSha256);
      throw new ExternalOperationConflict(JSON.stringify(previous.intent) === JSON.stringify(intent) ? 'duplicate' : 'different-intent');
    };
    if (names.includes(preparedName)) {
      refuseExisting();
    }
    if (names.includes(`${key}.observation.json`) || names.includes(`${key}.worker.json`)) {
      throw new Error('External operation history has an orphan observation or worker');
    }
    if (names.filter(name => name.endsWith('.intent.json')).length >= maximumRecords || names.length >= maximumRecords * 3 + 129 ||
      names.some(name => name !== namespaceName && !/^[a-f0-9]{64}\.(intent|observation|worker)\.json$/.test(name) && !/^\.candidate-[a-f0-9-]+\.tmp$/.test(name))) {
      throw new Error('External operation history capacity or integrity requires owner review');
    }
    const preparedUtc = new Date().toISOString();
    const prepared: PreparedExternalOperation = Object.freeze({
      schemaVersion: 1, namespaceSha256: location.namespaceSha256, intent, preparedUtc,
      ...(handoff ? { handoff: decodeHandoff(handoff, preparedUtc) } : {})
    });
    try {
      writeOnce(location.directory, preparedPath, prepared);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') {
        refuseExisting();
      }
      throw error;
    }
    return prepared;
  }

  /** Consume a live secret and publish an exclusive worker claim before opening a socket.
   * Neither inspection, a PID nor a retained commitment can reconstruct this capability.
   */
  public claimHandoff(input: ExternalOperationIntent, capability: string, role: ExternalOperationWorker['role'] = 'worker'): Readonly<{
    prepared: PreparedExternalOperation;
    finish(outcome: ExternalOperationOutcome): void;
  }> {
    const intent = decodeExternalOperationIntent(input);
    const location = this.location(false);
    if (!location || !sha256(capability) || !['worker', 'abandoned'].includes(role)) {
      throw new Error('External operation handoff is unavailable');
    }
    const key = digest(intent.operationId);
    const prepared = decodePrepared(readRecord(resolve(location.directory, `${key}.intent.json`)), location.namespaceSha256);
    if (!prepared.handoff || prepared.handoff.capabilitySha256 !== digest(capability) || JSON.stringify(prepared.intent) !== JSON.stringify(intent)) {
      throw new Error('External operation handoff differs from its preparation');
    }
    try {
      lstatSync(resolve(location.directory, `${key}.observation.json`));
      throw new Error('External operation already has an observation');
    } catch (error) {
      if (!missing(error)) {
        throw error;
      }
    }
    const worker: ExternalOperationWorker = Object.freeze({
      schemaVersion: 1, preparedSha256: digest(JSON.stringify(prepared)),
      claimedUtc: new Date().toISOString(), instanceId: randomUUID(), pid: process.pid, role
    });
    writeOnce(location.directory, resolve(location.directory, `${key}.worker.json`), worker);
    const finish = this.observationWriter(prepared, worker);
    return Object.freeze({
      prepared, finish: (outcome: ExternalOperationOutcome) => {
        if (role === 'abandoned' && outcome.kind !== 'not-dispatched') {
          throw new Error('Abandoned handoff cannot observe a dispatch');
        }
        finish(outcome);
      }
    });
  }

  /** Bounded private inspection. No history or permission is created by reading. */
  public inspect(): readonly ExternalOperationRecord[] {
    const location = this.location(false);
    if (!location) {
      return Object.freeze([]);
    }
    const names = readdirSync(location.directory);
    if (names.length > maximumRecords * 3 + 129 || names.some(name => name !== namespaceName && !/^[a-f0-9]{64}\.(intent|observation|worker)\.json$/.test(name) && !/^\.candidate-[a-f0-9-]+\.tmp$/.test(name))) {
      throw new Error('External operation history contains unexpected entries or exceeds capacity');
    }
    const intents = names.filter(name => name.endsWith('.intent.json')).sort();
    const keys = new Set(intents.map(name => name.slice(0, 64)));
    if (intents.length > maximumRecords || names.some(name => (name.endsWith('.observation.json') || name.endsWith('.worker.json')) && !keys.has(name.slice(0, 64)))) {
      throw new Error('External operation history contains orphan observations or exceeds capacity');
    }
    const records = intents.map(name => {
      const prepared = decodePrepared(readRecord(resolve(location.directory, name)), location.namespaceSha256);
      const key = digest(prepared.intent.operationId);
      if (name !== `${key}.intent.json`) {
        throw new Error('External operation file does not bind its identity');
      }
      let observation: ObservedExternalOperation | undefined;
      try {
        observation = decodeObservation(readRecord(resolve(location.directory, `${key}.observation.json`)), prepared);
      } catch (error) {
        if (!missing(error)) {
          throw error;
        }
      }
      let worker: ExternalOperationWorker | undefined;
      try {
        worker = decodeWorker(readRecord(resolve(location.directory, `${key}.worker.json`)), prepared);
      } catch (error) {
        if (!missing(error)) {
          throw error;
        }
      }
      if (prepared.handoff && observation && (!worker || worker.role === 'abandoned' && observation.outcome.kind !== 'not-dispatched')) {
        throw new Error('Delegated observation has no retained worker claim');
      }
      const result: ExternalOperationRecord = Object.freeze({
        prepared, ...(observation ? { observation } : {}),
        ...(worker ? { worker } : {}), state: observation?.outcome.kind ?? 'prepared-unresolved'
      });
      return result;
    });
    return Object.freeze(records);
  }

  /** Publish exact intent before an external effect. Only the live returned closure may record its observation.
   * An identical key is not a retry token: refuse even a byte-identical second preparation.
   */
  public prepare(input: ExternalOperationIntent): (outcome: ExternalOperationOutcome) => void {
    return this.observationWriter(this.prepareRecord(input));
  }

  /** Transfer only one live, bounded operation to the bundled supervisor. The secret is never stored.
   * The caller may abandon before sending the secret; after attempting the handoff only the worker
   * can record its outcome. A prepared record alone cannot be used to start or replay work.
   */
  public prepareHandoff(input: ExternalOperationIntent, deadlineUtc: string): Readonly<{
    capability: string;
    abandon(): void;
  }> {
    if (decodeExternalOperationIntent(input).binding.kind !== 'task') {
      throw new Error('Only task-bound inference supports independent supervision');
    }
    const capability = randomBytes(32).toString('hex');
    const prepared = this.prepareRecord(input, { capabilitySha256: digest(capability), deadlineUtc });
    return Object.freeze({ capability, abandon: () => this.claimHandoff(prepared.intent, capability, 'abandoned').finish({ kind: 'not-dispatched' }) });
  }
}

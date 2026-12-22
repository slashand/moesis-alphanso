import { decodeTaskExecutionContract } from './execution-context.js';
import type { TaskExecutionContract } from './execution-context.js';
import { decodeExecutionIdentity } from './identity.js';
import type { ExecutionIdentity } from './identity.js';
import type { StoreState, Task } from './protocol.js';

export type ExecutionBoundary = 'compiler-adopt' | 'compiler-dispatch' | 'discussion-adopt' | 'edit-apply' |
  'edit-stage' | 'infer' | 'plan-save' | 'tests-adopt';

/** Immutable journal metadata, NOT a bearer credential or a restorable permission. */
export type ExecutionGrant = Readonly<{
  boundaries: readonly ExecutionBoundary[];
  contract: TaskExecutionContract;
  execution: ExecutionIdentity;
  expiresUtc: string;
  id: string;
  issuedUtc: string;
  maximumOutputTokens: number;
  maximumPromptBytes: number;
  maximumRequests: number;
  origin: string;
  principal: 'local-developer';
  providerFingerprint: string;
  providerId: string;
  providerRevision: number;
  purpose: 'engineering' | 'task-discussion';
  schemaVersion: 1;
  taskRevision: number;
}>;

const boundaries: readonly ExecutionBoundary[] = [
  'compiler-adopt', 'compiler-dispatch', 'discussion-adopt', 'edit-apply', 'edit-stage', 'infer', 'plan-save', 'tests-adopt'
];
const maximumLifetimeMs = 20 * 60 * 1000;

function identifier(input: unknown): input is string {
  return typeof input === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(input) &&
    !['active', 'constructor', 'prototype', '__proto__'].includes(input);
}

function integer(input: unknown, minimum: number, maximum: number): input is number {
  return typeof input === 'number' && Number.isSafeInteger(input) && input >= minimum && input <= maximum;
}

function ownRecord(input: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input) || ![Object.prototype, null].includes(Object.getPrototypeOf(input)) ||
    Reflect.ownKeys(input).length !== fields.length || fields.some(key => !Object.hasOwn(input, key) ||
      !Object.hasOwn(Object.getOwnPropertyDescriptor(input, key)!, 'value'))) {
    throw new Error('Invalid closed execution grant fields');
  }
  return input as Record<string, unknown>;
}

function sha256(input: unknown): input is string {
  return typeof input === 'string' && /^[a-f0-9]{64}$/.test(input);
}

function utc(input: unknown): input is string {
  return typeof input === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(input) &&
    Number.isFinite(Date.parse(input)) && new Date(input).toISOString() === input;
}

/** Strict detached metadata decoder; possessing this value cannot recreate a live grant. */
export function decodeExecutionGrant(input: unknown): ExecutionGrant {
  const value = ownRecord(input, [
    'schemaVersion', 'id', 'principal', 'execution', 'contract', 'taskRevision', 'providerId', 'providerRevision',
    'providerFingerprint', 'origin', 'purpose', 'boundaries', 'maximumRequests', 'maximumOutputTokens', 'maximumPromptBytes', 'issuedUtc', 'expiresUtc'
  ]);
  const rawExecution = ownRecord(value.execution, ['schemaVersion', 'kind', 'id', 'workspaceId', 'conversationId', 'taskId']);
  if (!identifier(rawExecution.id) || !identifier(rawExecution.taskId)) {
    throw new Error('Invalid execution grant identity');
  }
  const execution = decodeExecutionIdentity(rawExecution, rawExecution.id, rawExecution.taskId);
  const contract = decodeTaskExecutionContract(value.contract);
  const purpose = value.purpose;
  if (value.schemaVersion !== 1 || !identifier(value.id) || value.principal !== 'local-developer' || contract.taskId !== execution.taskId ||
    !identifier(value.providerId) || !sha256(value.providerFingerprint) || !integer(value.taskRevision, 0, Number.MAX_SAFE_INTEGER) ||
    !integer(value.providerRevision, 0, Number.MAX_SAFE_INTEGER) || (purpose !== 'engineering' && purpose !== 'task-discussion') ||
    !integer(value.maximumRequests, 1, purpose === 'task-discussion' ? 1 : 16) ||
    value.maximumOutputTokens !== (purpose === 'task-discussion' ? 1024 : 4096) || value.maximumPromptBytes !== 64000 ||
    !utc(value.issuedUtc) || !utc(value.expiresUtc) || Date.parse(value.expiresUtc) <= Date.parse(value.issuedUtc) ||
    Date.parse(value.expiresUtc) - Date.parse(value.issuedUtc) > maximumLifetimeMs || typeof value.origin !== 'string') {
    throw new Error('Invalid execution grant metadata');
  }
  // A local server's literal loopback origin, or a hosted service's HTTPS origin; the provider fingerprint binds the
  // exact address under it, so a changed destination is a different grant.
  const endpoint = new URL(value.origin);
  if (endpoint.origin !== value.origin || !(endpoint.protocol === 'https:' || endpoint.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(endpoint.hostname))) {
    throw new Error('Execution grant must bind a canonical loopback or HTTPS origin');
  }
  const scope = value.boundaries;
  if (!Array.isArray(scope) || scope.length < 1 || scope.length > boundaries.length || Reflect.ownKeys(scope).length !== scope.length + 1 ||
    Array.from({ length: scope.length }, (_, index) => index).some(index => !Object.hasOwn(scope, index) ||
      !Object.hasOwn(Object.getOwnPropertyDescriptor(scope, index)!, 'value')) ||
    scope.some(entry => !boundaries.includes(entry)) || new Set(scope).size !== scope.length || !scope.includes('infer') ||
    purpose === 'task-discussion' && (scope.length !== 2 || !scope.includes('discussion-adopt')) ||
    purpose === 'engineering' && (scope.includes('discussion-adopt') || !scope.includes('plan-save')) ||
    scope.includes('edit-apply') !== scope.includes('edit-stage') || scope.includes('compiler-adopt') !== scope.includes('compiler-dispatch')) {
    throw new Error('Invalid attenuated execution grant scope');
  }
  return Object.freeze({
    schemaVersion: 1, id: value.id, principal: 'local-developer', execution, contract,
    taskRevision: value.taskRevision, providerId: value.providerId, providerRevision: value.providerRevision,
    providerFingerprint: value.providerFingerprint, origin: value.origin, purpose,
    boundaries: Object.freeze([...scope].sort()) as readonly ExecutionBoundary[], maximumRequests: value.maximumRequests,
    maximumOutputTokens: purpose === 'task-discussion' ? 1024 : 4096, maximumPromptBytes: 64000, issuedUtc: value.issuedUtc, expiresUtc: value.expiresUtc
  });
}

/** Absence preserves the historic revision-zero store format. A tombstone prevents provider ABA. */
export function providerAuthorityRevision(state: StoreState, providerId: string): number {
  const revision = Object.hasOwn(state.providerRevisions ?? {}, providerId) ? state.providerRevisions![providerId] : 0;
  if (!integer(revision, 0, state.revision)) {
    throw new Error('Invalid provider authority revision');
  }
  return revision;
}

/** A task's durable revocation generation is separate from source and acceptance progress. */
export function taskAuthorityRevision(task: Task): number {
  const revision = task.authorityRevision ?? 0;
  if (!integer(revision, 0, Number.MAX_SAFE_INTEGER)) {
    throw new Error('Invalid task authority revision');
  }
  return revision;
}

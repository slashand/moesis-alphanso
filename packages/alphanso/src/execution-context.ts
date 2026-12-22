import { createHash } from 'node:crypto';
import { decodeReadContextReferences } from './read-context.js';
import { taskIntelligenceFingerprint } from './task-profile.js';
import type { Task } from './protocol.js';

/** Versioned, detached reference to one host-owned task execution contract.
 * This is not a grant, identity of a canonical filesystem root, or proof of isolation.
 * The host must compare it with current authoritative state before every actual effect.
 */
export type TaskExecutionContract = Readonly<{
  schemaVersion: 1;
  taskId: string;
  sha256: string
}>;

const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const identifier = (value: unknown): value is string => typeof value === 'string' &&
  /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(value) && !['constructor', 'prototype', '__proto__'].includes(value);
const sha256 = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const uri = (value: unknown): value is string => typeof value === 'string' && /^(file|untitled):/.test(value) && value.length <= 32000;
function set<Value extends string>(values: readonly Value[], valid: (value: unknown) => boolean, maximum = 512): Value[] {
  if (!Array.isArray(values) || values.length > maximum || Array.from({ length: values.length }, (_, index) => index).some(index => !Object.hasOwn(values, index) || !valid(values[index])))
    throw new Error('Invalid execution contract scope');
  return [...new Set(values)].sort();
}

/** Capture only stable approved requirements. Source revisions, plan text, evidence, task state
 * and prerequisite acceptance can legitimately evolve during a run and have separate guards.
 * Set ordering is immaterial; read context ordering remains significant to the outgoing payload.
 * No credentials, source text, objective text or raw authority are retained in the reference.
 * Input must be a host-owned Task, not model output. Invalid scope is rejected synchronously.
 */
export function captureTaskExecutionContract(task: Task): TaskExecutionContract {
  if (!identifier(task.id) || typeof task.objective !== 'string' || !task.objective.trim() || task.objective.length > 32000 ||
    !['inspect', 'plan', 'implement', 'review'].includes(task.policy) || !uri(task.snapshot?.uri) || task.authority?.egress !== 'denied')
    throw new Error('Invalid task execution contract');
  const actions = set(task.authority.actions, value => ['inspect', 'check', 'edit', 'execute'].includes(value as string));
  const files = set(task.authority.files, uri);
  const requiredEvidence = set(task.requiredEvidence, value => ['compiler', 'tests', 'visual', 'review', 'plan'].includes(value as string));
  const prerequisites = set(task.prerequisites ?? [], identifier, 64);
  const keys = task.authority.fileKeys;
  let fileKeys: [string, string][] | null = null;
  if (keys !== undefined) {
    if (!keys || typeof keys !== 'object' || Array.isArray(keys) || Object.keys(keys).length !== files.length ||
      files.some(file => !Object.hasOwn(keys, file) || !sha256(keys[file])))
      throw new Error('Invalid execution contract canonical file claims');
    fileKeys = files.map(file => [file, keys[file]]);
  }
  const readContext = decodeReadContextReferences(task.workspace?.readContext ?? []);
  return Object.freeze({
    schemaVersion: 1, taskId: task.id, sha256: digest({
      schemaVersion: 1, kind: 'alphanso-task-execution-contract',
      taskId: task.id, objective: task.objective, policy: task.policy, primaryUri: task.snapshot.uri,
      authority: { actions, files, fileKeys, egress: 'denied' }, requiredEvidence, prerequisites,
      readContext, intelligenceSha256: taskIntelligenceFingerprint(task)
    })
  });
}

/** Decode retained metadata only. A digest never reconstructs authority or permits replay. */
export function decodeTaskExecutionContract(input: unknown): TaskExecutionContract {
  if (!input || typeof input !== 'object' || Array.isArray(input) || ![Object.prototype, null].includes(Object.getPrototypeOf(input)) ||
    Reflect.ownKeys(input).length !== 3 || ['schemaVersion', 'taskId', 'sha256'].some(key => !Object.hasOwn(input, key) ||
      !Object.hasOwn(Object.getOwnPropertyDescriptor(input, key)!, 'value')))
    throw new Error('Invalid task execution contract reference');
  const value = input as Record<string, unknown>;
  if (value.schemaVersion !== 1 || !identifier(value.taskId) || !sha256(value.sha256))
    throw new Error('Invalid task execution contract reference');
  return Object.freeze({ schemaVersion: 1, taskId: value.taskId, sha256: value.sha256 });
}

/** Stable version-one contract digest for comparison at trusted host boundaries. */
export function taskExecutionContractFingerprint(task: Task): string {
  return captureTaskExecutionContract(task).sha256;
}

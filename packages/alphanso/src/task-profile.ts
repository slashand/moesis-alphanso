import { createHash } from 'node:crypto';
import { decodeIntelligenceProfile, decodeStore } from './codec.js';
import { validateProfile } from './configuration.js';
import type { Command, IntelligenceProfile, StoreState, Task } from './protocol.js';

export const MAXIMUM_TASK_INTELLIGENCE_REVISION = 10000;
export type TaskIntelligenceCapture = Readonly<{
  schemaVersion: 1;
  revision: number;
  profile: IntelligenceProfile | null
}>;
export type TaskProfileChangePlan = Readonly<{
  taskId: string;
  profileId: string | null;
  noChanges: boolean;
  before: TaskIntelligenceCapture;
  after: TaskIntelligenceCapture;
  command: Extract<Command, {
    type: 'set-task-profile'
  }>
}>;

function freeze<Value>(value: Value): Value {
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value))
      freeze(entry);
    Object.freeze(value);
  }
  return value;
}

function identity(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(value) || ['constructor', 'prototype', '__proto__'].includes(value))
    throw new Error('Invalid task profile identity');
  return value;
}

function canonicalProfile(profile: IntelligenceProfile | null) {
  return profile === null ? null : {
    ...profile, capabilities: [...profile.capabilities].sort(),
    ...(profile.providerPool === undefined ? {} : { providerPool: [...profile.providerPool].sort() })
  };
}

function profileIdentity(profile: IntelligenceProfile | null): string {
  return JSON.stringify(canonicalProfile(profile));
}
/** Strict host-supplied requirements reference. Null means the version-one default text requirements,
 * never unknown capability, provider readiness, immutable model identity, permission or engineering proof.
 */
export function decodeTaskIntelligence(input: unknown): TaskIntelligenceCapture {
  if (!input || typeof input !== 'object' || Array.isArray(input) || ![Object.prototype, null].includes(Object.getPrototypeOf(input)) ||
    Reflect.ownKeys(input).length !== 3 || ['schemaVersion', 'revision', 'profile'].some(key => !Object.hasOwn(input, key)) ||
    Reflect.ownKeys(input).some(key => typeof key !== 'string' || !Object.hasOwn(Object.getOwnPropertyDescriptor(input, key)!, 'value')))
    throw new Error('Unknown or missing task intelligence capture fields');
  const value = input as Record<string, unknown>;
  if (value.schemaVersion !== 1 || typeof value.revision !== 'number' || !Number.isSafeInteger(value.revision) || value.revision < 0 ||
    value.revision > MAXIMUM_TASK_INTELLIGENCE_REVISION)
    throw new Error('Invalid task intelligence capture revision');
  const profile = value.profile === null ? null : decodeIntelligenceProfile(value.profile);
  const result: TaskIntelligenceCapture = { schemaVersion: 1, revision: value.revision, profile };
  // Fits the largest valid profile: up to 4000 characters of standing instructions, which JSON may escape to six bytes each.
  if (Buffer.byteLength(JSON.stringify(result)) > 32768)
    throw new Error('Task intelligence capture exceeds 32 KiB');
  return freeze(result);
}
/** Capture current immutable profile contents; the absent legacy change marker is revision zero. */
export function captureTaskIntelligence(task: Pick<Task, 'intelligence' | 'intelligenceRevision'>): TaskIntelligenceCapture {
  if (Object.hasOwn(task, 'intelligenceRevision') && (!Number.isSafeInteger(task.intelligenceRevision) ||
    typeof task.intelligenceRevision !== 'number' || task.intelligenceRevision < 1 || task.intelligenceRevision > MAXIMUM_TASK_INTELLIGENCE_REVISION))
    throw new Error('Invalid retained task intelligence revision');
  return decodeTaskIntelligence({ schemaVersion: 1, revision: task.intelligenceRevision ?? 0, profile: task.intelligence ?? null });
}
/** Revision participates even when A→B→A restores identical requirements. Set ordering alone does not revoke a grant. */
export function taskIntelligenceFingerprint(task: Pick<Task, 'intelligence' | 'intelligenceRevision'>): string {
  const captured = captureTaskIntelligence(task);
  return createHash('sha256').update(JSON.stringify({
    schemaVersion: captured.schemaVersion, revision: captured.revision,
    profile: canonicalProfile(captured.profile)
  })).digest('hex');
}
/** Plan a metadata-only correction. Native callers skip persistence for noChanges and still require their own
 * review/CAS before applying; neither a saved profile nor this plan authorizes any provider or tool effect.
 */
export function planTaskProfileChange(state: StoreState, taskId: string, profileId: string | null): TaskProfileChangePlan {
  identity(taskId);
  if (profileId !== null)
    identity(profileId);
  const checked = decodeStore(state);
  const task = checked.tasks[taskId];
  if (!task)
    throw new Error('Task is unavailable');
  if (task.state === 'cancelled')
    throw new Error('Cancelled tasks cannot change intelligence profiles');
  const before = captureTaskIntelligence(task);
  const profile = profileId === null ? null : checked.configuration.profiles[profileId];
  if (profile === undefined)
    throw new Error('Choose an existing registered intelligence profile');
  if (profile !== null) {
    validateProfile(profile, checked.providers);
    if (profile.intent !== task.policy)
      throw new Error('Task profile intent must match the existing task policy');
  }
  const selected = profile === null ? null : decodeIntelligenceProfile(profile);
  const noChanges = profileIdentity(before.profile) === profileIdentity(selected);
  if (!noChanges && before.revision >= MAXIMUM_TASK_INTELLIGENCE_REVISION)
    throw new Error('Task intelligence revision bound reached; current data was preserved');
  const after = noChanges ? before : decodeTaskIntelligence({ schemaVersion: 1, revision: before.revision + 1, profile: selected });
  return freeze({ taskId, profileId, noChanges, before, after, command: { type: 'set-task-profile', taskId, profileId } });
}

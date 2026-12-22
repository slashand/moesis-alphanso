import type { Command, EvidenceKind, StoreState, Task, WorkPackageMembership } from './protocol.js';

export const MAXIMUM_WORK_PACKAGE_ITEMS = 4;
export const MAXIMUM_WORK_PACKAGE_PROPOSAL_BYTES = 32 * 1024;
export const MAXIMUM_WORK_PACKAGE_COMMAND_BYTES = 256 * 1024;
export type WorkPackageNode = Readonly<{
  key: string;
  objective: string;
  requiredEvidence: readonly EvidenceKind[];
  dependsOn: readonly string[]
}>;
/** Untrusted suggested work only; contains no source binding, policy, authority or executable operation. */
export type WorkPackageProposal = Readonly<{
  schemaVersion: 1;
  nodes: readonly WorkPackageNode[]
}>;
type PackageCommand = Extract<Command, {
  type: 'create-package'
}>;

function closed(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    required.some(key => !Object.hasOwn(value, key)) || Reflect.ownKeys(value).some(key => typeof key !== 'string' ||
      ![...required, ...optional].includes(key) || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!, 'value')))
    throw new Error('Unknown or missing work package fields');
  return value as Record<string, unknown>;
}

function identifier(value: unknown, maximum: number): string {
  if (typeof value !== 'string' || value.length > maximum || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value) || ['constructor', 'prototype', '__proto__'].includes(value))
    throw new Error('Invalid work package identity');
  return value;
}

function list(value: unknown, maximum: number): unknown[] {
  if (!Array.isArray(value) || value.length > maximum || Reflect.ownKeys(value).length !== value.length + 1 ||
    Array.from({ length: value.length }, (unused, index) => index).some(index => !Object.hasOwn(value, index) ||
      !Object.hasOwn(Object.getOwnPropertyDescriptor(value, index)!, 'value')))
    throw new Error('Work package requires a dense bounded list');
  return value;
}

function freeze<Value>(value: Value): Value {
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value))
      freeze(entry);
    Object.freeze(value);
  }
  return value;
}
/** Bound and reject non-JSON data before serialization or invoking the existing task decoder. */
function dataBytes(input: unknown, maximumBytes: number): number {
  let nodes = 0;
  const active = new Set<object>();
  function visit(value: unknown, depth: number): void {
    if (++nodes > 16384 || depth > 24)
      throw new Error('Work package structure exceeds its bound');
    if (typeof value === 'string') {
      if (Buffer.byteLength(value) > maximumBytes || Buffer.from(value).toString('utf8') !== value || value.includes('\0'))
        throw new Error('Invalid work package UTF8 text');
      return;
    }
    if (value === null || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value))
      return;
    if (!value || typeof value !== 'object' || active.has(value))
      throw new Error('Work package must contain finite acyclic JSON data');
    active.add(value);
    if (Array.isArray(value))
      for (const entry of list(value, 16384))
        visit(entry, depth + 1);
    else {
      if (![Object.prototype, null].includes(Object.getPrototypeOf(value)))
        throw new Error('Invalid work package object prototype');
      for (const key of Reflect.ownKeys(value)) {
        const property = Object.getOwnPropertyDescriptor(value, key)!;
        if (typeof key !== 'string' || !Object.hasOwn(property, 'value'))
          throw new Error('Work package forbids accessors and symbol fields');
        visit(key, depth + 1);
        visit(property.value, depth + 1);
      }
    }
    active.delete(value);
  }
  visit(input, 0);
  const bytes = Buffer.byteLength(JSON.stringify(input));
  if (bytes > maximumBytes)
    throw new Error('Work package serialized byte bound exceeded');
  return bytes;
}

function inputValue(input: unknown, maximumBytes: number): unknown {
  if (input instanceof Uint8Array) {
    if (input.byteLength > maximumBytes)
      throw new Error('Work package input byte bound exceeded');
    input = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(input);
  }
  if (typeof input === 'string') {
    if (Buffer.byteLength(input) > maximumBytes || Buffer.from(input).toString('utf8') !== input)
      throw new Error('Work package input byte bound exceeded');
    input = JSON.parse(input.startsWith('\uFEFF') ? input.slice(1) : input);
  }
  dataBytes(input, maximumBytes);
  return input;
}
/** Decode a portable proposal, never an importable grant or accepted plan. Local keys are scoped to this proposal. */
export function decodeWorkPackageProposal(input: unknown): WorkPackageProposal {
  const value = closed(inputValue(input, MAXIMUM_WORK_PACKAGE_PROPOSAL_BYTES), ['schemaVersion', 'nodes']);
  if (value.schemaVersion !== 1)
    throw new Error('Unsupported work package proposal version');
  const nodes = list(value.nodes, MAXIMUM_WORK_PACKAGE_ITEMS).map(input => {
    const node = closed(input, ['key', 'objective', 'requiredEvidence', 'dependsOn']);
    const key = identifier(node.key, 64);
    if (typeof node.objective !== 'string' || !node.objective.trim() || node.objective.length > 4000 || Buffer.byteLength(node.objective) > 16000)
      throw new Error('Invalid work package objective');
    const requiredEvidence = list(node.requiredEvidence, 5).map(kind => {
      if (typeof kind !== 'string' || !['compiler', 'tests', 'visual', 'review', 'plan'].includes(kind))
        throw new Error('Unknown work package acceptance kind');
      return kind as EvidenceKind;
    });
    const dependsOn = list(node.dependsOn, MAXIMUM_WORK_PACKAGE_ITEMS - 1).map(key => identifier(key, 64));
    if (!requiredEvidence.length || new Set(requiredEvidence).size !== requiredEvidence.length || new Set(dependsOn).size !== dependsOn.length || dependsOn.includes(key))
      throw new Error('Invalid work package acceptance or dependencies');
    return { key, objective: node.objective, requiredEvidence, dependsOn };
  });
  if (!nodes.length || new Set(nodes.map(node => node.key)).size !== nodes.length)
    throw new Error('Empty or duplicate work package nodes');
  const remaining = new Map(nodes.map(node => [node.key, node]));
  const completed = new Set<string>();
  if (nodes.some(node => node.dependsOn.some(key => !remaining.has(key))))
    throw new Error('Missing local work package dependency');
  while (remaining.size) {
    const ready = [...remaining.values()].filter(node => node.dependsOn.every(key => completed.has(key)));
    if (!ready.length)
      throw new Error('Work package dependency cycle');
    for (const node of ready) {
      remaining.delete(node.key);
      completed.add(node.key);
    }
  }
  return freeze({ schemaVersion: 1, nodes });
}
/** Grouping only: no parent, delegated authority, aggregate acceptance or cancellation propagation. */
export function decodeWorkPackageMembership(input: unknown): WorkPackageMembership {
  const value = closed(input, ['id', 'key']);
  return Object.freeze({ id: identifier(value.id, 101), key: identifier(value.key, 64) });
}
/** Internal codec adapter reuses the canonical task decoder rather than introducing another task schema. */
export function decodeWorkPackageCommand(input: unknown, decodeTask: (input: unknown) => Task): PackageCommand {
  const value = closed(inputValue(input, MAXIMUM_WORK_PACKAGE_COMMAND_BYTES), ['type', 'packageId', 'items']);
  if (value.type !== 'create-package')
    throw new Error('Invalid work package command');
  const packageId = identifier(value.packageId, 101);
  const items = list(value.items, MAXIMUM_WORK_PACKAGE_ITEMS).map(input => {
    const item = closed(input, ['key', 'task'], ['profileId']);
    const task = decodeTask(item.task);
    identifier(task.id, 101);
    if (task.workPackage !== undefined)
      throw new Error('Work package membership is assigned by atomic creation only');
    return { key: identifier(item.key, 64), task, ...(Object.hasOwn(item, 'profileId') ? { profileId: identifier(item.profileId, 101) } : {}) };
  });
  if (!items.length || new Set(items.map(item => item.key)).size !== items.length || new Set(items.map(item => item.task.id)).size !== items.length)
    throw new Error('Empty or duplicate work package items');
  return { type: 'create-package', packageId, items };
}
/** Topological local ordering; external prerequisites remain subject to existing task creation validation. */
export function orderedWorkPackageItems(items: PackageCommand['items']): PackageCommand['items'] {
  const remaining = [...items];
  const localIds = new Set(items.map(item => item.task.id));
  const completed = new Set<string>();
  const result: PackageCommand['items'][number][] = [];
  while (remaining.length) {
    const index = remaining.findIndex(item => (item.task.prerequisites ?? []).every(id => !localIds.has(id) || completed.has(id)));
    if (index < 0)
      throw new Error('Work package dependency cycle');
    const [item] = remaining.splice(index, 1);
    result.push(item);
    completed.add(item.task.id);
  }
  return result;
}
/** Validate grouping identities in retained data without changing lifecycle or interpreting dependencies as hierarchy. */
export function validateWorkPackageGroups(tasks: StoreState['tasks']): void {
  const groups = new Map<string, Set<string>>();
  for (const task of Object.values(tasks))
    if (task.workPackage !== undefined) {
      const membership = decodeWorkPackageMembership(task.workPackage);
      const keys = groups.get(membership.id) ?? new Set<string>();
      if (keys.has(membership.key) || keys.size >= MAXIMUM_WORK_PACKAGE_ITEMS)
        throw new Error('Duplicate or excessive work package membership');
      keys.add(membership.key);
      groups.set(membership.id, keys);
    }
}
/** Detached inspection only. Membership does not imply engineering completion or permission to execute. */
export function workPackageTasks(state: Pick<StoreState, 'tasks'>, packageId: string): readonly Task[] {
  identifier(packageId, 101);
  validateWorkPackageGroups(state.tasks);
  return freeze(Object.values(state.tasks).filter(task => task.workPackage?.id === packageId).map(task => structuredClone(task)));
}

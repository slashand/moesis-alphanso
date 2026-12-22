import { createHash } from 'node:crypto';

/** Claims refer to canonical repository-relative paths in one host-observed namespace. */
export type AssignmentClaim = Readonly<{
  access: 'read' | 'write';
  path: string;
}>;
export type AssignmentState = 'pending' | 'running' | 'unknown' | 'completed' | 'failed';
export type AssignmentResources = Readonly<Record<string, number>>;
export type ParallelAssignment = Readonly<{
  claims: readonly AssignmentClaim[];
  dependsOn: readonly string[];
  id: string;
  priority: number;
  resources: AssignmentResources;
  scopeComplete: boolean;
  state: AssignmentState;
}>;
export type ParallelAssignmentInput = Readonly<{
  assignments: readonly ParallelAssignment[];
  capacity: AssignmentResources;
  observationSha256: string;
  realm: string;
  schemaVersion: 1;
}>;
export type AssignmentBlock = Readonly<{
  id: string;
  reason: 'dependency' | 'scope-unconfirmed' | 'collision' | 'capacity';
  references: readonly string[];
}>;
export type ParallelAssignmentPlan = Readonly<{
  blocked: readonly AssignmentBlock[];
  inputSha256: string;
  retained: readonly string[];
  schemaVersion: 1;
  selected: readonly string[];
  sha256: string;
}>;

function array(value: unknown, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max || Object.keys(value).length !== value.length || Array.from({ length: value.length }, (_, index) => index).some(index => !Object.hasOwn(value, index))) {
    throw new TypeError('Invalid scheduling array');
  }

  return value;
}

function canonicalPath(value: unknown): string {
  if (typeof value !== 'string' || value.length > 512 || !value.length) {
    throw new TypeError('Invalid scheduling path');
  }

  const segments = value.split('/');
  if (segments.some(segment => !/^[a-zA-Z0-9._-]+$(?![\s\S])/.test(segment) || segment.endsWith('.') || segment.toLowerCase() === '.git' || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(segment))) {
    throw new TypeError('Ambiguous or unsupported scheduling path');
  }

  return value.toLowerCase();
}

function collide(left: ParallelAssignment, right: ParallelAssignment): boolean {
  return left.claims.some(a => right.claims.some(b => (a.access === 'write' || b.access === 'write') && (a.path === b.path || a.path.startsWith(`${b.path}/`) || b.path.startsWith(`${a.path}/`))));
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function fields(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) {
    throw new TypeError('Invalid scheduling fields');
  }

  return value as Record<string, unknown>;
}

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value) || value.endsWith('\n') || value.endsWith('\r')) {
    throw new TypeError('Invalid scheduling identity');
  }

  return value;
}

function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 1_000_000_000) {
    throw new TypeError('Invalid scheduling quantity');
  }

  return value === 0 ? 0 : value;
}

function normalizeAssignment(value: unknown, capacity: AssignmentResources): ParallelAssignment {
  const data = fields(value, ['id', 'dependsOn', 'claims', 'scopeComplete', 'resources', 'priority', 'state']);
  if (typeof data.scopeComplete !== 'boolean' || !['pending', 'running', 'unknown', 'completed', 'failed'].includes(data.state as string)) {
    throw new TypeError('Invalid scheduling state');
  }

  const claims = unique(array(data.claims, 256).map(value => {
    const claim = fields(value, ['path', 'access']);
    if (claim.access !== 'read' && claim.access !== 'write') {
      throw new TypeError('Invalid scheduling access');
    }

    return Object.freeze({ path: canonicalPath(claim.path), access: claim.access });
  }), claim => claim.path);
  const resources = normalizeResources(data.resources);
  if (Object.keys(resources).some(key => !Object.hasOwn(capacity, key)) || !Object.values(resources).some(value => value > 0)) {
    throw new TypeError('Unknown or empty assignment resource claim');
  }

  return Object.freeze({ id: identifier(data.id), dependsOn: unique(array(data.dependsOn, 256).map(identifier), value => value), claims, scopeComplete: data.scopeComplete, resources, priority: integer(data.priority), state: data.state as AssignmentState });
}

function normalizeResources(value: unknown): AssignmentResources {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 32) {
    throw new TypeError('Invalid scheduling resource inventory');
  }

  const source = value as Record<string, unknown>;
  return Object.freeze(Object.fromEntries(Object.keys(source).sort(compare).map(key => [identifier(key), integer(source[key])])));
}

function unique<T>(values: T[], key: (value: T) => string): readonly T[] {
  values.sort((left, right) => compare(key(left), key(right)));
  if (values.some((value, index) => index > 0 && key(value) === key(values[index - 1]))) {
    throw new TypeError('Duplicate scheduling identity or path');
  }

  return Object.freeze(values);
}

function verifyGraph(assignments: readonly ParallelAssignment[], byId: ReadonlyMap<string, ParallelAssignment>): void {
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): void => {
    if (visiting.has(id)) {
      throw new TypeError('Cyclic scheduling dependencies');
    }

    if (!visited.has(id)) {
      const assignment = byId.get(id);
      if (!assignment) {
        throw new TypeError('Unknown scheduling dependency');
      }

      visiting.add(id);
      assignment.dependsOn.forEach(visit);
      visiting.delete(id);
      visited.add(id);
    }
  };
  assignments.forEach(value => visit(value.id));
}

/** Deterministic advisory admission. Active and unknown work retain claims; no dispatch or grant is created. */
export function planParallelAssignments(input: ParallelAssignmentInput): ParallelAssignmentPlan {
  const data = fields(input, ['schemaVersion', 'realm', 'observationSha256', 'capacity', 'assignments']);
  if (data.schemaVersion !== 1 || typeof data.observationSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(data.observationSha256) || data.observationSha256.length !== 64) {
    throw new TypeError('Invalid scheduling observation');
  }

  const capacity = normalizeResources(data.capacity);
  const assignments = unique(array(data.assignments, 256).map(value => normalizeAssignment(value, capacity)), value => value.id);
  if (assignments.reduce((total, value) => total + value.claims.length, 0) > 4096) {
    throw new TypeError('Scheduling path inventory exceeds its bound');
  }

  const byId = new Map(assignments.map(value => [value.id, value]));
  verifyGraph(assignments, byId);
  const active = assignments.filter(value => value.state === 'running' || value.state === 'unknown');
  const retained = Object.freeze(active.map(value => value.id));
  const admitted = [...active];
  const used = new Map(Object.keys(capacity).map(key => [key, 0]));
  const reserve = (assignment: ParallelAssignment): void => {
    for (const [key, value] of Object.entries(assignment.resources)) {
      used.set(key, used.get(key)! + value);
    }
  };
  active.forEach(reserve);
  const uncertain = active.filter(value => !value.scopeComplete).map(value => value.id);
  const conflicting = active.filter((value, index) => active.some((other, otherIndex) => index !== otherIndex && collide(value, other))).map(value => value.id);
  const overCapacity = Object.keys(capacity).filter(key => used.get(key)! > capacity[key]);
  const selected: string[] = [];
  const blocked: AssignmentBlock[] = [];
  const pending = assignments.filter(value => value.state === 'pending').sort((a, b) => b.priority - a.priority || compare(a.id, b.id));
  for (const assignment of pending) {
    const dependencies = assignment.dependsOn.filter(id => byId.get(id)!.state !== 'completed');
    const collisions = admitted.filter(other => collide(assignment, other)).map(other => other.id).sort(compare);
    const exhausted = Object.keys(capacity).filter(key => used.get(key)! + (Object.hasOwn(assignment.resources, key) ? assignment.resources[key] : 0) > capacity[key]);
    const block = (reason: AssignmentBlock['reason'], references: readonly string[]): void => {
      blocked.push(Object.freeze({ id: assignment.id, reason, references: Object.freeze([...new Set(references)].sort(compare)) }));
    };
    if (dependencies.length) {
      block('dependency', dependencies);
    } else if (!assignment.scopeComplete || uncertain.length) {
      block('scope-unconfirmed', [...(!assignment.scopeComplete ? [assignment.id] : []), ...uncertain]);
    } else if (collisions.length || conflicting.length) {
      block('collision', [...collisions, ...conflicting]);
    } else if (exhausted.length || overCapacity.length) {
      block('capacity', [...exhausted, ...overCapacity]);
    } else {
      selected.push(assignment.id);
      admitted.push(assignment);
      reserve(assignment);
    }
  }

  const inputSha256 = hash({ schemaVersion: 1, realm: identifier(data.realm), observationSha256: data.observationSha256, capacity, assignments });
  const body = { schemaVersion: 1 as const, inputSha256, retained, selected: Object.freeze(selected), blocked: Object.freeze(blocked) };
  return Object.freeze({ ...body, sha256: hash(body) });
}

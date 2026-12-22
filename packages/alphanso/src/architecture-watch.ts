import { createHash } from 'node:crypto';
import type { ProjectIndex, ProjectRelationshipKind } from './project-intelligence.js';
import { projectArea } from './project-map.js';

/** One source relationship as a baseline keeps it: consumer, dependency, kind and the line that states it. */
export type ArchitectureEdge = readonly [source: string, target: string, kind: ProjectRelationshipKind, line: number];

/** Every observed relationship of one project at one moment. */
export type ArchitectureSnapshot = Readonly<{
  indexIdentity: string;
  partial: boolean;
  edges: readonly ArchitectureEdge[];
  sha256: string;
}>;

/** A relationship that exists on one side of a comparison only. */
export type ArchitectureChange = Readonly<{
  source: string;
  target: string;
  kind: ProjectRelationshipKind;
  line: number;
  sourceModule: string;
  targetModule: string;
  /** True when no other relationship joined these two modules in the baseline. */
  newBetweenModules: boolean;
}>;

/** What changed since a baseline, with the modules each change can reach. */
export type ArchitectureDrift = Readonly<{
  added: readonly ArchitectureChange[];
  removed: readonly ArchitectureChange[];
  addedTotal: number;
  removedTotal: number;
  /** Modules that own a changed relationship, and modules that depend on them directly. */
  affectedModules: readonly {
    module: string;
    reason: 'changed' | 'consumer'
  }[];
  partial: boolean;
}>;

/**
 * A module boundary the developer defined: files under `from` must not depend on files under `to`.
 * Both are project-relative folders or files. Exceptions name single dependencies that stay allowed.
 */
export type ArchitectureBoundary = Readonly<{
  id: string;
  name: string;
  from: string;
  to: string;
  exceptions: readonly string[];
  createdUtc: string;
}>;

/** One dependency that crosses a boundary, located at the line that states it. */
export type BoundaryViolation = Readonly<{
  boundaryId: string;
  boundary: string;
  source: string;
  target: string;
  kind: ProjectRelationshipKind;
  line: number;
  /** True when the dependency is absent from the baseline it was compared with; undefined without a baseline. */
  new?: boolean;
}>;

const maximumChanges = 200;
/** The most relationships a baseline keeps. A project beyond it is compared as partial. */
export const maximumBaselineEdges = 50000;

const under = (path: string, scope: string) => path === scope || path.startsWith(scope + '/');
const edgeKey = (source: string, target: string) => source + '\n' + target;
const order = (left: ArchitectureEdge, right: ArchitectureEdge) => left[0].localeCompare(right[0]) || left[1].localeCompare(right[1]) || left[2].localeCompare(right[2]);

/** Record every relationship the index resolved. Nothing is inferred: an unresolved import is absent here too. */
export function architectureSnapshot(index: ProjectIndex): ArchitectureSnapshot {
  const all: ArchitectureEdge[] = [...index.outgoing.values()].flat().map(edge => [edge.source, edge.target, edge.kind, edge.line]);
  all.sort(order);
  const edges = all.slice(0, maximumBaselineEdges);
  return {
    indexIdentity: index.identity, partial: index.partial || all.length > edges.length, edges,
    sha256: createHash('sha256').update(JSON.stringify(edges)).digest('hex')
  };
}

/**
 * Compare two snapshots by consumer and dependency. A relationship that only moved to another line is not a change.
 * Counts are exact; the listed changes are bounded, with relationships between newly joined modules first.
 */
export function architectureDrift(baseline: ArchitectureSnapshot, current: ArchitectureSnapshot): ArchitectureDrift {
  const before = new Map(baseline.edges.map(edge => [edgeKey(edge[0], edge[1]), edge]));
  const after = new Map(current.edges.map(edge => [edgeKey(edge[0], edge[1]), edge]));
  const pairs = (edges: Iterable<ArchitectureEdge>) => new Set([...edges].map(edge => edgeKey(projectArea(edge[0]), projectArea(edge[1]))));
  const pairsBefore = pairs(before.values()), pairsAfter = pairs(after.values());
  const describe = ([source, target, kind, line]: ArchitectureEdge, other: ReadonlySet<string>): ArchitectureChange => {
    const sourceModule = projectArea(source), targetModule = projectArea(target);
    return { source, target, kind, line, sourceModule, targetModule, newBetweenModules: sourceModule !== targetModule && !other.has(edgeKey(sourceModule, targetModule)) };
  };
  const added = [...after].filter(([key]) => !before.has(key)).map(([, edge]) => describe(edge, pairsBefore));
  const removed = [...before].filter(([key]) => !after.has(key)).map(([, edge]) => describe(edge, pairsAfter));
  const owners = new Set([...added, ...removed].map(change => change.sourceModule));
  const consumers = new Set([...after.values()].filter(edge => owners.has(projectArea(edge[1]))).map(edge => projectArea(edge[0])).filter(module => !owners.has(module)));
  const ranked = (changes: ArchitectureChange[]) => changes.sort((left, right) => Number(right.newBetweenModules) - Number(left.newBetweenModules)).slice(0, maximumChanges);
  return {
    addedTotal: added.length, removedTotal: removed.length, added: ranked(added), removed: ranked(removed),
    affectedModules: [...[...owners].sort().map(module => ({ module, reason: 'changed' as const })), ...[...consumers].sort().map(module => ({ module, reason: 'consumer' as const }))],
    partial: baseline.partial || current.partial
  };
}

/** Validate a boundary against the saved project, so a misspelled folder is refused instead of silently never matching. */
export function validateBoundary(index: ProjectIndex, input: {
  name: string;
  from: string;
  to: string
}): Pick<ArchitectureBoundary, 'from' | 'name' | 'to'> {
  const clean = (value: string) => value.trim().replaceAll('\\', '/').replace(/^\.?\/+|\/+$/g, '');
  const from = clean(input.from), to = clean(input.to), name = input.name.trim() || `${from} must not use ${to}`;
  if (!from || !to || from.length > 1024 || to.length > 1024 || name.length > 200)
    throw new Error('Name the two folders the boundary separates.');
  if (under(from, to) || under(to, from))
    throw new Error('The two sides of a boundary must be separate folders.');
  for (const side of [from, to])
    if (![...index.paths].some(path => under(path, side)))
      throw new Error(`No saved file is under ${side}. Enter a folder of this project.`);
  return { name, from, to };
}

/** Every dependency that crosses a boundary now, and whether the baseline already had it. */
export function boundaryViolations(boundaries: readonly ArchitectureBoundary[], current: ArchitectureSnapshot, baseline?: ArchitectureSnapshot): BoundaryViolation[] {
  const before = baseline && new Set(baseline.edges.map(edge => edgeKey(edge[0], edge[1])));
  return boundaries.flatMap(boundary => {
    const allowed = new Set(boundary.exceptions);
    return current.edges.filter(([source, target]) => under(source, boundary.from) && under(target, boundary.to) && !allowed.has(`${source} -> ${target}`))
      .map(([source, target, kind, line]) => ({
        boundaryId: boundary.id, boundary: boundary.name, source, target, kind, line, ...(before ? { new: !before.has(edgeKey(source, target)) } : {})
      }));
  }).sort((left, right) => Number(right.new ?? false) - Number(left.new ?? false) || left.source.localeCompare(right.source));
}

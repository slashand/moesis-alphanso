import { posix } from 'node:path';
import { projectRelationshipCoverage } from './project-relationships.js';
import type { ProjectRelationship, ProjectRelationshipKind } from './project-relationships.js';
import type { ProjectIndex } from './project-intelligence.js';
import { projectTestPath } from './project-intelligence.js';

/** One drawable node. Its identity is the project-relative path prefix it aggregates. */
export type ProjectMapNode = Readonly<{
  id: string;
  label: string;
  kind: 'area' | 'file' | 'folder';
  /** True when the node lies outside the current scope and appears only as a file-level neighbor. */
  external: boolean;
  files: number;
  sources: number;
  tests: number;
  symbols: readonly {
    name: string;
    line: number
  }[];
}>;

/** An aggregated relationship between two nodes. Every edge names its kinds, an example source line and how it was established. */
export type ProjectMapEdge = Readonly<{
  source: string;
  target: string;
  count: number;
  kinds: readonly ProjectRelationshipKind[];
  coverage: readonly string[];
  example: Readonly<{
    path: string;
    line: number;
    target: string
  }>;
}>;

/** A view of the whole project, or of one area, folder or file within it. */
export type ProjectMapView = Readonly<{
  identity: string;
  scope: string;
  scopeKind: 'file' | 'folder' | 'project';
  breadcrumbs: readonly {
    label: string;
    scope: string
  }[];
  nodes: readonly ProjectMapNode[];
  edges: readonly ProjectMapEdge[];
  partial: boolean;
  totals: Readonly<{
    files: number;
    sources: number;
    relationships: number
  }>;
  unresolved: string;
}>;

const groupingRoots = new Set(['apps', 'crates', 'integrations', 'libs', 'modules', 'packages', 'services']);
const rootFiles = '(root files)';

/** Name the top-level area that owns a path: monorepo members such as packages/alphanso, otherwise the first folder. */
export function projectArea(path: string): string {
  const parts = path.split('/');
  if (parts.length === 1)
    return rootFiles;
  if (groupingRoots.has(parts[0].toLowerCase()) && parts.length > 2)
    return parts[0] + '/' + parts[1];
  return parts[0];
}

function inScope(path: string, scope: string): boolean {
  return !scope || path === scope || path.startsWith(scope + '/');
}

function childKey(path: string, scope: string): string {
  if (!scope)
    return projectArea(path);
  if (scope === rootFiles)
    return path;
  const rest = path.slice(scope.length + 1);
  const slash = rest.indexOf('/');
  return slash < 0 ? path : scope + '/' + rest.slice(0, slash);
}

function scopeIsFile(index: ProjectIndex, scope: string): boolean {
  return Boolean(scope) && index.paths.has(scope);
}

/** The steps that lead to a scope. A file at the top of the project is found under the root files. */
function crumbs(scope: string, file = false): {
  label: string;
  scope: string
}[] {
  const list = [{ label: 'Whole project', scope: '' }];
  if (!scope)
    return list;
  if (scope === rootFiles)
    return [...list, { label: rootFiles, scope }];
  if (file && !scope.includes('/'))
    list.push({ label: rootFiles, scope: rootFiles });
  const parts = scope.split('/');
  return [...list, ...parts.map((label, position) => ({ label, scope: parts.slice(0, position + 1).join('/') }))];
}

function nodeFor(index: ProjectIndex, id: string, kind: ProjectMapNode['kind'], external = false): ProjectMapNode {
  const files = kind === 'file' ? [id] : [...index.paths].filter(path => id === rootFiles ? !path.includes('/') : path.startsWith(id + '/'));
  const label = kind === 'area' ? id : posix.basename(id);
  return {
    id, label, kind, external, files: files.length,
    sources: files.filter(path => index.sources.has(path)).length,
    tests: files.filter(path => projectTestPath(path)).length,
    symbols: kind === 'file' ? (index.symbols.get(id) ?? []).slice(0, 40).map(symbol => ({ name: symbol.name, line: symbol.line })) : []
  };
}

function aggregate(relationships: Iterable<ProjectRelationship>, keyOf: (path: string) => string | undefined): ProjectMapEdge[] {
  const edges = new Map<string, {
    source: string;
    target: string;
    count: number;
    kinds: Set<ProjectRelationshipKind>;
    example: ProjectMapEdge['example']
  }>();
  for (const relationship of relationships) {
    const source = keyOf(relationship.source);
    const target = keyOf(relationship.target);
    if (!source || !target || source === target)
      continue;
    const key = source + '\n' + target;
    const edge = edges.get(key) ?? { source, target, count: 0, kinds: new Set(), example: { path: relationship.source, line: relationship.line, target: relationship.target } };
    edge.count++;
    edge.kinds.add(relationship.kind);
    edges.set(key, edge);
  }
  return [...edges.values()].sort((left, right) => right.count - left.count || left.source.localeCompare(right.source) || left.target.localeCompare(right.target))
    .map(edge => {
      const kinds = [...edge.kinds].sort();
      return { ...edge, kinds, coverage: kinds.map(kind => projectRelationshipCoverage[kind]) };
    });
}

function allRelationships(index: ProjectIndex): ProjectRelationship[] {
  return [...index.outgoing.values()].flat();
}

/** Project the index into one drawable level. Paths outside the index are refused; nothing is executed. */
export function projectMapView(index: ProjectIndex, requestedScope = ''): ProjectMapView {
  const scope = requestedScope === rootFiles || !requestedScope || scopeIsFile(index, requestedScope) ||
    [...index.paths].some(path => path.startsWith(requestedScope + '/')) ? requestedScope : '';
  const totals = { files: index.paths.size, sources: index.sources.size, relationships: index.relationships };
  const unresolved = 'Only relationships that resolve to saved files in this project are drawn. Bare package names outside the workspace, dynamic specifiers and language-specific resolution are not followed.';
  if (scopeIsFile(index, scope)) {
    const outgoing = index.outgoing.get(scope) ?? [];
    const incoming = index.incoming.get(scope) ?? [];
    const neighbors = [...new Set([...outgoing.map(edge => edge.target), ...incoming.map(edge => edge.source)])].slice(0, 48);
    const visible = new Set([scope, ...neighbors]);
    const relationships = [...outgoing, ...incoming].filter(edge => visible.has(edge.source) && visible.has(edge.target));
    return {
      identity: index.identity, scope, scopeKind: 'file', breadcrumbs: crumbs(scope, true), partial: index.partial, totals, unresolved,
      nodes: [nodeFor(index, scope, 'file'), ...neighbors.map(path => nodeFor(index, path, 'file', true))],
      edges: aggregate(relationships, path => visible.has(path) ? path : undefined)
    };
  }
  const keys = new Map<string, ProjectMapNode['kind']>();
  for (const path of index.paths) {
    if (scope === rootFiles ? path.includes('/') : !inScope(path, scope))
      continue;
    const key = childKey(path, scope);
    keys.set(key, !scope ? 'area' : index.paths.has(key) ? 'file' : 'folder');
  }
  const nodes = [...keys].map(([key, kind]) => nodeFor(index, key, kind)).sort((left, right) => left.id.localeCompare(right.id));
  const keyOf = (path: string) => scope === rootFiles ? (path.includes('/') ? undefined : path) : inScope(path, scope) ? childKey(path, scope) : undefined;
  return {
    identity: index.identity, scope, scopeKind: scope ? 'folder' : 'project', breadcrumbs: crumbs(scope), partial: index.partial, totals, unresolved,
    nodes, edges: aggregate(allRelationships(index), keyOf)
  };
}

/** Map project paths onto the nodes of a view so an objective's impact can be highlighted without hiding the rest. */
export function projectMapLocate(view: ProjectMapView, path: string): string | undefined {
  if (view.scopeKind === 'file')
    return view.nodes.some(node => node.id === path) ? path : undefined;
  if (view.scope === rootFiles)
    return path.includes('/') ? undefined : path;
  if (!inScope(path, view.scope) || path === view.scope)
    return undefined;
  const key = childKey(path, view.scope);
  return view.nodes.some(node => node.id === key) ? key : undefined;
}

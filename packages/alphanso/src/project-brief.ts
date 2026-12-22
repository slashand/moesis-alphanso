import { releaseEvidence } from './release-evidence.js';
import { createHash } from 'node:crypto';
import { projectComponents, projectOwners } from './ownership.js';
import type { OwnerRule } from './ownership.js';
import { projectContext } from './project-context.js';
import { projectTestPath } from './project-intelligence.js';
import type { ProjectIndex } from './project-intelligence.js';
import type { ProjectRelationship } from './project-relationships.js';

/** Where to look for a question, in as few bytes as an agent needs to open the right file. */
export type BriefFile = Readonly<{
  reason?: string;
  path: string;
  /** Declarations that match, or the first ones of the file, as `name@line`. */
  at?: readonly string[];
  /** Files that refer to this one. */
  users: number;
  test?: true;
  owners?: readonly string[];
  /** For the first files only: who refers to it, as `path@line kind`. */
  via?: readonly string[]
}>;

export type ProjectBrief = Readonly<{
  /** The saved state that this describes. */
  version: string;
  /** Names this exact answer. Give it back as `known` to learn that nothing changed. */
  tag: string;
  partial: boolean;
  files: number;
  results: readonly BriefFile[];
  /** Further matches were left out. */
  more?: true;
  note: string;
  comparison?: string;
  next?: string
}> | Readonly<{
  version: string;
  tag: string;
  unchanged: true
}>;

export type BriefOptions = Readonly<{
  /** The most bytes the answer may take as JSON. */
  budget?: number;
  /** Also look for words that often stand for the same thing. */
  expand?: boolean;
  known?: string;
  limit?: number
}>;

/** One file with what it needs, who needs it and the way to a test. */
export type ProjectCard = Readonly<{
  version: string;
  partial: boolean;
  path: string;
  area: string;
  owners: readonly string[];
  lines: number;
  declarations: readonly (readonly [name: string, line: number])[];
  uses: readonly (readonly [path: string, line: number, kind: string])[];
  directUsers: number;
  /** Files that reach this one through any number of references. */
  allUsers: number;
  tests: readonly string[];
  /** The references from the nearest test to this file. */
  wayToTest?: readonly (readonly [path: string, line: number, kind: string])[];
  note: string
}>;

/** One area of the project: what it holds, who looks after it and what stands on either side of it. */
export type ProjectAreaFacts = Readonly<{
  area: string;
  files: number;
  tests: number;
  owners: readonly string[];
  /** The files other files refer to most. */
  entryPoints: readonly string[];
  uses: readonly string[];
  usedBy: readonly string[]
}>;

const smallestBudget = 480;
const largestBudget = 8192;
const usualBudget = 1800;
const rememberedAnswers = 80;
// Words that developers use for the same part of a program.
const related = [
  ['auth', 'authentication', 'login', 'oauth', 'session', 'signin'], ['config', 'configuration', 'options', 'preferences', 'settings'], ['database', 'migration', 'query', 'schema', 'storage', 'store'],
  ['dependencies', 'dependency', 'import', 'imports', 'package'], ['deploy', 'distribute', 'launch', 'packaging', 'release'], ['error', 'exception', 'failure', 'refusal'], ['latency', 'performance', 'slow', 'timing'],
  ['owner', 'owners', 'ownership'], ['endpoint', 'handler', 'route', 'router', 'routes'], ['spec', 'test', 'tests', 'verification', 'verify']
];

const lineCount = (text: string): number => text ? text.split('\n').length : 0;
const otherEnds = (edges: readonly ProjectRelationship[], end: 'source' | 'target'): string[] => [...new Set(edges.map(edge => edge[end]))];
const sizeOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));

/**
 * What an agent or a person asks of a saved project again and again: where to look, what one file is part of, and how the
 * areas fit together. Everything is read from the index. An answer names paths and lines, never source text.
 */
export function projectKnowledge(index: ProjectIndex, rules: readonly OwnerRule[] = []) {
  const version = index.identity.slice(0, 16);
  const areaOf = projectComponents(index);
  const owners = projectOwners(index, rules);
  const answers = new Map<string, string>();
  const incoming = (path: string) => index.incoming.get(path) ?? [];
  const ownersOf = (path: string) => owners.of(path)?.owners.slice(0, 5) ?? [];

  function describe(path: string, words: readonly string[], detailed: boolean): BriefFile {
    const declared = index.symbols.get(path) ?? [];
    const matching = declared.filter(symbol => words.some(word => symbol.name.toLowerCase().includes(word)));
    const at = (matching.length ? matching : declared).slice(0, 3).map(symbol => `${symbol.name}@${symbol.line}`);
    const own = ownersOf(path);
    const via = detailed ? incoming(path).slice(0, 2).map(edge => `${edge.source}@${edge.line} ${edge.kind}`) : [];
    return {
      path, ...(at.length ? { at } : {}), users: otherEnds(incoming(path), 'source').length, ...(projectTestPath(path) ? { test: true as const } : {}), ...(own.length ? { owners: own } : {}), ...(via.length ? { via } : {})
    };
  }

  /** One page of direct children from indexed source paths. A missing or excluded folder never falls back to root. */
  function folder(requested: string, offset = 0, expected?: string) {
    const path = requested === '.' ? '' : requested;
    if (typeof path !== 'string' || path.length > 500 || /[\\:\x00-\x1f]/.test(path) ||
      (path && path.split('/').some(part => !part || part === '.' || part === '..')))
      throw new Error('Give a project-relative folder with forward slashes, or "." for the root.');
    if (!Number.isSafeInteger(offset) || offset < 0 || (offset > 0 && expected !== version))
      throw new Error('Start with the first page of the current project version.');
    const prefix = path ? path + '/' : '';
    const folders = new Map<string, number>();
    const files: string[] = [];
    for (const source of index.sources.keys()) {
      if (!source.startsWith(prefix))
        continue;
      const slash = source.indexOf('/', prefix.length);
      if (slash === -1)
        files.push(source);
      else {
        const child = source.slice(0, slash);
        folders.set(child, (folders.get(child) ?? 0) + 1);
      }
    }
    const paths = [...[...folders.keys()].sort(), ...files.sort()];
    const entries: (BriefFile | { folder: string; files: number })[] = [];
    const result = { version, folder: path || '.', partial: index.partial, total: paths.length, entries };
    let cursor = offset;
    while (cursor < paths.length && entries.length < 20) {
      const child = paths[cursor];
      const count = folders.get(child);
      const entry = count ? { folder: child, files: count } : describe(child, [], true);
      if (sizeOf({ ...result, entries: [...entries, entry] }) > largestBudget - 64) {
        if (entries.length)
          break;
        // Advance even when one file has exceptionally long declarations or references.
        const minimal = count ? entry : { path: child, users: incoming(child).length };
        if (sizeOf({ ...result, entries: [minimal] }) <= largestBudget - 64)
          entries.push(minimal);
        result.partial = true;
      } else
        entries.push(entry);
      cursor++;
    }
    return { ...result, ...(cursor < paths.length ? { next: cursor } : {}) };
  }

  /** Every area, the largest first, or the one that is named. */
  function areas(only?: string): readonly ProjectAreaFacts[] {
    const files = new Map<string, string[]>();
    for (const path of index.sources.keys()) {
      const area = areaOf(path);
      if (!only || area === only) {
        const held = files.get(area);
        if (held)
          held.push(path);
        else
          files.set(area, [path]);
      }
    }
    const beside = (paths: readonly string[], area: string, edges: ProjectIndex['incoming'], end: 'source' | 'target') =>
      [...new Set(paths.flatMap(path => (edges.get(path) ?? []).map(edge => areaOf(edge[end]))))].filter(other => other !== area).sort().slice(0, 14);
    return [...files].map(([area, paths]): ProjectAreaFacts => {
      const users = new Map(paths.map(path => [path, otherEnds(incoming(path), 'source').length]));
      return {
        area, files: paths.length, tests: paths.filter(projectTestPath).length, owners: [...new Set(paths.flatMap(ownersOf))].slice(0, 12),
        entryPoints: paths.filter(path => !projectTestPath(path) && users.get(path)).sort((left, right) => users.get(right)! - users.get(left)! || left.localeCompare(right)).slice(0, 5),
        uses: beside(paths, area, index.outgoing, 'target'), usedBy: beside(paths, area, index.incoming, 'source')
      };
    }).sort((left, right) => right.files - left.files || left.area.localeCompare(right.area));
  }

  /** The files to open for a question, within a number of bytes. Details go first when the space runs out. */
  function brief(query: string, { budget = usualBudget, expand = false, known, limit = 6 }: BriefOptions = {}): ProjectBrief {
    if (!query.trim() || query.length > 1000)
      throw new Error('Give a file, a name or a question of up to 1000 characters.');
    if (!Number.isInteger(budget) || budget < smallestBudget || budget > largestBudget || !Number.isInteger(limit) || limit < 1 || limit > 20)
      throw new Error(`Give a budget from ${smallestBudget} to ${largestBudget} bytes and a limit from 1 to 20.`);
    const key = JSON.stringify([query, budget, limit, expand]);
    if (known && answers.get(key) === known)
      return { version, tag: known, unchanged: true };
    const words: string[] = query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
    const evidence = projectContext(index, query, limit, rules).results;
    const found = evidence.map(item => item.path);
    if (expand) {
      const near = related.filter(group => group.some(word => words.includes(word))).flat();
      if (near.length)
        found.push(...projectContext(index, near.join(' '), limit, rules).results.map(item => item.path));
    }
    const ranked = [...new Set(found)];
    const most = expand ? Math.min(20, limit * 2) : limit;
    const results: BriefFile[] = [];
    const answer = { version, partial: index.partial, files: index.sources.size, results, note: 'Static references from saved files. A test that reaches a file does not show that it covers it.' };
    const release = releaseEvidence(index, query);
    const room = budget - 64;
    if (release && sizeOf({ ...answer, comparison: release.comparison, next: release.next }) <= room - 650)
      Object.assign(answer, { comparison: release.comparison, next: release.next });
    for (const [position, path] of ranked.slice(0, most).entries()) {
      const match = evidence.find(item => item.path === path);
      const full = { ...describe(path, words, position < 2), ...(match?.reason ? { reason: match.reason + ' at line ' + match.line } : {}) };
      const { via: _via, ...shorter } = full;
      const { at: _at, ...shortest } = shorter;
      const fitting = [full, shorter, shortest].find(item => sizeOf({ ...answer, results: [...results, item] }) <= room);
      if (!fitting)
        break;
      results.push(fitting);
    }
    const complete = { ...answer, ...(results.length < ranked.length || ranked.length >= limit ? { more: true as const } : {}) };
    const tag = createHash('sha256').update(JSON.stringify(complete)).digest('hex').slice(0, 20);
    if (answers.size >= rememberedAnswers)
      answers.delete(answers.keys().next().value!);
    answers.set(key, tag);
    return tag === known ? { version, tag, unchanged: true } : { tag, ...complete };
  }

  /** One file, what it stands on, what stands on it and how a test reaches it. */
  function card(path: string): ProjectCard {
    const source = index.sources.get(path);
    if (!source)
      throw new Error('No saved file of this project has that path. Ask project_brief for the paths of this project.');
    const reached = new Map<string, ProjectRelationship | undefined>([[path, undefined]]);
    const tests: string[] = [];
    // A map also visits what is added while it is walked, so this goes outwards one reference at a time.
    for (const current of reached.keys()) {
      if (current !== path && projectTestPath(current))
        tests.push(current);
      for (const edge of incoming(current))
        if (!reached.has(edge.source))
          reached.set(edge.source, edge);
    }
    const way: (readonly [string, number, string])[] = [];
    for (let edge = tests.length ? reached.get(tests[0]) : undefined; edge; edge = reached.get(edge.target))
      way.push([edge.source, edge.line, edge.kind]);
    return {
      version, partial: index.partial, path, area: areaOf(path), owners: ownersOf(path), lines: lineCount(source.text),
      declarations: (index.symbols.get(path) ?? []).slice(0, 24).map(({ line, name }) => [name, line] as const), uses: (index.outgoing.get(path) ?? []).slice(0, 18).map(({ kind, line, target }) => [target, line, kind] as const),
      directUsers: otherEnds(incoming(path), 'source').length, allUsers: reached.size - 1, tests: tests.slice(0, 6), ...(way.length ? { wayToTest: way.slice(0, 12) } : {}),
      note: 'Static references only. Nothing was run, and loading by name or by configuration does not appear.'
    };
  }

  return { areas, brief, card, folder, version };
}

export type ProjectKnowledge = ReturnType<typeof projectKnowledge>;

import { projectInsight } from './project-insight.js';
import { versionFindings } from './version-comparison.js';
import { projectComponents, projectOwners } from './ownership.js';
import type { OwnerRule } from './ownership.js';
import { projectTestPath } from './project-intelligence.js';
import type { ProjectIndex } from './project-intelligence.js';
import type { ProjectRelationship } from './project-relationships.js';

/** What the index can and cannot say, sent with every result so a reader does not take silence for proof. */
export type ContextLimits = Readonly<{
  partial: boolean;
  files: number;
  note: string
}>;

export type ContextFile = Readonly<{
  line?: number;
  reason?: string;
  path: string;
  test: boolean;
  /** Declarations that match, otherwise the first ones. */
  symbols: readonly Readonly<{
    name: string;
    line: number
  }>[];
  usedBy: number;
  consumers: readonly Readonly<{
    path: string;
    line: number
  }>[];
  uses: readonly string[];
  owners?: readonly string[]
}>;

export type ImpactReach = Readonly<{
  path: string;
  consumers: number;
  components: readonly Readonly<{
    component: string;
    files: number;
    owners: readonly string[]
  }>[];
  direct: readonly ProjectRelationship[];
  tests: readonly string[];
  /** The steps that lead to the changed file, for a few of the files above. */
  routes: readonly (readonly string[])[];
  limits: ContextLimits
}>;

const ordinary = new Set('what is the show this me can how do does in of are where please to and my tell from for find that our all why it with which when about have has was were any file files code'.split(' '));

const limitsOf = (index: ProjectIndex): ContextLimits => ({
  partial: index.partial, files: index.sources.size,
  note: 'Saved files only, related by static references. Dynamic use, configuration and other languages can be missing. A path to a test does not show that it covers the change.'
});

/** The words of a query or a name, with camel case taken apart. */
function terms(text: string): string[] {
  return [...new Set(text.replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])].filter(word => word.length > 1 && !ordinary.has(word)).slice(0, 24);
}

/**
 * The files that matter most for a question, with where they declare things, who uses them and one test. Rare words count
 * more than common ones, and a file next to a strong match gains a little. The order is a suggestion and proves nothing.
 */
export function projectContext(index: ProjectIndex, query: string, limit = 8, rules: readonly OwnerRule[] = []): Readonly<{
  results: readonly ContextFile[];
  limits: ContextLimits
}> {
  const wanted = query.trim().toLowerCase();
  const keys = terms(query.slice(0, 1000));
  const owners = projectOwners(index, rules);
  const provenance = versionFindings(index, query);
  const frequency = new Map<string, number>();
  const documents = (provenance ? [] : [...index.sources.keys()]).map(path => {
    const title = new Set(terms(path.replace(/\.[^./]+$/, '')));
    const declared = new Map<string, string[]>();
    for (const symbol of index.symbols.get(path) ?? [])
      for (const word of terms(symbol.name))
        declared.set(word, [...declared.get(word) ?? [], symbol.name]);
    for (const key of keys)
      if (title.has(key) || declared.has(key))
        frequency.set(key, (frequency.get(key) ?? 0) + 1);
    return { declared, path, title };
  });
  const score = new Map<string, number>();
  for (const { declared, path, title } of documents) {
    const text = index.sources.get(path)!.text;
    let value = wanted.length > 3 && path.toLowerCase().endsWith(wanted) ? 35 : 0;
    for (const key of keys) {
      const rarity = Math.log(1 + (documents.length + 0.5) / ((frequency.get(key) ?? 0) + 0.5));
      value += rarity * (3 * Number(title.has(key)) + 1.5 * Number(declared.has(key)));
    }
    if ((index.symbols.get(path) ?? []).some(symbol => symbol.name.toLowerCase() === wanted))
      value += 40;
    // Plain text counts only for a word that names nothing, such as a message or an address.
    if (keys.some(key => !frequency.has(key) && key.length > 3 && text.toLowerCase().includes(key)))
      value += 4;
    if (path.toLowerCase().split('/').includes(wanted))
      value += 20 + (/\/(?:src\/)?(?:index|main)\.[^.]+$/.test(path) ? 30 : 0);
    if (value)
      score.set(path, value);
  }
  const ranked = () => [...score].sort(([left, first], [right, second]) => second - first || left.localeCompare(right));
  for (const [path, value] of ranked().slice(0, 5)) {
    const near = new Map([...index.incoming.get(path) ?? [], ...index.outgoing.get(path) ?? []].map(edge => [edge.source === path ? edge.target : edge.source, edge.kind]));
    for (const [other, kind] of near)
      if (other !== path && index.sources.has(other))
        score.set(other, (score.get(other) ?? 0) + value * (kind === 'emitted' ? 0.035 : 0.11) * (projectTestPath(other) ? 1.4 : 1));
  }
  const leads = provenance ?? projectInsight(index, query).sources;
  const order = provenance?.map(item => item.path) ?? [...new Set([...leads.slice(0, 3).map(item => item.path), ...ranked().map(([path]) => path)])];
  const count = Math.max(1, Math.min(20, Math.trunc(limit)));
  const chosen = order.slice(0, count);
  const test = order.find(projectTestPath);
  if (!provenance && count > 1 && test && chosen.length === count && !chosen.some(projectTestPath))
    chosen[count - 1] = test;
  const results = chosen.map((path): ContextFile => {
    const symbols = index.symbols.get(path) ?? [];
    const matching = symbols.filter(symbol => terms(symbol.name).some(word => keys.includes(word)));
    const incoming = index.incoming.get(path) ?? [];
    const own = owners.of(path)?.owners;
    const evidence = leads.find(item => item.path === path);
    return {
      ...(evidence ? { line: evidence.line, reason: evidence.reason } : {}),
      path, test: projectTestPath(path), symbols: (matching.length ? matching : symbols).slice(0, 6).map(({ line, name }) => ({ line, name })), usedBy: new Set(incoming.map(edge => edge.source)).size,
      consumers: incoming.slice(0, 3).map(edge => ({ path: edge.source, line: edge.line })), uses: [...new Set((index.outgoing.get(path) ?? []).map(edge => edge.target))].slice(0, 6), ...(own ? { owners: own } : {})
    };
  });
  return { results, limits: limitsOf(index) };
}

/** Every file that depends on the given ones, with the edge that leads back towards them. */
export function dependents(index: ProjectIndex, paths: Iterable<string>): Map<string, ProjectRelationship> {
  const starting = new Set(paths);
  const found = new Map<string, ProjectRelationship>();
  const queue = [...starting];
  for (let cursor = 0; cursor < queue.length; cursor++)
    for (const edge of index.incoming.get(queue[cursor]) ?? [])
      if (!starting.has(edge.source) && !found.has(edge.source)) {
        found.set(edge.source, edge);
        queue.push(edge.source);
      }
  return found;
}

/** What depends on one saved file: which parts and teams, through which steps, and which tests reach it. */
export function projectImpact(index: ProjectIndex, path: string, rules: readonly OwnerRule[] = []): ImpactReach {
  if (!index.paths.has(path))
    throw new Error('That path is not a saved file of this project.');
  const reached = dependents(index, [path]);
  const componentOf = projectComponents(index);
  const owners = projectOwners(index, rules);
  const components = new Map<string, string[]>();
  for (const consumer of reached.keys())
    components.set(componentOf(consumer), [...components.get(componentOf(consumer)) ?? [], consumer]);
  const tests = [...reached.keys()].filter(projectTestPath);
  const route = (target: string): string[] => {
    const steps = [target];
    for (let edge = reached.get(target); edge && steps.length < 16; edge = reached.get(edge.target))
      steps.push(edge.target);
    return steps;
  };
  return {
    path, consumers: reached.size, direct: (index.incoming.get(path) ?? []).slice(0, 20), tests: tests.slice(0, 20),
    components: [...components].map(([component, files]) => ({ component, files: files.length, owners: [...new Set(files.flatMap(file => owners.of(file)?.owners ?? []))].slice(0, 6) }))
      .sort((left, right) => right.files - left.files || left.component.localeCompare(right.component)).slice(0, 40),
    routes: [...tests.slice(0, 3), ...[...reached.keys()].filter(file => !projectTestPath(file)).slice(-3)].map(route), limits: limitsOf(index)
  };
}

/** One package that the project did not write, with how much of the project leans on it. */
export type ExternalDependency = Readonly<{
  name: string;
  files: number;
  components: number;
  productionFiles: number;
  declared: boolean;
  /** Names that the project imports from it. Empty when it only imports the whole package. */
  names: readonly string[];
  examples: readonly Readonly<{
    path: string;
    line: number
  }>[];
  /** What the platform or a package that is here already offers for the same purpose. */
  alternative?: Readonly<{
    use: string;
    reason: string;
    /** The smallest Node.js version with it, when it is part of the platform. */
    since?: number
  }>
}>;

export type DependencyReview = Readonly<{
  packages: readonly ExternalDependency[];
  total: number;
  /** Declared for production and not imported by any saved file. */
  unused: readonly Readonly<{
    name: string;
    manifest: string
  }>[];
  /** Packages of this project that do the same job. */
  overlapping: readonly Readonly<{
    purpose: string;
    names: readonly string[]
  }>[];
  limits: ContextLimits
}>;

/** What the platform offers now for common packages. Each entry is a documented feature, with the Node.js version that has it. */
const platformAlternatives: Readonly<Record<string, readonly [use: string, since: number]>> = {
  'abort-controller': ['AbortController', 16], 'abortcontroller-polyfill': ['AbortController', 16], axios: ['fetch', 18], 'cross-fetch': ['fetch', 18], chalk: ['util.styleText', 20], 'cli-color': ['util.styleText', 20], colors: ['util.styleText', 20], kleur: ['util.styleText', 20],
  dotenv: ['process.loadEnvFile or --env-file', 20], 'es6-promise': ['Promise', 4], 'event-target-shim': ['EventTarget', 16], 'fast-glob': ['fs.glob', 22], 'form-data': ['FormData', 18], glob: ['fs.glob', 22], got: ['fetch', 18], 'is-promise': ['util.types.isPromise', 10],
  'left-pad': ['String.prototype.padStart', 8], 'lodash.clonedeep': ['structuredClone', 17], 'lodash.get': ['optional chaining', 14], 'lodash.groupby': ['Object.groupBy', 21], 'lodash.isequal': ['util.isDeepStrictEqual', 9], minimist: ['util.parseArgs', 18], mkdirp: ['fs.mkdir with recursive', 10], moment: ['Intl.DateTimeFormat', 13],
  nanoid: ['crypto.randomUUID', 16], 'node-fetch': ['fetch', 18], 'object-assign': ['Object.assign', 4], 'p-map': ['Promise.all in batches', 12], request: ['fetch', 18], rimraf: ['fs.rm with recursive', 14], 'string-width': ['util.stripVTControlCharacters', 16], 'strip-ansi': ['util.stripVTControlCharacters', 16],
  'ts-node': ['built-in type stripping', 22], underscore: ['built-in array and object methods', 12], uuid: ['crypto.randomUUID', 16], 'url-parse': ['URL', 10], 'whatwg-fetch': ['fetch', 18], ws: ['WebSocket, for clients', 22], yargs: ['util.parseArgs', 18], 'yargs-parser': ['util.parseArgs', 18]
};

const purposes: Readonly<Record<string, readonly string[]>> = {
  'Command line arguments': ['commander', 'minimist', 'yargs', 'yargs-parser', 'cac', 'meow', 'arg'], 'Dates and times': ['dayjs', 'date-fns', 'luxon', 'moment', 'moment-timezone'],
  'General helpers': ['lodash', 'lodash-es', 'ramda', 'underscore', 'remeda'], 'HTTP requests': ['axios', 'got', 'node-fetch', 'request', 'superagent', 'ky', 'undici', 'cross-fetch'],
  'Input validation': ['ajv', 'joi', 'yup', 'zod', 'valibot', 'superstruct', 'io-ts'], 'Styling': ['@emotion/react', '@emotion/styled', 'styled-components', 'tailwindcss', 'sass'], 'State management': ['jotai', 'mobx', 'recoil', 'redux', '@reduxjs/toolkit', 'zustand'],
  'Test runners': ['ava', 'jest', 'mocha', 'vitest', 'tape'], 'Unique identifiers': ['cuid', 'nanoid', 'ulid', 'uuid']
};

const builtin = /^(?:node:|bun:|deno:)|^(?:assert|async_hooks|buffer|child_process|cluster|console|constants|crypto|dgram|diagnostics_channel|dns|events|fs|http|http2|https|inspector|module|net|os|path|perf_hooks|process|punycode|querystring|readline|repl|sqlite|stream|string_decoder|test|timers|tls|trace_events|tty|url|util|v8|vm|worker_threads|zlib)(?:\/|$)/;
const namedImports = /\{([^{}]*)\}/;
const importedName = /^\s*(?:type\s+)?([\w$]+)/;
const importing = /^[ \t]*(?:import|export)\s+((?:[^\s;'"=][^;'"=]{0,8191}?)?)\bfrom\s*['"]([^'"./][^'"]*)['"]|^[ \t]*import\s*['"]([^'"./][^'"]*)['"]|\b(?:require|import)\s*\(\s*['"]([^'"./][^'"]*)['"]/gm;

/**
 * Which outside packages the project leans on, read from its saved imports and manifests. Whether replacing one is worth it
 * is the developer's decision: the figures show where it is used, and an alternative names something that exists.
 */
export function dependencyReview(index: ProjectIndex, nodeMajor = 22): DependencyReview {
  const componentOf = projectComponents(index);
  const uses = new Map<string, Map<string, {
    line: number;
    names: Set<string>
  }>>();
  for (const source of index.sources.values()) {
    if (!/\.(?:[cm]?[jt]sx?|svelte|vue|astro)$/i.test(source.path))
      continue;
    for (const match of source.text.matchAll(importing)) {
      const specifier = match[2] ?? match[3] ?? match[4];
      const name = specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
      if (builtin.test(specifier) || index.packages.has(name) || !/^(?:@[a-z\d._-]+\/)?[a-z\d][\w.-]*$/i.test(name) || name.startsWith('@/') || name.startsWith('$') || name.startsWith('~'))
        continue;
      const files = uses.get(name) ?? new Map();
      const entry = files.get(source.path) ?? { line: source.text.slice(0, match.index).split('\n').length, names: new Set<string>() };
      const listed = namedImports.exec(match[1] ?? '')?.[1].split(',') ?? [];
      for (const imported of listed.map(item => importedName.exec(item)?.[1]).filter(item => item !== undefined))
        entry.names.add(imported);
      files.set(source.path, entry);
      uses.set(name, files);
    }
  }
  const declared = new Map<string, {
    development: boolean;
    manifest: string
  }>();
  for (const path of index.sources.keys()) {
    if (!/(?:^|\/)package\.json$/.test(path))
      continue;
    try {
      const manifest = JSON.parse(index.sources.get(path)!.text) as Record<string, Record<string, string> | undefined>;
      for (const group of ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies'])
        for (const name of Object.keys(manifest[group] ?? {}))
          if (!index.packages.has(name) && !(declared.has(name) && !declared.get(name)!.development))
            declared.set(name, { development: group !== 'dependencies', manifest: path });
    } catch {
      // A manifest that cannot be parsed declares nothing that can be relied on.
    }
  }
  const everything = [...index.sources.values()].filter(source => /\.(?:[cm]?[jt]s|json|ya?ml|svelte|vue|html|css|scss)$/i.test(source.path) && !/(?:^|\/)package\.json$/.test(source.path));
  const packages = [...uses].map(([name, files]): ExternalDependency => {
    const alternative = Object.hasOwn(platformAlternatives, name) ? platformAlternatives[name] : undefined;
    return {
      name, files: files.size, components: new Set([...files.keys()].map(componentOf)).size, productionFiles: [...files.keys()].filter(path => !projectTestPath(path)).length, declared: declared.has(name) || declared.has(`@types/${name}`),
      names: [...new Set([...files.values()].flatMap(file => [...file.names]))].sort().slice(0, 12), examples: [...files].slice(0, 5).map(([path, { line }]) => ({ path, line })),
      ...(alternative && nodeMajor >= alternative[1] ? { alternative: { use: alternative[0], since: alternative[1], reason: `Part of Node.js since version ${alternative[1]}.` } } : {})
    };
  }).sort((left, right) => right.productionFiles - left.productionFiles || right.files - left.files || left.name.localeCompare(right.name));
  return {
    packages: packages.slice(0, 80), total: packages.length,
    // A package that a configuration or a script names is used, though no module imports it.
    unused: [...declared].filter(([name, { development }]) => !development && !uses.has(name) && !name.startsWith('@types/') && !everything.some(source => source.text.includes(name))).map(([name, { manifest }]) => ({ name, manifest })).slice(0, 40),
    overlapping: Object.entries(purposes).map(([purpose, names]) => ({ purpose, names: names.filter(name => uses.has(name)) })).filter(item => item.names.length > 1), limits: limitsOf(index)
  };
}

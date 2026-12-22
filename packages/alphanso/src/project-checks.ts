import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import type { ProjectIndex, ProjectInvestigation } from './project-intelligence.js';
import { projectTestPath } from './project-intelligence.js';

/**
 * Supported execution recipes. Each one runs the Node executable directly with a fixed argument list and no shell.
 * `node-script.v1` runs a package script whose whole command is `node <saved file> [plain arguments]`.
 * `node-test-file.v1` runs one saved test file through a package script that uses `node --test <globs>`.
 */
export type ProjectCheckKind = 'node-script.v1' | 'node-test-file.v1';

/** A check Alphanso can execute after approval, with the repository facts that justify it. */
export type ProjectCheckRecipe = Readonly<{
  id: string;
  kind: ProjectCheckKind;
  label: string;
  manifest: string;
  script: string;
  scriptText: string;
  cwd: string;
  args: readonly string[];
  display: string;
  basis: string;
  covers: 'files' | 'project';
  testPath?: string;
  prerequisite?: string;
}>;

/** A repository check that exists but has no supported execution recipe. It is shown and never run. */
export type ProjectUnsupportedCheck = Readonly<{
  label: string;
  manifest: string;
  script: string;
  scriptText: string;
  reason: string
}>;

export type ProjectCheckPlan = Readonly<{
  recipes: readonly ProjectCheckRecipe[];
  unsupported: readonly ProjectUnsupportedCheck[];
  rules: readonly string[];
}>;

const plainArgument = /^[\w./:=@-]+$/;
const allowedTestFlags = /^--test(?:-concurrency=\d{1,2}|-timeout=\d{1,7})?$/;
const maximumTests = 3;

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function scriptsOf(index: ProjectIndex, manifest: string): Record<string, string> {
  const source = index.sources.get(manifest);
  if (!source)
    return {};
  try {
    const scripts: unknown = JSON.parse(source.text).scripts;
    if (!scripts || typeof scripts !== 'object')
      return {};
    return Object.fromEntries(Object.entries(scripts).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  } catch {
    return {};
  }
}

function owningManifest(index: ProjectIndex, path: string): string | undefined {
  let folder = posix.dirname(path);
  for (; ;) {
    const manifest = folder === '.' ? 'package.json' : folder + '/package.json';
    if (index.sources.has(manifest))
      return manifest;
    if (folder === '.')
      return undefined;
    folder = posix.dirname(folder);
  }
}

function globMatches(pattern: string, path: string): boolean {
  if (!/^[\w./*-]+$/.test(pattern) || pattern.includes('**'))
    return false;
  const expression = pattern.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*');
  return new RegExp('^' + expression + '$').test(path);
}

function recipe(value: Omit<ProjectCheckRecipe, 'id' | 'display'>): ProjectCheckRecipe {
  const display = ['node', ...value.args].join(' ');
  return { ...value, display, id: digest([value.kind, value.manifest, value.script, value.scriptText, value.cwd, value.args]) };
}

function buildRecipe(index: ProjectIndex, manifest: string, rules: string[], unsupported: ProjectUnsupportedCheck[]): ProjectCheckRecipe | undefined {
  const scriptText = scriptsOf(index, manifest).build;
  if (scriptText === undefined)
    return undefined;
  const cwd = posix.dirname(manifest) === '.' ? '' : posix.dirname(manifest);
  const parts = scriptText.trim().split(/\s+/);
  const file = parts[1] && posix.normalize(posix.join(cwd, parts[1]));
  if (parts[0] === 'node' && file && /\.[cm]?js$/.test(file) && index.paths.has(file) && parts.slice(2).every(part => plainArgument.test(part))) {
    rules.push(`Build: ${manifest} declares "build": ${JSON.stringify(scriptText)}, a direct Node script over a saved file.`);
    return recipe({
      kind: 'node-script.v1', label: `Build ${cwd || 'the project'}`, manifest, script: 'build', scriptText, cwd, args: parts.slice(1),
      basis: `${manifest} script "build"`, covers: 'project'
    });
  }
  unsupported.push({ label: `Build ${cwd || 'the project'}`, manifest, script: 'build', scriptText, reason: 'The command needs a package manager, shell or tool shim. No supported execution recipe.' });
  return undefined;
}

/**
 * The files that `node --test` runs when its script names none: tests by name anywhere, and every script under a
 * `test` folder. Dependencies are never among them.
 */
const discoveredByNode = (path: string): boolean => !/(?:^|\/)node_modules\//.test(path) &&
  (/(?:^|\/)(?:[^/]+[.\-_]test|test-[^/]+|test)\.[cm]?js$/.test(path) || /(?:^|\/)test\/.+\.[cm]?js$/.test(path));

function testRecipe(index: ProjectIndex, testPath: string, reason: string, unsupported: ProjectUnsupportedCheck[]): ProjectCheckRecipe | undefined {
  const manifest = owningManifest(index, testPath);
  if (!manifest)
    return undefined;
  const scriptText = scriptsOf(index, manifest).test;
  const cwd = posix.dirname(manifest) === '.' ? '' : posix.dirname(manifest);
  const local = cwd ? testPath.slice(cwd.length + 1) : testPath;
  if (scriptText === undefined) {
    unsupported.push({ label: `Test ${testPath}`, manifest, script: 'test', scriptText: '', reason: `${manifest} declares no test script for this file.` });
    return undefined;
  }
  const segments = scriptText.split('&&').map(segment => segment.trim());
  for (const [position, segment] of segments.entries()) {
    const parts = segment.split(/\s+/);
    if (parts[0] !== 'node' || !parts.includes('--test'))
      continue;
    const flags = parts.slice(1).filter(part => part.startsWith('--'));
    const patterns = parts.slice(1).filter(part => !part.startsWith('--'));
    if (!flags.every(flag => allowedTestFlags.test(flag)) || !(patterns.length ? patterns.some(pattern => globMatches(pattern, local)) : discoveredByNode(local)))
      continue;
    const before = segments.slice(0, position).join(' && ');
    return recipe({
      kind: 'node-test-file.v1', label: `Test ${posix.basename(testPath)}`, manifest, script: 'test', scriptText, cwd,
      args: [...flags, local], basis: `${reason}; ${manifest} script "test" runs ${patterns.length ? patterns.join(' ') : 'the test files that Node finds'} with node --test`,
      covers: 'files', testPath, ...(before ? { prerequisite: before } : {})
    });
  }
  unsupported.push({ label: `Test ${testPath}`, manifest, script: 'test', scriptText, reason: 'The package test command does not run this file through a supported node --test pattern.' });
  return undefined;
}

/** Choose supported checks from repository manifests and the investigation's related tests. Unsupported checks are reported, not guessed. */
export function projectCheckPlan(index: ProjectIndex, report: ProjectInvestigation, focused = false): ProjectCheckPlan {
  const rules: string[] = [];
  const unsupported: ProjectUnsupportedCheck[] = [];
  const recipes: ProjectCheckRecipe[] = [];
  const build = buildRecipe(index, 'package.json', rules, unsupported);
  if (build)
    recipes.push(build);
  const candidates = [
    ...report.checks.filter(check => check.basis === 'source reference').map(check => ({ path: check.path, reason: `References ${check.relatedTo}` })),
    ...report.checks.filter(check => check.basis === 'file name').map(check => ({ path: check.path, reason: `Named for ${check.relatedTo}` })),
    ...report.findings.filter((finding, position) => (!focused || position === 0) && projectTestPath(finding.path)).map(finding => ({ path: finding.path, reason: `Matched the objective at line ${finding.line}` }))
  ];
  const distance = (path: string, fallback: number) => report.impact.find(item => item.path === path)?.distance ?? fallback;
  const ranked = candidates.map((candidate, order) => ({ ...candidate, order, rank: distance(candidate.path, candidate.reason.startsWith('Named') ? 1 : 9) }))
    .sort((left, right) => left.rank - right.rank || left.order - right.order);
  const seen = new Set<string>();
  for (const candidate of ranked) {
    if (seen.has(candidate.path) || recipes.length > maximumTests)
      continue;
    seen.add(candidate.path);
    const test = testRecipe(index, candidate.path, candidate.reason, unsupported);
    if (test)
      recipes.push(test);
  }
  if (recipes.some(item => item.kind === 'node-test-file.v1'))
    rules.push('Tests: a related test file is runnable only when its package test script runs it through node --test with plain flags and a matching pattern.');
  if (!candidates.length)
    rules.push('Tests: no related test file was found by source reference, file name or objective text.');
  return { recipes, unsupported: unsupported.slice(0, 8), rules };
}

/** The saved files a check's evidence depends on. Whole-project checks bind every indexed file. */
export function projectCheckInputs(index: ProjectIndex, check: ProjectCheckRecipe): {
  identity: string;
  files: Record<string, string | null>
} {
  const files: Record<string, string | null> = {};
  if (check.covers === 'project') {
    for (const path of [...index.paths].sort())
      files[path] = index.sources.get(path)?.sha256 ?? null;
    return { identity: digest(['project', index.identity]), files };
  }
  const pending = [check.testPath!, check.manifest, ...(index.sources.has('package.json') ? ['package.json'] : [])];
  const visited = new Set<string>();
  while (pending.length && visited.size < 4000) {
    const path = pending.pop()!;
    if (visited.has(path))
      continue;
    visited.add(path);
    for (const edge of index.outgoing.get(path) ?? [])
      pending.push(edge.target);
  }
  for (const path of [...visited].sort())
    files[path] = index.sources.get(path)?.sha256 ?? null;
  return { identity: digest(['files', files]), files };
}

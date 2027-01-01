import { architectureDrift, architectureSnapshot } from './architecture-watch.js';
import { dependents } from './project-context.js';
import type { ProjectIndex } from './project-intelligence.js';
import { projectTestPath } from './project-intelligence.js';
import { projectArea } from './project-map.js';
import { projectAliases } from './project-relationships.js';
import { shapeChanges, staleUses } from './response-shapes.js';
import { reviewPriorities } from './review-priorities.js';

/** One file that a push would change, with the lines that it adds. */
export type PushFile = Readonly<{
  path: string;
  /** Git's letter: added, modified, deleted or changed type. */
  status: string;
  added?: number;
  removed?: number;
  lines: readonly Readonly<{
    line: number;
    text: string
  }>[];
  /** Its name is one that usually holds keys. Its content was not read. */
  private?: true
}>;

/** What Git knows about the local work and about origin, as origin was fetched last. Nothing here contacted a server. */
export type PushState = Readonly<{
  branch?: string;
  /** The branch of origin with which the work is compared. */
  base: string;
  /** Commits that the base does not have, and commits of the base that the local work does not have. */
  ahead: number;
  behind: number;
  /** Commits that no branch of origin has. */
  unpushed: number;
  /** The branch to which a push goes, with the commits that only origin has. */
  upstream?: Readonly<{
    name: string;
    behind: number
  }>;
  fetchedUtc?: string;
  commits: readonly Readonly<{
    id: string;
    subject: string
  }>[];
  /** `commits` is what a push sends. `saved` also holds edits, because nothing is committed yet. */
  candidate: 'commits' | 'saved';
  files: readonly PushFile[];
  /** Saved edits that are in no commit, so a push would leave them behind. */
  pending: readonly string[];
  /** Files that origin changed since the local work left it. */
  originFiles: readonly string[];
  /** Files that Git cannot join by itself. Absent when this Git could not try. */
  conflicts?: readonly string[];
  /** Some added lines were too many to read. */
  shortened?: boolean
}>;

export type PushFindingKind = 'behind' | 'conflict' | 'coupled' | 'credential' | 'cycle' | 'leftover' | 'marker' | 'pending' | 'private' | 'removed' | 'same-file' | 'unread' | 'untested';

/** One thing to settle. `stop` breaks something or cannot be taken back; `look` needs a person; `note` is worth knowing. */
export type PushFinding = Readonly<{
  severity: 'look' | 'note' | 'stop';
  kind: PushFindingKind;
  path?: string;
  line?: number;
  text: string;
  next: string
}>;

/** Figures of the whole project at one moment. */
export type ProjectMeasure = Readonly<{
  files: number;
  lines: number;
  references: number;
  areas: number;
  /** Files that cannot change alone, because they reach each other. */
  cycleFiles: number;
  /** Source files that no test reaches through any reference, out of all source files. */
  unreached: number;
  code: number
}>;

export type PushReview = Readonly<{
  verdict: 'clear' | 'look' | 'stop';
  state: Omit<PushState, 'files'>;
  findings: readonly PushFinding[];
  /** The project where the work left origin, and with the work in it. */
  before: ProjectMeasure;
  after: ProjectMeasure;
  change: Readonly<{
    files: number;
    added: number;
    removed: number;
    /** Files that reach a changed one, by the number of steps. The last entry holds every longer way. */
    ripples: readonly number[];
    reached: number;
    /** Tests that reach a changed file. */
    tests: readonly string[];
    areas: readonly Readonly<{
      area: string;
      changed: number;
      reached: number;
      files: number
    }>[]
  }>;
  /** Changed files in the order in which reading them gains most. */
  read: readonly Readonly<{
    path: string;
    added?: number;
    removed?: number;
    users: number;
    tests: number
  }>[];
  partial: boolean
}>;

const scriptFile = /\.(?:[cm]?[jt]sx?|svelte|vue)$/i;
const codeFile = /\.(?:[jt]sx?|[cm][jt]s|rs|py|go|java|cs|kt|rb|c|cc|cpp|h|hpp|php|swift|svelte|vue)$/i;
/** Credentials in the exact forms in which services issue them. The heading of a key counts only where a key follows. */
const issued = /^\s*["'`]?-{5}BEGIN [A-Z ]*PRIVATE KEY-{5}\s*$|-{5}BEGIN [A-Z ]*PRIVATE KEY-{5}(?:\\[nr]|\s)*[A-Za-z0-9+/]{20,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_\w{40,}|\bxox[abprs]-[\w-]{20,}|\b[sr]k_live_[A-Za-z0-9]{16,}|\bsk-[\w-]{24,}|:\/\/[^\s/:@'"`${}]+:[^\s/@'"`${}]{6,}@/;
const assigned = /\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|secret|private[_-]?key)["']?\s*[:=]\s*["'`]([A-Za-z0-9+/_=.-]{16,})["'`]/i;
const marker = /^(?:<{7}|>{7}|\|{7})(?: |$)/;
const leftover = /^\s*debugger;?\s*$|\b(?:describe|it|test|suite|context)\.only\s*\(|\bfdescribe\s*\(|^\s*(?:breakpoint\(\)|import pdb|binding\.pry)/;
/** References that bind two files. A file name in a text, or a build output, does not. */
const binding: ReadonlySet<string> = new Set(['import', 'include', 'module', 'package']);
const steps = 4;
const maximumListed = 60;
/** Two files belong together when most commits of one also changed the other. */
const coupledShare = .7;
const coupledCommits = 5;
/** A list of guesses that is too long hides what matters. */
const maximumCoupled = 5;

/** A key has both letters and digits and few repeats. A placeholder such as `your-api-key-here` has not. */
function random(value: string): boolean {
  return /\d/.test(value) && /[A-Za-z]/.test(value) && new Set(value).size >= 10 && !/example|placeholder|your[-_]|xxxx|1234/i.test(value);
}

/** The group of every file that reaches itself through others. Iterative, so a deep project cannot exhaust the stack. */
function cycles(index: ProjectIndex): Map<string, number> {
  const next = (path: string) => (index.outgoing.get(path) ?? []).filter(edge => binding.has(edge.kind) && codeFile.test(edge.target)).map(edge => edge.target);
  const order = new Map<string, number>();
  const low = new Map<string, number>();
  const open: string[] = [];
  const waiting = new Set<string>();
  const groups = new Map<string, number>();
  let group = 0;
  for (const start of index.sources.keys()) {
    if (order.has(start) || !codeFile.test(start))
      continue;
    const work = [{ path: start, at: 0, targets: next(start) }];
    while (work.length) {
      const item = work.at(-1)!;
      if (!item.at) {
        order.set(item.path, order.size);
        low.set(item.path, order.get(item.path)!);
        open.push(item.path);
        waiting.add(item.path);
      }
      const target = item.targets[item.at++];
      if (target !== undefined) {
        if (!order.has(target))
          work.push({ path: target, at: 0, targets: next(target) });
        else if (waiting.has(target))
          low.set(item.path, Math.min(low.get(item.path)!, order.get(target)!));
        continue;
      }
      work.pop();
      const parent = work.at(-1);
      if (parent)
        low.set(parent.path, Math.min(low.get(parent.path)!, low.get(item.path)!));
      if (low.get(item.path) !== order.get(item.path))
        continue;
      const members = open.splice(open.lastIndexOf(item.path));
      members.forEach(path => waiting.delete(path));
      if (members.length > 1) {
        members.forEach(path => groups.set(path, group));
        group++;
      }
    }
  }
  return groups;
}

/** Every file that a test reaches, through any number of references. */
function tested(index: ProjectIndex): Set<string> {
  const found = new Set([...index.sources.keys()].filter(projectTestPath));
  for (const path of found)
    for (const edge of index.outgoing.get(path) ?? [])
      found.add(edge.target);
  return found;
}

function measure(index: ProjectIndex, groups: ReadonlyMap<string, number>, reached: ReadonlySet<string>): ProjectMeasure {
  const code = [...index.sources.keys()].filter(path => codeFile.test(path) && !projectTestPath(path));
  let lines = 0;
  for (const { text } of index.sources.values())
    lines += text ? text.split('\n').length : 0;
  return {
    files: index.paths.size, lines, references: index.relationships, areas: new Set([...index.paths].map(projectArea)).size, cycleFiles: groups.size,
    unreached: code.filter(path => !reached.has(path)).length, code: code.length
  };
}

/** Files that reach the given ones, by their number of steps. */
function distances(index: ProjectIndex, paths: readonly string[]): Map<string, number> {
  const found = new Map(paths.map(path => [path, 0]));
  for (const [path, distance] of found)
    for (const edge of index.incoming.get(path) ?? [])
      if (!found.has(edge.source))
        found.set(edge.source, distance + 1);
  return found;
}

/** What the added lines say by themselves. A credential is named by its place, never repeated. */
function lineFindings({ lines, path }: PushFile): PushFinding[] {
  const found: PushFinding[] = [];
  const test = projectTestPath(path);
  for (const { line, text } of lines) {
    if (marker.test(text))
      found.push({ severity: 'stop', kind: 'marker', path, line, text: 'An unresolved merge marker is in the file.', next: 'Finish the merge of this file.' });
    if (text.length > 4096)
      continue;
    const value = assigned.exec(text)?.[1];
    if (issued.test(text) || value && !test && random(value))
      found.push({ severity: test ? 'look' : 'stop', kind: 'credential', path, line, text: 'This line looks like a credential. After a push it must count as known to others.', next: 'Move it to secret storage and take it out of every commit before the push. If it was real and shared before, replace it.' });
    if (codeFile.test(path) && leftover.test(text))
      found.push({ severity: 'look', kind: 'leftover', path, line, text: /only|fdescribe/.test(text) ? 'Only this test runs; the others are skipped without a word.' : 'A stop for the debugger is left in the code.', next: 'Remove it before the push.' });
  }
  return found;
}

/** What changed around the files: names that others still use, new cycles, and files that usually change together. */
function structureFindings(before: ProjectIndex, after: ProjectIndex, state: PushState, groupsBefore: ReadonlyMap<string, number>, groupsAfter: ReadonlyMap<string, number>, pairs: PushHistory['pairs']): PushFinding[] {
  const found: PushFinding[] = [];
  const paths = state.files.map(file => file.path);
  const changed = new Set(paths);
  for (const use of staleUses(after, shapeChanges(before, after, paths)).slice(0, 20))
    found.push({
      severity: use.basis === 'import' ? 'stop' : 'look', kind: 'removed', path: use.path, line: use.line, text: `This line still uses ${use.member === use.shape ? use.shape : `${use.member} of ${use.shape}`}, which the change removes.`,
      next: use.test ? 'Update the test, or keep the name.' : 'Update this use in the same push, or keep the name.'
    });
  for (const edge of architectureDrift(architectureSnapshot(before), architectureSnapshot(after)).added) {
    const group = groupsAfter.get(edge.source);
    if (binding.has(edge.kind) && group !== undefined && group === groupsAfter.get(edge.target) && (!groupsBefore.has(edge.source) || groupsBefore.get(edge.source) !== groupsBefore.get(edge.target)))
      found.push({ severity: 'look', kind: 'cycle', path: edge.source, line: edge.line, text: `This reference to ${edge.target} closes a new cycle: neither file can change alone from now on.`, next: 'Move what both need to a third file, or turn the reference around.' });
  }
  let coupled = 0;
  for (const { left, right, share, together } of pairs) {
    if (coupled === maximumCoupled)
      break;
    if (share < coupledShare || together < coupledCommits || changed.has(left) === changed.has(right))
      continue;
    const [touched, missing] = changed.has(left) ? [left, right] : [right, left];
    // One line about a file is enough, whichever of its companions changed.
    if (after.paths.has(missing) && !found.some(item => item.kind === 'coupled' && item.path === missing) && ++coupled)
      found.push({ severity: 'note', kind: 'coupled', path: missing, text: `It changed together with ${touched} in ${together} earlier commits, and this work leaves it as it is.`, next: 'Check whether it needs the same change.' });
  }
  return found;
}

const unreadLanguages: Readonly<Record<string, string>> = { cs: 'C#', go: 'Go', java: 'Java', kt: 'Kotlin', php: 'PHP', rb: 'Ruby', swift: 'Swift' };
const aliased = /\b(?:from|import|require)\s*\(?\s*['"]([@~]\/[^'"\n]+)['"]/g;

/** Changed code whose users the index cannot name. Silence about it would read as "nobody uses this". */
function unreadFindings(after: ProjectIndex, state: PushState): PushFinding[] {
  const found: PushFinding[] = [];
  const languages = new Map<string, string[]>();
  for (const { path } of state.files) {
    const language = unreadLanguages[/\.(\w+)$/.exec(path)?.[1]?.toLowerCase() ?? ''];
    if (language)
      languages.set(language, [...languages.get(language) ?? [], path]);
  }
  for (const [language, paths] of languages)
    found.push({
      severity: 'look', kind: 'unread', ...(paths.length === 1 ? { path: paths[0] } : {}), text: `Moesis does not follow references in ${language} yet, so it cannot say who uses ${paths.length === 1 ? 'this file' : `the ${paths.length} changed ${language} files`}.`,
      next: 'Run the compiler and the tests before the push.'
    });
  // An alias that only a build script declares leads nowhere here.
  const declared = projectAliases(after.sources.values()).filter(({ pattern }) => pattern !== '*').map(({ pattern }) => pattern.split('*')[0]!);
  if (state.files.some(file => scriptFile.test(file.path)))
    for (const source of after.sources.values()) {
      if (!scriptFile.test(source.path) || !/['"][@~]\//.test(source.text))
        continue;
      if ([...source.text.matchAll(aliased)].some(match => !declared.some(start => match[1]!.startsWith(start)))) {
        found.push({ severity: 'look', kind: 'unread', path: source.path, text: 'Imports here use an alias that no saved tsconfig.json, jsconfig.json or package.json explains, so some users of the changed files may be missing.', next: 'Declare the alias in tsconfig.json, or run the tests before the push.' });
        break;
      }
    }
  return found;
}

/** What stands between the local work and origin. */
function originFindings(state: PushState): PushFinding[] {
  const found: PushFinding[] = [];
  const changed = new Set(state.files.map(file => file.path));
  const count = (total: number) => `${total} ${total === 1 ? 'commit' : 'commits'}`;
  if (state.upstream?.behind)
    found.push({ severity: 'stop', kind: 'behind', text: `${state.upstream.name} has ${count(state.upstream.behind)} that you do not have. A push would be refused.`, next: 'Take in those commits first. Do not force the push.' });
  const conflicts = new Set(state.conflicts);
  for (const path of conflicts)
    found.push({ severity: 'stop', kind: 'conflict', path, text: `You and ${state.base} changed the same part. Git cannot join them.`, next: `Merge ${state.base} and settle this file.` });
  for (const path of state.originFiles)
    if (changed.has(path) && !conflicts.has(path))
      found.push({ severity: 'look', kind: 'same-file', path, text: `${state.base} changed this file too since you started.${state.conflicts ? ' Git can join both, which does not prove that they work together.' : ''}`, next: `Merge ${state.base} and run its checks again.` });
  if (state.pending.length && state.candidate === 'commits')
    found.push({ severity: 'look', kind: 'pending', text: `${state.pending.length} saved ${state.pending.length === 1 ? 'file is' : 'files are'} in no commit: ${state.pending.slice(0, 5).join(', ')}${state.pending.length > 5 ? ' and more' : ''}.`, next: 'Commit them, or confirm that they do not belong to this push.' });
  return found;
}

/** What earlier commits say about the project. */
export type PushHistory = Readonly<{
  changes?: ReadonlyMap<string, number>;
  pairs: readonly Readonly<{
    left: string;
    right: string;
    together: number;
    share: number
  }>[]
}>;

/**
 * Reviews what a push would send, against the point where the work left origin. It reads two states of the project and
 * runs nothing, so it costs no tokens and gives the same answer each time. It cannot judge whether the logic is right:
 * `read` says where a person or an agent should look for that first.
 */
export function pushReview(before: ProjectIndex, after: ProjectIndex, state: PushState, history: PushHistory = { pairs: [] }): PushReview {
  const paths = state.files.map(file => file.path);
  const groupsBefore = cycles(before), groupsAfter = cycles(after);
  const reachedByTests = tested(after);
  const distance = distances(after, paths.filter(path => after.paths.has(path)));
  // Whoever used a deleted file is reached by the change as well.
  for (const path of paths.filter(item => !after.paths.has(item)))
    for (const edge of before.incoming.get(path) ?? [])
      if (after.paths.has(edge.source) && !distance.has(edge.source))
        distance.set(edge.source, 1);
  const ripples = Array.from({ length: steps }, () => 0);
  const areas = new Map<string, { area: string; changed: number; reached: number; files: number }>();
  const areaOf = (path: string) => {
    const area = projectArea(path);
    const known = areas.get(area) ?? { area, changed: 0, reached: 0, files: 0 };
    areas.set(area, known);
    return known;
  };
  for (const path of after.paths)
    areaOf(path).files++;
  for (const path of paths)
    areaOf(path).changed++;
  for (const [path, length] of distance)
    if (length) {
      ripples[Math.min(length, steps) - 1]++;
      areaOf(path).reached++;
    }
  const untested = state.files.filter(({ path }) => after.sources.has(path) && codeFile.test(path) && !projectTestPath(path) && !reachedByTests.has(path)).map(({ path }) => path);
  const rank = { stop: 0, look: 1, note: 2 };
  const findings = [
    ...state.files.filter(file => file.private && file.status !== 'D').map(({ path }): PushFinding => ({ severity: 'stop', kind: 'private', path, text: 'A file with this name usually holds keys. Its content was not read.', next: 'Take it out of every commit and add it to .gitignore, unless it holds no secret.' })),
    ...originFindings(state), ...state.files.flatMap(lineFindings), ...unreadFindings(after, state), ...structureFindings(before, after, state, groupsBefore, groupsAfter, history.pairs),
    ...(untested.length ? [{
      severity: 'note' as const, kind: 'untested' as const, ...(untested.length === 1 ? { path: untested[0] } : {}),
      text: untested.length === 1 ? 'No test reaches this file through any reference.' : `No test reaches ${untested.length} of the changed source files through any reference: ${untested.slice(0, 6).join(', ')}${untested.length > 6 ? ' and more' : ''}.`, next: 'Check the changed behavior by hand, or add a test.'
    }] : [])
  ].sort((left, right) => rank[left.severity] - rank[right.severity]);
  const byPath = new Map(state.files.map(file => [file.path, file]));
  const priorities = reviewPriorities(after, history.changes).filter(item => byPath.has(item.path));
  const { files: _files, ...rest } = state;
  return {
    verdict: findings[0]?.severity === 'stop' ? 'stop' : findings[0]?.severity === 'look' ? 'look' : 'clear', state: rest, findings: findings.slice(0, maximumListed),
    before: measure(before, groupsBefore, tested(before)), after: measure(after, groupsAfter, reachedByTests),
    change: {
      files: paths.length, added: state.files.reduce((sum, file) => sum + (file.added ?? 0), 0), removed: state.files.reduce((sum, file) => sum + (file.removed ?? 0), 0),
      ripples, reached: ripples.reduce((sum, value) => sum + value, 0), tests: [...dependents(after, paths).keys()].filter(projectTestPath).sort().slice(0, maximumListed),
      areas: [...areas.values()].filter(item => item.changed || item.reached).sort((left, right) => right.changed - left.changed || right.reached - left.reached || left.area.localeCompare(right.area)).slice(0, 12)
    },
    read: priorities.slice(0, 25).map(({ path, tests, users }) => {
      const { added, removed } = byPath.get(path)!;
      return { path, ...(added === undefined ? {} : { added }), ...(removed === undefined ? {} : { removed }), users, tests };
    }),
    partial: before.partial || after.partial || state.shortened === true
  };
}

const code = (value: string) => `\`${value.replaceAll('`', '')}\``;
const words = { stop: 'Do not push yet', look: 'Settle these points before the push', clear: 'Nothing in the structure stands against the push' };

/** The review as a document that can be kept or shared. */
export function pushReviewDocument(review: PushReview): string {
  const { after, before, change, state } = review;
  const row = (label: string, first: number, second: number) => `| ${label} | ${first} | ${second} | ${second === first ? 'same' : `${second > first ? '+' : '−'}${Math.abs(second - first)}`} |`;
  const listed = (severity: PushFinding['severity']) => review.findings.filter(item => item.severity === severity).map(item => `- ${item.path ? `${code(item.path + (item.line ? `:${item.line}` : ''))}: ` : ''}${item.text} ${item.next}`);
  const section = (title: string, lines: readonly string[]) => lines.length ? [`## ${title}`, '', ...lines, ''] : [];
  return [
    `**${words[review.verdict]}.**`, '',
    `${state.branch ? code(state.branch) : 'The current commit'} against ${code(state.base)}: ${state.ahead} ahead, ${state.behind} behind${state.fetchedUtc ? `, as origin was fetched on ${state.fetchedUtc}` : ''}. ${state.candidate === 'saved' ? 'Nothing is committed yet, so the saved edits were reviewed.' : state.unpushed ? `${state.unpushed} of the commits are on no branch of origin yet.` : 'Every commit is already on a branch of origin.'}`, '',
    ...section('Stop', listed('stop')), ...section('Settle first', listed('look')), ...section('Worth knowing', listed('note')),
    '## The change', '', `${change.files} files (+${change.added} −${change.removed}). ${change.reached} more files depend on them; ${change.tests.length} tests reach them.`, '',
    ...(change.areas.length ? ['| Part | Changed | Reached | Files |', '| --- | ---: | ---: | ---: |', ...change.areas.map(item => `| ${item.area.replaceAll('|', '')} | ${item.changed} | ${item.reached} | ${item.files} |`), ''] : []),
    '## The whole project', '', '| Measure | Origin | With this work | Difference |', '| --- | ---: | ---: | ---: |',
    row('Files', before.files, after.files), row('Lines', before.lines, after.lines), row('References', before.references, after.references), row('Files in a cycle', before.cycleFiles, after.cycleFiles), row('Source files that no test reaches', before.unreached, after.unreached), '',
    ...section('Read in this order', review.read.slice(0, 12).map(item => `1. ${code(item.path)}: used by ${item.users}, tested by ${item.tests}.`)),
    '## Limits', '', `This compares structure, history and added lines. It ran no check and does not judge the logic.${review.partial ? ' The project was read in part, so something may be missing.' : ''}`, ''
  ].join('\n');
}

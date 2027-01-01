import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { indexProject } from '@moesis/alphanso/project-intelligence';
import type { ProjectIndex, ProjectSource } from '@moesis/alphanso/project-intelligence';
import { pushReview } from '@moesis/alphanso/project-workspace';
import type { PushFile, PushReview, PushState } from '@moesis/alphanso/project-workspace';
import { projectHistory } from './project-history.js';
import { projectPathExcluded } from './project-source.js';

const maximumOutput = 32 * 1024 * 1024;
const maximumFile = 256 * 1024;
const maximumLines = 20_000;
const patience = 30_000;
const example = /(?:^|[._-])(?:example|sample|template|dist)(?:$|[._-])/i;

type Answer = Readonly<{
  code: number;
  output: Buffer
}>;

/**
 * Runs one Git command that only reads. Inherited GIT_* variables, optional locks, lazy fetches and every network protocol
 * are off, so nothing here changes the repository or contacts a server.
 */
function run(root: string, values: readonly string[], input?: string, extra: NodeJS.ProcessEnv = {}): Promise<Answer> {
  return new Promise((done, fail) => {
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('GIT_'))), GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', ...extra };
    const child = spawn('git', ['--no-replace-objects', '-c', 'core.quotepath=off', '-c', 'core.fsmonitor=false', ...values], { cwd: root, env, windowsHide: true, timeout: patience, stdio: ['pipe', 'pipe', 'ignore'] });
    const parts: Buffer[] = [];
    let size = 0;
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
    child.stdout.on('data', (part: Buffer) => {
      size += part.length;
      if (size > maximumOutput)
        child.kill();
      else
        parts.push(part);
    });
    child.on('error', () => fail(new Error('Git could not start.')));
    child.on('close', code => size > maximumOutput ? fail(new Error('The change is too large to review at once.')) : done({ code: code ?? -1, output: Buffer.concat(parts) }));
  });
}

async function text(root: string, values: readonly string[], input?: string): Promise<string | undefined> {
  const { code, output } = await run(root, values, input);
  return code === 0 ? output.toString('utf8') : undefined;
}

async function needed(root: string, values: readonly string[]): Promise<string> {
  const result = await text(root, values);
  if (result === undefined)
    throw new Error('Git could not compare this work with origin.');
  return result;
}

const entries = (value: string): string[] => value.split('\0').filter(Boolean);
const total = (value: string | undefined): number => Number(value?.trim()) || 0;

/** The content of files at one commit, in one Git process. A file that is absent, large or binary has none. */
async function contents(root: string, commit: string, paths: readonly string[]): Promise<Map<string, string>> {
  const wanted = paths.filter(path => !/[\r\n]/.test(path));
  const found = new Map<string, string>();
  const names = (path: string) => `${commit}:./${path}\n`;
  // Sizes come first, so that a large file is never read.
  const sizes = (await run(root, ['cat-file', '--batch-check=%(objecttype) %(objectsize)'], wanted.map(names).join(''))).output.toString('utf8').split('\n');
  let budget = maximumOutput / 2;
  const small = wanted.filter((_, at) => {
    const [type, size] = (sizes[at] ?? '').split(' ');
    const fits = type === 'blob' && Number(size) <= maximumFile && Number(size) <= budget;
    if (fits)
      budget -= Number(size);
    return fits;
  });
  const { output } = small.length ? await run(root, ['cat-file', '--batch=%(objectsize)'], small.map(names).join('')) : { output: Buffer.alloc(0) };
  let at = 0;
  for (const path of small) {
    const end = output.indexOf(10, at);
    const size = Number(output.subarray(at, end).toString('utf8'));
    if (end < 0 || !Number.isInteger(size))
      throw new Error('Git gave an incomplete answer.');
    const body = output.subarray(end + 1, end + 1 + size);
    at = end + size + 2;
    if (!body.includes(0))
      found.set(path, body.toString('utf8'));
  }
  return found;
}

/** The project as one commit holds it, for the files that differ from the saved ones. The rest is the same and is not read again. */
async function indexAt(root: string, commit: string, saved: ProjectIndex, differing: readonly string[]): Promise<ProjectIndex> {
  const paths = differing.filter(path => !projectPathExcluded(path));
  if (!paths.length)
    return saved;
  const [listed, texts] = await Promise.all([
    run(root, ['ls-tree', '-r', '-z', '--name-only', commit, '--', '.']).then(({ output }) => new Set(entries(output.toString('utf8')))), contents(root, commit, paths)
  ]);
  const files = new Set(saved.paths);
  const sources = new Map(saved.sources);
  for (const path of paths) {
    const value = texts.get(path);
    if (listed.has(path))
      files.add(path);
    else
      files.delete(path);
    if (value === undefined)
      sources.delete(path);
    else
      sources.set(path, { path, text: value, bytes: Buffer.byteLength(value), sha256: createHash('sha256').update(value).digest('hex') } satisfies ProjectSource);
  }
  return indexProject([...files].sort(), [...sources.values()], saved.partial);
}

/** The lines that a change adds, by file, from a diff without context. */
function addedLines(diff: string): {
  lines: Map<string, { line: number; text: string }[]>;
  shortened: boolean
} {
  const lines = new Map<string, { line: number; text: string }[]>();
  let current: { line: number; text: string }[] | undefined;
  let line = 0;
  let left = 0;
  let count = 0;
  for (const value of diff.split('\n')) {
    // Inside a hunk, a line is content even when it looks like a heading.
    if (left > 0 && value.startsWith('+')) {
      left--;
      if (current && count < maximumLines) {
        current.push({ line, text: value.slice(1).replace(/\r$/, '') });
        count++;
      }
      line++;
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(value);
    if (hunk) {
      line = Number(hunk[1]);
      left = Number(hunk[2] ?? 1);
    } else if (value.startsWith('+++ ')) {
      const path = value.slice(4).replace(/\t$/, '');
      current = path === '/dev/null' || path.startsWith('"') || projectPathExcluded(path) ? undefined : [];
      if (current)
        lines.set(path, current);
    }
  }
  return { lines, shortened: count >= maximumLines };
}

/** Files that Git could not join, tried on copies of nothing but Git's own objects in a folder that is removed again. */
async function conflictsOf(root: string, base: string): Promise<string[] | undefined> {
  // A merge program that this computer configured would run here, so it is left to the real merge.
  if (await text(root, ['config', '--get-regexp', '^merge\\..*\\.driver$']))
    return undefined;
  const objects = await text(root, ['rev-parse', '--git-path', 'objects']);
  if (!objects)
    return undefined;
  const folder = await mkdtemp(join(tmpdir(), 'moesis-merge-'));
  try {
    const { code, output } = await run(root, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', 'HEAD', base], undefined, { GIT_OBJECT_DIRECTORY: folder, GIT_ALTERNATE_OBJECT_DIRECTORIES: resolve(root, objects.trim()) });
    const prefix = (await text(root, ['rev-parse', '--show-prefix']))?.trim() ?? '';
    return code === 0 ? [] : code === 1 ? [...new Set(entries(output.toString('utf8')).slice(1))].filter(path => path.startsWith(prefix)).map(path => path.slice(prefix.length)) : undefined;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** The branch of origin that work is compared with: the one that is named, or the default branch of origin. */
async function baseOf(root: string, asked?: string): Promise<string> {
  if (asked) {
    if (asked.length > 200 || asked.startsWith('-') || /[\s~^:?*[\\\u0000-\u001f]/.test(asked))
      throw new Error('Enter the name of a branch, tag or commit.');
    if (await text(root, ['rev-parse', '--verify', '--quiet', `${asked}^{commit}`]) === undefined)
      throw new Error(`${asked} is not known here. Fetch origin first, or enter another branch.`);
    return asked;
  }
  const standard = (await text(root, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']))?.trim();
  for (const name of [standard, 'origin/main', 'origin/master', 'origin/develop'])
    if (name && await text(root, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`]) !== undefined)
      return name;
  const upstream = (await text(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']))?.trim();
  if (upstream)
    return upstream;
  throw new Error('This project has no fetched branch of origin. Fetch origin first, or enter the branch to compare with.');
}

/** Compares the local work with origin and reviews what a push would send. It reads Git and saved files, and runs nothing. */
export async function reviewPush(root: string, saved: ProjectIndex, asked?: string): Promise<PushReview> {
  if ((await text(root, ['rev-parse', '--is-inside-work-tree']))?.trim() !== 'true')
    throw new Error('This folder is not in a Git repository.');
  if (await text(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']) === undefined)
    throw new Error('This repository has no commit yet.');
  const base = await baseOf(root, asked);
  const from = (await text(root, ['merge-base', 'HEAD', base]))?.trim();
  if (!from)
    throw new Error(`The current branch and ${base} share no commit.`);
  const diff = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--relative'];
  const [ahead, behind, unpushed, branch, upstream, commits, pending, untracked, originFiles, fetched, history] = await Promise.all([
    needed(root, ['rev-list', '--count', `${from}..HEAD`]), needed(root, ['rev-list', '--count', `HEAD..${base}`]), text(root, ['rev-list', '--count', 'HEAD', '--not', '--remotes=origin']),
    text(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']), text(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']), needed(root, ['log', '--max-count=50', '-z', '--format=%h%x09%s', `${from}..HEAD`]),
    needed(root, [...diff, '-z', '--name-only', 'HEAD', '--', '.']), needed(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', '.']), needed(root, [...diff, '-z', '--name-only', from, base, '--', '.']),
    text(root, ['rev-parse', '--git-path', 'FETCH_HEAD']).then(path => path ? stat(resolve(root, path.trim())) : undefined).then(facts => facts?.mtime.toISOString(), () => undefined),
    projectHistory(root, saved).catch(() => undefined)
  ]);
  const tracking = upstream?.trim();
  const waiting = [...new Set([...entries(pending), ...entries(untracked)])].sort();
  const candidate = Number(ahead) ? 'commits' as const : 'saved' as const;
  const range = candidate === 'commits' ? [from, 'HEAD'] : [from];
  const [states, counts, patch, conflicts, only] = await Promise.all([
    needed(root, [...diff, '-z', '--name-status', ...range, '--', '.']), needed(root, [...diff, '-z', '--numstat', ...range, '--', '.']), needed(root, [...diff, '--no-color', '--no-prefix', '-U0', ...range, '--', '.']),
    Number(ahead) && Number(behind) ? conflictsOf(root, base).catch(() => undefined) : Promise.resolve([]), tracking ? text(root, ['rev-list', '--count', `HEAD..${tracking}`]) : undefined
  ]);
  const { lines, shortened } = addedLines(patch);
  const files = new Map<string, PushFile>();
  const secret = (path: string) => projectPathExcluded(basename(path)) && !example.test(basename(path)) ? { private: true as const } : {};
  const parts = entries(states);
  for (let at = 0; at + 1 < parts.length; at += 2)
    files.set(parts[at + 1], { path: parts[at + 1], status: parts[at], lines: lines.get(parts[at + 1]) ?? [], ...secret(parts[at + 1]) });
  for (const entry of entries(counts)) {
    const [added, removed, path] = entry.split('\t');
    const file = files.get(path);
    if (file && added !== '-')
      files.set(path, { ...file, added: Number(added), removed: Number(removed) });
  }
  if (candidate === 'saved')
    for (const path of entries(untracked)) {
      const content = saved.sources.get(path)?.text;
      const written = content?.replace(/\n$/, '').split('\n').map((value, at) => ({ line: at + 1, text: value.replace(/\r$/, '') })) ?? [];
      files.set(path, { path, status: 'A', lines: written.slice(0, maximumLines), ...(content === undefined ? {} : { added: written.length, removed: 0 }), ...secret(path) });
    }
  if (!files.size)
    throw new Error(waiting.length ? 'No change differs from origin.' : `There is nothing to push: the work is the same as ${base}.`);
  const state: PushState = {
    ...(branch ? { branch: branch.trim() } : {}), base, ahead: Number(ahead), behind: Number(behind), unpushed: total(unpushed), ...(tracking ? { upstream: { name: tracking, behind: total(only) } } : {}), ...(fetched ? { fetchedUtc: fetched } : {}),
    commits: entries(commits).map(entry => {
      const [id, ...subject] = entry.trim().split('\t');
      return { id, subject: subject.join(' ').slice(0, 200) };
    }), candidate, files: [...files.values()].sort((left, right) => left.path.localeCompare(right.path)), pending: waiting, originFiles: entries(originFiles), ...(conflicts ? { conflicts } : {}), ...(shortened ? { shortened } : {})
  };
  const [before, after] = await Promise.all([
    indexAt(root, from, saved, [...new Set([...files.keys(), ...waiting])]), candidate === 'commits' ? indexAt(root, 'HEAD', saved, waiting) : saved
  ]);
  return pushReview(before, after, state, { pairs: history?.pairs ?? [], ...(history ? { changes: history.changes } : {}) });
}

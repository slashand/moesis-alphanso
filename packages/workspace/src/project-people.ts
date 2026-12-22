import { execFile } from 'node:child_process';
import { basename, join } from 'node:path';
import type { ProjectIndex } from '@moesis/alphanso/project-intelligence';

/** Someone who committed to the project lately, as Git names them, with the files that they touched, newest first. */
export type ProjectPerson = Readonly<{
  name: string;
  commits: number;
  last: Readonly<{
    id: string;
    title: string;
    utc: string
  }>;
  files: readonly string[]
}>;

/** Work that the branch in use does not have yet: another branch, or another working copy with changes not committed. */
export type ParallelWork = Readonly<{
  kind: 'branch' | 'copy';
  name: string;
  person?: string;
  title?: string;
  utc?: string;
  files: readonly string[]
}>;

export type ProjectPeople = Readonly<{
  branch?: string;
  people: readonly ProjectPerson[];
  parallel: readonly ParallelWork[]
}>;

const maximumBranches = 12;
const maximumCommits = 400;
const maximumCopies = 6;
const maximumFiles = 400;
const maximumOutput = 16 * 1024 * 1024;
const maximumPeople = 24;
const recentDays = 60;

function git(root: string, values: readonly string[]): Promise<string | undefined> {
  return new Promise(resolve => {
    execFile('git', ['-c', 'core.quotepath=off', '-c', 'core.fsmonitor=false', '-C', root, ...values], { encoding: 'utf8', maxBuffer: maximumOutput, timeout: 15_000, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } },
      (error, output) => resolve(error ? undefined : output));
  });
}

const linesOf = (text: string | undefined): string[] => (text ?? '').split('\n').map(line => line.trim()).filter(Boolean);

async function recentPeople(root: string, index: ProjectIndex): Promise<ProjectPerson[]> {
  const output = await git(root, ['log', `--max-count=${maximumCommits}`, `--since=${recentDays}.days`, '--no-merges', '--relative', '--name-only', '--format=%x00%H%x09%cI%x09%aN%x09%s', '--', '.']);
  const people = new Map<string, {
    commits: number;
    files: Set<string>;
    last: ProjectPerson['last']
  }>();
  for (const block of (output ?? '').split('\0').slice(1)) {
    const [head = '', ...names] = linesOf(block);
    const [id = '', utc = '', name = '', ...title] = head.split('\t');
    const known = people.get(name) ?? { commits: 0, files: new Set<string>(), last: { id, utc, title: title.join(' ').slice(0, 160) } };
    known.commits++;
    for (const path of names)
      if (known.files.size < maximumFiles && index.sources.has(path))
        known.files.add(path);
    if (name)
      people.set(name, known);
  }
  return [...people].slice(0, maximumPeople).map(([name, { commits, files, last }]) => ({ name, commits, last, files: [...files] }));
}

/** Branches that hold commits which the branch in use does not have. A branch of a server is as it was last fetched. */
async function openBranches(root: string): Promise<ParallelWork[]> {
  const output = await git(root, ['for-each-ref', '--sort=-committerdate', '--count=60', '--no-merged=HEAD', '--format=%(objectname)%09%(refname:short)%09%(committerdate:iso-strict)%09%(authorname)%09%(subject)%09%(symref)', 'refs/heads', 'refs/remotes']);
  const oldest = Date.now() - recentDays * 24 * 60 * 60 * 1000;
  const tips = new Map<string, {
    name: string;
    person: string;
    title: string;
    utc: string
  }>();
  for (const line of linesOf(output)) {
    const [id = '', name = '', utc = '', person = '', title = '', alias = ''] = line.split('\t');
    if (!alias && !tips.has(id) && Date.parse(utc) > oldest)
      tips.set(id, { name, person, title: title.slice(0, 160), utc });
  }
  const found = await Promise.all([...tips].slice(0, maximumBranches).map(async ([id, tip]): Promise<ParallelWork> =>
    ({ kind: 'branch', ...tip, files: linesOf(await git(root, ['diff', '--name-only', '--no-ext-diff', '--relative', `HEAD...${id}`, '--', '.'])).slice(0, maximumFiles) })));
  return found.filter(item => item.files.length);
}

/** Other working copies of the same repository with files that are changed and not committed. Their folders are not named. */
async function otherCopies(root: string): Promise<ParallelWork[]> {
  const [list, top, inside] = await Promise.all([git(root, ['worktree', 'list', '--porcelain']), git(root, ['rev-parse', '--show-toplevel']), git(root, ['rev-parse', '--show-prefix'])]);
  const prefix = (inside ?? '').trim();
  const same = (left: string, right: string) => left.replaceAll('\\', '/').toLowerCase() === right.replaceAll('\\', '/').toLowerCase();
  const copies = (list ?? '').split(/\n\n+/).map(block => {
    const entries = new Map(linesOf(block).map(line => [line.split(' ')[0], line.slice(line.indexOf(' ') + 1)]));
    return { branch: entries.get('branch')?.replace('refs/heads/', ''), gone: entries.has('prunable') || entries.has('bare'), path: entries.get('worktree') ?? '' };
  }).filter(({ gone, path }) => path && !gone && !same(path, (top ?? '').trim()));
  const found = await Promise.all(copies.slice(0, maximumCopies).map(async ({ branch, path }): Promise<ParallelWork> => {
    const output = await git(join(path, prefix), ['status', '--porcelain=v1', '-z', '--no-renames', '--', '.']);
    const files = (output ?? '').split('\0').filter(line => line.length > 3).map(line => line.slice(3)).filter(file => file.startsWith(prefix) && !file.endsWith('/')).map(file => file.slice(prefix.length));
    return { kind: 'copy', name: branch ?? basename(path), files: files.slice(0, maximumFiles) };
  }));
  return found.filter(item => item.files.length);
}

/**
 * Who works on a project and where, read with Git on this computer: the recent authors, branches that are not merged here
 * and other working copies. It fetches nothing, and only the page that asks for it shows the names.
 */
export async function projectPeople(root: string, index: ProjectIndex): Promise<ProjectPeople | undefined> {
  const branch = await git(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch === undefined)
    return undefined;
  const [people, branches, copies] = await Promise.all([recentPeople(root, index), openBranches(root), otherCopies(root)]);
  return { branch: branch.trim(), people, parallel: [...copies, ...branches] };
}

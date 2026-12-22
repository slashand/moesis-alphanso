import { execFile } from 'node:child_process';
import type { ProjectIndex } from '@moesis/alphanso/project-intelligence';

/** One commit with the project files it touched. It names no person. */
export type ProjectCommit = Readonly<{
  id: string;
  utc: string;
  files: readonly string[]
}>;

/** Two files that changed together, with how often each changed on its own. */
export type ChangeTogether = Readonly<{
  left: string;
  right: string;
  together: number;
  /** Share of the commits of the file that changed less often. */
  share: number
}>;

export type ProjectHistory = Readonly<{
  commits: readonly ProjectCommit[];
  /** How many commits touched each file. */
  changes: ReadonlyMap<string, number>;
  pairs: readonly ChangeTogether[];
  fromUtc?: string
}>;

const maximumCommits = 600;
const maximumOutput = 24 * 1024 * 1024;
/** A commit of more files is a sweep, such as a formatting run, and says nothing about which files belong together. */
const maximumTogether = 40;

function git(root: string, values: readonly string[]): Promise<string | undefined> {
  return new Promise(resolve => {
    execFile('git', ['-c', 'core.quotepath=off', '-c', 'core.fsmonitor=false', '-C', root, ...values], { encoding: 'utf8', maxBuffer: maximumOutput, timeout: 20_000, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } },
      (error, output) => resolve(error ? undefined : output));
  });
}

/** The recent commits of a project and what changed together, read with Git. Without a repository there is none. */
export async function projectHistory(root: string, index: ProjectIndex): Promise<ProjectHistory | undefined> {
  const output = await git(root, ['log', `--max-count=${maximumCommits}`, '--no-merges', '--relative', '--name-only', '--format=%x00%H%x09%cI', '--', '.']);
  if (!output)
    return undefined;
  const commits: ProjectCommit[] = [];
  const changes = new Map<string, number>();
  const together = new Map<string, number>();
  for (const block of output.split('\0').slice(1)) {
    const [head = '', ...names] = block.split('\n').map(line => line.trim()).filter(Boolean);
    const [id = '', utc = ''] = head.split('\t');
    const files = names.filter(path => index.sources.has(path));
    if (!files.length)
      continue;
    commits.push({ id, utc, files });
    for (const path of files)
      changes.set(path, (changes.get(path) ?? 0) + 1);
    if (files.length > maximumTogether)
      continue;
    const ordered = [...files].sort();
    for (const [position, left] of ordered.entries())
      for (const right of ordered.slice(position + 1))
        together.set(`${left}\n${right}`, (together.get(`${left}\n${right}`) ?? 0) + 1);
  }
  const pairs = [...together].filter(([, count]) => count > 1).map(([key, count]) => {
    const [left, right] = key.split('\n');
    return { left, right, together: count, share: count / Math.min(changes.get(left)!, changes.get(right)!) };
  }).sort((one, other) => other.together * other.share - one.together * one.share || one.left.localeCompare(other.left)).slice(0, 400);
  return { commits, changes, pairs, fromUtc: commits.at(-1)?.utc };
}

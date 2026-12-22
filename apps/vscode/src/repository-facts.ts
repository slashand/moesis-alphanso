import type { SourceRevision } from '@moesis/alphanso/project-workspace';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);

/** One committed or pending file against a base, with Git's line counts when the file is text. */
export type ChangedFile = {
  path: string;
  status: string;
  added?: number;
  removed?: number
};

/** One commit as a delivery report lists it. */
export type CommitFact = {
  hash: string;
  subject: string;
  committedUtc: string
};

/**
 * Runs one read-only Git command in a project folder. Inherited GIT_* variables, optional locks, lazy fetches and every
 * network protocol are disabled, so reading facts never changes the repository or contacts a remote.
 */
async function git(directory: string, args: readonly string[], input?: string): Promise<string> {
  const running = execute('git', ['--no-replace-objects', ...args], {
    cwd: directory,
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('GIT_'))), GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' },
    maxBuffer: 16 * 1024 * 1024, timeout: 15000, windowsHide: true
  });
  running.child.stdin?.on('error', () => undefined);
  running.child.stdin?.end(input);
  return (await running).stdout;
}

/** The commit, branch and pending state of a project. Every field is absent when the folder has no Git history. */
export async function sourceRevision(root: string): Promise<SourceRevision> {
  try {
    const commit = (await git(root, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
    const branch = await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']).then(text => text.trim(), () => '');
    const pending = await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=normal', '--', '.']);
    return { commit, ...(branch ? { branch } : {}), dirty: pending.length > 0 };
  } catch {
    return {};
  }
}

/**
 * The given project files that Git ignores, by every rule that applies to them, nested files and exclude lists included.
 * A tracked file is never among them. Without a repository nothing is ignored; a Git failure is an error, not an answer.
 */
export async function ignoredFiles(root: string, paths: readonly string[]): Promise<ReadonlySet<string>> {
  if (!paths.length || !await git(root, ['rev-parse', '--is-inside-work-tree']).then(() => true, (error: unknown) => {
    if (/not a git repository/i.test(String((error as {
      stderr?: unknown
    }).stderr ?? '')))
      return false;
    throw error;
  }))
    return new Set();
  const listed = await git(root, ['check-ignore', '-z', '--stdin'], paths.join('\0') + '\0').catch((error: {
    code?: unknown
  }) => {
    // Exit code 1 says that none of the paths is ignored.
    if (error.code === 1)
      return '';
    throw error;
  });
  return new Set(listed.split('\0').filter(Boolean));
}

/** The branch a change is usually compared with: the remote's default branch, or a local main or master. */
export async function defaultBase(root: string): Promise<string | undefined> {
  for (const args of [['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], ['rev-parse', '--verify', '--quiet', '--abbrev-ref', 'main'], ['rev-parse', '--verify', '--quiet', '--abbrev-ref', 'master']]) {
    const name = await git(root, args).then(text => text.trim(), () => '');
    if (name)
      return name;
  }
  return undefined;
}

/** Every file that differs from the point where the current work left its base, pending edits included. */
export async function changedFiles(root: string, base: string): Promise<ChangedFile[]> {
  if (!base || base.length > 200 || base.startsWith('-') || /[\s~^:?*[\\\u0000-\u001f]/.test(base))
    throw new Error('Enter the name of a branch, tag or commit.');
  let from: string;
  try {
    from = (await git(root, ['merge-base', 'HEAD', '--end-of-options', `${base}`])).trim();
  } catch {
    throw new Error(`${base} is not a commit this repository shares with the current branch.`);
  }
  const options = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--relative', '-z'];
  const [states, counts, untracked] = await Promise.all([git(root, [...options, '--name-status', from, '--', '.']), git(root, [...options, '--numstat', from, '--', '.']),
  git(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', '.'])]);
  const files = new Map<string, ChangedFile>();
  const parts = states.split('\0').filter(Boolean);
  for (let position = 0; position + 1 < parts.length; position += 2)
    files.set(parts[position + 1], { path: parts[position + 1], status: parts[position] });
  for (const entry of counts.split('\0').filter(Boolean)) {
    const [added, removed, path] = entry.split('\t');
    const file = files.get(path);
    if (file && added !== '-')
      Object.assign(file, { added: Number(added), removed: Number(removed) });
  }
  for (const path of untracked.split('\0').filter(Boolean))
    files.set(path, { path, status: 'A' });
  return [...files.values()].sort((left, right) => left.path.localeCompare(right.path));
}

/** Commits of the current branch within a period, newest first, or undefined without Git history. */
export async function commitsWithin(root: string, fromUtc: string, toUtc: string): Promise<CommitFact[] | undefined> {
  try {
    const text = await git(root, ['log', '--max-count=200', `--since=${fromUtc}`, `--until=${toUtc}`, '--no-show-signature', '--format=%H%x1f%cI%x1f%s%x1e', '--', '.']);
    return text.split('\x1e').map(entry => entry.trim().split('\x1f')).filter(parts => parts.length === 3).map(([hash, committed, subject]) => ({ hash, subject, committedUtc: new Date(committed).toISOString() }));
  } catch {
    return undefined;
  }
}

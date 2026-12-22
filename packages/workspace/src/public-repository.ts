import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { indexProject } from '@moesis/alphanso/project-intelligence';
import type { ProjectIndex, ProjectSource } from '@moesis/alphanso/project-intelligence';
import { projectPathExcluded } from './project-source.js';

/** The current files of a public repository, read once and kept nowhere. */
export type PublicRepository = Readonly<{
  /** `owner/name` on GitHub. */
  name: string;
  commit: string;
  index: ProjectIndex
}>;

const unreadable = /\.(?:png|gif|jpe?g|svg|webp|ico|pdf|wasm|exe|dll|so|dylib|bin|zip|gz|7z|jar|woff2?|ttf|mp[34]|lock|min\.js)$/i;
const maximumFiles = 15_000;
const maximumFileBytes = 256 * 1024;
const maximumReadBytes = 24 * 1024 * 1024;
const maximumListBytes = 8 * 1024 * 1024;
const timeout = 180_000;

/** The repository that the text names: `owner/name` or its address on GitHub. Anything else is refused. */
export function publicRepositoryName(text: string): string {
  const [, owner, name] = /^(?:https:\/\/github\.com\/)?([\w-]{1,39})\/([\w.-]{1,100}?)(?:\.git)?\/?$/.exec(text.trim()) ?? [];
  if (!owner || !name || /^\.+$/.test(name))
    throw new Error('Give a public GitHub repository as owner/name, or its address on github.com.');
  return `${owner}/${name}`;
}

/**
 * Runs Git in a folder of its own, without the developer's settings, hooks, filters or sign-in. It can only reach a
 * repository that anyone can read.
 */
function git(folder: string, values: readonly string[], limit: number, signal: AbortSignal | undefined, input = ''): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['--no-pager', '-c', 'credential.helper=', '-c', `core.hooksPath=${join(folder, 'no-hooks')}`, ...values], {
      cwd: folder, signal, stdio: ['pipe', 'pipe', 'ignore'], timeout, windowsHide: true,
      env: {
        GIT_ALLOW_PROTOCOL: 'https', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_LFS_SKIP_SMUDGE: '1', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', HOME: folder,
        PATH: process.env.PATH, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {})
      }
    });
    const parts: Buffer[] = [];
    let size = 0;
    child.once('error', error => reject(signal?.aborted ? new Error('Stopped.') : (error as NodeJS.ErrnoException).code === 'ENOENT' ? new Error('Git is not installed on this computer.') : error));
    child.stdout.on('data', (part: Buffer) => {
      size += part.length;
      if (size > limit)
        child.kill();
      else
        parts.push(part);
    });
    child.once('close', code => code === 0 && size <= limit ? resolve(Buffer.concat(parts))
      : reject(new Error(signal?.aborted ? 'Stopped.' : size > limit ? 'This repository is too large to read this way. Clone it and open the folder.' : 'GitHub has no public repository with that name, or it did not answer.')));
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });
}

/** Reads the files of one commit out of a bare copy. Links, large files and private names are left out. */
async function readCommit(folder: string, signal: AbortSignal | undefined): Promise<ProjectIndex> {
  const listed = (await git(folder, ['ls-tree', '-r', '-l', '-z', 'HEAD'], maximumListBytes, signal)).toString('utf8').split('\0').filter(Boolean);
  const chosen: {
    bytes: number;
    id: string;
    path: string
  }[] = [];
  let partial = false;
  let total = 0;
  for (const entry of listed) {
    const [, id, size, path] = /^100(?:644|755) blob ([a-f\d]{40,64})\s+(\d+)\t([^\p{Cc}\\]+)$/u.exec(entry) ?? [];
    if (!path || unreadable.test(path) || projectPathExcluded(path) || path.split('/').some(part => !part || part === '..'))
      continue;
    const bytes = Number(size);
    if (chosen.length >= maximumFiles || bytes > maximumFileBytes || total + bytes > maximumReadBytes) {
      partial = true;
      continue;
    }
    chosen.push({ bytes, id, path });
    total += bytes;
  }
  const raw = await git(folder, ['cat-file', '--batch'], maximumReadBytes + maximumFiles * 100, signal, chosen.map(item => `${item.id}\n`).join(''));
  const sources: ProjectSource[] = [];
  let position = 0;
  for (const { bytes, id, path } of chosen) {
    const end = raw.indexOf(10, position);
    const content = raw.subarray(end + 1, end + 1 + bytes);
    if (end < 0 || raw.subarray(position, end).toString() !== `${id} blob ${bytes}` || content.length !== bytes)
      throw new Error('Git returned something other than the files it listed.');
    position = end + 2 + bytes;
    if (!content.includes(0))
      sources.push({ path, bytes, sha256: createHash('sha256').update(content).digest('hex'), text: content.toString('utf8') });
  }
  return indexProject(chosen.map(item => item.path), sources, partial);
}

/**
 * Reads a public GitHub repository for its map: its newest state, without history. It is fetched without an account into
 * a folder that is removed before this returns. Nothing is checked out and nothing of it is run.
 */
export async function readPublicRepository(text: string, signal?: AbortSignal): Promise<PublicRepository> {
  const name = publicRepositoryName(text);
  const folder = await mkdtemp(join(tmpdir(), 'moesis-public-'));
  const copy = join(folder, 'copy.git');
  try {
    await git(folder, ['clone', '--bare', '--depth=1', '--no-tags', '--single-branch', '--', `https://github.com/${name}.git`, copy], maximumListBytes, signal);
    const commit = (await git(copy, ['rev-parse', 'HEAD'], 1000, signal)).toString().trim();
    return { name, commit, index: await readCommit(copy, signal) };
  } finally {
    await rm(folder, { force: true, maxRetries: 5, recursive: true, retryDelay: 200 }).catch(() => undefined);
  }
}

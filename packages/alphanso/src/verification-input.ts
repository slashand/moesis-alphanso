import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { readAssignmentClaimFile } from './assignment-claim-files.js';
import { verificationWorkspaces } from './verification-workspaces.js';

/** One versioned compiler or test built from an exact Git project and a selected local toolchain. */
export interface VerificationScope {
  readonly base?: string;
  readonly commit: string;
  readonly layout?: 'npm-workspaces.v1';
  readonly project: string;
  readonly test: string;
  readonly toolchainSha256: string;
  readonly tree?: string;
}

/** Captured bytes of a source or toolchain input with its private projection path. */
export interface VerificationInput {
  readonly bytes: Buffer;
  readonly path: string;
  readonly sha256: string;
}

const decoder = new TextDecoder('utf-8', { fatal: true });
const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$(?![\s\S])/;
const fixedTools = ['typescript', '@types/node', 'undici-types'];
const maximumFile = 16 * 1024 * 1024;
const maximumTotal = 64 * 1024 * 1024;

function git(repository: string, args: readonly string[], input?: string, accepted = [0]): Buffer {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const run = spawnSync('git', ['--no-replace-objects', '--no-optional-locks', ...args], {
    cwd: repository, env: { ...env, GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
    input, maxBuffer: 32 * 1024 * 1024, timeout: 10000, windowsHide: true
  });
  if (run.error || run.status === null || !accepted.includes(run.status)) {
    throw new Error('Git could not read the exact local verification projection.');
  }
  return run.stdout;
}

function projectInputs(repository: string, scope: VerificationScope): VerificationInput[] {
  if (git(repository, ['rev-parse', '--show-prefix']).toString('utf8').trim() ||
    git(repository, ['rev-parse', '--verify', `${scope.commit}^{commit}`]).toString('ascii').trim() !== scope.commit) {
    throw new Error('Select the repository root and an exact local commit.');
  }
  const tree = scope.tree ?? scope.commit;
  if (scope.tree && git(repository, ['cat-file', '-t', tree]).toString('ascii').trim() !== 'tree') {
    throw new Error('The pinned integration tree is unavailable on this placement.');
  }
  const prefix = scope.project === '.' ? '' : `${scope.project}/`;
  const rows = decoder.decode(git(repository, ['ls-tree', '-rz', '--full-tree', tree, ...(prefix ? ['--', scope.project] : [])])).split('\0').slice(0, -1);
  if (!rows.length || rows.length > 1536) {
    throw new Error('The selected committed project is empty or exceeds its file limit.');
  }
  const names = new Map<string, string>();
  const entries = rows.map(row => {
    const match = /^100(?:644|755) blob ([a-f0-9]{40,64})\t(.+)$/.exec(row);
    if (!match || !match[2].startsWith(prefix)) {
      throw new Error('Project verification requires a complete tree without links or submodules.');
    }
    const path = projectPath(match[2].slice(prefix.length));
    if (path.toLowerCase().split('/').some(name => name === 'node_modules' || name === 'dist' || name.endsWith('.tsbuildinfo'))) {
      throw new Error('The project contains an ambiguous path or a reserved output directory.');
    }
    const parts = path.split('/');
    for (let index = 1; index <= parts.length; index++) {
      const portion = parts.slice(0, index).join('/');
      const key = portion.toLowerCase();
      const previous = names.get(key);
      if (previous !== undefined && (previous !== portion || index === parts.length)) {
        throw new Error('The project contains a path collision across Windows and Linux.');
      }
      names.set(key, portion);
    }
    return { path: `project/${path}`, id: match[1] };
  });
  const output: VerificationInput[] = [];
  let count = 0;
  for (let start = 0; start < entries.length; start += 32) {
    const batch = entries.slice(start, start + 32);
    const bytes = git(repository, ['cat-file', '--batch'], batch.map(item => item.id).join('\n') + '\n');
    let offset = 0;
    for (const entry of batch) {
      const end = bytes.indexOf(10, offset);
      const line = end > offset ? bytes.subarray(offset, end).toString('ascii') : '';
      const fields = line.split(' ');
      const size = Number(fields[2]);
      const next = end + size + 1;
      if (fields[0] !== entry.id || fields[1] !== 'blob' || !Number.isSafeInteger(size) || size < 0 ||
        size > maximumFile || bytes[next] !== 10 || (count += size) > maximumTotal) {
        throw new Error('The committed project is missing or exceeds its byte limit.');
      }
      const contents = bytes.subarray(end + 1, next);
      output.push({ path: entry.path, bytes: contents, sha256: verificationHash(contents) });
      offset = next + 1;
    }
    if (offset !== bytes.length) {
      throw new Error('Git supplied extra source objects.');
    }
  }
  for (const required of ['tsconfig.json', 'package.json', scope.test]) {
    if (!output.some(item => item.path === `project/${required}`)) {
      throw new Error(`The committed project is missing ${required}.`);
    }
  }
  return output;
}

/** Refuse ambiguous path components across Windows and Linux. */
export function projectPath(value: string): string {
  if (typeof value !== 'string' || value.length > 280 || value.split('/').some(part =>
    !/^[A-Za-z0-9@._-]+$/.test(part) || part === '.' || part === '..' || part.toLowerCase() === '.git' || part.endsWith('.') ||
    /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part))) {
    throw new Error('Supply an unambiguous repository-relative path using forward slashes.');
  }
  return value;
}

/** Compute Git's exact clean prospective result using explicitly selected commits. Changes no refs, index or checkout. */
export function verificationCandidate(repository: string, head: string, base: string) {
  const root = verificationDirectory(repository);
  if (!objectId.test(head) || !objectId.test(base) || git(root, ['rev-parse', '--show-prefix']).toString().trim() ||
    git(root, ['rev-parse', '--verify', `${head}^{commit}`]).toString().trim() !== head ||
    git(root, ['rev-parse', '--verify', `${base}^{commit}`]).toString().trim() !== base) {
    throw new Error('Select two exact local commits and the repository root.');
  }
  if (git(root, ['config', '--get-regexp', '^merge\\..*\\.driver$'], undefined, [0, 1]).length) {
    throw new Error('Prospective integration with a configured external merge driver requires separate verification.');
  }
  const result = git(root, ['merge-tree', '--write-tree', '--no-messages', base, head]);
  const tree = result.toString('ascii').trim();
  if (!objectId.test(tree)) {
    throw new Error('Git did not produce one clean prospective integration tree.');
  }
  return { head, base, tree };
}

/** Canonical local directory selection for cooperating verification hosts. */
export function verificationDirectory(value: string): string {
  if (typeof value !== 'string' || !isAbsolute(value) || value.startsWith('\\\\')) {
    throw new Error('Select an absolute local verification directory.');
  }
  const path = resolve(value);
  const actual = realpathSync.native(path);
  if (actual !== path || !lstatSync(path).isDirectory()) {
    throw new Error('Select the canonical directory without links.');
  }
  return path;
}

/** Keep execution and durable evidence outside the selected source checkout. */
export function verificationDisjoint(left: string, right: string): void {
  const nested = (root: string, path: string) => {
    const part = relative(root, path);
    return !part || (!isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`));
  };
  if (nested(left, right) || nested(right, left)) {
    throw new Error('Verification storage and source must occupy separate directory scopes.');
  }
}

/** SHA-256 identity of exact bytes or a structured record written by this domain. */
export function verificationHash(value: Buffer | string | object): string {
  return createHash('sha256').update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex');
}

/** Decode a versioned local JSON input using bounded regular-file reads. */
export function verificationJson(path: string, limit = 1024 * 1024): unknown {
  verificationDirectory(dirname(resolve(path)));
  return JSON.parse(decoder.decode(readAssignmentClaimFile(path, limit)));
}

/** Inventory the immutable compiler, standard libraries and explicitly supported declaration dependencies. */
export function verificationToolchain(root: string) {
  const tools = verificationDirectory(root);
  const entries: VerificationInput[] = [];
  let size = 0;
  function visit(directory: string, prefix: string): void {
    verificationDirectory(directory);
    for (const child of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, child.name);
      const name = `${prefix}/${child.name}`;
      projectPath(name);
      if (entries.length >= 4096 || name.split('/').length > 24) {
        throw new Error('The selected toolchain exceeds its inventory limit.');
      }
      if (child.isDirectory()) {
        visit(path, name);
      } else if (child.isFile()) {
        const bytes = readAssignmentClaimFile(path, maximumFile);
        size += bytes.length;
        if (size > maximumTotal) {
          throw new Error('The selected toolchain exceeds its byte limit.');
        }
        entries.push({ path: name, bytes, sha256: verificationHash(bytes) });
      } else {
        throw new Error('The selected toolchain contains links or other unverified inputs.');
      }
    }
  }
  for (const name of fixedTools) {
    visit(join(tools, name), `node_modules/${name}`);
  }
  entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if (!entries.some(item => item.path === 'node_modules/typescript/lib/typescript.js')) {
    throw new Error('The selected toolchain does not contain the TypeScript compiler.');
  }
  return { entries, sha256: verificationHash(entries.map(({ path, sha256 }) => ({ path, sha256 }))), bytes: size };
}

/** Resolve the Git projection independently of the worktree and bind its full manifest. */
export function verificationTree(repository: string, scope: VerificationScope) {
  if (!objectId.test(scope.commit) || !/^[a-f0-9]{64}$/.test(scope.toolchainSha256) || !/\.test\.mjs$/.test(scope.test) ||
    Boolean(scope.base) !== Boolean(scope.tree) || scope.base && !objectId.test(scope.base) || scope.tree && !objectId.test(scope.tree) ||
    scope.layout !== undefined && (scope.layout !== 'npm-workspaces.v1' || !scope.tree)) {
    throw new Error('Use an exact commit, toolchain digest and a registered .test.mjs path.');
  }
  if (scope.project !== '.' || !scope.layout) {
    projectPath(scope.project);
  }
  projectPath(scope.test);
  const files = projectInputs(verificationDirectory(repository), scope);
  const manifest = files.map(({ path, sha256, bytes }) => ({ path, sha256, bytes: bytes.length }));
  let workspace: ReturnType<typeof verificationWorkspaces> | undefined;
  let workspaceIssue: string | undefined;
  if (scope.layout) {
    try {
      workspace = verificationWorkspaces(files);
    } catch (error) {
      workspaceIssue = error instanceof Error ? error.message : 'The local workspace lock could not be resolved.';
    }
  }
  return { files, manifest, sha256: verificationHash(manifest), bytes: manifest.reduce((total, item) => total + item.bytes, 0), workspace, workspaceIssue };
}

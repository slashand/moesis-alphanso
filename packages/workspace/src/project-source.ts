import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, opendir, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { indexProject } from '@moesis/alphanso/project-intelligence';
import type { ProjectIndex, ProjectSource } from '@moesis/alphanso/project-intelligence';

// `.moesis` holds what Moesis itself keeps in a project, such as copies of files added to a message. It is no source.
const generatedDirectories = new Set(['.cache', '.moesis', '.next', '.svelte-kit', '.turbo', '.venv', '__pycache__', 'coverage', 'dist', 'node_modules', 'out', 'target', 'venv']);
/** Files that usually hold keys. Source code with such a name, such as `credentials.ts`, is read like any other. */
const privateData = /^(?:(?:api|access)[-_]?(?:keys?|tokens?)|credentials?|passwords?|secrets?)(?:\.(?:cfg|conf|csv|env|ini|json|properties|toml|tsv|txt|ya?ml))?$/;
const privateNames = new Set(['.git', '.local', '.npmrc', '.secrets', '.ssh', 'credentials', 'credentials.json', 'secrets', 'id_rsa', 'id_ed25519']);
const largeText = /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|cargo\.lock|go\.sum)$/i;
const binaryExtensions = /\.(?:png|jpe?g|gif|webp|ico|woff2?|ttf|pdf|exe|dll|bin|zip|gz|7z|jar|mp[34]|wasm|so|dylib)$/i;
const maximumEntries = 15000;
const maximumFileBytes = 256 * 1024;
const maximumReadBytes = 24 * 1024 * 1024;
const localKey = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
const maximumIgnoreBytes = 64 * 1024;
const concurrentReads = 16;

/** Size and timestamps of a file when it was last read, and whether it was kept as source text. */
export type ProjectFileStamp = { size: number; modified: number; changed: number; text: boolean };

/** Why a scan is partial, in terms a host can state plainly. */
export type ProjectScanCoverage = {
  /** The walk stopped at the entry limit; later folders were not listed. */
  entryLimit: boolean;
  /** The read budget ran out; later files were listed but not read. */
  readLimit: boolean;
  /** Files above the single-file size limit. */
  tooLarge: number;
  /** Files or folders that could not be read safely, or changed while being read. */
  unreadable: number;
};

/** A completed scan. `stamps` lets a later scan reuse unchanged files instead of reading them again. */
export type ProjectScan = {
  root: string;
  index: ProjectIndex;
  coverage: ProjectScanCoverage;
  stamps: ReadonlyMap<string, ProjectFileStamp>;
  /** Files whose contents were read this time. The others were unchanged since the scan before. */
  opened: number;
};

type FileRead = { source?: ProjectSource; stamp?: ProjectFileStamp; size?: number; limited?: 'budget' | 'large' | 'unreadable' };

type IgnoreRule = { expression: RegExp; negated: boolean; directoryOnly: boolean };

function ignoreExpression(pattern: string): RegExp {
  const anchored = pattern.startsWith('/') || pattern.slice(0, -1).includes('/');
  const body = pattern.replace(/^\//, '').replace(/\/$/, '');
  let expression = '';
  for (let index = 0; index < body.length; index++) {
    const character = body[index];
    if (body.startsWith('**/', index)) {
      expression += '(?:.*/)?';
      index += 2;
    } else if (body.startsWith('/**', index) && index + 3 === body.length) {
      expression += '(?:/.*)?';
      index += 2;
    } else if (body.startsWith('**', index)) {
      expression += '.*';
      index += 1;
    } else if (character === '*') {
      expression += '[^/]*';
    } else if (character === '?') {
      expression += '[^/]';
    } else if (character === '[' && body.indexOf(']', index + 1) > index + 1) {
      const end = body.indexOf(']', index + 1);
      expression += '[' + body.slice(index + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\') + ']';
      index = end;
    } else {
      expression += character.replace(/[.+^${}()|\\]/g, '\\$&');
    }
  }
  return new RegExp((anchored ? '^' : '^(?:.*/)?') + expression + '$', process.platform === 'win32' ? 'i' : '');
}

/** Read the root .gitignore. Generated outputs it names are neither indexed nor bound as check inputs. Nested ignore files are not read. */
async function ignoreRules(root: string): Promise<IgnoreRule[]> {
  const file = await open(join(root, '.gitignore'), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => undefined);
  if (!file)
    return [];
  try {
    const stats = await file.stat();
    if (!stats.isFile() || stats.size > maximumIgnoreBytes)
      return [];
    const text = (await file.readFile()).toString('utf8');
    return text.split(/\r?\n/).map(line => line.replace(/(?<!\\)\s+$/, '')).filter(line => line && !line.startsWith('#')).map(line => {
      const negated = line.startsWith('!');
      const pattern = (negated ? line.slice(1) : line).replace(/^\\/, '');
      return { expression: ignoreExpression(pattern), negated, directoryOnly: pattern.endsWith('/') };
    });
  } finally {
    await file.close();
  }
}

function ignoredPath(rules: readonly IgnoreRule[], path: string, directory: boolean): boolean {
  let ignored = false;
  for (const rule of rules)
    if ((!rule.directoryOnly || directory) && rule.expression.test(path))
      ignored = !rule.negated;
  return ignored;
}

/** Exclusions shared by workspace hosts before indexing or presenting changed paths. */
export function projectPathExcluded(path: string): boolean {
  return path.split(/[\\/]/).some((entry, index, parts) => {
    const name = entry.toLowerCase();
    return privateNames.has(name) || /^\.env(?:[-._]|$)/.test(name) || privateData.test(name) || /\.(?:pem|key|p12|pfx)$/.test(name) ||
      (index < parts.length - 1 && generatedDirectories.has(name));
  });
}

function contained(root: string, path: string): boolean {
  const scope = relative(root, path);
  return !isAbsolute(scope) && !scope.split(sep).includes('..');
}

/** Resolve an indexed file against the live root and avoid links and private paths. */
export async function projectFile(root: string, path: string): Promise<string | undefined> {
  if (!path || projectPathExcluded(path) || path.includes('\\') || isAbsolute(path) || path.split('/').some(part => !part || part === '.' || part === '..'))
    return undefined;
  const expected = join(root, path);
  const canonical = await realpath(expected).catch(() => undefined);
  return canonical && contained(root, canonical) && localKey(canonical) === localKey(expected) ? canonical : undefined;
}

async function sourceAt(root: string, path: string, remaining: number, previous: ProjectScan | undefined): Promise<FileRead> {
  const canonical = await projectFile(root, path);
  if (!canonical)
    return { limited: 'unreadable' };
  // Files the limits exclude are never opened. Whatever is read is checked again on its open handle below.
  const current = await stat(canonical);
  if (!current.isFile())
    return { limited: 'unreadable' };
  if (current.size > maximumFileBytes)
    return { limited: 'large' };
  if (current.size > remaining)
    return { limited: 'budget' };
  const known = previous?.stamps.get(path);
  if (known && current.size === known.size && current.mtimeMs === known.modified && current.ctimeMs === known.changed) {
    // An unchanged size and unchanged timestamps identify the bytes read last time; nothing is opened.
    const source = known.text ? previous!.index.sources.get(path) : undefined;
    if (!known.text || source)
      return { source, stamp: known, size: known.size };
  }
  const file = await open(canonical, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = await file.stat();
    if (!before.isFile())
      return { limited: 'unreadable' };
    if (before.size > maximumFileBytes)
      return { limited: 'large' };
    if (before.size > remaining)
      return { limited: 'budget' };
    const bytes = Buffer.alloc(before.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = await file.read(bytes, length, bytes.length - length, length);
      if (!read.bytesRead)
        break;
      length += read.bytesRead;
    }
    const after = await file.stat();
    if (length !== before.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs ||
      await projectFile(root, path) !== canonical)
      return { limited: 'unreadable' };
    const input = bytes.subarray(0, length);
    const stamp = { size: length, modified: after.mtimeMs, changed: after.ctimeMs, text: false };
    if (input.includes(0))
      return { stamp, size: length };
    let text: string;
    try {
      text = new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(input);
    } catch {
      return { stamp, size: length };
    }
    return { source: { path, bytes: length, sha256: createHash('sha256').update(input).digest('hex'), text }, stamp: { ...stamp, text: true }, size: length };
  } finally {
    await file.close();
  }
}

/**
 * Scan real saved project files with deterministic ordering and content limits. Excluded entries are never read.
 * Files are read several at a time and accepted in order, so the result does not depend on timing.
 * With `previous`, a file whose size and timestamps are unchanged reuses the text and hash read before. When nothing at
 * all changed, the index itself is the one from before.
 * Omit `previous` when the result qualifies evidence, so every file is read again.
 */
export async function scanProject(rootPath: string, previous?: ProjectScan): Promise<ProjectScan> {
  const root = await realpath(rootPath);
  const ignore = await ignoreRules(root);
  const pending = [''];
  const paths: string[] = [];
  const sources: ProjectSource[] = [];
  let seen = 0;
  let bytes = 0;
  let partial = false;
  const coverage: ProjectScanCoverage = { entryLimit: false, readLimit: false, tooLarge: 0, unreadable: 0 };
  const stamps = new Map<string, ProjectFileStamp>();
  const reusable = previous && localKey(previous.root) === localKey(root) ? previous : undefined;
  while (pending.length && seen < maximumEntries) {
    const current = pending.pop()!;
    const location = join(root, current);
    try {
      const canonical = await realpath(location);
      if (localKey(canonical) !== localKey(location) || !contained(root, canonical)) {
        partial = true;
        coverage.unreadable++;
        continue;
      }
      const items = [];
      for await (const entry of await opendir(location)) {
        if (++seen >= maximumEntries) {
          partial = true;
          coverage.entryLimit = true;
          break;
        }
        items.push(entry);
      }
      items.sort((left, right) => left.name.localeCompare(right.name));
      const children: string[] = [];
      for (const entry of items) {
        const path = current ? current + '/' + entry.name : entry.name;
        if (entry.name.includes('\\') || entry.isSymbolicLink() || projectPathExcluded(path) || ignoredPath(ignore, path, entry.isDirectory()))
          continue;
        if (entry.isDirectory() && !generatedDirectories.has(entry.name.toLowerCase()))
          children.push(path);
        else if (entry.isFile())
          paths.push(path);
      }
      pending.push(...children.reverse());
    } catch (error) {
      if (!current)
        throw error;
      partial = true;
      coverage.unreadable++;
    }
  }
  // Source precedes references, documentation and fixtures when the read budget is hit.
  const lowerPriority = (path: string) => /(?:^|\/)(?:docs|test|tests|fixtures|examples)\//i.test(path) ? 1 : 0;
  const ordered = paths.slice().sort((left, right) => lowerPriority(left) - lowerPriority(right) || left.localeCompare(right));
  const readable = ordered.filter(path => !binaryExtensions.test(path) && !largeText.test(path));
  for (let offset = 0; offset < readable.length; offset += concurrentReads) {
    const batch = readable.slice(offset, offset + concurrentReads);
    const budget = maximumReadBytes - bytes;
    const results = await Promise.all(batch.map(path => sourceAt(root, path, budget, reusable).catch((): FileRead => ({ limited: 'unreadable' }))));
    for (const [position, result] of results.entries()) {
      // The budget is applied in path order, exactly as when files were read one at a time.
      const limited = result.limited ?? (result.size !== undefined && result.size > maximumReadBytes - bytes ? 'budget' : undefined);
      if (limited) {
        partial = true;
        if (limited === 'budget')
          coverage.readLimit = true;
        else if (limited === 'large')
          coverage.tooLarge++;
        else
          coverage.unreadable++;
        continue;
      }
      if (result.stamp)
        stamps.set(batch[position], result.stamp);
      if (result.source) {
        sources.push(result.source);
        bytes += result.source.bytes;
      }
    }
  }
  const before = reusable?.index;
  const opened = sources.filter(source => source !== before?.sources.get(source.path));
  const same = before && before.partial === partial && before.sources.size === sources.length && before.paths.size === paths.length && paths.every(path => before.paths.has(path)) &&
    opened.every(source => before.sources.get(source.path)?.sha256 === source.sha256);
  return { root, index: same ? before : indexProject(paths, sources, partial), coverage, stamps, opened: opened.length };
}

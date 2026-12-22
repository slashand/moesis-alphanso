import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, opendirSync, realpathSync, rmdirSync, unlinkSync } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type { ResourceIdentity, ResourceStorageDialect } from './domains/resources/index.js';

/** One stable, canonical, owner-selected directory and its bigint device/inode identity. */
export type ResourceStewardDirectory = Readonly<{
  birthtimeNs: bigint;
  device: bigint;
  inode: bigint;
  path: string;
}>;

/** Points at which the private test seam may inject a failure. The seam can only fail an operation, never skip a proof. */
export type ResourceStewardFaultStage = 'after-claim' | 'after-removal' | 'before-create' | 'before-entry-removal' | 'before-removal';

/**
 * Bounded metadata inventory of one registered resource directory. Entries are sorted by `/`-separated relative path;
 * the resource directory itself is the entry with path `""`. Contents are never read; `sha256` covers the entry facts.
 */
export type ResourceStewardInventory = Readonly<{
  entries: readonly ResourceStewardInventoryEntry[];
  logicalBytes: number;
  members: number;
  sha256: string;
  status: 'complete';
}> | Readonly<{
  reason: ResourceStewardInventoryRefusal;
  status: 'refused';
}>;

/** Decimal strings keep bigint identities exact. Directory sizes and link counts are recorded but not compared on removal. */
export type ResourceStewardInventoryEntry = Readonly<{
  birthtimeNs: string;
  changedNs: string;
  device: string;
  inode: string;
  kind: 'directory' | 'file';
  links: string;
  modifiedNs: string;
  path: string;
  size: string;
}>;

export type ResourceStewardInventoryLimits = Readonly<{
  maximumDepth: number;
  maximumEntries: number;
  maximumLogicalBytes: number;
}>;

/** Reasons a resource cannot be completely and safely observed. Each blocks collection; none is repaired automatically. */
export type ResourceStewardInventoryRefusal = 'alias' | 'byte-limit' | 'depth-limit' | 'device-crossing' | 'entry-limit' | 'hard-link' | 'link' | 'missing' | 'nonregular' | 'unidentifiable' | 'unstable';

let injectedFault: ((stage: ResourceStewardFaultStage, detail: string) => void) | null = null;

function directoryEntry(relative: string, observed: BigIntStats): ResourceStewardInventoryEntry {
  return Object.freeze({
    birthtimeNs: String(observed.birthtimeNs),
    changedNs: String(observed.ctimeNs),
    device: String(observed.dev),
    inode: String(observed.ino),
    kind: observed.isDirectory() ? 'directory' : 'file',
    links: String(observed.nlink),
    modifiedNs: String(observed.mtimeNs),
    path: relative,
    size: String(observed.size)
  });
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

function locate(resource: string, relative: string): string {
  return relative ? join(resource, ...relative.split('/')) : resource;
}

/** Thrown by `removeResourceStewardInventory`. `removed` counts entries this call removed before it stopped. */
export class ResourceStewardRemovalError extends Error {
  readonly reason: 'changed' | 'denied';
  readonly removed: number;

  constructor(reason: 'changed' | 'denied', removed: number, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ResourceStewardRemovalError';
    this.reason = reason;
    this.removed = removed;
  }
}

/**
 * Create one new scratch directory exclusively: no recursive parent creation and no reuse of an existing name. The
 * created directory must be a real directory on the root's device whose canonical path is the requested path.
 */
export function createResourceStewardDirectory(root: ResourceStewardDirectory, path: string): BigIntStats {
  resourceStewardFault('before-create', path);
  if (dirname(path) !== root.path) {
    throw new Error('Managed scratch is always a direct child of its root');
  }

  const current = observeResourceStewardRoot(root.path);
  if (current.birthtimeNs !== root.birthtimeNs || current.device !== root.device || current.inode !== root.inode) {
    throw new Error('Resource root changed before scratch creation');
  }

  mkdirSync(path, { mode: 0o700 });
  const created = lstatSync(path, { bigint: true });
  if (created.isSymbolicLink() || !created.isDirectory() || created.dev !== root.device || created.ino === 0n || created.birthtimeNs <= 0n || realpathSync.native(path) !== path) {
    throw new Error('Created scratch directory is not an identifiable canonical directory on its root');
  }

  return created;
}

/** The host platform's path dialect. A policy in another dialect is never used on this host. */
export function hostResourceStewardDialect(): ResourceStorageDialect {
  return process.platform === 'win32' ? 'windows' : 'posix';
}

/** Install or clear the private test seam. Not exported from the package root; it can only raise failures. */
export function injectResourceStewardFault(hook: ((stage: ResourceStewardFaultStage, detail: string) => void) | null): void {
  injectedFault = hook;
}

/**
 * Bounded metadata inventory of an existing registered directory. Refuses symbolic links, junctions and other reparse
 * aliases, nonregular entries, device crossings, hard-linked files, unidentifiable entries and limit overruns. The
 * directory is listed incrementally and observed again afterwards; a change during observation is `unstable`.
 */
export function inventoryResourceStewardDirectory(path: string, device: bigint, limits: ResourceStewardInventoryLimits): ResourceStewardInventory {
  const refused = (reason: ResourceStewardInventoryRefusal): ResourceStewardInventory => Object.freeze({ reason, status: 'refused' });
  const top = observeResourceStewardEntry(path);
  if (!top) {
    return refused('missing');
  }

  if (top.isSymbolicLink()) {
    return refused('link');
  }

  if (!top.isDirectory()) {
    return refused('nonregular');
  }

  if (top.dev !== device || top.ino === 0n || top.birthtimeNs <= 0n) {
    return refused(top.dev !== device ? 'device-crossing' : 'unidentifiable');
  }

  if (realpathSync.native(path) !== path) {
    return refused('alias');
  }

  const entries: ResourceStewardInventoryEntry[] = [directoryEntry('', top)];
  const pending: Array<Readonly<{
    depth: number;
    expected: ResourceStewardInventoryEntry;
    relative: string;
  }>> = [{ depth: 0, expected: entries[0], relative: '' }];
  let logicalBytes = 0;
  while (pending.length) {
    const { depth, expected, relative } = pending.pop()!;
    const directory = locate(path, relative);
    const directoryBefore = observeResourceStewardEntry(directory);
    if (!directoryBefore || !directoryBefore.isDirectory() || directoryBefore.isSymbolicLink() || realpathSync.native(directory) !== directory || JSON.stringify(directoryEntry(relative, directoryBefore)) !== JSON.stringify(expected)) {
      return refused('unstable');
    }

    const names: string[] = [];
    const handle = opendirSync(directory);
    try {
      for (let entry = handle.readSync(); entry; entry = handle.readSync()) {
        if (entries.length + names.length > limits.maximumEntries) {
          return refused('entry-limit');
        }

        names.push(entry.name);
      }
    } finally {
      handle.closeSync();
    }

    for (const name of names.sort()) {
      if (name.includes('\\') || name.includes('\ufffd')) {
        return refused('alias');
      }

      const child = relative ? `${relative}/${name}` : name;
      const childPath = join(directory, name);
      const observed = observeResourceStewardEntry(childPath);
      if (!observed) {
        return refused('unstable');
      }

      if (observed.isSymbolicLink()) {
        return refused('link');
      }

      if (observed.dev !== device) {
        return refused('device-crossing');
      }

      if (realpathSync.native(childPath) !== childPath) {
        return refused('alias');
      }

      if (observed.ino === 0n || observed.birthtimeNs <= 0n) {
        return refused('unidentifiable');
      }

      if (observed.isFile()) {
        if (observed.nlink !== 1n) {
          return refused('hard-link');
        }

        logicalBytes += Number(observed.size);
        if (!Number.isSafeInteger(logicalBytes) || logicalBytes > limits.maximumLogicalBytes) {
          return refused('byte-limit');
        }
      } else if (observed.isDirectory()) {
        if (depth + 1 > limits.maximumDepth) {
          return refused('depth-limit');
        }

        pending.push({ depth: depth + 1, expected: directoryEntry(child, observed), relative: child });
      } else {
        return refused('nonregular');
      }

      entries.push(directoryEntry(child, observed));
    }
  }

  for (const entry of entries) {
    const target = locate(path, entry.path);
    const final = observeResourceStewardEntry(target);
    if (!final || final.isSymbolicLink() || realpathSync.native(target) !== target || JSON.stringify(directoryEntry(entry.path, final)) !== JSON.stringify(entry)) {
      return refused('unstable');
    }
  }

  entries.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  const sha256 = createHash('sha256').update(JSON.stringify(entries), 'utf8').digest('hex');
  return Object.freeze({ entries: Object.freeze(entries), logicalBytes, members: entries.length - 1, sha256, status: 'complete' });
}

/** `null` when the exact path is absent. Other errors, including denied access, propagate: absence is never assumed. */
export function observeResourceStewardEntry(path: string): BigIntStats | null {
  try {
    return lstatSync(path, { bigint: true });
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return null;
    }

    throw error;
  }
}

/**
 * Validate an owner-selected root on the actual host: an absolute, existing real directory (not a link or junction),
 * not a volume root, with a stable nonzero identity and a resolved path equal to the configured path, so case, short
 * name and linked-ancestor aliases are refused. Throws when any fact cannot be proven.
 */
export function observeResourceStewardRoot(path: string): ResourceStewardDirectory {
  if (!isAbsolute(path) || resolve(path) !== path || dirname(path) === path) {
    throw new Error('Resource root must be an absolute, normalized directory below a volume root');
  }

  const observed = lstatSync(path, { bigint: true });
  if (observed.isSymbolicLink() || !observed.isDirectory() || observed.ino === 0n || observed.birthtimeNs <= 0n) {
    throw new Error('Resource root must be an identifiable real directory, not a link, junction or file');
  }

  if (realpathSync.native(path) !== path) {
    throw new Error('Resource root must be configured by its canonical path without linked ancestors');
  }

  const confirmed = lstatSync(path, { bigint: true });
  if (confirmed.birthtimeNs !== observed.birthtimeNs || confirmed.dev !== observed.dev || confirmed.ino !== observed.ino) {
    throw new Error('Resource root changed identity while it was validated');
  }

  return Object.freeze({ birthtimeNs: observed.birthtimeNs, device: observed.dev, inode: observed.ino, path });
}

/**
 * Remove exactly the previously observed entries bottom-up, then the resource directory itself. Before each removal the
 * entry and its parent must still have their observed identity (and, for files, size, link count and modification
 * time). Files use unlink and directories use non-recursive rmdir, so an added, replaced or changed entry stops the
 * operation. Links are never followed. Throws `ResourceStewardRemovalError` with the count already removed.
 */
export function removeResourceStewardInventory(path: string, inventory: Extract<ResourceStewardInventory, {
  status: 'complete';
}>, root: ResourceStewardDirectory): number {
  const byPath = new Map(inventory.entries.map(entry => [entry.path, entry]));
  const ordered = [...inventory.entries].sort((left, right) => {
    const depth = right.path.split('/').length - left.path.split('/').length;
    return left.path === '' ? 1 : right.path === '' ? -1 : depth || (left.path < right.path ? 1 : left.path > right.path ? -1 : 0);
  });
  let removed = 0;
  for (const entry of ordered) {
    const target = locate(path, entry.path);
    const parentPath = entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) : '';
    try {
      resourceStewardFault('before-entry-removal', entry.path);
      const currentRoot = observeResourceStewardRoot(root.path);
      if (currentRoot.birthtimeNs !== root.birthtimeNs || currentRoot.device !== root.device || currentRoot.inode !== root.inode || realpathSync.native(target) !== target) {
        throw new ResourceStewardRemovalError('changed', removed, 'Resource root or canonical path changed after observation');
      }

      // Check every ancestor inside the claimed resource, not just the immediate parent.
      let ancestor: string | null = entry.path === '' ? null : parentPath;
      while (ancestor !== null) {
        const expected = byPath.get(ancestor)!;
        const container = lstatSync(locate(path, ancestor), { bigint: true });
        if (String(container.birthtimeNs) !== expected.birthtimeNs || String(container.dev) !== expected.device || String(container.ino) !== expected.inode || container.isSymbolicLink() || !container.isDirectory()) {
          throw new ResourceStewardRemovalError('changed', removed, `Resource ancestor changed after observation: ${ancestor || '.'}`);
        }

        ancestor = ancestor === '' ? null : ancestor.includes('/') ? ancestor.slice(0, ancestor.lastIndexOf('/')) : '';
      }

      const current = lstatSync(target, { bigint: true });
      const sameIdentity = String(current.birthtimeNs) === entry.birthtimeNs && String(current.dev) === entry.device && String(current.ino) === entry.inode && !current.isSymbolicLink();
      const sameFile = entry.kind === 'file' && current.isFile() && String(current.size) === entry.size && String(current.mtimeNs) === entry.modifiedNs && String(current.ctimeNs) === entry.changedNs && current.nlink === 1n;
      const sameDirectory = entry.kind === 'directory' && current.isDirectory();
      if (!sameIdentity || !(sameFile || sameDirectory)) {
        throw new ResourceStewardRemovalError('changed', removed, `Resource entry changed after observation: ${entry.path || '.'}`);
      }

      if (entry.kind === 'file') {
        unlinkSync(target);
      } else {
        rmdirSync(target);
      }

      removed += 1;
    } catch (error) {
      if (error instanceof ResourceStewardRemovalError) {
        throw error;
      }

      const code = errorCode(error);
      const reason = code === 'ENOTEMPTY' || code === 'EEXIST' || code === 'ENOENT' || code === 'ENOTDIR' ? 'changed' : 'denied';
      throw new ResourceStewardRemovalError(reason, removed, `Resource entry could not be removed: ${entry.path || '.'}`, { cause: error });
    }
  }

  return removed;
}

/** Raise a failure injected by the private test seam; a no-op in production. */
export function resourceStewardFault(stage: ResourceStewardFaultStage, detail: string): void {
  injectedFault?.(stage, detail);
}

/** Host identity tokens include device, inode and creation time to distinguish ordinary inode reuse. */
export function resourceStewardIdentity(root: ResourceStewardDirectory, observed: BigIntStats): ResourceIdentity {
  return Object.freeze({ resourceToken: `${observed.dev}:${observed.ino}:${observed.birthtimeNs}`, rootToken: resourceStewardRootToken(root) });
}

/**
 * Verify every intermediate directory between a root and a registered resource path: each must be a real directory on
 * the root's device. Returns the resource path. Absent or linked intermediates throw; nothing is created or followed.
 */
export function resourceStewardLocation(root: ResourceStewardDirectory, relativePath: string): string {
  const segments = relativePath.split('/');
  let current = root.path;
  for (const segment of segments.slice(0, -1)) {
    current = join(current, segment);
    const observed = lstatSync(current, { bigint: true });
    if (observed.isSymbolicLink() || !observed.isDirectory() || observed.dev !== root.device || observed.ino === 0n || realpathSync.native(current) !== current) {
      throw new Error('Resource path has a linked, nonregular or foreign-device ancestor');
    }
  }

  return join(root.path, ...segments);
}

/** True when `inner` is `outer` or lies below it, compared by path components (case-insensitively on Windows). */
export function resourceStewardPathContains(outer: string, inner: string, dialect: ResourceStorageDialect): boolean {
  const separator = dialect === 'windows' ? /[\\/]+/ : /\/+/;
  const key = (value: string): string[] => (dialect === 'windows' ? value.toLowerCase() : value).split(separator).filter(Boolean);
  const container = key(outer);
  const candidate = key(inner);
  return container.length <= candidate.length && container.every((segment, index) => segment === candidate[index]);
}

/** Native root token; unavailable creation-time or inode facts are refused when the root is observed. */
export function resourceStewardRootToken(root: ResourceStewardDirectory): string {
  return `${root.device}:${root.inode}:${root.birthtimeNs}`;
}

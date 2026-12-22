import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readdirSync, readSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { join, resolve } from 'node:path';

/** A caller-owned registry directory and the identity observed when it was opened. */
export type ResourceRegistryDirectory = Readonly<{
  device: bigint;
  inode: bigint;
  path: string;
}>;

/** Committed record count and retained staging remnants observed in one directory listing. */
export type ResourceRegistryListing = Readonly<{
  records: number;
  staging: readonly string[];
}>;

/** `published`: this writer created the name. `exists`: another writer already published that sequence. */
export type ResourceRegistryPublication = 'exists' | 'published';

const recordPattern = /^event-(\d{12})\.json$/;
const stagingPattern = /^\.stage-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;

function sameRecord(left: BigIntStats, right: BigIntStats): boolean {
  return left.isFile() && right.isFile() && left.dev === right.dev && left.ino === right.ino && left.size === right.size && left.mtimeNs === right.mtimeNs;
}

function syncDirectory(directory: string): void {
  // Windows does not expose portable directory fsync. Record contents are still fsynced before publication.
  if (process.platform !== 'win32') {
    const handle = openSync(directory, 'r');
    try {
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
  }
}

/** Maximum staging remnants tolerated before a registry requires owner review. */
export const resourceRegistryStagingBound = 64;

/**
 * Validate a caller-owned registry directory: an existing real directory (not a link or junction) whose resolved path
 * is already canonical, so case, short-name and linked-parent aliases are refused. Returns its device and inode identity.
 */
export function canonicalResourceRegistryDirectory(path: string): ResourceRegistryDirectory {
  const requested = resolve(path);
  const observed = lstatSync(requested, { bigint: true });
  if (observed.isSymbolicLink() || !observed.isDirectory()) {
    throw new Error('Resource registry must be a local directory, not a link, junction or file');
  }

  if (realpathSync.native(requested) !== requested) {
    throw new Error('Resource registry directory must be supplied by its canonical path');
  }

  return Object.freeze({ device: observed.dev, inode: observed.ino, path: requested });
}

/**
 * List committed records and staging remnants. Unexpected names, nonregular entries, gaps and excess entries reject.
 * Staging remnants are interruption evidence from some writer; they are reported, never reclaimed or treated as committed.
 */
export function listResourceRegistryDirectory(directory: string, maximumRecords: number): ResourceRegistryListing {
  const entries = readdirSync(directory, { withFileTypes: true });
  if (entries.length > maximumRecords + resourceRegistryStagingBound) {
    throw new Error('Resource registry exceeds its entry bound; owner review is required');
  }

  const sequences: number[] = [];
  const staging: string[] = [];
  for (const entry of entries) {
    const record = recordPattern.exec(entry.name);
    if (!record && !stagingPattern.test(entry.name)) {
      throw new Error(`Resource registry contains an unexpected entry: ${entry.name}`);
    }

    if (!entry.isFile()) {
      throw new Error(`Resource registry entry is not a regular file: ${entry.name}`);
    }

    if (record) {
      sequences.push(Number(record[1]));
    } else {
      staging.push(entry.name);
    }
  }

  sequences.sort((left, right) => left - right);
  if (sequences.some((sequence, index) => sequence !== index)) {
    throw new Error('Resource registry chain has a gap or does not start with its genesis record');
  }

  if (sequences.length > maximumRecords || staging.length > resourceRegistryStagingBound) {
    throw new Error('Resource registry exceeds its record or staging bound; owner review is required');
  }

  return Object.freeze({ records: sequences.length, staging: Object.freeze(staging.sort()) });
}

/**
 * Publish complete bytes under a new name without replacement: stage to an exclusive private file, fsync, hard-link,
 * then synchronize the directory where supported. Returns `exists` only when the name already exists (another writer
 * won). Any other failure throws and is ambiguous. Only this call's own staging file is removed.
 */
export function publishResourceRegistryRecord(directory: string, name: string, text: string): ResourceRegistryPublication {
  const staging = join(directory, `.stage-${randomUUID()}.tmp`);
  const handle = openSync(staging, 'wx', 0o600);
  try {
    try {
      writeFileSync(handle, text, 'utf8');
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }

    try {
      linkSync(staging, join(directory, name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') {
        return 'exists';
      }

      throw error;
    }

    syncDirectory(directory);
    return 'published';
  } finally {
    try {
      unlinkSync(staging);
    } catch {
      // If this writer cannot remove its own staging name, it remains as bounded, visible interruption evidence.
    }
  }
}

/** Read one bounded regular file, refusing links and files that change identity or size while being read. */
export function readResourceRegistryFile(path: string, maximumBytes: number): Buffer {
  const observed = lstatSync(path, { bigint: true });
  if (!observed.isFile() || observed.size > BigInt(maximumBytes)) {
    throw new Error('Resource registry record is not a bounded regular file');
  }

  const handle = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = fstatSync(handle, { bigint: true });
    if (!sameRecord(observed, opened)) {
      throw new Error('Resource registry record changed while opening');
    }

    const size = Number(opened.size);
    // One spare byte detects growth after the size was observed.
    const buffer = Buffer.alloc(size + 1);
    let bytes = 0;
    while (bytes < buffer.length) {
      const count = readSync(handle, buffer, bytes, buffer.length - bytes, bytes);
      if (!count) {
        break;
      }

      bytes += count;
    }

    if (bytes !== size || !sameRecord(opened, fstatSync(handle, { bigint: true })) || !sameRecord(opened, lstatSync(path, { bigint: true }))) {
      throw new Error('Resource registry record changed while reading');
    }

    return buffer.subarray(0, bytes);
  } finally {
    closeSync(handle);
  }
}

/** Committed record name for one sequence. */
export function resourceRegistryRecordName(sequence: number): string {
  return `event-${String(sequence).padStart(12, '0')}.json`;
}

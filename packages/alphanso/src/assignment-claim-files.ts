import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readdirSync, readSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** Committed record count and retained staging remnants observed in one directory listing. */
export type AssignmentClaimListing = Readonly<{
  records: number;
  staging: readonly string[];
}>;

const recordPattern = /^record-(\d{12})\.json$/;
const stagingPattern = /^\.stage-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;

function syncDirectory(directory: string): void {
  // Windows does not expose portable directory fsync. File contents are still fsynced before publication.
  if (process.platform !== 'win32') {
    const handle = openSync(directory, 'r');
    try {
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
  }
}

export function assignmentClaimRecordName(sequence: number): string {
  return `record-${String(sequence).padStart(12, '0')}.json`;
}

/** The caller-owned store directory itself must be a real directory, not a symbolic link or junction. */
export function canonicalAssignmentClaimDirectory(path: string): string {
  const requested = resolve(path);
  const observed = lstatSync(requested);
  if (observed.isSymbolicLink() || !observed.isDirectory()) {
    throw new Error('Assignment claim store must be a local directory, not a link or file');
  }

  return realpathSync.native(requested);
}

/**
 * List committed records and staging remnants. Unexpected names, nonregular entries, gaps and excess entries reject.
 * Staging remnants are interruption evidence from some writer; they are counted, never reclaimed or treated as committed.
 */
export function listAssignmentClaimDirectory(directory: string, maximumRecords: number, maximumStaging: number): AssignmentClaimListing {
  const entries = readdirSync(directory, { withFileTypes: true });
  if (entries.length > maximumRecords + maximumStaging) {
    throw new Error('Assignment claim store exceeds its entry bound; owner review is required');
  }

  const sequences: number[] = [];
  const staging: string[] = [];
  for (const entry of entries) {
    const record = recordPattern.exec(entry.name);
    if (!record && !stagingPattern.test(entry.name)) {
      throw new Error(`Assignment claim store contains an unexpected entry: ${entry.name}`);
    }

    if (!entry.isFile()) {
      throw new Error(`Assignment claim store entry is not a regular file: ${entry.name}`);
    }

    if (record) {
      sequences.push(Number(record[1]));
    } else {
      staging.push(entry.name);
    }
  }

  sequences.sort((left, right) => left - right);
  if (sequences.some((sequence, index) => sequence !== index)) {
    throw new Error('Assignment claim chain has a gap or does not start with its descriptor');
  }

  if (sequences.length > maximumRecords || staging.length > maximumStaging) {
    throw new Error('Assignment claim store exceeds its record or staging bound; owner review is required');
  }

  return Object.freeze({ records: sequences.length, staging: Object.freeze(staging.sort()) });
}

/**
 * Publish complete bytes under a new name without replacement: stage, fsync, then hard-link.
 * Returns false only when the name already exists (another writer won). Any other failure throws and is ambiguous.
 */
export function publishAssignmentClaimRecord(directory: string, name: string, text: string): boolean {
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
        return false;
      }

      throw error;
    }

    syncDirectory(directory);
    return true;
  } finally {
    try {
      unlinkSync(staging);
    } catch {
      // Only this writer's own staging name is removed. If removal fails, it remains as bounded interruption evidence.
    }
  }
}

/** Read one bounded regular file, refusing links and files that change while being read. */
export function readAssignmentClaimFile(path: string, maximumBytes: number): Buffer {
  const observed = lstatSync(path);
  if (!observed.isFile() || observed.size > maximumBytes) {
    throw new Error('Assignment claim record is not a bounded regular file');
  }

  const handle = openSync(path, 'r');
  try {
    const opened = fstatSync(handle);
    if (!opened.isFile() || opened.dev !== observed.dev || opened.ino !== observed.ino || opened.size !== observed.size) {
      throw new Error('Assignment claim record changed while opening');
    }

    // One spare byte detects growth after the size was observed.
    const buffer = Buffer.alloc(opened.size + 1);
    let bytes = 0;
    while (bytes < buffer.length) {
      const count = readSync(handle, buffer, bytes, buffer.length - bytes, bytes);
      if (!count) {
        break;
      }

      bytes += count;
    }

    if (bytes !== opened.size || bytes > maximumBytes || fstatSync(handle).size !== opened.size) {
      throw new Error('Assignment claim record changed while reading');
    }

    return buffer.subarray(0, bytes);
  } finally {
    closeSync(handle);
  }
}

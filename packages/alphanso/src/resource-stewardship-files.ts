import { lstatSync, mkdirSync, opendirSync } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { join } from 'node:path';
import { publishResourceRegistryRecord, readResourceRegistryFile, resourceRegistryStagingBound } from './resource-registry-files.js';
import type { ResourceRegistryPublication } from './resource-registry-files.js';
import type { ResourceStewardDirectory } from './resource-steward-files.js';
import { observeResourceStewardRoot } from './resource-steward-files.js';
import { resourceStewardshipAnchorSequence, resourceStewardshipNames, resourceStewardshipRecordBound, resourceStewardshipSlot } from './resource-stewardship-format.js';

/** Bounded listing of the trusted anchor directory: descriptor presence, intent slots, slot directories and staging. */
export type ResourceStewardshipAnchorListing = Readonly<{
  descriptor: boolean;
  directories: readonly number[];
  intents: readonly number[];
  staging: readonly string[];
}>;

/** Named real boundaries at which the private test seam may interrupt. It can only raise, never skip a proof. */
export type ResourceStewardshipFaultStage = 'after-anchor' | 'after-directories' | 'after-intent' | 'before-anchor' | 'before-ready';

/** Bounded listing of one slot anchor directory: ready presence, retained anchor sequences and staging remnants. */
export type ResourceStewardshipSlotListing = Readonly<{
  anchors: readonly number[];
  ready: boolean;
  staging: readonly string[];
}>;

type ListedEntry = Readonly<{
  kind: 'directory' | 'file' | 'other';
  name: string;
}>;

const stagingPattern = /^\.stage-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;

let injectedFault: ((stage: ResourceStewardshipFaultStage, detail: string) => void) | null = null;

/**
 * List at most `maximum` entries incrementally, then classify each without following links. A real directory must
 * also pass the canonical directory proof; links, junctions and other entries are `other`.
 */
function boundedEntries(directory: string, maximum: number): readonly ListedEntry[] {
  const names: string[] = [];
  const handle = opendirSync(directory);
  try {
    for (let entry = handle.readSync(); entry; entry = handle.readSync()) {
      if (names.length >= maximum) {
        throw new Error('Resource stewardship metadata exceeds its entry bound; owner review is required');
      }

      names.push(entry.name);
    }
  } finally {
    handle.closeSync();
  }

  const entries: ListedEntry[] = [];
  for (const name of names.sort()) {
    const path = join(directory, name);
    let observed: BigIntStats;
    try {
      observed = lstatSync(path, { bigint: true });
    } catch (error) {
      // A cooperating publisher removes its own staging name after linking; only that name may vanish while listed.
      if (stagingPattern.test(name) && (error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
        continue;
      }

      throw error;
    }

    if (observed.isFile()) {
      entries.push(Object.freeze({ kind: 'file', name }));
    } else if (observed.isDirectory() && !observed.isSymbolicLink()) {
      observeResourceStewardRoot(path);
      entries.push(Object.freeze({ kind: 'directory', name }));
    } else {
      entries.push(Object.freeze({ kind: 'other', name }));
    }
  }

  return Object.freeze(entries);
}

function stagingOf(entries: readonly ListedEntry[], label: string): readonly string[] {
  const staging = entries.filter(entry => stagingPattern.test(entry.name));
  if (staging.some(entry => entry.kind !== 'file') || staging.length > resourceRegistryStagingBound) {
    throw new Error(`${label} exceeds its staging remnant bound or holds a nonregular staging name; owner review is required`);
  }

  return Object.freeze(staging.map(entry => entry.name));
}

function unexpected(label: string, name: string): never {
  throw new Error(`${label} contains an unexpected entry: ${name}`);
}

/**
 * Create one direct child directory exclusively: no recursive creation and no adoption of an existing name. The parent
 * must keep its observed identity and the child must be a canonical real directory on the parent's device.
 */
export function createResourceStewardshipDirectory(parent: ResourceStewardDirectory, name: string): ResourceStewardDirectory {
  const current = observeResourceStewardRoot(parent.path);
  if (current.birthtimeNs !== parent.birthtimeNs || current.device !== parent.device || current.inode !== parent.inode) {
    throw new Error('Resource stewardship metadata directory changed identity before segment creation');
  }

  const path = join(parent.path, name);
  mkdirSync(path, { mode: 0o700 });
  const created = observeResourceStewardRoot(path);
  if (created.device !== parent.device) {
    throw new Error('Created segment directory is not on its metadata directory device');
  }

  return created;
}

/** True when an existing canonical directory has no entries; only the first entry is read. */
export function emptyResourceStewardshipDirectory(directory: string): boolean {
  const handle = opendirSync(directory);
  try {
    return handle.readSync() === null;
  } finally {
    handle.closeSync();
  }
}

/** Install or clear the private test seam. Not exported from the package root; it can only raise failures. */
export function injectResourceStewardshipFault(hook: ((stage: ResourceStewardshipFaultStage, detail: string) => void) | null): void {
  injectedFault = hook;
}

/**
 * Bounded listing of the trusted anchor directory. Only `stewardship.json`, `segment-NNNNNN.json` intent files,
 * `segment-NNNNNN` real directories and publisher staging files are accepted; anything else refuses the whole listing.
 */
export function listResourceStewardshipAnchorDirectory(directory: string, maximumSegments: number): ResourceStewardshipAnchorListing {
  const label = 'Resource stewardship anchor directory';
  const entries = boundedEntries(directory, 1 + 2 * maximumSegments + resourceRegistryStagingBound);
  const intents: number[] = [];
  const directories: number[] = [];
  let descriptor = false;
  for (const entry of entries) {
    const slot = resourceStewardshipSlot(entry.name);
    if (entry.name === resourceStewardshipNames.descriptor && entry.kind === 'file') {
      descriptor = true;
    } else if (slot?.kind === 'intent' && entry.kind === 'file') {
      intents.push(slot.slot);
    } else if (slot?.kind === 'directory' && entry.kind === 'directory') {
      directories.push(slot.slot);
    } else if (!stagingPattern.test(entry.name)) {
      unexpected(label, entry.name);
    }
  }

  return Object.freeze({ descriptor, directories: Object.freeze(directories), intents: Object.freeze(intents), staging: stagingOf(entries, label) });
}

/** Bounded listing of the ledger directory: only `segment-NNNNNN` real registry directories are accepted. */
export function listResourceStewardshipLedgerDirectory(directory: string, maximumSegments: number): readonly number[] {
  const label = 'Resource stewardship ledger directory';
  const slots: number[] = [];
  for (const entry of boundedEntries(directory, maximumSegments)) {
    const slot = resourceStewardshipSlot(entry.name);
    if (slot?.kind !== 'directory' || entry.kind !== 'directory') {
      unexpected(label, entry.name);
    }

    slots.push(slot.slot);
  }

  return Object.freeze(slots);
}

/** Bounded listing of one slot anchor directory: `ready.json`, `anchor-NNNNNNNNNNNN.json` files and publisher staging. */
export function listResourceStewardshipSlotDirectory(directory: string, maximumAnchors: number): ResourceStewardshipSlotListing {
  const label = 'Resource stewardship segment anchor directory';
  const entries = boundedEntries(directory, 1 + maximumAnchors + resourceRegistryStagingBound);
  const anchors: number[] = [];
  let ready = false;
  for (const entry of entries) {
    const sequence = resourceStewardshipAnchorSequence(entry.name);
    if (entry.name === resourceStewardshipNames.ready && entry.kind === 'file') {
      ready = true;
    } else if (sequence !== null && entry.kind === 'file') {
      anchors.push(sequence);
    } else if (!stagingPattern.test(entry.name)) {
      unexpected(label, entry.name);
    }
  }

  return Object.freeze({ anchors: Object.freeze(anchors.sort((left, right) => left - right)), ready, staging: stagingOf(entries, label) });
}

/** Observe one owner-selected metadata directory with the W06 canonical root proof. */
export function observeResourceStewardshipDirectory(path: string): ResourceStewardDirectory {
  return observeResourceStewardRoot(path);
}

/**
 * Publish one immutable record without replacement through the registry publisher: fsynced exclusive staging, a hard
 * link and directory synchronization where supported. `exists` means another record already holds the name.
 */
export function publishResourceStewardshipRecord(directory: string, name: string, text: string): ResourceRegistryPublication {
  return publishResourceRegistryRecord(directory, name, text);
}

/** Stable bounded read of one record without following links. */
export function readResourceStewardshipRecord(path: string): Buffer {
  return readResourceRegistryFile(path, resourceStewardshipRecordBound);
}

/** Raise a failure injected by the private test seam; a no-op in production. */
export function resourceStewardshipFault(stage: ResourceStewardshipFaultStage, detail: string): void {
  injectedFault?.(stage, detail);
}

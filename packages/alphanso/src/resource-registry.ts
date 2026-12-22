import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ResourceCheckpoint, ResourceEvent, ResourceEventInput, ResourceRegistryGenesis, ResourceRegistrySnapshot } from './domains/resources/index.js';
import { applyResourceEvent, createResourceRegistry, encodeResourceEvent, replayResourceRegistry, resourceBounds, resourceEventCheckpoint, ResourceRegistryError } from './domains/resources/index.js';
import type { ResourceRegistryDirectory } from './resource-registry-files.js';
import { canonicalResourceRegistryDirectory, listResourceRegistryDirectory, publishResourceRegistryRecord, readResourceRegistryFile, resourceRegistryRecordName } from './resource-registry-files.js';

/**
 * Independently retained identity used to reopen a registry: registry ID, realm, policy digest and a trusted checkpoint
 * that must remain in the verified chain. Retain the latest `anchor()` after each append to detect later rollback.
 */
export type FileResourceRegistryAnchor = Readonly<{
  policySha256: string;
  realm: string;
  registryId: string;
  trusted: ResourceCheckpoint;
}>;

/**
 * `appended`: this handle published the event at `checkpoint`; `snapshot` is a fresh verified observation (it may
 * already include later events from other writers). `stale`: the expected head was not current, so nothing was written.
 * `contended`: another writer published that sequence first. Neither refusal is rebased or retried automatically.
 */
export type FileResourceRegistryAppend = Readonly<{
  checkpoint: ResourceCheckpoint;
  event: ResourceEvent;
  snapshot: ResourceRegistrySnapshot;
  status: 'appended';
}> | Readonly<{
  head: ResourceCheckpoint;
  status: 'contended' | 'stale';
}>;

/** A verified observation with the staging remnants currently visible in the directory. */
export type FileResourceRegistryInspection = Readonly<{
  snapshot: ResourceRegistrySnapshot;
  stagingRemnants: readonly string[];
  trusted: ResourceCheckpoint;
}>;

/** Canonical registry directory path and the bigint device/inode identity verified when the handle opened. */
export type FileResourceRegistryLocation = Readonly<{
  device: bigint;
  inode: bigint;
  path: string;
}>;

/** `readOnly` handles verify and read but refuse every append. */
export type FileResourceRegistryOptions = Readonly<{
  readOnly?: boolean;
}>;

type VerifiedRegistry = Readonly<{
  digests: readonly string[];
  snapshot: ResourceRegistrySnapshot;
  staging: readonly string[];
}>;

const anchorMembers = Object.freeze(['policySha256', 'realm', 'registryId', 'trusted']);
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function anchorInput(value: unknown): FileResourceRegistryAnchor {
  const data = plainMembers(value, anchorMembers, [], 'resource registry anchor');
  const trusted = plainMembers(data.trusted, ['sequence', 'sha256'], [], 'trusted resource checkpoint');
  if (typeof data.registryId !== 'string' || typeof data.realm !== 'string' || !isSha256(data.policySha256) || typeof trusted.sequence !== 'number' || !Number.isSafeInteger(trusted.sequence) || trusted.sequence < 0 || !isSha256(trusted.sha256)) {
    throw new TypeError('Invalid resource registry anchor');
  }

  return Object.freeze({ policySha256: data.policySha256, realm: data.realm, registryId: data.registryId, trusted: Object.freeze({ sequence: trusted.sequence, sha256: trusted.sha256 }) });
}

/** Decode one committed record: strict UTF-8, one LF terminator and exactly the canonical encoding of its content. */
function decodeRecord(bytes: Uint8Array): unknown {
  let text: string;
  let value: unknown;
  try {
    text = decoder.decode(bytes);
    value = JSON.parse(text);
  } catch {
    throw new ResourceRegistryError('tampered', 'Resource registry record is not valid UTF-8 JSON');
  }

  let canonical: string;
  try {
    canonical = `${encodeResourceEvent(value as ResourceEvent)}\n`;
  } catch {
    throw new ResourceRegistryError('tampered', 'Resource registry record contains noncanonical data');
  }

  if (canonical !== text) {
    throw new ResourceRegistryError('tampered', 'Resource registry record is not canonically encoded');
  }

  return value;
}

function isSha256(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

/** Own data members only, on a plain object, with every required and no unlisted member. */
function plainMembers(value: unknown, required: readonly string[], optional: readonly string[], label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new TypeError(`Invalid ${label}`);
  }

  const keys = Reflect.ownKeys(value);
  if (!required.every(key => Object.hasOwn(value, key)) || keys.some(key => typeof key !== 'string' || (!required.includes(key) && !optional.includes(key)) || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!, 'value'))) {
    throw new TypeError(`Invalid ${label} members`);
  }

  return value as Record<string, unknown>;
}

/**
 * The local durable resource registry: one dedicated, caller-owned directory per realm holding sequential immutable
 * records `event-NNNNNNNNNNNN.json`, each the canonical encoding of one hash-chained `ResourceEvent` plus LF.
 *
 * `create` publishes the genesis record into an existing empty canonical directory and fails if any prior state exists.
 * `open` requires the independently retained registry ID, realm, policy digest and a trusted checkpoint; missing, invalid,
 * rolled-back or rewritten state is refused and never silently replaced. Every operation revalidates the directory path
 * and device/inode identity, lists it (unexpected names, links, nonregular entries, gaps and excess entries reject), reads
 * every bounded record with stable-read checks, requires exact canonical bytes and replays the complete chain from
 * genesis, then requires the trusted and every previously observed checkpoint to remain in it.
 *
 * `append` admits one `ResourceEventInput` from its exact expected head, stages the complete record to an exclusive
 * private file, fsyncs it and publishes it with an exclusive hard link (never replacement), synchronizing the directory
 * where supported. A lost race returns `contended`; a moved head returns `stale`; neither is rebased. After publication
 * the registry is observed again; publication that cannot be confirmed throws as ambiguous and must not be retried
 * blindly. Only this handle's own staging file is ever removed; other writers' remnants stay visible in `inspect`.
 *
 * Limits: a local protocol for cooperating writers on a filesystem with atomic hard-link creation; not distributed
 * consensus, an authenticated log, adversarial race immunity or proof of power-loss durability (Windows offers no
 * portable directory fsync). Directory authorization is the caller's. The registry stores facts, never resource bytes;
 * it creates, moves and deletes no registered resource and grants no permission.
 */
export class FileResourceRegistry {
  readonly #anchor: FileResourceRegistryAnchor;
  readonly #directory: ResourceRegistryDirectory;
  #observed: ResourceCheckpoint;
  readonly #readOnly: boolean;

  /** Re-read and verify the complete committed chain and every retained checkpoint. */
  #verify(): VerifiedRegistry {
    const directory = canonicalResourceRegistryDirectory(this.#directory.path);
    if (directory.device !== this.#directory.device || directory.inode !== this.#directory.inode) {
      throw new Error('Resource registry directory changed identity');
    }

    const listing = listResourceRegistryDirectory(directory.path, resourceBounds.maximumEvents);
    if (!listing.records) {
      throw new Error('Resource registry has no genesis record; it is never recreated implicitly');
    }

    const values: unknown[] = [];
    const digests: string[] = [];
    let total = 0;
    for (let sequence = 0; sequence < listing.records; sequence += 1) {
      const bytes = readResourceRegistryFile(join(directory.path, resourceRegistryRecordName(sequence)), resourceBounds.maximumEventBytes + 1);
      total += bytes.length - 1;
      if (total > resourceBounds.maximumLedgerBytes) {
        throw new ResourceRegistryError('capacity', 'Resource registry exceeds the hard ledger byte bound');
      }

      const value = decodeRecord(bytes);
      values.push(value);
      digests.push(String((value as Record<string, unknown>).sha256));
    }

    const snapshot = replayResourceRegistry(values);
    const anchor = this.#anchor;
    if (snapshot.registryId !== anchor.registryId || snapshot.realm !== anchor.realm || snapshot.policySha256 !== anchor.policySha256) {
      throw new ResourceRegistryError('binding-mismatch', 'Resource registry belongs to another registry, realm or policy');
    }

    for (const retained of [anchor.trusted, this.#observed]) {
      if (digests[retained.sequence] !== retained.sha256) {
        throw new ResourceRegistryError('tampered', 'Resource registry no longer contains a trusted or previously observed checkpoint; it was rewritten, truncated or rolled back');
      }
    }

    const finalDirectory = canonicalResourceRegistryDirectory(directory.path);
    if (finalDirectory.device !== directory.device || finalDirectory.inode !== directory.inode) {
      throw new Error('Resource registry directory changed identity while reading');
    }

    this.#observed = snapshot.head;
    return Object.freeze({ digests: Object.freeze(digests), snapshot, staging: listing.staging });
  }

  private constructor(directory: ResourceRegistryDirectory, anchor: FileResourceRegistryAnchor, readOnly: boolean) {
    this.#anchor = anchor;
    this.#directory = directory;
    this.#observed = anchor.trusted;
    this.#readOnly = readOnly;
    this.#verify();
  }

  /**
   * Create a registry in an existing, empty, dedicated canonical directory by publishing its genesis record. Fails if
   * any entry already exists or another writer published genesis concurrently. Retain `anchor()` independently.
   */
  static create(directory: string, genesis: ResourceRegistryGenesis): FileResourceRegistry {
    const canonical = canonicalResourceRegistryDirectory(resolve(directory));
    if (readdirSync(canonical.path).length) {
      throw new Error('Resource registry creation requires an empty dedicated directory; existing state is never replaced');
    }

    const { event, snapshot } = createResourceRegistry(genesis);
    if (publishResourceRegistryRecord(canonical.path, resourceRegistryRecordName(0), `${encodeResourceEvent(event)}\n`) !== 'published') {
      throw new Error('Resource registry genesis was published concurrently by another writer');
    }

    return new FileResourceRegistry(canonical, { policySha256: snapshot.policySha256, realm: snapshot.realm, registryId: snapshot.registryId, trusted: resourceEventCheckpoint(event) }, false);
  }

  /** Open an existing registry against its independently retained anchor. `readOnly` handles refuse appends. */
  static open(directory: string, anchor: FileResourceRegistryAnchor, options: FileResourceRegistryOptions = {}): FileResourceRegistry {
    const retained = anchorInput(anchor);
    const settings = plainMembers(options, [], ['readOnly'], 'resource registry options');
    if (settings.readOnly !== undefined && typeof settings.readOnly !== 'boolean') {
      throw new TypeError('Invalid resource registry read-only option');
    }

    return new FileResourceRegistry(canonicalResourceRegistryDirectory(resolve(directory)), retained, settings.readOnly === true);
  }

  /** The anchor to retain now: identity, realm, policy digest and the latest checkpoint this handle verified. */
  anchor(): FileResourceRegistryAnchor {
    const { policySha256, realm, registryId } = this.#anchor;
    return Object.freeze({ policySha256, realm, registryId, trusted: this.#observed });
  }

  /**
   * Append one event from its exact expected head. Returns `appended`, `stale` (no write) or `contended` (another writer
   * won the sequence). Invalid input and refused transitions throw `ResourceRegistryError` without writing. A publication
   * failure or an unconfirmed publication throws as ambiguous: observe the registry before any resource effect or retry.
   */
  append(input: ResourceEventInput): FileResourceRegistryAppend {
    if (this.#readOnly) {
      throw new Error('Resource registry handle is read-only');
    }

    const { snapshot } = this.#verify();
    let event: ResourceEvent;
    try {
      event = applyResourceEvent(snapshot, input).event;
    } catch (error) {
      if (error instanceof ResourceRegistryError && error.reason === 'stale-checkpoint') {
        return Object.freeze({ head: snapshot.head, status: 'stale' });
      }

      throw error;
    }

    let published: string;
    try {
      published = publishResourceRegistryRecord(this.#directory.path, resourceRegistryRecordName(event.sequence), `${encodeResourceEvent(event)}\n`);
    } catch (error) {
      throw new Error('Resource registry publication is ambiguous; observe the registry before any resource effect or retry', { cause: error });
    }

    const current = this.#verify();
    if (published !== 'published') {
      return Object.freeze({ head: current.snapshot.head, status: 'contended' });
    }

    if (current.digests[event.sequence] !== event.sha256) {
      throw new Error('Published resource registry event could not be confirmed; observe the registry before any resource effect or retry');
    }

    return Object.freeze({ checkpoint: resourceEventCheckpoint(event), event, snapshot: current.snapshot, status: 'appended' });
  }

  /** Verified read-only observation with currently visible staging remnants. Reading creates and removes nothing. */
  inspect(): FileResourceRegistryInspection {
    const { snapshot, staging } = this.#verify();
    return Object.freeze({ snapshot, stagingRemnants: staging, trusted: this.#anchor.trusted });
  }

  /**
   * The canonical directory path and device/inode identity this handle verified when it opened. Read-only facts for a
   * trusted host that must keep the registry outside every managed resource root; they grant no write access.
   */
  location(): FileResourceRegistryLocation {
    const { device, inode, path } = this.#directory;
    return Object.freeze({ device, inode, path });
  }

  /** Verified snapshot of the complete committed chain. */
  readSnapshot(): ResourceRegistrySnapshot {
    return this.#verify().snapshot;
  }
}

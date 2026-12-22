import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { ResourceCheckpoint, ResourceStoragePolicy } from './domains/resources/index.js';
import { createResourceRegistry, normalizeResourceStoragePolicy, resolveResourcePlacement, resourceBounds, resourceEventCheckpoint, resourcePolicyIdentity, resourceRegistryCapacity } from './domains/resources/index.js';
import { identifier, nullableIdentifier, plainArray, text } from './domains/resources/validation.js';
import { readResourceRegistryFile, resourceRegistryRecordName } from './resource-registry-files.js';
import type { FileResourceRegistryAnchor } from './resource-registry.js';
import { FileResourceRegistry } from './resource-registry.js';
import type { ResourceStewardDirectory } from './resource-steward-files.js';
import { hostResourceStewardDialect, observeResourceStewardRoot, resourceStewardPathContains, resourceStewardRootToken } from './resource-steward-files.js';
import type { FileResourceStewardConfiguration, FileResourceStewardLimits, ResourceScratch, ResourceScratchRequest, ResourceScratchSettlement, ResourceStewardPass } from './resource-steward.js';
import { FileResourceSteward, ResourceStewardError } from './resource-steward.js';
import { createResourceStewardshipDirectory, emptyResourceStewardshipDirectory, listResourceStewardshipAnchorDirectory, listResourceStewardshipLedgerDirectory, listResourceStewardshipSlotDirectory, observeResourceStewardshipDirectory, publishResourceStewardshipRecord, readResourceStewardshipRecord, resourceStewardshipFault } from './resource-stewardship-files.js';
import type { ResourceStewardshipAnchorRecord, ResourceStewardshipDescriptorRecord, ResourceStewardshipIntentRecord, ResourceStewardshipReadyRecord } from './resource-stewardship-format.js';
import { decodeResourceStewardshipRecord, deepFreezeRecord, encodeResourceStewardshipRecord, resourceStewardshipAnchorName, resourceStewardshipIdentifier, resourceStewardshipIntentName, resourceStewardshipNames, resourceStewardshipSegmentName, sealResourceStewardshipRecord } from './resource-stewardship-format.js';

/**
 * Explicit, immutable host configuration for one stewardship service. Both metadata directories must already exist as
 * dedicated canonical real directories, separate from each other and from every policy root; nothing is created
 * recursively, discovered or defaulted. `policy` is normalized with the W05 rules and must use the host dialect.
 * `allowedRootIds`, `limits` and `reclamation` follow the W06 steward rules and are fixed by the service descriptor.
 * `maximumSegments` (1-128) is the finite registry-segment budget, `maximumSegmentsPerPass` (1-min(16, segments))
 * bounds each recovery/collection pass and `maximumScratchPerSegment` (1-min(128, policy resources)) bounds one segment.
 * The policy must hold genesis plus one complete scratch lifecycle, claim and terminal reservation at worst-case event size.
 */
export type FileResourceStewardshipConfiguration = Readonly<{
  allowedRootIds: readonly string[];
  anchorDirectory: string;
  ledgerDirectory: string;
  limits: FileResourceStewardLimits;
  maximumScratchPerSegment: number;
  maximumSegments: number;
  maximumSegmentsPerPass: number;
  policy: ResourceStoragePolicy;
  reclamation: 'authorized' | 'disabled';
  serviceId: string;
}>;

/** An opened service and the actual results of its opening recovery pass (empty for `create`). */
export type FileResourceStewardshipOpening = Readonly<{
  recovery: ResourceStewardshipPass;
  stewardship: FileResourceStewardship;
}>;

/**
 * `anchor`: an independent anchor was not durably retained. `capacity`: the segment budget or operation queue is
 * exhausted. `configuration`: invalid or mismatched configuration. `contended`: a competing host won creation or
 * every observed slot. `history`: the descriptor, catalog, a segment or its anchors are missing, changed or ambiguous.
 * `reentrant`: a writer called its own handle. `root-unavailable`: an enabled root is missing or changed identity.
 */
export type ResourceStewardshipErrorReason = 'anchor' | 'capacity' | 'configuration' | 'contended' | 'history' | 'reentrant' | 'root-unavailable';

/**
 * Bounded read-only view of trusted catalog, ready and anchor metadata. `ready` means validated metadata and verified
 * directory identities only; native replay happens before collection or allocation. `unavailable` segments have
 * missing or invalid metadata or identity and are preserved. `trusted` is the highest independently retained
 * checkpoint read from verified anchor metadata, or null. `capacityReached` counts consumed slots, including
 * incomplete ones; it says nothing about free disk space.
 */
export type ResourceStewardshipInspection = Readonly<{
  activeRegistryId: string | null;
  capacityReached: boolean;
  maximumSegments: number;
  segments: readonly Readonly<{
    registryId: string;
    slot: number;
    status: 'incomplete' | 'ready' | 'unavailable';
    trusted: ResourceCheckpoint | null;
  }>[];
  serviceId: string;
}>;

/**
 * One bounded pass over known segment slots, resumed after the last attempted slot and wrapping. `segments` counts
 * attempts, including incomplete and unavailable slots; `truncated` means known slots remained unattempted.
 */
export type ResourceStewardshipPass = Readonly<{
  capacityReached: boolean;
  outcomes: readonly ResourceStewardshipSegmentOutcome[];
  segments: number;
  truncated: boolean;
}>;

/**
 * One attempted segment. `observed`: the native W06 opening reconciliation and collection ran and `passes` are its
 * actual results (not a claim that anything was reclaimed); `reason` is `anchor-unavailable` when an anchor handoff
 * failed during it. `retained`: nothing ran and nothing was removed, for the stated reason.
 */
export type ResourceStewardshipSegmentOutcome = Readonly<{
  passes: readonly ResourceStewardPass[];
  reason: 'anchor-unavailable' | 'history-invalid' | 'incomplete' | 'root-unavailable' | null;
  registryId: string;
  slot: number;
  status: 'observed' | 'retained';
}>;

type Catalog = Readonly<{
  directories: ReadonlySet<number>;
  intents: readonly ResourceStewardshipIntentRecord[];
  ledgers: ReadonlySet<number>;
}>;

/** One ready segment bound by this handle. `steward` is set only for this handle's own allocation segment. */
type Segment = {
  anchorFailures: number;
  readonly intent: ResourceStewardshipIntentRecord;
  readonly ledger: ResourceStewardDirectory;
  readonly readyText: string;
  readonly registry: FileResourceRegistry;
  readonly slotDirectory: ResourceStewardDirectory;
  steward: FileResourceSteward | null;
};

type SegmentReason = Exclude<ResourceStewardshipSegmentOutcome['reason'], null>;

type ServiceDirectories = Readonly<{
  anchor: ResourceStewardDirectory;
  ledger: ResourceStewardDirectory;
  roots: ReadonlyMap<string, ResourceStewardDirectory>;
}>;

type Settings = Readonly<{
  allowedRootIds: readonly string[];
  anchorDirectory: string;
  ledgerDirectory: string;
  limits: FileResourceStewardLimits;
  maximumScratchPerSegment: number;
  maximumSegments: number;
  maximumSegmentsPerPass: number;
  policy: ResourceStoragePolicy;
  policySha256: string;
  reclamation: 'authorized' | 'disabled';
  serviceId: string;
}>;

const emptyPass: ResourceStewardshipPass = deepFreezeRecord({ capacityReached: false, outcomes: [], segments: 0, truncated: false });
const hostCallback = new AsyncLocalStorage<FileResourceStewardship>();
const maximumWaiting = 128;

/**
 * Worst-case registry events one scope can still add: intent, binding, completion and observation; a refreshed
 * observation and a one-use claim; an uncertainty record and an absence terminal. Admission counts every scope not yet
 * terminally reclaimed at this bound, each at the policy's maximum event size.
 */
const scopeEvents = 8;
const serviceBounds = Object.freeze({ maximumScratchPerSegment: 128, maximumSegments: 128, maximumSegmentsPerPass: 16 });

/** The accepted W06 steward limit bounds, validated here before any service metadata is published. */
const stewardLimitBounds = Object.freeze({ maximumDepth: 64, maximumEntries: 100_000, maximumResourcesPerPass: 1024 });

function bounded(value: unknown, maximum: number, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new ResourceStewardshipError('configuration', `Invalid resource stewardship ${label}`);
  }

  return value;
}

/** Own enumerable data members of a plain object: exactly `members`, read without invoking accessors. */
function closedMembers(value: unknown, members: readonly string[], label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new ResourceStewardshipError('configuration', `Invalid ${label}`);
  }

  const keys = Reflect.ownKeys(value);
  const plain = keys.every(key => {
    const descriptor = typeof key === 'string' ? Object.getOwnPropertyDescriptor(value, key) : undefined;
    return descriptor !== undefined && Object.hasOwn(descriptor, 'value') && descriptor.enumerable === true && members.includes(key as string);
  });
  if (!plain || keys.length !== members.length) {
    throw new ResourceStewardshipError('configuration', `Invalid ${label} members`);
  }

  return Object.fromEntries(members.map(member => [member, Object.getOwnPropertyDescriptor(value, member)!.value]));
}

function descriptorBody(settings: Settings, directories: ServiceDirectories, createdAt: string): Omit<ResourceStewardshipDescriptorRecord, 'sha256'> {
  return {
    allowedRootIds: [...settings.allowedRootIds],
    anchorDirectory: { path: directories.anchor.path, token: resourceStewardRootToken(directories.anchor) },
    createdAt,
    kind: 'stewardship-descriptor',
    ledgerDirectory: { path: directories.ledger.path, token: resourceStewardRootToken(directories.ledger) },
    limits: { ...settings.limits },
    maximumScratchPerSegment: settings.maximumScratchPerSegment,
    maximumSegments: settings.maximumSegments,
    maximumSegmentsPerPass: settings.maximumSegmentsPerPass,
    policySha256: settings.policySha256,
    realm: settings.policy.realm,
    reclamation: settings.reclamation,
    roots: settings.allowedRootIds.map(rootId => ({ rootId, token: resourceStewardRootToken(directories.roots.get(rootId)!) })),
    schemaVersion: 1,
    serviceId: settings.serviceId
  };
}

function failure(reason: ResourceStewardshipErrorReason, message: string, cause?: unknown): ResourceStewardshipError {
  return new ResourceStewardshipError(reason, message, cause === undefined ? undefined : { cause });
}

function now(): string {
  return new Date().toISOString();
}

/** Observe both metadata directories and every enabled root; refuse overlap, aliases and lexical containment. */
function observeService(settings: Settings): ServiceDirectories {
  const { dialect } = settings.policy;
  let anchor: ResourceStewardDirectory;
  let ledger: ResourceStewardDirectory;
  try {
    anchor = observeResourceStewardshipDirectory(settings.anchorDirectory);
    ledger = observeResourceStewardshipDirectory(settings.ledgerDirectory);
  } catch (error) {
    throw failure('configuration', 'Stewardship metadata directories must be existing canonical real directories below a volume root', error);
  }

  const overlapping = (left: string, right: string): boolean => resourceStewardPathContains(left, right, dialect) || resourceStewardPathContains(right, left, dialect);
  if (overlapping(anchor.path, ledger.path) || sameDirectory(anchor, ledger)) {
    throw failure('configuration', 'The anchor and ledger directories must be separate, unnested directories');
  }

  for (const root of settings.policy.roots) {
    if (overlapping(root.path, anchor.path) || overlapping(root.path, ledger.path)) {
      throw failure('configuration', `Stewardship metadata overlaps resource root ${root.rootId}`);
    }
  }

  const roots = new Map<string, ResourceStewardDirectory>();
  for (const rootId of settings.allowedRootIds) {
    let root: ResourceStewardDirectory;
    try {
      root = observeResourceStewardRoot(settings.policy.roots.find(entry => entry.rootId === rootId)!.path);
    } catch (error) {
      throw failure('root-unavailable', `Resource root ${rootId} is unavailable`, error);
    }

    if (sameDirectory(root, anchor) || sameDirectory(root, ledger) || [...roots.values()].some(other => sameDirectory(other, root))) {
      throw failure('configuration', `Resource root ${rootId} aliases stewardship metadata or another enabled root`);
    }

    roots.set(rootId, root);
  }

  return Object.freeze({ anchor, ledger, roots });
}

function sameAnchor(left: FileResourceRegistryAnchor, right: FileResourceRegistryAnchor): boolean {
  return left.policySha256 === right.policySha256 && left.realm === right.realm && left.registryId === right.registryId && sameCheckpoint(left.trusted, right.trusted);
}

function sameCheckpoint(left: ResourceCheckpoint, right: ResourceCheckpoint): boolean {
  return left.sequence === right.sequence && left.sha256 === right.sha256;
}

function sameDirectory(left: ResourceStewardDirectory, right: ResourceStewardDirectory): boolean {
  return left.device === right.device && left.inode === right.inode;
}

function segmentOutcome(slot: number, registryId: string, status: ResourceStewardshipSegmentOutcome['status'], reason: ResourceStewardshipSegmentOutcome['reason'], passes: readonly ResourceStewardPass[]): ResourceStewardshipSegmentOutcome {
  return deepFreezeRecord({ passes: [...passes], reason, registryId, slot, status });
}

/** Validate the closed configuration and every bound before any filesystem effect. */
function settingsOf(value: unknown): Settings {
  const data = closedMembers(value, ['allowedRootIds', 'anchorDirectory', 'ledgerDirectory', 'limits', 'maximumScratchPerSegment', 'maximumSegments', 'maximumSegmentsPerPass', 'policy', 'reclamation', 'serviceId'], 'resource stewardship configuration');
  let policy: ResourceStoragePolicy;
  try {
    policy = normalizeResourceStoragePolicy(data.policy);
  } catch (error) {
    throw failure('configuration', 'Invalid resource storage policy', error);
  }

  if (policy.dialect !== hostResourceStewardDialect()) {
    throw failure('configuration', `Resource storage policy dialect ${policy.dialect} does not match this host`);
  }

  if (!resourceStewardshipIdentifier(data.serviceId)) {
    throw failure('configuration', 'The stewardship service ID must be a portable identifier');
  }

  if (data.reclamation !== 'authorized' && data.reclamation !== 'disabled') {
    throw failure('configuration', 'Reclamation permission must be explicitly authorized or disabled');
  }

  let rootIds: readonly unknown[];
  try {
    rootIds = plainArray(data.allowedRootIds, resourceBounds.maximumRoots, 'allowed root IDs');
  } catch (error) {
    throw failure('configuration', 'Invalid allowed root IDs', error);
  }
  if (!rootIds.length || rootIds.some(rootId => typeof rootId !== 'string' || !policy.roots.some(root => root.rootId === rootId)) || new Set(rootIds).size !== rootIds.length) {
    throw failure('configuration', 'Allowed root IDs must be distinct roots of the storage policy');
  }

  if (typeof data.anchorDirectory !== 'string' || typeof data.ledgerDirectory !== 'string') {
    throw failure('configuration', 'Stewardship metadata directories must be explicit paths');
  }

  const limits = closedMembers(data.limits, ['maximumDepth', 'maximumEntries', 'maximumLogicalBytes', 'maximumResourcesPerPass'], 'resource steward limits');
  const maximumSegments = bounded(data.maximumSegments, serviceBounds.maximumSegments, 'maximum segments');
  const settings: Settings = Object.freeze({
    allowedRootIds: Object.freeze([...(rootIds as string[])].sort()),
    anchorDirectory: data.anchorDirectory,
    ledgerDirectory: data.ledgerDirectory,
    limits: Object.freeze({
      maximumDepth: bounded(limits.maximumDepth, stewardLimitBounds.maximumDepth, 'maximum depth'),
      maximumEntries: bounded(limits.maximumEntries, stewardLimitBounds.maximumEntries, 'maximum entries'),
      maximumLogicalBytes: bounded(limits.maximumLogicalBytes, Number.MAX_SAFE_INTEGER, 'maximum logical bytes'),
      maximumResourcesPerPass: bounded(limits.maximumResourcesPerPass, stewardLimitBounds.maximumResourcesPerPass, 'maximum resources per pass')
    }),
    maximumScratchPerSegment: bounded(data.maximumScratchPerSegment, Math.min(serviceBounds.maximumScratchPerSegment, policy.limits.maximumResources), 'maximum scratch per segment'),
    maximumSegments,
    maximumSegmentsPerPass: bounded(data.maximumSegmentsPerPass, Math.min(serviceBounds.maximumSegmentsPerPass, maximumSegments), 'maximum segments per pass'),
    policy,
    policySha256: resourcePolicyIdentity(policy).sha256,
    reclamation: data.reclamation,
    serviceId: data.serviceId
  });
  const { maximumEventBytes, maximumEvents, maximumLedgerBytes } = policy.limits;
  if (maximumEvents < 1 + scopeEvents || maximumLedgerBytes < (1 + scopeEvents) * maximumEventBytes) {
    throw failure('configuration', 'The registry policy cannot hold genesis and one complete scratch lifecycle with its terminal reservation');
  }

  return settings;
}

/** Private segment verification refusal; becomes a `retained` outcome or an `unavailable` inspection status. */
class SegmentRefusal extends Error {
  readonly reason: SegmentReason;

  constructor(reason: SegmentReason, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.reason = reason;
  }
}

/** Typed stewardship refusal. A refusal before a writer is invoked never creates resource bytes. */
export class ResourceStewardshipError extends Error {
  readonly reason: ResourceStewardshipErrorReason;

  constructor(reason: ResourceStewardshipErrorReason, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ResourceStewardshipError';
    this.reason = reason;
  }
}

/**
 * Local operational owner of a bounded series of independent resource registries ("segments") and their durable,
 * independently retained anchors. A trusted host configures storage once, creates or opens the service and uses
 * `withScratch`; the service allocates, collects and reconciles only through the accepted W06 `FileResourceSteward`.
 *
 * The anchor directory holds the immutable `stewardship.json` descriptor, one immutable intent per consumed slot and, per
 * ready slot, a `ready.json` record plus one immutable `anchor-NNNNNNNNNNNN.json` per retained registry sequence. The
 * ledger directory holds only the matching segment registry directories. An intent is published before either segment
 * directory exists; a segment accepts no writer until its ready record binds both directory identities and the verified
 * genesis. Slots, registry IDs and records are never reused, replaced, truncated or deleted by this layer.
 *
 * A handle allocates only in the segment it created itself and rotates to a newly admitted slot when the segment cannot
 * hold another worst-case scope; independent handles therefore never share an allocation segment. Opening, `collect`
 * and each rotation run one bounded pass over known slots: each ready segment is reopened from its highest independently
 * retained anchor, every retained anchor is checked against the verified native chain and the W06 opening
 * reconciliation and collection run once. Incomplete, unverifiable or changed segments are retained untouched.
 *
 * Limits: a cooperating local host protocol, not protection against an actor who replaces both independent stores,
 * adversarial same-user races or proof of power-loss durability. `maximumSegments` is a finite budget; there is no
 * compaction or archival. Pre-existing resources are never enrolled. A host writer whose lifetime cannot be confirmed,
 * such as a direct child process, is enrolled only through `withUnconfirmedScratch`, whose scratch stays uncertain.
 */
export class FileResourceStewardship {
  #active: Segment | null = null;
  readonly #anchors = new Map<number, ReadonlyMap<number, ResourceCheckpoint>>();
  #cursor = 0;
  readonly #descriptor: ResourceStewardshipDescriptorRecord;
  readonly #descriptorText: string;
  readonly #directories: ServiceDirectories;
  readonly #intents: string[] = [];
  #queue: Promise<void> = Promise.resolve();
  readonly #settings: Settings;
  #waiting = 0;

  /**
   * Whether the verified segment can hold one more worst-case scope. Binding failures refuse rather than rotate; a
   * segment whose anchor handoff was refused is not used for further allocation by this handle.
   */
  #admits(segment: Segment): boolean {
    this.#verifyService();
    if (segment.anchorFailures) {
      return false;
    }

    this.#catalog();
    const retained = this.#verifySegment(segment);
    let snapshot: ReturnType<FileResourceRegistry['readSnapshot']>;
    try {
      snapshot = segment.registry.readSnapshot();
      this.#verifyNativeAnchors(segment.ledger.path, retained);
      this.#anchors.set(segment.intent.slot, new Map(retained.map(checkpoint => [checkpoint.sequence, checkpoint])));
    } catch (error) {
      throw failure('history', 'The allocation segment registry no longer verifies; no further effect is admitted', error);
    }

    const { limits } = this.#settings.policy;
    const capacity = resourceRegistryCapacity(snapshot);
    const open = snapshot.resources.filter(resource => resource.reclamation?.state !== 'completed' && resource.state !== 'uncertain').length;
    const needed = (open + 1) * scopeEvents;
    return snapshot.resources.length < this.#settings.maximumScratchPerSegment && snapshot.resources.length < limits.maximumResources && capacity.events.available >= needed && capacity.bytes.available >= needed * limits.maximumEventBytes;
  }

  /** The allocation segment for the next scope: this handle's own segment while it admits one, otherwise a new slot. */
  async #allocationSegment(): Promise<Segment> {
    if (this.#active && this.#admits(this.#active)) {
      return this.#active;
    }

    if (this.#active) {
      // Rotation: reconsider retained resources in known segments before consuming another slot.
      this.#active = null;
      await this.#pass();
    }

    this.#active = await this.#createSegment();
    return this.#active;
  }

  /** Read the exact catalog: contiguous intents bound to this descriptor, their prior-intent chain and known prefix. */
  #catalog(): Catalog {
    const { anchor, ledger } = this.#directories;
    const { maximumSegments } = this.#settings;
    try {
      // Directories are listed before the intents that precede them, so a concurrent creation never shows a
      // directory without its intent: every directory observed here had an intent for the whole later listing.
      const earlier = listResourceStewardshipAnchorDirectory(anchor.path, maximumSegments);
      const ledgers = new Set(listResourceStewardshipLedgerDirectory(ledger.path, maximumSegments));
      const listing = listResourceStewardshipAnchorDirectory(anchor.path, maximumSegments);
      const intents = [...listing.intents].sort((left, right) => left - right);
      if (!listing.descriptor || intents.some((slot, index) => slot !== index) || intents.length > maximumSegments) {
        throw new Error('Stewardship catalog is missing its descriptor, has a slot gap or exceeds its segment budget');
      }

      const directories = new Set(earlier.directories);
      if ([...directories, ...ledgers].some(slot => slot >= intents.length)) {
        throw new Error('Stewardship metadata holds a segment directory without a recorded intent');
      }

      const records: ResourceStewardshipIntentRecord[] = [];
      for (const slot of intents) {
        const record = decodeResourceStewardshipRecord(readResourceStewardshipRecord(join(anchor.path, resourceStewardshipIntentName(slot))), 'segment-intent');
        const previous = records.at(-1)?.sha256 ?? null;
        if (record.slot !== slot || record.descriptorSha256 !== this.#descriptor.sha256 || record.policySha256 !== this.#settings.policySha256 || record.realm !== this.#descriptor.realm || record.previousIntentSha256 !== previous || records.some(other => other.registryId === record.registryId)) {
          throw new Error(`Segment intent ${slot} does not extend this service's catalog`);
        }

        records.push(record);
      }

      if (records.length < this.#intents.length || this.#intents.some((digest, slot) => records[slot].sha256 !== digest)) {
        throw new Error('Stewardship catalog lost or changed a previously observed segment intent');
      }

      this.#intents.splice(0, this.#intents.length, ...records.map(record => record.sha256));
      return Object.freeze({ directories, intents: Object.freeze(records), ledgers });
    } catch (error) {
      throw failure('history', 'Stewardship catalog is not intact; no new segment is admitted', error);
    }
  }

  /** Admit the next slot: nonreplacing intent publication, bounded reobservation of definite contention only. */
  async #createSegment(): Promise<Segment> {
    for (let attempt = 0; attempt < this.#settings.maximumSegments; attempt += 1) {
      this.#verifyService();
      const catalog = this.#catalog();
      const slot = catalog.intents.length;
      if (slot >= this.#settings.maximumSegments) {
        throw failure('capacity', 'Every stewardship segment slot is consumed; no new scope is admitted');
      }

      const registryId = `registry-${randomUUID()}`;
      const genesisAt = now();
      const { event, snapshot } = createResourceRegistry({ at: genesisAt, policy: this.#settings.policy, registryId });
      if (snapshot.policySha256 !== this.#settings.policySha256) {
        throw failure('configuration', 'Segment genesis does not bind the service policy');
      }

      const intent = sealResourceStewardshipRecord<ResourceStewardshipIntentRecord>({
        anchor: { policySha256: snapshot.policySha256, realm: snapshot.realm, registryId, trusted: resourceEventCheckpoint(event) },
        descriptorSha256: this.#descriptor.sha256,
        genesisAt,
        kind: 'segment-intent',
        policySha256: snapshot.policySha256,
        previousIntentSha256: catalog.intents.at(-1)?.sha256 ?? null,
        realm: snapshot.realm,
        registryId,
        schemaVersion: 1,
        slot
      });
      let published: string;
      try {
        published = publishResourceStewardshipRecord(this.#directories.anchor.path, resourceStewardshipIntentName(slot), encodeResourceStewardshipRecord(intent));
      } catch (error) {
        throw failure('history', 'Segment intent publication is ambiguous; it is never retried blindly', error);
      }

      if (published === 'published') {
        return this.#readySegment(intent);
      }
    }

    throw failure('contended', 'Competing hosts claimed every observed segment slot');
  }

  /** Serialize operations on this handle with a bounded queue; writers may not re-enter their own handle. */
  async #exclusive<T>(action: () => Promise<T>): Promise<T> {
    if (hostCallback.getStore() === this) {
      throw failure('reentrant', 'A scratch writer must not call its own stewardship handle');
    }

    if (this.#waiting >= maximumWaiting) {
      throw failure('capacity', 'Too many operations are waiting on this stewardship handle');
    }

    this.#waiting += 1;
    const previous = this.#queue;
    let release: () => void = () => undefined;
    this.#queue = new Promise<void>(resolve => {
      release = resolve;
    });
    try {
      await previous;
    } finally {
      this.#waiting -= 1;
    }

    try {
      return await action();
    } finally {
      release();
    }
  }

  /**
   * Validate a slot's ready record, directory identities and retained anchor names without native replay. Throws
   * `SegmentRefusal` with `incomplete` before ready or `history-invalid` for any missing or mismatched fact.
   */
  #inspectSegment(slot: number, intent: ResourceStewardshipIntentRecord, catalog: Catalog): Readonly<{
    anchors: readonly number[];
    ledger: ResourceStewardDirectory;
    ready: ResourceStewardshipReadyRecord;
    readyText: string;
    slotDirectory: ResourceStewardDirectory;
  }> {
    if (!catalog.directories.has(slot)) {
      throw new SegmentRefusal(this.#anchors.has(slot) ? 'history-invalid' : 'incomplete', 'Segment intent has no ready directory');
    }

    const name = resourceStewardshipSegmentName(slot);
    let slotDirectory: ResourceStewardDirectory;
    let listing: ReturnType<typeof listResourceStewardshipSlotDirectory>;
    try {
      slotDirectory = observeResourceStewardshipDirectory(join(this.#directories.anchor.path, name));
      listing = listResourceStewardshipSlotDirectory(slotDirectory.path, this.#settings.policy.limits.maximumEvents);
    } catch (error) {
      throw new SegmentRefusal('history-invalid', 'Segment anchor directory is not intact', error);
    }

    if (!listing.ready) {
      throw new SegmentRefusal(this.#anchors.has(slot) || listing.anchors.length ? 'history-invalid' : 'incomplete', 'Segment has no intact ready record');
    }

    try {
      const bytes = readResourceStewardshipRecord(join(slotDirectory.path, resourceStewardshipNames.ready));
      const ready = decodeResourceStewardshipRecord(bytes, 'segment-ready');
      if (ready.slot !== slot || ready.intentSha256 !== intent.sha256 || ready.descriptorSha256 !== this.#descriptor.sha256 || ready.registryId !== intent.registryId || !sameAnchor(ready.genesis, intent.anchor) || ready.anchorDirectoryToken !== resourceStewardRootToken(slotDirectory) || !catalog.ledgers.has(slot)) {
        throw new Error('Ready record does not bind this segment');
      }

      const ledger = observeResourceStewardshipDirectory(join(this.#directories.ledger.path, name));
      if (ready.ledgerDirectoryToken !== resourceStewardRootToken(ledger) || listing.anchors.some(sequence => sequence >= this.#settings.policy.limits.maximumEvents)) {
        throw new Error('Segment ledger directory changed identity or anchors exceed the event bound');
      }

      return Object.freeze({ anchors: listing.anchors, ledger, ready, readyText: bytes.toString('utf8'), slotDirectory });
    } catch (error) {
      throw new SegmentRefusal('history-invalid', 'Segment ready record or directory identity does not verify', error);
    }
  }

  /** One bounded pass over known slots, resuming after the last attempted slot and wrapping. */
  async #pass(): Promise<ResourceStewardshipPass> {
    this.#verifyService();
    const catalog = this.#catalog();
    const total = catalog.intents.length;
    const budget = Math.min(total, this.#settings.maximumSegmentsPerPass);
    const start = total ? this.#cursor % total : 0;
    const outcomes: ResourceStewardshipSegmentOutcome[] = [];
    for (let index = 0; index < budget; index += 1) {
      const slot = (start + index) % total;
      const outcome = await this.#recover(slot, catalog);
      outcomes.push(outcome);
      this.#cursor = (slot + 1) % total;
      if (outcome.reason === 'root-unavailable') {
        // An enabled root is a service-wide invariant: stop further effects in this pass.
        break;
      }
    }

    return deepFreezeRecord({ capacityReached: total >= this.#settings.maximumSegments, outcomes, segments: outcomes.length, truncated: outcomes.length < total });
  }

  /** Validate every independent anchor record and detect loss of any checkpoint observed by this handle. */
  #readAnchors(intent: ResourceStewardshipIntentRecord, directory: string, sequences: readonly number[]): readonly ResourceCheckpoint[] {
    const retained: ResourceCheckpoint[] = [intent.anchor.trusted];
    for (const sequence of sequences) {
      const record = decodeResourceStewardshipRecord(readResourceStewardshipRecord(join(directory, resourceStewardshipAnchorName(sequence))), 'segment-anchor');
      if (record.slot !== intent.slot || record.checkpoint.sequence !== sequence || record.intentSha256 !== intent.sha256 || record.descriptorSha256 !== this.#descriptor.sha256 || record.registryId !== intent.registryId || record.policySha256 !== intent.policySha256 || record.realm !== intent.realm || sequence >= this.#settings.policy.limits.maximumEvents) {
        throw new Error(`Anchor ${sequence} does not bind this segment`);
      }

      retained.push(record.checkpoint);
    }

    const current = new Map(retained.map(checkpoint => [checkpoint.sequence, checkpoint]));
    for (const known of this.#anchors.get(intent.slot)?.values() ?? []) {
      const checkpoint = current.get(known.sequence);
      if (!checkpoint || !sameCheckpoint(checkpoint, known)) {
        throw new Error('A previously retained anchor is missing or changed');
      }
    }

    return retained;
  }

  /** Publish a segment's directories, native genesis and ready record after its own intent won the slot. */
  async #readySegment(intent: ResourceStewardshipIntentRecord): Promise<Segment> {
    const name = resourceStewardshipSegmentName(intent.slot);
    let segment: Segment;
    try {
      resourceStewardshipFault('after-intent', name);
      this.#verifyService();
      const stored = decodeResourceStewardshipRecord(readResourceStewardshipRecord(join(this.#directories.anchor.path, resourceStewardshipIntentName(intent.slot))), 'segment-intent');
      if (stored.sha256 !== intent.sha256 || this.#intents.length !== intent.slot) {
        throw new Error('The published segment intent is not this handle\'s exact intent');
      }

      this.#intents.push(intent.sha256);
      const slotDirectory = createResourceStewardshipDirectory(this.#directories.anchor, name);
      const ledger = createResourceStewardshipDirectory(this.#directories.ledger, name);
      resourceStewardshipFault('after-directories', name);
      const registry = FileResourceRegistry.create(ledger.path, { at: intent.genesisAt, policy: this.#settings.policy, registryId: intent.registryId });
      if (!sameAnchor(registry.anchor(), intent.anchor)) {
        throw new Error('Native segment genesis does not match its recorded intent');
      }

      const ready = sealResourceStewardshipRecord<ResourceStewardshipReadyRecord>({
        anchorDirectoryToken: resourceStewardRootToken(slotDirectory),
        descriptorSha256: this.#descriptor.sha256,
        genesis: intent.anchor,
        intentSha256: intent.sha256,
        kind: 'segment-ready',
        ledgerDirectoryToken: resourceStewardRootToken(ledger),
        registryId: intent.registryId,
        schemaVersion: 1,
        slot: intent.slot
      });
      const readyText = encodeResourceStewardshipRecord(ready);
      resourceStewardshipFault('before-ready', name);
      const readyPath = join(slotDirectory.path, resourceStewardshipNames.ready);
      if (publishResourceStewardshipRecord(slotDirectory.path, resourceStewardshipNames.ready, readyText) !== 'published' || readResourceStewardshipRecord(readyPath).toString('utf8') !== readyText) {
        throw new Error('Segment ready record was not published exactly');
      }

      this.#anchors.set(intent.slot, new Map([[0, intent.anchor.trusted]]));
      segment = { anchorFailures: 0, intent, ledger, readyText, registry, slotDirectory, steward: null };
    } catch (error) {
      if (error instanceof ResourceStewardshipError) {
        throw error;
      }

      throw failure('history', `Segment ${name} was not made ready; it stays incomplete and is never adopted`, error);
    }

    segment.steward = (await FileResourceSteward.open(segment.registry, this.#stewardConfiguration(segment))).steward;
    return segment;
  }

  /** Reopen one known slot from its retained anchors and run the native W06 opening reconciliation and collection once. */
  async #recover(slot: number, catalog: Catalog): Promise<ResourceStewardshipSegmentOutcome> {
    const intent = catalog.intents[slot];
    let segment: Segment;
    try {
      segment = this.#segment(slot, intent, catalog);
    } catch (error) {
      return segmentOutcome(slot, intent.registryId, 'retained', error instanceof SegmentRefusal ? error.reason : 'history-invalid', []);
    }

    try {
      const opening = await FileResourceSteward.open(segment.registry, this.#stewardConfiguration(segment));
      return segmentOutcome(slot, intent.registryId, 'observed', segment.anchorFailures ? 'anchor-unavailable' : null, opening.passes);
    } catch (error) {
      const reason = error instanceof ResourceStewardError && error.reason === 'root-unavailable' ? 'root-unavailable' : 'history-invalid';
      return segmentOutcome(slot, intent.registryId, 'retained', reason, []);
    }
  }

  /**
   * Durably retain one candidate anchor in the slot's independent anchor directory before the steward continues. The
   * candidate must equal the captured handle's just-verified anchor; the record is immutable per sequence and an exact
   * existing record is idempotent. Any failure propagates so no dependent effect proceeds on an in-memory substitute.
   */
  #retain(segment: Segment, candidate: FileResourceRegistryAnchor): void {
    try {
      const { intent } = segment;
      const { sequence } = candidate.trusted;
      if (!sameAnchor(candidate, segment.registry.anchor()) || candidate.registryId !== intent.registryId || candidate.policySha256 !== intent.policySha256 || candidate.realm !== intent.realm || sequence > this.#settings.policy.limits.maximumEvents - 1) {
        throw new Error('Candidate anchor is not the captured registry handle\'s verified anchor');
      }

      this.#verifyService();
      this.#catalog();
      const retained = this.#verifySegment(segment);
      this.#verifyNativeAnchors(segment.ledger.path, retained.filter(checkpoint => !this.#anchors.get(intent.slot)?.has(checkpoint.sequence)));
      if (sequence === 0) {
        if (!sameCheckpoint(candidate.trusted, intent.anchor.trusted)) {
          throw new Error('Sequence-zero anchor differs from the recorded genesis');
        }

        return;
      }

      const record = sealResourceStewardshipRecord<ResourceStewardshipAnchorRecord>({
        checkpoint: { sequence, sha256: candidate.trusted.sha256 },
        descriptorSha256: this.#descriptor.sha256,
        intentSha256: intent.sha256,
        kind: 'segment-anchor',
        policySha256: intent.policySha256,
        realm: intent.realm,
        registryId: intent.registryId,
        schemaVersion: 1,
        slot: intent.slot
      });
      const text = encodeResourceStewardshipRecord(record);
      const name = resourceStewardshipAnchorName(sequence);
      resourceStewardshipFault('before-anchor', name);
      publishResourceStewardshipRecord(segment.slotDirectory.path, name, text);
      if (readResourceStewardshipRecord(join(segment.slotDirectory.path, name)).toString('utf8') !== text) {
        throw new Error('A different anchor record already holds this sequence');
      }

      resourceStewardshipFault('after-anchor', name);
      const known = new Map(retained.map(checkpoint => [checkpoint.sequence, checkpoint]));
      known.set(sequence, Object.freeze({ sequence, sha256: candidate.trusted.sha256 }));
      this.#anchors.set(intent.slot, known);
    } catch (error) {
      segment.anchorFailures += 1;
      throw failure('anchor', 'Registry anchor was not durably retained in the independent anchor store', error);
    }
  }

  /**
   * One scope for either writer contract: validate and snapshot the request before queueing and rotation, then run it
   * through the allocation segment's native steward under this handle's bounded queue. The writer must not re-enter.
   */
  async #scope<T>(request: ResourceScratchRequest, writer: (scratch: ResourceScratch) => Promise<T> | T, lifetime: 'confirmed' | 'unconfirmed'): Promise<ResourceScratchSettlement<T>> {
    if (typeof writer !== 'function') {
      throw failure('configuration', 'A scratch writer callback is required');
    }

    const fields = closedMembers(request, ['assignmentId', 'category', 'ownerId', 'projectId', 'purpose', 'retention', 'runId'], 'scratch request');
    const placement = typeof fields.category === 'string' ? resolveResourcePlacement(this.#settings.policy, fields.category as ResourceScratchRequest['category'], 'scratch-admission') : null;
    if (fields.retention !== 'disposable' || typeof fields.ownerId !== 'string' || typeof fields.purpose !== 'string' || placement?.status !== 'placed' || !this.#settings.allowedRootIds.includes(placement.rootId)) {
      throw failure('configuration', 'Managed scratch requires a known owner and purpose, the disposable class and a category assigned to an enabled root');
    }

    let admitted: ResourceScratchRequest;
    try {
      admitted = Object.freeze({
        assignmentId: nullableIdentifier(fields.assignmentId, 'assignment ID'),
        category: placement.category,
        ownerId: identifier(fields.ownerId, 'owner ID'),
        projectId: nullableIdentifier(fields.projectId, 'project ID'),
        purpose: text(fields.purpose, 'resource purpose'),
        retention: 'disposable',
        runId: nullableIdentifier(fields.runId, 'run ID')
      });
    } catch (error) {
      throw failure('configuration', 'Invalid scratch ownership facts', error);
    }

    return this.#exclusive(async () => {
      const segment = await this.#allocationSegment();
      const hosted = (scratch: ResourceScratch): Promise<T> | T => hostCallback.run(this, () => writer(scratch));
      return lifetime === 'confirmed' ? segment.steward!.withScratch(admitted, hosted) : segment.steward!.withUnconfirmedScratch(admitted, hosted);
    });
  }

  /** Verify the native chain from the highest independent anchor and check every retained checkpoint. */
  #segment(slot: number, intent: ResourceStewardshipIntentRecord, catalog: Catalog): Segment {
    const inspected = this.#inspectSegment(slot, intent, catalog);
    const { ledger, slotDirectory } = inspected;
    let registry: FileResourceRegistry;
    try {
      const retained = this.#readAnchors(intent, slotDirectory.path, inspected.anchors);
      registry = FileResourceRegistry.open(ledger.path, { ...intent.anchor, trusted: retained.at(-1)! });
      this.#verifyNativeAnchors(ledger.path, retained);

      this.#anchors.set(slot, new Map(retained.map(checkpoint => [checkpoint.sequence, checkpoint])));
    } catch (error) {
      throw new SegmentRefusal('history-invalid', 'Segment history does not verify against its retained anchors', error);
    }

    return { anchorFailures: 0, intent, ledger, readyText: inspected.readyText, registry, slotDirectory, steward: null };
  }

  #stewardConfiguration(segment: Segment): FileResourceStewardConfiguration {
    return {
      allowedRootIds: [...this.#settings.allowedRootIds],
      limits: { ...this.#settings.limits },
      reclamation: this.#settings.reclamation,
      retainAnchor: anchor => this.#retain(segment, anchor)
    };
  }

  /** Match independently retained checkpoints to the already verified native chain, without replaying it again. */
  #verifyNativeAnchors(directory: string, checkpoints: readonly ResourceCheckpoint[]): void {
    for (const checkpoint of checkpoints) {
      const event = JSON.parse(readResourceRegistryFile(join(directory, resourceRegistryRecordName(checkpoint.sequence)), this.#settings.policy.limits.maximumEventBytes + 1).toString('utf8')) as Record<string, unknown>;
      if (event.sequence !== checkpoint.sequence || event.sha256 !== checkpoint.sha256) {
        throw new Error(`Retained anchor ${checkpoint.sequence} is not in the verified native chain`);
      }
    }
  }

  /** Revalidate one bound segment: directory identities, exact intent and ready bytes and the highest known anchor. */
  #verifySegment(segment: Segment): readonly ResourceCheckpoint[] {
    try {
      const name = resourceStewardshipSegmentName(segment.intent.slot);
      const slotDirectory = observeResourceStewardshipDirectory(join(this.#directories.anchor.path, name));
      const ledger = observeResourceStewardshipDirectory(join(this.#directories.ledger.path, name));
      const intentText = readResourceStewardshipRecord(join(this.#directories.anchor.path, resourceStewardshipIntentName(segment.intent.slot))).toString('utf8');
      const readyText = readResourceStewardshipRecord(join(slotDirectory.path, resourceStewardshipNames.ready)).toString('utf8');
      if (!sameDirectory(slotDirectory, segment.slotDirectory) || slotDirectory.birthtimeNs !== segment.slotDirectory.birthtimeNs || !sameDirectory(ledger, segment.ledger) || ledger.birthtimeNs !== segment.ledger.birthtimeNs || intentText !== encodeResourceStewardshipRecord(segment.intent) || readyText !== segment.readyText) {
        throw new Error('Segment directories, intent or ready record changed');
      }

      const listing = listResourceStewardshipSlotDirectory(slotDirectory.path, this.#settings.policy.limits.maximumEvents);
      return this.#readAnchors(segment.intent, slotDirectory.path, listing.anchors);
    } catch (error) {
      throw failure('history', 'A bound segment changed; its effects are refused', error);
    }
  }

  /** Revalidate service-wide invariants: metadata directory identities, exact descriptor bytes and enabled roots. */
  #verifyService(): void {
    const { anchor, ledger, roots } = this.#directories;
    try {
      const currentAnchor = observeResourceStewardshipDirectory(anchor.path);
      const currentLedger = observeResourceStewardshipDirectory(ledger.path);
      const text = readResourceStewardshipRecord(join(anchor.path, resourceStewardshipNames.descriptor)).toString('utf8');
      if (resourceStewardRootToken(currentAnchor) !== resourceStewardRootToken(anchor) || resourceStewardRootToken(currentLedger) !== resourceStewardRootToken(ledger) || text !== this.#descriptorText) {
        throw new Error('Stewardship metadata directories or descriptor changed');
      }
    } catch (error) {
      throw failure('history', 'Stewardship metadata is not intact; effects are refused', error);
    }

    for (const [rootId, root] of roots) {
      let current: ResourceStewardDirectory;
      try {
        current = observeResourceStewardRoot(root.path);
      } catch (error) {
        throw failure('root-unavailable', `Resource root ${rootId} is unavailable`, error);
      }

      if (resourceStewardRootToken(current) !== resourceStewardRootToken(root)) {
        throw failure('root-unavailable', `Resource root ${rootId} changed identity`);
      }
    }
  }

  private constructor(settings: Settings, directories: ServiceDirectories, descriptor: ResourceStewardshipDescriptorRecord, descriptorText: string) {
    this.#descriptor = descriptor;
    this.#descriptorText = descriptorText;
    this.#directories = directories;
    this.#settings = settings;
  }

  /**
   * Explicitly create a new service in two existing, empty, dedicated metadata directories. The configuration and every
   * root are validated before the immutable descriptor is published without replacement; exactly one creator wins.
   * Returns an empty recovery pass. No segment exists until the first `withScratch`.
   */
  static async create(configuration: FileResourceStewardshipConfiguration): Promise<FileResourceStewardshipOpening> {
    const settings = settingsOf(configuration);
    const directories = observeService(settings);
    if (!emptyResourceStewardshipDirectory(directories.anchor.path) || !emptyResourceStewardshipDirectory(directories.ledger.path)) {
      throw failure('configuration', 'Stewardship creation requires empty dedicated metadata directories; existing state is never adopted');
    }

    const descriptor = sealResourceStewardshipRecord<ResourceStewardshipDescriptorRecord>(descriptorBody(settings, directories, now()));
    const text = encodeResourceStewardshipRecord(descriptor);
    let published: string;
    try {
      published = publishResourceStewardshipRecord(directories.anchor.path, resourceStewardshipNames.descriptor, text);
    } catch (error) {
      throw failure('history', 'Stewardship descriptor publication is ambiguous; inspect before retrying', error);
    }

    if (published !== 'published') {
      throw failure('contended', 'Another host created this stewardship service concurrently');
    }

    const stewardship = new FileResourceStewardship(settings, directories, descriptor, text);
    stewardship.#verifyService();
    return Object.freeze({ recovery: emptyPass, stewardship });
  }

  /**
   * Open an existing service with its exact explicit configuration. The descriptor must exist and match the normalized
   * configuration, directory identities and root identities; nothing is created on absence, corruption or change. Then
   * one bounded recovery pass reconciles and collects known segments through the native steward.
   */
  static async open(configuration: FileResourceStewardshipConfiguration): Promise<FileResourceStewardshipOpening> {
    const settings = settingsOf(configuration);
    const directories = observeService(settings);
    let text: string;
    let stored: ResourceStewardshipDescriptorRecord;
    try {
      const bytes = readResourceStewardshipRecord(join(directories.anchor.path, resourceStewardshipNames.descriptor));
      text = bytes.toString('utf8');
      stored = decodeResourceStewardshipRecord(bytes, 'stewardship-descriptor');
    } catch (error) {
      throw failure('history', 'No intact stewardship descriptor exists; services are never created implicitly', error);
    }

    const expected = sealResourceStewardshipRecord<ResourceStewardshipDescriptorRecord>(descriptorBody(settings, directories, stored.createdAt));
    if (stored.anchorDirectory.token !== expected.anchorDirectory.token || stored.ledgerDirectory.token !== expected.ledgerDirectory.token) {
      throw failure('history', 'A stewardship metadata directory was replaced');
    }

    if (stored.roots.some((root, index) => root.rootId === expected.roots[index]?.rootId && root.token !== expected.roots[index].token)) {
      throw failure('root-unavailable', 'An enabled resource root changed identity since the service was created');
    }

    if (stored.sha256 !== expected.sha256) {
      throw failure('configuration', 'The configuration does not match the stewardship descriptor; policy and permission are never widened implicitly');
    }

    const stewardship = new FileResourceStewardship(settings, directories, stored, text);
    const recovery = await stewardship.#exclusive(() => stewardship.#pass());
    return Object.freeze({ recovery, stewardship });
  }

  /** Run one bounded recovery and collection pass over known segments now, for a host lifecycle trigger. */
  async collect(): Promise<ResourceStewardshipPass> {
    return this.#exclusive(() => this.#pass());
  }

  /** Bounded read-only view of trusted metadata. Never opens a native steward, writes or inventories resources. */
  inspect(): ResourceStewardshipInspection {
    this.#verifyService();
    const catalog = this.#catalog();
    const segments = catalog.intents.map((intent, slot) => {
      let status: 'incomplete' | 'ready' | 'unavailable' = 'ready';
      let trusted: ResourceCheckpoint | null = null;
      try {
        const inspected = this.#inspectSegment(slot, intent, catalog);
        trusted = this.#readAnchors(intent, inspected.slotDirectory.path, inspected.anchors).at(-1)!;
      } catch (error) {
        status = error instanceof SegmentRefusal && error.reason === 'incomplete' ? 'incomplete' : 'unavailable';
        trusted = null;
      }

      return { registryId: intent.registryId, slot, status, trusted };
    });
    return deepFreezeRecord({
      activeRegistryId: this.#active?.intent.registryId ?? null,
      capacityReached: catalog.intents.length >= this.#settings.maximumSegments,
      maximumSegments: this.#settings.maximumSegments,
      segments,
      serviceId: this.#settings.serviceId
    });
  }

  /**
   * Run one trusted cooperating writer in managed scratch through the native W06 steward of this handle's own segment.
   * The request and writer are validated before dispatch. A new segment is created lazily, and again when the current
   * one cannot hold another worst-case scope (after a bounded recovery pass). Refusals before dispatch create no
   * resource bytes and are never retried; the actual W06 settlement is returned unchanged. The writer must not call
   * this handle; such a call is refused instead of deadlocking.
   */
  async withScratch<T>(request: ResourceScratchRequest, writer: (scratch: ResourceScratch) => Promise<T> | T): Promise<ResourceScratchSettlement<T>> {
    return this.#scope(request, writer, 'confirmed');
  }

  /**
   * Run one trusted host writer whose lifetime cannot be confirmed, such as a direct child process whose descendants may
   * outlive it, through the native W06 `withUnconfirmedScratch` of this handle's own segment. Validation, the request
   * snapshot, queueing, rotation, capacity, anchors and reentry refusal are exactly those of `withScratch`. The writer
   * runs once and its result is preserved; the scope is then durably `writer-ambiguous` and is never collected by
   * opening, `collect` or rotation. Refusals before dispatch create no resource bytes and are never retried.
   */
  async withUnconfirmedScratch<T>(request: ResourceScratchRequest, writer: (scratch: ResourceScratch) => Promise<T> | T): Promise<ResourceScratchSettlement<T>> {
    return this.#scope(request, writer, 'unconfirmed');
  }
}

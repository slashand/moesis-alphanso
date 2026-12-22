import { createHash } from 'node:crypto';
import type { ResourceCheckpoint } from './domains/resources/index.js';
import type { FileResourceRegistryAnchor } from './resource-registry.js';
import type { FileResourceStewardLimits } from './resource-steward.js';

/** Immutable per-sequence anchor retained in a slot's independent anchor directory. Sequence zero lives in intent/ready. */
export type ResourceStewardshipAnchorRecord = Readonly<{
  checkpoint: ResourceCheckpoint;
  descriptorSha256: string;
  intentSha256: string;
  kind: 'segment-anchor';
  policySha256: string;
  realm: string;
  registryId: string;
  schemaVersion: 1;
  sha256: string;
  slot: number;
}>;

/**
 * Immutable service descriptor `stewardship.json`. It fixes the service ID, normalized policy digest, canonical metadata
 * directories and identity tokens, enabled roots and their tokens, service limits and reclamation authorization.
 */
export type ResourceStewardshipDescriptorRecord = Readonly<{
  allowedRootIds: readonly string[];
  anchorDirectory: ResourceStewardshipDirectoryBinding;
  createdAt: string;
  kind: 'stewardship-descriptor';
  ledgerDirectory: ResourceStewardshipDirectoryBinding;
  limits: FileResourceStewardLimits;
  maximumScratchPerSegment: number;
  maximumSegments: number;
  maximumSegmentsPerPass: number;
  policySha256: string;
  realm: string;
  reclamation: 'authorized' | 'disabled';
  roots: readonly ResourceStewardshipRootBinding[];
  schemaVersion: 1;
  serviceId: string;
  sha256: string;
}>;

/** Canonical path of an owner-selected metadata directory and its `device:inode:birthtimeNs` identity token. */
export type ResourceStewardshipDirectoryBinding = Readonly<{
  path: string;
  token: string;
}>;

/**
 * Immutable segment intent `segment-NNNNNN.json`, recorded before either segment directory exists. It binds the
 * descriptor, slot, prior intent, generated registry ID, exact genesis time and the expected sequence-zero anchor.
 */
export type ResourceStewardshipIntentRecord = Readonly<{
  anchor: FileResourceRegistryAnchor;
  descriptorSha256: string;
  genesisAt: string;
  kind: 'segment-intent';
  policySha256: string;
  previousIntentSha256: string | null;
  realm: string;
  registryId: string;
  schemaVersion: 1;
  sha256: string;
  slot: number;
}>;

/** Immutable `ready.json` in a slot anchor directory: both segment directory identities and the verified genesis anchor. */
export type ResourceStewardshipReadyRecord = Readonly<{
  anchorDirectoryToken: string;
  descriptorSha256: string;
  genesis: FileResourceRegistryAnchor;
  intentSha256: string;
  kind: 'segment-ready';
  ledgerDirectoryToken: string;
  registryId: string;
  schemaVersion: 1;
  sha256: string;
  slot: number;
}>;

export type ResourceStewardshipRecord = ResourceStewardshipAnchorRecord | ResourceStewardshipDescriptorRecord | ResourceStewardshipIntentRecord | ResourceStewardshipReadyRecord;

export type ResourceStewardshipRecordKind = ResourceStewardshipRecord['kind'];

/** One enabled root and the identity token observed when the service was created. */
export type ResourceStewardshipRootBinding = Readonly<{
  rootId: string;
  token: string;
}>;

type Unsealed<T> = T extends unknown ? Omit<T, 'sha256'> : never;

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const encodingBounds = Object.freeze({ maximumArray: 32, maximumDepth: 4, maximumMembers: 32 });
const identifierPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const maximumPathLength = 1024;
const sha256Pattern = /^[0-9a-f]{64}$/;
const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const tokenPattern = /^\d{1,40}:\d{1,40}:\d{1,40}$/;

function anchorOf(value: unknown, label: string): FileResourceRegistryAnchor {
  const data = closed(value, ['policySha256', 'realm', 'registryId', 'trusted'], label);
  return {
    policySha256: digestText(data.policySha256, label),
    realm: identifierText(data.realm, label),
    registryId: identifierText(data.registryId, label),
    trusted: checkpointOf(data.trusted, label)
  };
}

/**
 * The W05 canonical convention restricted to closed stewardship record shapes: members sorted by UTF-16 code unit, no
 * whitespace, safe integers, strings, booleans and null only. Depth, members and array length are bounded.
 */
function canonical(value: unknown, depth: number): string {
  if (depth > encodingBounds.maximumDepth) {
    throw new TypeError('Resource stewardship record nests too deeply');
  }

  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }

  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || Object.is(value, -0)) {
      throw new TypeError('Resource stewardship records permit only safe integers');
    }

    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    if (value.length > encodingBounds.maximumArray) {
      throw new RangeError('Resource stewardship record array exceeds its bound');
    }

    return `[${value.map(member => canonical(member, depth + 1)).join(',')}]`;
  }

  if (typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    const keys = Object.keys(value as Record<string, unknown>).sort(compareText);
    if (keys.length > encodingBounds.maximumMembers) {
      throw new RangeError('Resource stewardship record has too many members');
    }

    return `{${keys.map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key], depth + 1)}`).join(',')}}`;
  }

  throw new TypeError('Unsupported resource stewardship record data');
}

function checkpointOf(value: unknown, label: string): ResourceCheckpoint {
  const data = closed(value, ['sequence', 'sha256'], label);
  return { sequence: count(data.sequence, 0, label), sha256: digestText(data.sha256, label) };
}

/** A plain object with exactly the listed own enumerable data members; accessors and extra members are refused. */
function closed(value: unknown, members: readonly string[], label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new TypeError(`Invalid ${label}`);
  }

  const keys = Reflect.ownKeys(value);
  const plain = keys.every(key => {
    const descriptor = typeof key === 'string' ? Object.getOwnPropertyDescriptor(value, key) : undefined;
    return descriptor !== undefined && Object.hasOwn(descriptor, 'value') && descriptor.enumerable === true && members.includes(key as string);
  });
  if (!plain || keys.length !== members.length) {
    throw new TypeError(`Invalid ${label} members`);
  }

  return value as Record<string, unknown>;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function count(value: unknown, minimum: number, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || Object.is(value, -0) || value < minimum) {
    throw new TypeError(`Invalid ${label} integer`);
  }

  return value;
}

function descriptorOf(data: Record<string, unknown>): Unsealed<ResourceStewardshipDescriptorRecord> {
  const limits = closed(data.limits, ['maximumDepth', 'maximumEntries', 'maximumLogicalBytes', 'maximumResourcesPerPass'], 'stewardship limits');
  const allowedRootIds = listOf(data.allowedRootIds, 'allowed root IDs').map(rootId => identifierText(rootId, 'allowed root ID'));
  const roots = listOf(data.roots, 'root bindings').map(root => {
    const binding = closed(root, ['rootId', 'token'], 'root binding');
    return { rootId: identifierText(binding.rootId, 'root binding'), token: tokenText(binding.token, 'root binding') };
  });
  if (!allowedRootIds.length || !sortedDistinct(allowedRootIds) || !sortedDistinct(roots.map(root => root.rootId)) || roots.map(root => root.rootId).join('\n') !== allowedRootIds.join('\n')) {
    throw new TypeError('Stewardship roots must be the sorted distinct enabled root IDs');
  }

  return {
    allowedRootIds,
    anchorDirectory: directoryOf(data.anchorDirectory, 'anchor directory'),
    createdAt: timestampText(data.createdAt, 'stewardship creation time'),
    kind: 'stewardship-descriptor',
    ledgerDirectory: directoryOf(data.ledgerDirectory, 'ledger directory'),
    limits: {
      maximumDepth: count(limits.maximumDepth, 1, 'maximum depth'),
      maximumEntries: count(limits.maximumEntries, 1, 'maximum entries'),
      maximumLogicalBytes: count(limits.maximumLogicalBytes, 1, 'maximum logical bytes'),
      maximumResourcesPerPass: count(limits.maximumResourcesPerPass, 1, 'maximum resources per pass')
    },
    maximumScratchPerSegment: count(data.maximumScratchPerSegment, 1, 'maximum scratch per segment'),
    maximumSegments: count(data.maximumSegments, 1, 'maximum segments'),
    maximumSegmentsPerPass: count(data.maximumSegmentsPerPass, 1, 'maximum segments per pass'),
    policySha256: digestText(data.policySha256, 'policy digest'),
    realm: identifierText(data.realm, 'realm'),
    reclamation: data.reclamation === 'authorized' || data.reclamation === 'disabled' ? data.reclamation : invalid('reclamation permission'),
    roots,
    schemaVersion: 1,
    serviceId: identifierText(data.serviceId, 'service ID')
  };
}

function digest(body: unknown): string {
  return createHash('sha256').update(canonical(body, 0), 'utf8').digest('hex');
}

function digestText(value: unknown, label: string): string {
  return typeof value === 'string' && sha256Pattern.test(value) ? value : invalid(`${label} digest`);
}

function directoryOf(value: unknown, label: string): ResourceStewardshipDirectoryBinding {
  const data = closed(value, ['path', 'token'], label);
  if (typeof data.path !== 'string' || !data.path.length || data.path.length > maximumPathLength || /[\p{Cc}\p{Cf}]/u.test(data.path)) {
    throw new TypeError(`Invalid ${label} path`);
  }

  return { path: data.path, token: tokenText(data.token, label) };
}

function identifierText(value: unknown, label: string): string {
  return typeof value === 'string' && identifierPattern.test(value) ? value : invalid(label);
}

function intentOf(data: Record<string, unknown>): Unsealed<ResourceStewardshipIntentRecord> {
  const anchor = anchorOf(data.anchor, 'segment genesis anchor');
  const previous = data.previousIntentSha256 === null ? null : digestText(data.previousIntentSha256, 'previous intent');
  const slot = count(data.slot, 0, 'segment slot');
  const record = {
    anchor,
    descriptorSha256: digestText(data.descriptorSha256, 'descriptor'),
    genesisAt: timestampText(data.genesisAt, 'segment genesis time'),
    kind: 'segment-intent' as const,
    policySha256: digestText(data.policySha256, 'policy'),
    previousIntentSha256: previous,
    realm: identifierText(data.realm, 'realm'),
    registryId: identifierText(data.registryId, 'registry ID'),
    schemaVersion: 1 as const,
    slot
  };
  if (anchor.trusted.sequence !== 0 || anchor.registryId !== record.registryId || anchor.policySha256 !== record.policySha256 || anchor.realm !== record.realm || (slot === 0) !== (previous === null)) {
    throw new TypeError('Segment intent does not bind its own genesis, slot and prior intent');
  }

  return record;
}

function invalid(label: string): never {
  throw new TypeError(`Invalid ${label}`);
}

function listOf(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > encodingBounds.maximumArray || Reflect.ownKeys(value).length !== value.length + 1) {
    throw new TypeError(`Invalid ${label}`);
  }

  for (let index = 0; index < value.length; index += 1) {
    const member = Object.getOwnPropertyDescriptor(value, String(index));
    if (!member || !Object.hasOwn(member, 'value') || !member.enumerable) {
      throw new TypeError(`Invalid ${label} member`);
    }
  }

  return value;
}

function readyOf(data: Record<string, unknown>): Unsealed<ResourceStewardshipReadyRecord> {
  const genesis = anchorOf(data.genesis, 'ready genesis anchor');
  const record = {
    anchorDirectoryToken: tokenText(data.anchorDirectoryToken, 'slot anchor directory'),
    descriptorSha256: digestText(data.descriptorSha256, 'descriptor'),
    genesis,
    intentSha256: digestText(data.intentSha256, 'intent'),
    kind: 'segment-ready' as const,
    ledgerDirectoryToken: tokenText(data.ledgerDirectoryToken, 'segment ledger directory'),
    registryId: identifierText(data.registryId, 'registry ID'),
    schemaVersion: 1 as const,
    slot: count(data.slot, 0, 'segment slot')
  };
  if (genesis.trusted.sequence !== 0 || genesis.registryId !== record.registryId) {
    throw new TypeError('Ready record does not bind its segment genesis');
  }

  return record;
}

function sortedDistinct(values: readonly string[]): boolean {
  return values.every((value, index) => index === 0 || compareText(values[index - 1], value) < 0);
}

function timestampText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !timestampPattern.test(value) || !Number.isFinite(Date.parse(value)) || new Date(Date.parse(value)).toISOString() !== value) {
    throw new TypeError(`Invalid ${label}`);
  }

  return value;
}

function tokenText(value: unknown, label: string): string {
  return typeof value === 'string' && tokenPattern.test(value) ? value : invalid(`${label} identity token`);
}

function unsealed(value: unknown): Unsealed<ResourceStewardshipRecord> {
  const kind = value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.getOwnPropertyDescriptor(value, 'kind')?.value : undefined;
  if (kind === 'segment-anchor') {
    const data = closed(value, ['checkpoint', 'descriptorSha256', 'intentSha256', 'kind', 'policySha256', 'realm', 'registryId', 'schemaVersion', 'sha256', 'slot'], 'segment anchor record');
    return {
      checkpoint: checkpointOf(data.checkpoint, 'segment anchor checkpoint'),
      descriptorSha256: digestText(data.descriptorSha256, 'descriptor'),
      intentSha256: digestText(data.intentSha256, 'intent'),
      kind,
      policySha256: digestText(data.policySha256, 'policy'),
      realm: identifierText(data.realm, 'realm'),
      registryId: identifierText(data.registryId, 'registry ID'),
      schemaVersion: data.schemaVersion === 1 ? 1 : invalid('schema version'),
      slot: count(data.slot, 0, 'segment slot')
    };
  }

  if (kind === 'segment-intent' || kind === 'segment-ready' || kind === 'stewardship-descriptor') {
    const members = kind === 'segment-intent' ? ['anchor', 'descriptorSha256', 'genesisAt', 'kind', 'policySha256', 'previousIntentSha256', 'realm', 'registryId', 'schemaVersion', 'sha256', 'slot'] : kind === 'segment-ready' ? ['anchorDirectoryToken', 'descriptorSha256', 'genesis', 'intentSha256', 'kind', 'ledgerDirectoryToken', 'registryId', 'schemaVersion', 'sha256', 'slot'] : ['allowedRootIds', 'anchorDirectory', 'createdAt', 'kind', 'ledgerDirectory', 'limits', 'maximumScratchPerSegment', 'maximumSegments', 'maximumSegmentsPerPass', 'policySha256', 'realm', 'reclamation', 'roots', 'schemaVersion', 'serviceId', 'sha256'];
    const data = closed(value, members, `${kind} record`);
    if (data.schemaVersion !== 1) {
      throw new TypeError('Unsupported resource stewardship record schema');
    }

    return kind === 'segment-intent' ? intentOf(data) : kind === 'segment-ready' ? readyOf(data) : descriptorOf(data);
  }

  throw new TypeError('Unknown resource stewardship record kind');
}

/** Fixed record names. Slot and sequence names are derived only from validated integers. */
export const resourceStewardshipNames = Object.freeze({
  descriptor: 'stewardship.json',
  ready: 'ready.json'
});

/** Maximum UTF-8 bytes of one descriptor, intent, ready or anchor record including its LF terminator. */
export const resourceStewardshipRecordBound = 64 * 1024;

/**
 * Decode one stored record: strict UTF-8, one LF terminator, a closed versioned shape of the expected kind, exactly the
 * canonical encoding and a SHA-256 covering every member except `sha256`. Any difference throws; nothing is repaired.
 */
export function decodeResourceStewardshipRecord<K extends ResourceStewardshipRecordKind>(bytes: Uint8Array, kind: K): Extract<ResourceStewardshipRecord, {
  kind: K;
}> {
  if (bytes.length > resourceStewardshipRecordBound) {
    throw new RangeError('Resource stewardship record exceeds its bound');
  }

  let text: string;
  let value: unknown;
  try {
    text = decoder.decode(bytes);
    value = JSON.parse(text);
  } catch (error) {
    throw new TypeError('Resource stewardship record is not valid UTF-8 JSON', { cause: error });
  }

  const body = unsealed(value);
  const recorded = (value as Record<string, unknown>).sha256;
  if (body.kind !== kind || recorded !== digest(body)) {
    throw new TypeError(`Resource stewardship record is not an intact ${kind} record`);
  }

  const record = { ...body, sha256: recorded } as unknown as Extract<ResourceStewardshipRecord, {
    kind: K;
  }>;
  if (encodeResourceStewardshipRecord(record) !== text) {
    throw new TypeError('Resource stewardship record is not canonically encoded');
  }

  return deepFreezeRecord(record);
}

/** Recursively freeze plain record data. */
export function deepFreezeRecord<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const member of Object.values(value as Record<string, unknown>)) {
      deepFreezeRecord(member);
    }

    Object.freeze(value);
  }

  return value;
}

/** Canonical stored text of a sealed record plus LF, refused above the record bound. */
export function encodeResourceStewardshipRecord(record: ResourceStewardshipRecord): string {
  const text = `${canonical(record, 0)}\n`;
  if (Buffer.byteLength(text, 'utf8') > resourceStewardshipRecordBound) {
    throw new RangeError('Resource stewardship record exceeds its bound');
  }

  return text;
}

/** `anchor-NNNNNNNNNNNN.json` for a validated nonzero registry sequence. */
export function resourceStewardshipAnchorName(sequence: number): string {
  return `anchor-${String(count(sequence, 1, 'anchor sequence')).padStart(12, '0')}.json`;
}

/** Parse an anchor record name; `null` for any other name. */
export function resourceStewardshipAnchorSequence(name: string): number | null {
  const match = /^anchor-(\d{12})\.json$/.exec(name);
  return match && Number(match[1]) > 0 ? Number(match[1]) : null;
}

/** Portable identifier syntax shared with the resources domain: service, root and registry IDs. */
export function resourceStewardshipIdentifier(value: unknown): value is string {
  return typeof value === 'string' && identifierPattern.test(value);
}

/** `segment-NNNNNN.json` intent name for a validated slot. */
export function resourceStewardshipIntentName(slot: number): string {
  return `${resourceStewardshipSegmentName(slot)}.json`;
}

/** `segment-NNNNNN` directory name for a validated slot. */
export function resourceStewardshipSegmentName(slot: number): string {
  return `segment-${String(count(slot, 0, 'segment slot')).padStart(6, '0')}`;
}

/** Parse a segment directory or intent name; `null` for any other name. */
export function resourceStewardshipSlot(name: string): Readonly<{
  kind: 'directory' | 'intent';
  slot: number;
}> | null {
  const match = /^segment-(\d{6})(\.json)?$/.exec(name);
  const kind: 'directory' | 'intent' = match?.[2] ? 'intent' : 'directory';
  return match ? Object.freeze({ kind, slot: Number(match[1]) }) : null;
}

/** Seal a record body: append the SHA-256 of its canonical encoding and freeze the result. */
export function sealResourceStewardshipRecord<T extends ResourceStewardshipRecord>(body: Unsealed<T>): T {
  const sealed = { ...body, sha256: digest(body) } as unknown as T;
  encodeResourceStewardshipRecord(sealed);
  return deepFreezeRecord(sealed);
}

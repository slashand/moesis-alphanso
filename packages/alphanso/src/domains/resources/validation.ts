import { createHash } from 'node:crypto';
import type { ResourceCheckpoint, ResourceIdentity, ResourceStorageDialect } from './contracts.js';
import { resourceBounds } from './contracts.js';

const forbiddenCharacters = /[\p{Cc}\p{Cf}\p{Cs}<>:"/\\|?*]/u;
const identifierPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const reservedDeviceName = /^(?:aux|clock\$|com[0-9¹²³]|con|conin\$|conout\$|lpt[0-9¹²³]|nul|prn)(?:\..*)?$/i;
const sha256Pattern = /^[0-9a-f]{64}$/;
const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const tokenPattern = /^[\x21-\x7e]+$/;

/** True when `value` is a safe, unambiguous path segment on both Windows and POSIX. */
function portableSegment(segment: string): boolean {
  return segment.length > 0 && segment !== '.' && segment !== '..' && !forbiddenCharacters.test(segment) && !/[ .]$/.test(segment) && !reservedDeviceName.test(segment);
}

/** Text that is NFC, well formed and free of controls and invisible format characters. */
function wellFormedText(value: unknown): value is string {
  return typeof value === 'string' && value === value.normalize('NFC') && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
}

/**
 * Validate an owner-selected absolute root in an explicit dialect. Windows roots are `X:\segment[\segment...]`; POSIX roots
 * are `/segment[/segment...]`. Volume roots, device (`\\?\`, `\\.\`) and UNC paths, drive-relative paths, traversal,
 * empty segments, trailing separators, separator aliases, reserved device names, trailing dot/space, controls and NUL
 * are refused. Every segment must be portable to both dialects. The executing machine's dialect is never consulted.
 */
export function absoluteRootPath(value: unknown, dialect: ResourceStorageDialect): string {
  if (!wellFormedText(value) || utf8Length(value) > resourceBounds.maximumPathBytes) {
    throw new TypeError('Invalid resource root path');
  }

  const windows = dialect === 'windows';
  const prefix = windows ? /^[A-Za-z]:\\/ : /^\//;
  if (!prefix.test(value)) {
    throw new TypeError('Resource root must be an absolute path in the policy dialect');
  }

  const segments = value.slice(windows ? 3 : 1).split(windows ? '\\' : '/');
  if (segments.length > resourceBounds.maximumPathSegments || !segments.every(portableSegment)) {
    throw new TypeError('Resource root path has an unsafe, empty or reserved segment');
  }

  return value;
}

/** Validate a boolean member. */
export function booleanValue(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') {
    throw new TypeError(`Invalid ${label}`);
  }

  return value;
}

/**
 * Canonical encoding: JSON with object members sorted by UTF-16 code unit order, arrays in order, no whitespace and only
 * safe integers, strings, booleans and null. Input member order therefore never changes an encoding or digest.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }

  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || Object.is(value, -0)) {
      throw new TypeError('Canonical resource data permits only safe integers');
    }

    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }

  if (typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    const record = value as Record<string, unknown>;
    const members = Object.keys(record).sort(compareText).map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
    return `{${members.join(',')}}`;
  }

  throw new TypeError('Unsupported canonical resource data');
}

/** Validate a checkpoint `{ sequence, sha256 }`. */
export function checkpoint(value: unknown, label = 'resource checkpoint'): ResourceCheckpoint {
  const data = closedRecord(value, ['sequence', 'sha256'], label);
  return Object.freeze({ sequence: integer(data.sequence, 0, resourceBounds.maximumEvents - 1, label), sha256: sha256(data.sha256, label) });
}

/**
 * A plain object (Object or null prototype) with exactly the listed own data members in any order.
 * Accessors, symbols, inherited members and missing or extra members are refused without reading values.
 */
export function closedRecord(value: unknown, fields: readonly string[], label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new TypeError(`Invalid ${label}`);
  }

  const keys = Reflect.ownKeys(value);
  if (keys.length !== fields.length || keys.some(key => typeof key !== 'string' || !fields.includes(key) || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!, 'value') || !Object.getOwnPropertyDescriptor(value, key)!.enumerable)) {
    throw new TypeError(`Invalid ${label} fields`);
  }

  return value as Record<string, unknown>;
}

/** Ordinal comparison by UTF-16 code units. */
export function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Recursively freeze plain data and return it. */
export function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const member of Object.values(value as Record<string, unknown>)) {
      deepFreeze(member);
    }

    Object.freeze(value);
  }

  return value;
}

/** SHA-256 of the canonical encoding. */
export function digestOf(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

/** Validate a member against a closed list of literals. */
export function enumeration<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new TypeError(`Invalid ${label}`);
  }

  return value as T;
}

/** Validate a portable identifier. */
export function identifier(value: unknown, label: string): string {
  if (!isResourceIdentifier(value)) {
    throw new TypeError(`Invalid ${label}`);
  }

  return value;
}

/** Validate opaque host identity tokens `{ resourceToken, rootToken }`. */
export function identity(value: unknown): ResourceIdentity {
  const data = closedRecord(value, ['resourceToken', 'rootToken'], 'resource identity');
  return Object.freeze({ resourceToken: token(data.resourceToken, 'resource identity token'), rootToken: token(data.rootToken, 'root identity token') });
}

/** Validate a safe integer within inclusive bounds. */
export function integer(value: unknown, minimum: number, maximum: number, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || Object.is(value, -0) || value < minimum || value > maximum) {
    throw new RangeError(`Invalid ${label}`);
  }

  return value;
}

/** Portable identifier: an ASCII letter or digit followed by up to 127 letters, digits, `.`, `_`, `:` or `-`. */
export function isResourceIdentifier(value: unknown): value is string {
  return typeof value === 'string' && identifierPattern.test(value);
}

/** Validate a nonnegative safe integer or null. */
export function nullableCount(value: unknown, label: string): number | null {
  return value === null ? null : integer(value, 0, Number.MAX_SAFE_INTEGER, label);
}

/** Validate an identifier or explicit null. */
export function nullableIdentifier(value: unknown, label: string): string | null {
  return value === null ? null : identifier(value, label);
}

/** Validate a SHA-256 digest or explicit null. */
export function nullableSha256(value: unknown, label: string): string | null {
  return value === null ? null : sha256(value, label);
}

/** Validate a timestamp or explicit null. */
export function nullableTimestamp(value: unknown, label: string): string | null {
  return value === null ? null : timestamp(value, label);
}

/** Lexical comparison key for a path in one dialect: Windows paths compare case-insensitively. */
export function pathKey(path: string, dialect: ResourceStorageDialect): string {
  return dialect === 'windows' ? path.toLowerCase() : path;
}

/** Validate a plain array with at most `maximum` elements and no holes. */
export function plainArray(value: unknown, maximum: number, label: string): readonly unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    throw new TypeError(`Invalid ${label}`);
  }

  if (value.length > maximum) {
    throw new RangeError(`${label} exceeds its bound`);
  }

  if (Reflect.ownKeys(value).length !== value.length + 1) {
    throw new TypeError(`Invalid ${label} members`);
  }

  for (let index = 0; index < value.length; index += 1) {
    const member = Object.getOwnPropertyDescriptor(value, String(index));
    if (!member || !Object.hasOwn(member, 'value') || !member.enumerable) {
      throw new TypeError(`Invalid ${label}`);
    }
  }

  return value;
}

/**
 * Validate a relative placement: `/`-separated portable segments, at most 64 segments and 512 UTF-8 bytes. No absolute,
 * drive or device prefix, traversal, empty segment, backslash, control, reserved device name or trailing dot/space.
 */
export function relativeResourcePath(value: unknown): string {
  if (!wellFormedText(value) || !value.length || utf8Length(value) > resourceBounds.maximumPathBytes) {
    throw new TypeError('Invalid relative resource path');
  }

  const segments = value.split('/');
  if (segments.length > resourceBounds.maximumPathSegments || !segments.every(portableSegment)) {
    throw new TypeError('Relative resource path has an unsafe, empty or reserved segment');
  }

  return value;
}

/** Validate a lowercase SHA-256 digest. */
export function sha256(value: unknown, label: string): string {
  if (typeof value !== 'string' || !sha256Pattern.test(value)) {
    throw new TypeError(`Invalid ${label}`);
  }

  return value;
}

/** Validate bounded descriptive text (purpose): 1–256 code points, NFC, no controls or format characters. */
export function text(value: unknown, label: string): string {
  if (!wellFormedText(value) || !value.trim() || [...value].length > resourceBounds.maximumTextLength) {
    throw new TypeError(`Invalid ${label}`);
  }

  return value;
}

/** Validate a host-supplied UTC instant `YYYY-MM-DDTHH:mm:ss.sssZ` that round-trips exactly. */
export function timestamp(value: unknown, label: string): string {
  if (typeof value !== 'string' || !timestampPattern.test(value) || !Number.isFinite(Date.parse(value)) || new Date(Date.parse(value)).toISOString() !== value) {
    throw new TypeError(`Invalid ${label}`);
  }

  return value;
}

/** Validate an opaque host token: 1–256 printable ASCII characters without spaces. */
export function token(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length > resourceBounds.maximumTokenLength || !tokenPattern.test(value)) {
    throw new TypeError(`Invalid ${label}`);
  }

  return value;
}

/** UTF-8 byte length of well-formed text. */
export function utf8Length(value: string): number {
  let length = 0;
  for (const character of value) {
    const point = character.codePointAt(0)!;
    length += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
  }

  return length;
}

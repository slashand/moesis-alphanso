import { createHash } from 'node:crypto';
import type { ImpactReference, ImpactSnapshot, ImpactSource } from './contracts.js';

export const checkKinds = ['compiler', 'tests', 'visual', 'interaction', 'review', 'plan'] as const;
export const classifications = ['observed', 'static', 'inferred', 'unknown'] as const;
export const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const ordered = <Value extends {
  id: string
}>(values: Value[]): Value[] => values.sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
export const sorted = <Value extends string>(values: Value[]): Value[] => values.sort();
export const surfaces = ['source', 'task', 'unknown', 'logic', 'ui', 'interaction', 'configuration', 'api', 'compiler', 'data', 'build', 'documentation', 'test', 'review', 'plan'] as const;

export function choice<const Value extends string>(value: unknown, values: readonly Value[]): Value {
  for (const candidate of values) {
    if (value === candidate) {
      return candidate;
    }
  }
  throw new Error('Unsupported impact value');
}

export function frozen<Value>(value: Value): Value {
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value)) {
      frozen(entry);
    }
    Object.freeze(value);
  }
  return value;
}

export function identifier(value: unknown): string {
  const result = text(value, 128);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(result)) {
    throw new Error('Invalid impact identifier');
  }
  return result;
}

export function integer(value: unknown, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error('Impact integer exceeds bound');
  }
  return value;
}

export function list<Value>(value: unknown, maximum: number, decode: (entry: unknown) => Value): Value[] {
  if (!Array.isArray(value) || value.length > maximum || Reflect.ownKeys(value).length !== value.length + 1 ||
    Array.from({ length: value.length }, (unused, index) => String(index)).some(key =>
      !Object.hasOwn(value, key) || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!, 'value'))) {
    throw new Error('Invalid bounded impact list');
  }
  return Array.from(value, decode);
}

export function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Reflect.ownKeys(value).length !== keys.length ||
    keys.some(key => !Object.hasOwn(value, key) || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!, 'value'))) {
    throw new Error('Unknown or missing impact fields');
  }
  return value as Record<string, unknown>;
}

export function reference(value: unknown): ImpactReference {
  const record = object(value, ['id', 'sha256']);
  return { id: identifier(record.id), sha256: sha256(record.sha256) };
}

export function sha256(value: unknown): string {
  const result = text(value, 64);
  if (!/^[a-f0-9]{64}$/.test(result)) {
    throw new Error('Invalid impact hash');
  }
  return result;
}

export function snapshot(value: unknown): ImpactSnapshot {
  const record = object(value, ['uri', 'documentVersion', 'sourceSha256', 'toolSha256', 'contextSha256', 'analysisTarget']);
  return {
    ...source({ uri: record.uri, documentVersion: record.documentVersion, sourceSha256: record.sourceSha256 }),
    toolSha256: sha256(record.toolSha256), contextSha256: sha256(record.contextSha256), analysisTarget: text(record.analysisTarget, 256)
  };
}

export function source(value: unknown): ImpactSource {
  const record = object(value, ['uri', 'documentVersion', 'sourceSha256']);
  const uri = text(record.uri, 8192);
  const parsed = new URL(uri);
  if (!['file:', 'untitled:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Invalid impact source URI');
  }
  return { uri, documentVersion: integer(record.documentVersion, 0, Number.MAX_SAFE_INTEGER), sourceSha256: sha256(record.sourceSha256) };
}

export function text(value: unknown, maximum: number): string {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value) > maximum ||
    /[\u0000-\u001f\u007f]/u.test(value) || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) {
    throw new Error('Invalid bounded impact text');
  }
  return value;
}

export function unique(values: readonly string[]): void {
  if (new Set(values).size !== values.length) {
    throw new Error('Duplicate impact identity');
  }
}

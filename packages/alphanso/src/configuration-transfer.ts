import { createHash } from 'node:crypto';
import { decodeEnvelope, decodeStore } from './codec.js';
import { validateProfile, validateProvider } from './configuration.js';
import type { IntelligenceProfile, Provider, StoreState } from './protocol.js';

export const MAXIMUM_CONFIGURATION_TRANSFER_BYTES = 256 * 1024;
export const MAXIMUM_CONFIGURATION_REGISTRY_ENTRIES = 10000;
export type ConfigurationTransfer = Readonly<{
  schemaVersion: 1;
  role: 'provider-profile-metadata';
  provenance: Readonly<{
    scope: 'host-supplied-descriptors';
    observedUtc: string;
    modelIdentity: 'aliases-not-immutable-revisions'
  }>;
  providers: readonly Provider[];
  profiles: readonly IntelligenceProfile[];
  payloadSha256: string
}>;
export type ConfigurationAdditions = Readonly<{
  providers: readonly Provider[];
  profiles: readonly IntelligenceProfile[]
}>;
export type ConfigurationImportPlan = Readonly<{
  schemaVersion: 1;
  baseRevision: number;
  baseConfigurationSha256: string;
  payloadSha256: string | null;
  providersToAdd: readonly Provider[];
  profilesToAdd: readonly IntelligenceProfile[];
  unchangedProviderIds: readonly string[];
  unchangedProfileIds: readonly string[];
  resultingCounts: Readonly<{
    providers: number;
    profiles: number
  }>;
  noChanges: boolean
}>;

function object(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    required.some(key => !Object.hasOwn(value, key)) || Reflect.ownKeys(value).some(key => typeof key !== 'string' ||
      ![...required, ...optional].includes(key) || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!, 'value')))
    throw new Error('Unknown or missing configuration transfer fields');
  return value as Record<string, unknown>;
}

function text(value: unknown, maximumBytes: number): string {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value) > maximumBytes ||
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value))
    throw new Error('Invalid bounded Unicode configuration text');
  return value;
}

function identity(value: unknown): string {
  const result = text(value, 101);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(result) || ['constructor', 'prototype', '__proto__'].includes(result))
    throw new Error('Invalid configuration identity');
  return result;
}

function list<Value>(value: unknown, maximum: number, decode: (entry: unknown) => Value): Value[] {
  if (!Array.isArray(value) || value.length > maximum || Reflect.ownKeys(value).length !== value.length + 1 ||
    Array.from({ length: value.length }, (unused, index) => String(index)).some(key => !Object.hasOwn(value, key) ||
      !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!, 'value')))
    throw new Error('Invalid bounded configuration list');
  return Array.from(value, decode);
}

function unique(values: readonly string[]): void {
  if (new Set(values).size !== values.length)
    throw new Error('Duplicate configuration identity');
}

function frozen<Value>(value: Value): Value {
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value))
      frozen(entry);
    Object.freeze(value);
  }
  return value;
}
const ordered = <Value extends {
  id: string
}>(values: Value[]): Value[] => values.sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function timestamp(value: unknown): string {
  const result = text(value, 24);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(result) || !Number.isFinite(Date.parse(result)) ||
    new Date(result).toISOString() !== result)
    throw new Error('Invalid configuration observation timestamp');
  return result;
}

function provider(input: unknown): Provider {
  const record = object(input, ['id', 'label', 'adapter', 'model', 'capabilities', 'reasoning', 'purpose'], ['endpoint']);
  identity(record.id);
  text(record.label, 800);
  const model = text(record.model, 800);
  if (/[\u0000-\u001f\u007f]/u.test(model))
    throw new Error('Model alias contains control characters');
  if (Object.hasOwn(record, 'endpoint'))
    text(record.endpoint, 8192);
  list(record.capabilities, 512, entry => text(entry, 32));
  list(record.reasoning, 512, entry => text(entry, 32));
  // Existing codec owns the adapter/purpose/endpoint/capability shape; this boundary only adds portable Unicode and identity guards.
  const envelope = decodeEnvelope({ id: 'configuration-transfer-provider', expectedRevision: 0, command: { type: 'provider', provider: record } });
  if (envelope.command.type !== 'provider')
    throw new Error('Provider parser returned a different command');
  const decoded = envelope.command.provider;
  validateProvider(decoded);
  return { ...decoded, capabilities: [...decoded.capabilities].sort(), reasoning: [...decoded.reasoning].sort() };
}

function profile(input: unknown): IntelligenceProfile {
  const record = object(input, ['id', 'label', 'intent', 'capabilities'], ['reasoning', 'pinnedProvider', 'providerPool', 'routingPreference']);
  identity(record.id);
  text(record.label, 800);
  list(record.capabilities, 512, entry => text(entry, 32));
  if (Object.hasOwn(record, 'reasoning'))
    text(record.reasoning, 16);
  if (Object.hasOwn(record, 'pinnedProvider'))
    identity(record.pinnedProvider);
  const envelope = decodeEnvelope({ id: 'configuration-transfer-profile', expectedRevision: 0, command: { type: 'profile', profile: record } });
  if (envelope.command.type !== 'profile')
    throw new Error('Profile parser returned a different command');
  const decoded = envelope.command.profile;
  return {
    ...decoded, capabilities: [...decoded.capabilities].sort(),
    ...(decoded.providerPool === undefined ? {} : { providerPool: [...decoded.providerPool].sort() })
  };
}

function additions(input: unknown): {
  providers: Provider[];
  profiles: IntelligenceProfile[]
} {
  const record = object(input, ['providers', 'profiles']);
  let bytes = 0;
  const bounded = <Value>(decode: (entry: unknown) => Value) => (entry: unknown): Value => {
    const decoded = decode(entry);
    bytes += Buffer.byteLength(JSON.stringify(decoded));
    if (bytes > MAXIMUM_CONFIGURATION_TRANSFER_BYTES)
      throw new Error('Configuration additions exceed 256 KiB');
    return decoded;
  };
  const providers = ordered(list(record.providers, MAXIMUM_CONFIGURATION_REGISTRY_ENTRIES, bounded(provider)));
  const profiles = ordered(list(record.profiles, MAXIMUM_CONFIGURATION_REGISTRY_ENTRIES, bounded(profile)));
  unique(providers.map(entry => entry.id));
  unique(profiles.map(entry => entry.id));
  if (Buffer.byteLength(JSON.stringify({ providers, profiles })) > MAXIMUM_CONFIGURATION_TRANSFER_BYTES)
    throw new Error('Configuration additions exceed 256 KiB');
  return { providers, profiles };
}

function payload(input: Omit<ConfigurationTransfer, 'payloadSha256'>) {
  return { schemaVersion: input.schemaVersion, role: input.role, provenance: input.provenance, providers: input.providers, profiles: input.profiles };
}

/** Decode descriptors only. A matching content hash authenticates no producer, account, server, credential or immutable model revision. */
export function decodeConfigurationTransfer(input: unknown): ConfigurationTransfer {
  if (input instanceof Uint8Array) {
    if (input.byteLength > MAXIMUM_CONFIGURATION_TRANSFER_BYTES)
      throw new Error('Configuration transfer exceeds 256 KiB');
    input = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(input);
  }
  if (typeof input === 'string') {
    if (Buffer.byteLength(input) > MAXIMUM_CONFIGURATION_TRANSFER_BYTES)
      throw new Error('Configuration transfer exceeds 256 KiB');
    // Native editors may save UTF-8 with BOM. Count its bytes, then remove only the initial marker.
    input = JSON.parse(input.startsWith('\uFEFF') ? input.slice(1) : input);
  }
  const record = object(input, ['schemaVersion', 'role', 'provenance', 'providers', 'profiles', 'payloadSha256']);
  const provenance = object(record.provenance, ['scope', 'observedUtc', 'modelIdentity']);
  if (record.schemaVersion !== 1 || record.role !== 'provider-profile-metadata' || provenance.scope !== 'host-supplied-descriptors' ||
    provenance.modelIdentity !== 'aliases-not-immutable-revisions')
    throw new Error('Unsupported configuration transfer schema or provenance scope');
  const metadata = additions({ providers: record.providers, profiles: record.profiles });
  const decoded: Omit<ConfigurationTransfer, 'payloadSha256'> = {
    schemaVersion: 1, role: 'provider-profile-metadata',
    provenance: { scope: 'host-supplied-descriptors', observedUtc: timestamp(provenance.observedUtc), modelIdentity: 'aliases-not-immutable-revisions' }, ...metadata
  };
  if (typeof record.payloadSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(record.payloadSha256) || digest(payload(decoded)) !== record.payloadSha256)
    throw new Error('Configuration transfer content hash mismatch');
  const result: ConfigurationTransfer = { ...decoded, payloadSha256: record.payloadSha256 };
  if (Buffer.byteLength(JSON.stringify(result)) > MAXIMUM_CONFIGURATION_TRANSFER_BYTES)
    throw new Error('Configuration transfer exceeds 256 KiB');
  return frozen(result);
}

/** Export current metadata, never task data, provider test receipts, credentials, ledger entries or captured task requirements. */
export function createConfigurationTransfer(input: StoreState, observedUtc = new Date().toISOString()): ConfigurationTransfer {
  const state = decodeStore(input);
  const metadata = additions({ providers: Object.values(state.providers), profiles: Object.values(state.configuration.profiles) });
  const providers = Object.fromEntries(metadata.providers.map(entry => [entry.id, entry]));
  for (const entry of metadata.profiles)
    validateProfile(entry, providers);
  const exported: Omit<ConfigurationTransfer, 'payloadSha256'> = {
    schemaVersion: 1, role: 'provider-profile-metadata',
    provenance: { scope: 'host-supplied-descriptors', observedUtc: timestamp(observedUtc), modelIdentity: 'aliases-not-immutable-revisions' }, ...metadata
  };
  return decodeConfigurationTransfer({ ...exported, payloadSha256: digest(payload(exported)) });
}

/** Preflight one additive atomic command. No collision, pin or capacity failure can partially change the supplied store. */
export function planConfigurationAdditions(input: StoreState, requested: ConfigurationAdditions): ConfigurationImportPlan {
  const state = decodeStore(input);
  const incoming = additions(requested);
  const existingProviders = ordered(Object.values(state.providers).map(provider));
  const existingProfiles = ordered(Object.values(state.configuration.profiles).map(profile));
  const providers = Object.fromEntries(existingProviders.map(entry => [entry.id, entry]));
  const profiles = Object.fromEntries(existingProfiles.map(entry => [entry.id, entry]));
  const providersToAdd: Provider[] = [];
  const profilesToAdd: IntelligenceProfile[] = [];
  const unchangedProviderIds: string[] = [];
  const unchangedProfileIds: string[] = [];
  for (const entry of incoming.providers) {
    if (Object.hasOwn(providers, entry.id)) {
      if (digest(providers[entry.id]) !== digest(entry))
        throw new Error(`Provider identity collision: ${entry.id}`);
      unchangedProviderIds.push(entry.id);
    } else {
      providersToAdd.push(entry);
      providers[entry.id] = entry;
    }
  }
  for (const entry of incoming.profiles) {
    if (Object.hasOwn(profiles, entry.id)) {
      if (digest(profiles[entry.id]) !== digest(entry))
        throw new Error(`Profile identity collision: ${entry.id}`);
      unchangedProfileIds.push(entry.id);
    } else {
      profilesToAdd.push(entry);
      profiles[entry.id] = entry;
    }
  }
  const counts = { providers: Object.keys(providers).length, profiles: Object.keys(profiles).length };
  if (counts.providers > MAXIMUM_CONFIGURATION_REGISTRY_ENTRIES || counts.profiles > MAXIMUM_CONFIGURATION_REGISTRY_ENTRIES)
    throw new Error('Merged configuration registry exceeds 10000 entries');
  for (const entry of Object.values(profiles))
    validateProfile(entry, providers);
  return frozen({
    schemaVersion: 1, baseRevision: state.revision, baseConfigurationSha256: digest({ providers: existingProviders, profiles: existingProfiles }),
    payloadSha256: null, providersToAdd, profilesToAdd, unchangedProviderIds, unchangedProfileIds, resultingCounts: counts,
    noChanges: providersToAdd.length === 0 && profilesToAdd.length === 0
  });
}

/** Profile pins may reference an existing target provider; they are resolved only against the complete prospective merge. */
export function planConfigurationImport(state: StoreState, input: ConfigurationTransfer): ConfigurationImportPlan {
  const bundle = decodeConfigurationTransfer(input);
  return frozen({ ...planConfigurationAdditions(state, { providers: bundle.providers, profiles: bundle.profiles }), payloadSha256: bundle.payloadSha256 });
}

import { createHash } from 'node:crypto';
import { headroom, quantity } from './budget.js';
import type { Connection, IntelligenceProfile, Ledger, Provider, RouteRequest, StoreState } from './protocol.js';

/** Internal shared decoder: references only, never routing preference, authority or existence proof. */
export function decodeProviderPool(value: unknown): string[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length < 1 || value.length > 8 ||
    Reflect.ownKeys(value).length !== value.length + 1 || Array.from({ length: value.length }, (unused, index) => index).some(index =>
      !Object.hasOwn(value, index) || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, index)!, 'value')))
    throw new Error('Provider pool requires 1–8 dense references');
  const members = Array.from(value, entry => {
    if (typeof entry !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(entry) || ['constructor', 'prototype', '__proto__'].includes(entry))
      throw new Error('Invalid provider pool identity');
    return entry;
  });
  if (new Set(members).size !== members.length)
    throw new Error('Duplicate provider pool identity');
  return members;
}
/** Shared eligibility validation, including empty registries and historic captured references.
 * Registry writes separately require current members; a removed historical member never permits an outside route.
 */
export function providerSelection(request: Pick<RouteRequest, 'pinnedProvider' | 'providerPool' | 'routingPreference'>): string[] | undefined {
  if ('routingPreference' in request && !Object.hasOwn(request, 'routingPreference'))
    throw new Error('Routing preference must be an own data field');
  const preference = Object.getOwnPropertyDescriptor(request, 'routingPreference');
  if (preference && (!Object.hasOwn(preference, 'value') || !['reliability-first', 'latency-first'].includes(preference.value)))
    throw new Error('Unsupported routing preference');
  if ('providerPool' in request && !Object.hasOwn(request, 'providerPool'))
    throw new Error('Provider pool must be an own data field');
  const descriptor = Object.getOwnPropertyDescriptor(request, 'providerPool');
  if (!descriptor)
    return undefined;
  if (!Object.hasOwn(descriptor, 'value'))
    throw new Error('Provider pool requires a data field');
  const pool = decodeProviderPool(descriptor.value);
  if (request.pinnedProvider !== undefined)
    throw new Error('Choose a pinned provider or a provider pool, not both');
  return pool;
}

/** Credential-free local transports; loopback location does not establish a server's own egress policy. */
export const localInferenceAdapters = ['ollama', 'openai-chat-local', 'openai-responses-local'] as const;
export const isLocalInferenceProvider = (provider: Pick<Provider, 'adapter'>): boolean => localInferenceAdapters.some(adapter => provider.adapter === adapter);

/** Stable identity for a local adapter configuration, independent of set ordering. */
export function providerFingerprint(provider: Provider): string {
  return createHash('sha256').update(JSON.stringify({
    id: provider.id, label: provider.label, adapter: provider.adapter,
    model: provider.model, purpose: provider.purpose, endpoint: provider.endpoint, capabilities: [...provider.capabilities].sort(), reasoning: [...provider.reasoning].sort()
  })).digest('hex');
}
/** Content reference for one validated saved descriptor, never an execution grant or account identity.
 * Capability/reasoning/pool sets are unordered; all other supported fields retain literal values.
 * Callers represent a missing entry as null. No store schema, provider fingerprint or captured task changes.
 */
export function configurationEntryReference(entry: Provider | IntelligenceProfile): string {
  if ('adapter' in entry) {
    validateProvider(entry);
    return createHash('sha256').update(JSON.stringify({
      kind: 'provider', id: entry.id, label: entry.label,
      adapter: entry.adapter, purpose: entry.purpose, model: entry.model,
      ...(entry.endpoint === undefined ? {} : { endpoint: entry.endpoint }),
      ...(entry.connection === undefined ? {} : { connection: entry.connection }),
      capabilities: [...entry.capabilities].sort(), reasoning: [...entry.reasoning].sort()
    })).digest('hex');
  }
  validateProfileShape(entry);
  return createHash('sha256').update(JSON.stringify({
    kind: 'profile', id: entry.id, label: entry.label,
    intent: entry.intent, capabilities: [...entry.capabilities].sort(),
    ...(entry.reasoning === undefined ? {} : { reasoning: entry.reasoning }),
    ...(entry.pinnedProvider === undefined ? {} : { pinnedProvider: entry.pinnedProvider }),
    ...(entry.providerPool === undefined ? {} : { providerPool: [...entry.providerPool].sort() }),
    ...(entry.routingPreference === undefined ? {} : { routingPreference: entry.routingPreference }),
    ...(entry.purposes === undefined ? {} : { purposes: entry.purposes }),
    ...(entry.instructions === undefined ? {} : { instructions: entry.instructions }),
    ...(entry.disabled === undefined ? {} : { disabled: entry.disabled }),
    ...(entry.fallback === undefined ? {} : { fallback: entry.fallback }),
    ...(entry.limits === undefined ? {} : { limits: entry.limits })
  })).digest('hex');
}
/** Content reference for one saved connection, used to detect a stale edit. */
export function connectionReference(connection: Connection): string {
  validateConnection(connection);
  return createHash('sha256').update(JSON.stringify({
    kind: 'connection', id: connection.id, label: connection.label, adapter: connection.adapter,
    ...(connection.endpoint === undefined ? {} : { endpoint: connection.endpoint }), credentialRevision: connection.credentialRevision
  })).digest('hex');
}
/** API styles that run at a service the developer chooses, with the developer's own key. */
export const hostedInferenceAdapters = ['openai-responses', 'openai-chat', 'anthropic-messages', 'gemini-generate-content'] as const;
export const isHostedInferenceProvider = (provider: Provider): boolean => hostedInferenceAdapters.some(adapter => provider.adapter === adapter);
const loopbackHost = (endpoint: URL) => ['127.0.0.1', '[::1]'].includes(endpoint.hostname);
/**
 * Checks a provider address in a saved configuration, so that older records stay readable. Nothing in this package sends
 * a request to it. A local server is a literal loopback HTTP origin. Any other is an HTTPS base URL, or HTTP on loopback,
 * never with credentials, a query or a fragment, and written literally.
 */
function validateEndpoint(provider: Pick<Provider, 'adapter'>, written: string): void {
  const endpoint = new URL(written);
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash || written.includes('?') || written.includes('#'))
    throw new Error('Use a provider address without credentials, a query or a fragment');
  const trimmed = (value: string) => {
    let end = value.length;
    while (end && value[end - 1] === '/')
      end--;
    return value.slice(0, end);
  };
  if (trimmed(written) !== trimmed(endpoint.href))
    throw new Error('Write the provider address literally');
  if (isLocalInferenceProvider(provider)) {
    if (!loopbackHost(endpoint) || endpoint.protocol !== 'http:' || endpoint.pathname !== '/')
      throw new Error('Adapter endpoint is not allowed');
    return;
  }
  if (!(endpoint.protocol === 'https:' || endpoint.protocol === 'http:' && loopbackHost(endpoint)) || endpoint.pathname.length > 200 ||
    endpoint.pathname.includes('//') || !/^\/[A-Za-z0-9._~\-/]*$/.test(endpoint.pathname))
    throw new Error('Use an HTTPS base URL, or HTTP on 127.0.0.1, for this API style');
}

export function validateProvider(provider: Provider): void {
  if (!provider.label.trim() || provider.label.length > 200 || !provider.model.trim() || provider.model.length > 200 ||
    !provider.capabilities.length || new Set(provider.capabilities).size !== provider.capabilities.length ||
    provider.capabilities.some(value => !['text', 'tools', 'image-input'].includes(value)) ||
    provider.reasoning.some(value => !['low', 'medium', 'high'].includes(value)))
    throw new Error('Unqualified provider contract');
  if (provider.adapter === 'simulator') {
    if (provider.purpose !== 'simulation' || provider.endpoint !== undefined)
      throw new Error('Simulator cannot specify an inference endpoint');
  } else {
    if (![...localInferenceAdapters, ...hostedInferenceAdapters].some(adapter => adapter === provider.adapter) || provider.purpose !== 'inference')
      throw new Error('Unqualified provider contract');
    // This first transport accepts text only. Tools and images require their own qualified envelope.
    if (provider.capabilities.some(value => value !== 'text') || (isLocalInferenceProvider(provider) && provider.reasoning.length))
      throw new Error('This adapter supports text only; local reasoning controls are model-specific and unavailable');
    if (provider.adapter === 'anthropic-messages' && (provider.reasoning.length || Buffer.byteLength(provider.model) > 200 || /[\u0000-\u001f\u007f]/u.test(provider.model) ||
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(provider.model)))
      throw new Error('Messages requires a bounded text model and no generic reasoning controls');
    if (provider.adapter === 'gemini-generate-content' && (provider.reasoning.length || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/.test(provider.model)))
      throw new Error('Gemini requires a literal model ID and no generic reasoning controls');
    if (provider.endpoint !== undefined)
      validateEndpoint(provider, provider.endpoint);
  }
}
/** A simulator test qualifies the local descriptor only, never an external account. */
export function testSimulator(provider: Provider) {
  if (provider.adapter !== 'simulator' || provider.purpose !== 'simulation')
    throw new Error('Only local simulator adapters are qualified');
  return {
    fingerprint: providerFingerprint(provider), outcome: 'passed' as const, observedUtc: new Date().toISOString(),
    message: 'Local simulator descriptor accepted. No network, credentials, inference, quota or billing was tested.'
  };
}
/** Validate frozen requirements independently of whether a formerly pinned route still exists. */
export function validateProfileShape(profile: IntelligenceProfile): void {
  providerSelection(profile);
  const validIdentity = (value: string) => /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(value) && !['constructor', 'prototype', '__proto__'].includes(value);
  if (!validIdentity(profile.id) || (profile.pinnedProvider !== undefined && !validIdentity(profile.pinnedProvider)) ||
    !profile.label.trim() || profile.label.length > 200 || !['inspect', 'plan', 'implement', 'review'].includes(profile.intent) ||
    !profile.capabilities.length || new Set(profile.capabilities).size !== profile.capabilities.length ||
    profile.capabilities.some(value => !['text', 'tools', 'image-input'].includes(value)) ||
    (profile.reasoning !== undefined && !['low', 'medium', 'high'].includes(profile.reasoning)))
    throw new Error('Invalid intelligence profile');
  const purposes = profile.purposes ?? [];
  if (purposes.length > 16 || new Set(purposes.map(purposeKey)).size !== purposes.length ||
    purposes.some(label => !label || label !== label.trim() || label.length > 60 || /[\u0000-\u001f\u007f]/u.test(label)))
    throw new Error('Purposes are 1 to 60 characters each, at most 16, without repeats');
  if (profile.instructions !== undefined && (profile.instructions.length > 4000 || !profile.instructions.trim()))
    throw new Error('Profile instructions are 1 to 4000 characters');
  if (profile.fallback && (profile.fallback.length > 8 || new Set(profile.fallback).size !== profile.fallback.length ||
    profile.fallback.some(identity => !validIdentity(identity) || identity === profile.id)))
    throw new Error('A fallback lists up to eight other profiles, once each');
  const limits = profile.limits;
  if (limits && (Object.keys(limits).length === 0 ||
    limits.maximumOutputTokens !== undefined && (!Number.isSafeInteger(limits.maximumOutputTokens) || limits.maximumOutputTokens < 16 || limits.maximumOutputTokens > 128000) ||
    limits.timeoutSeconds !== undefined && (!Number.isSafeInteger(limits.timeoutSeconds) || limits.timeoutSeconds < 5 || limits.timeoutSeconds > 600)))
    throw new Error('Limits are 16 to 128,000 output tokens and 5 to 600 seconds without a word from the provider');
}

/** Purposes compare without case or surrounding space, so Review and review are one purpose. */
export function purposeKey(label: string): string {
  return label.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** The starter purposes, in the words the developer sees. They are suggestions only; any label can be added. */
export const starterPurposes: Readonly<Record<IntelligenceProfile['intent'], string>> = Object.freeze({
  implement: 'Coding', plan: 'Planning', review: 'Review', inspect: 'Inspecting'
});

export function validateConnection(connection: Connection): void {
  const validIdentity = (value: string) => /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(value) && !['constructor', 'prototype', '__proto__'].includes(value);
  if (!validIdentity(connection.id) || !connection.label.trim() || connection.label.length > 200 ||
    !Number.isSafeInteger(connection.credentialRevision) || connection.credentialRevision < 1)
    throw new Error('Invalid connection');
  if (![...localInferenceAdapters, ...hostedInferenceAdapters].some(adapter => adapter === connection.adapter))
    throw new Error('Invalid connection');
  if (connection.endpoint !== undefined)
    validateEndpoint(connection, connection.endpoint);
}

/** The address that a version 1 store meant when it wrote none. Only the upgrade of such a store reads it. */
const earlierEndpoints: Readonly<Record<typeof hostedInferenceAdapters[number], string>> = {
  'openai-responses': 'https://api.openai.com/v1', 'openai-chat': 'https://api.openai.com/v1',
  'anthropic-messages': 'https://api.anthropic.com', 'gemini-generate-content': 'https://generativelanguage.googleapis.com'
};

/**
 * Upgrades a version 1 store in memory: every provider becomes the only provider of a connection with the same
 * identity, so a credential saved under the provider's identity stays where it is, every request keeps its exact
 * destination, and every profile gets the starter purpose of its rights. Rights, pins, pools and tasks are unchanged; nothing is broadened.
 */
export function upgradeToConnections(state: StoreState): void {
  for (const provider of Object.values(state.providers)) {
    if (provider.adapter === 'simulator')
      continue;
    // Version 1 added /v1 to a bare OpenAI-style origin itself. Writing it into the address keeps every request going to
    // exactly the same destination under the version 2 rule, which never adds a version.
    if ((provider.adapter === 'openai-responses' || provider.adapter === 'openai-chat') && provider.endpoint !== undefined &&
      new URL(provider.endpoint).pathname.replace(/\/+$/, '') === '')
      provider.endpoint = new URL(provider.endpoint).origin + '/v1';
    // A hosted provider saved without an address used its style's reference address; it is written out, so the store
    // shows every destination literally.
    if (provider.endpoint === undefined && isHostedInferenceProvider(provider))
      provider.endpoint = earlierEndpoints[provider.adapter as keyof typeof earlierEndpoints];
    state.configuration.connections[provider.id] = {
      id: provider.id, label: provider.label, adapter: provider.adapter, ...(provider.endpoint === undefined ? {} : { endpoint: provider.endpoint }), credentialRevision: 1
    };
    provider.connection = provider.id;
  }
  for (const profile of Object.values(state.configuration.profiles))
    if (!profile.purposes)
      profile.purposes = [starterPurposes[profile.intent]];
}

/** A provider uses its connection's adapter and address exactly; a fallback names other profiles with the same rights. */
export function validateConnections(state: StoreState): void {
  const { connections, profiles } = state.configuration;
  for (const [id, connection] of Object.entries(connections))
    if (connection.id !== id)
      throw new Error('Corrupt connection identity');
  for (const provider of Object.values(state.providers)) {
    if (provider.connection === undefined)
      continue;
    const connection = connections[provider.connection];
    if (!connection || connection.adapter !== provider.adapter || connection.endpoint !== provider.endpoint)
      throw new Error('A provider must use its connection\'s API style and address');
  }
  for (const profile of Object.values(profiles))
    for (const identity of profile.fallback ?? []) {
      const other = profiles[identity];
      if (!other || other.intent !== profile.intent)
        throw new Error('A fallback profile must exist and have the same rights');
    }
  for (const identity of Object.keys(state.configuration.learningClearedUtc))
    if (!profiles[identity])
      throw new Error('Corrupt learning reference');
}

export function validateProfile(profile: IntelligenceProfile, providers: Record<string, Provider>): void {
  validateProfileShape(profile);
  if (profile.providerPool?.some(identity => !Object.hasOwn(providers, identity)))
    throw new Error('Provider pool member is unavailable');
  if (profile.pinnedProvider) {
    const provider = providers[profile.pinnedProvider];
    if (!provider)
      throw new Error('Pinned provider is unavailable');
    if (profile.capabilities.some(value => !provider.capabilities.includes(value)) ||
      (profile.reasoning && !provider.reasoning.includes(profile.reasoning)))
      throw new Error('Pinned provider cannot meet the required capability or reasoning control');
  }
}
/** Called under the store's revision/lock boundary; existing liabilities are immutable. */
export function validateBudgetChange(ledger: Ledger, change: {
  limit: string;
  verificationReserve: string;
  repairReserve: string
}): void {
  quantity(change.limit);
  quantity(change.verificationReserve);
  quantity(change.repairReserve);
  if (headroom({ ...ledger, ...change }) < quantity(change.verificationReserve) + quantity(change.repairReserve)) {
    throw new Error('Budget must cover settled usage, active liabilities and protected completion reserves');
  }
}

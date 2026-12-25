import { randomUUID } from 'node:crypto';
import { providerFingerprint } from '@moesis/alphanso';
import type { Command, Connection, IntelligenceProfile, Provider, StoreState } from '@moesis/alphanso';
import { listModels } from '@moesis/moesis/model-list';
import type { ModelList } from '@moesis/moesis/model-list';
import { isLocalStyle, modelStyles } from '@moesis/moesis/model-wire';
import type { ModelStyle } from '@moesis/moesis/model-wire';
import { ownModes } from '@moesis/moesis/own-model';
import type { ModelRoute, OwnMode } from '@moesis/moesis/own-model';
import * as vscode from 'vscode';
import type { OwnProviderRequest } from './engineering-contract.js';
import type { EngineeringSkills } from './engineering-skills.js';
import { keyImport } from './key-import.js';
import type { FoundKey } from './key-import.js';

const modesKey = 'moesis.profileModes.v1';
const keyNamesKey = 'moesis.providerKeyNames.v1';
const keyTimesKey = 'moesis.providerKeyTimes.v1';
const adoptedKey = 'moesis.personalConnectionsAdopted.v1';
/** Where version 0.10.1 kept the connections and profiles that were added there. */
const personalKey = 'moesis.personal.connections.1';
const keyPrefix = 'alphanso.provider.';
const usualSilenceMs = 120_000;
const answeredMessage = 'It answered a message.';
const listedMessage = 'The provider lists this model for your key.';

/** The formats by which the page offers the styles. A server on this computer has its own form of some of them. */
export const providerFormats = ['chat', 'responses', 'messages', 'generate', 'ollama'] as const;
export type ProviderFormat = typeof providerFormats[number];

const formatOf: Record<ModelStyle, ProviderFormat> = {
  'openai-chat': 'chat', 'openai-chat-local': 'chat', 'openai-responses': 'responses', 'openai-responses-local': 'responses', 'anthropic-messages': 'messages', 'gemini-generate-content': 'generate', ollama: 'ollama'
};
const hostedStyle = { chat: 'openai-chat', responses: 'openai-responses', messages: 'anthropic-messages', generate: 'gemini-generate-content', ollama: 'ollama' } as const;

export type ProviderModelView = {
  id: string;
  model: string;
  /** `answered`: it answered a message. `listed`: the provider names it. Nothing else is claimed. */
  access: 'answered' | 'failed' | 'listed' | 'untested';
  note?: string;
  observedUtc?: string
};

export type ProviderView = {
  id: string;
  label: string;
  format: ProviderFormat;
  address: string;
  local: boolean;
  key: 'missing' | 'not-needed' | 'optional' | 'saved';
  keyUtc?: string;
  models: ProviderModelView[]
};

export type OwnProfileView = {
  id: string;
  label: string;
  /** The model that it uses, as `providers` lists it. Absent when that was removed. */
  model?: string;
  mode: OwnMode;
  /** The rights that its fallbacks have to share. */
  intent: IntelligenceProfile['intent'];
  purposes: readonly string[];
  instructions: string;
  /** The skills it receives, as the Skills page names them. */
  skills: readonly string[];
  reasoning?: string;
  fallback: readonly string[];
  maximumOutputTokens?: number;
  timeoutSeconds?: number;
  disabled: boolean
};

export type OwnProvidersView = {
  providers: ProviderView[];
  profiles: OwnProfileView[];
  modes: readonly {
    id: string;
    label: string;
    detail?: string
  }[];
  /** What the last look at a provider's models found, for the form that asked. */
  listing?: {
    request: string;
    format: ProviderFormat;
    result: ModelList
  };
  found?: {
    file: string;
    image: boolean;
    keys: readonly FoundKey[]
  };
  /** Skills a profile can receive. One that holds scripts or asks for tools is usable only once trusted. */
  skillChoices: {
    id: string;
    name: string;
    description: string;
    usable: boolean
  }[];
  /** Keys that belong to no provider any more, such as one for an earlier address. */
  strayKeys: {
    id: string;
    label: string
  }[];
  /** Counts what was saved here, so a form knows that the one it sent arrived. */
  saved: {
    count: number;
    id?: string
  }
};

type UsableProvider = Provider & {
  adapter: ModelStyle;
  endpoint: string
};

const loopback = (url: URL) => ['127.0.0.1', '[::1]'].includes(url.hostname);
const standardName = ({ adapter, credentialRevision, id }: Connection) => `${keyPrefix}${id}${adapter === 'openai-responses' ? '' : `.${adapter}`}${credentialRevision > 1 ? `.r${credentialRevision}` : ''}`;
const usable = (provider: Provider | undefined): provider is UsableProvider => provider?.purpose === 'inference' && provider.endpoint !== undefined && modelStyles.some(style => style === provider.adapter);
const modelsOf = (state: StoreState, connection: string) => Object.values(state.providers).filter(provider => (provider.connection ?? provider.id) === connection);
const connectionFor = (state: StoreState, provider: Provider): Connection | undefined => state.configuration.connections[provider.connection ?? provider.id];
/** The models that a profile may use, the pinned one first. */
const candidates = (state: StoreState, { pinnedProvider, providerPool }: IntelligenceProfile): UsableProvider[] => (pinnedProvider ? [pinnedProvider] : providerPool ?? Object.keys(state.providers)).map(id => state.providers[id]).filter(usable);
const needsKey = ({ adapter, endpoint }: Pick<Connection, 'adapter' | 'endpoint'>) => !isLocalStyle(adapter) && !(endpoint && loopback(new URL(endpoint)));

/** Writes an address the way it is saved. `localhost` becomes the number behind it, so it cannot lead elsewhere. */
function normalAddress(written: string): URL {
  let url: URL;
  try {
    url = new URL(written.trim().replace(/^(https?:\/\/)localhost(?=[:/]|$)/i, '$1127.0.0.1'));
  } catch {
    throw new Error('Enter the full address of the provider, starting with https:// or http://.');
  }
  if (url.username || url.password || url.search || url.hash)
    throw new Error('Use an address without a sign-in, a question mark or a hash. The key has its own field.');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback(url)))
    throw new Error('Use an address with https://. Only a server on this computer may use http://.');
  return url;
}

/** The style that an address and a format mean. A bare address on this computer is a local server, which needs no key. */
function styleAt(url: URL, format: ProviderFormat): {
  style: ModelStyle;
  endpoint: string
} {
  const path = url.pathname.replace(/\/+$/, '');
  const bare = url.protocol === 'http:' && (path === '' || path === '/v1' || format === 'ollama' && path === '/api');
  if (format === 'ollama' && !bare)
    throw new Error('Ollama is reached on this computer, such as http://127.0.0.1:11434. For another server choose the format that it documents.');
  if (bare && (format === 'ollama' || format === 'chat' || format === 'responses'))
    return { style: format === 'ollama' ? 'ollama' : format === 'chat' ? 'openai-chat-local' : 'openai-responses-local', endpoint: url.origin };
  return { style: hostedStyle[format], endpoint: url.origin + path };
}

/** The formats to try for an address that the developer did not describe, the likeliest first. Only its path is read. */
function likelyFormats(url: URL): readonly ProviderFormat[] {
  const path = url.pathname.replace(/\/+$/, '').toLowerCase();
  if (path.endsWith('/chat/completions'))
    return ['chat'];
  if (path.endsWith('/responses'))
    return ['responses'];
  if (path.endsWith('/messages'))
    return ['messages'];
  if (/\/v1(?:alpha|beta)\b/.test(path))
    return ['generate', 'chat'];
  return url.protocol === 'http:' && (url.port === '11434' || path === '/api') ? ['ollama', 'chat'] : path ? ['chat', 'messages'] : ['chat', 'messages', 'generate'];
}

function checkedKey(value: string): string {
  const key = value.trim();
  if (!/^[\x21-\x7e]{1,4096}$/.test(key))
    throw new Error('Enter the key as one line without spaces, as the provider gave it to you.');
  return key;
}

const wantedModels = (models: readonly string[]) => [...new Set(models.map(item => item.trim()).filter(Boolean))].map(model => {
  if (model.length > 200 || /[\s\p{Cc}]/u.test(model))
    throw new Error('A model ID has no spaces. Write it as the provider does.');
  return model;
});

/** A name as it is compared, so nobody has to find a long dash on the keyboard. */
const comparable = (name: string) => name.trim().toLowerCase().replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s+/g, ' ');

function typedName(expected: string, typed: string): void {
  if (comparable(typed) !== comparable(expected))
    throw new Error(`Nothing was removed. Type “${expected}” exactly to confirm.`);
}

/**
 * The providers that the developer connected with their own keys, the models there, and the work profiles that use them.
 * Keys stay in the editor's secret storage and go only to the address to which they belong. A provider is reached when
 * the developer looks up its models or sends a message to one of its profiles, and at no other time.
 */
export function ownProviders(context: vscode.ExtensionContext, store: {
  read(): Promise<StoreState>;
  transact(command: Command): Promise<StoreState>
}, skills: Pick<EngineeringSkills, 'assign' | 'assigned' | 'choices' | 'instructions'>) {
  const changed = new vscode.EventEmitter<void>();
  const imports = keyImport(context.extensionPath);
  let listing: OwnProvidersView['listing'];
  let saved: OwnProvidersView['saved'] = { count: 0 };
  context.subscriptions.push(changed, context.secrets.onDidChange(event => {
    if (event.key.startsWith(keyPrefix))
      changed.fire();
  }));

  const remembered = <Value>(key: string): Record<string, Value> => context.globalState.get<Record<string, Value>>(key) ?? {};
  async function remember<Value>(key: string, id: string, value: Value | undefined): Promise<void> {
    const { [id]: _, ...others } = remembered<Value>(key);
    await context.globalState.update(key, value === undefined ? others : { ...others, [id]: value });
  }

  /** The name under which a connection's key is kept. A key for an earlier address has another one, so it is never sent to a new address. */
  const nameOf = (connection: Connection) => {
    const own = remembered<{
      name: string;
      revision: number
    }>(keyNamesKey)[connection.id];
    return own?.revision === connection.credentialRevision ? own.name : standardName(connection);
  };
  const names = async (): Promise<Set<string>> => new Set(await context.secrets.keys());

  async function keyFor(connection: Connection): Promise<string | undefined> {
    if (isLocalStyle(connection.adapter))
      return undefined;
    const key = await context.secrets.get(nameOf(connection));
    if (!key && needsKey(connection))
      throw new Error(`No key is saved for ${connection.label}. Add it under Providers.`);
    return key;
  }

  async function saveKey(connection: Connection, key: string): Promise<void> {
    await context.secrets.store(standardName(connection), key);
    await remember(keyNamesKey, connection.id, undefined);
    await remember(keyTimesKey, connection.id, new Date().toISOString());
  }

  async function connectionOf(id: string): Promise<{
    connection: Connection;
    state: StoreState
  }> {
    const state = await store.read();
    const connection = state.configuration.connections[id];
    if (!connection)
      throw new Error('That provider was removed meanwhile.');
    return { connection, state };
  }

  /** The mode in which a conversation with a profile starts. Without a choice of its own the saved rights decide. */
  function modeOf({ id, intent }: IntelligenceProfile): OwnMode {
    const own = remembered<OwnMode>(modesKey)[id];
    return ownModes.some(item => item.id === own) ? own : intent === 'implement' ? 'ask' : 'read';
  }

  /** Takes references to profiles out of the fallbacks of all others, so these keep working without them. */
  async function withoutFallback(ids: readonly string[]): Promise<void> {
    for (const { fallback, ...rest } of Object.values((await store.read()).configuration.profiles)) {
      const left = fallback?.filter(id => !ids.includes(id) && !ids.includes(rest.id)) ?? [];
      if (fallback && left.length !== fallback.length)
        await store.transact({ type: 'profile', profile: { ...rest, ...(left.length ? { fallback: left } : {}) } });
    }
  }

  async function removeProfiles(ids: readonly string[]): Promise<void> {
    await withoutFallback(ids);
    for (const id of ids) {
      await store.transact({ type: 'profile-remove', profileId: id });
      await remember(modesKey, id, undefined);
    }
  }

  async function removeModels(state: StoreState, providerIds: readonly string[]): Promise<void> {
    await removeProfiles(Object.values(state.configuration.profiles).filter(({ pinnedProvider }) => pinnedProvider !== undefined && providerIds.includes(pinnedProvider)).map(profile => profile.id));
    for (const { providerPool, ...rest } of Object.values((await store.read()).configuration.profiles)) {
      const left = providerPool?.filter(id => !providerIds.includes(id)) ?? [];
      if (providerPool && left.length !== providerPool.length)
        await store.transact({ type: 'profile', profile: { ...rest, ...(left.length ? { providerPool: left } : {}) } });
    }
    for (const providerId of providerIds)
      await store.transact({ type: 'provider-remove', providerId });
  }

  /** Adds models to a connection, each with a work profile of its own, so each can be chosen for a message at once. */
  async function addModels(connection: Connection, models: readonly string[], seen: readonly string[]): Promise<void> {
    for (const model of models) {
      const id = randomUUID();
      const only = models.length === 1 && !modelsOf(await store.read(), connection.id).length;
      const label = (only ? connection.label : `${connection.label} · ${model}`).slice(0, 200);
      await store.transact({
        type: 'provider', provider: { id, label, adapter: connection.adapter, model, capabilities: ['text'], reasoning: [], purpose: 'inference', connection: connection.id, ...(connection.endpoint === undefined ? {} : { endpoint: connection.endpoint }) }
      });
      await store.transact({ type: 'profile', profile: { id: randomUUID(), label, intent: 'implement', capabilities: ['text'], pinnedProvider: id, purposes: ['Coding'] } });
      if (seen.includes(model))
        await record(id, 'passed', listedMessage);
    }
  }

  async function look(request: Extract<OwnProviderRequest, {
    type: 'providerLook'
  }>): Promise<void> {
    const known = request.connection ? (await connectionOf(request.connection)).connection : undefined;
    const url = normalAddress(request.address);
    const typed = request.key?.trim() || (request.found ? imports.value(request.found) : '');
    let first: OwnProvidersView['listing'];
    for (const format of request.format ? [request.format] : likelyFormats(url)) {
      const at = styleAt(url, format);
      // A saved key is used only at the address for which it was saved.
      const key = typed ? checkedKey(typed) : known?.endpoint === at.endpoint ? await context.secrets.get(nameOf(known)) : undefined;
      const result = await listModels(at.style, at.endpoint, isLocalStyle(at.style) ? undefined : key);
      const current = { request: request.request, format, result };
      first ??= current;
      if (result.state === 'listed')
        first = current;
      if (result.state === 'listed' || result.state === 'unreachable')
        break;
    }
    listing = first;
  }

  async function save(request: Extract<OwnProviderRequest, {
    type: 'providerSave'
  }>): Promise<string> {
    const label = request.label.trim();
    if (!label)
      throw new Error('Give the provider a name.');
    const url = normalAddress(request.address);
    const { endpoint, style } = styleAt(url, request.format ?? likelyFormats(url)[0]);
    const models = wantedModels(request.models);
    const typed = request.key?.trim() || (request.found ? imports.value(request.found) : '');
    const key = typed ? checkedKey(typed) : undefined;
    const before = request.connection ? (await connectionOf(request.connection)).connection : undefined;
    const proposed: Connection = { id: before?.id ?? randomUUID(), label, adapter: style, endpoint, credentialRevision: before?.credentialRevision ?? 1 };
    const moved = before !== undefined && (before.adapter !== style || before.endpoint !== endpoint);
    if (!key && needsKey(proposed) && (!before || moved))
      throw new Error(moved ? 'The address changed, so enter the key for it. A saved key is never sent to a new address.' : 'Enter the key of this provider.');
    if (!before || moved || before.label !== label)
      await store.transact({ type: 'connection', connection: proposed });
    const { connection } = await connectionOf(proposed.id);
    if (key && !isLocalStyle(style))
      try {
        await saveKey(connection, key);
      } catch (error) {
        if (!before)
          await store.transact({ type: 'connection-remove', connectionId: connection.id });
        throw error;
      }
    const here = new Set(modelsOf(await store.read(), connection.id).map(provider => provider.model));
    const { result } = listing ?? {};
    await addModels(connection, models.filter(model => !here.has(model)), result?.state === 'listed' && result.address?.startsWith(endpoint) ? result.models : []);
    imports.forget();
    listing = undefined;
    saved = { count: saved.count + 1, id: connection.id };
    changed.fire();
    return before ? `${label} is saved.` : models.length ? `${label} is connected. Choose it in the agent list of any conversation.` : `${label} is saved. Add a model to use it.`;
  }

  async function saveProfile(request: Extract<OwnProviderRequest, {
    type: 'profileSave'
  }>): Promise<string> {
    const state = await store.read();
    const before = request.profile ? state.configuration.profiles[request.profile] : undefined;
    const provider = state.providers[request.model];
    const label = request.label.trim();
    if (request.profile && !before || !usable(provider))
      throw new Error(request.profile && !before ? 'That profile was removed meanwhile.' : 'Choose a model for this profile.');
    if (!label)
      throw new Error('Give the profile a name.');
    const intent: IntelligenceProfile['intent'] = !['chat', 'read'].includes(request.mode) ? 'implement' : before && before.intent !== 'implement' ? before.intent : 'inspect';
    const limits = { ...(request.maximumOutputTokens ? { maximumOutputTokens: request.maximumOutputTokens } : {}), ...(request.timeoutSeconds ? { timeoutSeconds: request.timeoutSeconds } : {}) };
    const purposes = [...new Map(request.purposes.map(item => item.trim()).filter(Boolean).map(item => [item.toLowerCase(), item])).values()];
    const instructions = request.instructions.trim();
    const offered = new Set((await skills.choices()).map(item => item.id));
    // A skill that is gone is dropped, and so is one the page never offered. Giving a skill changes no permission.
    const chosenSkills = request.skills.filter(item => offered.has(item));
    const id = before?.id ?? randomUUID();
    const relying = Object.values(state.configuration.profiles).filter(profile => profile.fallback?.includes(id) && profile.intent !== intent);
    if (relying.length)
      throw new Error(`${relying.map(profile => profile.label).join(', ')} falls back to this profile and has other rights. Change that first.`);
    if (request.reasoning && !provider.reasoning.includes(request.reasoning))
      await store.transact({ type: 'provider', provider: { ...provider, reasoning: ['low', 'medium', 'high'] } });
    await store.transact({
      type: 'profile', profile: {
        id, label, intent, capabilities: before?.capabilities ?? ['text'], pinnedProvider: provider.id, ...(purposes.length ? { purposes } : {}), ...(instructions ? { instructions } : {}), ...(request.reasoning ? { reasoning: request.reasoning } : {}),
        ...(request.disabled ? { disabled: true as const } : {}), ...(request.fallback.length ? { fallback: request.fallback } : {}), ...(Object.keys(limits).length ? { limits } : {})
      }
    });
    await remember(modesKey, id, request.mode);
    await skills.assign(id, chosenSkills);
    saved = { count: saved.count + 1, id };
    changed.fire();
    return `${label} is saved.`;
  }

  /** Records what a message or a look at the models showed, so the page never claims more than that. */
  async function record(providerId: string, outcome: 'failed' | 'passed' | 'unverified', message: string): Promise<void> {
    const state = await store.read();
    const provider = state.providers[providerId];
    if (!provider)
      return;
    const known = state.configuration.providerTests[providerId];
    const fingerprint = providerFingerprint(provider);
    const current = known?.fingerprint === fingerprint ? known : undefined;
    // An answered message says more than a list does.
    if (current?.outcome === outcome && (current.message === message || current.message === answeredMessage))
      return;
    await store.transact({ type: 'provider-test', providerId, fingerprint, outcome, observedUtc: new Date().toISOString(), message: message.slice(0, 1000) });
    changed.fire();
  }

  async function check(providerId: string): Promise<string> {
    const provider = (await store.read()).providers[providerId];
    if (!usable(provider))
      throw new Error('That model was removed meanwhile.');
    const { connection } = await connectionOf(provider.connection ?? provider.id);
    const result = await listModels(provider.adapter, provider.endpoint, await keyFor(connection));
    const there = result.state === 'listed' && result.models.includes(provider.model);
    const message = result.state !== 'listed' ? result.reason : there ? listedMessage : 'The provider does not list this model for your key.';
    await record(providerId, there ? 'passed' : result.state === 'refused' || result.state === 'listed' ? 'failed' : 'unverified', message);
    return `${provider.model}: ${message}`;
  }

  /**
   * Takes over what was added in version 0.10.1, once. Its keys stay under the names that they have, and nothing is
   * removed there.
   */
  async function adopt(): Promise<void> {
    const earlier = context.globalState.get<{
      connections?: {
        id: string;
        name: string;
        base: string
      }[];
      profiles?: {
        id: string;
        label: string;
        model: string;
        connection: string;
        mode?: string;
        effort?: string;
        instructions?: string
      }[]
    }>(personalKey);
    if (!earlier?.connections?.length || context.globalState.get<boolean>(adoptedKey))
      return;
    const known = (await store.read()).configuration.connections;
    for (const item of earlier.connections.filter(({ id }) => !known[`p-${id}`])) {
      const id = `p-${item.id}`;
      const { endpoint, style } = styleAt(normalAddress(item.base), 'chat');
      await store.transact({ type: 'connection', connection: { id, label: item.name.slice(0, 200), adapter: style, endpoint, credentialRevision: 1 } });
      await remember(keyNamesKey, id, { name: `moesis.user.endpoint.${item.id}`, revision: 1 });
      for (const profile of (earlier.profiles ?? []).filter(entry => entry.connection === item.id)) {
        const profileId = `${id}.${profile.id}`.slice(0, 100);
        const label = profile.label.slice(0, 200);
        const effort = isLocalStyle(style) ? undefined : (['low', 'medium', 'high'] as const).find(value => value === profile.effort);
        const mode = ownModes.find(value => value.id === (profile.mode === 'trusted' ? 'edit' : profile.mode))?.id ?? 'ask';
        const instructions = profile.instructions?.trim().slice(0, 4000);
        await store.transact({ type: 'provider', provider: { id: profileId, label, adapter: style, model: profile.model, endpoint, connection: id, capabilities: ['text'], purpose: 'inference', reasoning: effort ? ['low', 'medium', 'high'] : [] } });
        await store.transact({
          type: 'profile', profile: { id: profileId, label, intent: ['chat', 'read'].includes(mode) ? 'inspect' : 'implement', capabilities: ['text'], pinnedProvider: profileId, purposes: ['Coding'], ...(effort ? { reasoning: effort } : {}), ...(instructions ? { instructions } : {}) }
        });
        await remember(modesKey, profileId, mode);
      }
    }
    await context.globalState.update(adoptedKey, true);
    changed.fire();
  }
  const adopting = adopt().catch(error => console.error('Moesis could not take over the connections of 0.10.1', String(error)));

  function modelView(state: StoreState, provider: Provider): ProviderModelView {
    const test = state.configuration.providerTests[provider.id];
    const current = test?.fingerprint === providerFingerprint(provider) ? test : undefined;
    const access = !current || current.outcome === 'unverified' ? 'untested' : current.outcome === 'failed' ? 'failed' : current.message === answeredMessage ? 'answered' : 'listed';
    return { id: provider.id, model: provider.model, observedUtc: current?.observedUtc, note: current?.message, access };
  }

  async function view(): Promise<OwnProvidersView> {
    await adopting;
    const [state, kept, skillChoices] = await Promise.all([store.read(), names(), skills.choices()]);
    const { connections, profiles } = state.configuration;
    const times = remembered<string>(keyTimesKey);
    const belonging = new Set(Object.values(connections).map(nameOf));
    return {
      modes: ownModes, listing, found: imports.view(), saved, skillChoices,
      providers: Object.values(connections).filter(item => item.endpoint !== undefined).map((connection): ProviderView => ({
        id: connection.id, label: connection.label, format: formatOf[connection.adapter], address: connection.endpoint!, local: isLocalStyle(connection.adapter), keyUtc: times[connection.id],
        key: isLocalStyle(connection.adapter) ? 'not-needed' : kept.has(nameOf(connection)) ? 'saved' : needsKey(connection) ? 'missing' : 'optional',
        models: modelsOf(state, connection.id).map(provider => modelView(state, provider)).sort((left, right) => left.model.localeCompare(right.model))
      })).sort((left, right) => left.label.localeCompare(right.label)),
      profiles: Object.values(profiles).filter(profile => profile.pinnedProvider !== undefined || candidates(state, profile).length).map((profile): OwnProfileView => ({
        id: profile.id, label: profile.label, model: candidates(state, profile)[0]?.id, mode: modeOf(profile), intent: profile.intent, purposes: profile.purposes ?? [], instructions: profile.instructions ?? '', skills: skills.assigned(profile.id), reasoning: profile.reasoning,
        fallback: profile.fallback ?? [], maximumOutputTokens: profile.limits?.maximumOutputTokens, timeoutSeconds: profile.limits?.timeoutSeconds, disabled: profile.disabled === true
      })).sort((left, right) => left.label.localeCompare(right.label)),
      strayKeys: [...kept].filter(name => name.startsWith(keyPrefix) && !belonging.has(name)).map(name => {
        const owner = Object.values(connections).find(item => name.startsWith(`${keyPrefix}${item.id}`));
        return { id: name, label: owner ? `${owner.label}, earlier address` : `Removed provider ${name.slice(keyPrefix.length, keyPrefix.length + 8)}` };
      })
    };
  }

  /** Carries out a request of the page and says how it ended, when that is not plain from the page. */
  async function handle(request: OwnProviderRequest): Promise<string | undefined> {
    if (!vscode.workspace.isTrusted)
      throw new Error('Trust this workspace to change your providers.');
    switch (request.type) {
      case 'providerLook':
        await look(request).catch(error => {
          listing = { request: request.request, format: request.format ?? 'chat', result: { state: 'failed', reason: error instanceof Error ? error.message : 'The models could not be looked up.' } };
        });
        return undefined;
      case 'providerCopy': {
        const { connection } = await connectionOf(request.connection);
        await vscode.env.clipboard.writeText(connection.endpoint ?? '');
        return 'The address is copied.';
      }
      case 'providerSave':
        return save(request);
      case 'providerFile':
        await imports.choose();
        return undefined;
      case 'providerFileClose':
        imports.forget();
        listing = undefined;
        return undefined;
      case 'providerCheck':
        return check(request.model);
      case 'providerRemove': {
        const { connection, state } = await connectionOf(request.connection);
        typedName(connection.label, request.typed);
        await removeModels(state, modelsOf(state, connection.id).map(provider => provider.id));
        await store.transact({ type: 'connection-remove', connectionId: connection.id });
        await context.secrets.delete(nameOf(connection));
        await remember(keyNamesKey, connection.id, undefined);
        await remember(keyTimesKey, connection.id, undefined);
        changed.fire();
        return `${connection.label} was removed with its models, profiles and key.`;
      }
      case 'providerKeyRemove': {
        const { connection } = await connectionOf(request.connection);
        typedName(connection.label, request.typed);
        await context.secrets.delete(nameOf(connection));
        changed.fire();
        return `The key of ${connection.label} was removed from this computer.`;
      }
      case 'providerStrayKeyRemove': {
        const stray = (await view()).strayKeys.find(item => item.id === request.key);
        if (!stray)
          return 'That key is gone already.';
        typedName(stray.label, request.typed);
        await context.secrets.delete(stray.id);
        return 'The key was removed from this computer.';
      }
      case 'modelRemove': {
        const state = await store.read();
        const provider = state.providers[request.model];
        if (!provider)
          throw new Error('That model was removed meanwhile.');
        typedName(provider.model, request.typed);
        await removeModels(state, [provider.id]);
        changed.fire();
        return `${provider.model} was removed with its profiles. The provider and its key stay.`;
      }
      case 'profileSave':
        return saveProfile(request);
      case 'profileRemove': {
        const profile = (await store.read()).configuration.profiles[request.profile];
        if (!profile)
          throw new Error('That profile was removed meanwhile.');
        typedName(profile.label, request.typed);
        await removeProfiles([profile.id]);
        changed.fire();
        return `${profile.label} was removed. The provider, its model and its key stay.`;
      }
    }
  }

  return {
    changed: changed.event, handle, view,
    /** Whether a provider was ever saved here, so a page knows whether to offer them. */
    async any(): Promise<boolean> {
      await adopting;
      return Object.keys((await store.read()).configuration.connections).length > 0;
    },
    /** The profiles that can be chosen for a message, with what each one lacks. */
    async profiles(): Promise<{
      id: string;
      label: string;
      detail: string;
      available: boolean;
      model: string;
      mode: OwnMode
    }[]> {
      await adopting;
      const [state, kept] = await Promise.all([store.read(), names()]);
      return Object.values(state.configuration.profiles).filter(profile => !profile.disabled).flatMap(profile => {
        const provider = candidates(state, profile)[0];
        const connection = provider && connectionFor(state, provider);
        if (!connection)
          return [];
        const ready = !needsKey(connection) || kept.has(nameOf(connection));
        return [{
          id: profile.id, label: profile.label, available: ready, model: provider.model, mode: modeOf(profile),
          detail: ready ? [provider.model, connection.label === profile.label ? undefined : connection.label, profile.purposes?.join(', '), `Reasoning: ${profile.reasoning ?? 'model default'}`].filter(Boolean).join(' · ') : `${provider.model} · Its key is missing. Add it under Providers.`
        }];
      }).sort((left, right) => left.label.localeCompare(right.label));
    },
    /** Where a message to a profile goes: its own model, then the fallbacks that the developer named for it. */
    async routes(profileId: string): Promise<ModelRoute[]> {
      if (!vscode.workspace.isTrusted)
        throw new Error('Trust this workspace before you use your providers here.');
      const state = await store.read();
      const { profiles } = state.configuration;
      const chosen = profiles[profileId];
      if (!chosen || chosen.disabled)
        return [];
      const chain = [chosen, ...(chosen.fallback ?? []).map(id => profiles[id]).filter(item => item && !item.disabled)];
      // Each profile brings its own skills, after the instructions the developer wrote for it.
      const given = await Promise.all(chain.map(profile => skills.instructions(profile.id)));
      return chain.flatMap((profile, position) => {
        const provider = candidates(state, profile)[0];
        const connection = provider && connectionFor(state, provider);
        const instructions = [profile.instructions, given[position]].filter(Boolean).join('\n\n') || undefined;
        return !connection ? [] : [{
          chosen: position === 0, label: profile.label, style: provider.adapter, endpoint: provider.endpoint, model: provider.model, instructions, maximumOutputTokens: profile.limits?.maximumOutputTokens, reasoning: profile.reasoning,
          silenceMs: profile.limits?.timeoutSeconds ? profile.limits.timeoutSeconds * 1000 : usualSilenceMs, key: () => keyFor(connection),
          ended: (problem: string | undefined) => void record(provider.id, problem ? 'failed' : 'passed', problem ?? answeredMessage).catch(() => undefined)
        }];
      });
    }
  };
}

export type OwnProviders = ReturnType<typeof ownProviders>;

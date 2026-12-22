import { modelAddress, modelHeaders } from './model-wire.js';
import type { ModelStyle } from './model-wire.js';

// Listed models that do not write text: embeddings, speech, images and moderation.
const notText = /(^|[-_.:/])(embed|embedding|whisper|tts|transcribe|dall-e|image|audio|realtime|moderation|search)([-_.:/]|$)/i;
const controls = /[\p{Cc}]/u;

/**
 * What a provider said about its models. `unlisted` means that it offers no list at this address; an entered model ID is
 * then untested until it answers. `refused` means that the key was not accepted. A list never proves that a model works.
 */
export type ModelList =
  | Readonly<{
    state: 'listed';
    models: readonly string[];
    /** Names that the provider shows for an ID, for searching. The ID is what is saved. */
    names: Readonly<Record<string, string>>;
    address: string
  }>
  | Readonly<{
    state: 'failed' | 'refused' | 'unlisted' | 'unreachable';
    reason: string;
    address?: string
  }>;

const typeIt = 'Type the model ID; it stays untested until it answers.';

/**
 * Reads the models that a key can use from the model list of the provider, at the developer's own address. It sends the
 * key and nothing else: no message, no project data and no request that is billed as an answer. A redirect is refused.
 */
export async function listModels(style: ModelStyle, endpoint: string, key: string | undefined, request: typeof fetch = fetch, signal: AbortSignal = AbortSignal.timeout(15_000)): Promise<ModelList> {
  const address = modelAddress({ endpoint, style, model: 'model' }, 'models');
  if (!address)
    return { state: 'unlisted', reason: `This address answers messages and lists no models. ${typeIt}` };
  const text = (value: unknown) => typeof value === 'string' ? value : undefined;
  const found: {
    id?: string;
    name?: string
  }[] = [];
  const size = style === 'anthropic-messages' ? 'limit=1000' : style === 'gemini-generate-content' ? 'pageSize=1000' : '';
  let next = '';
  // A list in pages is followed to its end, at most five pages and 500 models.
  for (let page = 0; page < 5 && found.length < 500; page++) {
    const query = [size, next].filter(Boolean).join('&');
    const response = await request(query ? `${address}?${query}` : address, { method: 'GET', redirect: 'error', signal, headers: { Accept: 'application/json', ...modelHeaders(style, key) } }).catch(() => undefined);
    if (!response?.ok && page)
      break;
    if (!response)
      return { state: 'unreachable', reason: `${new URL(address).host} could not be reached. Check the address and your connection.`, address };
    if (response.status === 401)
      return { state: 'refused', reason: 'The provider did not accept this key.', address };
    // Some services let a key run models without letting it read the list; that is not a wrong key.
    if ([403, 404, 405, 501].includes(response.status))
      return { state: 'unlisted', reason: `The provider lists no models for this key and address. ${typeIt}`, address };
    if (response.status === 429)
      return { state: 'failed', reason: 'The provider is limiting requests. Try again in a minute, or type the model ID.', address };
    if (!response.ok)
      return { state: 'failed', reason: `The provider answered with HTTP ${response.status}. Try again later, or type the model ID.`, address };
    const body = await response.json().catch(() => undefined) as Record<string, unknown> | undefined;
    const entries = (Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : []) as Record<string, unknown>[];
    if (style === 'gemini-generate-content')
      found.push(...entries.filter(item => Array.isArray(item?.supportedGenerationMethods) && item.supportedGenerationMethods.includes('generateContent'))
        .map(item => ({ id: text(item.name)?.replace(/^models\//, ''), name: text(item.displayName) })));
    else
      found.push(...entries.map(item => style === 'ollama' ? { id: text(item?.model) ?? text(item?.name) } : { id: text(item?.id), name: text(item?.display_name) ?? text(item?.name) }));
    const token = style === 'gemini-generate-content' ? text(body?.nextPageToken) : body?.has_more === true ? text(body.last_id) : undefined;
    if (!token)
      break;
    next = `${style === 'gemini-generate-content' ? 'pageToken' : style === 'anthropic-messages' ? 'after_id' : 'after'}=${encodeURIComponent(token)}`;
  }
  const usable = found.filter((item): item is {
    id: string;
    name?: string
  } => Boolean(item.id) && item.id!.length <= 200 && !controls.test(item.id!) && !notText.test(item.id!));
  const models = [...new Set(usable.map(item => item.id))].sort().slice(0, 500);
  if (!models.length)
    return { state: 'unlisted', reason: style === 'ollama' ? 'The server runs, and no model is installed there yet.' : `The provider listed no model that writes text. ${typeIt}`, address };
  return { state: 'listed', models, names: Object.fromEntries(usable.filter(item => item.name && item.name !== item.id && item.name.length <= 200).map(item => [item.id, item.name!])), address };
}

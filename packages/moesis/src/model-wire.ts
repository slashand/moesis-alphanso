import { channel } from 'node:diagnostics_channel';
import { randomUUID } from 'node:crypto';

/**
 * One exchange with a model at the developer's own provider: the saved conversation goes out once, and the answer comes
 * back as it is written. Each API style has its own form on the wire; nothing here names a company, tries a second time,
 * or chooses another address or model.
 */

/** API styles that a provider may speak. The local ones are reached on this computer only and need no key. */
export const modelStyles = ['openai-chat', 'openai-responses', 'anthropic-messages', 'gemini-generate-content', 'ollama', 'openai-chat-local', 'openai-responses-local'] as const;
export type ModelStyle = typeof modelStyles[number];

/** Where a model runs and the key used there. The key is read for one request and never kept. */
export type ModelAccess = Readonly<{
  style: ModelStyle;
  /** The base URL as the developer wrote it, or the complete address of the operation that answers. */
  endpoint: string;
  key?: string;
  model: string
}>;

export type ModelTool = Readonly<{
  name: string;
  description: string;
  /** A JSON schema of the arguments. */
  parameters: Readonly<Record<string, unknown>>
}>;

export type ModelCall = Readonly<{
  id: string;
  name: string;
  /** The arguments as the model wrote them. They are text until the tool checked them. */
  input: unknown
}>;

/** One entry of the conversation. `raw` is what a provider must get back unchanged, such as its signed reasoning. */
export type ModelTurn =
  | Readonly<{
    role: 'user';
    text: string;
    /** Pictures of this message, as PNG in base64. They are in the request only, never in the kept conversation. */
    pictures?: readonly string[]
  }>
  | Readonly<{
    role: 'assistant';
    text: string;
    calls: readonly ModelCall[];
    raw?: unknown
  }>
  | Readonly<{
    role: 'tool';
    results: readonly Readonly<{
      id: string;
      name: string;
      text: string;
      failed: boolean
    }>[]
  }>;

export type ModelRequest = Readonly<{
  system?: string;
  turns: readonly ModelTurn[];
  tools: readonly ModelTool[];
  /** The most the model may write. Without it the provider decides, except where its API requires a number. */
  maximumOutputTokens?: number;
  reasoning?: 'high' | 'low' | 'medium'
}>;

/** Figures that the provider reported. A missing one stays missing. */
export type ModelUsage = {
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  cacheWriteTokens?: number
};

export type ModelReply = {
  text: string;
  calls: ModelCall[];
  /** `limit`: the answer was cut. `refused`: the provider withheld it. */
  end: 'complete' | 'limit' | 'refused' | 'tools';
  raw?: unknown;
  /** The model that the provider says answered. */
  model?: string;
  usage: ModelUsage
};

/**
 * Why no answer came. `not-sent`: nothing reached the provider. `refused`: it answered with an error, so nothing was
 * done. `unknown`: the message left and nobody knows what became of it.
 */
export class ModelFailure extends Error {
  public constructor(public readonly outcome: 'not-sent' | 'refused' | 'unknown', message: string, public readonly status?: number) {
    super(message);
  }
}

export type ModelReader = {
  /** The request is on its way. Called once. */
  sent(): void;
  /** An HTTP success response arrived. This says nothing about comprehension. */
  acknowledged?(): void;
  text(fragment: string): void;
  signal?(kind: 'preparing' | 'heartbeat' | 'summary', summary?: string): void;
  thought(fragment: string): void
};

type Transport = typeof fetch;
type Fields = Record<string, unknown>;

const maximumAnswer = 8 * 1024 * 1024;
/** The Messages API wants a number. This is a working size that current models of that style accept. */
const messagesOutput = 8192;

const object = (value: unknown): Fields => value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown): string => typeof value === 'string' ? value : '';
const count = (value: unknown): number | undefined => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

export const isLocalStyle = (style: ModelStyle): boolean => style === 'ollama' || style === 'openai-chat-local' || style === 'openai-responses-local';

/**
 * Where each hosted API style sends an operation, relative to the base URL that its documentation gives: some bases end
 * with their version already, others are the root of the service, so the operation begins with the version.
 */
const operations: Partial<Record<ModelStyle, {
  version: string;
  answer: string
}>> = {
  'openai-chat': { version: '', answer: '/chat/completions' }, 'openai-responses': { version: '', answer: '/responses' },
  'anthropic-messages': { version: '/v1', answer: '/messages' }, 'gemini-generate-content': { version: '/v1beta', answer: '' }
};

/**
 * The address of one operation. A base URL is kept exactly, including regional and gateway prefixes; a version that it
 * already ends with is not repeated. A complete address is used as written and lists no models.
 */
export function modelAddress({ endpoint, model, style }: Pick<ModelAccess, 'endpoint' | 'model' | 'style'>, operation: 'answer' | 'models'): string | undefined {
  const url = new URL(endpoint);
  if (style === 'ollama')
    return url.origin + (operation === 'answer' ? '/api/chat' : '/api/tags');
  if (isLocalStyle(style))
    return `${url.origin}/v1${operation === 'models' ? '/models' : style === 'openai-chat-local' ? '/chat/completions' : '/responses'}`;
  const { answer, version } = operations[style]!;
  const base = url.pathname.replace(/\/+$/, '');
  if (answer && base.endsWith(version + answer))
    return operation === 'answer' ? url.origin + base : undefined;
  const prefix = url.origin + (version && !base.endsWith(version) ? base + version : base);
  return prefix + (operation === 'models' ? '/models' : style === 'gemini-generate-content' ? `/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse` : answer);
}

/** The headers by which a style identifies the developer's account. */
export function modelHeaders(style: ModelStyle, key: string | undefined): Record<string, string> {
  return style === 'anthropic-messages' ? { 'anthropic-version': '2023-06-01', ...(key ? { 'x-api-key': key } : {}) }
    : !key ? {} : style === 'gemini-generate-content' ? { 'x-goog-api-key': key } : { Authorization: `Bearer ${key}` };
}

const argumentsText = (input: unknown) => typeof input === 'string' ? input : JSON.stringify(input ?? {});
const argumentsObject = (input: unknown): unknown => {
  if (typeof input !== 'string')
    return input ?? {};
  try {
    return JSON.parse(input || '{}');
  } catch {
    return {};
  }
};
/** Arguments that are no valid JSON stay text, so the tool can say so. */
const parsed = (written: string): unknown => {
  try {
    return JSON.parse(written || '{}');
  } catch {
    return written;
  }
};

/** Puts an answer together from the events of one style. */
type Decoder = {
  accept(event: Fields): void;
  finish(): ModelReply
};

type Style = {
  body(access: ModelAccess, request: ModelRequest): Fields;
  decoder(reader: ModelReader): Decoder
};

const incomplete = () => new ModelFailure('unknown', 'The provider stopped before the answer was complete. The message is not sent again by itself.');

/** A picture of a message as the address that the OpenAI styles take. */
const pictureUrl = (data: string): string => `data:image/png;base64,${data}`;

// ---------- Chat Completions ----------
const chat: Style = {
  body: ({ model }, { maximumOutputTokens, reasoning, system, tools, turns }) => ({
    model, stream: true, stream_options: { include_usage: true }, ...(maximumOutputTokens ? { max_tokens: maximumOutputTokens } : {}), ...(reasoning ? { reasoning_effort: reasoning } : {}),
    messages: [...(system ? [{ role: 'system', content: system }] : []), ...turns.flatMap((turn): object[] => turn.role === 'user'
      ? [{ role: 'user', content: turn.pictures?.length ? [{ type: 'text', text: turn.text }, ...turn.pictures.map(data => ({ type: 'image_url', image_url: { url: pictureUrl(data) } }))] : turn.text }]
      : turn.role === 'tool' ? turn.results.map(result => ({ role: 'tool', tool_call_id: result.id, content: result.text }))
        : [{
          role: 'assistant', content: turn.text || (turn.calls.length ? null : ''),
          ...(turn.calls.length ? { tool_calls: turn.calls.map(call => ({ id: call.id, type: 'function', function: { name: call.name, arguments: argumentsText(call.input) } })) } : {})
        }])],
    ...(tools.length ? { tools: tools.map(({ description, name, parameters }) => ({ type: 'function', function: { name, description, parameters } })) } : {})
  }),
  decoder(reader) {
    const reply: ModelReply = { text: '', calls: [], end: 'complete', usage: {} };
    const calls: {
      id: string;
      name: string;
      written: string
    }[] = [];
    let end = '';
    return {
      accept(event) {
        const choice = object(list(event.choices)[0]);
        const delta = object(choice.delta ?? choice.message);
        reply.model = text(event.model) || reply.model;
        const usage = object(event.usage);
        if (event.usage)
          reply.usage = { inputTokens: count(usage.prompt_tokens), outputTokens: count(usage.completion_tokens), cachedTokens: count(object(usage.prompt_tokens_details).cached_tokens) };
        if (text(delta.reasoning_content))
          reader.thought(text(delta.reasoning_content));
        if (text(delta.content)) {
          reply.text += text(delta.content);
          reader.text(text(delta.content));
        }
        for (const [position, value] of list(delta.tool_calls).entries()) {
          reader.signal?.('preparing');
          const part = object(value);
          const call = calls[count(part.index) ?? position] ??= { id: '', name: '', written: '' };
          const { arguments: written, name } = object(part.function);
          call.id = text(part.id) || call.id;
          // Some services repeat the whole name with every piece, others send it once.
          call.name = text(name) && text(name) !== call.name ? call.name + text(name) : call.name;
          call.written += typeof written === 'string' ? written : written ? JSON.stringify(written) : '';
        }
        end = text(choice.finish_reason) || end;
      },
      finish() {
        if (!end)
          throw incomplete();
        reply.calls = calls.filter(Boolean).map(call => ({ id: call.id || `call-${randomUUID()}`, name: call.name, input: parsed(call.written) }));
        reply.end = end === 'length' ? 'limit' : end === 'content_filter' ? 'refused' : reply.calls.length ? 'tools' : 'complete';
        return reply;
      }
    };
  }
};

// ---------- Responses ----------
const responses: Style = {
  body: ({ model }, { maximumOutputTokens, reasoning, system, tools, turns }) => ({
    model, stream: true, store: false, ...(system ? { instructions: system } : {}), ...(maximumOutputTokens ? { max_output_tokens: maximumOutputTokens } : {}),
    ...(reasoning ? { reasoning: { effort: reasoning }, include: ['reasoning.encrypted_content'] } : {}),
    input: turns.flatMap((turn): unknown[] => turn.role === 'user'
      ? [{ role: 'user', content: turn.pictures?.length ? [{ type: 'input_text', text: turn.text }, ...turn.pictures.map(data => ({ type: 'input_image', image_url: pictureUrl(data) }))] : turn.text }]
      : turn.role === 'tool' ? turn.results.map(result => ({ type: 'function_call_output', call_id: result.id, output: result.text }))
        : turn.raw ? list(turn.raw) : [...(turn.text ? [{ role: 'assistant', content: turn.text }] : []),
        ...turn.calls.map(call => ({ type: 'function_call', call_id: call.id, name: call.name, arguments: argumentsText(call.input) }))]),
    ...(tools.length ? { tools: tools.map(({ description, name, parameters }) => ({ type: 'function', name, description, parameters, strict: false })) } : {})
  }),
  decoder(reader) {
    const reply: ModelReply = { text: '', calls: [], end: 'complete', usage: {} };
    let final: Fields | undefined;
    return {
      accept(event) {
        const type = text(event.type);
        if (type === 'response.output_text.delta') {
          reply.text += text(event.delta);
          reader.text(text(event.delta));
        } else if (type === 'response.reasoning_summary_text.delta')
          reader.signal?.('summary', text(event.delta));
        else if (type === 'response.function_call_arguments.delta' || type === 'response.output_item.added' && object(event.item).type === 'function_call')
          reader.signal?.('preparing');
        else if (type === 'response.reasoning_text.delta')
          reader.thought('');
        else if (type === 'response.completed' || type === 'response.incomplete' || type === 'response.failed')
          final = object(event.response);
        else if (!type && event.object === 'response')
          final = event;
      },
      finish() {
        if (!final)
          throw incomplete();
        const output = list(final.output).map(object);
        const usage = object(final.usage);
        const message = output.filter(item => item.type === 'message').flatMap(item => list(item.content).map(object));
        if (final.status === 'failed')
          throw new ModelFailure('refused', text(object(final.error).message) || 'The provider reported that it failed.');
        if (!reply.text) {
          reply.text = message.map(part => text(part.text)).join('');
          if (reply.text)
            reader.text(reply.text);
        }
        reply.model = text(final.model) || undefined;
        reply.usage = { inputTokens: count(usage.input_tokens), outputTokens: count(usage.output_tokens), cachedTokens: count(object(usage.input_tokens_details).cached_tokens) };
        reply.calls = output.filter(item => item.type === 'function_call').map(item => ({ id: text(item.call_id) || text(item.id), name: text(item.name), input: parsed(text(item.arguments)) }));
        // Nothing is stored at the provider, so its own reasoning goes back only when it came in a form that can.
        reply.raw = output.some(item => item.type === 'reasoning' && item.encrypted_content) ? output.map(({ id: _, status: __, ...item }) => item) : undefined;
        const cut = text(object(final.incomplete_details).reason);
        reply.end = message.some(part => part.type === 'refusal') || cut === 'content_filter' ? 'refused' : final.status === 'incomplete' ? 'limit' : reply.calls.length ? 'tools' : 'complete';
        return reply;
      }
    };
  }
};

// ---------- Messages ----------
const cached = { cache_control: { type: 'ephemeral' } };
const messages: Style = {
  body: ({ model }, { maximumOutputTokens = messagesOutput, system, tools, turns }) => ({
    model, stream: true, max_tokens: maximumOutputTokens, ...(system ? { system: [{ type: 'text', text: system, ...cached }] } : {}),
    messages: turns.map((turn, position) => {
      // The conversation so far is marked once, so the provider may reuse it for the next request of the same message.
      const last = position === turns.length - 1 ? cached : {};
      return turn.role === 'user' ? { role: 'user', content: [...(turn.pictures ?? []).map(data => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } })), { type: 'text', text: turn.text, ...last }] }
        : turn.role === 'tool' ? {
          role: 'user', content: turn.results.map((result, at) => ({ type: 'tool_result', tool_use_id: result.id, content: result.text, ...(result.failed ? { is_error: true } : {}), ...(at === turn.results.length - 1 ? last : {}) }))
        } : { role: 'assistant', content: turn.raw ?? [...(turn.text ? [{ type: 'text', text: turn.text }] : []), ...turn.calls.map(call => ({ type: 'tool_use', id: call.id, name: call.name, input: argumentsObject(call.input) }))] };
    }),
    ...(tools.length ? { tools: tools.map(({ description, name, parameters }) => ({ name, description, input_schema: parameters })) } : {})
  }),
  decoder(reader) {
    const reply: ModelReply = { text: '', calls: [], end: 'complete', usage: {} };
    const blocks: Fields[] = [];
    const written: string[] = [];
    let reason = '';
    let complete = false;
    const used = (value: unknown) => {
      const usage = object(value);
      const fresh = count(usage.input_tokens);
      reply.usage.cacheWriteTokens = count(usage.cache_creation_input_tokens) ?? reply.usage.cacheWriteTokens;
      if (fresh !== undefined) {
        reply.usage.cachedTokens = count(usage.cache_read_input_tokens) ?? reply.usage.cachedTokens;
        reply.usage.inputTokens = fresh + (reply.usage.cachedTokens ?? 0) + (reply.usage.cacheWriteTokens ?? 0);
      }
      reply.usage.outputTokens = count(usage.output_tokens) ?? reply.usage.outputTokens;
    };
    return {
      accept(event) {
        const position = count(event.index) ?? 0;
        const delta = object(event.delta);
        const block = blocks[position];
        switch (event.type) {
          case 'ping':
            reader.signal?.('heartbeat');
            break;
          case 'message_start':
            reply.model = text(object(event.message).model) || undefined;
            used(object(event.message).usage);
            break;
          case 'content_block_start':
            if (object(event.content_block).type === 'tool_use')
              reader.signal?.('preparing');
            blocks[position] = { ...object(event.content_block) };
            written[position] = '';
            break;
          case 'content_block_delta':
            if (!block)
              break;
            if (delta.type === 'text_delta') {
              block.text = text(block.text) + text(delta.text);
              reply.text += text(delta.text);
              reader.text(text(delta.text));
            } else if (delta.type === 'thinking_delta') {
              block.thinking = text(block.thinking) + text(delta.thinking);
              reader.thought(text(delta.thinking));
            } else if (delta.type === 'signature_delta')
              block.signature = text(block.signature) + text(delta.signature);
            else if (delta.type === 'input_json_delta') {
              reader.signal?.('preparing');
              written[position] += text(delta.partial_json);
            }
            break;
          case 'message_delta':
            reason = text(delta.stop_reason) || reason;
            used(event.usage);
            break;
          case 'message_stop':
            complete = true;
            break;
          default:
        }
      },
      finish() {
        if (!complete && !reason)
          throw incomplete();
        for (const [position, block] of blocks.entries())
          if (block?.type === 'tool_use') {
            const input = written[position] ? parsed(written[position]) : block.input;
            reply.calls.push({ id: text(block.id), name: text(block.name), input });
            block.input = argumentsObject(input);
          }
        // An empty text block is refused when it comes back.
        const kept = blocks.filter(block => block && !(block.type === 'text' && !text(block.text)));
        reply.raw = kept.length ? kept : undefined;
        reply.end = reason === 'max_tokens' || reason === 'model_context_window_exceeded' ? 'limit' : reason === 'refusal' ? 'refused' : reply.calls.length ? 'tools' : 'complete';
        return reply;
      }
    };
  }
};

// ---------- generateContent ----------
/** The parts of a JSON schema that this API reads. */
const geminiSchema = (value: unknown): unknown => Array.isArray(value) ? value.map(geminiSchema) : value && typeof value === 'object'
  ? Object.fromEntries(Object.entries(value).filter(([name]) => name !== 'additionalProperties').map(([name, item]) => [name, geminiSchema(item)])) : value;

const gemini: Style = {
  body: (_, { maximumOutputTokens, system, tools, turns }) => ({
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    contents: turns.map(turn => turn.role === 'user' ? { role: 'user', parts: [{ text: turn.text }, ...(turn.pictures ?? []).map(data => ({ inlineData: { mimeType: 'image/png', data } }))] }
      : turn.role === 'tool' ? { role: 'user', parts: turn.results.map(result => ({ functionResponse: { name: result.name, response: result.failed ? { error: result.text } : { result: result.text } } })) }
        : { role: 'model', parts: turn.raw ?? [...(turn.text ? [{ text: turn.text }] : []), ...turn.calls.map(call => ({ functionCall: { name: call.name, args: argumentsObject(call.input) } }))] }),
    ...(maximumOutputTokens ? { generationConfig: { maxOutputTokens: maximumOutputTokens } } : {}),
    ...(tools.length ? { tools: [{ functionDeclarations: tools.map(({ description, name, parameters }) => ({ name, description, parameters: geminiSchema(parameters) })) }] } : {})
  }),
  decoder(reader) {
    const reply: ModelReply = { text: '', calls: [], end: 'complete', usage: {} };
    const parts: Fields[] = [];
    let reason = '';
    return {
      accept(event) {
        const candidate = object(list(event.candidates)[0]);
        const usage = object(event.usageMetadata);
        const written = count(usage.candidatesTokenCount);
        reply.model = text(event.modelVersion) || reply.model;
        if (event.usageMetadata)
          reply.usage = { inputTokens: count(usage.promptTokenCount), cachedTokens: count(usage.cachedContentTokenCount), outputTokens: written === undefined ? undefined : written + (count(usage.thoughtsTokenCount) ?? 0) };
        for (const value of list(object(candidate.content).parts)) {
          const part = object(value);
          const previous = parts.at(-1);
          // The pieces of one text become one part again. A signed part goes back exactly as it came.
          if (previous && Object.keys(part).join() === 'text' && Object.keys(previous).join() === 'text')
            previous.text = text(previous.text) + text(part.text);
          else
            parts.push({ ...part });
          if (part.functionCall) {
            reader.signal?.('preparing');
            const { args, name } = object(part.functionCall);
            reply.calls.push({ id: `call-${randomUUID()}`, name: text(name), input: args ?? {} });
          } else if (part.thought)
            reader.thought(text(part.text));
          else if (text(part.text)) {
            reply.text += text(part.text);
            reader.text(text(part.text));
          }
        }
        reason = text(candidate.finishReason) || (text(object(event.promptFeedback).blockReason) ? 'SAFETY' : '') || reason;
      },
      finish() {
        if (!reason)
          throw incomplete();
        reply.raw = parts.length ? parts : undefined;
        reply.end = reason === 'MAX_TOKENS' ? 'limit' : reason !== 'STOP' ? 'refused' : reply.calls.length ? 'tools' : 'complete';
        return reply;
      }
    };
  }
};

// ---------- Ollama ----------
const ollama: Style = {
  body: ({ model }, { maximumOutputTokens, system, tools, turns }) => ({
    model, stream: true, ...(maximumOutputTokens ? { options: { num_predict: maximumOutputTokens } } : {}),
    messages: [...(system ? [{ role: 'system', content: system }] : []), ...turns.flatMap((turn): object[] => turn.role === 'user' ? [{ role: 'user', content: turn.text, ...(turn.pictures?.length ? { images: turn.pictures } : {}) }]
      : turn.role === 'tool' ? turn.results.map(result => ({ role: 'tool', tool_name: result.name, content: result.text }))
        : [{ role: 'assistant', content: turn.text, ...(turn.calls.length ? { tool_calls: turn.calls.map(call => ({ function: { name: call.name, arguments: argumentsObject(call.input) } })) } : {}) }])],
    ...(tools.length ? { tools: tools.map(({ description, name, parameters }) => ({ type: 'function', function: { name, description, parameters } })) } : {})
  }),
  decoder(reader) {
    const reply: ModelReply = { text: '', calls: [], end: 'complete', usage: {} };
    let done = false;
    let reason = '';
    return {
      accept(event) {
        const message = object(event.message);
        reply.model = text(event.model) || reply.model;
        if (text(message.thinking))
          reader.thought(text(message.thinking));
        if (text(message.content)) {
          reply.text += text(message.content);
          reader.text(text(message.content));
        }
        for (const value of list(message.tool_calls)) {
          reader.signal?.('preparing');
          const { arguments: input, name } = object(object(value).function);
          reply.calls.push({ id: `call-${randomUUID()}`, name: text(name), input: typeof input === 'string' ? parsed(input) : input ?? {} });
        }
        if (event.done === true) {
          done = true;
          reason = text(event.done_reason);
          reply.usage = { inputTokens: count(event.prompt_eval_count), outputTokens: count(event.eval_count) };
        }
      },
      finish() {
        if (!done)
          throw incomplete();
        reply.end = reason === 'length' ? 'limit' : reply.calls.length ? 'tools' : 'complete';
        return reply;
      }
    };
  }
};

const styles: Record<ModelStyle, Style> = {
  'openai-chat': chat, 'openai-chat-local': chat, 'openai-responses': responses, 'openai-responses-local': responses, 'anthropic-messages': messages, 'gemini-generate-content': gemini, ollama
};

/** Takes the key, and anything that looks like one, out of words that the provider wrote. */
export const withoutKey = (words: string, key: string | undefined): string => (key ? words.replaceAll(key, '[key]') : words).replace(/\b(?:sk|key|api)[-_][\w*.-]{6,}/gi, '[key]');

/** What the provider said about an error, in one line and without the key. */
async function reason(response: Response, key: string | undefined): Promise<string> {
  const body = (await response.text().catch(() => '')).slice(0, 20_000);
  let said = '';
  try {
    const value = JSON.parse(body) as unknown;
    const answer = object(Array.isArray(value) ? value[0] : value);
    said = text(object(answer.error).message) || text(answer.error) || text(answer.message);
  } catch {
    // A page instead of an answer explains nothing.
  }
  return withoutKey(said.replace(/\s+/g, ' ').trim(), key).slice(0, 400);
}

async function refusal(response: Response, access: ModelAccess, withTools: boolean): Promise<ModelFailure> {
  const said = await reason(response, access.key);
  const { status } = response;
  const words = status === 401 ? 'The provider did not accept the key of this connection.' : status === 403 ? 'The provider refused this key or this model.' : status === 404 ? 'The provider does not know this model or address.'
    : status === 429 ? 'The provider is limiting requests, or the account has no credit left.' : status >= 500 ? `The provider has a problem of its own (HTTP ${status}).` : `The provider refused the request (HTTP ${status}).`;
  const tools = withTools && status >= 400 && status < 500 && /\b(?:tool|function)s?\b/i.test(said) ? ' This model may not be able to use tools. The mode “Discuss” works without them.' : '';
  return new ModelFailure('refused', `${words}${said && status !== 401 ? ` It said: ${said}` : ''}${tools}`, status);
}

/** Codes of a connection that was never made, so nothing can have arrived. */
const neverConnected = new Set(['CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'ERR_TLS_CERT_ALTNAME_INVALID', 'UND_ERR_CONNECT_TIMEOUT']);

function connectionCode(error: unknown): string | undefined {
  let cause = error as {
    cause?: unknown;
    code?: unknown;
    errors?: unknown[]
  } | undefined;
  for (let depth = 0; cause && depth < 5; depth++) {
    if (typeof cause.code === 'string')
      return cause.code;
    cause = (cause.cause ?? cause.errors?.[0]) as typeof cause;
  }
  return undefined;
}

/** Reads an answer piece by piece. Both server-sent events and one JSON value per line are understood. */
async function read(response: Response, decoder: Decoder, alive: () => void): Promise<void> {
  const bytes = new TextDecoder();
  const events = (response.headers.get('content-type') ?? '').includes('text/event-stream');
  let buffer = '';
  let size = 0;
  let data: string[] = [];
  const deliver = () => {
    const value = data.join('\n').trim();
    data = [];
    if (!value || value === '[DONE]')
      return;
    const event = object(JSON.parse(value));
    if (event.error || event.type === 'error')
      throw new ModelFailure('unknown', `The provider ended the answer with an error. ${withoutKey(text(object(event.error).message) || text(event.error), undefined).slice(0, 300)}`.trim());
    decoder.accept(event);
  };
  const line = (value: string) => {
    if (!value.trim())
      deliver();
    else if (value.startsWith('data:'))
      data.push(value.slice(5).trimStart());
    else if (!events && value.trimStart().startsWith('{')) {
      data.push(value);
      deliver();
    }
  };
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    alive();
    if ((size += chunk.length) > maximumAnswer)
      throw new ModelFailure('unknown', 'The answer is larger than Moesis accepts.');
    buffer += bytes.decode(chunk, { stream: true });
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
      line(buffer.slice(0, end).replace(/\r$/, ''));
      buffer = buffer.slice(end + 1);
    }
  }
  line(buffer + bytes.decode());
  deliver();
}

/** Serialize with the same encoder for both the authorized baseline and final transport body. */
export function serializeModelRequest(access: ModelAccess, request: ModelRequest): string {
  return JSON.stringify(styles[access.style].body(access, request));
}

/**
 * Sends one request, once, to the address of the access and nowhere else, and reads the answer as it arrives. A redirect
 * is refused, because the key belongs to this address. `silenceMs` is how long the provider may say nothing.
 */
export async function askModel(access: ModelAccess, request: ModelRequest, reader: ModelReader, signal: AbortSignal, silenceMs: number, transport: Transport = fetch, prepared?: { take(): string }): Promise<ModelReply> {
  const address = modelAddress(access, 'answer')!;
  const style = styles[access.style];
  const silence = new AbortController();
  let timer = setTimeout(() => silence.abort(), silenceMs);
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => silence.abort(), silenceMs);
  };
  let sent = false;
  try {
    if (signal.aborted)
      throw new ModelFailure('not-sent', 'You stopped it.');
    const decoder = style.decoder(reader);
    channel('moesis.transport').publish('provider-request');
    const answering = transport(address, {
      method: 'POST', redirect: 'error', body: prepared ? prepared.take() : serializeModelRequest(access, request), signal: AbortSignal.any([signal, silence.signal]),
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json', ...modelHeaders(access.style, access.key) }
    });
    sent = true;
    reader.sent();
    const response = await answering;
    alive();
    if (!response.ok)
      throw await refusal(response, access, request.tools.length > 0);
    reader.acknowledged?.();
    if (access.style !== 'ollama' && (response.headers.get('content-type') ?? '').includes('application/json'))
      decoder.accept(object(await response.json()));
    else
      await read(response, decoder, alive);
    return decoder.finish();
  } catch (error) {
    if (error instanceof ModelFailure)
      throw error;
    const code = connectionCode(error);
    if (!sent || code && neverConnected.has(code))
      throw new ModelFailure('not-sent', `${new URL(address).host} could not be reached${code ? ` (${code})` : ''}. Check the address of the provider and your connection.`);
    if (signal.aborted)
      throw new ModelFailure('unknown', 'You stopped it.');
    throw new ModelFailure('unknown', silence.signal.aborted ? `The provider said nothing for ${Math.round(silenceMs / 1000)} seconds.` : 'The connection to the provider broke off before the answer was complete.');
  } finally {
    clearTimeout(timer);
  }
}

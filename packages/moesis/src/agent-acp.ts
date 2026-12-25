import { pathToFileURL } from 'node:url';
import { AgentFailure, wire } from './agent-contract.js';
import type {
  AgentChoice, AgentConnection, AgentDefinition, AgentEnd, AgentEvent, AgentHandler, AgentMessage, AgentMode, AgentQuestion, AgentQuiet, AgentSession, AgentSessionOptions, AgentToolKind, AgentToolState, AgentUsage
} from './agent-contract.js';
import { AgentClosed, AgentPeer, AgentRefusal, greet } from './agent-process.js';

const { count, list, record, tail, text } = wire;
const protocolVersion = 1;
const answerMs = 60_000;
const signInNeeded = -32000;

const effects: Readonly<Record<string, AgentChoice['effect']>> = { allow_always: 'allow-always', allow_once: 'allow', reject_always: 'deny', reject_once: 'deny' };
const ends: Readonly<Record<string, AgentEnd['outcome']>> = { cancelled: 'stopped', end_turn: 'completed', max_tokens: 'limit', max_turn_requests: 'limit', refusal: 'refused' };
const kinds: Readonly<Record<string, AgentToolKind>> = {
  delete: 'delete', edit: 'edit', execute: 'execute', fetch: 'fetch', move: 'edit', read: 'read', search: 'search', think: 'think'
};
const states: Readonly<Record<string, AgentToolState>> = { completed: 'completed', failed: 'failed', cancelled: 'stopped', denied: 'denied', in_progress: 'running', pending: 'pending' };

function pathsOf(call: Record<string, unknown>): string[] {
  const found = [...list(call.locations), ...list(call.content).filter(item => record(item).type === 'diff')].map(item => text(record(item).path, 4096));
  return [...new Set(found.filter(item => item !== undefined))];
}

function usageOf(value: unknown): AgentUsage | undefined {
  const usage = record(value);
  const inputTokens = count(usage.inputTokens);
  const outputTokens = count(usage.outputTokens);
  return inputTokens === undefined && outputTokens === undefined ? undefined : { inputTokens, outputTokens, cachedTokens: count(usage.cachedReadTokens) };
}

/** The text that a tool call printed or returned so far. */
function outputOf(call: Record<string, unknown>): string | undefined {
  const pieces = list(call.content).map(record).filter(item => item.type === 'content').map(item => tail(record(item.content).text));
  return pieces.filter(Boolean).join('\n') || undefined;
}

/** The sign of life that Qwen Code sends while a command prints nothing. Other agents send none. */
function quietOf(call: Record<string, unknown>): AgentQuiet | undefined {
  const progress = record(record(call._meta).shellProgress);
  return progress.type === 'shell_progress' ? { lines: count(progress.totalLines), limitMs: count(progress.timeoutMs), silentMs: count(progress.lastOutputAgeMs) } : undefined;
}

/** Qwen sends questions through ACP permissions. Preserve the original indexes or decline the entire form. */
function userQuestions(input: unknown): AgentQuestion[] | undefined {
  if (!Array.isArray(input) || !input.length || input.length > 4)
    return;
  const questions: AgentQuestion[] = [];
  for (const [index, raw] of input.entries()) {
    const { header, question, options, multiSelect } = record(raw);
    if (typeof question !== 'string' || !question.trim() || question.length > 4000 ||
      !Array.isArray(options) || options.length < 2 || options.length > 4 ||
      (multiSelect !== undefined && typeof multiSelect !== 'boolean'))
      return;
    const labels = new Set<string>();
    const choices = [];
    for (const option of options) {
      const { label, description } = record(option);
      if (typeof label !== 'string' || !label.trim() || label.length > 4000 || labels.has(label) ||
        (description !== undefined && (typeof description !== 'string' || description.length > 4000)))
        return;
      labels.add(label);
      choices.push({ label, detail: description });
    }
    questions.push({
      id: String(index), title: text(header, 200) ?? '', text: question, options: choices, multiple: multiSelect === true, free: true, secret: false
    });
  }
  return questions;
}

/** Reads one report of the agent. A kind that this version does not know is left out. */
function eventOf(update: Record<string, unknown>): AgentEvent | undefined {
  switch (update.sessionUpdate) {
    case 'agent_message_chunk':
    case 'agent_thought_chunk': {
      const content = record(update.content);
      return content.type === 'text' && typeof content.text === 'string' ? { type: update.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thought', text: update.sessionUpdate === 'agent_message_chunk' ? content.text : '' } : undefined;
    }
    case 'current_mode_update': {
      const mode = text(update.currentModeId);
      return mode ? { type: 'mode', mode } : undefined;
    }
    case 'plan':
      return {
        type: 'plan', steps: list(update.entries).map(record).map(item => ({
          text: text(item.content) ?? '', state: item.status === 'completed' ? 'completed' as const : item.status === 'in_progress' ? 'running' as const : 'pending' as const
        })).filter(item => item.text)
      };
    case 'tool_call':
    case 'tool_call_update': {
      const id = text(update.toolCallId);
      const paths = pathsOf(update);
      const input = record(update.rawInput);
      const resource = text(input.file_path ?? input.filePath ?? input.path, 4096);
      if (!paths.length && resource)
        paths.push(resource);
      const command = text(input.command, 6000);
      const raw = record(update.rawOutput);
      const stdout = raw.stdout ?? raw.text ?? raw.output;
      const output = outputOf(update) ?? tail(update.rawOutput) ?? (typeof stdout === 'string' ? tail(stdout) ?? '' : undefined) ??
        (update.rawOutput === '' || list(update.content).some(item => record(record(item).content).text === '') ? '' : undefined);
      const exitCode = record(update.rawOutput).exitCode;
      const change = list(update.content).map(record).find(item => item.type === 'diff');
      const diff = change && typeof change.newText === 'string' && (typeof change.oldText === 'string' || change.oldText === null)
        ? 'Before\n' + String(change.oldText ?? '').slice(0, 3000) + '\nAfter\n' + change.newText.slice(0, 3000)
        : undefined;
      return id ? {
        type: 'tool', id, title: text(update.title, 400), kind: update.kind === undefined ? undefined : kinds[String(update.kind)] ?? 'other',
        state: states[String(update.status)], ...(paths.length ? { paths } : {}), ...(command ? { command } : {}),
        ...(output !== undefined ? { output } : {}),
        ...(typeof raw.stderr === 'string' ? { error: tail(raw.stderr) } : {}),
        ...(typeof raw.summary === 'string' ? { summary: tail(raw.summary) } : {}),
        ...(raw.truncated === true || typeof stdout === 'string' && (output?.length ?? 0) < stdout.length ? { truncated: true } : {}), ...(typeof exitCode === 'number' && Number.isSafeInteger(exitCode) ? { exitCode } : {}),
        ...(diff ? { diff } : {}), ...(quietOf(update) ? { quiet: quietOf(update) } : {})
      } : undefined;
    }
    case 'usage_update': {
      const cost = record(update.cost);
      return { type: 'usage', usage: { contextTokens: count(update.used), contextLimit: count(update.size), costUsd: cost.currency === 'USD' ? count(cost.amount) : undefined } };
    }
    default:
      return undefined;
  }
}

const signInAdvice = (label: string) => `${label} is not signed in. Sign in with ${label} itself, then send the message again.`;

/** A refusal of the agent as a reason for the developer. */
function explain(label: string, error: unknown): AgentFailure {
  if (error instanceof AgentFailure)
    return error;
  if (error instanceof AgentRefusal && error.code === signInNeeded)
    return new AgentFailure('sign-in', signInAdvice(label));
  return new AgentFailure('failed', `${label} could not start a conversation. ${error instanceof Error ? error.message : ''}`.trim());
}

type OpenSession = {
  handler: AgentHandler;
  /** A message of this window is on its way, so reports belong to it. */
  live: boolean;
  generation?: Set<string>;
  prompt?: string;
  update(value: Record<string, unknown>): void
};

/** Connects to an agent that speaks the Agent Client Protocol. The agent reads and writes files itself, under its own rules. */
export async function connectAcp(definition: AgentDefinition, cwd: string, client: {
  name: string;
  version: string
}, environment?: NodeJS.ProcessEnv): Promise<AgentConnection> {
  const { label } = definition;
  const open = new Map<string, OpenSession>();
  let qwen = false;

  function notified(method: string, params: unknown): void {
    const { sessionId, update } = record(params);
    const session = open.get(String(sessionId));
    if (method !== 'session/update' || !session)
      return;
    const value = record(update);
    if (value.sessionUpdate === 'config_option_update' || value.sessionUpdate === 'current_mode_update')
      return session.update(value);
    const event = eventOf(value);
    // Some agents first repeat a conversation that goes on. The page has it already.
    if (event && (session.live || event.type === 'mode' || event.type === 'usage'))
      session.handler.event(event);
  }

  async function asked(method: string, params: unknown, id: string): Promise<unknown> {
    const body = record(params);
    const session = typeof body.sessionId === 'string' ? open.get(body.sessionId) : undefined;
    const generation = session?.generation;
    const drain = method === '_craft/drainMidTurnQueue' || method === 'craft/drainMidTurnQueue';
    const empty = { items: [], hasQueuedPrompt: false };
    if (!generation || !session?.live || generation.has(id))
      return drain ? empty : { outcome: { outcome: 'cancelled' } };
    generation.add(id);
    if (drain) {
      const prompt = text(body.promptId, 512);
      if (!qwen || !prompt || (session.prompt && prompt !== session.prompt))
        return empty;
      session.prompt = prompt;
      const item = await session.handler.drain?.().catch(() => undefined);
      return item && session.live && session.generation === generation
        ? { items: [{ content: [{ type: 'text', text: item.text }], displayText: item.text }], hasQueuedPrompt: false } : empty;
    }
    if (method !== 'session/request_permission' || !session)
      throw new AgentRefusal('Unknown request', -32601);
    const call = record(body.toolCall);
    const meta = record(call._meta);
    const canonical = meta.qwenInteractionKind === 'user_question';
    const identified = meta.toolName === 'ask_user_question' || canonical;
    if (identified && !qwen && call.kind === 'think') {
      session.handler.event({ type: 'notice', text: label + ' used an unsupported question format. Cancelled. Ask for the question in plain text.' });
      return { outcome: { outcome: 'cancelled' } };
    }
    const builtin = qwen && meta.toolName === 'ask_user_question' && (call.kind === 'think' || call.kind === 'ask_user_question') &&
      !meta.mcpServerName && !meta.serverName && !call.serverName && !meta.mcp && Boolean(text(call.toolCallId, 500));
    if (builtin) {
      const cancelled = { outcome: { outcome: 'cancelled' } };
      const questions = userQuestions(canonical ? meta.qwenQuestions ?? record(call.rawInput).questions : record(call.rawInput).questions);
      const submit = list(body.options).map(record).filter(item => item.optionId === 'proceed_once');
      if ((!canonical && meta.qwenInteractionKind !== undefined) || list(body.options).length !== 2 ||
        !list(body.options).map(record).some(item => item.kind === 'reject_once') || !questions || submit.length !== 1 || submit[0].kind !== 'allow_once' || !session.live) {
        session.handler.event({ type: 'notice', text: label + ' sent an incomplete question. Moesis cancelled it without sending an answer. Review the original session or ask for the question again in plain text.' });
        return cancelled;
      }
      const reply = await session.handler.request({
        id, kind: 'question', title: text(call.title, 1000) ?? 'Your input is needed', paths: [], choices: [], questions
      }).catch(() => undefined);
      if (session.generation !== generation || !session.live || !reply?.answers || reply.choice !== undefined || Object.keys(reply.answers).length !== questions.length)
        return cancelled;
      // The Qwen ACP extension expects a sibling of outcome, keyed by zero-based question number.
      const answers: Record<string, string> = {};
      for (const question of questions) {
        const values = reply.answers[question.id];
        if (!Array.isArray(values) || !values.length || values.length > question.options.length ||
          values.some(value => typeof value !== 'string' || !value.trim() || value.length > 4000) ||
          values.length > 1 && (!question.multiple || new Set(values).size !== values.length ||
            values.some(value => !question.options.some(option => option.label === value))))
          return cancelled;
        answers[question.id] = values.join(', ');
      }
      return { outcome: { outcome: 'selected', optionId: 'proceed_once' }, answers };
    }
    if (qwen && (canonical || /^Ask user \d+ questions?/i.test(String(call.title))) && call.kind === 'think' && !meta.toolName) {
      session.handler.event({ type: 'notice', text: label + ' omitted the question details. Cancelled. Ask for the question in plain text.' });
      return { outcome: { outcome: 'cancelled' } };
    }
    const choices = list(body.options).map(record).map(option => ({
      id: String(option.optionId), label: text(option.name, 200) ?? String(option.optionId), effect: effects[String(option.kind)] ?? 'other' as const
    }));
    const reply = await session.handler.request({
      id, kind: 'permission', title: text(call.title, 1000) ?? 'Use a tool', detail: text(record(call.rawInput).command), paths: pathsOf(call), choices, questions: []
    }).catch(() => undefined);
    return { outcome: session.generation === generation && session.live && reply?.choice && choices.some(item => item.id === reply.choice) ? { outcome: 'selected', optionId: reply.choice } : { outcome: 'cancelled' } };
  }

  const peer = new AgentPeer(definition.command, definition.args, cwd, notified, asked, environment);
  let agent: AgentConnection['agent'];
  let capabilities: Record<string, unknown>;
  try {
    const hello = record(await greet(peer, label, {
      protocolVersion, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: client.name, title: 'Moesis', version: client.version }
    }));
    if (hello.protocolVersion !== protocolVersion)
      throw new AgentFailure('incompatible', `${label} speaks another version of the Agent Client Protocol. Update the agent.`);
    capabilities = record(hello.agentCapabilities);
    const info = record(hello.agentInfo);
    qwen = info.name === 'qwen-code' && /^0\.24\./.test(String(info.version));
    agent = { name: text(info.title, 100) ?? text(info.name, 100) ?? label, version: text(info.version, 60) };
  } catch (error) {
    peer.dispose();
    throw explain(label, error);
  }

  async function begin({ cwd: folder, resume, tools }: AgentSessionOptions, handler: AgentHandler) {
    const mcpServers = tools.map(({ args, command, env, name }) => ({ name, command, args, env: Object.entries(env).map(([key, value]) => ({ name: key, value })) }));
    const going = record(capabilities.sessionCapabilities).resume != null ? 'session/resume' : capabilities.loadSession === true ? 'session/load' : undefined;
    if (resume && going) {
      const updates: Record<string, unknown>[] = [];
      open.set(resume, { handler, live: false, update: value => updates.push(value) });
      try {
        return { body: record(await peer.call(going, { sessionId: resume, cwd: folder, mcpServers }, answerMs)), continued: true, id: resume, updates };
      } catch (error) {
        open.delete(resume);
        if (!(error instanceof AgentRefusal) || error.code !== -32002)
          throw error;
        // The agent no longer has that conversation. A new one starts, and the page says so.
      }
    }
    const body = record(await peer.call('session/new', { cwd: folder, mcpServers }, answerMs));
    const id = text(body.sessionId, 400);
    if (!id)
      throw new AgentFailure('incompatible', `${label} started a conversation without an identity. Update the agent.`);
    return { body, continued: false, id, updates: [] };
  }

  return {
    agent, closed: peer.closed,
    dispose: () => peer.dispose(),
    async open(options, handler): Promise<AgentSession> {
      const { body, continued, id, updates } = await begin(options, handler).catch((error: unknown) => {
        throw explain(label, error);
      });
      const legacy = record(body.modes);
      const models = record(body.models);
      let model = text(list(models.availableModels).map(record).find(item => item.modelId === models.currentModelId)?.name, 200) ?? text(models.currentModelId, 200);
      let modes: AgentMode[] = [];
      let mode: string | undefined;
      let configId: string | undefined;
      let configured = false;
      let revision = 0;
      let changing = false;
      function readModes(values: unknown, current: unknown, field: 'id' | 'value') {
        const seen = new Set<string>();
        modes = list(values).map(record).flatMap(item => Array.isArray(item.options) ? item.options.map(record) : [item]).flatMap(item => {
          const id = text(item[field], 110);
          if (!id || id !== item[field] || seen.has(id))
            return [];
          seen.add(id);
          const name = text(item.name, 100) ?? id;
          const unrestricted = /^(?:yolo|bypass[-_ ]?permissions?)$/i.test(id) || /^yolo$/i.test(name);
          return [{ id, label: unrestricted ? 'Full access' : name, detail: unrestricted ?
            `Approves every tool without asking. ${label} calls this mode ${name}.` : text(item.description, 400) }];
        });
        mode = modes.find(item => item.id === current)?.id;
      }
      function configure(values: unknown) {
        configured = true;
        const items = list(values).map(record).filter(item => item.type === 'select');
        const setting = items.find(item => item.category === 'mode');
        configId = text(setting?.id, 200);
        readModes(configId ? setting?.options : [], setting?.currentValue, 'value');
        const selector = items.find(item => item.category === 'model');
        model = text(selector?.currentValue, 200);
      }
      if (Array.isArray(body.configOptions))
        configure(body.configOptions);
      else
        readModes(legacy.availableModes, legacy.currentModeId, 'id');
      const session: OpenSession = {
        handler, live: false, update(value) {
          if (value.sessionUpdate === 'config_option_update' && Array.isArray(value.configOptions))
            configure(value.configOptions);
          else if (!configured && value.sessionUpdate === 'current_mode_update')
            mode = modes.find(item => item.id === value.currentModeId)?.id;
          else
            return;
          revision++;
          handler.event({ type: 'mode', mode: mode ?? '' });
        }
      };
      if (open.get(id)?.live)
        throw new AgentFailure('failed', 'This session already owns a run. Review it in the original session.');
      open.set(id, session);
      for (const update of updates)
        session.update(update);
      return {
        inputWindow: qwen ? 'pull' : undefined,
        // The agent says in its first answer whether a prompt may hold a picture.
        pictures: record(capabilities.promptCapabilities).image === true,
        id, continued,
        get model() {
          return model;
        },
        get modes() {
          return modes;
        },
        get mode() {
          return mode;
        },
        async send(message: AgentMessage, sent: () => void): Promise<AgentEnd> {
          if (session.live || open.get(id) !== session)
            return { outcome: 'failed', detail: 'This session is busy.' };
          if (message.pictures?.length && record(capabilities.promptCapabilities).image !== true)
            throw new AgentFailure('incompatible', `${label} takes no pictures inside a message.`);
          session.generation = new Set();
          session.prompt = undefined;
          session.live = true;
          const answer = peer.call('session/prompt', {
            sessionId: id, prompt: [{ type: 'text', text: message.text }, ...message.notes.map(note => ({ type: 'text', text: note.text })), ...(message.pictures ?? []).map(data => ({ type: 'image', mimeType: 'image/png', data })), ...message.references.map(({ name, path }) => ({ type: 'resource_link', name, uri: pathToFileURL(path).href }))]
          });
          sent();
          try {
            const result = record(await answer);
            return { outcome: ends[String(result.stopReason)] ?? 'unknown', usage: usageOf(result.usage) };
          } catch (error) {
            if (error instanceof AgentClosed)
              return { outcome: 'unknown', detail: error.message };
            if (error instanceof AgentRefusal && error.code === signInNeeded)
              return { outcome: 'sign-in', detail: signInAdvice(label) };
            return { outcome: 'failed', detail: error instanceof Error ? error.message.slice(0, 1000) : undefined };
          } finally {
            session.live = false;
            session.generation = undefined;
          }
        },
        async setMode(next) {
          if (changing || open.get(id) !== session || !modes.some(item => item.id === next))
            throw new AgentFailure('failed', 'This mode is no longer available.');
          changing = true;
          const before = revision;
          try {
            if (configId) {
              const response = record(await peer.call('session/set_config_option', { sessionId: id, configId, value: next }, answerMs));
              if (!Array.isArray(response.configOptions))
                throw new AgentFailure('failed', 'The agent did not confirm this mode.');
              if (revision === before)
                configure(response.configOptions);
            } else {
              await peer.call('session/set_mode', { sessionId: id, modeId: next }, answerMs);
              if (revision === before)
                mode = next;
            }
            if (mode !== next || open.get(id) !== session)
              throw new AgentFailure('failed', 'The agent did not confirm this mode.');
          } catch (error) {
            if (error instanceof AgentRefusal && error.code === signInNeeded)
              throw new AgentFailure('sign-in', signInAdvice(label));
            throw new AgentFailure('failed', 'Mode change not confirmed. Check the active session.');
          } finally {
            changing = false;
          }
        },
        async stop() {
          if (open.get(id) === session && session.live && session.generation) {
            session.generation = undefined;
            peer.notify('session/cancel', { sessionId: id });
          }
        }
      };
    }
  };
}

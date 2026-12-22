import { pathToFileURL } from 'node:url';
import { AgentFailure, wire } from './agent-contract.js';
import type {
  AgentChoice, AgentConnection, AgentDefinition, AgentEnd, AgentEvent, AgentHandler, AgentMessage, AgentMode, AgentQuiet, AgentSession, AgentSessionOptions, AgentToolKind, AgentToolState, AgentUsage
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
const states: Readonly<Record<string, AgentToolState>> = { completed: 'completed', failed: 'failed', in_progress: 'running', pending: 'pending' };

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

/** Reads one report of the agent. A kind that this version does not know is left out. */
function eventOf(update: Record<string, unknown>): AgentEvent | undefined {
  switch (update.sessionUpdate) {
    case 'agent_message_chunk':
    case 'agent_thought_chunk': {
      const content = record(update.content);
      return content.type === 'text' && typeof content.text === 'string' ? { type: update.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thought', text: content.text } : undefined;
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
      return id ? {
        type: 'tool', id, title: text(update.title, 400), kind: update.kind === undefined ? undefined : kinds[String(update.kind)] ?? 'other',
        state: states[String(update.status)], ...(paths.length ? { paths } : {}), ...(outputOf(update) ? { output: outputOf(update) } : {}), ...(quietOf(update) ? { quiet: quietOf(update) } : {})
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
  mode(id: string): void
};

/** Connects to an agent that speaks the Agent Client Protocol. The agent reads and writes files itself, under its own rules. */
export async function connectAcp(definition: AgentDefinition, cwd: string, client: {
  name: string;
  version: string
}, environment?: NodeJS.ProcessEnv): Promise<AgentConnection> {
  const { label } = definition;
  const open = new Map<string, OpenSession>();

  function notified(method: string, params: unknown): void {
    const { sessionId, update } = record(params);
    const session = open.get(String(sessionId));
    if (method !== 'session/update' || !session)
      return;
    const event = eventOf(record(update));
    if (event?.type === 'mode')
      session.mode(event.mode);
    // Some agents first repeat a conversation that goes on. The page has it already.
    if (event && (session.live || event.type === 'mode' || event.type === 'usage'))
      session.handler.event(event);
  }

  async function asked(method: string, params: unknown, id: string): Promise<unknown> {
    const body = record(params);
    const session = open.get(String(body.sessionId));
    if (method !== 'session/request_permission' || !session)
      throw new AgentRefusal('Unknown request', -32601);
    const call = record(body.toolCall);
    const choices = list(body.options).map(record).map(option => ({
      id: String(option.optionId), label: text(option.name, 200) ?? String(option.optionId), effect: effects[String(option.kind)] ?? 'other' as const
    }));
    const reply = await session.handler.request({
      id, kind: 'permission', title: text(call.title, 1000) ?? 'Use a tool', detail: text(record(call.rawInput).command), paths: pathsOf(call), choices, questions: []
    }).catch(() => undefined);
    return { outcome: reply?.choice && choices.some(item => item.id === reply.choice) ? { outcome: 'selected', optionId: reply.choice } : { outcome: 'cancelled' } };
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
    agent = { name: text(info.title, 100) ?? text(info.name, 100) ?? label, version: text(info.version, 60) };
  } catch (error) {
    peer.dispose();
    throw explain(label, error);
  }

  async function begin({ cwd: folder, resume, tools }: AgentSessionOptions, handler: AgentHandler) {
    const mcpServers = tools.map(({ args, command, env, name }) => ({ name, command, args, env: Object.entries(env).map(([key, value]) => ({ name: key, value })) }));
    const going = 'resume' in record(capabilities.sessionCapabilities) ? 'session/resume' : capabilities.loadSession === true ? 'session/load' : undefined;
    if (resume && going) {
      open.set(resume, { handler, live: false, mode: () => undefined });
      try {
        return { body: record(await peer.call(going, { sessionId: resume, cwd: folder, mcpServers }, answerMs)), continued: true, id: resume };
      } catch (error) {
        open.delete(resume);
        if (error instanceof AgentRefusal && error.code === signInNeeded || error instanceof AgentClosed)
          throw error;
        // The agent no longer has that conversation. A new one starts, and the page says so.
      }
    }
    const body = record(await peer.call('session/new', { cwd: folder, mcpServers }, answerMs));
    const id = text(body.sessionId, 400);
    if (!id)
      throw new AgentFailure('incompatible', `${label} started a conversation without an identity. Update the agent.`);
    return { body, continued: false, id };
  }

  return {
    agent, closed: peer.closed,
    dispose: () => peer.dispose(),
    async open(options, handler): Promise<AgentSession> {
      const { body, continued, id } = await begin(options, handler).catch((error: unknown) => {
        throw explain(label, error);
      });
      const { availableModes, currentModeId } = record(body.modes);
      const modes: AgentMode[] = list(availableModes).map(record).map(item => ({ id: String(item.id), label: text(item.name, 100) ?? String(item.id), detail: text(item.description, 400) }));
      let mode = text(currentModeId);
      const session: OpenSession = {
        handler, live: false, mode(next) {
          mode = next;
        }
      };
      open.set(id, session);
      const { availableModels, currentModelId } = record(body.models);
      const model = list(availableModels).map(record).find(item => item.modelId === currentModelId);
      return {
        id, continued, model: text(model?.name, 200) ?? text(currentModelId, 200), modes,
        get mode() {
          return mode;
        },
        async send(message: AgentMessage, sent: () => void): Promise<AgentEnd> {
          session.live = true;
          const answer = peer.call('session/prompt', {
            sessionId: id, prompt: [{ type: 'text', text: message.text }, ...message.notes.map(note => ({ type: 'text', text: note.text })), ...message.references.map(({ name, path }) => ({ type: 'resource_link', name, uri: pathToFileURL(path).href }))]
          });
          sent();
          try {
            const result = record(await answer);
            return { outcome: ends[String(result.stopReason)] ?? 'completed', usage: usageOf(result.usage) };
          } catch (error) {
            if (error instanceof AgentClosed)
              return { outcome: 'unknown', detail: error.message };
            if (error instanceof AgentRefusal && error.code === signInNeeded)
              return { outcome: 'sign-in', detail: signInAdvice(label) };
            return { outcome: 'failed', detail: error instanceof Error ? error.message.slice(0, 1000) : undefined };
          } finally {
            session.live = false;
          }
        },
        async setMode(next) {
          await peer.call('session/set_mode', { sessionId: id, modeId: next }, answerMs);
          mode = next;
        },
        async stop() {
          peer.notify('session/cancel', { sessionId: id });
        }
      };
    }
  };
}

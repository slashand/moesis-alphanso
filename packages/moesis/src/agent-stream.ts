import { randomUUID } from 'node:crypto';
import { AgentFailure, wire } from './agent-contract.js';
import type {
  AgentChoice, AgentConnection, AgentDefinition, AgentEnd, AgentEvent, AgentHandler, AgentMessage, AgentMode, AgentReply, AgentSession, AgentToolKind, AgentUsage, AgentWindow
} from './agent-contract.js';
import { AgentClosed, AgentProcess, findCommand } from './agent-process.js';

const { count, list, record, tail, text } = wire;
const answerMs = 60_000;

const kinds: Readonly<Record<string, AgentToolKind>> = {
  Bash: 'execute', Edit: 'edit', Glob: 'search', Grep: 'search', MultiEdit: 'edit', NotebookEdit: 'edit', PowerShell: 'execute', Read: 'read', WebFetch: 'fetch', WebSearch: 'fetch', Write: 'edit'
};
const modes: readonly AgentMode[] = [
  { id: 'default', label: 'Ask before changes' }, { id: 'acceptEdits', label: 'Accept edits' }, { id: 'plan', label: 'Plan only' }, { id: 'auto', label: 'Auto' }
];
const notSignedIn = /not logged in|\/login|invalid api key|authentication_error/i;

const pathOf = (input: Record<string, unknown>) => text(input.file_path, 4096) ?? text(input.notebook_path, 4096);

/** What a tool returned, as text. */
function outputOf(content: unknown): string | undefined {
  return tail(content) ?? (list(content).map(record).map(item => tail(item.text)).filter(Boolean).join('\n') || undefined);
}

/** A tool call in words. The name and the target are the agent's own. */
function titleOf(name: string, input: Record<string, unknown>): string {
  const target = text(input.command, 300) ?? text(input.pattern, 200) ?? text(input.url, 300) ?? text(input.query, 300) ?? text(input.description, 300);
  return [name, target].filter(Boolean).join(': ');
}

/** Everything that was read. This stream counts what came from the cache, and what was put there, beside the new input. */
function readTokens(usage: Record<string, unknown>): number | undefined {
  const fresh = count(usage.input_tokens);
  return fresh === undefined ? undefined : fresh + (count(usage.cache_read_input_tokens) ?? 0) + (count(usage.cache_creation_input_tokens) ?? 0);
}

/** The window of the model that answered last. Helpers of the agent may use other models with other windows. */
function windowOf(message: Record<string, unknown>, model: string | undefined): number | undefined {
  const models = Object.entries(record(message.modelUsage));
  const [, own] = models.find(([name]) => name === model) ?? models.find(([name]) => model !== undefined && name.startsWith(`${model}[`)) ?? (models.length === 1 ? models[0] : []);
  return count(record(own).contextWindow) || undefined;
}

/** Only a size that the agent states in the name or in the words of a choice. No size is guessed from a model's name. */
function statedWindow(id: string, detail: string): number | undefined {
  const [, amount, unit] = /\[(\d{1,4})([km])\]$/i.exec(id) ?? /\b(\d{1,4})\s?([km])(?:\s+tokens?)?(?:\s+of)?\s+context\b/i.exec(detail) ?? [];
  return amount ? Number(amount) * (unit.toLowerCase() === 'm' ? 1_000_000 : 1000) : undefined;
}

type Turn = {
  /** What the last request of the agent itself read and wrote. Together that is what its context holds now. */
  context?: {
    model?: string;
    read: number;
    written: number
  };
  end(end: AgentEnd): void;
  /** Text already arrived in pieces for the message that is being written. */
  pieces: boolean;
  spoke: boolean;
  stopping: boolean;
  /** The agent reported that it shortened the conversation. */
  compacted?: boolean
};

/** Runs one conversation of an agent that reads and writes a stream of JSON messages. */
class StreamConversation {
  private readonly controls = new Map<string, {
    reject(error: Error): void;
    resolve(value: Record<string, unknown>): void
  }>();
  private readonly definition: AgentDefinition;
  private readonly handler: AgentHandler;
  private readonly process: AgentProcess;
  private turn?: Turn;

  private async answer(id: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (body.subtype !== 'can_use_tool')
      throw new Error('This client cannot answer that request.');
    const name = String(body.tool_name);
    const input = record(body.input);
    if (name === 'AskUserQuestion')
      return this.question(id, input);
    const suggestions = list(body.permission_suggestions);
    const choices: AgentChoice[] = [
      { id: 'allow', label: 'Allow once', effect: 'allow' },
      ...(suggestions.length ? [{ id: 'allow-always', label: 'Allow and do not ask again', effect: 'allow-always' as const }] : []),
      { id: 'deny', label: 'Deny', effect: 'deny' }, { id: 'stop', label: 'Deny and stop', effect: 'deny' }
    ];
    const path = pathOf(input);
    const reply = await this.handler.request({
      id, kind: 'permission', title: text(body.title, 1000) ?? text(body.display_name, 200) ?? name, detail: text(input.command) ?? text(input.plan) ?? text(body.description),
      paths: path ? [path] : [], choices, questions: []
    }).catch(() => undefined);
    if (reply?.choice === 'allow' || reply?.choice === 'allow-always')
      return { behavior: 'allow', updatedInput: input, ...(reply.choice === 'allow-always' ? { updatedPermissions: suggestions } : {}) };
    return { behavior: 'deny', message: 'The developer declined this.', interrupt: reply?.choice !== 'deny' };
  }

  private async question(id: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const questions = list(input.questions).map(record).map((item, position) => ({
      id: String(position), title: text(item.header, 200) ?? 'Question', text: text(item.question) ?? '', free: true, secret: false,
      options: list(item.options).map(record).map(option => ({ label: String(option.label), detail: text(option.description, 400) }))
    }));
    const reply: AgentReply | undefined = await this.handler.request({ id, kind: 'question', title: questions[0]?.title ?? 'Question', paths: [], choices: [], questions }).catch(() => undefined);
    return reply?.answers ? { behavior: 'allow', updatedInput: { ...input, answers: Object.fromEntries(questions.map(item => [item.text, (reply.answers?.[item.id] ?? []).join(', ')])) } }
      : { behavior: 'deny', message: 'The developer did not answer.', interrupt: false };
  }

  private receive(message: Record<string, unknown>): void {
    switch (message.type) {
      case 'assistant':
        this.said(record(message.message), message.parent_tool_use_id);
        return;
      case 'control_request': {
        const id = String(message.request_id);
        this.answer(id, record(message.request)).then(response => this.process.write({ type: 'control_response', response: { subtype: 'success', request_id: id, response } }),
          (error: Error) => this.process.write({ type: 'control_response', response: { subtype: 'error', request_id: id, error: error.message } }));
        return;
      }
      case 'control_response': {
        const response = record(message.response);
        const waiting = this.controls.get(String(response.request_id));
        this.controls.delete(String(response.request_id));
        if (response.subtype === 'success')
          waiting?.resolve(record(response.response));
        else
          waiting?.reject(new AgentFailure('failed', text(response.error, 600) ?? 'The agent refused the request.'));
        return;
      }
      case 'result':
        this.ended(message);
        return;
      case 'stream_event':
        this.streamed(record(message.event), message.parent_tool_use_id);
        return;
      case 'system':
        if (message.subtype === 'init') {
          this.model = text(message.model, 200);
          this.version = text(message.claude_code_version, 60);
          this.changeMode(text(message.permissionMode, 60));
        } else if (message.subtype === 'status')
          this.changeMode(text(message.permissionMode, 60));
        else if (message.subtype === 'compact_boundary')
{
          if (this.turn)
            this.turn.compacted = true;
          this.emit({ type: 'notice', contextLost: true, text: 'The agent shortened its memory of this conversation.' });
        }
        return;
      case 'user':
        for (const item of list(record(message.message).content).map(record).filter(item => item.type === 'tool_result'))
          this.emit({ type: 'tool', id: String(item.tool_use_id), state: item.is_error === true ? 'failed' : 'completed', output: outputOf(item.content) });
        return;
      default:
    }
  }

  private changeMode(mode: string | undefined): void {
    if (mode && mode !== this.mode) {
      this.mode = mode;
      this.handler.event({ type: 'mode', mode });
    }
  }

  private emit(event: AgentEvent): void {
    if (this.turn)
      this.handler.event(event);
  }

  private ended(message: Record<string, unknown>): void {
    const { turn } = this;
    if (!turn)
      return;
    this.turn = undefined;
    const total = record(message.usage);
    const usage: AgentUsage = {
      inputTokens: readTokens(total), outputTokens: count(total.output_tokens), cachedTokens: count(total.cache_read_input_tokens), costUsd: count(message.total_cost_usd),
      contextTokens: turn.context && turn.context.read + turn.context.written, contextLimit: windowOf(message, turn.context?.model ?? this.model)
    };
    const detail = text(message.result, 1000) ?? text(list(message.errors)[0], 1000);
    const failed = message.is_error === true || message.subtype !== 'success';
    turn.end(!failed ? { outcome: 'completed', usage } : turn.stopping && message.subtype === 'interrupted' ? { outcome: 'stopped', usage }
      : message.subtype === 'error_max_turns' || message.subtype === 'error_max_budget_usd' ? { outcome: 'limit', detail, usage }
        : message.api_error_status === 401 || detail && notSignedIn.test(detail) ? { outcome: 'sign-in', detail: `${this.definition.label} is not signed in. Sign in with ${this.definition.label} itself, then send the message again.`, usage }
          : { outcome: 'failed', detail, usage });
  }

  /** A helper of the agent has a context of its own, so its requests say nothing about this conversation. */
  private filled(parent: unknown, read: number | undefined, written: number | undefined, model?: string): void {
    const { turn } = this;
    if (!turn || typeof parent === 'string' || read === undefined && !turn.context)
      return;
    turn.context = { model: model ?? turn.context?.model, read: read || turn.context?.read || 0, written: written ?? turn.context?.written ?? 0 };
    if (turn.context.read)
      this.emit({ type: 'usage', usage: { contextTokens: turn.context.read + turn.context.written } });
  }

  private said(message: Record<string, unknown>, parent: unknown): void {
    const { turn } = this;
    const usage = record(message.usage);
    this.filled(parent, readTokens(usage), count(usage.output_tokens), text(message.model, 200));
    for (const item of list(message.content).map(record)) {
      if (item.type === 'text' && typeof item.text === 'string' && turn && !turn.pieces)
        this.write(item.text);
      if (item.type === 'tool_use') {
        const input = record(item.input);
        const name = String(item.name);
        const path = pathOf(input);
        if (name === 'TodoWrite')
          this.emit({
            type: 'plan', steps: list(input.todos).map(record).map(step => ({
              text: text(step.content) ?? '', state: step.status === 'completed' ? 'completed' as const : step.status === 'in_progress' ? 'running' as const : 'pending' as const
            })).filter(step => step.text)
          });
        else
          this.emit({ type: 'tool', id: String(item.id), tool: name.startsWith('mcp__moesis__') ? name.slice('mcp__moesis__'.length, 100) : undefined, title: titleOf(name, input), kind: kinds[name] ?? 'other', state: 'running', ...(path ? { paths: [path] } : {}) });
      }
    }
    if (turn)
      turn.pieces = false;
  }

  private streamed(event: Record<string, unknown>, parent: unknown): void {
    const delta = record(event.delta);
    if (event.type === 'message_delta')
      this.filled(parent, undefined, count(record(event.usage).output_tokens));
    // What a helper of the agent writes belongs to its own step, not to the answer.
    if (event.type !== 'content_block_delta' || typeof parent === 'string')
      return;
    if (delta.type === 'text_delta' && typeof delta.text === 'string')
      this.write(delta.text);
    if (delta.type === 'input_json_delta')
      this.emit({ type: 'signal', kind: 'preparing', source: this.definition.label });
    if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string')
      this.emit({ type: 'thought', text: '' });
  }

  private write(value: string): void {
    const { turn } = this;
    if (!turn || !value)
      return;
    if (!turn.pieces && turn.spoke)
      this.emit({ type: 'text', text: '\n\n' });
    turn.pieces = true;
    turn.spoke = true;
    this.emit({ type: 'text', text: value });
  }

  public constructor(definition: AgentDefinition, args: readonly string[], cwd: string, handler: AgentHandler, environment?: NodeJS.ProcessEnv) {
    this.definition = definition;
    this.handler = handler;
    this.process = new AgentProcess(definition.command, args, cwd, message => this.receive(message), environment);
    this.closed = this.process.closed;
    void this.closed.then(detail => {
      for (const { reject } of this.controls.values())
        reject(new AgentFailure('failed', `${definition.label} ended while it started.${detail ? ` It said: ${detail.slice(-400)}` : ''}`));
      this.controls.clear();
      this.turn?.end({ outcome: 'unknown', detail: new AgentClosed().message });
      this.turn = undefined;
    });
  }

  public readonly closed: Promise<string | undefined>;
  public mode?: string;
  public model?: string;
  public version?: string;
  public window?: string;
  public windows: readonly AgentWindow[] = [];

  /** Whether a picture can go inside a message. Only the stream of Claude Code is known to take one. */
  public get pictures(): boolean {
    return this.definition.id === 'claude';
  }

  public control(request: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.controls.delete(id);
        reject(new AgentFailure('failed', `${this.definition.label} did not answer in time.`));
      }, answerMs);
      this.controls.set(id, {
        reject(error) {
          clearTimeout(timer);
          reject(error);
        },
        resolve(value) {
          clearTimeout(timer);
          resolve(value);
        }
      });
      if (!this.process.write({ type: 'control_request', request_id: id, request })) {
        this.controls.get(id)?.reject(new AgentFailure('failed', `${this.definition.label} is not running any more.`));
        this.controls.delete(id);
      }
    });
  }

  public dispose(): void {
    this.process.dispose();
  }

  public send({ notes, pictures = [], references, text: value }: AgentMessage, sent: () => void): Promise<AgentEnd> {
    if (pictures.length && !this.pictures)
      throw new AgentFailure('incompatible', `${this.definition.label} takes no pictures inside a message here.`);
    return new Promise(resolve => {
      this.turn = { end: resolve, pieces: false, spoke: false, stopping: false };
      const content = [...pictures.map(data => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } })), { type: 'text', text: value }, ...notes.map(note => ({ type: 'text', text: note.text })), ...references.map(({ path }) => ({ type: 'text', text: `@${path}` }))];
      if (this.process.write({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null }))
        sent();
      else {
        this.turn = undefined;
        resolve({ outcome: 'failed', detail: `${this.definition.label} is not running any more.` });
      }
    });
  }

  /** Whether the agent takes its own command to shorten a conversation as a message. Only Claude Code is known to do so. */
  public get compacts(): boolean {
    return this.definition.id === 'claude';
  }

  /** The figures of this work describe the conversation as it was before, so none of them is given as its new size. */
  public async compact(): Promise<AgentEnd> {
    if (this.turn)
      throw new AgentFailure('failed', `${this.definition.label} is still at work.`);
    let turn: Turn | undefined;
    const end = await new Promise<AgentEnd>(resolve => {
      turn = this.turn = { end: resolve, pieces: false, spoke: false, stopping: false };
      if (!this.process.write({ type: 'user', message: { role: 'user', content: '/compact' }, parent_tool_use_id: null })) {
        this.turn = undefined;
        resolve({ outcome: 'failed', detail: `${this.definition.label} is not running any more.` });
      }
    });
    return end.outcome === 'completed' && !turn?.compacted ? { outcome: 'failed', detail: `${this.definition.label} found nothing to shorten.` }
      : { outcome: end.outcome, detail: end.detail };
  }

  public async stop(): Promise<void> {
    if (this.turn && !this.turn.stopping) {
      this.turn.stopping = true;
      await this.control({ subtype: 'interrupt' });
    }
  }
}

/** Connects to an agent whose conversations are streams of JSON messages, one process for each conversation. */
export async function connectStream(definition: AgentDefinition, cwd: string, environment?: NodeJS.ProcessEnv): Promise<AgentConnection> {
  const { command, label } = definition;
  if (!findCommand(command, environment))
    throw new AgentFailure('missing', `${command} was not found on this computer. Install the agent, or give its full path.`);
  const open = new Set<StreamConversation>();
  const agent: {
    name: string;
    version?: string
  } = { name: label };
  let close: (detail?: string) => void;
  const closed = new Promise<string | undefined>(resolve => {
    close = resolve;
  });

  async function begin(folder: string, identity: readonly string[], handler: AgentHandler): Promise<StreamConversation> {
    const conversation = new StreamConversation(definition, [...definition.args, ...identity], folder, handler, environment);
    try {
      const hello = await conversation.control({ subtype: 'initialize', hooks: null });
      conversation.windows = list(hello.models).map(record).flatMap(item => {
        const id = text(item.value, 200);
        const detail = text(item.description, 400);
        const tokens = id && statedWindow(id, `${text(item.displayName, 200) ?? ''} ${detail ?? ''}`);
        return id && tokens ? [{ id, label: text(item.displayName, 200) ?? id, detail, tokens }] : [];
      });
    } catch (error) {
      conversation.dispose();
      throw error;
    }
    open.add(conversation);
    void conversation.closed.then(detail => {
      open.delete(conversation);
      if (!open.size)
        close(detail);
    });
    return conversation;
  }

  return {
    agent, closed,
    dispose() {
      for (const conversation of open)
        conversation.dispose();
      if (!open.size)
        close();
    },
    async open({ cwd: folder, resume, tools }, handler): Promise<AgentSession> {
      let id = resume ?? randomUUID();
      let continued = Boolean(resume);
      const conversation = await begin(folder, resume ? ['--resume', resume] : ['--session-id', id], handler).catch(async (error: unknown) => {
        if (!resume)
          throw error;
        // The agent no longer has that conversation. A new one starts, and the page says so.
        id = randomUUID();
        continued = false;
        return begin(folder, ['--session-id', id], handler);
      });
      if (tools.length)
        await conversation.control({ subtype: 'mcp_set_servers', servers: Object.fromEntries(tools.map(({ args, command: program, env, name }) => [name, { type: 'stdio', command: program, args, env }])) })
          .catch(() => handler.event({ type: 'notice', text: 'The agent did not accept the project tools. The conversation works without them.' }));
      return {
        id, continued, modes, pictures: conversation.pictures,
        get mode() {
          return conversation.mode ?? 'default';
        },
        get model() {
          return conversation.model;
        },
        get window() {
          return conversation.window;
        },
        windows: conversation.windows,
        ...(conversation.compacts ? { compact: () => conversation.compact() } : {}),
        async setWindow(window) {
          if (!conversation.windows.some(item => item.id === window))
            throw new AgentFailure('failed', `${label} no longer offers this window.`);
          await conversation.control({ subtype: 'set_model', model: window });
          conversation.window = window;
        },
        async send(message, sent) {
          const end = await conversation.send(message, sent);
          agent.version = conversation.version;
          return end;
        },
        async setMode(mode) {
          await conversation.control({ subtype: 'set_permission_mode', mode });
          conversation.mode = mode;
        },
        stop: () => conversation.stop()
      };
    }
  };
}

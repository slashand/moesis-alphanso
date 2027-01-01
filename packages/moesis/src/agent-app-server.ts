import { randomUUID } from 'node:crypto';
import { AgentFailure, wire } from './agent-contract.js';
import type {
  AgentChoice, AgentConnection, AgentDefinition, AgentEnd, AgentEvent, AgentHandler, AgentMessage, AgentMode, AgentQuestion, AgentReply, AgentRequest, AgentSession, AgentToolState, AgentUsage
} from './agent-contract.js';
import { AgentClosed, AgentPeer, AgentRefusal, greet } from './agent-process.js';

const { count, list, record, tail, text } = wire;
const answerMs = 60_000;

const decisions: readonly AgentChoice[] = [
  { id: 'accept', label: 'Allow once', effect: 'allow' }, { id: 'acceptForSession', label: 'Allow for this conversation', effect: 'allow-always' },
  { id: 'decline', label: 'Deny', effect: 'deny' }, { id: 'cancel', label: 'Deny and stop', effect: 'deny' }
];
const grants: readonly AgentChoice[] = [
  { id: 'turn', label: 'Allow once', effect: 'allow' }, { id: 'session', label: 'Allow for this conversation', effect: 'allow-always' }, { id: 'deny', label: 'Deny', effect: 'deny' }
];
const replies: readonly AgentChoice[] = [{ id: 'accept', label: 'Accept', effect: 'allow' }, { id: 'decline', label: 'Decline', effect: 'deny' }];
const states: Readonly<Record<string, AgentToolState>> = { completed: 'completed', declined: 'failed', failed: 'failed', inProgress: 'running' };

const pathsIn = (values: readonly Record<string, unknown>[]) => values.map(item => text(item.path, 4096)).filter(path => path !== undefined);

/** Reads one item of a turn as a step of the agent's work. */
function stepOf(item: Record<string, unknown>, done: boolean): AgentEvent | undefined {
  const id = text(item.id, 400);
  if (!id)
    return undefined;
  const state = states[String(item.status)] ?? (done ? 'completed' : 'running');
  switch (item.type) {
    case 'commandExecution': {
      const actions = list(item.commandActions).map(record);
      const reading = actions.length > 0 && actions.every(action => ['listFiles', 'read', 'search'].includes(String(action.type)));
      const paths = pathsIn(actions.filter(action => action.type === 'read'));
      const output = tail(item.aggregatedOutput);
      return { type: 'tool', id, title: text(item.command, 400), kind: reading ? 'read' : 'execute', state, ...(paths.length ? { paths } : {}), ...(typeof item.exitCode === 'number' ? { exitCode: item.exitCode } : {}), ...(output ? { output } : {}) };
    }
    case 'contextCompaction':
      return done ? { type: 'notice', contextLost: true, text: 'The agent shortened its memory of this conversation.' } : undefined;
    case 'dynamicToolCall':
      return { type: 'tool', id, title: text(item.tool, 200), kind: 'other', state };
    case 'fileChange': {
      const paths = pathsIn(list(item.changes).map(record));
      return { type: 'tool', id, title: paths.length === 1 ? 'Change a file' : `Change ${paths.length} files`, kind: 'edit', state, paths };
    }
    case 'mcpToolCall':
      return { type: 'tool', id, tool: item.server === 'moesis' ? text(item.tool, 100) : undefined, title: `${text(item.server, 100) ?? 'Tool'}: ${text(item.tool, 200) ?? ''}`, kind: 'other', state };
    case 'webSearch':
      return { type: 'tool', id, title: `Search the web: ${text(item.query, 300) ?? ''}`, kind: 'fetch', state };
    default:
      return undefined;
  }
}

function usageOf(value: unknown): AgentUsage {
  const usage = record(value);
  const last = record(usage.last);
  return {
    inputTokens: count(last.inputTokens), outputTokens: count(last.outputTokens), cachedTokens: count(last.cachedInputTokens),
    contextTokens: count(last.totalTokens), contextLimit: count(usage.modelContextWindow)
  };
}

/** The agent's approval policy and sandbox in words. Both come from its own configuration. */
function permissionOf(body: Record<string, unknown>): string {
  const policy = body.approvalPolicy === 'never' ? 'never asks' : body.approvalPolicy === 'untrusted' ? 'asks for most commands' : 'asks when it needs more';
  const limits: Readonly<Record<string, string>> = { dangerFullAccess: 'Full access', readOnly: 'Reads only', workspaceWrite: 'Writes in this project' };
  return `${limits[String(record(body.sandbox).type)] ?? 'Its own limits'}, ${policy}`;
}

/** The rule that the agent itself proposes to keep, and the decision that saves it in the agent's own settings. */
function lasting(body: Record<string, unknown>): { decision: unknown; note: string } | undefined {
  const rule = list(body.proposedExecpolicyAmendment);
  if (rule.length && rule.every((part): part is string => typeof part === 'string')) {
    const start = rule.map(part => /^[\w@%+=:,./\\-]+$/.test(part) ? part : JSON.stringify(part)).join(' ');
    // A rule that cannot be read whole is not offered: it would allow more than the developer sees.
    return start.length > 1000 ? undefined : { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: rule } }, note: `Always allow covers every command that starts with “${start}”, in all projects. The agent keeps this rule in its own settings.` };
  }
  const address = list(body.proposedNetworkPolicyAmendments).map(record).find(item => item.action === 'allow' && typeof item.host === 'string' && item.host.length <= 253);
  return address && { decision: { applyNetworkPolicyAmendment: { network_policy_amendment: address } }, note: `Always allow lets the agent reach ${String(address.host)} without asking. The agent keeps this rule in its own settings.` };
}

/** What one choice sends with the next message. The agent keeps it for the messages after that one. */
type Permission = AgentMode & { approvalPolicy: unknown; sandboxPolicy: Record<string, unknown>; approvalsReviewer?: unknown };

/**
 * The permissions to choose from in this conversation: what the agent's own settings say, then the usual steps from reading
 * to full access. A step that the organization of the developer rules out for this agent is not offered.
 */
function permissionsOf(body: Record<string, unknown>, requirements: Record<string, unknown>): Permission[] {
  const own = record(body.sandbox);
  if (typeof own.type !== 'string' || body.approvalPolicy === undefined)
    return [];
  const policies = Array.isArray(requirements.allowedApprovalPolicies) ? requirements.allowedApprovalPolicies : undefined;
  const sandboxes = Array.isArray(requirements.allowedSandboxModes) ? requirements.allowedSandboxModes : undefined;
  // Folders and network access that the agent's settings add to the project stay as they are.
  const project = own.type === 'workspaceWrite' ? own : { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
  const steps = [
    { id: 'read', label: 'Read only', detail: 'Reads the project. You approve every change.', approvalPolicy: 'on-request', sandbox: 'read-only', sandboxPolicy: { type: 'readOnly', networkAccess: false } },
    { id: 'ask', label: 'Ask before changes', detail: 'Reads freely. You approve each change and every command that does more than read.', approvalPolicy: 'untrusted', sandbox: 'workspace-write', sandboxPolicy: project },
    { id: 'write', label: 'Write in this project', detail: 'Changes files and runs commands in this project. You approve what goes beyond it.', approvalPolicy: 'on-request', sandbox: 'workspace-write', sandboxPolicy: project },
    { id: 'full', label: 'Full access', detail: 'Changes any file on this computer, uses the network and runs any command without asking.', approvalPolicy: 'never', sandbox: 'danger-full-access', sandboxPolicy: { type: 'dangerFullAccess' } }
  ].filter(step => (!policies || policies.includes(step.approvalPolicy)) && (!sandboxes || sandboxes.includes(step.sandbox)) &&
    !(step.approvalPolicy === body.approvalPolicy && step.sandboxPolicy.type === own.type));
  // An agent that can let another model answer its questions is told to ask the developer, as each step promises.
  const reviewer = body.approvalsReviewer === undefined ? undefined : 'user';
  return [
    { id: 'own', label: permissionOf(body), detail: 'From the settings of the agent.', approvalPolicy: body.approvalPolicy, sandboxPolicy: own, approvalsReviewer: body.approvalsReviewer },
    ...steps.map(({ sandbox: _sandbox, ...step }) => ({ ...step, approvalsReviewer: reviewer }))
  ];
}

/** The simple fields of a form as questions. A form with anything else cannot be answered here. */
function questionsOf(schema: unknown): AgentQuestion[] | undefined {
  const questions: AgentQuestion[] = [];
  for (const [id, value] of Object.entries(record(record(schema).properties))) {
    const field = record(value);
    const options = field.type === 'boolean' ? [{ label: 'true' }, { label: 'false' }] : list(field.enum).map(item => ({ label: String(item) }));
    if (!options.length && field.type !== 'string')
      return undefined;
    const title = text(field.title, 200) ?? id;
    questions.push({ id, title, text: text(field.description, 1000) ?? title, options, free: !options.length, secret: false });
  }
  return questions;
}

function formReply(schema: unknown, answers: AgentReply['answers']): Record<string, unknown> {
  const properties = record(record(schema).properties);
  return Object.fromEntries(Object.entries(answers ?? {}).filter(([id]) => id in properties)
    .map(([id, value]) => [id, record(properties[id]).type === 'boolean' ? value[0] === 'true' : value[0] ?? '']));
}

type Turn = {
  stopping?: boolean;
  end(end: AgentEnd): void;
  id?: string;
  message: string;
  usage?: AgentUsage
};

type Thread = {
  handler: AgentHandler;
  /** The messages of this turn whose text arrived in pieces. */
  streamed: Set<string>;
  turn?: Turn
};

/** Connects to an agent that offers its sessions through an app server. Its configuration decides the model, the sandbox and the approvals. */
export async function connectAppServer(definition: AgentDefinition, cwd: string, client: {
  name: string;
  version: string
}, environment?: NodeJS.ProcessEnv): Promise<AgentConnection> {
  const { label } = definition;
  const threads = new Map<string, Thread>();

  function failed(value: unknown): AgentEnd {
    const error = record(value);
    const known = error.codexErrorInfo;
    if (known === 'unauthorized')
      return { outcome: 'sign-in', detail: `${label} is not signed in. Sign in with ${label} itself, then send the message again.` };
    return { outcome: typeof known === 'string' && /budget|contextWindow|limit/i.test(known) ? 'limit' : 'failed', detail: text(error.message, 1000) };
  }

  function say(thread: Thread, item: string, value: string): void {
    // A second message of the same turn starts on a new paragraph.
    if (!thread.streamed.has(item) && thread.streamed.size)
      thread.handler.event({ type: 'text', text: '\n\n' });
    thread.streamed.add(item);
    thread.handler.event({ type: 'text', text: value });
  }

  function notified(method: string, params: unknown): void {
    const body = record(params);
    const thread = threads.get(String(body.threadId));
    const turn = thread?.turn;
    if (!thread || !turn || turn.id && typeof body.turnId === 'string' && body.turnId !== turn.id)
      return;
    const { handler } = thread;
    switch (method) {
      case 'error': {
        const message = text(record(body.error).message, 1000);
        if (body.willRetry === true)
          handler.event({ type: 'notice', text: `The agent tries again. ${message ?? ''}`.trim() });
        else
          turn.message = message ?? turn.message;
        return;
      }
      case 'item/agentMessage/delta':
        if (typeof body.delta === 'string')
          say(thread, String(body.itemId), body.delta);
        return;
      case 'item/commandExecution/outputDelta':
        if (typeof body.delta === 'string' && body.itemId)
          handler.event({ type: 'tool', id: String(body.itemId), output: body.delta.slice(-20_000), more: true });
        return;
      case 'item/completed':
      case 'item/started': {
        const item = record(body.item);
        const done = method === 'item/completed';
        if (done && item.type === 'agentMessage' && !thread.streamed.has(String(item.id)) && typeof item.text === 'string' && item.text)
          say(thread, String(item.id), item.text);
        const event = stepOf(item, done);
        if (event)
          handler.event(event);
        return;
      }
      case 'item/reasoning/summaryTextDelta':
        if (typeof body.delta === 'string')
          handler.event({ type: 'signal', kind: 'summary', source: 'Codex', text: body.delta });
        return;
      case 'thread/tokenUsage/updated':
        turn.usage = usageOf(body.tokenUsage);
        handler.event({ type: 'usage', usage: turn.usage });
        return;
      case 'turn/started':
        // The answer to a request for more room names no turn, so its identity comes from here.
        turn.id ??= text(record(body.turn).id, 400);
        return;
      case 'turn/completed': {
        const ended = record(body.turn);
        if (turn.id && ended.id !== turn.id)
          return;
        if (turn.id && typeof ended.id === 'string' && ended.id !== turn.id)
          return;
        thread.turn = undefined;
        turn.end(ended.status === 'completed' ? { outcome: 'completed', usage: turn.usage } : ended.status === 'interrupted' ? { outcome: 'stopped', usage: turn.usage }
          : { ...failed(ended.error ?? { message: turn.message }), usage: turn.usage });
        return;
      }
      case 'turn/plan/updated':
        handler.event({
          type: 'plan', steps: list(body.plan).map(record).map(step => ({
            text: text(step.step) ?? '', state: step.status === 'completed' ? 'completed' as const : step.status === 'inProgress' ? 'running' as const : 'pending' as const
          })).filter(step => step.text)
        });
        return;
      default:
    }
  }

  async function asked(method: string, params: unknown, id: string): Promise<unknown> {
    const body = record(params);
    const handler = threads.get(String(body.threadId))?.handler;
    if (!handler)
      throw new AgentRefusal('Unknown conversation', -32601);
    const ask = (request: Partial<AgentRequest> & Pick<AgentRequest, 'title'>) => handler.request({ id, kind: 'permission', paths: [], choices: decisions, questions: [], ...request }).catch(() => undefined);
    switch (method) {
      case 'item/commandExecution/requestApproval': {
        const { host, protocol } = record(body.networkApprovalContext);
        const always = lasting(body);
        const reply = await ask({
          title: text(body.reason, 1000) ?? (host ? `Reach ${String(protocol ?? 'network')}://${String(host)}` : 'Run a command'), detail: text(body.command),
          ...(always ? { choices: [...decisions.slice(0, 2), { id: 'always', label: 'Always allow', effect: 'allow-always' as const, note: always.note }, ...decisions.slice(2)] } : {})
        });
        return { decision: always && reply?.choice === 'always' ? always.decision : reply?.choice ?? 'cancel' };
      }
      case 'item/fileChange/requestApproval': {
        const root = text(body.grantRoot, 4096);
        const reply = await ask({ title: text(body.reason, 1000) ?? 'Change files', detail: root && `Write under ${root}` });
        return { decision: reply?.choice ?? 'cancel' };
      }
      case 'item/permissions/requestApproval': {
        const wanted = record(body.permissions);
        const reply = await ask({ title: text(body.reason, 1000) ?? 'Get more access', detail: JSON.stringify(wanted, null, 2).slice(0, 4000), choices: grants });
        const allowed = reply?.choice === 'turn' || reply?.choice === 'session';
        return { permissions: allowed ? Object.fromEntries(Object.entries(wanted).filter(([, value]) => value !== null)) : {}, scope: reply?.choice === 'session' ? 'session' : 'turn' };
      }
      case 'item/tool/requestUserInput': {
        const questions = list(body.questions).map(record).map(item => ({
          id: String(item.id), title: text(item.header, 200) ?? 'Question', text: text(item.question) ?? '', free: item.isOther === true || !list(item.options).length, secret: item.isSecret === true,
          options: list(item.options).map(record).map(option => ({ label: String(option.label), detail: text(option.description, 400) }))
        }));
        const reply = await ask({ kind: 'question', title: questions[0]?.title ?? 'Question', choices: [], questions });
        return { answers: Object.fromEntries(Object.entries(reply?.answers ?? {}).map(([key, answers]) => [key, { answers }])) };
      }
      case 'mcpServer/elicitation/request': {
        const questions = body.mode === 'url' ? undefined : questionsOf(body.requestedSchema);
        if (!questions) {
          handler.event({ type: 'notice', text: `${text(body.serverName, 100) ?? 'A tool'} asks for something that only the agent’s own window can show, so it was declined.` });
          return { action: 'decline', content: null, _meta: null };
        }
        const reply = await ask({ kind: questions.length ? 'question' : 'permission', title: text(body.message, 1000) ?? 'A tool asks', detail: text(body.serverName, 100), choices: replies, questions });
        const accepted = reply?.choice === 'accept';
        return { action: accepted ? 'accept' : reply ? 'decline' : 'cancel', content: accepted ? formReply(body.requestedSchema, reply.answers) : null, _meta: null };
      }
      default:
        throw new AgentRefusal('Unknown request', -32601);
    }
  }

  const peer = new AgentPeer(definition.command, definition.args, cwd, notified, asked, environment);
  void peer.closed.then(() => {
    for (const { turn } of threads.values())
      turn?.end({ outcome: 'unknown', detail: new AgentClosed().message });
  });
  let agent: AgentConnection['agent'];
  let requirements: Record<string, unknown> = {};
  try {
    const hello = record(await greet(peer, label, { clientInfo: { name: client.name, title: 'Moesis', version: client.version }, capabilities: null }));
    peer.notify('initialized', {});
    // An older agent does not know the question. Then nothing is ruled out here, and the agent still refuses what it must.
    requirements = record(record(await peer.call('configRequirements/read', undefined, answerMs).catch(() => undefined)).requirements);
    agent = { name: label, version: /\/(\d[\w.-]*)/.exec(text(hello.userAgent) ?? '')?.[1] };
  } catch (error) {
    peer.dispose();
    throw error instanceof AgentFailure ? error : new AgentFailure('failed', `${label} could not start. ${error instanceof Error ? error.message : ''}`.trim());
  }

  return {
    agent, closed: peer.closed,
    dispose: () => peer.dispose(),
    async open({ cwd: folder, resume, tools }, handler): Promise<AgentSession> {
      const config = tools.length ? { config: Object.fromEntries(tools.map(({ args, command, env, name }) => [`mcp_servers.${name}`, { command, args, env }])) } : {};
      let body: Record<string, unknown> | undefined;
      let continued = false;
      try {
        if (resume) {
          body = await peer.call('thread/resume', { threadId: resume, cwd: folder, excludeTurns: true, ...config }, answerMs).then(record, (error: unknown) => {
            // Any other refusal means that the agent no longer has it. A new one starts, and the page says so.
            if (error instanceof AgentClosed)
              throw error;
            return undefined;
          });
          continued = body !== undefined;
        }
        body ??= record(await peer.call('thread/start', { cwd: folder, ...config }, answerMs));
      } catch (error) {
        throw error instanceof AgentFailure ? error : new AgentFailure('failed', `${label} could not start a conversation. ${error instanceof Error ? error.message : ''}`.trim());
      }
      const id = text(record(body.thread).id, 400);
      if (!id)
        throw new AgentFailure('incompatible', `${label} started a conversation without an identity. Update the agent.`);
      if (threads.get(id)?.turn)
        throw new AgentFailure('failed', 'This thread already owns an active run.');
      const thread: Thread = { handler, streamed: new Set() };
      threads.set(id, thread);
      const permissions = permissionsOf(body, requirements);
      let chosen: Permission | undefined;
      /** Starts work in this thread. Its end arrives as a report, after the answer to the request itself. */
      const run = (method: string, request: Record<string, unknown>, sent?: () => void): Promise<AgentEnd> => new Promise(resolve => {
        if (thread.turn || threads.get(id) !== thread)
          throw new AgentFailure('failed', 'This thread is busy or has changed.');
        const turn: Turn = { end: resolve, message: '' };
        thread.turn = turn;
        thread.streamed = new Set();
        const answer = peer.call(method, { threadId: id, ...request });
        sent?.();
        answer.then(result => {
          turn.id ??= text(record(record(result).turn).id, 400);
          if (turn.stopping && turn.id && thread.turn === turn)
            void peer.call('turn/interrupt', { threadId: id, turnId: turn.id }, answerMs).catch(() => undefined);
        }, (error: unknown) => {
          if (thread.turn === turn)
            thread.turn = undefined;
          resolve(error instanceof AgentClosed ? { outcome: 'unknown', detail: error.message } : { outcome: 'failed', detail: error instanceof Error ? error.message.slice(0, 1000) : undefined });
        });
      });
      return {
        id, continued, model: text(body.model, 200), permission: permissionOf(body),
        modes: permissions.map(item => ({ id: item.id, label: item.label, detail: item.detail })),
        get mode() {
          return chosen?.id ?? permissions[0]?.id;
        },
        send: (message: AgentMessage, sent: () => void) => run('turn/start', {
          clientUserMessageId: randomUUID(),
          ...(chosen ? { approvalPolicy: chosen.approvalPolicy, sandboxPolicy: chosen.sandboxPolicy, ...(chosen.approvalsReviewer === undefined ? {} : { approvalsReviewer: chosen.approvalsReviewer }) } : {}),
          input: [{ type: 'text', text: message.text, text_elements: [] }, ...message.notes.map(note => ({ type: 'text', text: note.text, text_elements: [] })), ...message.references.map(({ name, path }) => ({ type: 'mention', name, path }))]
        }, sent),
        compact: () => run('thread/compact/start', {}),
        /** The agent takes it with the next message. Work that runs now keeps what it started with. */
        async setMode(mode) {
          const wanted = permissions.find(item => item.id === mode);
          if (!wanted)
            throw new AgentFailure('incompatible', `${label} does not offer this permission.`);
          chosen = wanted;
        },
        async stop() {
          if (!thread.turn || thread.turn.stopping)
            return;
          thread.turn.stopping = true;
          if (thread.turn.id)
            await peer.call('turn/interrupt', { threadId: id, turnId: thread.turn.id }, answerMs);
        }
      };
    }
  };
}

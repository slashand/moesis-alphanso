import { nextQuestion, type FollowUpEvidence } from './composer-suggestion.js';
import { recordedRuns } from './composer-activity.js';
import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute, join, relative, sep } from 'node:path';
import {
  answerId, changedFiles, commandFacts, commandPaths, commandWords, guideNote, guideUse, lastConversation, pastCommands, reviewAgentAnswer, shapeChanges, workDone
} from '@moesis/alphanso/project-workspace';
import type {
  AgentTurn, AgentTurnStep, AgentTurnStore, AnswerReceiptStore, AnswerReview, CommandFacts, HeldAnswer, PastCommand, ProjectIndex, ProjectSession, WorkDone, WorkGuide, WorkReport
} from '@moesis/alphanso/project-workspace';
import { AgentFailure } from '@moesis/moesis/agents';
import type { AgentEnd, AgentEvent, AgentHandler, AgentQuiet, AgentReply, AgentRequest, AgentUsage } from '@moesis/moesis/agents';
import * as vscode from 'vscode';
import type { CodingAgents, Conversation } from './coding-agents.js';
import type { ComposerService } from './composer-service.js';
import type { ProjectCommand } from './project-commands.js';
import type { WorkspaceProject } from './project-session-service.js';

const maximumSteps = 300;
const maximumText = 400_000;
const maximumOutput = 6000;
const maximumTrail = 80;
const contextName = 'Alphanso context';

/** Global across plans, workspaces and restarts. Only an explicit opt-out disables automatic sharing. */
export function projectBriefPreference(state: Pick<vscode.Memento, 'get' | 'update'>) {
  const key = 'moesis.projectBrief.v1';
  return { enabled: () => state.get<boolean>(key) !== false, set: (on: boolean) => state.update(key, on) };
}
const keptRuns = 6;
const recalledRuns = 12;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

/** What a page may ask for about one message. Every action names the ticket of the state that the developer saw. */
export const turnActions = ['again', 'forget', 'reply', 'stop'] as const;
export type TurnAction = typeof turnActions[number];

export type TurnRequest = {
  type: 'question';
  action: TurnAction;
  project: string;
  session: string;
  ticket: string;
  reply?: AgentReply
};

function decodeReply(value: unknown): AgentReply | undefined {
  if (!value || typeof value !== 'object')
    return undefined;
  const { answers, choice } = value as Record<string, unknown>;
  const entries = answers && typeof answers === 'object' ? Object.entries(answers) : [];
  if (choice !== undefined && (typeof choice !== 'string' || choice.length > 400) || entries.length > 20 ||
    entries.some(([id, texts]) => id.length > 400 || !Array.isArray(texts) || texts.length > 20 || texts.some(item => typeof item !== 'string' || item.length > 4000)))
    return undefined;
  return { ...(choice === undefined ? {} : { choice }), ...(entries.length ? { answers: Object.fromEntries(entries) as Record<string, string[]> } : {}) };
}

/** Validates an action from a page. Anything else is ignored. */
export function decodeTurn(message: Record<string, unknown>): TurnRequest | undefined {
  const { action, project, session, ticket } = message;
  if (!turnActions.some(item => item === action) || ![project, session, ticket].every(item => typeof item === 'string' && item.length > 0 && item.length <= 64))
    return undefined;
  const reply = message.reply === undefined ? undefined : decodeReply(message.reply);
  return { type: 'question', action: action as TurnAction, project: project as string, session: session as string, ticket: ticket as string, reply };
}

/** An objective with the saved project as it is now. Without an index the conversation works and the evidence is missing. */
export type TurnSubject = {
  project: WorkspaceProject;
  session: ProjectSession;
  index?: ProjectIndex;
  checks: readonly Readonly<{
    label: string;
    state: string
  }>[]
};

/** What happened and, where there is one, the page on which to act. */
export type TurnNote = {
  text: string;
  open?: ProjectCommand | 'agent' | 'terminal'
};

/** What goes along with a message because the developer left it attached. */
export type TurnExtras = {
  /** The context that Alphanso prepared for this message. */
  brief: boolean;
  /** Plan steps never inherit the enclosing objective's sharing preference, including on retry. */
  delegated?: true;
  /** Saved project files. */
  files: readonly string[];
  /** The handoff of what another agent did here. */
  handoff: boolean
};

type LiveState = 'asking' | 'blocked' | 'local' | 'starting' | 'working';

/** A step while the message is under way. What a command printed is shown and never saved. */
type LiveStep = AgentTurnStep & {
  began: number;
  ended?: number;
  facts?: CommandFacts;
  output: string;
  /** What the agent last said about a command whose output it holds back, and when. */
  quiet?: AgentQuiet & {
    at: string
  }
};

/** A place in the project where an agent was, in the order of its own reports. */
export type AgentPlace = {
  at: string;
  kind: string;
  path: string
};

/** One conversation with an agent as the project pictures show it. */
export type AgentRun = {
  agent: string;
  began: string;
  /** Set when the message ended. */
  ended?: string;
  id: string;
  now?: string;
  /** The message that it works on. */
  objective: string;
  places: readonly AgentPlace[];
  /** The steps that the agent planned, as it reported them last. */
  plan: readonly Readonly<{
    state: string;
    text: string
  }>[];
  /** It was read from the records of this computer. Its places follow the order of its steps. */
  recalled?: true;
  state: string;
  work: WorkDone
};

type Live = {
  scope: string;
  recordId?: string;
  sending?: boolean;
  investigation: string;
  session: string;
  text: string;
  state: LiveState;
  ticket: string;
  agent: string;
  answer: string;
  began: number;
  cancelled: boolean;
  conversation?: Conversation;
  cut: boolean;
  extras: TurnExtras;
  /** The conversation that goes on holds this brief already. */
  familiar: boolean;
  /** The text of that context exactly as it went along. */
  brief?: string;
  guide?: WorkGuide;
  index?: ProjectIndex;
  note?: TurnNote;
  notices: string[];
  plan: Extract<AgentEvent, {
    type: 'plan'
  }>['steps'];
  past: readonly PastCommand[];
  places: AgentPlace[];
  reply?: (reply: AgentReply | undefined) => void;
  request?: AgentRequest;
  steps: Map<string, LiveStep>;
  thinking: boolean;
  usage?: AgentUsage
};

type Adapter = {
  scope(): string;
  agents: Pick<CodingAgents, 'converse'>;
  /** Whether the developer lets the context from Alphanso go along. */
  briefs(): boolean;
  composer: Pick<ComposerService, 'log' | 'selection'>;
  /** What Alphanso finds about a message in the saved project before an agent starts. */
  guide(subject: TurnSubject, turns: readonly AgentTurn[]): Promise<WorkGuide | undefined>;
  /** The handoff of an objective as text. */
  handoff(project: WorkspaceProject, session: ProjectSession): Promise<string | undefined>;
  /** An agent went to another place of the project. */
  moved(project: string): void;
  /** Requests that an earlier version sent to a model by itself. They stay readable and are never repeated. */
  receipts(): AnswerReceiptStore;
  /** Draws every page again. */
  refresh(): void;
  /** What the work changed, affected and left unverified, from the saved evidence. */
  report(subject: TurnSubject, turn: AgentTurn): {
    pending: boolean;
    report?: WorkReport
  };
  /** Draws only the conversation of one objective, which changes many times a second. */
  stream(project: string, session: string): void;
  /** Reads the saved project again. */
  subject(project: WorkspaceProject, sessionId: string): Promise<TurnSubject | undefined>;
  turns(): AgentTurnStore;
  /** An agent reported that it works on these files. */
  working(project: WorkspaceProject, session: string, agent: string, files: readonly string[]): void
};

const advice: Partial<Record<AgentTurn['outcome'], string>> = {
  limit: 'The agent reached a limit of its own. Look at its message, then continue.',
  refused: 'The agent declined this message.',
  stopped: 'Stopped. What the agent changed before stays in your files.',
  unknown: 'The agent went away before it reported an end. It may have worked on this message, so it is not sent again by itself. Look at the changed files first.'
};

const changing = (step: AgentTurnStep) => ['delete', 'edit'].includes(step.kind) && step.state !== 'failed';
const savedId = (turn: AgentTurn) => answerId(turn.investigation, turn.finishedUtc ?? turn.sentUtc, turn.answer?.text ?? '');
const latestOf = (session: ProjectSession) => session.investigations.at(-1)!;

/** What the developer wrote, oldest first. A request that was only looked at again stays one message. */
function askedIn(session: ProjectSession): {
  id: string;
  ids: readonly string[];
  observedUtc: string;
  question: string
}[] {
  const asked: {
    id: string;
    ids: readonly string[];
    observedUtc: string;
    question: string
  }[] = [];
  for (const { id, observedUtc, question, renewed } of session.investigations) {
    const before = renewed ? asked.pop() : undefined;
    asked.push({ id, ids: [...before?.ids ?? [], id], observedUtc: before?.observedUtc ?? observedUtc, question });
  }
  return asked;
}
const references = ({ brief, files, handoff }: TurnExtras) => [...files, ...(handoff ? ['Handoff'] : []), ...(brief ? [contextName] : [])];
const ended = (state: string) => state === 'completed' || state === 'failed';
const saved = ({ began, ended: end, kind, paths, state, title }: LiveStep): AgentTurnStep => ({ kind, state, title, paths, ...(end === undefined ? {} : { ms: end - began }) });

/** A path that the agent named, as the project names it. Nothing for one outside the project. */
function local({ root }: WorkspaceProject, path: string): string | undefined {
  const inside = isAbsolute(path) ? relative(root, path) : path;
  const unified = inside.split(sep).join('/').replace(/^\.\//, '');
  return unified && !isAbsolute(inside) && unified !== '..' && !unified.startsWith('../') ? unified : undefined;
}

/** The conversations of this window's objectives with the developer's own coding agents. */
export function agentConversations(adapter: Adapter) {
  const { agents, composer } = adapter;
  const live = new Map<string, Live>();
  const reviews = new Map<string, AnswerReview>();
  const streaming = new Map<string, NodeJS.Timeout>();
  const finished = new Map<string, AgentRun[]>();
  const recalled = new Map<string, readonly AgentRun[]>();
  const rebuilt = new Map<string, AgentRun>();
  /** The brief that a conversation received last, so the same one is not sent twice. */
  const briefed = new Map<string, string>();
  let disposed = false;

  const keyOf = (project: string, session: string) => `${project}/${session}`;
  const running = (turn: Live | undefined) => Boolean(turn && ['asking', 'starting', 'working'].includes(turn.state));
  const turnsOf = async (project: string, session: string) =>
    (await adapter.turns().list(project).catch(() => ({ turns: [] as readonly AgentTurn[] }))).turns.filter(item => item.session === session);

  /** Sends the newest state of a conversation to its page, at most ten times a second. */
  function stream(project: string, turn: Live): void {
    const key = keyOf(project, turn.session);
    if (!streaming.has(key))
      streaming.set(key, setTimeout(() => {
        streaming.delete(key);
        adapter.stream(project, turn.session);
      }, 100));
  }

  function settle(turn: Live, state: LiveState, note?: TurnNote): void {
    turn.state = state;
    turn.note = note;
    turn.ticket = randomUUID();
  }

  /** Follows one report of the agent. Whatever goes wrong here never reaches the agent or its answer. */
  function follow(project: WorkspaceProject, turn: Live, event: AgentEvent): void {
    turn.thinking = event.type === 'thought';
    switch (event.type) {
      case 'notice':
        turn.notices = [...turn.notices, event.text].slice(-20);
        break;
      case 'plan':
        turn.plan = event.steps;
        adapter.moved(project.identity);
        break;
      case 'text':
        if (turn.answer.length < maximumText)
          turn.answer += event.text;
        else
          turn.cut = true;
        break;
      case 'tool': {
        const known = turn.steps.get(event.id);
        const state = event.state ?? known?.state ?? 'running';
        const step: LiveStep = {
          kind: event.kind ?? known?.kind ?? 'other', state, title: event.title ?? known?.title ?? 'Uses a tool', paths: event.paths?.map(path => local(project, path) ?? path) ?? known?.paths ?? [],
          // The wait for an approval is not time that the step took.
          began: known && !(known.state === 'pending' && state === 'running') ? known.began : Date.now(), ended: known?.ended ?? (ended(state) ? Date.now() : undefined), facts: known?.facts, output: known?.output ?? '', quiet: known?.quiet
        };
        if (step.kind === 'execute') {
          if (event.output)
            step.output = (event.more ? step.output + event.output : event.output).slice(-maximumOutput);
          if (event.quiet)
            step.quiet = { ...event.quiet, at: new Date().toISOString() };
          if (!step.facts || step.title !== known?.title)
            step.facts = commandFacts(turn.index, step.title, turn.past);
        }
        turn.steps.set(event.id, step);
        if (!known || known.title !== step.title || known.paths.length !== step.paths.length)
          visit(project, turn, step);
        if (turn.steps.size > maximumSteps)
          turn.steps.delete(turn.steps.keys().next().value!);
        const files = changing(step) ? step.paths.filter(path => !isAbsolute(path)) : [];
        if (files.length)
          adapter.working(project, turn.session, turn.conversation?.agent.label ?? turn.agent, files);
        break;
      }
      case 'usage':
        turn.usage = { ...turn.usage, ...Object.fromEntries(Object.entries(event.usage).filter(([, value]) => value !== undefined)) };
        break;
      default:
    }
    stream(project.identity, turn);
  }

  /** Notes where the agent is: the files of its step, or those that its command names. */
  function visit(project: WorkspaceProject, turn: Live, { kind, paths, title }: LiveStep): void {
    const inside = paths.filter(path => !isAbsolute(path));
    const at = new Date().toISOString();
    for (const path of (inside.length || !turn.index || kind !== 'execute' ? inside : commandPaths(turn.index, title)).slice(0, 12))
      if (turn.places.at(-1)?.path !== path || turn.places.at(-1)?.kind !== kind)
        turn.places.push({ at, kind, path });
    turn.places = turn.places.slice(-maximumTrail);
    adapter.moved(project.identity);
  }

  /** A conversation as the pictures show it. */
  function runOf(turn: Live, end?: string): AgentRun {
    const current = [...turn.steps.values()].reverse().find(step => !ended(step.state));
    return {
      agent: turn.conversation?.agent.label ?? turn.agent, began: new Date(turn.began).toISOString(), id: turn.session, objective: turn.text.slice(0, 300), places: turn.places, plan: turn.plan, state: end ?? turn.state, work: workDone([...turn.steps.values()]),
      ...(end ? { ended: new Date().toISOString() } : current ? { now: (current.kind === 'execute' ? commandWords(current.title) : current.title).slice(0, 200) } : {})
    };
  }

  /** An earlier message as the Live view shows it, from its saved steps. What its commands named is read in today's files. */
  function rebuild(index: ProjectIndex, objective: string, turn: AgentTurn): AgentRun {
    const known = rebuilt.get(turn.id);
    if (known?.objective === objective)
      return known;
    const steps = turn.steps ?? [];
    let at = Date.parse(turn.sentUtc);
    const places: AgentPlace[] = [];
    for (const { kind, ms = 0, paths, title } of steps) {
      const inside = paths.filter(path => !isAbsolute(path));
      for (const path of (inside.length || kind !== 'execute' ? inside : commandPaths(index, title)).slice(0, 12))
        if (places.at(-1)?.path !== path || places.at(-1)?.kind !== kind)
          places.push({ at: new Date(at).toISOString(), kind, path });
      at += ms;
    }
    const run: AgentRun = { agent: turn.agent.label, began: turn.sentUtc, ended: turn.finishedUtc ?? turn.sentUtc, id: turn.session, objective, places: places.slice(-maximumTrail), plan: [], recalled: true, state: turn.outcome, work: workDone(steps) };
    if (rebuilt.size > 200)
      rebuilt.clear();
    rebuilt.set(turn.id, run);
    return run;
  }

  /** Shows what the agent asks and waits for the developer. The choices and their meaning are the agent's own. */
  function ask(project: WorkspaceProject, turn: Live, request: AgentRequest, here: () => boolean): Promise<AgentReply | undefined> {
    return new Promise(resolve => {
      turn.reply?.(undefined);
      turn.request = { ...request, paths: request.paths.map(path => local(project, path) ?? path) };
      turn.reply = reply => {
        turn.request = undefined;
        turn.reply = undefined;
        if (running(turn))
          settle(turn, 'working');
        resolve(reply);
        adapter.refresh();
      };
      settle(turn, 'asking');
      adapter.refresh();
      if (!here())
        void vscode.window.showInformationMessage(`${turn.conversation?.agent.label ?? 'Your agent'} waits for you: ${request.title.slice(0, 120)}`, 'Open').then(choice => {
          if (choice)
            void vscode.commands.executeCommand('moesis.project.open', { identity: project.identity, sessionId: turn.session });
        });
    });
  }

  function blocked(error: unknown): TurnNote {
    if (error instanceof AgentFailure)
      return { text: `Not sent. ${error.message}`, open: ({ failed: 'agents', incompatible: 'agents', missing: 'agent', provider: 'providers', 'sign-in': 'terminal' } as const)[error.reason] };
    return { text: 'Not sent. The agent could not be started. Look at its command under Coding agents.', open: 'agents' };
  }

  async function finish({ index: before, project, session }: TurnSubject, turn: Live, conversation: Conversation, record: AgentTurn, end: AgentEnd): Promise<void> {
    const store = adapter.turns();
    const { cachedTokens, costUsd, inputTokens, outputTokens } = { ...turn.usage, ...end.usage };
    const steps = [...turn.steps.values()].map(saved);
    const closed = await store.close(record, {
      outcome: end.outcome, detail: end.detail, elapsedMs: Date.now() - turn.began, model: conversation.session.model, usage: { cachedTokens, costUsd, inputTokens, outputTokens },
      ...(turn.answer.trim() ? { answer: { cut: turn.cut, text: turn.answer } } : {}), steps
    });
    live.delete(keyOf(project.identity, session.id));
    finished.set(project.identity, [runOf(turn, end.outcome), ...(finished.get(project.identity) ?? []).filter(run => run.id !== turn.session)].slice(0, keptRuns));
    adapter.moved(project.identity);
    composer.log('agent.ended', { outcome: end.outcome, milliseconds: closed.elapsedMs });
    adapter.refresh();
    // The answer is on the page already. What it changed is read now and added when it is known.
    const now = await adapter.subject(project, session.id).catch(() => undefined);
    if (before && now?.index) {
      const changed = changedFiles(before, now.index, new Set(steps.filter(changing).flatMap(step => step.paths)));
      await store.observe(closed, now.index.identity, changed, shapeChanges(before, now.index, changed.map(({ path }) => path)));
      adapter.refresh();
    }
  }

  /** Hands one message to the agent, once. The record is written first, so a window that closes leaves a sign of it. */
  async function deliver(subject: TurnSubject, turn: Live, agentId: string, here: () => boolean): Promise<void> {
    const { index: before, project, session } = subject;
    const key = keyOf(project.identity, session.id);
    const store = adapter.turns();
    let conversation: Conversation | undefined;
    let ended = false;
    let record: AgentTurn | undefined;
    let sent = false;
    const listener: AgentHandler = {
      event(event) {
        if (!turn.sending || live.get(key) !== turn)
          return;
        try {
          follow(project, turn, event);
        } catch (error) {
          composer.log('agent.report', { message: String(error) });
        }
      },
      request: request => ask(project, turn, request, here)
    };
    try {
      const last = lastConversation(await turnsOf(project.identity, session.id), session.id, agentId);
      conversation = await agents.converse(key, agentId, project.root, last?.conversation);
      turn.conversation = conversation;
      const handoff = turn.extras.handoff ? await adapter.handoff(project, session) : undefined;
      if (turn.cancelled || disposed || turn.scope !== adapter.scope())
        throw new AgentFailure('failed', 'You stopped it.');
      const { id } = conversation.session;
      const recipient = JSON.stringify([turn.scope, project.identity, session.id, agentId, id]);
      const brief = !turn.extras.delegated && turn.extras.brief && adapter.briefs() && turn.guide ? guideNote(turn.guide, conversation.tools) : undefined;
      // A conversation that goes on already has a brief that did not change.
      turn.familiar = Boolean(brief) && id === last?.conversation && briefed.get(recipient) === brief;
      turn.extras = { ...turn.extras, brief: Boolean(brief) && !turn.familiar };
      turn.brief = turn.extras.brief ? brief : undefined;
      if (last && id !== last.conversation)
        turn.notices.push(`${conversation.agent.label} could not go on with its earlier conversation, so it starts a new one.`);
      record = await store.open({
        activityScope: turn.scope, delegated: turn.extras.delegated,
        project: project.identity, session: session.id, investigation: turn.investigation, agent: { id: conversation.agent.id, label: conversation.agent.label, version: conversation.view().version },
        conversation: id, continued: id === last?.conversation, sentUtc: new Date().toISOString(), text: { bytes: Buffer.byteLength(turn.text), sha256: hash(turn.text) },
        references: references({ ...turn.extras, handoff: Boolean(handoff) }), ...(brief && turn.guide?.look.length ? { guided: turn.guide.look.map(({ path }) => path) } : {}), tools: conversation.tools, before: before?.identity ?? ''
      });
      if (turn.cancelled || disposed || turn.scope !== adapter.scope())
        throw new AgentFailure('failed', 'The request is no longer active.');
      // Opening the local receipt was asynchronous. A choice made in the meantime takes effect before dispatch.
      if (turn.extras.brief && !adapter.briefs()) {
        turn.extras = { ...turn.extras, brief: false };
        turn.brief = undefined;
        throw new AgentFailure('failed', 'Project context changed. Review the message before retrying.');
      }
      turn.recordId = record.id;
      turn.sending = true;
      conversation.listener = listener;
      turn.began = Date.now();
      const end = await conversation.session.send({
        text: turn.text, notes: [...(handoff ? [{ name: 'Handoff', text: handoff }] : []), ...(turn.extras.brief ? [{ name: contextName, text: brief! }] : [])], references: turn.extras.files.map(path => ({ name: path, path: join(project.root, path) }))
      }, () => {
        sent = true;
        if (turn.extras.brief)
          briefed.set(recipient, brief!);
        settle(turn, 'working');
        adapter.refresh();
      });
      turn.sending = false;
      ended = true;
      await finish(subject, turn, conversation, record, end);
    } catch (error) {
      composer.log('agent.failed', { ended, sent, message: error instanceof Error ? error.message : String(error) });
      if (record && !ended)
        await store.close(record, { outcome: sent ? 'unknown' : 'not-sent' }).catch(() => undefined);
      settle(turn, 'blocked', ended ? { text: 'The agent ended, and its answer could not be saved on this computer. It stays here until this window closes.', open: 'storage' } : sent ? { text: advice.unknown! } : blocked(error));
    } finally {
      turn.sending = false;
      if (conversation?.listener === listener)
        conversation.listener = undefined;
      turn.reply?.(undefined);
      adapter.refresh();
    }
  }

  /**
   * Carries out a message that the developer submitted: it goes to their agent exactly as written. If it cannot be handed
   * over, the page says why, and nothing leaves later by itself.
   */
  async function submit(subject: TurnSubject, extras: TurnExtras, here: () => boolean): Promise<void> {
    const { index, project, session } = subject;
    const key = keyOf(project.identity, session.id);
    if (running(live.get(key)))
      return;
    const { id, question } = latestOf(session);
    const turn: Live = {
      scope: adapter.scope(), investigation: id, session: session.id, text: question, state: 'starting', ticket: randomUUID(), agent: '', answer: '', began: Date.now(), cancelled: false, cut: false,
      extras, familiar: false, index, notices: [], past: [], places: [], plan: [], steps: new Map(), thinking: false
    };
    live.set(key, turn);
    const { agentId, profileId } = await composer.selection(project.identity, { session });
    turn.agent = agentId ?? '';
    if (profileId === 'local')
      settle(turn, 'local');
    else if (!agentId)
      settle(turn, 'blocked', { text: 'Not sent. Choose who answers: an agent on this computer or one of your providers.', open: 'agent' });
    adapter.refresh();
    // What Alphanso knows shows first. When it finds nothing or fails, the message goes out all the same.
    const { turns } = await adapter.turns().list(project.identity).catch(() => ({ turns: [] }));
    turn.past = pastCommands(turns);
    turn.guide = await adapter.guide(subject, turns).catch((error: unknown) => {
      composer.log('agent.report', { message: String(error) });
      return undefined;
    });
    adapter.refresh();
    if (turn.state === 'starting' && agentId)
      await deliver(subject, turn, agentId, here);
  }

  /** Runs an action from a page. An action on a state that is gone changes nothing and says so. */
  async function act(subject: TurnSubject, { action, reply, ticket }: Pick<TurnRequest, 'action' | 'reply' | 'ticket'>, here: () => boolean): Promise<void> {
    const { project, session } = subject;
    const turn = live.get(keyOf(project.identity, session.id));
    if (action === 'forget') {
      await adapter.turns().forget(project.identity, ticket);
      return adapter.refresh();
    }
    if (action === 'again' && !running(turn) && (!turn || turn.scope === adapter.scope()) &&
      (ticket === turn?.ticket || ticket === latestOf(session).id)) {
      const previous = turn?.extras ?? {
        files: [], handoff: false,
        delegated: (await turnsOf(project.identity, session.id)).find(item => item.investigation === ticket && item.delegated)?.delegated
      };
      return submit(subject, { ...previous, brief: !previous.delegated && adapter.briefs() }, here);
    }
    if (!turn || (ticket !== turn.ticket && !(action === 'stop' && ticket === '')) || (ticket && turn.scope !== adapter.scope()))
      throw new Error('This conversation moved on meanwhile. Look at it again before you continue.');
    if (action === 'reply')
      return turn.reply?.(reply);
    if (action === 'stop' && running(turn) && !turn.cancelled) {
      turn.cancelled = true;
      turn.reply?.(undefined);
      await turn.conversation?.session.stop();
    }
  }

  function describe(turn: Live) {
    const steps = [...turn.steps.values()];
    return {
      recordId: turn.recordId, stoppable: turn.sending && !turn.cancelled && turn.scope === adapter.scope(),
      brief: turn.brief, familiar: turn.familiar, guide: turn.guide, use: turn.guide?.look.length && (turn.brief || turn.familiar) ? guideUse(turn.guide.look.map(({ path }) => path), turn.places.map(({ path }) => path)) : undefined, work: workDone(steps),
      agent: turn.conversation?.agent.label, answer: turn.answer, began: new Date(turn.began).toISOString(), investigation: turn.investigation, note: turn.note, notices: turn.notices, plan: turn.plan,
      references: references(turn.extras), request: turn.request, state: turn.state,
      steps: steps.map(step => ({ ...saved(step), began: new Date(step.began).toISOString(), facts: step.facts, output: step.state === 'completed' ? '' : step.output, quiet: step.quiet })), thinking: turn.thinking, ticket: turn.ticket, usage: turn.usage
    };
  }

  function reviewOf(record: AgentTurn, subject: TurnSubject): AnswerReview | undefined {
    if (!record.answer || !subject.index)
      return undefined;
    const key = JSON.stringify([record.id, subject.index.identity, record.after, subject.checks.map(check => check.state)]);
    const known = reviews.get(key) ?? reviewAgentAnswer(record.answer.text, subject.index, record.changed, subject.checks);
    if (reviews.size > 200)
      reviews.clear();
    reviews.set(key, known);
    return known;
  }

  /** The messages of an objective with what came of each. Drawing it never sends anything. */
  async function view(subject: TurnSubject, evidence?: FollowUpEvidence) {
    const { project, session } = subject;
    const [history, earlier] = await Promise.all([adapter.turns().list(project.identity).catch(() => undefined), adapter.receipts().list(project.identity).catch(() => undefined)]);
    const turn = live.get(keyOf(project.identity, session.id));
    const own = history?.turns.filter(item => item.session === session.id) ?? [];
    const ended = own.filter(item => item.outcome !== 'open');
    const last = ended.at(-1);
    const { pending = false, report = undefined } = last?.after === undefined ? {} : adapter.report(subject, last);
    return {
      suggestion: !turn && !history?.unreadable && own.at(-1)?.project === project.identity
        ? nextQuestion(own.at(-1), adapter.scope(), latestOf(session).id, subject.index?.identity, evidence) : undefined,
      activity: recordedRuns(history?.turns, adapter.scope(), project.identity, session.id, history?.unreadable),
      live: turn && turn.scope === adapter.scope() ? describe(turn) : undefined, report, reporting: pending,
      messages: askedIn(session).map(item => ({
        id: turn && item.ids.includes(turn.investigation) ? turn.investigation : item.id, question: item.question, observedUtc: item.observedUtc,
        runs: ended.filter(run => item.ids.includes(run.investigation)).map(run => ({
          advice: advice[run.outcome], agent: run.agent.label, answer: run.answer && { ...run.answer, id: savedId(run) }, changed: run.changed, detail: run.detail, elapsedMs: run.elapsedMs, finishedUtc: run.finishedUtc ?? run.sentUtc,
          id: run.id, model: run.model, outcome: run.outcome, references: run.references, review: run === last ? reviewOf(run, subject) : undefined, steps: run.steps ?? [], usage: run.usage, work: run.steps && workDone(run.steps),
          use: run.guided && subject.index ? guideUse(run.guided, rebuild(subject.index, item.question.slice(0, 300), run).places.map(({ path }) => path)) : undefined
        })),
        // A request of an earlier version. Its text was not kept, and nothing sends it again.
        earlier: earlier?.receipts.filter(receipt => item.ids.some(id => id === receipt.investigation)).map(({ approvedUtc, origin, outcome }) => ({ approvedUtc, origin, outcome })) ?? []
      }))
    };
  }

  return {
    act, submit, view,
    busy: () => [...live.values()].some(running),
    /** The newest state of a conversation that is under way, for a page that draws it again many times. */
    live(project: string, session: string) {
      const turn = live.get(keyOf(project, session));
      return turn && turn.scope === adapter.scope() ? describe(turn) : undefined;
    },
    /**
     * The conversations of a project: those that are under way, those that ended last in this window, and then the latest
     * ones from the records of this computer, once `recall` read them.
     */
    runs(project: string): AgentRun[] {
      const going = [...live].filter(([key, turn]) => key.startsWith(`${project}/`) && running(turn)).map(([, turn]) => runOf(turn));
      const here = [...going, ...(finished.get(project) ?? []).filter(run => !going.some(item => item.id === run.id))].slice(0, keptRuns);
      return [...here, ...(recalled.get(project) ?? []).filter(run => !here.some(item => item.id === run.id))].slice(0, recalledRuns);
    },
    /** Reads the latest message of each objective again, so the Live view has something to show before an agent starts. */
    async recall(project: string, index: ProjectIndex, sessions: readonly Pick<ProjectSession, 'id' | 'investigations' | 'objective'>[]): Promise<void> {
      const { turns } = await adapter.turns().list(project).catch(() => ({ turns: [] as readonly AgentTurn[] }));
      const asked = new Map(sessions.map(session => [session.id, session]));
      const latest = new Map(turns.filter(turn => asked.has(turn.session) && turn.steps?.length).map(turn => [turn.session, turn]));
      recalled.set(project, [...latest.values()].sort((left, right) => right.sentUtc.localeCompare(left.sentUtc)).slice(0, recalledRuns).map(turn => {
        const { investigations, objective } = asked.get(turn.session)!;
        return rebuild(index, (investigations.find(item => item.id === turn.investigation)?.question ?? objective).slice(0, 300), turn);
      }));
    },
    /** Whether a message of this objective is on its way, so its tab is not taken for another one. */
    waiting: (session: string) => [...live.values()].some(turn => turn.session === session && running(turn)),
    /** Every message to an agent that this computer keeps for a project. */
    stored: async (project: string) => (await adapter.turns().list(project).catch(() => ({ turns: [] as readonly AgentTurn[] }))).turns,
    /** Where the latest message of an objective stands, for a list. */
    async progress(project: WorkspaceProject, session: ProjectSession): Promise<{
      agent?: string;
      changed?: number;
      note?: string;
      state: string
    } | undefined> {
      const turn = live.get(keyOf(project.identity, session.id));
      if (turn)
        return { state: turn.state, agent: turn.conversation?.agent.label, note: turn.note?.text };
      const last = (await turnsOf(project.identity, session.id)).at(-1);
      return last && { state: last.outcome, agent: last.agent.label, changed: last.changed?.length, note: last.detail };
    },
    /** The answer with this identity as it can be kept, with what its review found now. */
    async held(subject: TurnSubject, id: string): Promise<HeldAnswer | undefined> {
      const { project, session } = subject;
      const item = (await turnsOf(project.identity, session.id)).find(turn => turn.answer && savedId(turn) === id);
      const review = item && reviewOf(item, subject);
      return item?.answer && {
        id, investigation: item.investigation, question: session.investigations.find(question => question.id === item.investigation)?.question ?? session.objective, text: item.answer.text, model: item.model ?? '', profile: item.agent.label,
        observedUtc: item.finishedUtc ?? item.sentUtc, citations: { matched: review?.matched ?? 0, total: review?.total ?? 0 }, notes: review?.notes.map(note => note.text) ?? []
      };
    },
    /** The chosen agent's own conversation about an objective, so that looking at its permissions goes on with it. */
    async conversationToResume(project: string, session: ProjectSession): Promise<string | undefined> {
      const { agentId } = await composer.selection(project, { session });
      return agentId ? lastConversation(await turnsOf(project, session.id), session.id, agentId)?.conversation : undefined;
    },
    /** The agent that worked last on an objective. */
    lastAgent: async (project: string, session: string) => (await turnsOf(project, session)).filter(item => !['not-sent', 'sign-in'].includes(item.outcome)).at(-1)?.agent,
    dispose() {
      disposed = true;
      for (const timer of streaming.values())
        clearTimeout(timer);
      for (const turn of [...live.values()].filter(running)) {
        turn.cancelled = true;
        turn.reply?.(undefined);
        void turn.conversation?.session.stop().catch(() => undefined);
      }
    }
  };
}

export type AgentConversations = ReturnType<typeof agentConversations>;
export type ConversationPage = Awaited<ReturnType<AgentConversations['view']>>;

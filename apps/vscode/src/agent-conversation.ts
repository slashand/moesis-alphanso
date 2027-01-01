import { displayText, resultChannels, RunHealth } from './run-health.js';
import type { Destination, OnDeck } from './on-deck.js';
import { phaseText, TurnLifecycle } from './turn-lifecycle.js';
import { nextQuestion, type FollowUpEvidence } from './composer-suggestion.js';
import { ownProfileId } from './coding-agents.js';
import { recordedRuns } from './composer-activity.js';
import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute, join, relative, sep } from 'node:path';
import {
  answerId, changedFiles, commandFacts, commandPaths, compareVersions, guideNote, guideUse, lastConversation, pastCommands, projectInsight, releaseEvidence, reviewAgentAnswer, shapeChanges, workDone
} from '@moesis/alphanso/project-workspace';
import type {
  AgentTurn, AgentTurnStep, AgentTurnStore, ContextDelivery, TurnActivity, AnswerReceiptStore, AnswerReview, CommandFacts, HeldAnswer, PastCommand, ProjectIndex, ProjectSession, WorkDone, WorkGuide, WorkReport, ContextSwitch
} from '@moesis/alphanso/project-workspace';
import { AgentFailure } from '@moesis/moesis/agents';
import { projectFile } from '@moesis/workspace/project-source';
import type { AgentEnd, AgentEvent, AgentHandler, AgentMessage, AgentQuiet, AgentReply, AgentRequest, AgentUsage } from '@moesis/moesis/agents';
import * as vscode from 'vscode';
import type { CodingAgents, Conversation } from './coding-agents.js';
import type { ComposerService } from './composer-service.js';
import type { ProjectCommand } from './project-commands.js';
import { addedFilesLabel, addedFilesPattern, carryReviewed, ReviewedRefusal } from './reviewed-inputs.js';
import type { ReviewedBatch } from './reviewed-inputs.js';
import type { WorkspaceProject } from './project-session-service.js';

const maximumSteps = 300;
const maximumText = 400_000;
const maximumOutput = 160_000;
function health(): RunHealth {
  const settings = vscode.workspace?.getConfiguration?.('moesis.progress');
  const limit = (key: string, fallback: number) => {
    const value = settings?.get<number>(key);
    return value && Number.isSafeInteger(value) && value >= (key === 'identicalReads' ? 2 : 1) ? value : fallback;
  };
  return new RunHealth({ quietSeconds: limit('quietSeconds', 30), stopSeconds: limit('stopSeconds', 8), identicalReads: limit('identicalReads', 3) });
}
const maximumTrail = 80;
const contextName = 'Alphanso context';

/** Global across plans, workspaces and restarts. Only an explicit opt-out disables automatic sharing. */
export function projectBriefPreference(state: Pick<vscode.Memento, 'get' | 'update'>) {
  const key = 'moesis.projectBrief.v1';
  let disabling = 0;
  const choice = (): ContextDelivery['preference'] => {
    const value = disabling ? false : state.get<boolean>(key);
    return value === false ? 'off' : value === true ? 'on' : 'default';
  };
  async function set(on: boolean): Promise<void> {
    if (!on)
      disabling++;
    try {
      await state.update(key, on);
    } finally {
      if (!on)
        disabling--;
    }
  }
  return { choice, enabled: () => choice() !== 'off', set };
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
  /** After-turn consent is valid only while this exact transport and selection survive. */
  followUp?: { target: Destination; connection: Conversation; id: string };
  /** The context that Alphanso prepared for this message. */
  brief: boolean;
  /** Plan steps never inherit the enclosing objective's sharing preference, including on retry. */
  delegated?: true;
  /** Saved project files. */
  files: readonly string[];
  /** What another agent did here goes along. `auto` attaches it only when somebody else answered last. */
  handoff: boolean | 'auto';
  /** How many files the developer added to this message. It stays after they left, so a retry knows they are gone. */
  added?: number;
  /** Count and selected delivery form only, safe to retain when the payload is dropped. */
  addedLabel?: string;
  /** What the developer added to this one message, until it is handed over. It is then dropped and never sent again. */
  reviewed?: ReviewedBatch
};

type LiveState = 'asking' | 'blocked' | 'local' | 'starting' | 'working';

/** A step while the message is under way. Only the bounded public channels may reach history. */
type LiveStep = AgentTurnStep & {
  began: number;
  command?: string;
  ended?: number;
  facts?: CommandFacts;
  output?: string;
  diff?: string;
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
  activity?: TurnActivity;
  timeline?: readonly { ms: number; text: string }[];
  agent: string;
  began: string;
  /** Set when the message ended. */
  ended?: string;
  id: string;
  now?: string;
  stopTicket?: string;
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
  target?: Destination;
  dialogue: { text: string; answer: string; afterStep: number }[];
  contextLost?: true;
  delivery: ContextDelivery;
  health: RunHealth;
  stopTicket: string;
  lifecycle: TurnLifecycle;
  scope: string;
  recordId?: string;
  attributed?: boolean;
  sending?: boolean;
  investigation: string;
  session: string;
  text: string;
  state: LiveState;
  ticket: string;
  agent: string;
  answer: string;
  separateUpdate?: boolean;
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
  switched?: AgentTurn['switched'];
  usage?: AgentUsage
};

/** A message that reached somebody. */
const reached = (turn: AgentTurn) => !['not-sent', 'sign-in'].includes(turn.outcome);

/** Who answered before a message, when another agent, profile or model answers this one. */
function changeOf(run: AgentTurn, before: AgentTurn | undefined) {
  const same = before?.agent.id === run.agent.id;
  const renewed = run.switched?.renewed;
  if (!before || same && !renewed && (!before.model || !run.model || before.model === run.model))
    return undefined;
  return { same, renewed, from: before.agent.label, fromModel: before.model, to: run.agent.label, toModel: run.model, passed: run.switched?.passed, full: run.switched?.full };
}

/** What each agent or model reported for one objective, and how full the context of the last one is. */
function meterOf(turns: readonly AgentTurn[]) {
  const by = new Map<string, { agent: string; model?: string; messages: number; cachedTokens?: number; inputTokens?: number; outputTokens?: number; costUsd?: number }>();
  const add = (left: number | undefined, right: number | undefined) => right === undefined ? left : (left ?? 0) + right;
  for (const { agent, model, usage } of turns) {
    const key = JSON.stringify([agent.id, model]);
    const row = by.get(key) ?? { agent: agent.label, model, messages: 0 };
    by.set(key, { ...row, messages: row.messages + 1, inputTokens: add(row.inputTokens, usage?.inputTokens), cachedTokens: add(row.cachedTokens, usage?.cachedTokens),
      outputTokens: add(row.outputTokens, usage?.outputTokens), costUsd: add(row.costUsd, usage?.costUsd) });
  }
  const last = turns.at(-1);
  return last && { rows: [...by.values()], agentId: last.agent.id, agent: last.agent.label, model: last.model, contextTokens: last.usage?.contextTokens, contextLimit: last.usage?.contextLimit };
}

type Adapter = {
  deck?: OnDeck;
  after?(subject: TurnSubject, next: NonNullable<TurnExtras['followUp']>, text: string): Promise<boolean>;
  scope(): string;
  agents: Pick<CodingAgents, 'converse' | 'outcome'> & Partial<Pick<CodingAgents, 'current' | 'release'>>;
  /** Whether the developer lets the context from Alphanso go along. */
  briefs(): boolean;
  choice?(): ContextDelivery['preference'];
  permitted?(project: WorkspaceProject): boolean;
  composer: Pick<ComposerService, 'log' | 'selection'>;
  /** What Alphanso finds about a message in the saved project before an agent starts. */
  guide(subject: TurnSubject, turns: readonly AgentTurn[]): Promise<WorkGuide | undefined>;
  /** What the recipient missed in an objective, in the words of Alphanso. */
  handoff(project: WorkspaceProject, session: ProjectSession, recipient: string, turns: readonly AgentTurn[]): Promise<Partial<Omit<ContextSwitch, 'text'>> & Pick<ContextSwitch, 'text'> | undefined>;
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
  limit: 'Review the partial result before continuing.',
  refused: 'The agent declined this message.',
  stopped: 'Stopped. What the agent changed before stays in your files.',
  unknown: 'The agent went away before it reported an end. It may have worked on this message, so it is not sent again by itself. Look at the changed files first.'
};

function timeline(activity: TurnActivity | undefined, agent: string) {
  return activity?.phases?.map(({ ms, phase }) => ({ ms, text: phaseText(phase, agent) }));
}

/** Only older own-model sessions used these exact search titles for the built-in server. Leave other agents' labels alone. */
function recordedSteps(turn: AgentTurn): readonly AgentTurnStep[] {
  const steps = turn.steps ?? [];
  if (turn.activity || !turn.tools || !turn.agent.id.startsWith('saved.')) {
    return steps;
  }
  return steps.map(step => {
    const match = step.kind === 'search' && !step.tool &&
      /^Project (brief|calls|card|consumers|context|dependencies|evidence|health|history|impact|release|report|wiki)$/.exec(step.title);
    return match ? { ...step, tool: 'project_' + match[1] } : step;
  });
}

/** A partial answer comes from local observations, even when the agent only promised more work. */
function partialResult(run: AgentTurn, question: string, comparison?: string): string | undefined {
  if (!['failed', 'limit', 'refused', 'stopped', 'unknown'].includes(run.outcome))
    return;
  const legacy = run.outcome === 'limit' && run.detail?.startsWith('60 requests for one message.') && run.agent.id.startsWith('saved.');
  const reason = legacy ? 'Moesis reached its limit of 60 exchanges.' : run.detail ?? advice[run.outcome] ?? 'The request failed.';
  const work = workDone(recordedSteps(run));
  const compared = comparison ?? compareVersions(question);
  const changed = run.changed ? run.changed.length ? 'Saved changes observed in ' + run.changed.slice(0, 5).map(item => item.path).join(', ') + '.' : 'No saved changes observed.' : 'Saved changes have not been verified.';
  const visited = [...new Set((run.steps ?? []).filter(step => step.state === 'completed' && step.kind === 'read').flatMap(step => step.paths))].slice(0, 3);
  return [reason, compared ?? 'The requested outcome remains unverified.',
    'Recorded ' + work.read + ' files read, ' + work.searches + ' searches and ' + work.commands + ' commands.',
    work.tools ? 'Project tools requested ' + work.tools + ', completed ' + work.toolsCompleted + '.' : '',
    visited.length ? 'Read ' + visited.join(', ') + '.' : '', changed,
    !compared ? 'Review the last completed step before continuing.' : ''
  ].filter(Boolean).join(' ');
}

/** Verify the exact local resolver and its inputs on both sides of an approved editor change. */
function releaseObjective(subject: TurnSubject, text: string): AgentMessage['objective'] {
  const { index, project } = subject;
  const evidence = index && releaseEvidence(index, text);
  if (!index || !evidence?.repair || !evidence.page.includes('/') ||
    /\b(?:also|additionally|then (?:add|build|test|run|publish|deploy)|do not (?:fix|edit)|don't (?:fix|edit))\b/i.test(text)) {
    return;
  }
  const { binding, repairable } = evidence;
  const original = binding && index.sources.get(binding.file)!.text;
  const expected = original?.replace(/\/staging\.json(?=['"])/, '/production.json');
  const normalized = (value?: string) => value?.replace(/\r\n?/g, '\n');

  async function matches(after: boolean): Promise<boolean> {
    if (!binding || !repairable || !expected || expected === original) {
      return false;
    }
    for (const name of [binding.file, binding.manifest, binding.production, binding.staging]) {
      const path = await projectFile(project.root, name);
      if (!path) {
        return false;
      }
      const uri = vscode.Uri.file(path);
      if (vscode.workspace.textDocuments.some(item => item.uri.toString() === uri.toString() && item.isDirty) ||
        (await vscode.workspace.fs.stat(uri)).size > 65_536) {
        return false;
      }
      const saved = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
      const required = after && name === binding.file ? expected : index!.sources.get(name)!.text;
      if (normalized(saved) !== normalized(required)) {
        return false;
      }
    }
    return true;
  }

  return {
    unavailable(input) {
      const command = input as { program?: string; arguments?: unknown };
      const args = command.arguments;
      if (!Array.isArray(args) || !args.every(item => typeof item === 'string')) {
        return false;
      }
      const host = evidence.page.split('/')[0].toLowerCase();
      return args.some(arg => arg.toLowerCase().includes(host) && /https?:\/\//i.test(arg)) ||
        evidence.siteMissing && /^git(?:\.exe)?$/i.test(command.program ?? '') && ['log', 'rev-list'].includes(args[0]) && args.includes('--all');
    },
    async permits(paths, replacement) {
      return Boolean(binding && paths.length === 1 && paths[0] === binding.file && replacement &&
        replacement.before === normalized(original) && replacement.after === normalized(expected) && await matches(false));
    },
    async verify() {
      if (!binding || !expected || !await matches(true)) {
        return;
      }
      const sources = new Map(index.sources);
      sources.set(binding.file, { path: binding.file, text: expected, bytes: Buffer.byteLength(expected), sha256: hash(expected) });
      const current = releaseEvidence({ ...index, sources }, text)?.binding;
      if (current?.selected === binding.production && current.rendered.replace(/>\s+|\s+</g, part => part.trim()).includes('>' + binding.productionVersion + '<')) {
        return 'Alphanso verified the local repair. The page imported staging. Changed only the import in ' + binding.file +
          ' to use ' + binding.production + '. The saved template now renders ' + current.selectedVersion +
          ' from that catalog. Live publication and deployment remain unverified.';
      }
    }
  };
}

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
const references = ({ added, addedLabel, brief, files, handoff }: TurnExtras) => [...files, ...(added ? [addedLabel ?? addedFilesLabel(added)] : []), ...(handoff === true ? ['Handoff'] : []), ...(brief ? [contextName] : [])];
const ended = (state: string) => ['completed', 'failed', 'denied', 'stopped'].includes(state);
const saved = ({ operation, command, output, summary, error, diff, limitation, answerOffset, began, ended: end, kind, paths, state, title, tool, reused, offsetMs, exitCode }: LiveStep): AgentTurnStep => ({
  operation, command, output, summary, error, diff, limitation, answerOffset, kind, state, title, paths, tool, reused, offsetMs, ...(exitCode === undefined ? {} : { exitCode }), ...(end === undefined ? {} : { ms: end - began })
});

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
  const briefed = new WeakMap<Conversation['session'], string>();
  /** Objectives whose next message starts a new conversation with the same agent, by the agent that was asked. */
  const renewals = new Map<string, string>();
  /** The larger window that was chosen for an objective, so a conversation that opens again keeps it. */
  const windows = new Map<string, { agent: string; id: string }>();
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
    if (event.type === 'text' && event.text && turn.delivery.state === 'dispatched' && turn.conversation?.session.inputWindow !== 'direct')
      turn.delivery = { ...turn.delivery, responded: true };
    if (turn.target && (event.type === 'mode' && event.mode !== turn.target.mode || turn.conversation?.session.model !== turn.target.model))
      void adapter.deck?.close(turn.target).then(() => adapter.refresh()).catch(() => undefined);
    if (event.type !== 'tool')
      turn.health.observe(event);
    turn.thinking = event.type === 'thought';
    switch (event.type) {
      case 'exchange':
        if (event.phase === 'response' && turn.delivery.state === 'dispatched')
          turn.delivery = { ...turn.delivery, state: 'acknowledged' };
        break;
      case 'notice':
        if (event.contextLost)
          turn.contextLost = true;
        turn.notices = [...turn.notices, event.text].slice(-20);
        break;
      case 'plan':
        turn.plan = event.steps;
        break;
      case 'thought':
        turn.separateUpdate = true;
        break;
      case 'text': {
        // A delta may be half a word. Only an intervening operation separates messages.
        if (!event.text)
          break;
        const gap = turn.separateUpdate && turn.answer && !turn.answer.endsWith('\n\n') && !event.text.startsWith('\n\n')
          ? turn.answer.endsWith('\n') || event.text.startsWith('\n') ? '\n' : '\n\n' : '';
        turn.separateUpdate = false;
        const remaining = maximumText - turn.answer.length;
        const addition = gap + event.text;
        turn.answer += addition.slice(0, remaining);
        turn.cut ||= addition.length > remaining;
        break;
      }
      case 'tool': {
        const known = turn.steps.get(event.id);
        const frozen = known && ended(known.state);
        if (frozen && [event.output, event.diff, event.exitCode, event.error, event.summary].every(item => item === undefined))
          return;
        if (!known)
          turn.separateUpdate = true;
        const state = frozen ? known.state : event.state ?? known?.state ?? 'running';
        let remaining = maximumOutput;
        for (const other of turn.steps.values())
          if (other !== known)
            remaining -= (other.output?.length ?? 0) + (other.error?.length ?? 0) + (other.summary?.length ?? 0) + (other.diff?.length ?? 0) + (other.command?.length ?? 0);
        const channels = resultChannels(event, known, Math.max(0, remaining));
        const step: LiveStep = {
          answerOffset: known?.answerOffset ?? turn.answer.length,
          offsetMs: known?.offsetMs ?? Date.now() - turn.began,
          tool: event.tool ?? known?.tool, reused: event.reused ?? known?.reused,
          kind: event.kind ?? known?.kind ?? 'other', state, title: displayText(event.title ?? known?.title ?? 'Uses a tool', 400), paths: event.paths?.slice(0, 24).map(path => displayText(local(project, path) ?? path, 500)) ?? known?.paths ?? [],
          // The wait for an approval is not time that the step took.
          began: known && !(known.state === 'pending' && state === 'running') ? known.began : Date.now(), ended: known?.ended ?? (ended(state) ? Date.now() : undefined), facts: known?.facts,
          operation: known?.operation ?? randomUUID(), ...channels, quiet: known?.quiet, exitCode: event.exitCode ?? known?.exitCode
        };
        turn.health.observe(event, step, known);
        if (step.kind === 'execute') {
          if (event.quiet)
            step.quiet = { ...event.quiet, at: new Date().toISOString() };
          if (!step.facts || step.title !== known?.title)
            step.facts = commandFacts(turn.index, step.title, turn.past);
        }
        turn.steps.set(event.id, step);
        if (!known || known.title !== step.title || known.paths.length !== step.paths.length)
          visit(turn, step);
        if (turn.steps.size > maximumSteps) {
          turn.lifecycle.trim();
          turn.steps.delete(turn.steps.keys().next().value!);
        }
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
    turn.lifecycle.follow(event, turn.steps.values(), turn.state === 'asking');
    const followUp = turn.extras.followUp;
    if (followUp && !turn.attributed && (event.type === 'tool' && event.state === 'running' || event.type === 'text' && event.text)) {
      turn.attributed = true;
      void adapter.deck?.receipt(followUp.target, followUp.id, 'executing').catch(() => undefined);
    }
    stream(project.identity, turn);
  }

  /** Notes where the agent is: the files of its step, or those that its command names. */
  function visit(turn: Live, { kind, paths, title }: LiveStep): void {
    const inside = paths.filter(path => !isAbsolute(path));
    const at = new Date().toISOString();
    for (const path of (inside.length || !turn.index || kind !== 'execute' ? inside : commandPaths(turn.index, title)).slice(0, 12))
      if (turn.places.at(-1)?.path !== path || turn.places.at(-1)?.kind !== kind)
        turn.places.push({ at, kind, path });
    turn.places = turn.places.slice(-maximumTrail);
  }

  /** A conversation as the pictures show it. */
  function runOf(turn: Live, end?: string): AgentRun {
    const { now, stoppable } = describe(turn);
    return {
      activity: turn.lifecycle.receipt(), timeline: timeline(turn.lifecycle.receipt(), turn.conversation?.agent.label ?? 'Agent'),
      agent: turn.conversation?.agent.label ?? turn.agent, began: new Date(turn.began).toISOString(), id: turn.session, objective: turn.text.slice(0, 300), places: turn.places, plan: turn.plan, state: end ?? turn.state, work: workDone([...turn.steps.values()]),
      ...(end ? { ended: new Date().toISOString() } : { now, stopTicket: stoppable ? turn.stopTicket : undefined })
    };
  }

  /** An earlier message as the Live view shows it, from its saved steps. What its commands named is read in today's files. */
  function rebuild(index: ProjectIndex, objective: string, turn: AgentTurn): AgentRun {
    const known = rebuilt.get(turn.id);
    if (known?.objective === objective)
      return known;
    const steps = recordedSteps(turn);
    const began = turn.activity && turn.finishedUtc && turn.elapsedMs !== undefined
      ? new Date(Date.parse(turn.finishedUtc) - turn.elapsedMs).toISOString() : turn.sentUtc;
    let at = Date.parse(began);
    const places: AgentPlace[] = [];
    for (const { kind, ms = 0, offsetMs, paths, title } of steps) {
      if (offsetMs !== undefined)
        at = Date.parse(began) + offsetMs;
      const inside = paths.filter(path => !isAbsolute(path));
      for (const path of (inside.length || kind !== 'execute' ? inside : commandPaths(index, title)).slice(0, 12))
        if (places.at(-1)?.path !== path || places.at(-1)?.kind !== kind)
          places.push({ at: new Date(at).toISOString(), kind, path });
      at += ms;
    }
    const run: AgentRun = { activity: turn.activity, timeline: timeline(turn.activity, turn.agent.label), agent: turn.agent.label, began, ended: turn.finishedUtc ?? turn.sentUtc, id: turn.session, objective, places: places.slice(-maximumTrail), plan: [], recalled: true, state: turn.outcome, work: workDone(steps) };
    if (rebuilt.size > 200)
      rebuilt.clear();
    rebuilt.set(turn.id, run);
    return run;
  }

  /** Shows what the agent asks and waits for the developer. The choices and their meaning are the agent's own. */
  function ask(project: WorkspaceProject, turn: Live, request: AgentRequest, here: () => boolean): Promise<AgentReply | undefined> {
    return new Promise(resolve => {
      turn.reply?.(undefined);
      turn.health.question(true);
      turn.request = { ...request, paths: request.paths.map(path => local(project, path) ?? path) };
      turn.reply = reply => {
        if (request.kind === 'question' && !turn.cancelled && turn.scope === adapter.scope() && turn.dialogue.length < 16)
          for (const item of request.questions.filter(item => !item.secret).slice(0, 4)) {
            const answer = reply?.answers?.[item.id]?.join(', ');
            turn.dialogue.push({ text: (item.text || item.title).slice(0, 4000), answer: answer?.slice(0, 4000) || 'Cancelled', afterStep: turn.steps.size });
          }
        turn.health.question(false);
        turn.request = undefined;
        turn.reply = undefined;
        if (running(turn)) {
          turn.lifecycle.enter('working');
          settle(turn, 'working');
        }
        resolve(reply);
        adapter.refresh();
      };
      turn.lifecycle.enter('approval');
      adapter.moved(project.identity);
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
    const { contextLimit, contextRequests, contextTokens, cachedTokens, costUsd, inputTokens, outputTokens } = { ...turn.usage, ...end.usage };
    const steps = [...turn.steps.values()].map(step => {
      const item = saved(step);
      return !ended(item.state) ? { ...item, state: end.outcome === 'stopped' ? 'stopped' : 'unknown' } : item;
    });
    turn.lifecycle.enter('finishing');
    const health = turn.health.view();
    const closed = await store.close(record, {
      delivery: turn.delivery, activity: { ...turn.lifecycle.receipt(), firstResultMs: health.firstResultMs, summary: health.summary }, dialogue: turn.dialogue.length ? turn.dialogue : undefined,
      outcome: end.outcome, detail: end.detail, elapsedMs: turn.health.view().elapsedMs, model: conversation.session.model, usage: { contextLimit, contextRequests, contextTokens, cachedTokens, costUsd, inputTokens, outputTokens },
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

  /** Record a blocked message even when the selected profile cannot open a session. No prompt text goes in the receipt. */
  function notSent({ index, project, session }: TurnSubject, turn: Live, agentId: string) {
    return adapter.turns().open({
      delivery: { state: 'failed' }, activityScope: turn.scope, project: project.identity, session: session.id,
      investigation: turn.investigation, agent: { id: agentId, label: latestOf(session).strategy?.profileLabel ?? 'Selected agent' },
      conversation: turn.ticket, continued: false, sentUtc: new Date().toISOString(), text: { bytes: Buffer.byteLength(turn.text), sha256: hash(turn.text) },
      references: [], tools: false, before: index?.identity ?? ''
    }).catch(() => undefined);
  }

  /** Hands one message to the agent, once. The record is written first, so a window that closes leaves a sign of it. */
  async function deliver(subject: TurnSubject, turn: Live, agentId: string, profileId: string, here: () => boolean): Promise<void> {
    const { index: before, project, session } = subject;
    const key = keyOf(project.identity, session.id);
    const store = adapter.turns();
    let conversation: Conversation | undefined;
    let ended = false;
    let record: AgentTurn | undefined;
    let sent = false;
    let clock: NodeJS.Timeout | undefined;
    const listener: AgentHandler = {
      event(event) {
        if (!turn.sending || live.get(key) !== turn)
          return;
        try {
          follow(project, turn, event);
        } catch (error) {
          composer.log('agent.report', { message: 'Agent event could not be recorded' });
        }
      },
      async drain() {
        const target = turn.target;
        if (!target || !adapter.deck || !target.window || !adapter.deck.view(target, target).some(item => item.state === 'waiting'))
          return;
        const selection = await composer.selection(project.identity, { session });
        const valid = () => !disposed && turn.sending === true && !turn.request && !turn.cancelled && ![...turn.steps.values()].some(step => !['completed', 'failed', 'denied', 'stopped'].includes(step.state)) && live.get(key) === turn &&
          conversation?.listener === listener && target.scope === adapter.scope() && adapter.permitted?.(project) !== false &&
          selection.agentId === target.agent && selection.profileId === target.profile && selection.permission === target.permission &&
          conversation.session.mode === target.mode && conversation.session.model === target.model;
        const next = await adapter.deck.take(target, 'waiting', valid);
        if (!next)
          return;
        if (!valid()) {
          await adapter.deck.receipt(target, next.id, 'rejected');
          return;
        }
        adapter.refresh();
        return { text: next.text, async confirm() {
          await adapter.deck?.receipt(target, next.id, 'confirmed');
          adapter.refresh();
        } };
      },
      request: request => turn.sending && !turn.cancelled && turn.scope === adapter.scope() && !turn.request && live.get(key) === turn
        ? ask(project, turn, request, here) : Promise.resolve(undefined)
    };
    const reviewed = turn.extras.reviewed;
    // What was added goes to the recipient that the developer saw, or to nobody.
    const addressed = async () => {
      if (!reviewed)
        return;
      const route = await composer.selection(project.identity, { session });
      if (!vscode.workspace.isTrusted || route.agentId !== agentId || route.profileId !== reviewed.profile || reviewed.agent !== agentId ||
        reviewed.project !== project.identity || (reviewed.session && reviewed.session !== session.id))
        throw new AgentFailure('failed', 'Who answers changed before the added files left, so nothing was sent. Add them to a new message.');
    };
    try {
      turn.lifecycle.enter('dispatch');
      await addressed();
      const earlier = (await turnsOf(project.identity, session.id)).filter(item => item.activityScope === turn.scope);
      const last = lastConversation(earlier, session.id, agentId);
      const previous = earlier.filter(reached).at(-1);
      const changed = Boolean(previous && previous.agent.id !== agentId);
      if (disposed || turn.cancelled || turn.scope !== adapter.scope() || adapter.permitted?.(project) === false)
        throw new AgentFailure('failed', 'The project or account is no longer active.');
      const renewed = Boolean(last) && !changed && !turn.extras.followUp && renewals.get(key) === agentId;
      const leave = renewed ? agents.release?.(key) : undefined;
      conversation = await agents.converse(key, agentId, project.root, renewed ? undefined : last?.conversation, profileId);
      leave?.();
      turn.conversation = conversation;
      const wanted = windows.get(key);
      if (wanted?.agent === agentId && conversation.session.window !== wanted.id)
        await conversation.session.setWindow?.(wanted.id).catch(() => { turn.notices.push(`${conversation!.agent.label} did not accept the larger window again. It uses its own.`); });
      const passes = turn.extras.handoff === 'auto' || renewed ? (changed || renewed) && adapter.briefs() : turn.extras.handoff;
      // A new conversation of the same agent knows nothing, so it gets the record as another agent would.
      const passed = passes ? await adapter.handoff(project, session, renewed ? '' : agentId, earlier) : undefined;
      const handoff = passed?.text;
      turn.extras = { ...turn.extras, handoff: Boolean(handoff) };
      turn.switched = changed || renewed ? { from: previous!.agent.label, fromModel: previous!.model, full: passed?.full, passed: passed?.passed, ...(renewed ? { renewed } : {}) } : undefined;
      if (turn.cancelled || disposed || turn.scope !== adapter.scope())
        throw new AgentFailure('failed', 'The message was stopped or the account changed.');
      const { id, mode } = conversation.session;
      if (conversation.agent.id !== agentId || adapter.permitted?.(project) === false)
        throw new AgentFailure('failed', 'The recipient or project access changed. Review the message before retrying.');
      const followUp = turn.extras.followUp;
      const selection = adapter.deck ? await composer.selection(project.identity, { session }) : undefined;
      if (followUp && (followUp.connection !== conversation || followUp.target.scope !== turn.scope ||
        followUp.target.mode !== mode || followUp.target.model !== conversation.session.model ||
        followUp.target.conversation !== id || followUp.target.agent !== agentId ||
        followUp.target.profile !== selection?.profileId || followUp.target.permission !== selection.permission))
        throw new AgentFailure('failed', 'The follow-up destination changed. Review the held text.');
      const recipient = JSON.stringify([turn.scope, project.identity, session.id, agentId, id, mode]);
      const enabled = adapter.briefs();
      const useful = turn.guide && (turn.guide.look.length || turn.guide.changed.length || turn.guide.checks.length || turn.guide.comparison);
      const brief = !turn.extras.delegated && turn.extras.brief && enabled && useful ? guideNote(turn.guide!, conversation.tools) : undefined;
      const signature = hash(recipient + brief);
      turn.familiar = Boolean(brief) && id === last?.conversation && briefed.get(conversation.session) === signature
        && (conversation.session.retainsContext?.(brief!) ?? true);
      briefed.delete(conversation.session);
      turn.delivery = {
        preference: adapter.choice?.(),
        state: turn.extras.delegated ? 'delegated' : !enabled ? 'off' : !turn.extras.brief ? 'omitted'
          : !turn.guide ? turn.delivery.state : !brief ? 'empty' : turn.familiar ? 'reused' : 'attached'
      };
      turn.extras = { ...turn.extras, brief: Boolean(brief) && !turn.familiar,
        addedLabel: reviewed && addedFilesLabel(reviewed.parts.length, reviewed, conversation.session.pictures === true) };
      turn.brief = turn.extras.brief ? brief : undefined;
      if (last && !renewed && id !== last.conversation)
        turn.notices.push(`${conversation.agent.label} could not go on with its earlier conversation, so it starts a new one.`);
      record = await store.open({
        delivery: turn.delivery,
        activityScope: turn.scope, delegated: turn.extras.delegated,
        project: project.identity, session: session.id, investigation: turn.investigation, agent: { id: conversation.agent.id, label: conversation.agent.label, mode: conversation.session.mode, version: conversation.view().version },
        ...(turn.switched ? { switched: turn.switched } : {}),
        conversation: id, continued: id === last?.conversation, sentUtc: new Date().toISOString(), text: { bytes: Buffer.byteLength(turn.text), sha256: hash(turn.text) },
        references: references({ ...turn.extras, handoff: Boolean(handoff) }), ...(brief && turn.guide?.look.length ? { guided: turn.guide.look.map(({ path }) => path) } : {}), tools: conversation.tools, before: before?.identity ?? ''
      });
      if (turn.cancelled || disposed || turn.scope !== adapter.scope())
        throw new AgentFailure('failed', 'The request is no longer active. Review it before sending again.');
      // Opening the local receipt was asynchronous. A choice made in the meantime takes effect before dispatch.
      const active = () => conversation?.session.mode === mode && !disposed && !turn.cancelled && turn.scope === adapter.scope() && adapter.permitted?.(project) !== false && (!brief || adapter.briefs());
      if (!active()) {
        turn.delivery = { ...turn.delivery, state: 'failed' };
        turn.extras = { ...turn.extras, brief: false };
        turn.brief = undefined;
        throw new AgentFailure('failed', 'Project context changed. Review the message before retrying.');
      }
      await addressed();
      if (turn.cancelled || disposed || turn.scope !== adapter.scope())
        throw new AgentFailure('failed', 'The request changed. Look at it before you send it again.');
      // Copies for an agent that takes no pictures are written now, when nothing else can stop the message.
      const carried = await carryReviewed(reviewed, project.root, { pictures: conversation.session.pictures === true, readsFiles: conversation.session.readsFiles !== false }).catch((error: unknown) => {
        throw new AgentFailure('incompatible', error instanceof ReviewedRefusal ? error.message : 'An added file could not be saved in the project for the agent, so nothing was sent.');
      });
      turn.recordId = record.id;
      if (adapter.deck && selection && !turn.extras.delegated)
        turn.target = { project: project.identity, session: session.id, scope: turn.scope, turn: record.id, agent: agentId,
          profile: selection.profileId, permission: selection.permission, conversation: id, mode, model: conversation.session.model,
          generation: adapter.deck.generation, window: conversation.session.inputWindow };
      turn.sending = true;
      clock = setInterval(() => {
        if (!disposed && turn.sending && live.get(key) === turn)
          stream(project.identity, turn);
      }, 1000);
      clock.unref();
      conversation.listener = listener;
      const end = await conversation.session.send({
        async reviewActive() {
          const now = await composer.selection(project.identity, { session });
          return vscode.workspace.isTrusted && active() && adapter.briefs() === enabled && now.agentId === agentId &&
            (!selection || now.profileId === selection.profileId && now.permission === selection.permission);
        },
        active, contextOff: !enabled, objective: releaseObjective(subject, turn.text), ...(turn.familiar && conversation.session.retainsContext ? { reuseContext: true } : {}),
        text: turn.text, notes: [...carried.notes, ...(handoff ? [{ name: 'Handoff', text: handoff }] : []), ...(turn.extras.brief ? [{ context: true as const, name: contextName, text: brief! }] : [])],
        ...(carried.pictures.length ? { pictures: carried.pictures } : {}), references: [...turn.extras.files, ...carried.saved].map(path => ({ name: path, path: join(project.root, path) }))
      }, () => {
        sent = true;
        if (turn.extras.brief)
          turn.delivery = { ...turn.delivery, state: 'dispatched' };
        turn.lifecycle.enter('awaiting');
        settle(turn, 'working');
        adapter.refresh();
      });
      turn.sending = false;
      if (sent)
        renewals.delete(key);
      agents.outcome?.(agentId, end.outcome);
      if (end.conclusion) {
        // The verified conclusion replaces the whole draft. Its text follows all operations.
        for (const [id, step] of turn.steps)
          turn.steps.set(id, { ...step, answerOffset: 0 });
        turn.answer = end.conclusion;
        turn.cut = false;
      }
      if (brief && sent && !turn.contextLost && end.outcome === 'completed' && active())
        briefed.set(conversation.session, signature);
      if (brief && (!sent || (end.outcome === 'unknown' || end.outcome === 'stopped') && turn.delivery.state !== 'acknowledged'))
        turn.delivery = { ...turn.delivery, state: sent ? 'unknown' : 'failed' };
      ended = true;
      await finish(subject, turn, conversation, record, end);
      if (adapter.deck && followUp && end.outcome === 'completed')
        await adapter.deck.receipt(followUp.target, followUp.id, 'completed').catch(() => undefined);
      const target = turn.target;
      if (target && end.outcome === 'completed' && adapter.deck && adapter.after && active() && here()) {
        const next = await adapter.deck.take(target, 'after', () => active() && here() && !live.has(key) && conversation?.listener === listener).catch(() => undefined);
        if (next && !(await adapter.after(subject, { target, id: next.id, connection: conversation }, next.text)))
          await adapter.deck.receipt(target, next.id, 'rejected').catch(() => undefined);
      }
    } catch (error) {
      // Once transport handoff occurred a thrown error cannot establish non-delivery.
      composer.log('agent.failed', { ended, sent, message: error instanceof AgentFailure && error.message.startsWith('Project context changed') ? 'Project context changed' : 'Agent dispatch failed' });
      if (turn.delivery.state === 'attached' || turn.delivery.state === 'prepared' || turn.delivery.state === 'dispatched' || turn.delivery.state === 'reused')
        turn.delivery = { ...turn.delivery, state: sent ? 'unknown' : 'failed' };
      if (sent && !ended)
        turn.delivery = { ...turn.delivery, state: 'unknown' };
      const reason = error instanceof AgentFailure && error.reason === 'sign-in' ? 'The selected agent requires authentication. Sign in through its terminal.'
        : error instanceof AgentFailure && error.reason === 'provider' ? 'Check the selected provider and its key under Providers.'
          : 'The selected agent could not start. Check its installation and permissions.';
      if (!record && !sent && !ended)
        record = await notSent(subject, turn, agentId);
      if (record && !ended)
        await store.close(record, { delivery: { ...turn.delivery, state: sent ? 'unknown' : 'failed' }, activity: turn.lifecycle.receipt(),
          ...(turn.usage?.contextRequests?.length ? { usage: { contextRequests: turn.usage.contextRequests } } : {}),
          detail: sent ? advice.unknown : reason, outcome: sent ? 'unknown' : 'not-sent' }).catch(() => undefined);
      settle(turn, 'blocked', ended ? { text: 'The agent ended, and its answer could not be saved on this computer. It stays here until this window closes.', open: 'storage' } : sent ? { text: advice.unknown! } : blocked(error));
    } finally {
      clearInterval(clock);
      // Keep only the count and selected forms, even if delivery failed.
      turn.extras = { ...turn.extras, reviewed: undefined };
      turn.sending = false;
      if (turn.target)
        await adapter.deck?.close(turn.target).catch(() => undefined);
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
  async function submit(subject: TurnSubject, extras: TurnExtras, here: () => boolean, present?: () => Promise<void>): Promise<void> {
    const { index, project, session } = subject;
    const key = keyOf(project.identity, session.id);
    if (running(live.get(key)))
      return;
    const { id, question } = latestOf(session);
    const began = Date.now();
    const turn: Live = {
      health: health(), stopTicket: randomUUID(), lifecycle: new TurnLifecycle(began), delivery: { state: 'preparing' },
      scope: adapter.scope(), investigation: id, session: session.id, text: question, state: 'starting', ticket: randomUUID(), agent: '', answer: '', began, cancelled: false, cut: false,
      dialogue: [], extras: extras.reviewed ? { ...extras, added: extras.reviewed.parts.length } : extras, familiar: false, index, notices: [], past: [], places: [], plan: [], steps: new Map(), thinking: false
    };
    live.set(key, turn);
    const { agentId, profileId, problem } = await composer.selection(project.identity, { session });
    turn.agent = agentId ?? '';
    // A message that names Alphanso or Moesis is for Alphanso. No agent receives it, whoever is chosen.
    const addressed = /(?:^|\s)@(?:alphanso|moesis)\b/i.test(question);
    if (extras.reviewed && (addressed || extras.reviewed.agent !== agentId || extras.reviewed.profile !== profileId)) {
      // Files were added for one recipient. Nobody else gets them, and Alphanso takes none.
      turn.extras = { ...turn.extras, reviewed: undefined };
      settle(turn, 'blocked', { text: addressed ? 'Not sent. A message for Alphanso stays on this computer and takes no files. Send it without them.' : 'Not sent. Who answers changed after you added the files. Add them to a new message.' });
    } else if (profileId === 'local' || addressed)
      settle(turn, 'local', addressed && profileId !== 'local' ? { text: 'You addressed Alphanso, so no agent received this message. This is what Alphanso found on this computer.' } : undefined);
    else if (!agentId) {
      settle(turn, 'blocked', problem ? { text: 'Not sent. ' + problem, open: 'providers' } :
        { text: 'Not sent. The selected agent is unavailable. Choose a coding agent, a provider or Local only.', open: 'agent' });
      const record = await notSent(subject, turn, profileId ?? 'unavailable');
      if (record)
        await adapter.turns().close(record, { delivery: { state: 'failed' }, detail: turn.note?.text, outcome: 'not-sent' }).catch(() => undefined);
    }
    adapter.refresh();
    // What Alphanso knows shows first. When it finds nothing or fails, the message goes out all the same.
    const history = await adapter.turns().list(project.identity).catch(() => ({ turns: [] }));
    const turns = history.turns.filter(item => item.activityScope === turn.scope);
    turn.past = pastCommands(turns);
    turn.guide = await Promise.resolve().then(() => adapter.guide(subject, turns)).catch(() => {
      turn.delivery = { state: 'error' };
      composer.log('agent.report', { message: 'Local guide unavailable' });
      return undefined;
    });
    if (turn.state === 'local')
      turn.delivery = { state: 'local' };
    else if (turn.guide)
      turn.delivery = { state: 'prepared' };
    else if (turn.delivery.state !== 'error')
      turn.delivery = { state: 'unavailable' };
    adapter.refresh();
    if (index && releaseEvidence(index, question))
      await present?.();
    if (turn.state === 'starting' && agentId)
      await deliver(subject, turn, agentId, profileId, here);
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
      // Added files left with the first try or were dropped. They are never sent again without the developer.
      if (turn?.extras.added || !turn && (await turnsOf(project.identity, session.id)).some(item => item.investigation === ticket && item.references?.some(reference => addedFilesPattern.test(reference))))
        throw new Error('This message had files added to it, and they are not kept. Add them to a new message.');
      const previous = turn?.extras ?? {
        files: [], handoff: 'auto' as const,
        delegated: (await turnsOf(project.identity, session.id)).find(item => item.investigation === ticket && item.delegated)?.delegated
      };
      return submit(subject, { ...previous, brief: !previous.delegated && adapter.briefs() }, here);
    }
    if (!turn || (action === 'stop' ? ticket !== turn.stopTicket : ticket !== turn.ticket) || turn.scope !== adapter.scope())
      throw new Error('This conversation moved on meanwhile. Look at it again before you continue.');
    if (action === 'reply')
      return turn.reply?.(reply);
    if (action === 'stop' && running(turn) && !turn.cancelled) {
      if (!turn.sending || !turn.conversation || turn.scope !== adapter.scope() || typeof turn.conversation.session.stop !== 'function')
        return;
      await cancel(turn);
    }
  }

  async function cancel(turn: Live) {
    turn.cancelled = true;
    turn.health.stop();
    turn.reply?.(undefined);
    adapter.refresh();
    await turn.conversation?.session.stop();
  }

  function describe(turn: Live) {
    const steps = [...turn.steps.values()];
    const health = turn.health.view();
    const agent = turn.conversation?.agent.label ?? 'Agent';
    const step = [...steps].reverse().find(item => item.state === 'running');
    const verb = step && ({ read: 'Reading', execute: 'Running', search: 'Searching', edit: 'Editing' } as Record<string, string>)[step.kind];
    const now = health.stopping ? health.unconfirmed ? 'Stop requested. ' + agent + ' has not confirmed it.' : 'Stopping ' + agent
      : turn.request ? agent + ' is waiting for your decision'
        : step && verb ? agent + ' · ' + verb + ' ' + (step.paths[0] ?? step.command ?? step.title)
          : health.preparing ? agent + ' · Preparing a tool request' : turn.lifecycle.now(agent);
    return {
      assisting: adapter.deck?.assisting(turn.target),
      health, stopTicket: turn.stopTicket, activity: turn.lifecycle.receipt(), delivery: turn.delivery, now,
      dialogue: turn.dialogue, inputWindow: turn.target?.window, recordId: turn.recordId, stoppable: turn.sending && !turn.cancelled && turn.scope === adapter.scope() && typeof turn.conversation?.session.stop === 'function',
      unsupportedStop: turn.sending && typeof turn.conversation?.session.stop !== 'function',
      brief: turn.brief, familiar: turn.familiar, guide: turn.guide, use: turn.guide?.look.length && (turn.brief || turn.familiar) ? guideUse(turn.guide.look.map(({ path }) => path), turn.places.map(({ path }) => path)) : undefined, work: workDone(steps),
      agent: turn.conversation?.agent.label, answer: turn.answer, began: new Date(turn.began).toISOString(), investigation: turn.investigation, note: turn.note, notices: turn.notices, plan: turn.plan,
      references: references(turn.extras), request: turn.request, state: turn.state,
      change: turn.switched && { ...turn.switched, same: turn.switched.renewed === true, to: agent, toModel: turn.conversation?.session.model }, model: turn.conversation?.session.model,
      steps: steps.map(step => ({
        ...saved(step), began: new Date(step.began).toISOString(), facts: step.facts, quiet: step.quiet
      })), thinking: turn.thinking, ticket: turn.ticket, usage: turn.usage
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
    const answered = ended.filter(item => reached(item) && item.activityScope === adapter.scope());
    const { pending = false, report = undefined } = last?.after === undefined ? {} : adapter.report(subject, last);
    return {
      deck: adapter.deck?.view({ scope: adapter.scope(), project: project.identity, session: session.id }, turn?.target),
      suggestion: !turn && !history?.unreadable && own.at(-1)?.project === project.identity
        ? nextQuestion(own.at(-1), adapter.scope(), latestOf(session).id, subject.index?.identity, evidence) : undefined,
      activity: recordedRuns(history?.turns, adapter.scope(), project.identity, session.id, history?.unreadable),
      live: turn && turn.scope === adapter.scope() ? describe(turn) : undefined, report, reporting: pending, meter: meterOf(answered),
      messages: askedIn(session).map(item => ({
        insight: subject.index && latestOf(session).indexIdentity === subject.index.identity && item.ids.includes(latestOf(session).id) ? projectInsight(subject.index, item.question) : undefined,
        release: subject.index && item.ids.includes(latestOf(session).id) ? releaseEvidence(subject.index, item.question) : undefined,
        id: turn && item.ids.includes(turn.investigation) ? turn.investigation : item.id, question: item.question, observedUtc: item.observedUtc,
        runs: ended.filter(run => item.ids.includes(run.investigation)).map(run => ({
          change: changeOf(run, answered[answered.indexOf(run) - 1]),
          agentManaged: !run.agent.id.startsWith(ownProfileId('')), activity: run.activity, delivery: run.delivery, tools: run.tools, summary: partialResult(run, item.question, subject.index && item.ids.includes(latestOf(session).id) && releaseEvidence(subject.index, item.question) ? '' : session.investigations.find(entry => entry.id === run.investigation && entry.indexIdentity === run.before)?.report?.comparison),
          advice: run.outcome === 'limit' ? undefined : advice[run.outcome], agent: run.agent.label, answer: run.answer && { ...run.answer, id: savedId(run) },
          changed: run.changed?.map(change => {
            const current = subject.index?.sources.get(change.path)?.sha256;
            return { ...change, matchesSaved: current && change.after ? current === change.after : undefined };
          }),
          partial: subject.index?.partial, detail: run.detail, elapsedMs: run.elapsedMs, finishedUtc: run.finishedUtc ?? run.sentUtc,
          dialogue: run.dialogue, id: run.id, model: run.model, outcome: run.outcome, references: run.references, review: run === last ? reviewOf(run, subject) : undefined, steps: run.steps ?? [], usage: run.usage, work: run.steps && workDone(recordedSteps(run)),
          use: run.guided && subject.index ? guideUse(run.guided, rebuild(subject.index, item.question.slice(0, 300), run).places.map(({ path }) => path)) : undefined
        })),
        // A request of an earlier version. Its text was not kept, and nothing sends it again.
        earlier: earlier?.receipts.filter(receipt => item.ids.some(id => id === receipt.investigation)).map(({ approvedUtc, origin, outcome }) => ({ approvedUtc, origin, outcome })) ?? []
      }))
    };
  }

  return {
    act, submit, view,
    /** Expire undispatched authorizations before changing the recipient or leaving its project. */
    revoke(project?: string, session?: string) {
      for (const turn of live.values()) {
        const target = turn.target;
        if (target && (!project || target.project === project) && (!session || target.session === session))
          void adapter.deck?.close(target).then(() => adapter.refresh()).catch(() => undefined);
      }
    },
    /** A page may target only a current opaque handle in its own root and authority. */
    async stop(project: string, session: string, ticket: string): Promise<boolean> {
      const turn = live.get(keyOf(project, session));
      if (!turn?.sending || turn.stopTicket !== ticket || turn.scope !== adapter.scope() || !turn.conversation || typeof turn.conversation.session.stop !== 'function' || turn.cancelled)
        return false;
      await cancel(turn);
      return true;
    },
    /** How the context of the agent that answers next can get more room. Reading it opens and sends nothing. */
    room(project: string, session: string, agentId: string | undefined) {
      const key = keyOf(project, session);
      const open = agents.current?.(key);
      if (!agentId || agentId === 'local')
        return undefined;
      const own = open?.agent.id === agentId ? open.session : undefined;
      return { agentId, busy: running(live.get(key)), known: own !== undefined, renewed: renewals.get(key) === agentId, shares: adapter.briefs(),
        window: own?.window, windows: own?.windows ?? [] };
    },
    /** Makes room as the developer chose. A new conversation begins with the next message, never by itself. */
    async makeRoom(project: WorkspaceProject, session: ProjectSession, choice: string): Promise<void> {
      const key = keyOf(project.identity, session.id);
      const { agentId, profileId } = await composer.selection(project.identity, { session });
      if (!agentId || adapter.permitted?.(project) === false)
        throw new AgentFailure('missing', 'Choose who answers first.');
      if (running(live.get(key)))
        throw new AgentFailure('failed', 'The agent is still at work. Make room when it is done.');
      if (choice === 'fresh')
        renewals.set(key, agentId);
      else if (choice === 'keep')
        renewals.delete(key);
      else {
        const last = lastConversation((await turnsOf(project.identity, session.id)).filter(item => item.activityScope === adapter.scope()), session.id, agentId);
        const conversation = await agents.converse(key, agentId, project.root, last?.conversation, profileId);
        if (choice.startsWith('window.')) {
          const id = choice.slice('window.'.length);
          if (!conversation.session.setWindow || !conversation.session.windows?.some(item => item.id === id))
            throw new AgentFailure('failed', 'This window is not offered any more. Open this menu again.');
          await conversation.session.setWindow(id);
          windows.set(key, { agent: agentId, id });
        }
      }
      adapter.refresh();
    },
    /** Who worked in a project, the latest first, with the figures that each one reported itself. */
    async used(project: string) {
      const { turns } = await adapter.turns().list(project).catch(() => ({ turns: [] as readonly AgentTurn[] }));
      const by = new Map<string, { id: string; label: string; lastUtc: string; messages: number; tokens?: number; costUsd?: number }>();
      for (const { agent, sentUtc, usage } of turns.filter(item => reached(item) && item.activityScope === adapter.scope())) {
        const row = by.get(agent.id) ?? { id: agent.id, label: agent.label, lastUtc: sentUtc, messages: 0 };
        const tokens = usage?.inputTokens === undefined && usage?.outputTokens === undefined ? undefined : (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
        by.set(agent.id, { ...row, label: agent.label, lastUtc: sentUtc > row.lastUtc ? sentUtc : row.lastUtc, messages: row.messages + 1,
          tokens: tokens === undefined ? row.tokens : (row.tokens ?? 0) + tokens, costUsd: usage?.costUsd === undefined ? row.costUsd : (row.costUsd ?? 0) + usage.costUsd });
      }
      return [...by.values()].sort((left, right) => right.lastUtc.localeCompare(left.lastUtc));
    },
    destination(project: string, session: string) {
      const turn = live.get(keyOf(project, session));
      return turn?.sending && !turn.cancelled && turn.scope === adapter.scope() ? turn.target : undefined;
    },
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
      const going = [...live].filter(([key, turn]) => key.startsWith(`${project}/`) && turn.scope === adapter.scope() && running(turn)).map(([, turn]) => runOf(turn));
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
    /** Read the same scoped completion as the editor without building another conversation for the sidebar. */
    async followUp(project: string, session: ProjectSession, index: string, evidence: FollowUpEvidence) {
      const scope = adapter.scope();
      const history = await adapter.turns().list(project);
      const last = history.turns.filter(item => item.session === session.id).at(-1);
      if (!history.unreadable && last?.project === project && scope === adapter.scope() && !live.has(keyOf(project, session.id)))
        return nextQuestion(last, scope, latestOf(session).id, index, evidence);
    },
    /** Where the latest message of an objective stands, for a list. */
    async progress(project: WorkspaceProject, session: ProjectSession): Promise<{
      agent?: string;
      changed?: number;
      note?: string;
      state: string
    } | undefined> {
      const turn = live.get(keyOf(project.identity, session.id));
      if (turn)
        return { state: turn.state === 'blocked' && turn.delivery.state === 'unknown' ? 'unknown' : turn.state, agent: turn.conversation?.agent.label, note: turn.note?.text };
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
      return agentId ? lastConversation((await turnsOf(project, session.id)).filter(item => item.activityScope === adapter.scope()), session.id, agentId)?.conversation : undefined;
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

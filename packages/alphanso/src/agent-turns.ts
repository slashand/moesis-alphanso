import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { processAlive, processInstance, withFileLock, writeJsonAtomic } from './locked-file.js';
import type { ProjectIndex } from './project-intelligence.js';
import type { ShapeChange } from './response-shapes.js';

/** How a message to a coding agent ended. `open` was recorded before it was handed over and has no end yet. */
export type AgentTurnOutcome = 'completed' | 'failed' | 'limit' | 'not-sent' | 'open' | 'refused' | 'sign-in' | 'stopped' | 'unknown';

/** A saved file that was different after the agent worked. A missing digest means that the file did not exist. */
export type AgentTurnChange = Readonly<{
  path: string;
  before?: string;
  after?: string;
  /** The agent itself named this file. Otherwise it changed while the agent worked, perhaps through someone else. */
  reported: boolean
}>;

/** Local metadata only. Old records have no delivery proof or lifecycle counts. */
export type ContextDelivery = Readonly<{
  /** Public text was observed. Context use remains unknown. */
  responded?: boolean;
  state: 'acknowledged' | 'attached' | 'delegated' | 'dispatched' | 'empty' | 'error' | 'failed' | 'local' | 'off' | 'omitted' | 'preparing' | 'prepared' | 'reused' | 'unavailable' | 'unknown';
  preference?: 'default' | 'off' | 'on'
}>;

/** One observed phase, offset from the start of this attempt. No command or source content. */
export type TurnPhase = Readonly<{
  ms: number;
  phase: 'approval' | 'awaiting' | 'dispatch' | 'execute' | 'fetch' | 'finishing' | 'other' | 'preparing' | 'read' | 'search' | 'streaming' | 'thinking' | 'working'
}>;

/** Bounded per-attempt lifecycle counters and replay. */
export type TurnActivity = Readonly<{
  /** Optional designated public summary. Private reasoning is never saved. */
  summary?: { source: string; text: string };
  firstResultMs?: number;
  attempts?: number;
  exchanges?: number;
  offered?: readonly string[];
  phases: readonly TurnPhase[];
  truncated?: true
}>;

/** Public, bounded operation receipt. Older status-only steps have no result channels. */
export type AgentTurnStep = Readonly<{
  operation?: string;
  command?: string;
  output?: string;
  error?: string;
  summary?: string;
  diff?: string;
  limitation?: 'empty' | 'truncated' | 'withheld';
  /** UTF-16 position in the answer when this step was first reported. Older records have no text positions. */
  answerOffset?: number;
  /** Stable protocol name, absent for older or opaque agents. */
  tool?: string;
  reused?: true;
  offsetMs?: number;
  exitCode?: number;
  kind: string;
  state: string;
  title: string;
  paths: readonly string[];
  /** How long it took, when the agent reported its end. */
  ms?: number
}>;

/**
 * One message of the developer to their own coding agent and what came of it, kept on this computer. It names the agent
 * and the agent's own conversation, so the conversation can go on. It holds no key, no account and no setting of the agent.
 */
export type AgentTurn = Readonly<{
  /** Visible non-secret question pairs. Removed together with the saved answer. */
  dialogue?: readonly { text: string; answer: string; afterStep: number }[];
  activity?: TurnActivity;
  delivery?: ContextDelivery;
  /** Optional local account boundary for activity. Older records have no verified scope. */
  activityScope?: string;
  /** A coordinated plan step retains its separate sharing boundary after reload. */
  delegated?: true;
  format: 'alphanso.agent-turn';
  version: 1;
  id: string;
  project: string;
  session: string;
  investigation: string;
  agent: Readonly<{
    id: string;
    label: string;
    mode?: string;
    version?: string
  }>;
  /** The agent's own identity of the conversation. */
  conversation: string;
  /** The agent went on with an earlier conversation. */
  continued: boolean;
  sentUtc: string;
  /** Who answered before, when that changed, and the estimated size of what Alphanso passed on instead of everything. */
  switched?: Readonly<{
    from: string;
    fromModel?: string;
    full?: number;
    passed?: number
  }>;
  text: Readonly<{
    bytes: number;
    sha256: string
  }>;
  /** Files and notes that went along, by name. */
  references: readonly string[];
  /** Files that Alphanso pointed at in the context that went along. */
  guided?: readonly string[];
  /** The agent could use the read-only project tools. */
  tools: boolean;
  /** The saved project before the message. */
  before: string;
  outcome: AgentTurnOutcome;
  finishedUtc?: string;
  elapsedMs?: number;
  /** The saved project after the agent ended. */
  after?: string;
  answer?: Readonly<{
    cut: boolean;
    text: string
  }>;
  changed?: readonly AgentTurnChange[];
  /** How declared structures and exports differ, so what still uses the previous ones can be found later. */
  interfaces?: readonly ShapeChange[];
  detail?: string;
  model?: string;
  steps?: readonly AgentTurnStep[];
  /** Figures that the agent reported. A missing one stays missing. */
  usage?: Readonly<{
    contextRequests?: readonly import('./request-context.js').ContextReceipt[];
    cachedTokens?: number;
    contextLimit?: number;
    contextTokens?: number;
    costUsd?: number;
    inputTokens?: number;
    outputTokens?: number
  }>;
  owner: Readonly<{
    host: string;
    instance: string;
    pid: number
  }>
}>;

export type AgentTurnAttempt = Omit<AgentTurn, 'after' | 'answer' | 'changed' | 'detail' | 'elapsedMs' | 'finishedUtc' | 'format' | 'id' | 'interfaces' | 'model' | 'outcome' | 'owner' | 'steps' | 'usage' | 'version'>;
export type AgentTurnEnd = Pick<AgentTurn, 'dialogue' | 'activity' | 'delivery' | 'answer' | 'detail' | 'elapsedMs' | 'model' | 'steps' | 'usage'> & {
  outcome: Exclude<AgentTurnOutcome, 'open'>
};

export type AgentTurnList = Readonly<{
  turns: readonly AgentTurn[];
  unreadable: number
}>;

const maximumAnswer = 64_000;
const maximumChanges = 2000;
const maximumSteps = 300;
const maximumTurns = 1000;
/** Tells computers apart without keeping the name of one. */
const hostMark = () => createHash('sha256').update(hostname()).digest('hex').slice(0, 16);
const projectForm = /^[a-f0-9]{64}$/;
const idForm = /^[a-f0-9-]{36}$/;

/** The saved files that differ between two readings of a project, sorted by path. */
export function changedFiles(before: ProjectIndex, after: ProjectIndex, reported: ReadonlySet<string> = new Set()): AgentTurnChange[] {
  const changes: AgentTurnChange[] = [];
  for (const path of new Set([...before.sources.keys(), ...after.sources.keys()])) {
    const earlier = before.sources.get(path)?.sha256;
    const later = after.sources.get(path)?.sha256;
    if (earlier !== later)
      changes.push({ path, ...(earlier ? { before: earlier } : {}), ...(later ? { after: later } : {}), reported: reported.has(path) });
  }
  return changes.sort((left, right) => left.path.localeCompare(right.path)).slice(0, maximumChanges);
}

/**
 * Messages to coding agents under `<home>/projects/<identity>/agent-turns/`, one file each. One is written before the
 * message is handed over. When a window closes in between, it is read as an unknown outcome, and nothing sends it again.
 */
export class AgentTurnStore {
  private readonly known = new Map<string, {
    changed: number;
    list: AgentTurnList
  }>();

  private directory(project: string): string {
    if (!projectForm.test(project))
      throw new Error('A canonical project identity is required.');
    return join(this.home, 'projects', project, 'agent-turns');
  }

  private async read(path: string, project: string): Promise<AgentTurn | undefined> {
    try {
      const value = JSON.parse(await readFile(path, 'utf8')) as AgentTurn;
      const words = [value.id, value.session, value.investigation, value.sentUtc, value.outcome, value.conversation, value.agent?.id, value.agent?.label];
      return value.format === 'alphanso.agent-turn' && value.version === 1 && value.project === project && words.every(item => typeof item === 'string') &&
        idForm.test(value.id) && typeof value.owner?.pid === 'number' ? value : undefined;
    } catch {
      return undefined;
    }
  }

  private settled(turn: AgentTurn): AgentTurn {
    const { host, instance, pid } = turn.owner;
    const running = host !== hostMark() || instance === processInstance || processAlive(pid);
    return turn.outcome === 'open' && !running ? { ...turn, outcome: 'unknown',
      delivery: turn.delivery?.state === 'attached' || turn.delivery?.state === 'reused' ? { ...turn.delivery, state: 'unknown' } : turn.delivery } : turn;
  }

  /** Keeps the newest turns. One without a known end stays, because nothing else shows that it was handed over. */
  private async trim(project: string): Promise<void> {
    const { turns } = await this.list(project);
    const settled = turns.filter(item => item.outcome !== 'open' && item.outcome !== 'unknown');
    for (const turn of settled.slice(0, Math.max(0, turns.length - maximumTurns)))
      await rm(join(this.directory(project), `${turn.id}.json`), { force: true });
  }

  private async update(turn: Pick<AgentTurn, 'id' | 'project'>, change: (current: AgentTurn) => AgentTurn): Promise<AgentTurn | undefined> {
    const path = join(this.directory(turn.project), `${turn.id}.json`);
    return withFileLock(path, async () => {
      const current = await this.read(path, turn.project);
      const next = current && change(current);
      if (next && next !== current)
        await writeJsonAtomic(path, next);
      this.known.delete(turn.project);
      return next;
    });
  }

  public constructor(public readonly home: string) { }

  /** Records how an open message ended. One that ended already is never changed by this. */
  public async close(turn: AgentTurn, end: AgentTurnEnd): Promise<AgentTurn> {
    return await this.update(turn, current => current.outcome !== 'open' ? current : {
      ...current, ...end, finishedUtc: new Date().toISOString(),
      ...(end.answer ? { answer: { cut: end.answer.cut || end.answer.text.length > maximumAnswer, text: end.answer.text.slice(0, maximumAnswer) } } : {}),
      ...(end.steps ? { steps: end.steps.slice(-maximumSteps) } : {})
    }) ?? turn;
  }

  /** Takes the text of an answer off this computer. What the agent changed and how it ended stays on record. */
  public async forget(project: string, id: string): Promise<void> {
    if (idForm.test(id))
      await this.update({ id, project }, ({ answer: _, dialogue: _dialogue, steps, activity, ...rest }) => ({
        ...rest, activity: activity && { ...activity, summary: undefined }, steps: steps?.map(({ output: _body, command: _input, diff: _diff, summary: _summary, error: _error, ...step }) => step)
      }));
  }

  /** Messages of one project, oldest first. A damaged or newer file is counted and left in place. */
  public async list(project: string): Promise<AgentTurnList> {
    const directory = this.directory(project);
    const changed = (await stat(directory).catch(() => undefined))?.mtimeMs ?? 0;
    const known = this.known.get(project);
    // A folder that changed a moment ago may change again within the same tick of the clock, so it is read again.
    if (known?.changed === changed && Date.now() - changed > 2000)
      return known.list;
    const names = (await readdir(directory).catch(() => [] as string[])).filter(name => name.endsWith('.json') && idForm.test(name.slice(0, -5)));
    const read = await Promise.all(names.map(name => this.read(join(directory, name), project)));
    const turns = read.filter(item => item !== undefined).map(item => this.settled(item)).sort((left, right) => left.sentUtc.localeCompare(right.sentUtc) || left.id.localeCompare(right.id));
    const list = { turns, unreadable: read.length - turns.length };
    this.known.set(project, { changed, list });
    return list;
  }

  /** Records a message before it is handed over. Nothing may be handed over when this fails. */
  public async open(attempt: AgentTurnAttempt): Promise<AgentTurn> {
    const directory = this.directory(attempt.project);
    const turn: AgentTurn = {
      format: 'alphanso.agent-turn', version: 1, ...attempt, id: randomUUID(), outcome: 'open',
      owner: { host: hostMark(), instance: processInstance, pid: process.pid }
    };
    await mkdir(directory, { recursive: true });
    await writeJsonAtomic(join(directory, `${turn.id}.json`), turn);
    this.known.delete(attempt.project);
    await this.trim(attempt.project);
    return turn;
  }

  /** Adds what the saved project looked like after the agent ended. */
  public async observe(turn: AgentTurn, after: string, changed: readonly AgentTurnChange[], interfaces: readonly ShapeChange[] = []): Promise<AgentTurn> {
    return await this.update(turn, current => ({ ...current, after, changed, ...(interfaces.length ? { interfaces } : {}) })) ?? turn;
  }
}

/** The newest conversation of an objective with an agent that can go on. */
export function lastConversation(turns: readonly AgentTurn[], session: string, agent: string): AgentTurn | undefined {
  return turns.filter(item => item.session === session && item.agent.id === agent && item.outcome !== 'not-sent' && item.outcome !== 'sign-in').at(-1);
}

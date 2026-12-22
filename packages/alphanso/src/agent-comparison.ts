import type { AgentTurn } from './agent-turns.js';

/** What recorded messages show about one agent. A figure that an agent did not report stays missing. */
export type AgentFigures = Readonly<{
  id: string;
  label: string;
  messages: number;
  completed: number;
  /** Messages without a known end. They enter no rate. */
  unknown: number;
  medianMs?: number;
  changedFiles: number;
  /** Messages whose changes a later message took back, at least in part. */
  undone: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  /** Messages for which the agent reported a cost. */
  costed: number
}>;

/** The same words sent to several agents from the same saved project. Only such a pair compares like with like. */
export type AgentPairing = Readonly<{
  session: string;
  project: string;
  runs: readonly Readonly<{
    turn: string;
    agent: string;
    outcome: AgentTurn['outcome'];
    elapsedMs?: number;
    costUsd?: number;
    tokens?: number;
    changedFiles?: number
  }>[]
}>;

/** The middle value of some measurements, or nothing without any. */
export function medianOf(values: readonly number[]): number | undefined {
  const ordered = [...values].sort((left, right) => left - right);
  const middle = ordered.length >> 1;
  return !ordered.length ? undefined : ordered.length % 2 ? ordered[middle] : Math.round((ordered[middle - 1] + ordered[middle]) / 2);
}

/** Figures per agent over recorded messages, and the pairs that can be compared fairly. */
export function compareAgents(turns: readonly AgentTurn[]): {
  agents: AgentFigures[];
  pairs: AgentPairing[]
} {
  const handed = turns.filter(turn => !['not-sent', 'open', 'sign-in'].includes(turn.outcome));
  const results = new Map<string, {
    after?: string;
    position: number
  }[]>();
  const groups = new Map<string, {
    position: number;
    turn: AgentTurn
  }[]>();
  for (const [position, turn] of handed.entries()) {
    groups.set(turn.agent.id, [...groups.get(turn.agent.id) ?? [], { position, turn }]);
    for (const change of turn.changed ?? [])
      results.set(change.path, [...results.get(change.path) ?? [], { after: change.after, position }]);
  }
  const agents = [...groups].map(([id, group]): AgentFigures => {
    const sum = (read: (turn: AgentTurn) => number | undefined) => {
      const values = group.map(({ turn }) => read(turn)).filter(value => value !== undefined);
      return values.length ? values.reduce((total, value) => total + value, 0) : undefined;
    };
    const takenBack = ({ position, turn }: typeof group[number]) => turn.changed?.some(change => change.before !== change.after && results.get(change.path)?.some(item => item.position > position && item.after === change.before));
    return {
      id, label: group.at(-1)!.turn.agent.label, messages: group.length, completed: group.filter(({ turn }) => turn.outcome === 'completed').length, unknown: group.filter(({ turn }) => turn.outcome === 'unknown').length,
      medianMs: medianOf(group.flatMap(({ turn }) => turn.outcome === 'completed' && turn.elapsedMs !== undefined ? [turn.elapsedMs] : [])), changedFiles: sum(turn => turn.changed?.length) ?? 0, undone: group.filter(takenBack).length,
      inputTokens: sum(turn => turn.usage?.inputTokens), outputTokens: sum(turn => turn.usage?.outputTokens), costUsd: sum(turn => turn.usage?.costUsd), costed: group.filter(({ turn }) => turn.usage?.costUsd !== undefined).length
    };
  }).sort((left, right) => right.messages - left.messages || left.label.localeCompare(right.label));
  const same = new Map<string, AgentTurn[]>();
  // A conversation that went on already knew more, so its message is not the same task.
  for (const turn of handed.filter(item => item.before && !item.continued)) {
    const key = JSON.stringify([turn.project, turn.before, turn.text.sha256]);
    same.set(key, [...same.get(key) ?? [], turn]);
  }
  const pairs = [...same.values()].filter(group => new Set(group.map(turn => turn.agent.id)).size > 1).map((group): AgentPairing => ({
    project: group[0].project, session: group[0].session, runs: group.map(({ agent, changed, elapsedMs, id, outcome, usage }) => ({
      turn: id, agent: agent.label, outcome, elapsedMs, costUsd: usage?.costUsd, changedFiles: changed?.length,
      tokens: usage?.inputTokens === undefined && usage?.outputTokens === undefined ? undefined : (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)
    }))
  }));
  return { agents, pairs };
}

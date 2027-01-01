import type { AgentTurn } from './agent-turns.js';
import type { CriterionStanding } from './objective-criteria.js';
import type { CheckStanding } from './engineering-records.js';
import type { ProjectSession } from './project-sessions.js';

/** What another agent or model needs to go on, and what it would have read instead. Token counts are estimates. */
export type ContextSwitch = Readonly<{
  text: string;
  /** Messages that the recipient did not see. */
  missed: number;
  /** Estimated tokens of the text. */
  passed: number;
  /** Estimated tokens of those messages in full: questions, answers and the output of every step. */
  full: number;
}>;

export type ContextSwitchFacts = Readonly<{
  session: ProjectSession;
  /** Messages of this objective that the current account may see, oldest first. */
  turns: readonly AgentTurn[];
  /** The agent or profile that answers next. */
  recipient: string;
  standings?: readonly CheckStanding[];
  criteria?: readonly CriterionStanding[];
}>;

/** Enough for decisions, open requirements, changed files and the last answers. Small beside any current context window. */
export const maximumPassedTokens = 1800;
/** Four characters a token is the usual rule of thumb for English and code. Providers count differently. */
const estimate = (characters: number) => Math.ceil(characters / 4);
const flat = (value: string, limit: number) => {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > limit ? text.slice(0, limit - 1) + '…' : text;
};
const delivered = (turn: AgentTurn) => !['not-sent', 'sign-in', 'open'].includes(turn.outcome);
const size = (turn: AgentTurn, question: string) => question.length + (turn.answer?.text.length ?? 0) +
  (turn.steps ?? []).reduce((sum, step) => sum + [step.title, step.command, step.output, step.diff, step.error, step.summary]
    .reduce((length, part) => length + (part?.length ?? 0), 0), 0);

/**
 * Translate one objective for the agent or model that takes over. A recipient that answered before gets only what it
 * missed, because it still has its own part. The most binding facts come first, and whatever exceeds the budget is
 * named as left out. Nothing is sent, and no model writes the summary.
 */
export function contextSwitch({ session, turns, recipient, standings = [], criteria = [] }: ContextSwitchFacts, budget = maximumPassedTokens): ContextSwitch | undefined {
  const own = turns.filter(item => item.session === session.id && delivered(item));
  const known = own.map(item => item.agent.id).lastIndexOf(recipient);
  const missed = own.slice(known + 1);
  if (!missed.length)
    return undefined;
  const asked = (turn: AgentTurn) => session.investigations.find(item => item.id === turn.investigation)?.question ?? session.objective;
  const since = known >= 0 ? own[known].sentUtc : '';
  const files = [...new Set(missed.flatMap(item => (item.changed ?? []).map(change => change.path)))];
  const failed = standings.filter(item => item.state !== 'passed');
  const open = criteria.filter(item => item.state !== 'met');
  const decisions = (session.decisions ?? []).filter(item => item.at > since);
  const { label, id } = missed.at(-1)!.agent;
  const lines = [
    known >= 0 ? `You worked on this objective before. Since your last answer ${missed.length === 1 ? 'one message' : `${missed.length} messages`} went to ${label}. You still have your own part of the conversation.`
      : `You take over an objective from ${label}. This is a short record of it, not the whole conversation.`,
    `Objective: ${flat(session.objective, 600)}`
  ];
  let left = budget * 4 - lines.join('\n').length;
  let omitted = 0;
  const add = (heading: string, items: readonly string[]) => {
    const kept: string[] = [];
    for (const item of items) {
      const length = item.length + 3 + (kept.length ? 0 : heading.length + 5);
      if (length > left) {
        omitted++;
        continue;
      }
      left -= length;
      kept.push('- ' + item);
    }
    if (kept.length)
      lines.push('', `## ${heading}`, ...kept);
  };
  add('Decisions of the developer', [...decisions].reverse().map(item => flat(item.text, 500)));
  add('Requirements that are not met yet', open.map(item => flat(item.text, 300)));
  add('Checks that need attention', failed.map(item => `${flat(item.label, 160)}: ${item.state}`));
  add('Files changed meanwhile', files.slice(0, 40).map(path => flat(path, 240)));
  // The newest answer matters most. Its end usually holds the result, so a long one keeps both ends.
  const answers = [...missed].reverse().map((turn, position) => {
    const limit = position === 0 ? 2000 : 500;
    const text = turn.answer?.text.trim() ?? '';
    const answer = text.length > limit ? flat(text.slice(0, limit * .35), limit) + ' […] ' + flat(text.slice(-limit * .65), limit) : flat(text, limit);
    return `${turn.agent.id === id ? label : turn.agent.label} (${turn.outcome}) was asked: ${flat(asked(turn), 300)}${answer ? `\n  It answered: ${answer}` : ''}`;
  });
  add('Latest work, newest first. An answer is a claim, not evidence', answers);
  if (omitted)
    lines.push('', `${omitted} earlier ${omitted === 1 ? 'item was' : 'items were'} left out to save tokens. Look at the project before you rely on what is not here.`);
  const text = lines.join('\n');
  return { text, missed: missed.length, passed: estimate(text.length), full: estimate(missed.reduce((sum, turn) => sum + size(turn, asked(turn)), 0)) };
}

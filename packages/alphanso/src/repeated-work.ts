import { createHash } from 'node:crypto';
import type { AgentTurn } from './agent-turns.js';
import { commandWords } from './work-guide.js';

/** Something that the developer asked for again and again, written as a skill that agents could load. Nothing is created. */
export type SkillProposal = Readonly<{
  /** Stays the same while the same work is meant, so a declined proposal does not come back. */
  id: string;
  /** The folder and the name of the skill. */
  name: string;
  title: string;
  /** Why it is proposed, in figures. */
  reason: string;
  times: number;
  commands: readonly string[];
  /** The complete file. */
  text: string
}>;

export type AskedRequest = Readonly<{
  investigation: string;
  question: string;
  utc: string
}>;

const fewestTimes = 3;
const maximumCommands = 6;
const maximumProposals = 3;
const maximumRequests = 300;
const likeness = .5;
const common = new Set(('about after again all also and any are because been before but can change changes code did does done files for from get give has have how into its just like make need new not now one only out please project '
  + 'same see should some something that the their them then there these they thing this those through too use using was were what when where which will with work would you your').split(' '));
/** Looking around is part of every work and says nothing about what is repeated. */
const looking = /^(?:cat|cd|dir|echo|find|grep|head|ls|more|pwd|rg|sed -n|select-string|tail|tree|type|wc|where|which|get-(?:childitem|content|location)|git (?:branch|diff|log|show|status))\b/i;
/** A file of the project must not carry a key or the folder of a person, so such text is never written into one. */
const personal = /(?:api[-_]?key|bearer|passw(?:or)?d|secret|token)\s*[=: ]|\b(?:sk|pk|ghp|gho|xox[abp])[-_][\w-]{8,}|[A-Z][A-Z\d_]{2,}=\S{6,}|[A-Za-z\d+/_-]{40,}|(?:[A-Z]:[\\/]Users|\/Users|\/home)[\\/]/;

const wordsOf = (text: string): string[] => [...new Set((text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter(word => !common.has(word)))];
const slug = (words: readonly string[]): string => words.join('-').normalize('NFKD').replace(/[^a-z\d-]+/g, '').replace(/-{2,}/g, '-').replace(/^-|-$/g, '').slice(0, 48);
const titled = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1).replaceAll('-', ' ');
const identify = (kind: string, parts: readonly string[]): string => createHash('sha256').update(JSON.stringify([kind, [...parts].sort()])).digest('hex').slice(0, 24);
const day = (utc: string): string => new Date(utc).toLocaleDateString('en', { dateStyle: 'medium' });

function alike(left: readonly string[], right: readonly string[]): boolean {
  const shared = left.filter(word => right.includes(word)).length;
  return shared > 1 && shared / (left.length + right.length - shared) >= likeness;
}

/** The commands that ended well in at least half of the turns, in the order in which the newest of them ran them. */
function usualCommands(turns: readonly AgentTurn[]): {
  command: string;
  ms: number
}[] {
  const counted = new Map<string, {
    ms: number;
    turns: number
  }>();
  for (const turn of turns) {
    const own = new Map((turn.steps ?? []).filter(step => step.kind === 'execute' && step.state === 'completed').map(step => [commandWords(step.title), step.ms ?? 0]));
    for (const [command, ms] of own)
      if (command.length <= 200 && !command.includes('\n') && !looking.test(command) && !personal.test(command))
        counted.set(command, { ms, turns: (counted.get(command)?.turns ?? 0) + 1 });
  }
  return [...counted].filter(([, known]) => known.turns >= Math.max(2, turns.length / 2)).map(([command, { ms }]) => ({ command, ms })).slice(0, maximumCommands);
}

function usualFiles(turns: readonly AgentTurn[]): string[] {
  const counted = new Map<string, number>();
  for (const turn of turns)
    for (const path of new Set((turn.steps ?? []).filter(step => step.kind !== 'execute').flatMap(step => step.paths).filter(path => !/^(?:[A-Za-z]:|[\\/])/.test(path))))
      counted.set(path, (counted.get(path) ?? 0) + 1);
  return [...counted].filter(([, times]) => times >= Math.max(2, turns.length / 2)).sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0])).slice(0, 8).map(([path]) => path);
}

const spent = (ms: number): string => ms < 1000 ? '' : ms < 60_000 ? `, about ${Math.round(ms / 1000)} s` : `, about ${Math.round(ms / 60_000)} min`;

function skillText(name: string, description: string, opening: readonly string[], commands: ReturnType<typeof usualCommands>, files: readonly string[]): string {
  return [
    '---', `name: ${name}`, `description: ${JSON.stringify(description)}`, '---', '', `# ${titled(name)}`, '', ...opening, '',
    ...(commands.length ? ['## Commands', '', 'These ended well here before. Run them from the project folder, in this order.', '', ...commands.map(({ command, ms }, at) => `${at + 1}. \`${command}\`${spent(ms)}`), ''] : []),
    ...(files.length ? ['## Files', '', 'This work usually opens them. Start there instead of searching.', '', ...files.map(path => `- \`${path}\``), ''] : []),
    '## When it is done', '', 'Say which commands ran, how each ended, what changed, and what was not checked.', ''
  ].join('\n');
}

/**
 * Finds work that repeats, from the messages of the developer and the steps that agents reported. It compares words and
 * commands, asks no model, and creates nothing: the developer reads the exact file first and decides.
 */
export function repeatedWork(requests: readonly AskedRequest[], turns: readonly AgentTurn[]): SkillProposal[] {
  const recent = [...requests].sort((left, right) => right.utc.localeCompare(left.utc)).slice(0, maximumRequests).filter(item => item.question.length <= 4000 && !personal.test(item.question));
  const groups: {
    all: AskedRequest[];
    words: string[]
  }[] = [];
  for (const item of recent) {
    const words = wordsOf(item.question);
    const known = words.length > 1 ? groups.find(group => alike(group.words, words)) : undefined;
    if (known)
      known.all.push(item);
    else if (words.length > 1)
      groups.push({ all: [item], words });
  }
  const proposals: SkillProposal[] = [];
  const covered = new Set<string>();
  for (const { all, words } of groups.filter(group => group.all.length >= fewestTimes)) {
    const own = turns.filter(turn => turn.outcome === 'completed' && all.some(item => item.investigation === turn.investigation));
    const shared = words.filter(word => all.filter(item => wordsOf(item.question).includes(word)).length * 2 > all.length);
    const name = slug(shared.slice(0, 4));
    if (!name)
      continue;
    const commands = usualCommands(own);
    for (const { command } of commands)
      covered.add(command);
    const [{ question, utc }] = all;
    const line = question.replace(/\s+/g, ' ').trim();
    proposals.push({
      id: identify('request', shared), name, title: titled(name), times: all.length, commands: commands.map(item => item.command),
      reason: `You asked for this ${all.length} times, last on ${day(utc)}.`,
      text: skillText(name, `Use when the developer asks for something like: ${line.slice(0, 240)}`, [`The developer asked for this ${all.length} times. The last time in these words:`, '', ...question.trim().slice(0, 1500).split('\n').map(part => `> ${part}`)], commands, usualFiles(own))
    });
  }
  // Commands that run again and again beside different requests are one routine, such as the checks before a commit.
  const ended = turns.filter(turn => turn.outcome === 'completed' && turn.steps?.length);
  const times = new Map<string, number>();
  for (const turn of ended)
    for (const command of new Set((turn.steps ?? []).filter(step => step.kind === 'execute' && step.state === 'completed').map(step => commandWords(step.title))))
      times.set(command, (times.get(command) ?? 0) + 1);
  const often = new Set([...times].filter(([command, count]) => count >= fewestTimes && !covered.has(command)).map(([command]) => command));
  const routine = usualCommands(ended.filter(turn => (turn.steps ?? []).some(step => often.has(commandWords(step.title))))).filter(({ command }) => often.has(command));
  if (routine.length > 1) {
    const names = routine.map(item => item.command);
    const count = Math.min(...names.map(command => times.get(command)!));
    proposals.push({
      id: identify('commands', names), name: 'project-checks', title: 'Project checks', times: count, commands: names, reason: `Your agents ran these ${names.length} commands in at least ${count} messages.`,
      text: skillText('project-checks', `Use before work on this project is called done: runs ${names.slice(0, 3).join(', ')}`.slice(0, 300), ['These commands were run again and again in this project.'], routine, [])
    });
  }
  return proposals.sort((left, right) => right.times - left.times).slice(0, maximumProposals);
}

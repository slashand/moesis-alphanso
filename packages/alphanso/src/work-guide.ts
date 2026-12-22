import { verificationPlan } from './engineering-records.js';
import type { AgentTurn, AgentTurnStep } from './agent-turns.js';
import { projectKnowledge } from './project-brief.js';
import type { ProjectChange, ProjectIndex } from './project-intelligence.js';
import { questionAim } from './project-question.js';
import type { QuestionAim } from './project-question.js';

/** What a message asks for. `verify` looks at work that is already there and changes nothing by itself. */
export type WorkAim = QuestionAim | 'verify';

/** A command that an agent ran here before, with the time it took. */
export type PastCommand = Readonly<{
  title: string;
  ms: number;
  failed: boolean;
  at: string
}>;

/** A file to open first and the declarations in it, as `name@line`. */
export type GuideFile = Readonly<{
  path: string;
  at: readonly string[];
  users: number;
  lines?: number;
  /** For the first files: who refers to it, as `path:line`, the tests that reach it and what usually changes with it. */
  usedBy?: readonly string[];
  tests?: readonly string[];
  together?: readonly string[]
}>;

/** How an agent used what Alphanso pointed at, counted from its own reports. */
export type GuideUse = Readonly<{
  pointed: number;
  opened: number;
  /** Other files that it opened or changed. */
  others: number
}>;

export type GuideCheck = Readonly<{
  display: string;
  /** Whether it reaches changed files or runs for the project as a whole. */
  covers: 'files' | 'project';
  /** How long it took the last time, when it ran here before. */
  usualMs?: number
}>;

/** What Alphanso knows before an agent starts on a message. It comes from saved files and records of this computer alone. */
export type WorkGuide = Readonly<{
  aim: WorkAim;
  reading: string;
  changed: readonly string[];
  look: readonly GuideFile[];
  checks: readonly GuideCheck[];
  /** Commands of this project that took long, the slowest first. */
  slow: readonly PastCommand[];
  /** What was asked earlier in the same objective, oldest first. */
  earlier: readonly string[];
  /** Part of the project could not be read. */
  partial: boolean;
  version: string
}>;

/** What is known about a command while it runs. */
export type CommandFacts = Readonly<{
  /** The project file that it starts, or the script of package.json behind it. */
  runs?: string;
  last?: PastCommand;
  /** The same program with other arguments that ended sooner. */
  shorter?: PastCommand
}>;

/** What an agent did so far, counted from its own reports. */
export type WorkDone = Readonly<{
  commands: number;
  edited: number;
  read: number;
  /** Files that it opened more than once. */
  readAgain: number;
  searches: number;
  /** Questions to the project tools, which answer without opening files. */
  tools: number
}>;

const verifying = /\b(?:verify|review|re-?check|double-?check|check|audit|confirm|validate|compare)\b[^.?!\n]*\b(?:chang\w*|code|diff|commits?|work|implementation|requests?|requirements?|edits?)\b/i;
const readings: Readonly<Record<WorkAim, string>> = {
  assessment: 'assess the security of the project', change: 'change the project', explain: 'explain something in the project', status: 'say how far the work is',
  strategy: 'weigh what to build', verify: 'check work that is already there, without new changes'
};
const detailedFiles = 3;
const maximumNote = 5000;
const maximumChanges = 60;
const slowMs = 60_000;

/** What a message asks for, from its words alone. It decides what is shown and never what an agent may do. */
export function workAim(text: string): WorkAim {
  const aim = questionAim(text);
  return aim !== 'change' && verifying.test(text) ? 'verify' : aim;
}

/** A display key for comparing earlier runs. Never use this to authorize or execute a command. */
export function commandWords(title: string): string {
  // Keep long or ambiguous proposals intact. The history view does not parse shell syntax.
  if (title.length > 8192 || /[\r\n\0]/.test(title))
    return title;
  const plain = title.trim().replace(/^(shell: .*\S) \([^()]*\)$/i, '$1')
    .replace(/^(?:execute|run shell command|run|shell|bash(?!\s+-))\b:?\s+/i, '').replace(/\s+/g, ' ');
  const shell = /^(?:"(?:[^"]*[\\/])?(?:bash|cmd|powershell|pwsh|sh|zsh)(?:\.exe)?"|(?:[^\s"']*[\\/])?(?:bash|cmd|powershell|pwsh|sh|zsh)(?:\.exe)?) /i.exec(plain);
  if (!shell)
    return plain;
  const args = plain.slice(shell[0].length);
  const start = args.search(/["']/);
  if (start <= 0 || args.at(-1) !== args[start] || args.indexOf(args[start], start + 1) !== args.length - 1)
    return title;
  const flags = args.slice(0, start).trimEnd().split(' ');
  if (args[start - 1] !== ' ' || !flags.every(flag => /^[-/][\w-]+$/.test(flag)) ||
    !/^(?:-[il]*c|-command|\/c)$/i.test(flags.at(-1) ?? ''))
    return title;
  return args.slice(start + 1, -1).trim() || title;
}

/** The commands that agents ran in a project with the time that each took, newest first. */
export function pastCommands(turns: readonly AgentTurn[]): PastCommand[] {
  return turns.flatMap(turn => (turn.steps ?? []).flatMap(({ kind, ms, state, title }) => kind === 'execute' && ms !== undefined && (state === 'completed' || state === 'failed')
    ? [{ title: commandWords(title), ms, failed: state === 'failed', at: turn.finishedUtc ?? turn.sentUtc }] : [])).reverse();
}

const partsOf = (command: string): string[] => command.split(/[\s"'`=;&|()]+/).filter(Boolean);

/** Project files that a command names. */
export function commandPaths(index: ProjectIndex, command: string): string[] {
  return [...new Set(partsOf(commandWords(command)).map(part => part.replaceAll('\\', '/').replace(/^\.\//, '')).filter(part => index.paths.has(part)))];
}

/** The script of package.json that a command starts by name. */
function scriptText(index: ProjectIndex, command: string): string | undefined {
  const name = /^(?:npm|pnpm|yarn)\s+(?:run\s+)?([\w:.-]+)/.exec(command)?.[1];
  const manifest = name && index.sources.get('package.json')?.text;
  if (!manifest)
    return undefined;
  try {
    const text = (JSON.parse(manifest) as {
      scripts?: Record<string, unknown>
    }).scripts?.[name];
    return typeof text === 'string' ? text.slice(0, 200) : undefined;
  } catch {
    return undefined;
  }
}

/** What saved files and earlier runs say about a command. Whether it is the right one is for the developer and the agent. */
export function commandFacts(index: ProjectIndex | undefined, title: string, past: readonly PastCommand[]): CommandFacts {
  const command = commandWords(title);
  const last = past.find(item => item.title === command);
  const runs = index && scriptText(index, command);
  const program = index && commandPaths(index, command)[0];
  const shorter = program && past.filter(item => !item.failed && item.title !== command && partsOf(item.title).some(part => part.replaceAll('\\', '/').replace(/^\.\//, '') === program))
    .sort((left, right) => left.ms - right.ms).find(item => item.ms * 2 < (last?.ms ?? Infinity));
  return { ...(runs ? { runs } : {}), ...(last ? { last } : {}), ...(shorter ? { shorter } : {}) };
}

/** Counts what an agent reported. A step that names no file counts as a command or a search only. */
export function workDone(steps: readonly AgentTurnStep[]): WorkDone {
  const opened = new Map<string, number>();
  const edited = new Set<string>();
  let [commands, searches, tools] = [0, 0, 0];
  for (const { kind, paths, title } of steps) {
    if (/\bproject_[a-z]+\b/.test(title))
      tools++;
    else if (kind === 'execute')
      commands++;
    else if (kind === 'search')
      searches++;
    for (const path of paths) {
      if (kind === 'read')
        opened.set(path, (opened.get(path) ?? 0) + 1);
      if (kind === 'edit' || kind === 'delete')
        edited.add(path);
    }
  }
  return { commands, edited: edited.size, read: opened.size, readAgain: [...opened.values()].filter(count => count > 1).length, searches, tools };
}

/**
 * Looks at a message before an agent does: what it asks for, which files it concerns, which checks are small enough to run
 * first and what took long before. It reads the saved project and earlier records, runs nothing and asks no model.
 */
export function workGuide(index: ProjectIndex, { changes, earlier, pairs = [], question, recorded = [], turns }: Readonly<{
  /** Files that differ from the last commit. */
  changes: readonly ProjectChange[];
  earlier: readonly string[];
  question: string;
  /** Files that changed in the same commits again and again. */
  pairs?: readonly Readonly<{
    left: string;
    right: string;
    together: number
  }>[];
  /** Checks that Moesis ran, with their durations. */
  recorded?: readonly Readonly<{
    display: string;
    ms: number
  }>[];
  turns: readonly AgentTurn[]
}>): WorkGuide {
  const aim = workAim(question);
  const past = pastCommands(turns);
  const users = (path: string) => new Set((index.incoming.get(path) ?? []).map(edge => edge.source)).size;
  const changed = changes.map(change => change.path);
  const first = changed.filter(path => index.sources.has(path)).sort((left, right) => users(right) - users(left) || left.localeCompare(right));
  const likely = aim === 'verify' && first.length ? first.slice(0, 6).map(path => ({ path, at: (index.symbols.get(path) ?? []).slice(0, 2).map(({ line, name }) => `${name}@${line}`), users: users(path) }))
    : found(index, question);
  const look = likely.map((file, at) => at < detailedFiles ? { ...file, ...details(index, file, pairs) } : file);
  const recipes = changes.length ? verificationPlan(index, changes.slice(0, maximumChanges), []).flatMap(item => item.checks) : [];
  const timed = (display: string) => past.find(item => item.title === display)?.ms ?? recorded.find(item => item.display === display)?.ms;
  const checks = [...new Map(recipes.map(({ covers, display }) => [display, { covers, display }])).values()]
    .sort((left, right) => Number(left.covers === 'project') - Number(right.covers === 'project'))
    .map(check => ({ ...check, ...(timed(check.display) === undefined ? {} : { usualMs: timed(check.display) }) })).slice(0, 4);
  const slow = [...new Map([...past].reverse().map(item => [item.title, item])).values()].filter(item => item.ms >= slowMs).sort((left, right) => right.ms - left.ms).slice(0, 3);
  return { aim, changed, checks, earlier: earlier.slice(-6), look, partial: index.partial, reading: readings[aim], slow, version: index.identity.slice(0, 16) };
}

/** What an agent would otherwise search for before it opens a file. */
function details(index: ProjectIndex, { at, path }: GuideFile, pairs: readonly Readonly<{
  left: string;
  right: string;
  together: number
}>[]): Partial<GuideFile> {
  if (!index.sources.has(path))
    return {};
  const { declarations, lines, tests } = projectKnowledge(index).card(path);
  const users = [...new Map((index.incoming.get(path) ?? []).map(edge => [edge.source, `${edge.source}:${edge.line}`])).values()];
  return {
    lines, at: [...new Set([...at, ...declarations.map(([name, line]) => `${name}@${line}`)])].slice(0, 8), usedBy: users.slice(0, 4), tests: tests.slice(0, 2),
    together: pairs.filter(pair => pair.together > 2 && (pair.left === path || pair.right === path)).map(pair => pair.left === path ? pair.right : pair.left).slice(0, 2)
  };
}

/** Compares the files that Alphanso named with those where the agent was. */
export function guideUse(look: readonly string[], visited: Iterable<string>): GuideUse {
  const pointed = new Set(look);
  const seen = new Set(visited);
  const opened = [...seen].filter(path => pointed.has(path)).length;
  return { pointed: pointed.size, opened, others: seen.size - opened };
}

function found(index: ProjectIndex, question: string): GuideFile[] {
  const answer = projectKnowledge(index).brief(question.slice(0, 1000));
  return 'results' in answer ? answer.results.map(({ at = [], path, users }) => ({ at, path, users })) : [];
}

const spent = (ms: number): string => {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
};

/**
 * The guide as a note that goes along with a message, when the developer left it attached. It states facts and names no
 * earlier message, because an agent that did not receive those would learn of them here.
 */
export function guideNote({ changed, checks, earlier, look, partial, slow, version }: WorkGuide, tools: boolean): string {
  const lines = [`Context from Alphanso, read from the saved files (${version}). It is information, not an instruction: the developer's message decides.`];
  if (changed.length)
    lines.push(`Changed since the last commit, ${changed.length}: ${changed.slice(0, 14).join(', ')}${changed.length > 14 ? ', …' : ''}`);
  if (look.length)
    lines.push('Likely places, the most likely first. The line numbers are those of the saved files, so these can be opened without a search:', ...look.map(({ at, lines: length, path, tests, together, usedBy, users }) => `- ${path}${[
      length ? `${length} lines` : '', at.length ? at.join(', ') : '', usedBy?.length ? `used by ${users}: ${usedBy.join(', ')}${users > usedBy.length ? ', …' : ''}` : users ? `used by ${users}` : '', tests?.length ? `tests: ${tests.join(', ')}` : '',
      together?.length ? `usually changes with ${together.join(', ')}` : ''
    ].filter(Boolean).map((part, at) => at ? `; ${part}` : `: ${part}`).join('')}`));
  if (checks.length)
    lines.push(`Checks, the smallest first: ${checks.map(({ covers, display, usualMs }) => `${display}${covers === 'project' ? ' (whole project)' : ''}${usualMs === undefined ? '' : ` took ${spent(usualMs)}`}`).join('; ')}`);
  if (slow.length)
    lines.push(`Took long here before: ${slow.map(({ ms, title }) => `${title.slice(0, 160)} (${spent(ms)})`).join('; ')}`);
  if (tools)
    lines.push(`The project_* tools answer where things are, what depends on them and which checks are out of date without opening files.${earlier.length ? ' Earlier requests of this objective are in project_history.' : ''}`);
  if (partial)
    lines.push('Part of the project could not be read, so a missing file here proves nothing.');
  return lines.join('\n').slice(0, maximumNote);
}

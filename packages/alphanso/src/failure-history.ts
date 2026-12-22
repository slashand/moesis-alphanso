import { readFile } from 'node:fs/promises';
import type { AgentTurn } from './agent-turns.js';
import { checkKey } from './engineering-records.js';
import type { RetainedRun } from './engineering-records.js';

/** One failure of a check, from its first failed run until it passed again. Every file in it comes from recorded inputs. */
export type FailureEpisode = Readonly<{
  key: string;
  label: string;
  evidenceId: string;
  sessionId: string;
  objective: string;
  failedUtc: string;
  /** Failed runs until it passed or until now. */
  runs: number;
  /** The first line of the output that says what failed. */
  message?: string;
  /** That line without paths, numbers and times, so the same failure is recognized elsewhere. */
  signature?: string;
  /** Files that differ from its last pass before. Missing when it never passed before. */
  introduced?: readonly string[];
  resolved?: Readonly<{
    evidenceId: string;
    sessionId: string;
    utc: string;
    /** Files that differ between the last failed run and the pass. */
    changed: readonly string[]
  }>
}>;

/** An earlier failure that looks like a current one, with the reason for saying so. */
export type SimilarFailure = Readonly<{
  episode: FailureEpisode;
  basis: 'check' | 'message'
}>;

type Files = Readonly<Record<string, string | null>>;

const maximumRuns = 400;
const maximumOutput = 512 * 1024;
const failureLine = /(?:^|\s)(?:AssertionError|[A-Z]\w*(?:Error|Exception)\b|error(?: TS\d+|\[E\d+\])?:|not ok\b|FAIL(?:ED)?\b|\u2716|panicked at|Traceback|Expected\b)/;
/** Lines that only count or frame failures. */
const framing = /^(?:#|not ok \d+ - .*\.(?:test|spec)\.\w+$|npm |at |\s*\.\.\.|\u2716 failing tests)/;

const differing = (left: Files, right: Files) => [...new Set([...Object.keys(left), ...Object.keys(right)])].filter(path => left[path] !== right[path]).sort();

/** The line of an output that says what failed, or nothing. */
export function failureMessage(output: string): string | undefined {
  const lines = output.replace(/\u001b\[[\d;]*[A-Za-z]/g, '').split('\n').map(line => line.trim()).filter(line => line && line.length < 2000);
  const specific = lines.find(line => /(?:AssertionError|[A-Z]\w+(?:Error|Exception))\b.*\S/.test(line) && !framing.test(line));
  return (specific ?? lines.find(line => failureLine.test(line) && !framing.test(line)))?.slice(0, 300);
}

/** A failure line without what differs between two runs of the same failure. */
export function failureSignature(message: string): string {
  return message.replace(/(?:[a-z]:)?[\w.@-]*(?:[\\/][\w.@-]+)+(?::\d+)*/gi, '<path>').replace(/\b0x[\da-f]+\b|\b[\da-f]{8,}\b/gi, '<id>').replace(/\d+(?:\.\d+)?/g, '#').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 200);
}

/** Reads what recorded runs kept. Evidence never changes after it settled, so each file is read once. */
export class FailureHistory {
  private readonly inputs = new Map<string, Promise<Files | undefined>>();
  private readonly messages = new Map<string, Promise<string | undefined>>();

  private once<Value>(known: Map<string, Promise<Value>>, key: string, read: () => Promise<Value>): Promise<Value> {
    const value = known.get(key) ?? read();
    if (known.size > 2000)
      known.clear();
    known.set(key, value);
    return value;
  }

  private filesOf(run: RetainedRun): Promise<Files | undefined> {
    return this.once(this.inputs, run.id, async () => {
      try {
        const files: unknown = JSON.parse(await readFile(run.inputs.reference, 'utf8')).files;
        return files && typeof files === 'object' ? files as Files : undefined;
      } catch {
        return undefined;
      }
    });
  }

  private messageOf(run: RetainedRun): Promise<string | undefined> {
    return this.once(this.messages, run.id, async () => {
      const output = await readFile(run.output.reference).catch(() => undefined);
      return output && failureMessage(output.subarray(0, maximumOutput).toString('utf8'));
    });
  }

  private async differences(left: RetainedRun, right: RetainedRun): Promise<string[] | undefined> {
    const [before, after] = await Promise.all([this.filesOf(left), this.filesOf(right)]);
    return before && after && differing(before, after).slice(0, 60);
  }

  /** Every failure of a project's checks, newest first. A run without a known outcome neither starts nor ends one. */
  public async episodes(runs: readonly RetainedRun[]): Promise<FailureEpisode[]> {
    const groups = new Map<string, RetainedRun[]>();
    for (const run of [...runs].filter(item => item.outcome === 'passed' || item.outcome === 'failed').sort((left, right) => left.startedUtc.localeCompare(right.startedUtc)).slice(-maximumRuns))
      groups.set(checkKey(run.check), [...groups.get(checkKey(run.check)) ?? [], run]);
    const episodes: Promise<FailureEpisode>[] = [];
    for (const [key, group] of groups) {
      for (let position = 0; position < group.length; position++) {
        if (group[position].outcome !== 'failed')
          continue;
        const first = group[position];
        const before = group.slice(0, position).filter(run => run.outcome === 'passed').at(-1);
        while (group[position + 1]?.outcome === 'failed')
          position++;
        const last = group[position];
        const passed: RetainedRun | undefined = group[position + 1];
        const count = group.indexOf(last) - group.indexOf(first) + 1;
        episodes.push((async () => {
          const [message, introduced, changed] = await Promise.all([this.messageOf(first), before && this.differences(before, first), passed && this.differences(last, passed)]);
          return {
            key, label: first.check.label, evidenceId: first.id, sessionId: first.sessionId, objective: first.objective, failedUtc: first.finishedUtc ?? first.startedUtc, runs: count,
            ...(message ? { message, signature: failureSignature(message) } : {}), ...(introduced ? { introduced } : {}),
            ...(passed ? { resolved: { evidenceId: passed.id, sessionId: passed.sessionId, utc: passed.finishedUtc ?? passed.startedUtc, changed: changed ?? [] } } : {})
          };
        })());
      }
    }
    return (await Promise.all(episodes)).sort((left, right) => right.failedUtc.localeCompare(left.failedUtc));
  }
}

/** A message that many unrelated failures share. It only counts together with the same check. */
const ordinaryMessage = /expected (?:values|.* to (?:be|equal|strictly|deeply))|false == true|the expression evaluated to a falsy value|^(?:error|failed|fail)\W*$|input(?:s)? (?:a|i)|<path>$/;

/** The newest earlier failure that was solved and looks like this one: the same message, or the same check and files. */
export function similarFailure(current: FailureEpisode, earlier: readonly FailureEpisode[]): SimilarFailure | undefined {
  const before = earlier.filter(item => item.evidenceId !== current.evidenceId && item.resolved && item.failedUtc < current.failedUtc);
  const message = current.signature && before.find(item => item.signature === current.signature && (item.key === current.key || !ordinaryMessage.test(current.signature!)));
  if (message)
    return { episode: message, basis: 'message' };
  const check = before.find(item => item.key === current.key && item.introduced?.some(path => current.introduced?.includes(path)));
  return check && { episode: check, basis: 'check' };
}

/** What earlier work on a project shows about where it goes wrong. Each line names the messages or runs behind it. */
export type Lesson = Readonly<{
  kind: 'failing-file' | 'reworked' | 'undone';
  text: string;
  path: string;
  evidence: readonly string[]
}>;

/**
 * Patterns in what agents did before: changes that a later message took back, files that were changed again and again, and
 * files whose change broke a check more than once. Counts come from saved digests and recorded runs, never from an answer.
 */
export function workLessons(turns: readonly AgentTurn[], episodes: readonly FailureEpisode[]): Lesson[] {
  const lessons: Lesson[] = [];
  const history = new Map<string, {
    after?: string;
    before?: string;
    turn: AgentTurn
  }[]>();
  for (const turn of turns)
    for (const change of turn.changed ?? [])
      history.set(change.path, [...history.get(change.path) ?? [], { after: change.after, before: change.before, turn }]);
  for (const [path, changes] of history) {
    const undone = changes.find((change, position) => changes.slice(position + 1).some(later => later.after === change.before && change.before !== change.after));
    if (undone)
      lessons.push({ kind: 'undone', path, text: `A change to ${path} was taken back by later work.`, evidence: [undone.turn.id] });
    else if (changes.length > 3)
      lessons.push({ kind: 'reworked', path, text: `${path} was changed in ${changes.length} messages. Settle what it should do before the next change.`, evidence: changes.map(change => change.turn.id) });
  }
  const broken = new Map<string, FailureEpisode[]>();
  for (const episode of episodes)
    // A long list of changes does not point at one file.
    for (const path of episode.introduced && episode.introduced.length <= 12 ? episode.introduced : [])
      broken.set(path, [...broken.get(path) ?? [], episode]);
  for (const [path, list] of broken)
    if (list.length > 1)
      lessons.push({ kind: 'failing-file', path, text: `Changes that included ${path} broke ${list[0].label} ${list.length} times. Run it right after the next one.`, evidence: list.map(item => item.evidenceId) });
  const order = ['failing-file', 'undone', 'reworked'];
  return lessons.sort((left, right) => order.indexOf(left.kind) - order.indexOf(right.kind) || right.evidence.length - left.evidence.length || left.path.localeCompare(right.path)).slice(0, 20);
}

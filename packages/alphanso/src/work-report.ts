import { posix } from 'node:path';
import type { AgentTurn, AgentTurnChange } from './agent-turns.js';
import { checkKey, checkStandings, supportingPath } from './engineering-records.js';
import type { CheckStanding, CrossProjectDependency, RetainedRun } from './engineering-records.js';
import { similarFailure } from './failure-history.js';
import type { FailureEpisode, Lesson } from './failure-history.js';
import type { CriterionStanding } from './objective-criteria.js';
import { applicationComponent, projectComponents, projectOwners } from './ownership.js';
import type { OwnerRule } from './ownership.js';
import { projectCheckInputs } from './project-checks.js';
import type { ProjectCheckRecipe } from './project-checks.js';
import { dependents } from './project-context.js';
import type { ProjectIndex } from './project-intelligence.js';
import type { AnswerNote, AnswerReview } from './project-question.js';
import { staleUses } from './response-shapes.js';
import type { StaleUse } from './response-shapes.js';

/** Where a statement can be checked: a saved line, a recorded check run or a part on the map. */
export type ReportLink = Readonly<{
  kind: 'check' | 'component' | 'file';
  label: string;
  path?: string;
  line?: number;
  /** The project that holds it, when that is another one. */
  project?: string;
  sessionId?: string;
  evidenceId?: string
}>;

/** One sentence about finished work. Everything it says can be followed through its links. */
export type WorkStatement = Readonly<{
  kind: 'affected' | 'criteria' | 'earlier' | 'interface' | 'invalidated' | 'lesson' | 'owners' | 'verified';
  tone: 'attention' | 'good' | 'neutral';
  text: string;
  /** How it was established. */
  basis: string;
  links: readonly ReportLink[];
  /** Links left out of a long list. */
  more: number
}>;

/** A part of the project that the work changed or that depends on a changed file. */
export type AffectedComponent = Readonly<{
  id: string;
  application: boolean;
  changed: number;
  files: number;
  state: 'failed' | 'open' | 'partly' | 'verified';
  checks: readonly string[];
  owners: readonly string[];
  /** One file of it that no passing check reaches. */
  open?: string;
  /** Why it is not verified, in one sentence. A verified part has none. */
  why?: string
}>;

/** The answer to "did it accomplish what you asked", as far as the recorded evidence goes. */
export type WorkReport = Readonly<{
  verdict: Readonly<{
    state: 'failed' | 'nothing' | 'open' | 'verified';
    title: string;
    text: string
  }>;
  statements: readonly WorkStatement[];
  components: readonly AffectedComponent[];
  /** Saved files that are different from before the message. */
  changed: number;
  observedUtc: string;
  partial: boolean
}>;

export type WorkFacts = Readonly<{
  turn: AgentTurn;
  index: ProjectIndex;
  runs: readonly RetainedRun[];
  episodes: readonly FailureEpisode[];
  lessons: readonly Lesson[];
  criteria: readonly CriterionStanding[];
  rules: readonly OwnerRule[];
  /** Dependencies of other projects on packages of this one. */
  consumers: readonly CrossProjectDependency[];
  /** Other projects that are open now, by identity. */
  others: ReadonlyMap<string, Readonly<{
    index: ProjectIndex;
    name: string
  }>>;
  now: Date
}>;

const maximumLinks = 8;
const numbers = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const spelled = (value: number) => numbers[value] ?? String(value);
const count = (value: number, word: string, plural = word + 's') => `${spelled(value)} ${value === 1 ? word : plural}`;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const list = (items: readonly string[], limit = 3) => items.length <= 1 ? items[0] ?? '' :
  items.length > limit ? `${items.slice(0, limit).join(', ')} and ${items.length - limit} more` : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
const fileLink = (path: string, line?: number): ReportLink => ({ kind: 'file', label: posix.basename(path) + (line ? `:${line}` : ''), path, ...(line ? { line } : {}) });

/** A day as a person would say it: today, yesterday, the weekday within a week, otherwise the date. */
export function dayText(utc: string, now: Date): string {
  const then = new Date(utc);
  const day = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((day(now) - day(then)) / 86_400_000);
  if (days === 0 || days === 1)
    return days ? 'yesterday' : 'today';
  return `on ${then.toLocaleDateString('en-US', days > 0 && days < 7 ? { weekday: 'long' } : { day: 'numeric', month: 'long', ...(then.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) })}`;
}

function statement(kind: WorkStatement['kind'], tone: WorkStatement['tone'], text: string, basis: string, links: readonly ReportLink[] = []): WorkStatement {
  return { kind, tone, text, basis, links: links.slice(0, maximumLinks), more: Math.max(0, links.length - maximumLinks) };
}

const recipesOf = (runs: readonly RetainedRun[]) => new Map([...runs].sort((left, right) => left.startedUtc.localeCompare(right.startedUtc)).map(run => [checkKey(run.check), run.check]));
const filesOf = (index: ProjectIndex, check: ProjectCheckRecipe) => new Set(check.covers === 'files' ? Object.keys(projectCheckInputs(index, check).files) : []);

/**
 * The parts that a change touches and whether a check that passes now reaches them. A part is verified only when passing
 * checks reach every affected source file in it. A build of the whole project is never counted as that.
 */
export function affectedComponents(index: ProjectIndex, changed: readonly string[], runs: readonly RetainedRun[], rules: readonly OwnerRule[] = [],
  standings: readonly CheckStanding[] = checkStandings(runs)): AffectedComponent[] {
  const starting = changed.filter(path => !supportingPath(path));
  const affected = new Set([...starting, ...[...dependents(index, starting).keys()].filter(path => !supportingPath(path))]);
  const componentOf = projectComponents(index);
  const owners = projectOwners(index, rules);
  const recipes = recipesOf(runs);
  const settled = standings.filter(item => (item.state === 'passed' || item.state === 'failed') && recipes.has(item.key)).map(item => ({ ...item, files: filesOf(index, recipes.get(item.key)!) }));
  const groups = new Map<string, string[]>();
  for (const path of affected)
    groups.set(componentOf(path), [...groups.get(componentOf(path)) ?? [], path]);
  const lapsed = standings.filter(item => item.state === 'stale' && recipes.has(item.key)).map(item => ({ ...item, files: filesOf(index, recipes.get(item.key)!) }));
  return [...groups].map(([id, files]): AffectedComponent => {
    const own = settled.filter(item => files.some(path => item.files.has(path)));
    const uncovered = files.filter(path => index.sources.has(path) && !own.some(item => item.state === 'passed' && item.files.has(path)));
    const failed = own.find(item => item.state === 'failed');
    const earlier = lapsed.find(item => files.some(path => item.files.has(path)));
    const why = failed ? `${failed.label} failed on the files as they are now.`
      : own.length && uncovered.length ? `A check passed, but none that passes reaches ${uncovered[0]}${uncovered.length > 1 ? ` and ${uncovered.length - 1} more` : ''}.`
        : own.length ? undefined
          : earlier ? `${earlier.label} ran on an earlier version of the files.`
            : `Alphanso has no current check result covering ${uncovered[0] ?? files[0]}${uncovered.length > 1 ? ` and ${uncovered.length - 1} more` : ''}.`;
    return {
      id, application: applicationComponent(id), changed: files.filter(path => starting.includes(path)).length, files: files.length, checks: own.map(item => item.label),
      owners: [...new Set(files.flatMap(path => owners.of(path)?.owners ?? []))].slice(0, 10), ...(uncovered.length ? { open: uncovered[0] } : {}), ...(why ? { why } : {}),
      state: own.some(item => item.state === 'failed') ? 'failed' : !own.length ? 'open' : uncovered.length ? 'partly' : 'verified'
    };
  }).sort((left, right) => right.changed - left.changed || right.files - left.files || left.id.localeCompare(right.id));
}

function affectedStatement(facts: WorkFacts, components: readonly AffectedComponent[], changed: readonly string[]): WorkStatement {
  const { consumers, index, now, turn } = facts;
  const folders = new Set(components.map(item => item.id));
  const reached = consumers.filter(item => folders.has(posix.dirname(item.providerManifest)) || posix.dirname(item.providerManifest) === '.');
  const outside = [...new Map(reached.map(item => [item.consumer.identity + item.consumerManifest, item])).values()];
  const applications = components.filter(item => item.application).length + outside.filter(item => applicationComponent(posix.dirname(item.consumerManifest))).length;
  const others = components.length + outside.length - applications;
  const projects = 1 + new Set(outside.map(item => item.consumer.identity)).size;
  const parts = [...(applications ? [count(applications, 'application')] : []), ...(others ? [count(others, applications ? 'other part' : 'part')] : [])];
  return statement('affected', 'neutral', `The change that ${turn.agent.label} finished ${dayText(turn.finishedUtc ?? turn.sentUtc, now)} affected ${parts.join(' and ')}${projects > 1 ? ` across ${spelled(projects)} projects` : ''}.`,
    `${capital(count(changed.length, 'saved file is', 'saved files are'))} different from before. What depends on ${changed.length === 1 ? 'it' : 'them'} follows from saved references${index.partial ? ', and part of the project was not read' : ''}.`,
    [...components.map((item): ReportLink => ({ kind: 'component', label: item.id, path: item.id })),
    ...outside.map((item): ReportLink => ({ kind: 'file', label: `${item.consumer.name}: ${item.consumerPackage}`, path: item.consumerManifest, project: item.consumer.identity }))]);
}

function invalidatedStatement({ now, runs, turn }: WorkFacts, standings: readonly CheckStanding[], changed: ReadonlySet<string>): WorkStatement | undefined {
  const known = new Map(runs.map(run => [run.id, run]));
  const finished = turn.finishedUtc ?? turn.sentUtc;
  const lost = standings.filter(item => item.state === 'stale' && known.get(item.evidenceId)?.outcome === 'passed' && item.observedUtc <= finished && item.changed.some(path => changed.has(path)));
  return lost.length ? statement('invalidated', 'attention', `The changes made ${dayText(finished, now)} invalidated ${count(lost.length, 'result')} that passed before.`,
    'Each result was recorded with the digest of every file on which it depends. At least one of them is different now.',
    lost.map(item => ({ kind: 'check', label: item.label, sessionId: item.sessionId, evidenceId: item.evidenceId }))) : undefined;
}

function interfaceStatement({ index, others, turn }: WorkFacts): WorkStatement | undefined {
  const { interfaces = [] } = turn;
  const uses: (StaleUse & {
    name?: string;
    project?: string
  })[] = [
    ...staleUses(index, interfaces), ...[...others].flatMap(([project, other]) => staleUses(other.index, interfaces, false).map(use => ({ ...use, name: other.name, project })))
  ].filter(use => !use.test);
  if (!uses.length)
    return undefined;
  const componentOf = projectComponents(index);
  const places = [...new Set(uses.map(use => use.name ?? componentOf(use.path)))];
  const origins = { response: (name: string) => `the ${name} response`, result: (name: string) => `the result of ${name}` };
  const shapes = [...new Set(uses.map(use => use.origin ? origins[use.origin](use.shape) : use.shape))];
  return statement('interface', 'attention', places.length === 1 ? `${places[0]} still uses the previous structure of ${list(shapes)}.` : `${capital(spelled(places.length))} parts still use the previous structure of ${list(shapes)}: ${list(places)}.`,
    'These lines name something that the structure no longer has. The match is read from the text, so look at the line.',
    uses.map(use => ({ ...fileLink(use.path, use.line), ...(use.project ? { project: use.project } : {}) })));
}

function coverageStatements(components: readonly AffectedComponent[]): WorkStatement[] {
  const verified = components.filter(item => item.state === 'verified').length;
  const open = components.filter(item => item.state !== 'verified');
  const result = [statement('verified', !open.length ? 'good' : verified ? 'neutral' : 'attention', !open.length ? 'Every affected part passed a check on the files as they are now.' :
    components.length === 1 ? `The affected part has ${verified ? '' : 'not '}been verified against the current files.`
      : `${verified ? capital(spelled(verified)) : components.length === 2 ? 'Neither' : 'None'} of the ${spelled(components.length)} affected parts ${verified > 1 ? 'have' : 'has'} been verified against the current files.`,
    'A part is verified when a check that passes now runs the files that changed in it, or the files that use them. A build of the whole project is left out on purpose: it shows that the code still compiles, and says nothing about whether the changed lines do what you asked.', open.map((item): ReportLink => ({ kind: 'component', label: item.id, path: item.open ?? item.id })))];
  const teams = [...new Set(open.flatMap(item => item.owners))];
  if (!teams.length)
    return result;
  const alone = open.filter(item => !item.owners.length).length;
  const owned = open.length - alone;
  const names = teams.length === 1 ? teams[0] : `${spelled(teams.length)} different teams: ${list(teams, 4)}`;
  result.push(statement('owners', 'neutral', alone ? `Of the remaining ${spelled(open.length)}, ${spelled(owned)} ${owned === 1 ? 'belongs' : 'belong'} to ${names}. ${capital(spelled(alone))} ${alone === 1 ? 'has' : 'have'} no owner on record.` :
    `The ${owned === 1 ? 'remaining part belongs' : `remaining ${spelled(owned)} belong`} to ${names}.`,
    'Owners come from your teams and from the owners file of the project.', open.filter(item => item.owners.length).map((item): ReportLink => ({ kind: 'component', label: `${item.id}: ${item.owners.join(', ')}`, path: item.open ?? item.id }))));
  return result;
}

function earlierStatement({ episodes, now }: WorkFacts, changed: ReadonlySet<string>): WorkStatement | undefined {
  for (const current of episodes.filter(item => !item.resolved)) {
    const similar = similarFailure(current, episodes);
    if (!similar)
      continue;
    const { basis, episode } = similar;
    const names = (paths: readonly string[]) => [...new Set(paths.map(path => posix.basename(path)))];
    const cause = names(episode.introduced ?? []);
    const remedy = names(episode.resolved!.changed);
    const again = (current.introduced ?? []).filter(path => changed.has(path));
    const changesTo = (items: readonly string[]) => `${items.length === 1 ? 'a change to' : 'changes to'} ${list(items)}`;
    return statement('earlier', 'attention', [
      `I found a similar failure ${dayText(episode.failedUtc, now)}, in "${episode.objective.slice(0, 90)}".`, ...(cause.length ? [`It came with ${changesTo(cause)}.`] : []),
      ...(remedy.length ? [`${capital(changesTo(remedy))} resolved it.`] : []), ...(again.length ? [`This work changed ${list(names(again))} before it came back.`] : [])
    ].join(' '), `${basis === 'message' ? 'Both runs failed with the same message' : 'The same check failed after a change to the same file'}: ${(current.message ?? current.label).slice(0, 200)}`, [
      { kind: 'check', label: 'This failure', sessionId: current.sessionId, evidenceId: current.evidenceId }, { kind: 'check', label: 'The earlier failure', sessionId: episode.sessionId, evidenceId: episode.evidenceId },
      { kind: 'check', label: 'When it passed again', sessionId: episode.resolved!.sessionId, evidenceId: episode.resolved!.evidenceId }, ...[...new Set([...again, ...episode.resolved!.changed])].slice(0, 5).map(path => fileLink(path))
    ]);
  }
  return undefined;
}

function criteriaStatement(criteria: readonly CriterionStanding[]): WorkStatement {
  const met = criteria.filter(item => item.state === 'met').length;
  return statement('criteria', met === criteria.length ? 'good' : criteria.some(item => item.state === 'not-met') ? 'attention' : 'neutral',
    criteria.length === 1 ? `Your requirement is ${met ? '' : 'not '}met by current evidence.` : `${met ? capital(spelled(met)) : criteria.length === 2 ? 'Neither' : 'None'} of your ${count(criteria.length, 'requirement')} ${met > 1 ? 'are' : 'is'} met by current evidence.`,
    'A requirement is met by a named check that passes now, or by your own judgment of exactly these files.',
    criteria.filter(item => item.evidenceId).map(item => ({ kind: 'check', label: item.text.slice(0, 80), sessionId: item.sessionId, evidenceId: item.evidenceId })));
}

function verdictOf(components: readonly AffectedComponent[], standings: readonly CheckStanding[], criteria: readonly CriterionStanding[], changed: number, attention: boolean, reply: string): WorkReport['verdict'] {
  if (!changed)
    return { state: 'nothing', title: 'No saved file changed', text: 'The message ended without a change to the files that Moesis reads.' };
  const unmet = criteria.find(item => item.state === 'not-met');
  const failing = standings.find(item => item.state === 'failed');
  if (unmet || failing)
    return { state: 'failed', title: 'Not yet', text: unmet ? `This requirement is not met: ${unmet.text}` : `${failing!.label} fails on the files as they are now.` };
  const pending = criteria.filter(item => item.state !== 'met');
  if (pending.length)
    return { state: 'open', title: 'Not shown yet', text: pending.length === 1 ? `This requirement has no current evidence: ${pending[0].text}` : `${capital(spelled(pending.length))} of ${count(criteria.length, 'requirement')} have no current evidence, first: ${pending[0].text}` };
  if (!components.length)
    return { state: 'nothing', title: 'No source file changed', text: `${capital(count(changed, 'supporting file is', 'supporting files are'))} different: a test, documentation or a setting of your agent.` };
  const open = components.filter(item => item.state !== 'verified').length;
  if (open) {
    const reported = /\b\d+(?:\s*\/\s*\d+)?\s+(?:tests?|checks?|passed)\b/i.test(reply);
    const text = 'Alphanso needs passing checks that cover the affected files.' +
      (reported ? ' A test count in a reply alone cannot establish coverage.' : '');
    return { state: 'open', title: 'Not shown yet', text };
  }
  if (attention)
    return { state: 'open', title: 'Not shown yet', text: 'The checks pass, and something below needs a look.' };
  return criteria.length ? { state: 'verified', title: 'Yes, as you defined it', text: 'Every requirement of this objective has current evidence, and every affected part is verified.' } :
    { state: 'open', title: 'The checks pass', text: 'Every affected part is verified. Write down what you asked as requirements to see whether the work meets it.' };
}

/**
 * What finished work changed, affected and left open, in sentences that each rest on recorded facts. It asks no model and
 * judges no intent. Where the records say nothing, it says nothing.
 */
export function workReport(facts: WorkFacts): WorkReport {
  const { criteria, index, lessons, now, runs, turn } = facts;
  const changed = (turn.changed ?? []).map(item => item.path);
  const paths = new Set(changed);
  const standings = checkStandings(runs);
  const components = affectedComponents(index, changed, runs, facts.rules, standings);
  const statements = (!changed.length ? [] : [
    criteria.length ? criteriaStatement(criteria) : undefined, components.length ? affectedStatement(facts, components, changed) : undefined, invalidatedStatement(facts, standings, paths), interfaceStatement(facts),
    ...(components.length ? coverageStatements(components) : []), earlierStatement(facts, paths),
    ...lessons.filter(item => paths.has(item.path)).slice(0, 2).map(lesson => statement('lesson', 'neutral', lesson.text, 'Counted from earlier messages and recorded runs of this project.', [fileLink(lesson.path)]))
  ]).filter(item => item !== undefined);
  return {
    verdict: verdictOf(components, standings, criteria, changed.length, statements.some(item => item.kind === 'interface' || item.kind === 'invalidated'), turn.answer?.text ?? ''),
    statements, components, changed: changed.length, observedUtc: now.toISOString(), partial: index.partial
  };
}

/**
 * Compares what an agent wrote with the saved files and recorded checks. It can show that a citation, a file or a claim has
 * no support here. It cannot show that an answer is right.
 */
export function reviewAgentAnswer(answer: string, index: ProjectIndex, changed: readonly AgentTurnChange[] | undefined, checks: readonly Readonly<{
  label: string;
  state: string
}>[]): AnswerReview {
  const citations = new Map<string, boolean>();
  // Only compare line references in indexed text. An ignored database or generated file may exist.
  for (const [, path, first, last] of answer.matchAll(/(?:^|[\s(`["'])((?:[\w@.-]+\/)*[\w@.-]+\.[a-z][a-z\d]{0,9})(?::|#L)(\d{1,7})(?:[-–]L?(\d{1,7}))?(?=$|[\s)`\]"',;:.!?|])/gim)) {
    const source = index.sources.get(path.replace(/^\.\//, ''));
    if (source) {
      const end = Number(last ?? first);
      citations.set(path + ':' + first + (last ? '-' + last : ''), Number(first) > 0 && end >= Number(first) && end <= source.text.split('\n').length);
    }
  }
  const unmatched = [...citations].filter(([, found]) => !found).map(([citation]) => citation);
  const notes: AnswerNote[] = [];
  const note = (text: string, request: string) => notes.push({ text, request });
  if (unmatched.length)
    note(`${unmatched.length === 1 ? 'One citation does' : `${unmatched.length} citations do`} not match the saved files: ${list(unmatched)}.`, 'Check the lines you cited against the saved files.');
  // A sentence that denies or plans something claims nothing.
  const claims = answer.replace(/\b(?:not|never|no|haven't|hasn't|isn't|cannot|can't|unless|until|once|if|should|before)\b[^.\n]{0,80}/gi, '');
  const failed = checks.filter(check => check.state === 'failed' && claims.toLowerCase().includes(check.label.toLowerCase()));
  if (failed.length && /\b(?:passed|passing|passes)\b/i.test(claims))
    note('A named check failed on the saved files: ' + list(failed.map(check => check.label)) + '.', 'Compare the reported result with the current failed check.');
  if (changed && !changed.length && !index.partial && /\bI(?:'ve| have)? (?:just |also |now )?(?:created|edited|patched|refactored|removed|renamed|rewrote|updated|wrote) (?:the |a )?(?:file\b|`?[\w./-]+\.\w+)/i.test(claims))
    note('No difference was observed in monitored files during this turn.', 'Which files did you write, and where were they saved?');
  return { matched: citations.size - unmatched.length, total: citations.size, notes };
}

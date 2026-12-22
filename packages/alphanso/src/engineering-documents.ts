import type { AgentTurn } from './agent-turns.js';
import type { CriterionStanding } from './objective-criteria.js';
import type { CheckStanding, ComponentCoverage, ExternalStanding, RuleResult, SourceRevision } from './engineering-records.js';
import { supportingPath } from './engineering-records.js';
import type { EngineeringPortfolio, ProjectObservation, SharedDecision } from './engineering-store.js';
import { sameSpace } from './engineering-store.js';
import { questionPaths } from './project-question.js';
import type { ProjectReference, ProjectSession } from './project-sessions.js';

/** One line of Markdown text: no line breaks, no table separators, bounded. */
function line(value: string, limit = 300): string {
  const flat = value.replace(/\s+/g, ' ').replace(/\|/g, '/').replace(/[<>]/g, character => character === '<' ? '&lt;' : '&gt;').trim();
  return flat.length > limit ? flat.slice(0, limit - 1) + '…' : flat || '—';
}

const code = (value: string) => `\`${line(value).replaceAll('`', "'")}\``;
const list = (items: readonly string[], none: string) => items.length ? items.map(item => `- ${item}`) : [none];
const standingText: Record<CheckStanding['state'], string> = {
  passed: 'passed on the current files', failed: 'failed', stale: 'out of date', running: 'running', unknown: 'outcome unknown', unavailable: 'could not be compared'
};

/** Describe the exact source a document covers. */
export function revisionText(revision: SourceRevision): string {
  return revision.commit ? `${code(revision.commit)}${revision.branch ? ` on ${code(revision.branch)}` : ''}${revision.dirty ? ', with uncommitted changes' : ''}` : 'not a committed revision';
}

/** A decision another project shared with this one, read from the objective that owns it at this moment. */
export type RecalledDecision = Readonly<{
  shareId: string;
  text: string;
  project: ProjectReference;
  sessionId: string;
  objective: string;
  revision: number;
  decidedUtc: string;
}>;

/**
 * Decisions other projects shared with this one. Only shares that name this project and stay inside its space are
 * read, so a corrected decision arrives corrected and a forgotten one is gone. Nothing outside the space is reported,
 * not even that it exists.
 */
export async function recallSharedDecisions(portfolio: EngineeringPortfolio, project: ProjectReference, known: readonly ProjectReference[],
  read: (identity: string, sessionId: string) => Promise<ProjectSession | undefined>): Promise<RecalledDecision[]> {
  const eligible = portfolio.shared.filter((share: SharedDecision) => share.project !== project.identity && share.targets.includes(project.identity) && sameSpace(portfolio, share.project, project.identity));
  const recalled = await Promise.all(eligible.map(async (share): Promise<RecalledDecision | undefined> => {
    const origin = known.find(item => item.identity === share.project);
    const session = origin && await read(share.project, share.sessionId).catch(() => undefined);
    const decision = session?.decisions?.find(item => item.id === share.decisionId);
    return origin && session && decision ? { shareId: share.id, text: decision.text, project: origin, sessionId: session.id, objective: session.objective, revision: session.revision, decidedUtc: decision.at } : undefined;
  }));
  return recalled.filter((item): item is RecalledDecision => Boolean(item)).sort((left, right) => right.decidedUtc.localeCompare(left.decidedUtc));
}

/** What a handoff records about one objective at one moment. */
export type HandoffFacts = Readonly<{
  session: ProjectSession;
  standings: readonly CheckStanding[];
  revision: SourceRevision;
  investigationCurrent: boolean;
  preparedUtc: string;
  reason?: string;
  /** Messages to coding agents about this objective. */
  turns?: readonly AgentTurn[];
  criteria?: readonly CriterionStanding[];
}>;

const criterionText: Record<CriterionStanding['state'], string> = { changed: 'was settled before the project changed', met: 'met', 'not-met': 'not met', open: 'open' };
const outcomeText: Record<AgentTurn['outcome'], string> = {
  completed: 'finished', failed: 'ended with an error', limit: 'reached a limit', 'not-sent': 'did not get the message', open: 'is still working', refused: 'declined', 'sign-in': 'was not signed in', stopped: 'was stopped', unknown: 'went away before it reported an end'
};

/** What an agent did with one message: how it ended, the files that differ afterwards and the opening of its own answer. */
function agentWork(session: ProjectSession, turn: AgentTurn): string[] {
  const question = session.investigations.find(item => item.id === turn.investigation)?.question ?? session.objective;
  const changed = turn.changed ?? [];
  const answer = turn.answer?.text ?? '';
  return [
    `### ${line(turn.agent.label)} ${outcomeText[turn.outcome]}`, '', `Asked: ${line(question, 1200)}`, '',
    ...(changed.length ? [`Files that differ afterwards: ${changed.slice(0, 20).map(item => code(item.path)).join(', ')}${changed.length > 20 ? ` and ${changed.length - 20} more` : ''}.`, '']
      : turn.after === undefined ? [] : ['No saved file differs afterwards.', '']),
    ...(answer ? ['Its own answer, which is not evidence that the work is done:', '', ...answer.slice(0, 2400).split('\n').map(text => `> ${text}`), ...(answer.length > 2400 ? ['> …'] : []), ''] : [])
  ];
}

/**
 * A handoff another person or a later session can continue from. It opens with the current question, keeps what was
 * observed apart from what checks showed, and names only the checks that belong to the question as next steps.
 */
export function handoffDocument(facts: HandoffFacts): string {
  const { session, standings } = facts;
  const investigation = session.investigations.at(-1);
  const earlier = session.investigations.slice(0, -1);
  const question = investigation?.question ?? session.objective;
  const about = questionPaths(question, session.project.name, earlier.at(-1)?.question);
  const findings = investigation?.report.findings ?? [];
  const close = findings.filter(item => item.path === investigation?.focus || about?.(item.path));
  // Without a match for what the question names, no check can be called unrelated.
  const covers = (item: Readonly<{
    label: string;
    manifest?: string;
    testPath?: string
  }>) =>
    !close.length || !about || [item.testPath, item.manifest, item.label].some(value => value !== undefined && about(value));
  const planned = (investigation?.checks.recipes ?? []).filter(check => !standings.some(item => item.id === check.id));
  const manual = investigation?.checks.unsupported ?? [];
  const next = [
    ...(facts.investigationCurrent ? [] : ['Refresh the investigation. The project changed after it was recorded.']),
    ...standings.filter(item => item.state !== 'passed').map(item => `${line(item.label)}: ${standingText[item.state]}${item.changed.length ? `: ${item.changed.slice(0, 5).map(code).join(', ')} changed` : ''}.`),
    ...planned.filter(covers).map(check => `Review and run ${line(check.label)}: ${code(check.display)}`),
    ...manual.filter(covers).map(check => `Verify by hand: ${line(check.label)}. ${line(check.reason)}`)
  ];
  const others = [...planned, ...manual].filter(check => !covers(check)).length;
  const passed = standings.filter(item => item.state === 'passed').length;
  const standing = !standings.length ? 'No check has run for this objective. Files that match the question do not show that anything works.'
    : `${passed} of ${standings.length} recorded ${standings.length === 1 ? 'check passes' : 'checks pass'} on the current files.${passed ? ' Read what they cover before you rely on them.' : ''}`;
  return [
    `# Handoff: ${line(question)}`, '',
    `**Project:** ${line(session.project.name)}  `, `**Revision:** ${revisionText(facts.revision)}  `, `**Prepared:** ${facts.preparedUtc}${facts.reason ? ` · ${line(facts.reason)}` : ''}`, '',
    '## Current question', '', line(question, 2000), '',
    '## What the saved evidence shows', '', standing, '',
    ...list((close.length ? close : findings).slice(0, 8).map(item => `${code(`${item.path}:${item.line}`)} ${line(item.reason)}`), 'No saved source matched the question.'), '',
    ...(facts.criteria?.length ? ['## Requirements', '', ...facts.criteria.map(item => `- ${line(item.text, 300)}: ${criterionText[item.state]}`), ''] : []),
    ...(facts.turns?.length ? ['## What coding agents did', '', ...facts.turns.slice(-4).flatMap(turn => agentWork(session, turn))] : []),
    '## Next checks', '', ...list(next, 'No check was planned for this question. Choose one that exercises it before you call the work complete.'),
    ...(others ? ['', `${others} other planned ${others === 1 ? 'check is' : 'checks are'} in the project view. ${others === 1 ? 'It does' : 'They do'} not name what this question is about.`] : []), '',
    '## Recorded checks', '', ...list(standings.map(item => `${line(item.label)}: ${standingText[item.state]}, observed ${item.observedUtc}`), 'No check has run.'), '',
    '## Decisions', '', ...list((session.decisions ?? []).map(item => `${line(item.text, 500)} _(${item.scope}, ${item.at})_`), 'No decision was recorded.'),
    ...(earlier.length ? ['', '## Earlier questions', '', ...earlier.slice(-8).map(item => `- ${line(item.question)} _(${item.observedUtc})_`)] : []),
    ...(investigation ? ['', `Investigated ${investigation.observedUtc}.`] : []),
    '', '---', '', 'Prepared from records saved on this computer. Nothing was run or sent to prepare it.', ''
  ].join('\n');
}

/** One project's part of a delivery report. */
export type DeliveryFacts = Readonly<{
  project: ProjectReference;
  observation?: ProjectObservation;
  objectives: readonly Readonly<{
    objective: string;
    updatedUtc: string;
    decisions: readonly string[]
  }>[];
  commits?: readonly Readonly<{
    hash: string;
    subject: string;
    committedUtc: string
  }>[];
  standings: readonly CheckStanding[];
}>;

/** A delivery report drawn only from the given projects. The caller passes the projects of one space and nothing else. */
export function deliveryDocument(title: string, period: Readonly<{
  fromUtc: string;
  toUtc: string
}>, projects: readonly DeliveryFacts[], preparedUtc: string): string {
  const sections = projects.flatMap(({ project, observation, objectives, commits, standings }) => [
    `## ${line(project.name)}`, '', `Last observed ${observation ? `${observation.observedUtc} at ${revisionText(observation)}` : 'never, so its source is not described here'}.`, '',
    '### Changes', '', ...(commits ? list(commits.slice(0, 50).map(item => `${code(item.hash.slice(0, 12))} ${line(item.subject)} (${item.committedUtc.slice(0, 10)})`), 'No commit in this period.') : ['Commits are unavailable: the project is not open, or has no Git history.']), '',
    '### Objectives', '', ...list(objectives.map(item => `${line(item.objective)} (updated ${item.updatedUtc.slice(0, 10)})${item.decisions.map(text => `\n  - Decision: ${line(text, 500)}`).join('')}`), 'No objective was updated in this period.'), '',
    '### Checks', '', ...list(standings.map(item => `${line(item.label)}: ${standingText[item.state]}, observed ${item.observedUtc}`), 'No check has run.'), '',
    '### Unresolved risks', '', ...list((observation?.risks ?? []).map(item => `${line(item.label)}${item.path ? ` (${code(item.path + (item.line ? ':' + item.line : ''))})` : ''}`), observation ? 'None on record at the last observation.' : 'Unknown: the project was never observed.'), ''
  ]);
  return [`# ${line(title)}`, '', `**Period:** ${period.fromUtc.slice(0, 10)} to ${period.toUtc.slice(0, 10)}  `, `**Prepared:** ${preparedUtc}  `, `**Projects:** ${projects.length}`, '', ...sections, '---', '',
    'Check results describe the files as they were observed. A check that is out of date, unknown or absent is not evidence of a working change.', ''].join('\n');
}

/** A release decision for one exact revision. */
export function readinessDocument(project: ProjectReference, revision: SourceRevision, indexIdentity: string, results: readonly RuleResult[], partial: boolean, preparedUtc: string): {
  decision: 'not-ready' | 'ready';
  markdown: string;
} {
  const obstacles = [
    ...(revision.commit ? [] : ['The source is not a committed revision, so no release can be tied to it.']),
    ...(revision.dirty ? ['The working tree has uncommitted changes. The release would not contain them.'] : []),
    ...(partial ? ['Part of the project was not read.'] : []),
    ...(results.length ? [] : ['No acceptance rule is defined, so there is nothing to meet.'])
  ];
  const failed = results.filter(item => item.state === 'failed'), absent = results.filter(item => item.state === 'missing');
  const decision = obstacles.length || failed.length || absent.length ? 'not-ready' : 'ready';
  const describe = (items: readonly RuleResult[]) => items.map(item => `**${line(item.rule.name)}**: ${line(item.reason)}`);
  return {
    decision, markdown: [
      `# Release decision: ${decision === 'ready' ? 'ready' : 'not ready'}`, '', `**Project:** ${line(project.name)}  `, `**Evaluated revision:** ${revisionText(revision)}  `, `**Source snapshot:** ${code(indexIdentity)}  `, `**Prepared:** ${preparedUtc}`, '',
      ...(obstacles.length ? ['## Obstacles', '', ...list(obstacles, ''), ''] : []),
      '## Criteria not met', '', ...list(describe(failed), 'None.'), '', '## Missing evidence', '', ...list(describe(absent), 'None.'), '', '## Criteria met', '', ...list(describe(results.filter(item => item.state === 'met')), 'None.'), '',
      '---', '', 'This decision covers the named revision only. Moesis prepared it from saved evidence; it released nothing.', ''
    ].join('\n')
  };
}

/** What a pull request draft may claim. */
export type PullRequestFacts = Readonly<{
  project: ProjectReference;
  base: string;
  revision: SourceRevision;
  files: readonly Readonly<{
    path: string;
    status: string;
    added?: number;
    removed?: number
  }>[];
  coverage: readonly ComponentCoverage[];
  standings: readonly CheckStanding[];
  external: readonly ExternalStanding[];
  decisions: readonly string[];
  objective?: string;
}>;

/**
 * Draft a pull request description from the difference and the checks on record. Each component states what supports
 * it: a current pass, a run that no longer applies, or nothing. The draft is text for the developer; nothing is published.
 */
export function pullRequestDocument(facts: PullRequestFacts): {
  markdown: string;
  untested: string[]
} {
  const total = facts.files.reduce((sum, file) => ({ added: sum.added + (file.added ?? 0), removed: sum.removed + (file.removed ?? 0) }), { added: 0, removed: 0 });
  const byKey = new Map(facts.standings.map(item => [item.key, item]));
  const untested: string[] = [];
  const components = facts.coverage.map(component => {
    const behaviour = component.changed.filter(path => !supportingPath(path));
    const passed = component.checks.filter(check => check.covers === 'files' && byKey.get(check.key)?.state === 'passed');
    const other = component.checks.filter(check => check.covers === 'files' && byKey.has(check.key) && byKey.get(check.key)!.state !== 'passed');
    const support = passed.length ? `checked by ${passed.map(check => line(check.label)).join(', ')}`
      : other.length ? `**untested now**: ${other.map(check => `${line(check.label)}: ${standingText[byKey.get(check.key)!.state]}`).join(', ')}`
        : component.covered ? `**untested**: ${component.checks.filter(check => check.covers === 'files').map(check => line(check.label)).join(', ')} never ran`
          : '**untested**: no runnable check reaches it';
    if (behaviour.length && !passed.length)
      untested.push(component.module);
    const summary = behaviour.length ? `${behaviour.slice(0, 6).map(code).join(', ')}${behaviour.length > 6 ? ` and ${behaviour.length - 6} more` : ''}; ${support}` : 'tests or documentation only';
    return `**${line(component.module)}**: ${summary}.`;
  });
  const external = facts.external.filter(item => item.standing === 'current');
  return {
    untested, markdown: [
      ...(facts.objective ? [line(facts.objective, 600), ''] : []),
      '## Changes', '', `${facts.files.length} ${facts.files.length === 1 ? 'file' : 'files'} against ${code(facts.base)} (+${total.added} −${total.removed}).`, '', ...list(components, 'No changed component.'), '',
      ...(facts.decisions.length ? ['## Decisions', '', ...facts.decisions.map(text => `- ${line(text, 500)}`), ''] : []),
      '## Checks', '', `Observed at ${revisionText(facts.revision)}.`, '', ...list([...facts.standings.map(item => `${line(item.label)}: ${standingText[item.state]} (${item.observedUtc})`), ...external.map(item => `${line(item.name)} (CI): ${item.outcome === 'unknown' ? 'no conclusion' : item.outcome} for this commit`)], 'No check has run.'), '',
      '## Not verified', '', ...list(untested.map(module => `${line(module)} has no passing check for these changes.`), 'Every changed component has a passing check.'), ''
    ].join('\n')
  };
}

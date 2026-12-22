import { architectureDrift, architectureSnapshot, boundaryViolations } from './architecture-watch.js';
import type { ArchitectureSnapshot, BoundaryViolation } from './architecture-watch.js';
import type { AcceptanceRule, ExternalCheck, ProjectEngineering, ProjectObservation, ProjectRisk } from './engineering-store.js';
import { packageManifests, versionAgreement } from './package-manifests.js';
import type { VersionAgreement } from './package-manifests.js';
import { projectCheckPlan } from './project-checks.js';
import type { ProjectCheckRecipe, ProjectUnsupportedCheck } from './project-checks.js';
import { investigateProject, projectTestPath } from './project-intelligence.js';
import type { ProjectChange, ProjectFinding, ProjectIndex } from './project-intelligence.js';
import { projectArea } from './project-map.js';
import { decidingRun } from './project-sessions.js';
import type { ProjectEvidence, ProjectEvidenceState, ProjectReference, ProjectSession } from './project-sessions.js';

/** One retained run with the objective that approved it and whether it still applies to the saved files. */
export type RetainedRun = ProjectEvidence & Readonly<{
  applicability: ProjectEvidenceState;
  sessionId: string;
  objective: string;
}>;

/** The exact source state a record describes. Without a commit, nothing can be tied to a revision. */
export type SourceRevision = Readonly<{
  commit?: string;
  branch?: string;
  dirty?: boolean;
}>;

/** A check's present standing across every objective of a project. */
export type CheckStanding = Readonly<{
  id: string;
  key: string;
  label: string;
  state: 'failed' | 'passed' | 'running' | 'stale' | 'unavailable' | 'unknown';
  sessionId: string;
  evidenceId: string;
  observedUtc: string;
  changed: readonly string[];
}>;

/** Name a check by what it runs, so a rule survives an edit of its arguments and a new recipe identity. */
export const checkKey = (check: ProjectCheckRecipe): string => `${check.manifest}#${check.script}${check.testPath ? `:${check.testPath}` : ''}`;

const finished = (run: ProjectEvidence) => run.finishedUtc ?? run.startedUtc;

/** The standing of every check that ever ran in a project, newest run first. A pass counts only for the current files. */
export function checkStandings(runs: readonly RetainedRun[]): CheckStanding[] {
  const ordered = [...runs].sort((left, right) => left.startedUtc.localeCompare(right.startedUtc));
  const groups = new Map<string, RetainedRun[]>();
  for (const run of ordered)
    groups.set(checkKey(run.check), [...groups.get(checkKey(run.check)) ?? [], run]);
  return [...groups].map(([key, group]) => {
    const run = decidingRun(group, group.at(-1)!.check.id)!;
    const state = run.outcome === 'running' || run.outcome === 'unknown' ? run.outcome : run.applicability.state === 'current' ? run.outcome : run.applicability.state;
    return { id: run.check.id, key, label: run.check.label, state, sessionId: run.sessionId, evidenceId: run.id, observedUtc: finished(run), changed: run.applicability.changed };
  }).sort((left, right) => right.observedUtc.localeCompare(left.observedUtc));
}

/** A period by start and end, the end excluded. */
export type RecordPeriod = Readonly<{
  fromUtc: string;
  toUtc: string;
}>;

/** Check outcomes within one period. Rates always come with the counts behind them. */
export type CheckPeriod = Readonly<{
  period: RecordPeriod;
  runs: number;
  passed: number;
  failed: number;
  /** Interrupted runs and runs still in progress. They never enter a rate. */
  unsettled: number;
  /** Failed runs among those that passed or failed; undefined when there were none. */
  failureRate?: number;
  medianDurationMs?: number;
  source: readonly {
    evidenceId: string;
    sessionId: string;
    label: string;
    outcome: ProjectEvidence['outcome'];
    observedUtc: string;
    durationMs?: number;
  }[];
}>;

function periodOf(runs: readonly RetainedRun[], period: RecordPeriod): CheckPeriod {
  const within = runs.filter(run => run.startedUtc >= period.fromUtc && run.startedUtc < period.toUtc).sort((left, right) => right.startedUtc.localeCompare(left.startedUtc));
  const settled = within.filter(run => run.outcome === 'passed' || run.outcome === 'failed');
  const failed = settled.filter(run => run.outcome === 'failed').length;
  const durations = settled.flatMap(run => run.durationMs === undefined ? [] : [run.durationMs]).sort((left, right) => left - right);
  const middle = durations.length >> 1;
  return {
    period, runs: within.length, passed: settled.length - failed, failed, unsettled: within.length - settled.length,
    ...(settled.length ? { failureRate: failed / settled.length } : {}),
    ...(durations.length ? { medianDurationMs: durations.length % 2 ? durations[middle] : Math.round((durations[middle - 1] + durations[middle]) / 2) } : {}),
    source: within.map(run => ({ evidenceId: run.id, sessionId: run.sessionId, label: run.check.label, outcome: run.outcome, observedUtc: finished(run), ...(run.durationMs === undefined ? {} : { durationMs: run.durationMs }) }))
  };
}

/** Compare check failures and duration over two periods, for all checks and for each one, down to the runs behind each figure. */
export function compareCheckPeriods(runs: readonly RetainedRun[], earlier: RecordPeriod, later: RecordPeriod) {
  for (const period of [earlier, later])
    if (!Number.isFinite(Date.parse(period.fromUtc)) || !Number.isFinite(Date.parse(period.toUtc)) || period.fromUtc >= period.toUtc)
      throw new Error('Choose a period that starts before it ends.');
  const keys = new Map(runs.map(run => [checkKey(run.check), run.check.label]));
  return {
    earlier: periodOf(runs, earlier), later: periodOf(runs, later),
    checks: [...keys].map(([key, label]) => {
      const own = runs.filter(run => checkKey(run.check) === key);
      return { key, label, earlier: periodOf(own, earlier), later: periodOf(own, later) };
    }).filter(item => item.earlier.runs + item.later.runs).sort((left, right) => right.later.failed - left.later.failed || right.later.runs - left.later.runs)
  };
}

/** Whether a recorded finding still describes the saved file. `unknown` means the project's files were not read. */
export type FindingStanding = 'changed' | 'current' | 'moved' | 'removed' | 'unknown';

/** Compare one recorded finding with the saved source: the same line, the same text elsewhere, or no longer there. */
export function findingStanding(index: ProjectIndex, finding: ProjectFinding): FindingStanding {
  const source = index.sources.get(finding.path);
  if (!source)
    return 'removed';
  if (!finding.excerpt)
    return 'current';
  const lines = source.text.split('\n').map(line => line.trim().slice(0, 200));
  return lines[finding.line - 1] === finding.excerpt ? 'current' : lines.includes(finding.excerpt) ? 'moved' : 'changed';
}

/** An earlier investigation that matches a search, with the conclusions later edits invalidated. */
export type HistoryMatch = Readonly<{
  sessionId: string;
  objective: string;
  question: string;
  observedUtc: string;
  matchedBy: 'component' | 'objective';
  sameIndex: boolean;
  findings: readonly (ProjectFinding & {
    standing: FindingStanding
  })[];
  /** Recorded dependencies on a finding that the project no longer has. */
  endedDependencies: readonly string[];
  invalidated: number;
}>;

/**
 * Find earlier investigations by objective text or by component path, newest first. Without an index the records are
 * still found, and their conclusions are unknown instead of current.
 */
export function searchInvestigations(index: ProjectIndex | undefined, sessions: readonly ProjectSession[], query: string, limit = 30): HistoryMatch[] {
  const wanted = query.trim().toLowerCase();
  if (!wanted)
    return [];
  const words = wanted.split(/\s+/);
  return sessions.flatMap(session => session.investigations.map(item => ({ session, item }))).flatMap(({ session, item }): HistoryMatch[] => {
    const text = `${session.objective}\n${item.question}`.toLowerCase();
    const component = [...item.report.findings.map(finding => finding.path), ...item.report.impact.map(edge => edge.path), ...(item.focus ? [item.focus] : [])].some(path => path.toLowerCase().includes(wanted));
    const objective = words.every(word => text.includes(word));
    if (!component && !objective)
      return [];
    const findings = item.report.findings.map(finding => ({ ...finding, standing: index ? findingStanding(index, finding) : 'unknown' as const }));
    const endedDependencies = !index ? [] : item.report.impact.filter(edge => !(index.incoming.get(edge.via) ?? []).some(current => current.source === edge.path)).map(edge => `${edge.path} → ${edge.via}`);
    return [{
      sessionId: session.id, objective: session.objective, question: item.question, observedUtc: item.observedUtc, matchedBy: objective ? 'objective' : 'component',
      sameIndex: item.indexIdentity === index?.identity, findings, endedDependencies,
      invalidated: findings.filter(finding => finding.standing === 'changed' || finding.standing === 'removed').length + endedDependencies.length
    }];
  }).sort((left, right) => right.observedUtc.localeCompare(left.observedUtc)).slice(0, limit);
}

/** One changed component with the checks that can run for it. */
export type ComponentCoverage = Readonly<{
  module: string;
  changed: readonly string[];
  checks: readonly (ProjectCheckRecipe & {
    key: string;
    standing?: CheckStanding['state']
  })[];
  unsupported: readonly ProjectUnsupportedCheck[];
  covered: boolean;
}>;

/**
 * Map every changed component to the checks that can run for it. A component counts as covered only by a check that
 * reaches one of its changed files; a whole-project build is listed but is not coverage of a component by itself.
 */
export function verificationPlan(index: ProjectIndex, changes: readonly ProjectChange[], standings: readonly CheckStanding[]): ComponentCoverage[] {
  const modules = new Map<string, ProjectChange[]>();
  for (const change of changes)
    modules.set(projectArea(change.path), [...modules.get(projectArea(change.path)) ?? [], change]);
  const known = new Map(standings.map(item => [item.key, item.state]));
  return [...modules].map(([module, own]) => {
    const plan = projectCheckPlan(index, investigateProject(index, '', own));
    const checks = plan.recipes.map(recipe => ({ ...recipe, key: checkKey(recipe), ...(known.has(checkKey(recipe)) ? { standing: known.get(checkKey(recipe)) } : {}) }));
    return { module, changed: own.map(change => change.path), checks, unsupported: plan.unsupported, covered: checks.some(check => check.covers === 'files') };
  }).sort((left, right) => Number(left.covered) - Number(right.covered) || left.module.localeCompare(right.module));
}

/** How one continuous integration result applies to the source now. */
export type ExternalStanding = ExternalCheck & Readonly<{
  standing: 'current' | 'other-commit' | 'uncommitted-changes';
}>;

/** Tie each imported result to its own commit. A result for an earlier commit, or with edits on top, approves nothing. */
export function externalStandings(external: readonly ExternalCheck[], revision: SourceRevision): ExternalStanding[] {
  return [...external].sort((left, right) => right.finishedUtc.localeCompare(left.finishedUtc)).map(item => ({
    ...item, standing: !revision.commit || item.commit !== revision.commit ? 'other-commit' : revision.dirty ? 'uncommitted-changes' : 'current'
  }));
}

/**
 * Read results exported from a continuous integration service: an array or one object, as `gh run list --json` writes
 * it, as GitLab's pipelines API answers, or with the plain fields id, name, commit, outcome and finishedUtc. Each entry
 * must name a full commit. An entry without a conclusion stays unknown.
 */
export function parseExternalChecks(text: string, importedUtc: string): ExternalCheck[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('The file is not JSON. Export the runs as JSON, for example with gh run list --json databaseId,workflowName,headSha,conclusion,updatedAt,url.');
  }
  const entries = (Array.isArray(value) ? value : [value]) as Record<string, unknown>[];
  if (!entries.length || entries.length > 500)
    throw new Error('The file holds no results, or more than 500.');
  const pick = (entry: Record<string, unknown>, ...names: string[]) => names.map(name => entry?.[name]).find(item => typeof item === 'string' && item || typeof item === 'number');
  return entries.map((entry, position) => {
    const id = pick(entry, 'databaseId', 'id'), commit = String(pick(entry, 'headSha', 'head_sha', 'sha', 'commit') ?? '').toLowerCase();
    const finishedUtc = String(pick(entry, 'finishedUtc', 'updatedAt', 'updated_at', 'completedAt') ?? ''), url = pick(entry, 'url', 'html_url', 'web_url');
    const outcome = String(pick(entry, 'conclusion', 'outcome', 'status') ?? '').toLowerCase();
    if (id === undefined || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(commit) || !Number.isFinite(Date.parse(finishedUtc)))
      throw new Error(`Result ${position + 1} needs an id, a full commit and a finish time.`);
    return {
      id: String(id).slice(0, 100), name: String(pick(entry, 'workflowName', 'name', 'ref') ?? 'CI').slice(0, 200), commit, finishedUtc: new Date(finishedUtc).toISOString(), importedUtc,
      outcome: ['success', 'passed', 'pass'].includes(outcome) ? 'passed' : ['failure', 'failed', 'fail', 'timed_out', 'cancelled', 'canceled', 'startup_failure', 'action_required'].includes(outcome) ? 'failed' : 'unknown',
      ...(typeof url === 'string' && /^https:\/\//.test(url) ? { url: url.slice(0, 500) } : {})
    };
  });
}

/** Add imported results to those already kept. The same run imported again replaces its earlier report and is never counted twice. */
export function mergeExternalChecks(current: readonly ExternalCheck[], imported: readonly ExternalCheck[]): ExternalCheck[] {
  const kept = new Map(current.map(item => [`${item.id}\n${item.name}`, item]));
  for (const item of imported) {
    const earlier = kept.get(`${item.id}\n${item.name}`);
    if (!earlier || item.finishedUtc >= earlier.finishedUtc)
      kept.set(`${item.id}\n${item.name}`, item);
  }
  return [...kept.values()].sort((left, right) => left.finishedUtc.localeCompare(right.finishedUtc));
}

/** The result of one acceptance rule against the evidence of this exact source. */
export type RuleResult = Readonly<{
  rule: AcceptanceRule;
  state: 'failed' | 'met' | 'missing';
  reason: string;
  sessionId?: string;
}>;

/** Everything a rule may consult. Absent facts are missing evidence, never a pass. */
export type RuleFacts = Readonly<{
  standings: readonly CheckStanding[];
  external: readonly ExternalStanding[];
  violations: readonly BoundaryViolation[];
  boundaries: number;
  drift?: ProjectObservation['drift'];
  partial: boolean;
}>;

/** Evaluate acceptance rules. A rule without applicable evidence is missing, and missing is never met. */
export function evaluateRules(rules: readonly AcceptanceRule[], facts: RuleFacts): RuleResult[] {
  return rules.map((rule): RuleResult => {
    if (rule.kind === 'check') {
      const standing = facts.standings.find(item => item.key === rule.target);
      if (!standing)
        return { rule, state: 'missing', reason: 'The check never ran in this project.' };
      const state = standing.state === 'passed' ? 'met' : standing.state === 'failed' ? 'failed' : 'missing';
      const reason = { passed: 'Passed on the current files.', failed: 'Failed on the current files.', stale: 'Passed or failed before the files changed. Run it again.', running: 'Still running.', unknown: 'The last run was interrupted. Its outcome is unknown.', unavailable: 'The saved files could not be compared with its inputs.' }[standing.state];
      return { rule, state, reason, sessionId: standing.sessionId };
    }
    if (rule.kind === 'ci') {
      const own = facts.external.filter(item => item.name === rule.target);
      const result = own.find(item => item.standing === 'current');
      return !result ? { rule, state: 'missing', reason: own.length ? own[0].standing === 'uncommitted-changes' ? 'The result covers this commit without the edits made since.' : 'Only results for other commits are on record.' : 'No result was imported.' }
        : result.outcome === 'passed' ? { rule, state: 'met', reason: 'Passed for this commit.' }
          : { rule, state: result.outcome === 'failed' ? 'failed' : 'missing', reason: result.outcome === 'failed' ? 'Failed for this commit.' : 'The service reported no conclusion for this commit.' };
    }
    if (rule.kind === 'boundaries')
      return !facts.boundaries ? { rule, state: 'missing', reason: 'No module boundary is defined.' }
        : facts.violations.length ? { rule, state: 'failed', reason: `${facts.violations.length} ${facts.violations.length === 1 ? 'dependency crosses' : 'dependencies cross'} a boundary, first at ${facts.violations[0].source}:${facts.violations[0].line}.` }
          : facts.partial ? { rule, state: 'missing', reason: 'Part of the project was not read, so a crossing could be unseen.' } : { rule, state: 'met', reason: 'No dependency crosses a boundary.' };
    return !facts.drift ? { rule, state: 'missing', reason: 'No architecture baseline was saved.' }
      : facts.drift.added ? { rule, state: 'failed', reason: `${facts.drift.added} ${facts.drift.added === 1 ? 'dependency was' : 'dependencies were'} added since ${facts.drift.baseline}.` }
        : facts.partial ? { rule, state: 'missing', reason: 'Part of the project was not read, so a new dependency could be unseen.' } : { rule, state: 'met', reason: `No dependency was added since ${facts.drift.baseline}.` };
  });
}

/** The conditions of a project that need attention, each tied to the objective or source line behind it. */
export function projectRisks(standings: readonly CheckStanding[], violations: readonly BoundaryViolation[], drift: ProjectObservation['drift']): ProjectRisk[] {
  const risks: ProjectRisk[] = [];
  for (const item of standings) {
    if (item.state === 'failed')
      risks.push({ kind: 'failed', label: `${item.label} failed`, sessionId: item.sessionId });
    else if (item.state === 'unknown')
      risks.push({ kind: 'unknown', label: `${item.label} has no known outcome`, sessionId: item.sessionId });
    else if (item.state === 'stale')
      risks.push({ kind: 'stale', label: `${item.label} is out of date`, sessionId: item.sessionId, path: item.changed[0] });
  }
  for (const item of violations.slice(0, 20))
    risks.push({ kind: 'boundary', label: `${item.boundary}: ${item.source} uses ${item.target}`, path: item.source, line: item.line });
  for (const change of drift?.changes.filter(item => item.newBetweenModules).slice(0, 10) ?? [])
    risks.push({ kind: 'drift', label: `${change.sourceModule} now depends on ${change.targetModule}`, path: change.source, line: change.line });
  return risks.slice(0, 60);
}

/** Observe an open project: its revision, packages, drift from the chosen baseline, boundary crossings and risks. */
export function observeProject(index: ProjectIndex, records: ProjectEngineering, revision: SourceRevision, standings: readonly CheckStanding[],
  baseline: Readonly<{
    id: string;
    name: string;
    snapshot: ArchitectureSnapshot
  }> | undefined, observedUtc: string): ProjectObservation {
  const snapshot = architectureSnapshot(index);
  const compared = baseline && architectureDrift(baseline.snapshot, snapshot);
  const drift = compared && baseline && { baselineId: baseline.id, baseline: baseline.name, added: compared.addedTotal, removed: compared.removedTotal, changes: compared.added.slice(0, 20) };
  const violations = boundaryViolations(records.boundaries, snapshot, baseline?.snapshot);
  return {
    observedUtc, indexIdentity: index.identity, ...revision, files: index.paths.size, sources: index.sources.size, relationships: index.relationships, partial: index.partial,
    manifests: packageManifests(index), ...(drift ? { drift } : {}), violations: violations.slice(0, 100), risks: projectRisks(standings, violations, drift)
  };
}

/** A package one project declares and another project provides. */
export type CrossProjectDependency = Readonly<{
  consumer: ProjectReference;
  consumerManifest: string;
  consumerPackage: string;
  consumerCommit?: string;
  consumerObservedUtc: string;
  requirement: string;
  provider: ProjectReference;
  providerPackage: string;
  providerManifest: string;
  providerVersion?: string;
  providerCommit?: string;
  agreement: VersionAgreement;
}>;

/** Resolve dependencies between projects by the package names their saved manifests declare. Only observed projects take part. */
export function crossProjectDependencies(projects: readonly Readonly<{
  project: ProjectReference;
  observation?: ProjectObservation
}>[]): CrossProjectDependency[] {
  const provided = projects.flatMap(({ project, observation }) => (observation?.manifests ?? []).filter(manifest => manifest.name).map(manifest => ({ project, observation: observation!, manifest })));
  return projects.flatMap(({ project: consumer, observation }) => (observation?.manifests ?? []).flatMap(manifest => Object.entries(manifest.dependencies).flatMap(([name, requirement]) =>
    provided.filter(item => item.project.identity !== consumer.identity && item.manifest.ecosystem === manifest.ecosystem && item.manifest.name === name).map(item => ({
      consumer, consumerManifest: manifest.path, consumerPackage: manifest.name || manifest.path, ...(observation!.commit ? { consumerCommit: observation!.commit } : {}), consumerObservedUtc: observation!.observedUtc,
      requirement, provider: item.project, providerPackage: name, providerManifest: item.manifest.path, ...(item.manifest.version ? { providerVersion: item.manifest.version } : {}),
      ...(item.observation.commit ? { providerCommit: item.observation.commit } : {}), agreement: versionAgreement(requirement, item.manifest.version)
    }))))).sort((left, right) => left.providerPackage.localeCompare(right.providerPackage) || left.consumer.name.localeCompare(right.consumer.name));
}

/** The saved lines that use a package by its bare name, for a dependency that resolves to another project. */
export function packageUses(index: ProjectIndex, name: string, limit = 20): {
  path: string;
  line: number;
  text: string
}[] {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const use = new RegExp(`(?:from|import|require\\s*\\()\\s*['"]${escaped}(?:/[^'"]*)?['"]|^\\s*(?:use|extern crate)\\s+${escaped.replaceAll('-', '_')}\\b|^\\s*(?:from|import)\\s+${escaped.replaceAll('-', '_')}\\b|^\\s*(?:\\w+\\s+)?"${escaped}(?:/[^"]*)?"\\s*$`);
  const found: {
    path: string;
    line: number;
    text: string
  }[] = [];
  for (const source of index.sources.values()) {
    if (!/\.(?:[cm]?[jt]sx?|svelte|vue|astro|rs|py|go)$/i.test(source.path) || !source.text.includes(name) && !source.text.includes(name.replaceAll('-', '_')))
      continue;
    for (const [position, text] of source.text.split('\n').entries()) {
      if (text.length < 4096 && use.test(text))
        found.push({ path: source.path, line: position + 1, text: text.trim().slice(0, 200) });
      if (found.length === limit)
        return found;
    }
  }
  return found;
}

/** Folders in which coding agents keep their own settings. An agent may write there when it is allowed something. */
const agentSettings = /^\.(?:agents|claude|codex|gemini|qwen)\//;

/** Whether a change touches only tests, documentation or settings of an agent, which a summary reports separately from behaviour. */
export const supportingPath = (path: string): boolean => projectTestPath(path) || agentSettings.test(path) || /\.(?:md|mdx|rst|txt)$/i.test(path);

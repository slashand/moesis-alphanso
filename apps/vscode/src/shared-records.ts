import { checkKey, crossProjectDependencies, projectArea, projectReview } from '@moesis/alphanso/project-workspace';
import type { ProjectIndex, ProjectObservation, ProjectReference, ProjectSession, RetainedRun, SourceRevision } from '@moesis/alphanso/project-workspace';
import type { SharedKind } from './workspace-client.js';

/** Content ready to be shown to the developer and, unchanged, to be shared. */
export type SharedContent = {
  kind: SharedKind;
  title: string;
  body: Record<string, unknown>;
  /** The same key always names the same record, so sharing again after a lost answer adds nothing. */
  key?: string
};

/** The operating system as people name it. */
export const platform = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' }[process.platform as string] ?? process.platform;

/** Shortens text without leaving half of a character at the cut, which the service could not store. */
export const cut = (value: string, limit: number) => value.length > limit ? value.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…' : value;

/**
 * The source state a result covers: the commit, when every saved file is committed and the checked files are the same as
 * when it ran; otherwise the digest of the files that were checked. A digest never stands for a commit.
 */
export function coveredSource(run: RetainedRun, revision: SourceRevision): string {
  return revision.commit && !revision.dirty && run.applicability.state === 'current' ? revision.commit : run.inputs.identity;
}

/** The commit every record about a whole revision needs. Uncommitted work has none, and is refused. */
export function wholeCommit(revision: SourceRevision): string {
  if (!revision.commit)
    throw new Error('This folder has no commit, so there is no revision to name.');
  if (revision.dirty)
    throw new Error('Commit your changes first. What is shared must name the exact revision it describes.');
  return revision.commit;
}

/** The name under which a check counts in a workspace: the one the developer gave it, or what it runs. */
export function checkName(run: RetainedRun['check'], names: Record<string, string>): string {
  const key = checkKey(run);
  return cut(names[key] ?? key, 120);
}

/** The latest settled run of every check, newest first. */
function latestRuns(runs: readonly RetainedRun[]): RetainedRun[] {
  const latest = new Map<string, RetainedRun>();
  for (const run of [...runs].sort((left, right) => left.startedUtc.localeCompare(right.startedUtc)))
    latest.set(checkKey(run.check), run);
  return [...latest.values()].reverse();
}

/** An objective with its decisions, what remains and dated evidence. File contents and check output stay here. */
export function objectiveContent(session: ProjectSession, sessions: readonly ProjectSession[], index: ProjectIndex, runs: readonly RetainedRun[], revision: SourceRevision, names: Record<string, string>): SharedContent {
  const own = runs.filter(run => run.sessionId === session.id);
  const review = projectReview(session, sessions, index, own, false);
  return {
    kind: 'objective', title: cut(session.objective, 200), key: `objective-${session.id}`,
    body: {
      objective: cut(session.investigations[0]?.question ?? session.objective, 8000), decisions: review.decisions.slice(0, 50).map(item => item.text),
      pending: [...review.checks.filter(item => item.state !== 'passed').map(item => cut(`${item.label}: ${item.state === 'missing' ? 'not run yet' : item.state}`, 500)), cut(review.action, 500)].slice(0, 100),
      evidence: latestRuns(own).slice(0, 100).map(run => ({
        check: checkName(run.check, names), outcome: run.applicability.state === 'stale' ? 'out of date' : run.outcome,
        commit: run.applicability.state === 'current' && revision.commit && !revision.dirty ? revision.commit : null, at: run.finishedUtc ?? run.startedUtc
      }))
    }
  };
}

/** One check result with the source it covers. */
export function resultContent(run: RetainedRun, revision: SourceRevision, names: Record<string, string>): SharedContent {
  if (run.outcome === 'running')
    throw new Error('That check is still running.');
  const outcome = run.outcome === 'unknown' ? 'error' : run.outcome;
  return {
    kind: 'evidence', title: cut(`${run.check.label}: ${outcome === 'error' ? 'no known outcome' : outcome}`, 200), key: `result-${run.id}`,
    body: {
      check: checkName(run.check, names), outcome, commit: coveredSource(run, revision), at: run.finishedUtc ?? run.startedUtc, milliseconds: run.durationMs ?? null,
      environment: cut(run.environment?.name ?? platform, 120),
      detail: cut(`${run.check.display}\n${run.exitCode === undefined || run.exitCode === null ? 'No exit code' : `Exit code ${run.exitCode}`}, ${run.inputs.files} input files.${run.applicability.state === 'stale' ? '\nThe checked files changed since.' : ''}${run.note ? '\n' + run.note : ''}`, 8000)
    }
  };
}

/** A saved decision, for this project or for the whole workspace. */
export function decisionContent(session: ProjectSession, decisionId: string, reason: string, scope: string): SharedContent {
  const decision = session.decisions?.find(item => item.id === decisionId);
  if (!decision)
    throw new Error('That decision is no longer saved here.');
  return { kind: 'decision', title: cut(decision.text.replace(/\s+/g, ' '), 200), key: `decision-${decision.id}`, body: { statement: decision.text, reason: reason.trim(), scope } };
}

/** Modules and the dependencies between them, never a file name. `owners` names the team responsible for a module. */
export function architectureContent(index: ProjectIndex, revision: SourceRevision, name: string, owners: Record<string, string>, externals: readonly {
  from: string;
  project: string;
  to: string
}[]): SharedContent {
  const commit = wholeCommit(revision);
  const modules = moduleSizes(index);
  const edges = new Map<string, [string, string]>();
  for (const edge of [...index.outgoing.values()].flat()) {
    const pair: [string, string] = [projectArea(edge.source), projectArea(edge.target)];
    if (pair[0] !== pair[1])
      edges.set(pair.join('\n'), pair);
  }
  if (modules.length > 1000 || edges.size > 5000)
    throw new Error('This project has more modules than a shared baseline can hold.');
  const known = new Set(modules.map(item => item.name));
  return {
    kind: 'architecture', title: cut(`Architecture of ${name}`, 200), body: {
      commit, modules: modules.map(item => ({ ...item, team: owners[item.name] ?? null })), edges: [...edges.values()].sort((left, right) => left.join().localeCompare(right.join())), externals: externals.filter(item => known.has(item.from))
    }
  };
}

/** The modules of a project with their file counts. */
export function moduleSizes(index: ProjectIndex): {
  name: string;
  files: number
}[] {
  const sizes = new Map<string, number>();
  for (const path of index.paths)
    sizes.set(cut(projectArea(path), 200), (sizes.get(cut(projectArea(path), 200)) ?? 0) + 1);
  return [...sizes].map(([name, files]) => ({ name, files })).sort((left, right) => left.name.localeCompare(right.name));
}

/** Dependencies on another local project that is linked to the same workspace, by its id there. */
export function externalModules(project: ProjectReference, observed: readonly Readonly<{
  project: ProjectReference;
  observation?: ProjectObservation
}>[], linked: (identity: string) => string | undefined) {
  return crossProjectDependencies(observed).filter(item => item.consumer.identity === project.identity).flatMap(item => {
    const target = linked(item.provider.identity);
    return target ? [{ from: projectArea(item.consumerManifest), project: target, to: projectArea(item.providerManifest) }] : [];
  });
}

/** A report on one pull request: the summary, the results for exactly this commit and what they leave open. */
export function reportContent(facts: {
  number?: number;
  base: string;
  markdown: string;
  untested: readonly string[]
}, runs: readonly RetainedRun[], revision: SourceRevision, names: Record<string, string>): SharedContent {
  const commit = wholeCommit(revision);
  return {
    kind: 'report', title: cut(facts.number ? `Pull request ${facts.number}` : `Changes against ${facts.base}`, 200), key: facts.number ? `pr-${facts.number}` : `changes-${commit}`,
    body: {
      number: facts.number ?? null, base: facts.base, commit, summary: cut(facts.markdown, 8000),
      checks: latestRuns(runs).filter(run => run.applicability.state === 'current' && run.outcome !== 'running').slice(0, 100).map(run => ({ check: checkName(run.check, names), outcome: run.outcome === 'unknown' ? 'error' : run.outcome, commit, at: run.finishedUtc ?? run.startedUtc })),
      gaps: facts.untested.slice(0, 100).map(module => cut(`${module} has no passing check for these changes.`, 500))
    }
  };
}

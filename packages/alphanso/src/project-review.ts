import { releaseEvidence } from './release-evidence.js';
import { versionRequest } from './version-comparison.js';
import { projectTestPath } from './project-intelligence.js';
import type { ProjectIndex } from './project-intelligence.js';
import { decidingRun } from './project-sessions.js';
import type { ProjectEvidence, ProjectEvidenceState, ProjectSession } from './project-sessions.js';

/**
 * A decision someone chose to share with this project: from a related project, or from the developer's workspace. The
 * host confirms each one when it is used, and `revision` says which version that was.
 */
export type GuidanceNote = Readonly<{
  text: string;
  source: string;
  revision: number
}>;

const maximumGuidance = 8;

type Run = ProjectEvidence & {
  applicability: ProjectEvidenceState
};

/**
 * A scoped, deterministic second reading of the recorded investigation. Never starts a check. `guidance` is kept apart
 * from the developer's own decisions, and every line names its source and version.
 */
export function projectReview(session: ProjectSession, history: readonly ProjectSession[], index: ProjectIndex | undefined,
  evidence: readonly Run[], dirty: boolean, unreadable = 0, guidance: readonly GuidanceNote[] = []) {
  const investigation = session.investigations.at(-1);
  const report = investigation?.report;
  const sameProject = [session, ...history.filter(item => item.id !== session.id && item.project.identity === session.project.identity)];
  const decisions = sameProject.flatMap(item => (item.decisions ?? []).filter(note =>
    note.scope === 'project' || item.id === session.id).map(note => ({
      ...note, origin: item.id, revision: item.revision, objective: item.objective
    }))).sort((a, b) => b.at.localeCompare(a.at));
  const planned = investigation?.checks.recipes ?? [];
  const last = new Map(evidence.map(run => [run.check.id, decidingRun(evidence, run.check.id)!]));
  const current = !!index && !dirty && index.identity === investigation?.indexIdentity;
  const checks = planned.map(recipe => {
    const run = last.get(recipe.id);
    const state = !run ? 'missing' : run.outcome === 'running' || run.outcome === 'unknown' ? run.outcome
      : dirty ? 'unsaved' : run.applicability.state !== 'current' ? run.applicability.state : run.outcome;
    return { id: recipe.id, label: recipe.label, state, changed: run?.applicability.changed ?? [] };
  });
  const blocked = [...last.values()].find(run => run.outcome === 'running' || run.outcome === 'unknown');
  const failed = checks.find(item => item.state === 'failed');
  const repeat = checks.find(item => item.state === 'stale' || item.state === 'unavailable');

  const passed = checks.filter(item => item.state === 'passed').length;
  const candidates = [...new Set((report?.findings ?? []).map(item => item.path)
    .filter(path => !projectTestPath(path) && !/\.(md|txt|rst|mdx)$/i.test(path)))].slice(0, 5);
  const focus = investigation?.focus;
  const roots = focus ? [focus] : candidates;
  const paths = new Set(roots);
  const related = sameProject.slice(1).flatMap(item => {
    const prior = item.investigations.at(-1);
    if (!prior)
      return [];
    const overlap = (prior.focus ? [prior.focus] : prior.report.findings.map(entry => entry.path)).filter(path => paths.has(path));
    if (!overlap.length)
      return [];
    return [{ id: item.id, objective: item.objective, overlap, sameIndex: !dirty && index?.identity === prior.indexIdentity }];
  }).sort((a, b) => b.overlap.length - a.overlap.length).slice(0, 3);
  // Prior failures tell the developer where to look. Only this objective's own observations can qualify a check.
  const historyByCheck = new Map<string, {
    label: string;
    failed: number;
    latestFailure: string
  }>();
  const checkIds = new Set(planned.map(check => check.id));
  for (const item of sameProject) {
    for (const run of item.evidence) {
      if (run.outcome !== 'failed' || !checkIds.has(run.check.id))
        continue;
      const previous = historyByCheck.get(run.check.id);
      const at = run.finishedUtc ?? run.startedUtc;
      historyByCheck.set(run.check.id, {
        label: run.check.label, failed: (previous?.failed ?? 0) + 1,
        latestFailure: previous && previous.latestFailure > at ? previous.latestFailure : at
      });
    }
  }
  const recurring = [...historyByCheck.values()].sort((a, b) => b.failed - a.failed);
  const previous = session.investigations.at(-2);
  const missing = checks.filter(item => item.state === 'missing').sort((a, b) =>
    (historyByCheck.get(b.id)?.failed ?? 0) - (historyByCheck.get(a.id)?.failed ?? 0))[0];
  const priorImpact = new Set(previous?.report.impact.map(item => item.path));
  const added = previous ? report?.impact.filter(edge => !priorImpact.has(edge.path)).map(edge => edge.path) ?? [] : [];
  // Bound the work per review. Path and source matches are observations, never policy decisions.
  const watches = decisions.filter(note => note.watch);
  const matches: {
    path: string;
    line: number;
    decision: string;
    kind: 'path' | 'text'
  }[] = [];
  const relevant = new Set([...roots, ...(report?.changes ?? []).map(row => row.path),
  ...(report?.impact ?? []).map(row => row.path), ...(report?.findings ?? []).map(row => row.path)]);
  let scanned = 0;
  let limited = watches.length > 16;
  if (current && index && watches.length) {
    for (const path of relevant) {
      const source = index.sources.get(path);
      const length = source?.text.length ?? 0;
      const content = scanned + length <= 2000000 ? source?.text : undefined;
      if (source && content === undefined)
        limited = true;
      if (content)
        scanned += length;
      for (const note of watches.slice(0, 16)) {
        const literal = note.watch!;
        const offset = content?.indexOf(literal) ?? -1;
        if (offset < 0 && !path.includes(literal))
          continue;
        if (matches.length === 8) {
          limited = true;
          break;
        }
        matches.push({
          path, decision: note.text, kind: offset < 0 ? 'path' : 'text',
          line: offset < 0 ? 1 : 1 + (content!.slice(0, offset).match(/\n/g)?.length ?? 0)
        });
      }
      if (limited && matches.length === 8)
        break;
    }
  }
  const warnings: string[] = [];
  if (matches.length)
    warnings.push('Review the decision matches. A literal can also occur in comments or examples.');
  if (limited)
    warnings.push('The decision scan reached its limit. Review any remaining files manually.');
  if (unreadable)
    warnings.push('Some objective history could not be read. Project decisions may be incomplete.');
  if (report?.partial || index?.partial)
    warnings.push('Some files were outside the scan. Coverage is partial.');
  if (investigation?.checks.unsupported.length)
    warnings.push('Some checks need manual verification.');
  if ((report?.impact.length ?? 0) >= 24)
    warnings.push('The impact list reached its display limit.');
  if (decisions.length > 8)
    warnings.push('The brief includes only the latest eight decisions. Review all before proceeding.');
  if (guidance.length > maximumGuidance)
    warnings.push('Only the latest eight shared decisions are included.');
  if (previous && previous.focus !== focus)
    warnings.push('The investigation scope changed. New results may reflect the new focus.');
  const request = investigation && versionRequest(investigation.question);
  const comparison = request && index && !dirty ? releaseEvidence(index, investigation!.question)?.comparison : undefined;
  const state = !index ? 'unavailable' : dirty ? 'unsaved' : blocked ? 'interrupted' : !current ? 'changed'
    : failed ? 'failed' : repeat ? 'recheck' : comparison ? 'compare' : !roots.length ? 'locate' : !focus && candidates.length > 1 ? 'clarify'
      : !checks.length ? 'unverified' : missing ? 'check' : warnings.length ? 'partial' : 'review';
  const action = {
    unavailable: 'Refresh the saved project before relying on these results.',
    unsaved: 'Save or discard the pending edits. The investigation covers saved files only.',
    interrupted: 'Confirm the outcome of ' + blocked?.check.label + ' before repeating it.',
    changed: 'Refresh this investigation. Its saved project snapshot has changed.',
    failed: 'Inspect the failure in ' + failed?.label + ' before accepting this change.',
    recheck: 'Review the changed inputs to ' + repeat?.label + ' and approve a fresh check.',
    locate: 'Name a file, symbol or behavior. No implementation was identified.',
    compare: request?.reading + '. Review the linked evidence before changing anything.',
    clarify: 'Several files match. Which one should drive the impact analysis?',
    unverified: 'Define a manual verification step. No runnable check was identified.',
    check: 'Review the proposed check ' + missing?.label + ' and its inputs before running it.',
    partial: 'Review the limits below. Passing the available checks leaves gaps.',
    review: 'Review the observed behavior against the objective. Passing checks alone cannot establish acceptance.'
  }[state];
  const brief = [
    'Objective — ' + (session.investigations[0]?.question ?? session.objective),
    ...(investigation && session.investigations.length > 1 ? ['Follow-up — ' + investigation.question] : []),
    ...decisions.slice(0, 8).map(note => 'Developer decision (' + note.scope + ') — ' + note.text),
    ...guidance.slice(0, maximumGuidance).map(note => 'Shared decision (' + note.source + ', version ' + note.revision + ') — ' + note.text),
    ...roots.map(path => (focus ? 'Selected file' : 'Candidate') + ' — ' + path),
    ...(report?.impact ?? []).slice(0, 5).map(edge => 'Dependency — ' + edge.path + ':' + edge.line + ' → ' + edge.via),
    ...checks.map(item => 'Check — ' + item.label + ' [' + item.state + ']' + (item.changed.length ? ' ' + item.changed.slice(0, 3).join(', ') : '')),
    ...matches.map(item => 'Review against decision — ' + item.path + ':' + item.line + ' · ' + item.decision),
    ...recurring.slice(0, 3).map(item => 'Prior failures on this project — ' + item.label + ' × ' + item.failed),
    ...warnings, 'Next — ' + action
  ].join('\n');
  return { action, added, brief, candidates: request ? [] : candidates, comparison, checks, current, decisions, focus, guidance: guidance.slice(0, maximumGuidance), matches, passed, recurring, related: request ? [] : related, state, warnings };
}

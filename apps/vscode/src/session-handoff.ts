import { decidingRun } from '@moesis/alphanso/project-workspace';
import type { ProjectSession } from '@moesis/alphanso/project-workspace';
import type { EvidenceView } from './project-session-service.js';

/** Local point-in-time view of the same evidence and investigation the workspace uses. */
export function sessionHandoff(session: ProjectSession, views: readonly EvidenceView[], index: string, dirty: boolean, verified: ReadonlyMap<string, string> = new Map()) {
  const latest = new Map<string, EvidenceView>();
  for (const view of views)
    latest.set(view.check.id, decidingRun(views, view.check.id)!);
  const checks = [...latest.values()];
  const investigation = session.investigations.at(-1);
  const current = !dirty && !!investigation && investigation.indexIdentity === index;
  const unresolved = checks.some(item => item.outcome === 'running' || item.outcome === 'unknown');
  const state = (item: EvidenceView) => dirty ? 'unconfirmed' : item.applicability.state === 'stale' ? 'stale' :
    item.applicability.state === 'current' ? verified.get(item.id) ?? 'unverified' : 'unverified';
  const changed = checks.filter(item => state(item) !== 'current');
  const failed = checks.filter(item => item.outcome === 'failed');
  const next = dirty ? 'Save pending edits and refresh this review.'
    : unresolved ? 'Confirm unfinished runs before retrying.'
      : !current ? 'Refresh the investigation against the current saved project.'
        : changed.length ? 'Review the inputs for ' + changed[0].check.label + ' before approving another run.'
          : failed.length ? 'Inspect failed checks before continuing.'
            : !checks.length ? 'Choose a relevant check in this objective.'
              : 'Review the retained results against your acceptance criteria.';
  return {
    basis: dirty ? 'Unsaved edits · evidence unconfirmed' : !investigation ? 'No investigation yet'
      : current ? 'Investigation matches saved index' : 'Investigation needs refreshing',
    checks: checks.slice(-12).map(item => ({
      label: item.check.label.slice(0, 160), outcome: item.outcome,
      state: state(item), changed: item.applicability.changed.slice(0, 4)
    })),
    count: checks.length, revision: index.slice(0, 12),
    next,
    question: investigation?.question.slice(0, 360)
  };
}

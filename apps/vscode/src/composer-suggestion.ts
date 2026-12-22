import type { AgentTurn } from '@moesis/alphanso/project-workspace';

/** Current local standings, already computed for this objective. Only state and file categories select wording. */
export type FollowUpEvidence = {
  checks: readonly { status: string; changed?: readonly string[] }[];
  criteria: readonly { state: string; check?: string }[]
};

/** Offer one question backed by the latest completed, observed turn. Never interpolate workspace or agent text. */
export function nextQuestion(last: AgentTurn | undefined, scope: string, investigation: string, index: string | undefined, evidence?: FollowUpEvidence) {
  if (!evidence || !scope || !index || last?.activityScope !== scope || last.investigation !== investigation ||
    last.outcome !== 'completed' || last.after !== index)
    return;
  const { checks, criteria } = evidence;
  if (checks.some(check => check.status === 'running'))
    return;
  const question = (text: string) => ({ id: last.id, text });
  if (checks.some(check => check.status === 'failed') || criteria.some(item => item.check && item.state === 'not-met'))
    return question('What caused the failing checks?');
  const invalid = checks.filter(check => check.status === 'stale');
  if (invalid.some(check => check.changed?.some(path => /(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock|Cargo\.lock|poetry\.lock|uv\.lock|bun\.lockb?)$/.test(path))))
    return question('Which checks need to run again after the lockfile change?');
  if (invalid.length || criteria.some(item => item.check && item.state === 'changed'))
    return question('Which checks need to run again after these changes?');
  if (criteria.some(item => !item.check && item.state === 'open'))
    return question('What evidence is missing for the open review points?');
  if (checks.some(check => ['earlier', 'unknown'].includes(check.status)))
    return;
  // The project snapshot confirms these changes even when an agent used a shell and supplied no edit paths.
  const observed = last.changed?.filter(change => change.after && change.before !== change.after) ?? [];
  if (observed.some(change => /\.(?:css|scss|less|html?|svelte|vue|jsx|tsx)$/i.test(change.path)))
    return question('Verify the updated layout and interactions on desktop and mobile.');
  if (!checks.length && observed.some(change => /\.(?:[cm]?[jt]s|py|rs|go|java|cs)$/i.test(change.path)))
    return question('What focused check would verify the changed code?');
  if (!checks.some(check => check.status === 'not-run'))
    return;
  const edits = last.changed?.filter(change => change.reported && change.before !== change.after) ?? [];
  if (edits.some(change => /(?:^|\/)package\.json$/.test(change.path)))
    return question('Which checks cover the package manifest changes?');
  if (edits.some(change => /\.(?:[cm]?[jt]sx?|py|rs|go|java|cs)$/.test(change.path)))
    return question('Which checks cover the changed source files?');
}

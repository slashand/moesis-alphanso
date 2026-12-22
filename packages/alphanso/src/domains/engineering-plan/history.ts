import type { assessEngineeringPlan } from './index.js';

type Assessment = ReturnType<typeof assessEngineeringPlan>;

/** Compare freshly assessed objectives with prior evidence from the same scope and plan. */
export function compareEngineeringAssessments(previous: Assessment | undefined, current: Assessment) {
  const comparable = previous?.schemaVersion === 1 && previous.scope === current.scope && previous.planSha256 === current.planSha256;
  if (!comparable || !Array.isArray(previous.objectives) || previous.objectives.length !== current.objectives.length ||
    previous.objectives.some(entry => !entry || !['met', 'blocked', 'unknown'].includes(entry.state) || !/^[a-f0-9]{64}$/.test(entry.evidenceSha256))) {
    return { comparable: false, changes: [] };
  }
  const before = new Map(previous.objectives.map(entry => [entry.id, entry]));
  if (before.size !== current.objectives.length || current.objectives.some(entry => !before.has(entry.id))) {
    return { comparable: false, changes: [] };
  }
  const changes = current.objectives.flatMap(entry => {
    const prior = before.get(entry.id)!;
    return prior.evidenceSha256 === entry.evidenceSha256 ? [] : [
      { id: entry.id, before: prior.state, current: entry.state, evidenceChanged: true }
    ];
  });
  return { comparable, changes };
}

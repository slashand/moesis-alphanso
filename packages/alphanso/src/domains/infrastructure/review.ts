import type { assessEngineeringPlan } from '../engineering-plan/index.js';

type Assessment = ReturnType<typeof assessEngineeringPlan>;

/** An adapter-owned proposal for evidence collection and independent verification. */
export interface OperationalReviewStrategy {
  readonly affectedEntities: readonly string[];
  readonly expectedOutcome: string;
  readonly id: string;
  readonly requirements: readonly string[];
  readonly title: string;
  readonly verify: string;
}

/** Select proposals only where current comparisons need review. These proposals carry no effect authority. */
export function planOperationalReview(assessment: Assessment, strategies: readonly OperationalReviewStrategy[]) {
  const comparisons = new Map(assessment.comparisons.map(entry => [entry.id, entry]));
  const entities = new Set(assessment.entities.map(entry => entry.id));
  const ids = new Set<string>();
  if (!Array.isArray(strategies) || strategies.length > 32) {
    throw new Error('Operational review supports at most 32 strategies.');
  }
  return (strategies as readonly OperationalReviewStrategy[]).flatMap(strategy => {
    if (ids.has(strategy.id) || !strategy.requirements.length || strategy.requirements.some(id => !comparisons.has(id)) ||
      !strategy.affectedEntities.length || strategy.affectedEntities.some(id => !entities.has(id))) {
      throw new Error('Operational review strategy has duplicate identity or unknown evidence.');
    }
    ids.add(strategy.id);
    const obstacles = strategy.requirements.map(id => comparisons.get(id)!).filter(entry => entry.state !== 'met')
      .map(entry => ({ id: entry.id, state: entry.state, reason: entry.reason }));
    return obstacles.length ? [{ ...strategy, obstacles, basisPlanSha256: assessment.planSha256 }] : [];
  });
}

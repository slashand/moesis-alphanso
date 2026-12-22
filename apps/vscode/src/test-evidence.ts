import type { Task } from '@moesis/alphanso';

/**
 * Whether an objective's test requirement can be answered here. A plan has no such requirement, so nothing is missing
 * for it. Moesis runs project checks from a project's own objective and records them there; no component adopts a test
 * run for a single-file objective, so its requirement stays open and is never reported as passed.
 */
export type TestEvidence = {
  state: 'not-required' | 'unavailable';
  reason: string
};

export function testEvidence(task: Task): TestEvidence {
  if (!task.requiredEvidence.includes('tests') || !['implement', 'review'].includes(task.policy))
    return { state: 'not-required', reason: 'This objective does not require tests.' };
  return { state: 'unavailable', reason: 'This objective requires tests, and no test adapter is active for its file. No result is recorded, so this requirement stays open. Project checks run from the project map.' };
}

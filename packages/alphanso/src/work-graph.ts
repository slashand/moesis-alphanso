import { stepsBefore } from './agent-plan.js';
import type { AgentStepResult } from './agent-plan.js';

/** One piece of work in one project folder, and the pieces that come before it. Who does it is not its concern. */
export type WorkStep = Readonly<{
  id: string;
  /** The folder it works in. Only one step at a time works in a folder. */
  project: string;
  after: readonly string[]
}>;

export type WorkStepState = 'completed' | 'ended' | 'not-started' | 'queued' | 'running' | 'stopped' | 'unknown';

export type WorkStepUpdate = Readonly<{
  id: string;
  state: WorkStepState;
  reason?: string
}>;

export const maximumWorkSteps = 60;
const atOnce = 4;

/** Checks that the steps can be carried out in some order. */
export function validateWorkGraph(steps: readonly WorkStep[]): void {
  if (!steps.length || steps.length > maximumWorkSteps)
    throw new Error(`A plan holds one to ${maximumWorkSteps} steps.`);
  if (new Set(steps.map(step => step.id)).size !== steps.length)
    throw new Error('Each step appears once in a plan.');
  if (steps.some(step => step.after.some(id => !steps.some(other => other.id === id))))
    throw new Error('A step waits for one that is not in the plan.');
  if (steps.some(step => stepsBefore(steps, step.id).has(step.id)))
    throw new Error('These steps wait for each other. Remove one of the dependencies.');
}

/**
 * Carries out work across several projects. Folders take turns on their own, so different projects move at the same time
 * and two steps never change one folder together. A step starts only after every step it waits for was completed. Nothing
 * is started twice: a step whose end is not known stays unknown, and what waits for it does not start.
 */
export async function runWorkGraph(steps: readonly WorkStep[], run: (step: WorkStep, signal: AbortSignal) => Promise<AgentStepResult>, signal: AbortSignal, changed: (update: WorkStepUpdate) => void): Promise<ReadonlyMap<string, WorkStepState>> {
  validateWorkGraph(steps);
  const states = new Map<string, WorkStepState>(steps.map(step => [step.id, 'queued']));
  const working = new Map<string, Promise<void>>();
  const folders = new Set<string>();

  function settle(id: string, state: WorkStepState, reason?: string): void {
    states.set(id, state);
    changed({ id, state, ...(reason ? { reason } : {}) });
  }

  async function take(step: WorkStep): Promise<void> {
    settle(step.id, 'running');
    try {
      const { outcome, reason } = await run(step, signal);
      settle(step.id, signal.aborted && outcome === 'ended' ? 'stopped' : outcome, reason);
    } catch (error) {
      settle(step.id, 'unknown', error instanceof Error && error.message ? error.message.slice(0, 2000) : 'How it ended is not known. It is not started again.');
    } finally {
      working.delete(step.id);
      folders.delete(step.project);
    }
  }

  for (; ;) {
    let settled = false;
    for (const step of steps) {
      if (states.get(step.id) !== 'queued')
        continue;
      const waits = step.after.map(id => states.get(id)!);
      if (signal.aborted || waits.some(state => ['ended', 'not-started', 'stopped', 'unknown'].includes(state))) {
        settle(step.id, 'not-started', signal.aborted ? 'The plan was stopped before this step started.' : 'A step it waits for was not completed.');
        settled = true;
      } else if (working.size < atOnce && !folders.has(step.project) && waits.every(state => state === 'completed')) {
        folders.add(step.project);
        working.set(step.id, take(step));
      }
    }
    if (working.size)
      await Promise.race(working.values());
    else if (!settled)
      return states;
  }
}

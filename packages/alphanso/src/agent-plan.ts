/** One message of a plan and the messages that come before it. What the message says and who carries it out is not its concern. */
export type AgentStep = Readonly<{
  id: string;
  /** Steps that must be completed before this one starts. */
  after: readonly string[]
}>;

/** How a step ended. Only a completed one lets the steps behind it start. */
export type AgentStepResult = Readonly<{
  outcome: 'completed' | 'ended' | 'unknown';
  reason?: string
}>;

export type AgentStepState = 'completed' | 'ended' | 'held' | 'not-started' | 'queued' | 'refused' | 'running' | 'unknown';

export type AgentStepStatus = AgentStep & Readonly<{
  state: AgentStepState;
  result?: AgentStepResult;
  /** Why a step was refused, did not start or has no known outcome. */
  reason?: string
}>;

export type AgentPlanStatus = Readonly<{
  /** `waiting` means only held steps, or steps behind them, are left. */
  state: 'finished' | 'ready' | 'running' | 'stopped' | 'waiting';
  steps: readonly AgentStepStatus[]
}>;

export type AgentPlanHost = Readonly<{
  /** Whether the step can start now. Refuse by throwing. */
  validate(step: AgentStep): Promise<void>;
  /** Hands the step to its agent, once. The signal stops this step only. */
  run(step: AgentStep, signal: AbortSignal): Promise<AgentStepResult>;
  changed(status: AgentPlanStatus): void
}>;

type MutableStep = { -readonly [Key in keyof AgentStepStatus]: AgentStepStatus[Key] };

export const maximumAgentSteps = 12;

const describe = (error: unknown, fallback: string): string => error instanceof Error && error.message.trim() ? error.message.slice(0, 2000) : fallback;

/** All steps a step waits for, directly or through others. */
export function stepsBefore(steps: readonly AgentStep[], id: string): Set<string> {
  const reached = new Set<string>();
  const pending = [...steps.find(step => step.id === id)?.after ?? []];
  while (pending.length) {
    const next = pending.pop()!;
    if (!reached.has(next)) {
      reached.add(next);
      pending.push(...steps.find(step => step.id === next)?.after ?? []);
    }
  }
  return reached;
}

/** Checks that a plan can be carried out in some order. */
export function validateAgentPlan(steps: readonly AgentStep[]): void {
  if (!steps.length || steps.length > maximumAgentSteps)
    throw new Error(`A plan holds one to ${maximumAgentSteps} steps.`);
  if (new Set(steps.map(step => step.id)).size !== steps.length)
    throw new Error('Each step appears once in a plan.');
  if (steps.some(step => step.after.some(id => !steps.some(other => other.id === id))))
    throw new Error('A step waits for one that is not in the plan.');
  if (steps.some(step => stepsBefore(steps, step.id).has(step.id)))
    throw new Error('These steps wait for each other. Remove one of the dependencies.');
}

/**
 * Carries out a plan of dependent steps. Agents take turns, so what each one changed in the shared folder stays known.
 * A step starts only after every step it waits for was completed. A refused, ended or unknown step keeps its dependants
 * from starting, while independent steps continue. Nothing is sent twice or resumed after a restart.
 */
export class AgentPlan {
  readonly #steps: MutableStep[];
  readonly #host: AgentPlanHost;
  #state: AgentPlanStatus['state'] = 'ready';
  #running?: {
    id: string;
    controller: AbortController;
    hold: boolean
  };
  #wake?: () => void;

  constructor(steps: readonly AgentStep[], host: AgentPlanHost) {
    validateAgentPlan(steps);
    this.#steps = steps.map(step => ({ ...structuredClone(step), state: 'queued' }));
    this.#host = host;
  }

  status(): AgentPlanStatus {
    return { state: this.#state, steps: structuredClone(this.#steps) };
  }

  /** Hold one step. A step that has not started waits; a running one is stopped, and its outcome stands as recorded. */
  hold(id: string): void {
    const step = this.#steps.find(item => item.id === id);
    if (step?.state === 'queued') {
      step.state = 'held';
      this.#publish();
    } else if (this.#running?.id === id) {
      this.#running.hold = true;
      this.#running.controller.abort();
    } else {
      throw new Error('Only a waiting or running step can be held.');
    }
  }

  /** Let a held step that never started take its turn. */
  release(id: string): void {
    const step = this.#steps.find(item => item.id === id);
    if (step?.state !== 'held' || step.result || this.#state === 'stopped')
      throw new Error('That step cannot continue. Open its objective to go on there.');
    step.state = 'queued';
    delete step.reason;
    this.#publish();
    this.#wake?.();
  }

  stop(): void {
    if (this.#state === 'finished' || this.#state === 'stopped')
      return;
    this.#state = 'stopped';
    this.#running?.controller.abort();
    this.#wake?.();
  }

  async run(): Promise<AgentPlanStatus> {
    if (this.#state !== 'ready')
      throw new Error('This plan already started.');
    this.#state = 'running';
    while (!this.#stopped()) {
      this.#settleDependants();
      const next = this.#steps.find(step => step.state === 'queued' && step.after.every(id => this.#steps.find(item => item.id === id)!.state === 'completed'));
      if (next) {
        this.#state = 'running';
        await this.#take(next);
        continue;
      }
      if (!this.#steps.some(step => step.state === 'held' && !step.result))
        break;
      this.#state = 'waiting';
      await new Promise<void>(wake => {
        this.#wake = wake;
        this.#publish();
      });
      this.#wake = undefined;
    }
    for (const step of this.#steps)
      if (step.state === 'queued' || step.state === 'held' && !step.result) {
        step.state = 'not-started';
        step.reason = 'The plan was stopped before this step started.';
      }
    if (!this.#stopped())
      this.#state = 'finished';
    this.#publish();
    return this.status();
  }

  #stopped(): boolean {
    return this.#state === 'stopped';
  }

  /** A step behind one that can no longer be completed will never start. */
  #settleDependants(): void {
    for (let changed = true; changed;) {
      changed = false;
      for (const step of this.#steps) {
        const failed = step.state === 'queued' || step.state === 'held' && !step.result ? step.after.map(id => this.#steps.find(item => item.id === id)!)
          .find(item => ['ended', 'not-started', 'refused', 'unknown'].includes(item.state) || item.state === 'held' && item.result) : undefined;
        if (failed) {
          step.state = 'not-started';
          step.reason = 'A step it waits for was not completed.';
          changed = true;
        }
      }
    }
  }

  async #take(step: MutableStep): Promise<void> {
    const own = { id: step.id, controller: new AbortController(), hold: false };
    this.#running = own;
    step.state = 'running';
    this.#publish();
    try {
      try {
        await this.#host.validate(step);
      } catch (error) {
        step.state = 'refused';
        step.reason = describe(error, 'It could not start.');
        return;
      }
      if (own.controller.signal.aborted) {
        step.state = own.hold && !this.#stopped() ? 'held' : 'queued';
        return;
      }
      try {
        step.result = structuredClone(await this.#host.run(step, own.controller.signal));
        step.state = own.hold && step.result.outcome === 'ended' ? 'held' : step.result.outcome;
      } catch (error) {
        // The agent may have started before this failed, so its effects are not assumed absent.
        step.state = 'unknown';
        step.reason = describe(error, 'The outcome is unknown. Look at the changed files before you ask again.');
      }
    } finally {
      this.#running = undefined;
      this.#publish();
    }
  }

  #publish(): void {
    try {
      this.#host.changed(this.status());
    } catch (error) {
      // A failed display never changes what runs.
      console.error('Agent plan display:', String(error));
    }
  }
}

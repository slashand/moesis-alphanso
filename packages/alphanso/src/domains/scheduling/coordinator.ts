import { createHash } from 'node:crypto';
import { planParallelAssignments } from './planner.js';
import type { AssignmentBlock, AssignmentState, ParallelAssignment, ParallelAssignmentInput, ParallelAssignmentPlan } from './planner.js';

/** Host-supplied plan input and one explicitly authorized execution adapter for every pending assignment. */
export type AssignmentCoordinatorInput = Readonly<{
  adapters: Readonly<Record<string, AssignmentExecutionAdapter>>;
  plan: ParallelAssignmentInput;
}>;

/** Final in-process account. `retained` assignments still hold their scope and resource claims. */
export type AssignmentCoordinatorReport = Readonly<{
  blocked: readonly AssignmentBlock[];
  dispatches: readonly AssignmentDispatchRecord[];
  retained: readonly string[];
  schemaVersion: 1;
  states: Readonly<Record<string, AssignmentState>>;
  status: 'cancelled' | 'settled';
}>;
export type AssignmentCoordinatorSnapshot = Readonly<{
  inFlight: readonly string[];
  states: Readonly<Record<string, AssignmentState>>;
  status: AssignmentCoordinatorStatus;
}>;
export type AssignmentCoordinatorStatus = 'cancelled' | 'idle' | 'running' | 'settled';

/** `reported` is an adapter's own outcome; every other reason records an outcome the coordinator could not confirm. */
export type AssignmentDispatchReason = 'adapter-rejected' | 'cancelled' | 'invalid-result' | 'reported';
export type AssignmentDispatchRecord = Readonly<{
  assignmentId: string;
  dispatchId: string;
  outcome: AssignmentOutcome;
  planSha256: string;
  reason: AssignmentDispatchReason;
}>;

/** One dispatch. `dispatchId` is stable for the admitted input and assignment, so hosts can use it as an idempotency key. */
export type AssignmentExecution = Readonly<{
  assignmentId: string;
  dispatchId: string;
  planSha256: string;
  signal: AbortSignal;
}>;

/** Host-owned effect boundary. The coordinator invokes only what the host supplied and never creates authority. */
export type AssignmentExecutionAdapter = (execution: AssignmentExecution) => AssignmentExecutionResult | PromiseLike<AssignmentExecutionResult>;
export type AssignmentExecutionResult = Readonly<{
  outcome: AssignmentOutcome;
}>;
export type AssignmentOutcome = 'completed' | 'failed' | 'unknown';
type InFlightDispatch = Readonly<{
  dispatchId: string;
  planSha256: string;
}>;

const outcomes: readonly string[] = ['completed', 'failed', 'unknown'];

function adapterMap(value: unknown, pending: ReadonlySet<string>): ReadonlyMap<string, AssignmentExecutionAdapter> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Invalid assignment execution adapters');
  }

  const adapters = new Map<string, AssignmentExecutionAdapter>();
  for (const [id, adapter] of Object.entries(value)) {
    if (!pending.has(id)) {
      throw new TypeError(`Assignment execution adapter does not name a pending assignment: ${id}`);
    }

    if (typeof adapter !== 'function') {
      throw new TypeError(`Assignment execution adapter is not a function: ${id}`);
    }

    adapters.set(id, adapter as AssignmentExecutionAdapter);
  }

  for (const id of pending) {
    if (!adapters.has(id)) {
      throw new TypeError(`Pending assignment has no execution adapter: ${id}`);
    }
  }

  return adapters;
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** Accept only an exact `{ outcome }` data record; anything else is unconfirmed. */
function reportedOutcome(value: unknown): AssignmentOutcome | undefined {
  try {
    if (value === null || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 1) {
      return undefined;
    }

    const descriptor = Object.getOwnPropertyDescriptor(value, 'outcome');
    return descriptor && 'value' in descriptor && outcomes.includes(descriptor.value) ? descriptor.value as AssignmentOutcome : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Portable in-process assignment coordinator.
 *
 * Each pass replans the retained state with `planParallelAssignments`, records the scope and resource claim of every
 * selected assignment, then invokes its host-supplied adapter, so independent assignments overlap while intersecting
 * scopes, unresolved dependencies and exhausted capacity wait. A rejected, malformed or cancelled dispatch becomes
 * `unknown`: it keeps its claims and is never dispatched again. The coordinator performs no filesystem, Git, process,
 * provider or network operation and grants no authority. It is not a durable or cross-process scheduler; claims exist
 * only in this object, and the host remains responsible for durable claims, revalidation and recovery.
 */
export class AssignmentCoordinator {
  readonly #abort = new AbortController();
  readonly #adapters: ReadonlyMap<string, AssignmentExecutionAdapter>;
  readonly #assignments: readonly ParallelAssignment[];
  #completion: Promise<AssignmentCoordinatorReport> | undefined;
  readonly #dispatches: AssignmentDispatchRecord[] = [];
  readonly #inFlight = new Map<string, InFlightDispatch>();
  readonly #input: ParallelAssignmentInput;
  #lastPlan: ParallelAssignmentPlan;
  #reject: ((reason: unknown) => void) | undefined;
  #resolve: ((report: AssignmentCoordinatorReport) => void) | undefined;
  readonly #rootSha256: string;
  readonly #states: Map<string, AssignmentState>;
  #status: AssignmentCoordinatorStatus = 'idle';

  /** Unconfirmed in-flight work keeps its claims as `unknown`; its adapter is not invoked again. */
  #abandonInFlight(): void {
    for (const id of [...this.#inFlight.keys()].sort(compare)) {
      const { dispatchId, planSha256 } = this.#inFlight.get(id)!;
      this.#dispatches.push(Object.freeze({ assignmentId: id, dispatchId, outcome: 'unknown', planSha256, reason: 'cancelled' }));
      this.#states.set(id, 'unknown');
    }

    this.#inFlight.clear();
  }

  #currentInput(): ParallelAssignmentInput {
    return { ...this.#input, assignments: this.#assignments.map(assignment => ({ ...assignment, state: this.#states.get(assignment.id)! })) };
  }

  /** Claim first, then invoke. Settlement is always asynchronous, so a pass never re-enters itself. */
  #dispatch(id: string, planSha256: string): void {
    if (this.#states.get(id) !== 'pending' || this.#inFlight.has(id)) {
      throw new Error(`Duplicate assignment dispatch refused: ${id}`);
    }

    const dispatchId = hash({ schemaVersion: 1, inputSha256: this.#rootSha256, assignmentId: id });
    this.#states.set(id, 'running');
    this.#inFlight.set(id, Object.freeze({ dispatchId, planSha256 }));
    const adapter = this.#adapters.get(id)!;
    const execution: AssignmentExecution = Object.freeze({ assignmentId: id, dispatchId, planSha256, signal: this.#abort.signal });
    const result = new Promise<unknown>(resolve => resolve(adapter(execution)));
    result.then(value => {
      const outcome = reportedOutcome(value);
      this.#settle(id, dispatchId, planSha256, outcome ?? 'unknown', outcome ? 'reported' : 'invalid-result');
    }, () => this.#settle(id, dispatchId, planSha256, 'unknown', 'adapter-rejected'));
  }

  #finish(status: 'cancelled' | 'settled'): void {
    this.#status = status;
    const states = this.#stateRecord();
    const retained = Object.freeze(Object.keys(states).filter(id => states[id] === 'running' || states[id] === 'unknown'));
    this.#resolve?.(Object.freeze({
      blocked: this.#lastPlan.blocked,
      dispatches: Object.freeze([...this.#dispatches]),
      retained,
      schemaVersion: 1,
      states,
      status
    }));
  }

  #settle(id: string, dispatchId: string, planSha256: string, outcome: AssignmentOutcome, reason: AssignmentDispatchReason): void {
    if (this.#inFlight.get(id)?.dispatchId !== dispatchId) {
      return;
    }

    this.#inFlight.delete(id);
    this.#states.set(id, outcome);
    this.#dispatches.push(Object.freeze({ assignmentId: id, dispatchId, outcome, planSha256, reason }));
    this.#step();
  }

  #stateRecord(): Readonly<Record<string, AssignmentState>> {
    return Object.freeze(Object.fromEntries([...this.#states.keys()].sort(compare).map(id => [id, this.#states.get(id)!])));
  }

  /** Replan from retained state and dispatch every compatible selection; finish once nothing is in flight or admissible. */
  #step(): void {
    if (this.#status !== 'running') {
      return;
    }

    try {
      this.#lastPlan = planParallelAssignments(this.#currentInput());
      for (const id of this.#lastPlan.selected) {
        if (this.#status !== 'running') {
          return;
        }

        this.#dispatch(id, this.#lastPlan.sha256);
      }

      if (this.#status === 'running' && this.#inFlight.size === 0) {
        this.#finish('settled');
      }
    } catch (error) {
      this.#status = 'cancelled';
      this.#abandonInFlight();
      this.#abort.abort();
      this.#reject?.(error);
    }
  }

  /** Validate the plan input and adapters once; later host mutation of the supplied objects has no effect. */
  constructor(input: AssignmentCoordinatorInput) {
    if (input === null || typeof input !== 'object' || Object.keys(input).length !== 2 || !Object.hasOwn(input, 'adapters') || !Object.hasOwn(input, 'plan')) {
      throw new TypeError('Invalid assignment coordinator input');
    }

    const plan = structuredClone(input.plan);
    this.#lastPlan = planParallelAssignments(plan);
    this.#rootSha256 = this.#lastPlan.inputSha256;
    this.#input = plan;
    this.#assignments = plan.assignments;
    this.#states = new Map(plan.assignments.map(assignment => [assignment.id, assignment.state]));
    this.#adapters = adapterMap(input.adapters, new Set(plan.assignments.filter(assignment => assignment.state === 'pending').map(assignment => assignment.id)));
  }

  /** Stop admission, signal in-flight adapters and retain their claims as `unknown`. Pending work is never invoked. */
  cancel(): void {
    if (this.#status === 'cancelled' || this.#status === 'settled') {
      return;
    }

    const running = this.#status === 'running';
    this.#status = 'cancelled';
    if (running) {
      this.#abandonInFlight();
      this.#finish('cancelled');
    }

    this.#abort.abort();
  }

  inspect(): AssignmentCoordinatorSnapshot {
    return Object.freeze({
      inFlight: Object.freeze([...this.#inFlight.keys()].sort(compare)),
      states: this.#stateRecord(),
      status: this.#status
    });
  }

  /** Start coordination once. Repeated calls return the same completion and never dispatch again. */
  run(): Promise<AssignmentCoordinatorReport> {
    if (this.#completion) {
      return this.#completion;
    }

    this.#completion = new Promise<AssignmentCoordinatorReport>((resolve, reject) => {
      this.#resolve = resolve;
      this.#reject = reject;
    });
    if (this.#status === 'cancelled') {
      this.#finish('cancelled');
    } else {
      this.#status = 'running';
      this.#step();
    }

    return this.#completion;
  }
}

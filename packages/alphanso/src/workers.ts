import { createHash } from 'node:crypto';
import { conditionState, taskBlockers } from './engine.js';
import type { StoreState, Task } from './protocol.js';

export type WorkerStatus = { enabled: boolean; concurrency: number; active: string[]; recent: { taskId: string; outcome: 'checked' | 'failed' | 'aborted'; message: string }[] };
export type WorkerTaskState = 'active' | 'paused' | 'cancelled' | 'review-ready' | 'blocked-prerequisites' | 'no-check-grant' |
  'no-compiler-condition' | 'current' | 'awaiting-retry' | 'queued' | 'stopped';
export type WorkerTaskInspection = Readonly<{taskId: string; state: WorkerTaskState; reason: string; canRetry: boolean;
  compilerCondition: ReturnType<typeof conditionState>; recent: readonly Readonly<WorkerStatus['recent'][number]>[]}>;
type Adapter = { read(): Promise<StoreState>; check(taskId: string): Promise<Task | void>; changed(): void };
/** Bounded native verification workers. No model, process, edit, or network authority is synthesized.
 * A failed/unknown snapshot is attempted once per session; retry is explicit or a changed input.
 */
export class VerificationWorkers {
  private enabled = false;
  private scheduling = false;
  private pendingWake = false;
  private disposed = false;
  private concurrency = 1;
  private generation = 0;
  private active = new Set<string>();
  private attempted = new Map<string, string>();
  private recent: WorkerStatus['recent'] = [];
  constructor(private readonly adapter: Adapter) { }
  status(): WorkerStatus { return { enabled: this.enabled, concurrency: this.concurrency, active: [...this.active], recent: this.recent.map(entry => ({ ...entry })) }; }
  configure(enabled: boolean, concurrency = 1): void {
    if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 4) throw new Error('Choose one to four verification workers');
    if (this.disposed) return;
    this.enabled = enabled; this.concurrency = concurrency; this.generation++;
    this.adapter.changed(); this.wake();
  }
  /** Detached snapshot of actual session state and current compiler acceptance. Queued
   * means eligible for scheduler consideration, not a running check or promised slot.
   * Recent observations may concern earlier inputs: checked means the adapter returned,
   * never that compiler evidence passed. Inspection reads no adapter and admits no work.
   */
  inspect(state: StoreState, taskId: string): WorkerTaskInspection {
    this.validateTaskId(taskId);
    if (!Object.hasOwn(state.tasks, taskId)) throw new Error('Unknown verification objective');
    const task = state.tasks[taskId], compilerCondition = conditionState(task, 'compiler');
    let phase: WorkerTaskState, reason: string;
    if (this.active.has(taskId)) { phase = 'active'; reason = 'An admitted diagnostic check is still outstanding; stopping workers does not cancel that check.'; }
    else if (!this.enabled || this.disposed) { phase = 'stopped'; reason = this.disposed ? 'Verification workers were disposed; no retry can be admitted.' : 'Verification workers are stopped; retry never starts them globally.'; }
    else if (task.state === 'paused') { phase = 'paused'; reason = 'The objective is paused; no diagnostic check can be admitted.'; }
    else if (task.state === 'cancelled') { phase = 'cancelled'; reason = 'The objective is cancelled; no diagnostic check can be admitted.'; }
    else if (task.state === 'review-ready') { phase = 'review-ready'; reason = 'The objective is review-ready; workers do not recheck it automatically.'; }
    else if (taskBlockers(state, task).length) { phase = 'blocked-prerequisites'; reason = 'Required prerequisite acceptance is missing or stale.'; }
    else if (!task.authority.actions.includes('check')) { phase = 'no-check-grant'; reason = 'The objective has no check grant; a retry cannot add one.'; }
    else if (!task.requiredEvidence.includes('compiler')) { phase = 'no-compiler-condition'; reason = 'Compiler acceptance is not a declared condition for this objective.'; }
    else if (compilerCondition === 'passed') { phase = 'current'; reason = 'Current matching compiler evidence already passes; no worker retry is needed.'; }
    else if (this.attempted.get(taskId) === this.key(task)) { phase = 'awaiting-retry'; reason = 'This input was already attempted; explicit retry is required. Check completion and compiler acceptance remain separate.'; }
    else { phase = 'queued'; reason = 'Eligible for scheduler consideration, subject to worker capacity and a fresh live-state read.'; }
    return Object.freeze({taskId, state: phase, reason, canRetry: phase === 'awaiting-retry', compilerCondition,
      recent: Object.freeze(this.recent.filter(entry => entry.taskId === taskId).map(entry => Object.freeze({ ...entry })))});
  }
  /** Retry exactly one previously attempted eligible input. Workers must already be
   * enabled. Refusals never change attempts or global configuration. The returned queued
   * inspection predates scheduling; the normal live scheduler/native adapter still own
   * admission and evidence. Current, active, stopped and ineligible work is refused.
   */
  requestRetry(state: StoreState, taskId: string): WorkerTaskInspection {
    const before = this.inspect(state, taskId);
    if (!before.canRetry) throw new Error(`Verification retry refused: ${before.reason}`);
    this.attempted.delete(taskId);
    const requested = this.inspect(state, taskId);
    this.adapter.changed(); this.wake(); return requested;
  }
  /** Legacy fire-and-forget compatibility. New callers use requestRetry with a qualified
   * state for explicit refusal feedback. A failed read/refusal creates no fake diagnostic
   * observation and cannot clear an attempt, enable workers or start an active task again.
   */
  retry(taskId: string): void {
    this.validateTaskId(taskId);
    if (!this.enabled || this.disposed || this.active.has(taskId)) return;
    const generation = this.generation;
    void this.adapter.read().then(state => {
      if (generation === this.generation && this.enabled && !this.disposed && this.inspect(state, taskId).canRetry) this.requestRetry(state, taskId);
    }).catch(() => { /* This void compatibility API reports no check outcome when no check occurred. */ });
  }
  wake(): void {
    if (!this.enabled || this.disposed) return;
    if (this.scheduling) { this.pendingWake = true; return; }
    this.scheduling = true;
    void this.schedule().catch(error => { this.enabled = false; this.record('scheduler', 'failed', String(error)); })
      .finally(() => {
        this.scheduling = false;
        if (this.pendingWake) { this.pendingWake = false; this.wake(); }
      });
  }
  private key(task: Task): string { return createHash('sha256').update(JSON.stringify([task.snapshot, task.prerequisiteSha256, task.authority])).digest('hex'); }
  private validateTaskId(taskId: string): void {
    if (typeof taskId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/.test(taskId) || ['constructor', 'prototype', '__proto__'].includes(taskId)) throw new Error('Expected a canonical verification objective identity');
  }
  private record(taskId: string, outcome: WorkerStatus['recent'][number]['outcome'], message: string) {
    this.recent.push({ taskId, outcome, message: message.slice(0, 2000) }); this.recent = this.recent.slice(-32); this.adapter.changed();
  }
  private async schedule(): Promise<void> {
    const generation = this.generation; const state = await this.adapter.read();
    if (!this.enabled || this.disposed || generation !== this.generation) return;
    for (const task of Object.values(state.tasks).sort((left, right) => left.id.localeCompare(right.id))) {
      if (!this.enabled || this.disposed || generation !== this.generation) return;
      if (this.active.size >= this.concurrency) break;
      if (this.inspect(state, task.id).state !== 'queued') continue;
      const key = this.key(task);
      if (this.attempted.size >= 10000 && !this.attempted.has(task.id)) throw new Error('Worker session task bound reached');
      this.attempted.set(task.id, key); this.active.add(task.id); this.adapter.changed();
      // Admission is synchronous after the live state read. The native adapter rechecks
      // pause, source and prerequisite authority before accepting any resulting evidence.
      void Promise.resolve().then(() => this.adapter.check(task.id)).then(result => {
        if (result?.id === task.id) this.attempted.set(task.id, this.key(result));
        this.record(task.id, 'checked', 'Native diagnostic observation completed; task acceptance remains evidence-driven');
      },
        error => this.record(task.id, 'failed', String(error))).finally(() => {
          this.active.delete(task.id); this.adapter.changed(); queueMicrotask(() => this.wake());
        });
    }
  }
  dispose(): void { this.disposed = true; this.enabled = false; this.generation++; }
}

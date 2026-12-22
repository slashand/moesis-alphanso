import { createHash } from 'node:crypto';
import { planRecoveryClosure } from './domains/recovery/index.js';
import type { RecoveryClosurePlan } from './domains/recovery/index.js';
import type { ExternalOperationRecord } from './external-operations.js';
import type { ModelJournalInspection } from './model-journal.js';
import type { ModelWorkJournalEntry } from './model-work.js';
import { projectRecoveryFacts } from './recovery-facts.js';

/** A host preview binds complete validated journal and ledger facts, not only the portable projection. */
export type ExecutionRecoveryClosure = Readonly<{
  closureSha256: string;
  eligible: boolean;
  plan: RecoveryClosurePlan;
  recordBlocker: 'unbound' | 'not-started' | 'already-stopped' | 'prior-unknown' | 'multiple-pending' | null;
  schemaVersion: 1;
  workspaceId: string;
}>;

/** The only recovery mutation currently supported is terminal cancellation under a new claim. */
export type ExecutionRecoveryClosureRequest = Readonly<{
  expectedClosureSha256: string;
  runId: string;
}>;

export type ExecutionRecoveryClosureReceipt = Readonly<{
  closureSha256: string;
  outcome: 'cancelled';
  runId: string;
  schemaVersion: 1;
  taskId: string;
}>;

/** No retained payloads or grant values are returned. Complete normalized records bind the approval. */
export function previewRecoveryClosure(workspaceId: string, history: ModelJournalInspection, external: readonly ExternalOperationRecord[], runId: string): ExecutionRecoveryClosure {
  const plan = planRecoveryClosure(projectRecoveryFacts(history, external), runId, new Date().toISOString());
  const run = history.records.find(record => record.runId === runId)!;
  const recordBlocker = !run.metadata.executionIdentity || run.metadata.executionIdentity.workspaceId !== workspaceId ? 'unbound' :
    run.entries[0]?.type !== 'started' ? 'not-started' : run.entries.at(-1)?.type === 'stopped' ? 'already-stopped' :
      run.entries.some(entry => entry.type === 'observed' && entry.outcome === 'unknown') ? 'prior-unknown' :
        plan.nondispatchedEffectIds.length > 1 ? 'multiple-pending' : null;
  const closureSha256 = createHash('sha256').update(JSON.stringify(['alphanso.recovery-closure.v1', workspaceId, runId, history.active, history.records, external])).digest('hex');

  return Object.freeze({ schemaVersion: 1, workspaceId, closureSha256, plan, recordBlocker, eligible: plan.eligible && recordBlocker === null });
}

/** Construct only appended observations; original entries are preserved. No model or native effect is called. */
export function recoveryClosureEntries(preview: ExecutionRecoveryClosure, entries: readonly ModelWorkJournalEntry[]): ModelWorkJournalEntry[] {
  if (!preview.eligible) {
    throw new Error('Recovery closure is blocked');
  }
  const result: ModelWorkJournalEntry[] = [];
  const { runId, taskId } = preview.plan;
  const reason = `Local developer recovery closure; evidence ${preview.closureSha256}`;
  for (const effectId of preview.plan.nondispatchedEffectIds) {
    const effect = entries.find(entry => entry.type === 'prepared' && entry.effect?.effectId === effectId)?.effect;
    if (!effect) {
      throw new Error('Recovery nondispatch observation has no prepared effect');
    }
    result.push({ runId, taskId, sequence: entries.length + result.length, type: 'observed', effect, outcome: 'not-dispatched', reason });
  }
  result.push({ runId, taskId, sequence: entries.length + result.length, type: 'stopped', outcome: 'cancelled', reason });
  return result;
}

import { createHash } from 'node:crypto';
import { planOwnershipRetirement } from './domains/recovery/index.js';
import type { RecoveryOwnerObservation, RecoveryRetirementPlan } from './domains/recovery/index.js';
import type { ExternalOperationRecord } from './external-operations.js';
import type { ModelJournalInspection } from './model-journal.js';
import { previewRecoveryClosure } from './recovery-closure.js';
import { projectRecoveryFacts } from './recovery-facts.js';

/** Approval binds the exact old claim, complete journal/ledger records and exit observation. */
export type ExecutionOwnershipRetirement = Readonly<{
  eligible: boolean;
  plan: RecoveryRetirementPlan;
  recordBlocker: 'unbound-record' | 'closure-ineligible' | 'prior-unknown' | 'unqualified-claim' | 'retirement-retained' | null;
  retirementSha256: string;
  schemaVersion: 1;
  workspaceId: string;
}>;

/** Native owner must approve a fresh evidence digest. No caller can supply exit proof or PID. */
export type ExecutionOwnershipRetirementRequest = Readonly<{
  expectedRetirementSha256: string;
  runId: string;
}>;

/** Releases only the old claim. Journal entries and task state are unchanged. */
export type ExecutionOwnershipRetirementReceipt = Readonly<{
  outcome: 'retired';
  retirementSha256: string;
  runId: string;
  schemaVersion: 1;
  taskId: string;
}>;

/** Product-specific record checks complement the portable ownership policy. No mutation here. */
export function previewOwnershipRetirement(workspaceId: string, history: ModelJournalInspection, external: readonly ExternalOperationRecord[], claimBytes: string, owner: RecoveryOwnerObservation, qualifiedClaim: boolean, retirementRetained: boolean): ExecutionOwnershipRetirement {
  const plan = planOwnershipRetirement(projectRecoveryFacts(history, external), owner, new Date().toISOString());
  const run = history.records.find(record => record.runId === plan.claim?.runId && record.taskId === plan.claim.taskId);
  const recordBlocker = !qualifiedClaim ? 'unqualified-claim' : retirementRetained ? 'retirement-retained' :
    !run?.metadata.executionIdentity || run.metadata.executionIdentity.workspaceId !== workspaceId ? 'unbound-record' :
      run.entries.some(entry => entry.type === 'observed' && entry.outcome === 'unknown') ? 'prior-unknown' :
        run.state === 'active' && !previewRecoveryClosure(workspaceId, { ...history, active: null }, external, run.runId).eligible ? 'closure-ineligible' : null;
  const retirementSha256 = createHash('sha256').update(JSON.stringify([
    'alphanso.ownership-retirement.v1', workspaceId, claimBytes, history.active, history.records, external, owner
  ])).digest('hex');

  return Object.freeze({ schemaVersion: 1, workspaceId, retirementSha256, plan, recordBlocker, eligible: plan.eligible && recordBlocker === null });
}

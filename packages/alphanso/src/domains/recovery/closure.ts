import { assessExecutionRecovery } from './assessment.js';
import type { RecoveryClosureBlocker, RecoveryClosurePlan, RecoveryFacts } from './contracts.js';

/** Determine whether retained facts permit proposing a terminal closure, never a replay.
 * The caller must still acquire a fresh exclusive maintenance claim, revalidate the
 * complete retained records and obtain native owner approval before changing history.
 */
export function planRecoveryClosure(facts: RecoveryFacts, runId: string, asOfUtc: string): RecoveryClosurePlan {
  const report = assessExecutionRecovery(facts, asOfUtc);
  const run = report.runs.find(candidate => candidate.runId === runId);

  if (!run) {
    throw new Error('Recovery closure requires an existing run');
  }

  const blockers = new Set<RecoveryClosureBlocker>();
  const nondispatchedEffectIds: string[] = [];
  const effectIds = new Set(run.effects.map(effect => effect.effectId));

  if (report.claim) {
    blockers.add('claim-present');
  }
  if (run.state !== 'active' || run.outcome !== null) {
    blockers.add('not-active');
  }
  for (const effect of run.effects) {
    if (effect.disposition === 'wire-not-dispatched' && effect.observation === null && effect.operations.length === 1) {
      nondispatchedEffectIds.push(effect.effectId);
    } else if (!['recorded-returned', 'recorded-not-dispatched'].includes(effect.disposition)) {
      blockers.add('effect-unconfirmed');
    }
  }
  if (report.detachedOperations.some(entry => entry.runId === runId || entry.taskId === run.taskId || effectIds.has(entry.operation.operationId)) ||
    facts.wire.some(wire => wire.binding.kind === 'native' ? effectIds.has(wire.operationId) :
      wire.binding.runId !== runId && (effectIds.has(wire.binding.effectId) || effectIds.has(wire.operationId)))) {
    blockers.add('detached-operation');
  }
  return Object.freeze({
    schemaVersion: 1, role: 'recovery-closure-plan', runId, taskId: run.taskId, evidenceSha256: report.evidenceSha256,
    eligible: blockers.size === 0, blockers: Object.freeze([...blockers].sort()), nondispatchedEffectIds: Object.freeze(nondispatchedEffectIds)
  });
}

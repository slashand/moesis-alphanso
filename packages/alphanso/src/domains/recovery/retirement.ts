import { assessExecutionRecovery } from './assessment.js';
import { planRecoveryClosure } from './closure.js';
import type { RecoveryFacts, RecoveryOwnerObservation, RecoveryRetirementBlocker, RecoveryRetirementPlan } from './contracts.js';

/** Policy only: the host supplies a real process observation and must independently enforce it.
 * A timeout, absent heartbeat or a model assertion is not an exited-process observation.
 */
export function planOwnershipRetirement(facts: RecoveryFacts, owner: RecoveryOwnerObservation, asOfUtc: string): RecoveryRetirementPlan {
  if (!['exited', 'live-or-reused', 'unconfirmed', 'unbound'].includes(owner)) {
    throw new Error('Invalid ownership observation');
  }
  const report = assessExecutionRecovery(facts, asOfUtc);
  const claim = report.claim;
  const run = report.runs.find(candidate => candidate.runId === claim?.runId && candidate.taskId === claim.taskId);
  const blockers = new Set<RecoveryRetirementBlocker>();

  if (!claim) {
    blockers.add('no-claim');
  } else if (!run) {
    blockers.add('orphan-claim');
  }
  if (owner !== 'exited') {
    blockers.add('owner-not-exited');
  }
  if (run) {
    const closure = planRecoveryClosure({ ...facts, claim: null }, run.runId, asOfUtc);
    if (run.state === 'unresolved' || (run.state === 'resolved' && closure.nondispatchedEffectIds.length)) {
      blockers.add('run-not-recoverable');
    }
    if (closure.blockers.includes('effect-unconfirmed')) {
      blockers.add('effect-unconfirmed');
    }
    if (closure.blockers.includes('detached-operation')) {
      blockers.add('detached-operation');
    }
  }
  return Object.freeze({
    schemaVersion: 1, role: 'ownership-retirement-plan', claim, owner, eligible: blockers.size === 0,
    blockers: Object.freeze([...blockers].sort()), evidenceSha256: report.evidenceSha256
  });
}

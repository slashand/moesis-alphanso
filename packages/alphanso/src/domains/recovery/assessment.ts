import { createHash } from 'node:crypto';
import type { RecoveryDetachedOperation, RecoveryEffectAssessment, RecoveryEffectDisposition, RecoveryEffectFacts, RecoveryFacts, RecoveryInspection, RecoveryOperationReference, RecoveryReport, RecoveryRunAssessment, RecoveryRunFacts, RecoveryWireFacts } from './contracts.js';
import { validateRecoveryFacts, validateRecoveryUtc } from './validation.js';

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function disposition(effect: RecoveryEffectFacts, operations: readonly RecoveryOperationReference[]): RecoveryEffectDisposition {
  if (operations.length > 1 || operations.some(operation => operation.relation !== 'bound')) {
    return 'binding-conflict';
  }
  const wire = operations[0];
  if (effect.observation === 'unknown') {
    return 'journal-unknown';
  }
  if (effect.observation === 'returned') {
    return effect.kind === 'infer' && !wire ? 'journal-only-returned' : 'recorded-returned';
  }
  if (effect.observation === 'not-dispatched') {
    return 'recorded-not-dispatched';
  }
  if (effect.kind !== 'infer') {
    return 'native-state-unconfirmed';
  }
  if (!wire) {
    return 'dispatch-unconfirmed';
  }
  if (wire.state === 'wire-response') {
    return 'wire-response-unadopted';
  }
  if (wire.state === 'not-dispatched') {
    return 'wire-not-dispatched';
  }
  return 'wire-outcome-unconfirmed';
}

function inspection(value: RecoveryEffectDisposition): RecoveryInspection {
  switch (value) {
    case 'binding-conflict':
    case 'journal-unknown':
    case 'wire-response-unadopted':
    case 'wire-not-dispatched':
      return 'compare-retained-evidence';
    case 'native-state-unconfirmed':
      return 'inspect-native-state';
    case 'dispatch-unconfirmed':
    case 'wire-outcome-unconfirmed':
      return 'inspect-wire-outcome';
    default:
      return 'none';
  }
}

function matches(run: RecoveryRunFacts, effect: RecoveryEffectFacts, wire: RecoveryWireFacts): boolean {
  const binding = wire.binding;
  const expected = run.binding;
  if (!expected || binding.kind !== 'task' || effect.kind !== 'infer' || wire.operationId !== effect.effectId ||
    binding.runId !== run.runId || binding.taskId !== run.taskId || binding.effectId !== effect.effectId ||
    binding.workspaceId !== expected.workspaceId || binding.conversationId !== expected.conversationId || binding.grantId !== expected.grantId ||
    binding.admissionId !== effect.admissionId || binding.inputSha256 !== effect.inputSha256 ||
    wire.providerFingerprint !== expected.providerFingerprint || wire.origin !== expected.origin) {
    return false;
  }
  if (effect.observation === 'not-dispatched') {
    return wire.state === 'not-dispatched';
  }
  if (effect.observation === 'returned') {
    const returned = effect.returnedWire;
    return wire.state === 'wire-response' && !!returned && returned.providerFingerprint === wire.providerFingerprint &&
      returned.requestSha256 === wire.requestSha256 && returned.responseSha256 === wire.responseSha256;
  }
  // Unknown journal outcomes must not be upgraded, even by stronger wire evidence.
  return true;
}

function operationReference(wire: RecoveryWireFacts, relation: RecoveryOperationReference['relation'], now: number): RecoveryOperationReference {
  return Object.freeze({
    operationId: wire.operationId, state: wire.state, owner: wire.owner, relation,
    deadlineElapsed: wire.deadlineUtc === null ? null : now >= Date.parse(wire.deadlineUtc)
  });
}

function ordered(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(ordered);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => compare(left, right)).map(([key, item]) => [key, ordered(item)]));
  }
  return value;
}

/** Compare exact, independently retained facts. No access to storage, providers, live claims or effect APIs.
 * A deadline is not process-death evidence. A wire response is not an adopted result. An absent
 * record is not proof of refusal. Even definitive historical refusal does not confer replay authority.
 */
export function assessExecutionRecovery(facts: RecoveryFacts, asOfUtc: string): RecoveryReport {
  validateRecoveryFacts(facts);
  validateRecoveryUtc(asOfUtc);
  const now = Date.parse(asOfUtc);
  const wire = [...facts.wire].sort((left, right) => compare(left.operationId, right.operationId));
  const runs = [...facts.runs].sort((left, right) => compare(left.runId, right.runId));
  const byEffect = new Map<string, RecoveryWireFacts[]>();
  const consumed = new Set<string>();
  for (const operation of wire) {
    if (operation.binding.kind === 'task') {
      const key = JSON.stringify([operation.binding.runId, operation.binding.effectId]);
      const entries = byEffect.get(key) ?? [];
      entries.push(operation);
      byEffect.set(key, entries);
    }
  }
  const claim = facts.claim ? Object.freeze({ runId: facts.claim.runId, taskId: facts.claim.taskId }) : null;
  const orphanClaim = !!claim && !runs.some(run => run.runId === claim.runId && run.taskId === claim.taskId);
  const assessments = runs.map((run): RecoveryRunAssessment => {
    const claimed = claim?.runId === run.runId && claim?.taskId === run.taskId;
    const effects = run.effects.map((effect): RecoveryEffectAssessment => {
      const operations = (byEffect.get(JSON.stringify([run.runId, effect.effectId])) ?? []).map(operation => {
        consumed.add(operation.operationId);
        return operationReference(operation, matches(run, effect, operation) ? 'bound' : 'conflicting', now);
      });
      const state = disposition(effect, operations);
      return Object.freeze({
        effectId: effect.effectId, kind: effect.kind, observation: effect.observation,
        disposition: state, inspection: inspection(state), operations: Object.freeze(operations)
      });
    });
    const state = run.state === 'unresolved' ? 'unresolved' : run.state === 'active' ? claimed ? 'claim-unconfirmed' : 'active-without-claim' : claimed ? 'terminal-claim-retained' : 'resolved';
    return Object.freeze({
      runId: run.runId, taskId: run.taskId, state: run.state, outcome: run.outcome,
      claim: claimed ? 'retained-unconfirmed' : 'none', disposition: state, effects: Object.freeze(effects)
    });
  });
  const detached: RecoveryDetachedOperation[] = [];
  for (const operation of wire) {
    if (consumed.has(operation.operationId)) {
      continue;
    }
    const binding = operation.binding;
    if (binding.kind === 'task') {
      detached.push(Object.freeze({ operation: operationReference(operation, 'unmatched', now), runId: binding.runId, taskId: binding.taskId, purpose: 'task' }));
    } else if (operation.state === 'unknown' || operation.state === 'prepared-unresolved') {
      detached.push(Object.freeze({ operation: operationReference(operation, 'native', now), runId: null, taskId: null, purpose: binding.purpose }));
    }
  }
  const journalRecoveryRequired = !!claim || runs.some(run => run.state !== 'resolved');
  const inspectionRequired = journalRecoveryRequired || detached.length > 0 || assessments.some(run => run.effects.some(effect => effect.inspection !== 'none'));
  // Canonicalize field order, not effect chronology. The timestamp affects deadline display only.
  const evidenceSha256 = createHash('sha256').update(JSON.stringify(ordered({ schemaVersion: 1, claim, runs, wire }))).digest('hex');
  return Object.freeze({
    schemaVersion: 1, role: 'read-only-recovery-assessment', asOfUtc, evidenceSha256,
    claim, orphanClaim, journalRecoveryRequired, inspectionRequired, runs: Object.freeze(assessments), detachedOperations: Object.freeze(detached)
  });
}

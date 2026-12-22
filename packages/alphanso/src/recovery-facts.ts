import type { RecoveryEffectFacts, RecoveryEffectObservation, RecoveryFacts, RecoveryRunFacts, RecoveryWireFacts } from './domains/recovery/index.js';
import type { ExternalOperationRecord } from './external-operations.js';
import type { ModelJournalInspection, ModelRunRecord } from './model-journal.js';

function runFacts(run: ModelRunRecord): RecoveryRunFacts {
  const identity = run.metadata.executionIdentity;
  const grant = run.metadata.authorityGrant;
  const binding = identity && grant ? {
    workspaceId: identity.workspaceId, conversationId: identity.conversationId,
    grantId: grant.id, providerFingerprint: grant.providerFingerprint, origin: grant.origin
  } : null;
  const observations = new Map(run.entries.filter(entry => entry.type === 'observed').map(entry => [entry.effect!.effectId, entry]));
  const effects: RecoveryEffectFacts[] = run.entries.filter(entry => entry.type === 'prepared').map(entry => {
    const effect = entry.effect!;
    const observed = observations.get(effect.effectId);
    const facts = observed?.inferenceFacts;
    return {
      effectId: effect.effectId, kind: effect.kind, admissionId: entry.admissionId!, inputSha256: effect.inputSha256,
      observation: (observed?.outcome as RecoveryEffectObservation | undefined) ?? null,
      returnedWire: facts ? { providerFingerprint: facts.providerFingerprint, requestSha256: facts.requestSha256, responseSha256: facts.responseSha256 } : null
    };
  });
  return { runId: run.runId, taskId: run.taskId, state: run.state, outcome: run.outcome ?? null, binding, effects };
}

function wireFacts(record: ExternalOperationRecord): RecoveryWireFacts {
  const { intent, handoff } = record.prepared;
  const binding = intent.binding.kind === 'task' ? {
    kind: 'task' as const, runId: intent.binding.execution.id, taskId: intent.binding.execution.taskId,
    workspaceId: intent.binding.execution.workspaceId, conversationId: intent.binding.execution.conversationId,
    effectId: intent.binding.effectId, admissionId: intent.binding.admissionId, grantId: intent.binding.grantId, inputSha256: intent.binding.inputSha256
  } : { kind: 'native' as const, purpose: intent.binding.purpose };
  const observation = record.observation?.outcome;
  return {
    operationId: intent.operationId, binding, origin: intent.origin, providerFingerprint: intent.providerFingerprint,
    requestSha256: intent.requestSha256, state: record.state, responseSha256: observation?.kind === 'wire-response' ? observation.responseSha256 : null,
    owner: handoff ? record.worker?.role === 'worker' ? 'worker-claimed' : record.worker?.role === 'abandoned' ? 'abandon-claimed' : 'handoff-prepared' : 'direct',
    deadlineUtc: handoff?.deadlineUtc ?? null
  };
}

/** Product adapter: project validated records without copying private content or authority commitments. */
export function projectRecoveryFacts(history: ModelJournalInspection, external: readonly ExternalOperationRecord[]): RecoveryFacts {
  return { schemaVersion: 1, claim: history.active, runs: history.records.map(runFacts), wire: external.map(wireFacts) };
}

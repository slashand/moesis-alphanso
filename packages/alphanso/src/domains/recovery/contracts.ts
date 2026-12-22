/** Recovery facts are supplied by trusted adapters after validating their original retained records. */
export type RecoveryBinding = Readonly<{
  conversationId: string;
  grantId: string;
  origin: string;
  providerFingerprint: string;
  workspaceId: string;
}>;

/** A retained reference is not an execution claim or a liveness attestation. */
export type RecoveryClaim = Readonly<{
  runId: string;
  taskId: string;
}>;

export type RecoveryEffectKind = 'infer' | 'plan' | 'apply' | 'verify';
export type RecoveryEffectObservation = 'returned' | 'not-dispatched' | 'unknown';

/** The digest fields describe accepted journal metadata, not the underlying model content. */
export type RecoveryEffectFacts = Readonly<{
  admissionId: string;
  effectId: string;
  inputSha256: string;
  kind: RecoveryEffectKind;
  observation: RecoveryEffectObservation | null;
  returnedWire: Readonly<{
    providerFingerprint: string;
    requestSha256: string;
    responseSha256: string;
  }> | null;
}>;

export type RecoveryRunState = 'active' | 'resolved' | 'unresolved';
export type RecoveryRunOutcome = 'review-ready' | 'paused' | 'cancelled' | 'blocked' | 'limit' | 'unknown' | 'failed';

export type RecoveryRunFacts = Readonly<{
  binding: RecoveryBinding | null;
  effects: readonly RecoveryEffectFacts[];
  outcome: RecoveryRunOutcome | null;
  runId: string;
  state: RecoveryRunState;
  taskId: string;
}>;

export type RecoveryWireState = 'prepared-unresolved' | 'not-dispatched' | 'unknown' | 'wire-response';
export type RecoveryWireOwner = 'direct' | 'handoff-prepared' | 'worker-claimed' | 'abandon-claimed';

/** No original request, response, capability, PID, filesystem path or user content is required. */
export type RecoveryWireFacts = Readonly<{
  binding: Readonly<{
    admissionId: string;
    conversationId: string;
    effectId: string;
    grantId: string;
    inputSha256: string;
    kind: 'task';
    runId: string;
    taskId: string;
    workspaceId: string;
  } | {
    kind: 'native';
    purpose: 'manual-text' | 'model-inventory';
  }>;
  deadlineUtc: string | null;
  operationId: string;
  origin: string;
  owner: RecoveryWireOwner;
  providerFingerprint: string;
  requestSha256: string;
  responseSha256: string | null;
  state: RecoveryWireState;
}>;

/** A bounded pair of journal and wire snapshots. Their provenance and consistency are adapter obligations. */
export type RecoveryFacts = Readonly<{
  claim: RecoveryClaim | null;
  runs: readonly RecoveryRunFacts[];
  schemaVersion: 1;
  wire: readonly RecoveryWireFacts[];
}>;

export type RecoveryEffectDisposition = 'binding-conflict' | 'dispatch-unconfirmed' | 'journal-only-returned' | 'journal-unknown' |
  'native-state-unconfirmed' | 'recorded-not-dispatched' | 'recorded-returned' | 'wire-not-dispatched' |
  'wire-outcome-unconfirmed' | 'wire-response-unadopted';

/** Recommendations are inspection obligations only. None may initiate, resume or replay an effect. */
export type RecoveryInspection = 'compare-retained-evidence' | 'inspect-native-state' | 'inspect-wire-outcome' | 'none';

export type RecoveryOperationReference = Readonly<{
  deadlineElapsed: boolean | null;
  operationId: string;
  owner: RecoveryWireOwner;
  relation: 'bound' | 'conflicting' | 'unmatched' | 'native';
  state: RecoveryWireState;
}>;

export type RecoveryEffectAssessment = Readonly<{
  disposition: RecoveryEffectDisposition;
  effectId: string;
  inspection: RecoveryInspection;
  kind: RecoveryEffectKind;
  observation: RecoveryEffectObservation | null;
  operations: readonly RecoveryOperationReference[];
}>;

export type RecoveryRunAssessment = Readonly<{
  claim: 'none' | 'retained-unconfirmed';
  disposition: 'active-without-claim' | 'claim-unconfirmed' | 'resolved' | 'terminal-claim-retained' | 'unresolved';
  effects: readonly RecoveryEffectAssessment[];
  outcome: RecoveryRunOutcome | null;
  runId: string;
  state: RecoveryRunState;
  taskId: string;
}>;

export type RecoveryDetachedOperation = Readonly<{
  operation: RecoveryOperationReference;
  purpose: 'task' | 'manual-text' | 'model-inventory';
  runId: string | null;
  taskId: string | null;
}>;

/** Advisory diagnosis, not permission, remote completion proof or an authenticated receipt. */
export type RecoveryReport = Readonly<{
  asOfUtc: string;
  claim: RecoveryClaim | null;
  detachedOperations: readonly RecoveryDetachedOperation[];
  evidenceSha256: string;
  inspectionRequired: boolean;
  journalRecoveryRequired: boolean;
  orphanClaim: boolean;
  role: 'read-only-recovery-assessment';
  runs: readonly RecoveryRunAssessment[];
  schemaVersion: 1;
}>;

export type RecoveryClosureBlocker = 'claim-present' | 'detached-operation' | 'effect-unconfirmed' | 'not-active';

/** A portable proposal. Eligibility is not authority, quiescence proof or permission to retire a claim. */
export type RecoveryClosurePlan = Readonly<{
  blockers: readonly RecoveryClosureBlocker[];
  eligible: boolean;
  evidenceSha256: string;
  nondispatchedEffectIds: readonly string[];
  role: 'recovery-closure-plan';
  runId: string;
  schemaVersion: 1;
  taskId: string;
}>;

/** Trusted host observation, not a lease, authority token or permission to signal a process. */
export type RecoveryOwnerObservation = 'exited' | 'live-or-reused' | 'unconfirmed' | 'unbound';

export type RecoveryRetirementBlocker = 'no-claim' | 'orphan-claim' | 'owner-not-exited' | 'run-not-recoverable' | 'effect-unconfirmed' | 'detached-operation';

/** Advisory process-exit retirement plan. Only a host can establish exit and enforce exclusion. */
export type RecoveryRetirementPlan = Readonly<{
  blockers: readonly RecoveryRetirementBlocker[];
  claim: RecoveryClaim | null;
  eligible: boolean;
  evidenceSha256: string;
  owner: RecoveryOwnerObservation;
  role: 'ownership-retirement-plan';
  schemaVersion: 1;
}>;

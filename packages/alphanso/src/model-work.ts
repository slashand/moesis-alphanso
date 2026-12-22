import type { EvidenceKind, Snapshot, Task } from './protocol.js';

export type ModelWorkPhase = 'planning' | 'repairing';
export type ModelWorkOutcome = 'review-ready' | 'paused' | 'cancelled' | 'blocked' | 'limit' | 'unknown' | 'failed';
export type ModelWorkResult = {
  outcome: ModelWorkOutcome;
  reason: string;
  iterations: number;
  repairs: number
};
export type ModelWorkObservation = {
  task: Task;
  blockers: string[];
  context: string;
  /** Actual host verification adapters, not capabilities promised by a model. Defaults to native compiler evidence. */
  availableEvidence?: EvidenceKind[];
  /** Host fingerprint of an actual current failed verification, excluding only volatile
   * response identity. This advisory progress signal cannot stand in for failed evidence. */
  verificationFailure?: Readonly<{
    kind: 'compiler' | 'tests';
    fingerprint: string
  }>;
};
export type ModelWorkEffect = {
  runId: string;
  taskId: string;
  effectId: string;
  kind: 'infer' | 'plan' | 'apply' | 'verify';
  snapshot: Snapshot;
  prerequisiteSha256?: string;
  inputSha256: string;
};
export type ModelWorkAdmission = {
  id: string;
  effect: ModelWorkEffect;
  /** Separate host authorization; Task.authority.egress remains denied. Never derived from a model response. */
  inference?: {
    allowed: true;
    origin: string;
    providerFingerprint: string
  };
};
/** Host-observed transport metadata, not accepted engineering evidence, billing or a pinned model revision. */
export type ModelInferenceFacts = {
  schemaVersion: 1;
  providerFingerprint: string;
  requestedModel: string;
  providerReportedModel: string;
  effectInputSha256: string;
  requestSha256: string;
  responseSha256: string;
  resultArtifactSha256: string;
  elapsedMs: number;
  observedUtc: string;
  usage?: {
    inputTokens: number;
    outputTokens: number
  }
};
export type ModelWorkJournalEntry = {
  runId: string;
  taskId: string;
  sequence: number;
  type: 'started' | 'prepared' | 'observed' | 'stopped';
  effect?: ModelWorkEffect;
  admissionId?: string;
  outcome?: string;
  artifactSha256?: string;
  reason?: string;
  inferenceFacts?: ModelInferenceFacts;
};

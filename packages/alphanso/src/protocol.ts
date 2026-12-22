import type { ModelInferenceFacts } from './model-work.js';
import type { EngineeringIntentCorrection } from './engineering-intent.js';

/** Portable data only: neither IDE objects nor provider credentials cross this boundary. */
export type TaskPolicy = 'inspect' | 'plan' | 'implement' | 'review';
export type TaskState = 'planning' | 'executing' | 'verifying' | 'repairing' | 'review-ready' | 'paused' | 'cancelled';
export type Action = 'inspect' | 'check' | 'edit' | 'execute';
export type EvidenceKind = 'compiler' | 'tests' | 'visual' | 'review' | 'plan';
export type Snapshot = {
  uri: string;
  documentVersion: number;
  sourceSha256: string;
  toolSha256: string;
  analysisTarget: string;
  contextSha256: string;
};
export type Evidence = {
  id: string;
  kind: EvidenceKind;
  snapshot: Snapshot;
  outcome: 'passed' | 'failed' | 'unknown';
  tool: string;
  observedUtc: string;
  receipt: string;
  artifactSha256?: string;
  prerequisiteSha256?: string;
};
export type Authority = {
  actions: Action[];
  files: string[];
  egress: 'denied';
  fileKeys?: Record<string, string>
};
/** Captured read-only provenance; never an imported permission or source/evidence payload. */
export type ReadContextReference = Readonly<{
  uri: string;
  sourceSha256: string;
  byteLength: number
}>;
/** Untrusted dialogue and host-supplied transport references, never engineering evidence or permission. The ID is the originating run ID. */
export type DiscussionTurn = Readonly<{
  id: string;
  question: string;
  answer: string;
  snapshot: Snapshot;
  prerequisiteSha256?: string;
  origin: string;
  inferenceFacts: ModelInferenceFacts
}>;
export type WorkPackageMembership = Readonly<{
  id: string;
  key: string
}>;
export type Task = {
  id: string;
  objective: string;
  policy: TaskPolicy;
  authority: Authority;
  /** Store-assigned revocation revision. Absence denotes legacy revision zero. */
  authorityRevision?: number;
  state: TaskState;
  snapshot: Snapshot;
  requiredEvidence: EvidenceKind[];
  evidence: Evidence[];
  reason?: string;
  workspace?: {
    plan: string;
    notes: {
      id: string;
      text: string;
      observedUtc: string
    }[];
    readContext?: readonly ReadContextReference[];
    discussion?: readonly DiscussionTurn[];
    /** Developer interpretation only; never source/effect authority or acceptance evidence. */
    intentCorrection?: EngineeringIntentCorrection
  };
  /** Immutable prerequisites; each requires current declared acceptance, never inherited authority. */
  prerequisites?: string[];
  prerequisiteSha256?: string;
  /** Captured requirements changed only by explicit task-profile correction; never provider or effect authority. */
  intelligence?: IntelligenceProfile;
  /** Positive change marker; absence is the unchanged legacy revision zero. */
  intelligenceRevision?: number;
  /** Optional grouping reference only; not hierarchy, delegated authority or aggregate acceptance. */
  workPackage?: WorkPackageMembership;
  /** The developer's purpose for this task (schema 2), a label only: it grants nothing and selects nothing by itself. */
  purpose?: string;
};
export type Provider = {
  id: string;
  label: string;
  adapter: 'simulator' | 'ollama' | 'openai-chat-local' | 'openai-responses-local' | 'openai-responses' | 'openai-chat' | 'anthropic-messages' | 'gemini-generate-content';
  model: string;
  capabilities: ('text' | 'tools' | 'image-input')[];
  reasoning: ('low' | 'medium' | 'high')[];
  purpose: 'simulation' | 'inference';
  /** No credentials: endpoint policies are adapter-specific and validated before every dispatch. */
  endpoint?: string;
  /** The connection that supplies this provider's address and credential (schema 2). Its adapter and endpoint match. */
  connection?: string;
};
/**
 * Where models run and the credential used there (schema 2). One connection supplies any number of providers, one per
 * model, and any number of profiles, without duplicating its secret. The secret itself is held by the host, never here.
 */
export type Connection = {
  id: string;
  label: string;
  adapter: Exclude<Provider['adapter'], 'simulator'>;
  endpoint?: string;
  /** Advances whenever the destination changes; a credential saved for an earlier revision is never sent. */
  credentialRevision: number;
};
export type RouteRequest = {
  capabilities: Provider['capabilities'];
  reasoning?: Provider['reasoning'][number];
  pinnedProvider?: string;
  /** Unordered explicit eligibility set; absence preserves unrestricted selection, never an execution grant. */
  providerPool?: string[];
  /** Transport preference among eligible measured routes, never a model-quality or dispatch grant. */
  routingPreference?: 'reliability-first' | 'latency-first'
};
export type IntelligenceProfile = {
  id: string;
  label: string;
  intent: TaskPolicy;
  capabilities: Provider['capabilities'];
  reasoning?: Provider['reasoning'][number];
  pinnedProvider?: string;
  providerPool?: string[];
  routingPreference?: 'reliability-first' | 'latency-first';
  /**
   * What the developer uses this profile for (schema 2): labels such as Coding or Database migration. Purpose
   * describes intent only. `intent` remains the enforced rights; capability, permission and entitlement stay separate.
   */
  purposes?: string[];
  /** Standing instructions sent with each request of this profile (schema 2). */
  instructions?: string;
  /** A disabled profile is kept but never selected (schema 2). */
  disabled?: true;
  /** Same-domain profiles to try, in order, when this profile cannot serve (schema 2); each must have the same rights. */
  fallback?: string[];
  /** Execution limits of this profile (schema 2). */
  limits?: {
    maximumOutputTokens?: number;
    timeoutSeconds?: number
  };
};
export type Configuration = {
  profiles: Record<string, IntelligenceProfile>;
  providerTests: Record<string, {
    fingerprint: string;
    /** `unverified`: the provider answered nothing that confirms or refutes the model, such as a service without a list. */
    outcome: 'passed' | 'failed' | 'unverified';
    observedUtc: string;
    message: string
  }>;
  /** Schema 2. */
  connections: Record<string, Connection>;
  /**
   * Schema 2. When the developer last cleared what was learned about each profile: outcomes of tasks created before
   * then no longer influence routing. Learning itself is derived from verified task outcomes, never stored separately.
   */
  learningClearedUtc: Record<string, string>;
};
export type BudgetLane = 'implementation' | 'verification' | 'repair';
export type Reservation = {
  id: string;
  taskId: string;
  lane: BudgetLane;
  maximum: string;
  protectedAllocation: string;
  state: 'reserved' | 'dispatched' | 'unknown' | 'settled' | 'released';
  actual?: string;
};
export type Ledger = {
  unit: 'USD_MICRO';
  limit: string;
  settled: string;
  verificationReserve: string;
  repairReserve: string;
  reservations: Record<string, Reservation>;
  events: {
    commandId: string;
    revision: number;
    operation: 'reserve' | 'dispatch' | 'unknown' | 'release' | 'settle' | 'cancel';
    id: string;
    maximum?: string;
    actual?: string;
    lane?: BudgetLane
  }[];
};
export type StoreState = {
  /** Version 1 stores are read and upgraded in memory; the first write keeps a rollback copy (see `FileStore`). */
  schemaVersion: 2;
  revision: number;
  tasks: Record<string, Task>;
  providers: Record<string, Provider>;
  /** Store-assigned provider revisions, including removal tombstones. */
  providerRevisions?: Record<string, number>;
  ledger: Ledger;
  appliedCommands: Record<string, {
    hash: string;
    revision: number
  }>;
  configuration: Configuration;
};
export type Command =
  | {
    type: 'create';
    task: Task;
    profileId?: string
  }
  | {
    type: 'create-package';
    packageId: string;
    items: readonly {
      key: string;
      task: Task;
      profileId?: string
    }[]
  }
  | {
    type: 'snapshot';
    taskId: string;
    snapshot: Snapshot
  }
  | {
    type: 'set-read-context';
    taskId: string;
    readContext: readonly ReadContextReference[];
    snapshot: Snapshot
  }
  | {
    type: 'append-discussion';
    taskId: string;
    turn: DiscussionTurn
  }
  | {
    type: 'set-task-profile';
    taskId: string;
    profileId: string | null
  }
  | {
    type: 'set-task-intent';
    taskId: string;
    correction: EngineeringIntentCorrection | null;
    expectedCorrection: string | null
  }
  | {
    type: 'evidence';
    taskId: string;
    evidence: Evidence
  }
  | {
    type: 'verification';
    taskId: string;
    evidence: Evidence
  }
  | {
    type: 'advance';
    taskId: string
  }
  | {
    type: 'pause';
    taskId: string;
    reason: string
  }
  | {
    type: 'resume';
    taskId: string
  }
  | {
    type: 'cancel';
    taskId: string
  }
  | {
    type: 'provider';
    provider: Provider;
    expectedEntry?: string | null
  }
  | {
    type: 'configuration-add';
    providers: Provider[];
    profiles: IntelligenceProfile[]
  }
  | {
    type: 'provider-remove';
    providerId: string
  }
  | {
    type: 'provider-test';
    providerId: string;
    fingerprint: string;
    outcome: 'passed' | 'failed' | 'unverified';
    observedUtc: string;
    message: string
  }
  | {
    type: 'profile';
    profile: IntelligenceProfile;
    expectedEntry?: string | null
  }
  | {
    type: 'connection';
    connection: Connection;
    expectedEntry?: string | null
  }
  | {
    type: 'connection-remove';
    connectionId: string
  }
  | {
    /** Forget what verified outcomes taught about one profile, or about all profiles when no profile is named. */
    type: 'learning-clear';
    profileId?: string;
    observedUtc: string
  }
  | {
    type: 'profile-remove';
    profileId: string
  }
  | {
    type: 'budget';
    limit: string;
    verificationReserve: string;
    repairReserve: string
  }
  | {
    type: 'plan';
    taskId: string;
    text: string
  }
  | {
    type: 'note';
    taskId: string;
    id: string;
    text: string;
    observedUtc: string
  }
  | {
    type: 'reserve';
    id: string;
    taskId: string;
    lane: BudgetLane;
    maximum: string
  }
  | {
    type: 'dispatch' | 'unknown' | 'release';
    id: string
  }
  | {
    type: 'settle';
    id: string;
    actual: string
  };
export type Envelope = {
  id: string;
  expectedRevision: number;
  command: Command
};

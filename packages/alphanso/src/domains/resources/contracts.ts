/**
 * Version-one resource ownership and storage-policy contracts.
 *
 * Every value is plain, immutable data. Identifiers match `^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$`; digests are lowercase
 * SHA-256 hex; timestamps are host-supplied UTC instants `YYYY-MM-DDTHH:mm:ss.sssZ`. Timestamps are policy inputs only:
 * they never prove process exit, completion or ownership. No contract in this domain grants filesystem, process or
 * deletion authority; the host owns every effect and must revalidate physical facts at effect time.
 */

/** Observed writer activity at one physical observation. `unknown` never implies idle. */
export type ResourceActivity = 'idle' | 'unknown' | 'writing';

/** Trusted host binding of an intended resource to its observed physical identity and writer. */
export type ResourceAllocationBoundEvent = ResourceEventEnvelope & Readonly<{
  identity: ResourceIdentity;
  resourceId: string;
  type: 'allocation-bound';
  writerId: string;
}>;

/** Allocation intent for one resource: recorded before the host creates any bytes. */
export type ResourceAllocationIntendedEvent = ResourceEventEnvelope & Readonly<{
  assignmentId: string | null;
  category: ResourceCategory;
  ownerId: string | null;
  projectId: string | null;
  provenanceSha256: string | null;
  purpose: string;
  relativePath: string;
  reproducibility: ResourceReproducibility;
  resourceId: string;
  retention: ResourceRetentionClass;
  rootId: string;
  runId: string | null;
  scratch: boolean;
  type: 'allocation-intended';
}>;

/** Storage category. Every policy assigns or explicitly disables each category. */
export type ResourceCategory = 'build' | 'cache' | 'checkpoint' | 'evidence' | 'log' | 'model' | 'recovery' | 'session' | 'temporary' | 'workspace';

/** One category's explicit storage decision: a root with a retention rule, or disabled with no substitute root. */
export type ResourceCategoryAssignment = Readonly<{
  category: ResourceCategory;
  retention: ResourceRetentionRule;
  rootId: string;
  status: 'assigned';
}> | Readonly<{
  category: ResourceCategory;
  status: 'disabled';
}>;

/** A position in one registry's verified event chain. Retain it independently to detect rewritten or truncated history. */
export type ResourceCheckpoint = Readonly<{
  sequence: number;
  sha256: string;
}>;

/** A writer finished with a confirmed outcome. `failed` is still a confirmed outcome, not an uncertain one. */
export type ResourceCompletedEvent = ResourceEventEnvelope & Readonly<{
  outcome: ResourceOutcome;
  outcomeEvidenceSha256: string | null;
  resourceId: string;
  type: 'resource-completed';
}>;

/**
 * Closed, hash-bound, append-only registry event. Sequence 0 is always `registry-created`. The three `reclamation-*`
 * kinds extend the W05 set; every W05 event keeps its exact canonical encoding and digest.
 */
export type ResourceEvent = ResourceAllocationBoundEvent | ResourceAllocationIntendedEvent | ResourceCompletedEvent | ResourceObservedEvent | ResourceReclamationCompletedEvent | ResourceReclamationIntendedEvent | ResourceReclamationUncertainEvent | ResourceReferenceAttachedEvent | ResourceReferenceDetachedEvent | ResourceRegistryCreatedEvent | ResourceUncertainEvent;

/**
 * Members common to every event. `previousSha256` is null only for sequence 0. `sha256` is the SHA-256 of the canonical
 * encoding of every other member (see `encodeResourceEvent`), so member order in an input never changes a digest.
 */
export type ResourceEventEnvelope = Readonly<{
  at: string;
  policySha256: string;
  previousSha256: string | null;
  realm: string;
  registryId: string;
  schemaVersion: 1;
  sequence: number;
  sha256: string;
}>;

/**
 * Exact host-supplied facts for one transition, admitted only from `expected`, the caller's observed head.
 * `allocation-intended` derives its root from the registry policy; callers never supply a root or absolute path.
 */
export type ResourceEventInput = Readonly<{
  assignmentId: string | null;
  at: string;
  category: ResourceCategory;
  expected: ResourceCheckpoint;
  ownerId: string | null;
  projectId: string | null;
  provenanceSha256: string | null;
  purpose: string;
  relativePath: string;
  reproducibility: ResourceReproducibility;
  resourceId: string;
  retention: ResourceRetentionClass;
  runId: string | null;
  scratch: boolean;
  type: 'allocation-intended';
}> | Readonly<{
  at: string;
  expected: ResourceCheckpoint;
  identity: ResourceIdentity;
  resourceId: string;
  type: 'allocation-bound';
  writerId: string;
}> | Readonly<{
  activity: ResourceActivity;
  at: string;
  completeness: ResourceObservationCompleteness;
  entries: number | null;
  expected: ResourceCheckpoint;
  identity: ResourceIdentity;
  logicalBytes: number | null;
  physicalBytes: number | null;
  resourceId: string;
  type: 'resource-observed';
}> | Readonly<{
  at: string;
  expected: ResourceCheckpoint;
  holderId: string;
  referenceId: string;
  resourceId: string;
  type: 'reference-attached' | 'reference-detached';
}> | Readonly<{
  at: string;
  expected: ResourceCheckpoint;
  outcome: ResourceOutcome;
  outcomeEvidenceSha256: string | null;
  resourceId: string;
  type: 'resource-completed';
}> | Readonly<{
  at: string;
  expected: ResourceCheckpoint;
  reason: ResourceUncertaintyReason;
  resourceId: string;
  type: 'resource-uncertain';
}> | Readonly<{
  at: string;
  collectionId: string;
  entries: number;
  expected: ResourceCheckpoint;
  identity: ResourceIdentity;
  inventorySha256: string;
  logicalBytes: number;
  resourceId: string;
  type: 'reclamation-intended';
}> | Readonly<{
  at: string;
  collectionId: string;
  expected: ResourceCheckpoint;
  identity: ResourceIdentity;
  resourceId: string;
  result: ResourceReclamationResult;
  type: 'reclamation-completed';
}> | Readonly<{
  at: string;
  collectionId: string;
  expected: ResourceCheckpoint;
  reason: ResourceReclamationUncertaintyReason;
  resourceId: string;
  type: 'reclamation-uncertain';
}>;

/** Opaque, stable host tokens identifying the observed root and resource (for example volume and file identities). */
export type ResourceIdentity = Readonly<{
  resourceToken: string;
  rootToken: string;
}>;

/** Lifecycle: `intended` → `active` → `completed`, or `intended`/`active` → `uncertain`. No state returns to an earlier one. */
export type ResourceLifecycleState = 'active' | 'completed' | 'intended' | 'uncertain';

/**
 * Last recorded physical observation. `complete` gives exact logical bytes and entries; `partial` gives lower bounds;
 * `unknown` gives neither. Logical bytes never claim physical allocation; `physicalBytes` is null unless observed.
 */
export type ResourceObservation = Readonly<{
  activity: ResourceActivity;
  completeness: ResourceObservationCompleteness;
  entries: number | null;
  logicalBytes: number | null;
  observedAt: string | null;
  physicalBytes: number | null;
  sequence: number | null;
}>;

export type ResourceObservationCompleteness = 'complete' | 'partial' | 'unknown';

/** A bounded observation of an allocated resource with the same physical identity it was bound to. */
export type ResourceObservedEvent = ResourceEventEnvelope & Readonly<{
  activity: ResourceActivity;
  completeness: ResourceObservationCompleteness;
  entries: number | null;
  identity: ResourceIdentity;
  logicalBytes: number | null;
  physicalBytes: number | null;
  resourceId: string;
  type: 'resource-observed';
}>;

export type ResourceOutcome = 'failed' | 'succeeded';

/** Lexical placement only: never proof of physical containment. The host verifies root identity, components and links at effect time. */
export type ResourcePlacement = Readonly<{
  category: ResourceCategory;
  path: string;
  relativePath: string;
  rootId: string;
  status: 'placed';
}> | Readonly<{
  category: ResourceCategory;
  status: 'disabled';
}> | Readonly<{
  reason: ResourcePlacementRefusal;
  status: 'refused';
}>;

export type ResourcePlacementRefusal = 'invalid-category' | 'invalid-path' | 'path-too-long';

/** The exact policy a record or registry is bound to. */
export type ResourcePolicyIdentity = Readonly<{
  policyId: string;
  sha256: string;
}>;

/**
 * Advisory accounting quantity. `exact`: every contribution was completely observed. `lower-bound`: some contributions
 * were partial or unknown. `unknown`: nothing measured. `overflow`: the sum left the safe-integer range; no value is rounded.
 */
export type ResourceQuantity = Readonly<{
  state: 'exact' | 'lower-bound' | 'overflow' | 'unknown';
  value: number | null;
}>;

/**
 * Derived reclamation facts of one resource. `sequence`, `observedAt` (the fresh observation time), identity, inventory
 * digest and measurements are those of the one-use `reclamation-intended` claim and never change. `pending`: claimed,
 * no terminal fact. `uncertain`: the collector recorded an interrupted, refused or ambiguous effect; it is never
 * redispatched automatically. `completed`: `removed` by the claiming collector or `absent-observed` at restart, with no
 * claim about who removed it. `uncertainty` keeps the reason of an uncertain claim later reconciled by observed absence.
 */
export type ResourceReclamation = Readonly<{
  collectionId: string;
  entries: number;
  identity: ResourceIdentity;
  inventorySha256: string;
  logicalBytes: number;
  observedAt: string;
  result: ResourceReclamationResult | null;
  sequence: number;
  settledAt: string | null;
  state: ResourceReclamationState;
  uncertainty: ResourceReclamationUncertaintyReason | null;
}>;

/**
 * Terminal reclamation fact for an exact claim and identity. `removed` only from `pending`, by the collector that
 * observed its own removal and verified absence; `absent-observed` from `pending` or `uncertain` when the exact original
 * location was observed absent. A claim has at most one terminal event.
 */
export type ResourceReclamationCompletedEvent = ResourceEventEnvelope & Readonly<{
  collectionId: string;
  identity: ResourceIdentity;
  resourceId: string;
  result: ResourceReclamationResult;
  type: 'reclamation-completed';
}>;

/**
 * One-use reclamation claim with a unique collection ID. `at` is the fresh observation time. Admitted only from the
 * exact head for a completed resource with an exited writer, known owner, no references and the bound identity, whose
 * current recorded observation is complete, idle, after completion and equal to `entries` and `logicalBytes`, and whose
 * retention assessment is eligible. The claim also reserves registry capacity for one uncertainty and one terminal
 * record. The event records intent only; it never authorizes deletion by itself.
 */
export type ResourceReclamationIntendedEvent = ResourceEventEnvelope & Readonly<{
  collectionId: string;
  entries: number;
  identity: ResourceIdentity;
  inventorySha256: string;
  logicalBytes: number;
  resourceId: string;
  type: 'reclamation-intended';
}>;

export type ResourceReclamationResult = 'absent-observed' | 'removed';

export type ResourceReclamationState = 'completed' | 'pending' | 'uncertain';

/** A pending claim whose effect was refused, interrupted, partial or ambiguous. Only observed absence settles it later. */
export type ResourceReclamationUncertainEvent = ResourceEventEnvelope & Readonly<{
  collectionId: string;
  reason: ResourceReclamationUncertaintyReason;
  resourceId: string;
  type: 'reclamation-uncertain';
}>;

export type ResourceReclamationUncertaintyReason = 'anchor-unavailable' | 'effect-interrupted' | 'identity-changed' | 'inventory-changed' | 'observation-incomplete' | 'partial-removal' | 'publication-ambiguous' | 'removal-refused' | 'root-unavailable';

/**
 * One registered resource. Identity, realm, policy, root, path, category, owner, scope, purpose, provenance, retention
 * class and reproducibility never change within the resource's lifetime. `ownerId` null means unknown ownership.
 * `reclamation` is null until a reclamation claim; W05 records without the member normalize to null.
 */
export type ResourceRecord = Readonly<{
  assignmentId: string | null;
  category: ResourceCategory;
  completedAt: string | null;
  createdAt: string;
  identity: ResourceIdentity | null;
  observation: ResourceObservation;
  outcome: ResourceOutcome | null;
  outcomeEvidenceSha256: string | null;
  ownerId: string | null;
  policy: ResourcePolicyIdentity;
  projectId: string | null;
  provenanceSha256: string | null;
  purpose: string;
  realm: string;
  reclamation: ResourceReclamation | null;
  references: readonly ResourceReference[];
  relativePath: string;
  reproducibility: ResourceReproducibility;
  resourceId: string;
  retention: ResourceRetentionClass;
  rootId: string;
  runId: string | null;
  schemaVersion: 1;
  scratch: boolean;
  state: ResourceLifecycleState;
  uncertainty: ResourceUncertaintyReason | null;
  updatedSequence: number;
  writer: ResourceWriter | null;
}>;

/** One stable, resource-scoped reference held by an explicit holder. Detach must name the same reference and holder. */
export type ResourceReference = Readonly<{
  holderId: string;
  referenceId: string;
}>;

export type ResourceReferenceAttachedEvent = ResourceEventEnvelope & Readonly<{
  holderId: string;
  referenceId: string;
  resourceId: string;
  type: 'reference-attached';
}>;

export type ResourceReferenceDetachedEvent = ResourceEventEnvelope & Readonly<{
  holderId: string;
  referenceId: string;
  resourceId: string;
  type: 'reference-detached';
}>;

/** Genesis. Binds the registry identity, realm and the complete normalized policy for the registry's lifetime. */
export type ResourceRegistryCreatedEvent = ResourceEventEnvelope & Readonly<{
  policy: ResourceStoragePolicy;
  type: 'registry-created';
}>;

/** Exact inputs for a new empty registry. */
export type ResourceRegistryGenesis = Readonly<{
  at: string;
  policy: ResourceStoragePolicy;
  registryId: string;
}>;

/**
 * Registry capacity of one snapshot. `reserved` is held for the uncertainty and terminal records of in-flight
 * reclamation claims; no unrelated event may consume it. `available` is what any other event may still use.
 */
export type ResourceRegistryCapacity = Readonly<{
  bytes: Readonly<{
    available: number;
    maximum: number;
    reserved: number;
    used: number;
  }>;
  events: Readonly<{
    available: number;
    maximum: number;
    reserved: number;
    used: number;
  }>;
}>;

export type ResourceRegistryRefusal = 'binding-mismatch' | 'capacity' | 'conflict' | 'invalid' | 'stale-checkpoint' | 'tampered' | 'transition';

/** Deeply frozen replay result. `resources` is ordered by resource ID; no record is ever dropped. */
export type ResourceRegistrySnapshot = Readonly<{
  eventBytes: number;
  events: number;
  head: ResourceCheckpoint;
  policy: ResourceStoragePolicy;
  policySha256: string;
  realm: string;
  registryId: string;
  resources: readonly ResourceRecord[];
  schemaVersion: 1;
}>;

/** One sealed event and the snapshot it produced. */
export type ResourceRegistryTransition = Readonly<{
  event: ResourceEvent;
  snapshot: ResourceRegistrySnapshot;
}>;

export type ResourceReproducibility = 'not-reproducible' | 'unknown' | 'verified';

/** Advisory result. `eligible` grants no removal; a collector must revalidate `identity` and `checkpoint` at effect time. */
export type ResourceRetentionAssessment = Readonly<{
  checkpoint: ResourceCheckpoint;
  disposition: ResourceRetentionDisposition;
  identity: ResourceIdentity | null;
  reasons: readonly ResourceRetentionReason[];
  registryId: string;
  resourceId: string;
  schemaVersion: 1;
}>;

/** Disposable content, reusable artifacts, retained evidence and protected state are always distinct. */
export type ResourceRetentionClass = 'disposable' | 'evidence' | 'protected' | 'reusable';

/** `reclaimed`: a completed reclamation; the record is history, never a fresh collection candidate. */
export type ResourceRetentionDisposition = 'eligible' | 'protected' | 'reclaimed' | 'retained' | 'unknown';

/** A fresh host observation supplied to retention assessment, taken against the registry head in `checkpoint`. */
export type ResourceRetentionObservation = Readonly<{
  activity: ResourceActivity;
  at: string;
  checkpoint: ResourceCheckpoint;
  completeness: ResourceObservationCompleteness;
  identity: ResourceIdentity | null;
}>;

export type ResourceRetentionReason = 'active-writer' | 'allocation-pending' | 'clock-inconsistent' | 'completed-confirmed' | 'evidence-class' | 'failed-diagnostics' | 'identity-mismatch' | 'live-references' | 'not-reproducible' | 'observation-incomplete' | 'outcome-uncertain' | 'owner-unknown' | 'protected-class' | 'reclaimed' | 'reclamation-pending' | 'reclamation-uncertain' | 'reproducibility-unknown' | 'retention-window' | 'reusable-retained' | 'scratch-allocation' | 'stale-observation' | 'unregistered' | 'verified-reproducible' | 'writer-activity';

/** Category retention rule. Reusable resources are never eligible unless `evictReusable`; failed outcomes are kept when `retainFailed`. */
export type ResourceRetentionRule = Readonly<{
  evictReusable: boolean;
  minimumRetentionMs: number;
  retainFailed: boolean;
}>;

/** Per-root usage with its configured limits. `unknown` when the measured usage cannot prove either result. */
export type ResourceRootUsage = Readonly<{
  limits: Readonly<{
    maximumEntries: number;
    maximumLogicalBytes: number;
  }>;
  rootId: string;
  status: 'exceeded' | 'unknown' | 'within';
  usage: ResourceUsage;
}>;

/** Absolute path syntax of every configured root. Windows comparison is case-insensitive. */
export type ResourceStorageDialect = 'posix' | 'windows';

/** Registry bounds selected by one policy, each within `resourceBounds`. */
export type ResourceStorageLimits = Readonly<{
  maximumEventBytes: number;
  maximumEvents: number;
  maximumLedgerBytes: number;
  maximumReferences: number;
  maximumResources: number;
}>;

/**
 * Owner-selected storage policy for one realm. All roots use the explicit `dialect`, never the executing machine's.
 * Arrays are canonically ordered by `rootId` and `category`. The policy digest binds every member.
 */
export type ResourceStoragePolicy = Readonly<{
  categories: readonly ResourceCategoryAssignment[];
  dialect: ResourceStorageDialect;
  limits: ResourceStorageLimits;
  policyId: string;
  realm: string;
  roots: readonly ResourceStorageRoot[];
  schemaVersion: 1;
}>;

/** One owner-selected root: a portable ID, an absolute path in the policy dialect and logical byte/entry limits. */
export type ResourceStorageRoot = Readonly<{
  maximumEntries: number;
  maximumLogicalBytes: number;
  path: string;
  rootId: string;
}>;

/** A failed or ambiguous allocation or writer outcome. Uncertain resources are retained; time or PIDs never resolve them. */
export type ResourceUncertainEvent = ResourceEventEnvelope & Readonly<{
  reason: ResourceUncertaintyReason;
  resourceId: string;
  type: 'resource-uncertain';
}>;

export type ResourceUncertaintyReason = 'allocation-ambiguous' | 'allocation-failed' | 'writer-ambiguous';

/**
 * Advisory accounting for a set of unique resources. `dispositions` classifies without a fresh observation:
 * `candidate` resources still require `assessResourceRetention` and host authorization before any effect.
 * Current occupancy counts a reclaimed resource as zero logical bytes and entries and its physical bytes as unmeasured;
 * a pending or uncertain claim makes its remaining bytes unknown, never zero. `reclamations.reclaimedLogicalBytes`
 * reports logical bytes observed before reclamation separately; it is not a measurement of freed physical capacity.
 */
export type ResourceUsage = Readonly<{
  dispositions: Readonly<{
    active: number;
    candidate: number;
    protected: number;
    reclaimed: number;
    retained: number;
    unknown: number;
  }>;
  entries: ResourceQuantity;
  logicalBytes: ResourceQuantity;
  observations: Readonly<{
    complete: number;
    partial: number;
    unknown: number;
  }>;
  physicalBytes: ResourceQuantity;
  reclamations: Readonly<{
    pending: number;
    reclaimedLogicalBytes: ResourceQuantity;
    uncertain: number;
  }>;
  resources: number;
}>;

/** One grouping key (null for an explicitly absent owner or scope) and its usage. */
export type ResourceUsageGroup = Readonly<{
  key: string | null;
  usage: ResourceUsage;
}>;

/** Deterministic projection of one snapshot. Groups are ordered by key with null first. */
export type ResourceUsageSummary = Readonly<{
  byAssignment: readonly ResourceUsageGroup[];
  byCategory: readonly ResourceUsageGroup[];
  byOwner: readonly ResourceUsageGroup[];
  byProject: readonly ResourceUsageGroup[];
  byRoot: readonly ResourceRootUsage[];
  byRun: readonly ResourceUsageGroup[];
  checkpoint: ResourceCheckpoint;
  registryId: string;
  schemaVersion: 1;
  total: ResourceUsage;
}>;

/** Writer bound at allocation. `exited` only after a confirmed completion; `unknown` after an ambiguous outcome. */
export type ResourceWriter = Readonly<{
  state: 'active' | 'exited' | 'unknown';
  writerId: string;
}>;

/** Hard upper bounds. A policy may choose lower registry limits; reaching a limit fails closed and keeps every record. */
export const resourceBounds = Object.freeze({
  maximumEventBytes: 64 * 1024,
  maximumEvents: 16_384,
  maximumLedgerBytes: 32 * 1024 * 1024,
  maximumPathBytes: 512,
  maximumPathSegments: 64,
  maximumReferences: 32,
  maximumResources: 4096,
  maximumRetentionMs: 10 * 366 * 24 * 60 * 60 * 1000,
  maximumRoots: 32,
  maximumTextLength: 256,
  maximumTokenLength: 256,
  minimumEventBytes: 4096,
  minimumEvents: 2,
  minimumLedgerBytes: 64 * 1024
});

/** Every category, in canonical order. */
export const resourceCategories: readonly ResourceCategory[] = Object.freeze(['build', 'cache', 'checkpoint', 'evidence', 'log', 'model', 'recovery', 'session', 'temporary', 'workspace'] as const);

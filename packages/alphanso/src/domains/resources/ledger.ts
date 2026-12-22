import type { ResourceActivity, ResourceAllocationIntendedEvent, ResourceCategory, ResourceCheckpoint, ResourceEvent, ResourceEventInput, ResourceIdentity, ResourceLifecycleState, ResourceObservation, ResourceObservationCompleteness, ResourceOutcome, ResourcePolicyIdentity, ResourceQuantity, ResourceReclamation, ResourceReclamationIntendedEvent, ResourceReclamationResult, ResourceReclamationState, ResourceReclamationUncertaintyReason, ResourceRecord, ResourceReference, ResourceRegistryCapacity, ResourceRegistryCreatedEvent, ResourceRegistryGenesis, ResourceRegistryRefusal, ResourceRegistrySnapshot, ResourceRegistryTransition, ResourceReproducibility, ResourceRetentionAssessment, ResourceRetentionClass, ResourceRetentionObservation, ResourceRetentionReason, ResourceRetentionRule, ResourceRootUsage, ResourceStoragePolicy, ResourceUncertaintyReason, ResourceUsage, ResourceUsageGroup, ResourceUsageSummary } from './contracts.js';
import { resourceBounds, resourceCategories } from './contracts.js';
import { normalizeResourceStoragePolicy, resolveResourcePlacement, resourcePolicyIdentity } from './policy.js';
import { booleanValue, canonicalJson, checkpoint, closedRecord, compareText, deepFreeze, digestOf, enumeration, identifier, identity, integer, nullableCount, nullableIdentifier, nullableSha256, nullableTimestamp, pathKey, plainArray, relativeResourcePath, sha256, text, timestamp, utf8Length } from './validation.js';

type AdvancedEvent = Exclude<ResourceEvent, ResourceAllocationIntendedEvent | ResourceRegistryCreatedEvent>;
type SpecificType = Exclude<ResourceEvent['type'], 'registry-created'>;

interface Accumulator {
  dispositions: {
    active: number;
    candidate: number;
    protected: number;
    reclaimed: number;
    retained: number;
    unknown: number;
  };
  entries: Measure;
  logical: Measure;
  observations: {
    complete: number;
    partial: number;
    unknown: number;
  };
  pending: number;
  physical: Measure;
  reclaimedLogical: Measure;
  resources: number;
  uncertain: number;
}

interface Claim {
  key: string;
  prefixes: readonly string[];
}

interface Measure {
  measured: number;
  overflow: boolean;
  sum: number;
}

/**
 * Mutable replay state; never exposed. Path claims are tombstones and are never released. A live physical identity
 * claim is released only by a completed reclamation. `reserved` is the capacity held for terminal records of every
 * in-flight reclamation claim.
 */
interface RegistryState {
  collections: Set<string>;
  eventBytes: number;
  events: number;
  head: ResourceCheckpoint;
  identities: Map<string, string>;
  paths: Map<string, string>;
  policy: ResourceStoragePolicy;
  policyIdentity: ResourcePolicyIdentity;
  prefixes: Set<string>;
  realm: string;
  registryId: string;
  reserved: Reservation;
  resources: Map<string, ResourceRecord>;
}

interface Reservation {
  bytes: number;
  events: number;
}

const activities: readonly ResourceActivity[] = Object.freeze(['idle', 'unknown', 'writing'] as const);
const completenesses: readonly ResourceObservationCompleteness[] = Object.freeze(['complete', 'partial', 'unknown'] as const);
const envelopeMembers = Object.freeze(['at', 'policySha256', 'previousSha256', 'realm', 'registryId', 'schemaVersion', 'sequence', 'sha256', 'type']);
const legacyRecordMembers = Object.freeze(['assignmentId', 'category', 'completedAt', 'createdAt', 'identity', 'observation', 'outcome', 'outcomeEvidenceSha256', 'ownerId', 'policy', 'projectId', 'provenanceSha256', 'purpose', 'realm', 'references', 'relativePath', 'reproducibility', 'resourceId', 'retention', 'rootId', 'runId', 'schemaVersion', 'scratch', 'state', 'uncertainty', 'updatedSequence', 'writer']);
const lifecycleStates: readonly ResourceLifecycleState[] = Object.freeze(['active', 'completed', 'intended', 'uncertain'] as const);
const noReservation: Reservation = Object.freeze({ bytes: 0, events: 0 });
const observationMembers = Object.freeze(['activity', 'completeness', 'entries', 'logicalBytes', 'observedAt', 'physicalBytes', 'sequence']);
const outcomes: readonly ResourceOutcome[] = Object.freeze(['failed', 'succeeded'] as const);
const placeholderSha256 = 'f'.repeat(64);
const reclamationMembers = Object.freeze(['collectionId', 'entries', 'identity', 'inventorySha256', 'logicalBytes', 'observedAt', 'result', 'sequence', 'settledAt', 'state', 'uncertainty']);
const reclamationResults: readonly ResourceReclamationResult[] = Object.freeze(['absent-observed', 'removed'] as const);
const reclamationStates: readonly ResourceReclamationState[] = Object.freeze(['completed', 'pending', 'uncertain'] as const);
const reclamationUncertaintyReasons: readonly ResourceReclamationUncertaintyReason[] = Object.freeze(['anchor-unavailable', 'effect-interrupted', 'identity-changed', 'inventory-changed', 'observation-incomplete', 'partial-removal', 'publication-ambiguous', 'removal-refused', 'root-unavailable'] as const);
const recordMembers = Object.freeze([...legacyRecordMembers, 'reclamation']);
const reproducibilities: readonly ResourceReproducibility[] = Object.freeze(['not-reproducible', 'unknown', 'verified'] as const);
const retentionClasses: readonly ResourceRetentionClass[] = Object.freeze(['disposable', 'evidence', 'protected', 'reusable'] as const);
const snapshotMembers = Object.freeze(['eventBytes', 'events', 'head', 'policy', 'policySha256', 'realm', 'registryId', 'resources', 'schemaVersion']);
const specificMembers: Readonly<Record<SpecificType, readonly string[]>> = Object.freeze({
  'allocation-bound': Object.freeze(['identity', 'resourceId', 'writerId']),
  'allocation-intended': Object.freeze(['assignmentId', 'category', 'ownerId', 'projectId', 'provenanceSha256', 'purpose', 'relativePath', 'reproducibility', 'resourceId', 'retention', 'runId', 'scratch']),
  'reclamation-completed': Object.freeze(['collectionId', 'identity', 'resourceId', 'result']),
  'reclamation-intended': Object.freeze(['collectionId', 'entries', 'identity', 'inventorySha256', 'logicalBytes', 'resourceId']),
  'reclamation-uncertain': Object.freeze(['collectionId', 'reason', 'resourceId']),
  'reference-attached': Object.freeze(['holderId', 'referenceId', 'resourceId']),
  'reference-detached': Object.freeze(['holderId', 'referenceId', 'resourceId']),
  'resource-completed': Object.freeze(['outcome', 'outcomeEvidenceSha256', 'resourceId']),
  'resource-observed': Object.freeze(['activity', 'completeness', 'entries', 'identity', 'logicalBytes', 'physicalBytes', 'resourceId']),
  'resource-uncertain': Object.freeze(['reason', 'resourceId'])
});
const uncertaintyReasons: readonly ResourceUncertaintyReason[] = Object.freeze(['allocation-ambiguous', 'allocation-failed', 'writer-ambiguous'] as const);
const unobserved: ResourceObservation = Object.freeze({ activity: 'unknown', completeness: 'unknown', entries: null, logicalBytes: null, observedAt: null, physicalBytes: null, sequence: null });

function accumulate(accumulator: Accumulator, record: ResourceRecord, rule: ResourceRetentionRule): void {
  const { observation, reclamation } = record;
  accumulator.resources += 1;
  accumulator.dispositions[usageDisposition(record, rule)] += 1;
  if (reclamation?.state === 'completed') {
    // Confirmed absence: zero current logical bytes and entries. Freed physical capacity is not measured.
    accumulator.observations.complete += 1;
    add(accumulator.logical, 0);
    add(accumulator.entries, 0);
    add(accumulator.reclaimedLogical, reclamation.logicalBytes);
    return;
  }

  if (reclamation) {
    // A pending or uncertain claim may have removed part of the content: remaining bytes are unknown, never zero.
    accumulator.observations.unknown += 1;
    if (reclamation.state === 'pending') {
      accumulator.pending += 1;
    } else {
      accumulator.uncertain += 1;
    }

    return;
  }

  accumulator.observations[observation.completeness] += 1;
  add(accumulator.logical, observation.logicalBytes);
  add(accumulator.entries, observation.entries);
  add(accumulator.physical, observation.physicalBytes);
}

function add(measure: Measure, value: number | null): void {
  if (value === null) {
    return;
  }

  measure.measured += 1;
  measure.sum += value;
  if (!Number.isSafeInteger(measure.sum)) {
    measure.overflow = true;
  }
}

function advanced(state: RegistryState, event: AdvancedEvent): ResourceRecord {
  const current = state.resources.get(event.resourceId);
  if (!current) {
    return refuse('transition', 'Resource event names an unregistered resource');
  }

  if (current.reclamation && event.type !== 'reclamation-completed' && event.type !== 'reclamation-uncertain') {
    return refuse(event.type === 'reclamation-intended' ? 'conflict' : 'transition', 'Resource has a reclamation claim; it accepts no further lifecycle, reference, observation or claim event');
  }

  const base = { ...current, updatedSequence: event.sequence };
  switch (event.type) {
    case 'allocation-bound':
      if (current.state !== 'intended') {
        return refuse('transition', 'Only an intended resource can be bound to a physical identity');
      }

      if (state.identities.has(identityKey(event.identity))) {
        return refuse('conflict', 'Resource physical identity already belongs to another claim');
      }

      return record({ ...base, identity: event.identity, state: 'active', writer: { state: 'active', writerId: event.writerId } });
    case 'reclamation-completed': {
      const claim = claimed(current, event.collectionId);
      if (!sameIdentity(claim.identity, event.identity)) {
        return refuse('binding-mismatch', 'Reclamation terminal identity differs from its claim');
      }

      if (claim.state === 'completed') {
        return refuse('transition', 'Reclamation claim already has its terminal record');
      }

      if (claim.state === 'uncertain' && event.result === 'removed') {
        return refuse('transition', 'An uncertain reclamation is settled only by observed absence; it is never redispatched');
      }

      return record({ ...base, reclamation: { ...claim, result: event.result, settledAt: event.at, state: 'completed' } });
    }
    case 'reclamation-intended':
      return record({ ...base, reclamation: reclaimable(state, current, event) });
    case 'reclamation-uncertain': {
      const claim = claimed(current, event.collectionId);
      if (claim.state !== 'pending') {
        return refuse('transition', 'Only a pending reclamation claim can become uncertain');
      }

      return record({ ...base, reclamation: { ...claim, state: 'uncertain', uncertainty: event.reason } });
    }
    case 'reference-attached':
      if (current.state === 'intended') {
        return refuse('transition', 'An unallocated resource cannot hold references');
      }

      if (current.references.some(entry => entry.referenceId === event.referenceId)) {
        return refuse('conflict', 'Duplicate resource reference');
      }

      if (current.references.length >= state.policy.limits.maximumReferences) {
        return refuse('capacity', 'Resource reference bound reached; existing references are retained');
      }

      return record({ ...base, references: [...current.references, { holderId: event.holderId, referenceId: event.referenceId }] });
    case 'reference-detached': {
      const index = current.references.findIndex(entry => entry.referenceId === event.referenceId && entry.holderId === event.holderId);
      if (index < 0) {
        return refuse('conflict', 'No exact resource reference to detach');
      }

      return record({ ...base, references: current.references.filter((_, position) => position !== index) });
    }
    case 'resource-completed':
      if (current.state !== 'active' || !current.writer) {
        return refuse('transition', 'Only an active resource can complete');
      }

      return record({ ...base, completedAt: event.at, outcome: event.outcome, outcomeEvidenceSha256: event.outcomeEvidenceSha256, state: 'completed', writer: { state: 'exited', writerId: current.writer.writerId } });
    case 'resource-observed':
      if (!current.identity) {
        return refuse('transition', 'Resource has no bound identity to observe');
      }

      if (!sameIdentity(current.identity, event.identity)) {
        return refuse('binding-mismatch', 'Observed identity differs from the bound resource identity; it grants no new authority');
      }

      return record({ ...base, observation: { activity: event.activity, completeness: event.completeness, entries: event.entries, logicalBytes: event.logicalBytes, observedAt: event.at, physicalBytes: event.physicalBytes, sequence: event.sequence } });
    case 'resource-uncertain': {
      const required: ResourceLifecycleState = event.reason === 'writer-ambiguous' ? 'active' : 'intended';
      if (current.state !== required) {
        return refuse('transition', `Uncertainty reason ${event.reason} requires an ${required} resource`);
      }

      return record({ ...base, state: 'uncertain', uncertainty: event.reason, writer: current.writer && { state: 'unknown', writerId: current.writer.writerId } });
    }
  }
}

/** Retention assessment against validated facts; shared by the public assessment and reclamation claims. */
function assessment(state: RegistryState, resourceId: string, facts: ResourceRetentionObservation): ResourceRetentionAssessment {
  const resource = state.resources.get(resourceId);
  if (resource?.reclamation?.state === 'completed') {
    // History, not occupancy: a reclaimed record is never a fresh collection candidate.
    return deepFreeze({
      checkpoint: state.head,
      disposition: 'reclaimed' as const,
      identity: resource.identity,
      reasons: ['reclaimed' as const],
      registryId: state.registryId,
      resourceId,
      schemaVersion: 1 as const
    });
  }

  const protectedReasons: ResourceRetentionReason[] = [];
  const retained: ResourceRetentionReason[] = [];
  const unknown: ResourceRetentionReason[] = [];
  if (!resource) {
    unknown.push('unregistered');
  } else {
    const rule = retentionRule(state.policy, resource.category);
    if (resource.reclamation) {
      unknown.push(resource.reclamation.state === 'pending' ? 'reclamation-pending' : 'reclamation-uncertain');
    }

    if (resource.retention === 'protected') {
      protectedReasons.push('protected-class');
    }

    if (resource.retention === 'evidence') {
      retained.push('evidence-class');
    }

    if (resource.references.length) {
      retained.push('live-references');
    }

    if (resource.ownerId === null) {
      unknown.push('owner-unknown');
    }

    if (resource.state === 'intended') {
      unknown.push('allocation-pending');
    } else if (resource.state === 'active') {
      retained.push('active-writer');
    } else if (resource.state === 'uncertain') {
      unknown.push('outcome-uncertain');
    } else {
      if (resource.outcome === 'failed' && rule.retainFailed) {
        retained.push('failed-diagnostics');
      }

      if (resource.retention === 'reusable' && !rule.evictReusable) {
        retained.push('reusable-retained');
      }

      if (!resource.scratch && resource.reproducibility === 'not-reproducible') {
        retained.push('not-reproducible');
      }

      if (!resource.scratch && resource.reproducibility === 'unknown') {
        unknown.push('reproducibility-unknown');
      }

      const elapsed = Date.parse(facts.at) - Date.parse(resource.completedAt!);
      if (elapsed < 0 || Date.parse(resource.completedAt!) < Date.parse(resource.createdAt)) {
        unknown.push('clock-inconsistent');
      } else if (elapsed < rule.minimumRetentionMs) {
        retained.push('retention-window');
      }
    }

    if (facts.checkpoint.sequence !== state.head.sequence || facts.checkpoint.sha256 !== state.head.sha256) {
      unknown.push('stale-observation');
    }

    if (!sameIdentity(resource.identity, facts.identity)) {
      unknown.push('identity-mismatch');
    }

    if (resource.observation.observedAt && Date.parse(facts.at) < Date.parse(resource.observation.observedAt)) {
      unknown.push('clock-inconsistent');
    }

    if (facts.completeness !== 'complete') {
      unknown.push('observation-incomplete');
    }

    if (facts.activity === 'writing') {
      retained.push('writer-activity');
    } else if (facts.activity === 'unknown') {
      unknown.push('writer-activity');
    }
  }

  const disposition = protectedReasons.length ? 'protected' : retained.length ? 'retained' : unknown.length ? 'unknown' : 'eligible';
  const reasons = disposition === 'eligible' ? ['completed-confirmed', ...(resource!.scratch ? ['scratch-allocation'] : []), ...(resource!.reproducibility === 'verified' ? ['verified-reproducible'] : [])] : [...protectedReasons, ...retained, ...unknown];
  return deepFreeze({
    checkpoint: state.head,
    disposition,
    identity: resource?.identity ?? null,
    reasons: [...new Set(reasons)].sort(compareText) as ResourceRetentionReason[],
    registryId: state.registryId,
    resourceId,
    schemaVersion: 1 as const
  });
}

/** The resource's reclamation claim with exactly `collectionId`. */
function claimed(resource: ResourceRecord, collectionId: string): ResourceReclamation {
  if (!resource.reclamation) {
    return refuse('transition', 'Resource has no reclamation claim');
  }

  if (resource.reclamation.collectionId !== collectionId) {
    return refuse('conflict', 'Reclamation event names another collection claim');
  }

  return resource.reclamation;
}

function claimKeys(state: RegistryState, rootId: string, relativePath: string): Claim {
  const segments = pathKey(relativePath, state.policy.dialect).split('/');
  const prefixes: string[] = [];
  for (let length = 1; length < segments.length; length += 1) {
    prefixes.push(`${rootId}/${segments.slice(0, length).join('/')}`);
  }

  return { key: `${rootId}/${segments.join('/')}`, prefixes };
}

function decodeEvent(value: unknown): ResourceEvent {
  const type = value !== null && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, 'type')?.value : undefined;
  if (type === 'registry-created') {
    const data = closedRecord(value, [...envelopeMembers, 'policy'], 'resource genesis event');
    const policy = normalizeResourceStoragePolicy(data.policy);
    if (data.sequence !== 0 || data.previousSha256 !== null || data.schemaVersion !== 1 || data.policySha256 !== digestOf(policy) || data.realm !== policy.realm) {
      return refuse('tampered', 'Resource genesis event does not bind its policy');
    }

    return verified({ at: timestamp(data.at, 'event time'), policy, policySha256: digestOf(policy), previousSha256: null, realm: policy.realm, registryId: identifier(data.registryId, 'registry ID'), schemaVersion: 1, sequence: 0, type }, value) as ResourceEvent;
  }

  if (typeof type !== 'string' || !Object.hasOwn(specificMembers, type)) {
    return refuse('invalid', 'Unknown resource event type');
  }

  const specific = type as SpecificType;
  const members = [...envelopeMembers, ...specificMembers[specific], ...(specific === 'allocation-intended' ? ['rootId'] : [])];
  const data = closedRecord(value, members, 'resource event');
  if (data.schemaVersion !== 1) {
    return refuse('invalid', 'Unsupported resource event schema');
  }

  const body = {
    at: timestamp(data.at, 'event time'),
    policySha256: sha256(data.policySha256, 'policy digest'),
    previousSha256: sha256(data.previousSha256, 'previous event digest'),
    realm: identifier(data.realm, 'realm'),
    registryId: identifier(data.registryId, 'registry ID'),
    schemaVersion: 1,
    sequence: integer(data.sequence, 1, resourceBounds.maximumEvents - 1, 'event sequence'),
    type: specific,
    ...specificFields(specific, data),
    ...(specific === 'allocation-intended' ? { rootId: identifier(data.rootId, 'resource root ID') } : {})
  };
  return verified(body, value) as ResourceEvent;
}

function emptyAccumulator(): Accumulator {
  return {
    dispositions: { active: 0, candidate: 0, protected: 0, reclaimed: 0, retained: 0, unknown: 0 },
    entries: { measured: 0, overflow: false, sum: 0 },
    logical: { measured: 0, overflow: false, sum: 0 },
    observations: { complete: 0, partial: 0, unknown: 0 },
    pending: 0,
    physical: { measured: 0, overflow: false, sum: 0 },
    reclaimedLogical: { measured: 0, overflow: false, sum: 0 },
    resources: 0,
    uncertain: 0
  };
}

function eventFromInput(state: RegistryState, input: unknown): ResourceEvent {
  const type = input !== null && typeof input === 'object' ? Object.getOwnPropertyDescriptor(input, 'type')?.value : undefined;
  if (typeof type !== 'string' || !Object.hasOwn(specificMembers, type)) {
    return refuse('invalid', 'Unknown resource event input type');
  }

  const specific = type as SpecificType;
  const data = closedRecord(input, [...specificMembers[specific], 'at', 'expected', 'type'], 'resource event input');
  const expected = checkpoint(data.expected, 'expected resource checkpoint');
  if (expected.sequence !== state.head.sequence || expected.sha256 !== state.head.sha256) {
    return refuse('stale-checkpoint', 'Resource registry head differs from the expected checkpoint; observe again before any effect');
  }

  const fields = specificFields(specific, data);
  let rootId: Record<string, string> = {};
  if (specific === 'allocation-intended') {
    const placement = resolveResourcePlacement(state.policy, fields.category as ResourceCategory, fields.relativePath as string);
    if (placement.status !== 'placed') {
      return refuse('invalid', `Resource placement is ${placement.status}; no substitute root is chosen`);
    }

    rootId = { rootId: placement.rootId };
  }

  return seal({
    at: timestamp(data.at, 'event time'),
    policySha256: state.policyIdentity.sha256,
    previousSha256: state.head.sha256,
    realm: state.realm,
    registryId: state.registryId,
    schemaVersion: 1,
    sequence: state.head.sequence + 1,
    type: specific,
    ...fields,
    ...rootId
  }) as ResourceEvent;
}

function genesisState(event: ResourceRegistryCreatedEvent): RegistryState {
  const bytes = utf8Length(canonicalJson(event));
  if (bytes > event.policy.limits.maximumEventBytes || bytes > event.policy.limits.maximumLedgerBytes) {
    return refuse('capacity', 'Resource genesis event exceeds the policy event bound');
  }

  return {
    collections: new Set(),
    eventBytes: bytes,
    events: 1,
    head: Object.freeze({ sequence: 0, sha256: event.sha256 }),
    identities: new Map(),
    paths: new Map(),
    policy: event.policy,
    policyIdentity: Object.freeze({ policyId: event.policy.policyId, sha256: event.policySha256 }),
    prefixes: new Set(),
    realm: event.realm,
    registryId: event.registryId,
    reserved: noReservation,
    resources: new Map()
  };
}

/** Run a validation step, translating validation failures into a typed registry refusal. */
function guard<T>(action: () => T): T {
  try {
    return action();
  } catch (error) {
    if (error instanceof ResourceRegistryError) {
      throw error;
    }

    throw new ResourceRegistryError('invalid', error instanceof Error ? error.message : 'Invalid resource registry input', { cause: error });
  }
}

function identityKey(value: ResourceIdentity): string {
  return canonicalJson([value.rootToken, value.resourceToken]);
}

function intended(state: RegistryState, event: ResourceAllocationIntendedEvent): Readonly<{
  claim: Claim;
  record: ResourceRecord
}> {
  if (state.resources.has(event.resourceId)) {
    return refuse('conflict', 'Resource ID was already registered; IDs are never reused');
  }

  if (state.resources.size >= state.policy.limits.maximumResources) {
    return refuse('capacity', 'Resource registry reached its resource bound; no record is dropped to free a slot');
  }

  const placement = resolveResourcePlacement(state.policy, event.category, event.relativePath);
  if (placement.status !== 'placed' || placement.rootId !== event.rootId) {
    return refuse('invalid', 'Resource category is disabled or its root does not match the policy');
  }

  const claim = claimKeys(state, event.rootId, event.relativePath);
  if (state.paths.has(claim.key) || state.prefixes.has(claim.key) || claim.prefixes.some(prefix => state.paths.has(prefix))) {
    return refuse('conflict', 'Resource path overlaps an existing claim in the same root');
  }

  return {
    claim,
    record: record({
      assignmentId: event.assignmentId,
      category: event.category,
      completedAt: null,
      createdAt: event.at,
      identity: null,
      observation: unobserved,
      outcome: null,
      outcomeEvidenceSha256: null,
      ownerId: event.ownerId,
      policy: state.policyIdentity,
      projectId: event.projectId,
      provenanceSha256: event.provenanceSha256,
      purpose: event.purpose,
      realm: state.realm,
      reclamation: null,
      references: [],
      relativePath: event.relativePath,
      reproducibility: event.reproducibility,
      resourceId: event.resourceId,
      retention: event.retention,
      rootId: event.rootId,
      runId: event.runId,
      schemaVersion: 1,
      scratch: event.scratch,
      state: 'intended',
      uncertainty: null,
      updatedSequence: event.sequence,
      writer: null
    })
  };
}

/** Complete gives exact values; partial gives lower bounds; unknown gives neither. */
function observationConsistent(completeness: ResourceObservationCompleteness, logicalBytes: number | null, entries: number | null): boolean {
  return completeness === 'unknown' ? logicalBytes === null && entries === null : logicalBytes !== null && entries !== null;
}

function quantity(measure: Measure, resources: number, exact: boolean): ResourceQuantity {
  if (measure.overflow) {
    return Object.freeze({ state: 'overflow', value: null });
  }

  if (!resources || exact) {
    return Object.freeze({ state: 'exact', value: measure.sum });
  }

  return Object.freeze(measure.measured ? { state: 'lower-bound', value: measure.sum } : { state: 'unknown', value: null });
}

/**
 * Validate a one-use reclamation claim against the current record: unused collection ID, completed resource with an
 * exited writer, bound identity, current complete idle observation recorded after completion with equal measurements
 * and an eligible assessment at the claim's observation time and the exact head it is appended to.
 */
function reclaimable(state: RegistryState, resource: ResourceRecord, event: ResourceReclamationIntendedEvent): ResourceReclamation {
  if (state.collections.has(event.collectionId)) {
    return refuse('conflict', 'Collection ID was already used; reclamation claims are one-use');
  }

  if (resource.state !== 'completed' || resource.writer?.state !== 'exited') {
    return refuse('transition', 'Only a completed resource with an exited writer can be claimed for reclamation');
  }

  if (!sameIdentity(resource.identity, event.identity)) {
    return refuse('binding-mismatch', 'Reclamation claim identity differs from the bound resource identity');
  }

  const { observation } = resource;
  if (observation.sequence !== resource.updatedSequence || observation.completeness !== 'complete' || observation.activity !== 'idle' || observation.observedAt === null || Date.parse(observation.observedAt) < Date.parse(resource.completedAt!) || Date.parse(event.at) < Date.parse(observation.observedAt)) {
    return refuse('transition', 'A reclamation claim requires the current complete idle observation recorded after completion');
  }

  if (observation.entries !== event.entries || observation.logicalBytes !== event.logicalBytes) {
    return refuse('binding-mismatch', 'Reclamation inventory measurements differ from the current recorded observation');
  }

  const assessed = assessment(state, resource.resourceId, { activity: 'idle', at: event.at, checkpoint: state.head, completeness: 'complete', identity: event.identity });
  if (assessed.disposition !== 'eligible') {
    return refuse('transition', `Resource is not eligible for reclamation: ${assessed.reasons.join(', ')}`);
  }

  return {
    collectionId: event.collectionId,
    entries: event.entries,
    identity: event.identity,
    inventorySha256: event.inventorySha256,
    logicalBytes: event.logicalBytes,
    observedAt: event.at,
    result: null,
    sequence: event.sequence,
    settledAt: null,
    state: 'pending',
    uncertainty: null
  };
}

function reclamationOf(value: unknown): ResourceReclamation {
  const data = closedRecord(value, reclamationMembers, 'resource reclamation');
  const claim: ResourceReclamation = {
    collectionId: identifier(data.collectionId, 'collection ID'),
    entries: integer(data.entries, 0, Number.MAX_SAFE_INTEGER, 'reclamation entries'),
    identity: identity(data.identity),
    inventorySha256: sha256(data.inventorySha256, 'reclamation inventory digest'),
    logicalBytes: integer(data.logicalBytes, 0, Number.MAX_SAFE_INTEGER, 'reclamation logical bytes'),
    observedAt: timestamp(data.observedAt, 'reclamation observation time'),
    result: data.result === null ? null : enumeration(data.result, reclamationResults, 'reclamation result'),
    sequence: integer(data.sequence, 1, resourceBounds.maximumEvents - 1, 'reclamation sequence'),
    settledAt: nullableTimestamp(data.settledAt, 'reclamation settlement time'),
    state: enumeration(data.state, reclamationStates, 'reclamation state'),
    uncertainty: data.uncertainty === null ? null : enumeration(data.uncertainty, reclamationUncertaintyReasons, 'reclamation uncertainty')
  };
  const consistent = claim.state === 'pending' ? claim.result === null && claim.settledAt === null && claim.uncertainty === null :
    claim.state === 'uncertain' ? claim.result === null && claim.settledAt === null && claim.uncertainty !== null :
      claim.result !== null && claim.settledAt !== null && (claim.result === 'absent-observed' || claim.uncertainty === null);
  if (!consistent) {
    throw new TypeError('Inconsistent resource reclamation state');
  }

  return claim;
}

function record(candidate: unknown): ResourceRecord {
  return guard(() => normalizeResourceRecord(candidate));
}

function refuse(reason: ResourceRegistryRefusal, message: string): never {
  throw new ResourceRegistryError(reason, message);
}

/** Capacity still held for the uncertainty and terminal records of one in-flight reclamation claim. */
function reservation(state: RegistryState, resource: ResourceRecord | undefined): Reservation {
  const claim = resource?.reclamation;
  if (!resource || !claim || claim.state === 'completed') {
    return noReservation;
  }

  const terminal = terminalBytes(state, resource.resourceId, claim, 'reclamation-completed');
  return claim.state === 'uncertain' ? { bytes: terminal, events: 1 } : { bytes: terminal + terminalBytes(state, resource.resourceId, claim, 'reclamation-uncertain'), events: 2 };
}

function retentionRule(policy: ResourceStoragePolicy, category: ResourceCategory): ResourceRetentionRule {
  const assignment = policy.categories.find(entry => entry.category === category);
  if (assignment?.status !== 'assigned') {
    return refuse('binding-mismatch', 'Resource category is not assigned by the registry policy');
  }

  return assignment.retention;
}

function sameIdentity(left: ResourceIdentity | null, right: ResourceIdentity | null): boolean {
  return left !== null && right !== null && left.resourceToken === right.resourceToken && left.rootToken === right.rootToken;
}

/** Append the digest of the canonical encoding of every other member. */
function seal(body: Record<string, unknown>): Readonly<Record<string, unknown>> {
  return deepFreeze({ ...body, sha256: digestOf(body) });
}

function snapshotOf(state: RegistryState): ResourceRegistrySnapshot {
  return deepFreeze({
    eventBytes: state.eventBytes,
    events: state.events,
    head: state.head,
    policy: state.policy,
    policySha256: state.policyIdentity.sha256,
    realm: state.realm,
    registryId: state.registryId,
    resources: [...state.resources.values()].sort((left, right) => compareText(left.resourceId, right.resourceId)),
    schemaVersion: 1 as const
  });
}

/** Validate the type-specific members of an event or event input, returning normalized values. */
function specificFields(type: SpecificType, data: Record<string, unknown>): Record<string, unknown> {
  const resourceId = identifier(data.resourceId, 'resource ID');
  switch (type) {
    case 'allocation-bound':
      return { identity: identity(data.identity), resourceId, writerId: identifier(data.writerId, 'writer ID') };
    case 'allocation-intended':
      return {
        assignmentId: nullableIdentifier(data.assignmentId, 'assignment ID'),
        category: enumeration(data.category, resourceCategories, 'resource category'),
        ownerId: nullableIdentifier(data.ownerId, 'owner ID'),
        projectId: nullableIdentifier(data.projectId, 'project ID'),
        provenanceSha256: nullableSha256(data.provenanceSha256, 'provenance digest'),
        purpose: text(data.purpose, 'resource purpose'),
        relativePath: relativeResourcePath(data.relativePath),
        reproducibility: enumeration(data.reproducibility, reproducibilities, 'reproducibility'),
        resourceId,
        retention: enumeration(data.retention, retentionClasses, 'retention class'),
        runId: nullableIdentifier(data.runId, 'run ID'),
        scratch: booleanValue(data.scratch, 'scratch allocation')
      };
    case 'reference-attached':
    case 'reference-detached':
      return { holderId: identifier(data.holderId, 'reference holder ID'), referenceId: identifier(data.referenceId, 'reference ID'), resourceId };
    case 'reclamation-completed':
      return { collectionId: identifier(data.collectionId, 'collection ID'), identity: identity(data.identity), resourceId, result: enumeration(data.result, reclamationResults, 'reclamation result') };
    case 'reclamation-intended':
      return {
        collectionId: identifier(data.collectionId, 'collection ID'),
        entries: integer(data.entries, 0, Number.MAX_SAFE_INTEGER, 'reclamation entries'),
        identity: identity(data.identity),
        inventorySha256: sha256(data.inventorySha256, 'reclamation inventory digest'),
        logicalBytes: integer(data.logicalBytes, 0, Number.MAX_SAFE_INTEGER, 'reclamation logical bytes'),
        resourceId
      };
    case 'reclamation-uncertain':
      return { collectionId: identifier(data.collectionId, 'collection ID'), reason: enumeration(data.reason, reclamationUncertaintyReasons, 'reclamation uncertainty reason'), resourceId };
    case 'resource-completed':
      return { outcome: enumeration(data.outcome, outcomes, 'resource outcome'), outcomeEvidenceSha256: nullableSha256(data.outcomeEvidenceSha256, 'outcome evidence digest'), resourceId };
    case 'resource-observed': {
      const completeness = enumeration(data.completeness, completenesses, 'observation completeness');
      const entries = nullableCount(data.entries, 'observed entries');
      const logicalBytes = nullableCount(data.logicalBytes, 'observed logical bytes');
      if (!observationConsistent(completeness, logicalBytes, entries)) {
        throw new TypeError('Observation completeness does not match its measured values');
      }

      return { activity: enumeration(data.activity, activities, 'observed activity'), completeness, entries, identity: identity(data.identity), logicalBytes, physicalBytes: nullableCount(data.physicalBytes, 'observed physical bytes'), resourceId };
    }
    case 'resource-uncertain':
      return { reason: enumeration(data.reason, uncertaintyReasons, 'uncertainty reason'), resourceId };
  }
}

/** Rebuild mutable state from a snapshot, revalidating its policy binding, every record and every path claim. */
function stateOf(snapshot: ResourceRegistrySnapshot): RegistryState {
  return guard(() => {
    const data = closedRecord(snapshot, snapshotMembers, 'resource registry snapshot');
    const policy = normalizeResourceStoragePolicy(data.policy);
    const policyIdentity = resourcePolicyIdentity(policy);
    if (data.schemaVersion !== 1 || policyIdentity.sha256 !== data.policySha256 || policy.realm !== data.realm) {
      return refuse('binding-mismatch', 'Resource registry snapshot does not bind its policy');
    }

    const state: RegistryState = {
      collections: new Set(),
      eventBytes: integer(data.eventBytes, 1, resourceBounds.maximumLedgerBytes, 'registry event bytes'),
      events: integer(data.events, 1, resourceBounds.maximumEvents, 'registry event count'),
      head: checkpoint(data.head, 'registry head'),
      identities: new Map(),
      paths: new Map(),
      policy,
      policyIdentity,
      prefixes: new Set(),
      realm: policy.realm,
      registryId: identifier(data.registryId, 'registry ID'),
      reserved: noReservation,
      resources: new Map()
    };
    if (state.events > policy.limits.maximumEvents || state.eventBytes > policy.limits.maximumLedgerBytes) {
      return refuse('capacity', 'Resource snapshot exceeds its policy event or byte bound');
    }

    if (state.events !== state.head.sequence + 1) {
      return refuse('tampered', 'Resource snapshot event count does not match its head');
    }

    const resources = plainArray(data.resources, policy.limits.maximumResources, 'registry resources');
    for (const value of resources) {
      const resource = normalizeResourceRecord(value);
      if (resource.realm !== state.realm || resource.policy.sha256 !== policyIdentity.sha256 || resource.policy.policyId !== policyIdentity.policyId || state.resources.has(resource.resourceId)) {
        return refuse('binding-mismatch', 'Resource record belongs to another realm or policy, or repeats an ID');
      }

      const placement = resolveResourcePlacement(policy, resource.category, resource.relativePath);
      if (placement.status !== 'placed' || placement.rootId !== resource.rootId) {
        return refuse('binding-mismatch', 'Resource snapshot placement does not match its policy');
      }

      if (resource.updatedSequence > state.head.sequence || resource.references.length > policy.limits.maximumReferences) {
        return refuse('invalid', 'Resource snapshot record exceeds its head or reference bound');
      }

      // A completed reclamation no longer holds a live physical identity claim; its path stays a tombstone.
      if (resource.identity && resource.reclamation?.state !== 'completed') {
        const key = identityKey(resource.identity);
        if (state.identities.has(key)) {
          return refuse('conflict', 'Resource snapshot contains duplicate physical identities');
        }

        state.identities.set(key, resource.resourceId);
      }

      if (resource.reclamation) {
        if (state.collections.has(resource.reclamation.collectionId)) {
          return refuse('conflict', 'Resource snapshot repeats a reclamation collection ID');
        }

        state.collections.add(resource.reclamation.collectionId);
      }

      const claim = claimKeys(state, resource.rootId, resource.relativePath);
      if (state.paths.has(claim.key) || state.prefixes.has(claim.key) || claim.prefixes.some(prefix => state.paths.has(prefix))) {
        return refuse('conflict', 'Resource snapshot contains overlapping path claims');
      }

      state.paths.set(claim.key, resource.resourceId);
      claim.prefixes.forEach(prefix => state.prefixes.add(prefix));
      state.resources.set(resource.resourceId, resource);
      const held = reservation(state, resource);
      state.reserved = { bytes: state.reserved.bytes + held.bytes, events: state.reserved.events + held.events };
    }

    if (state.events + state.reserved.events > policy.limits.maximumEvents || state.eventBytes + state.reserved.bytes > policy.limits.maximumLedgerBytes) {
      return refuse('capacity', 'Resource snapshot does not hold the capacity reserved for its in-flight reclamations');
    }

    return state;
  });
}

function summarize(accumulator: Accumulator): ResourceUsage {
  const { observations, resources } = accumulator;
  return deepFreeze({
    dispositions: { ...accumulator.dispositions },
    entries: quantity(accumulator.entries, resources, observations.complete === resources),
    logicalBytes: quantity(accumulator.logical, resources, observations.complete === resources),
    observations: { ...observations },
    physicalBytes: quantity(accumulator.physical, resources, observations.complete === resources && accumulator.physical.measured === resources),
    reclamations: {
      pending: accumulator.pending,
      reclaimedLogicalBytes: quantity(accumulator.reclaimedLogical, accumulator.reclaimedLogical.measured, true),
      uncertain: accumulator.uncertain
    },
    resources
  });
}

/**
 * Upper bound of the canonical bytes of one future terminal record for `claim`: the fixed-width time, the largest
 * sequence and the longest result or reason literal, so the actual record always fits its reservation.
 */
function terminalBytes(state: RegistryState, resourceId: string, claim: ResourceReclamation, type: 'reclamation-completed' | 'reclamation-uncertain'): number {
  const longest = (values: readonly string[]): string => values.reduce((left, right) => right.length > left.length ? right : left);
  const envelope = {
    at: '9999-12-31T23:59:59.999Z',
    policySha256: state.policyIdentity.sha256,
    previousSha256: placeholderSha256,
    realm: state.realm,
    registryId: state.registryId,
    schemaVersion: 1,
    sequence: resourceBounds.maximumEvents - 1,
    sha256: placeholderSha256,
    type
  };
  const specific = type === 'reclamation-completed' ? { collectionId: claim.collectionId, identity: claim.identity, resourceId, result: longest(reclamationResults) } : { collectionId: claim.collectionId, reason: longest(reclamationUncertaintyReasons), resourceId };
  return utf8Length(canonicalJson({ ...envelope, ...specific }));
}

/** Apply one sealed event. Every check precedes the first mutation, so a refusal leaves the state unchanged. */
function transition(state: RegistryState, event: ResourceEvent): void {
  if (event.type === 'registry-created' || event.sequence !== state.head.sequence + 1 || event.previousSha256 !== state.head.sha256) {
    refuse('tampered', `Resource event chain is broken at sequence ${event.sequence}`);
  }

  if (event.realm !== state.realm || event.registryId !== state.registryId || event.policySha256 !== state.policyIdentity.sha256) {
    refuse('binding-mismatch', 'Resource event belongs to another realm, registry or policy');
  }

  const bytes = utf8Length(canonicalJson(event));
  const { limits } = state.policy;
  if (state.events >= limits.maximumEvents || bytes > limits.maximumEventBytes || state.eventBytes + bytes > limits.maximumLedgerBytes) {
    refuse('capacity', 'Resource registry reached its event or byte bound; every record is retained and owner review is required');
  }

  const change = event.type === 'allocation-intended' ? intended(state, event) : { claim: null, record: advanced(state, event) };
  const before = reservation(state, state.resources.get(change.record.resourceId));
  const after = reservation(state, change.record);
  const reserved = { bytes: state.reserved.bytes - before.bytes + after.bytes, events: state.reserved.events - before.events + after.events };
  if (state.events + 1 + reserved.events > limits.maximumEvents || state.eventBytes + bytes + reserved.bytes > limits.maximumLedgerBytes) {
    refuse('capacity', 'Remaining registry capacity is reserved for terminal records of in-flight reclamations; no record is dropped');
  }

  if (change.claim) {
    state.paths.set(change.claim.key, change.record.resourceId);
    change.claim.prefixes.forEach(prefix => state.prefixes.add(prefix));
  }

  if (event.type === 'allocation-bound') {
    state.identities.set(identityKey(event.identity), event.resourceId);
  }

  if (event.type === 'reclamation-intended') {
    state.collections.add(event.collectionId);
  }

  // Confirmed absence releases the live identity claim; the resource ID and path remain tombstones.
  if (event.type === 'reclamation-completed' && state.identities.get(identityKey(event.identity)) === event.resourceId) {
    state.identities.delete(identityKey(event.identity));
  }

  state.reserved = reserved;
  state.resources.set(change.record.resourceId, change.record);
  state.events += 1;
  state.eventBytes += bytes;
  state.head = Object.freeze({ sequence: event.sequence, sha256: event.sha256 });
}

/** Summary classification without a fresh observation; `candidate` still requires `assessResourceRetention`. */
function usageDisposition(resource: ResourceRecord, rule: ResourceRetentionRule): keyof Accumulator['dispositions'] {
  if (resource.reclamation) {
    return resource.reclamation.state === 'completed' ? 'reclaimed' : 'unknown';
  }

  const completed = resource.state === 'completed';
  if (resource.retention === 'protected') {
    return 'protected';
  }

  if (resource.retention === 'evidence' || resource.references.length || (completed && resource.outcome === 'failed' && rule.retainFailed) || (completed && resource.retention === 'reusable' && !rule.evictReusable) || (completed && !resource.scratch && resource.reproducibility === 'not-reproducible')) {
    return 'retained';
  }

  if (resource.state === 'intended' || resource.state === 'active') {
    return 'active';
  }

  if (resource.state === 'uncertain' || resource.ownerId === null || (!resource.scratch && resource.reproducibility !== 'verified')) {
    return 'unknown';
  }

  return 'candidate';
}

/**
 * Verify a decoded body against the original value's recorded digest and freeze it. Only the one canonical normalized
 * form is accepted: a value that differs from its normalization (for example an unsorted policy) is refused.
 */
function verified(body: Record<string, unknown>, original: unknown): Readonly<Record<string, unknown>> {
  const event = seal(body);
  if (event.sha256 !== (original as Record<string, unknown>).sha256) {
    return refuse('tampered', 'Resource event digest mismatch');
  }

  if (canonicalJson(original) !== canonicalJson(event)) {
    return refuse('tampered', 'Resource event is not in its canonical normalized form');
  }

  return event;
}

/**
 * Append one transition to an in-memory snapshot from the caller's exact `expected` head.
 *
 * The input is a closed `ResourceEventInput`; unknown members, accessors and malformed values are refused. A different
 * head throws `stale-checkpoint`: repeated input is never replayed onto a newer head. The snapshot is revalidated and the
 * returned event is sealed with its sequence, predecessor digest, registry, realm and policy binding. Transitions:
 * `allocation-intended` (new ID, enabled category, nonoverlapping path, policy-derived root) → `allocation-bound`
 * (host identity and writer) → `resource-completed` (confirmed `succeeded` or `failed`). `resource-uncertain` records a
 * failed or ambiguous allocation (from intended) or writer outcome (from active); uncertain resources are kept and no
 * timestamp or PID resolves them. References attach and detach by exact ID and holder; observations require the bound
 * identity and never rewrite provenance or outcome. Bounds fail closed with `capacity` and every record is retained.
 * `reclamation-intended` claims an eligible, completed, unreferenced resource once and reserves capacity for one
 * `reclamation-uncertain` and one `reclamation-completed` record; no unrelated event may consume that reservation.
 * A claimed resource accepts no further lifecycle, reference or observation event. `removed` settles only a pending
 * claim; `absent-observed` settles a pending or uncertain claim and releases its live identity, never its ID or path.
 * Throws `ResourceRegistryError`; the input snapshot is never modified. No filesystem or reclamation effect occurs.
 */
export function applyResourceEvent(snapshot: ResourceRegistrySnapshot, input: ResourceEventInput): ResourceRegistryTransition {
  const state = stateOf(snapshot);
  const event = guard(() => eventFromInput(state, input));
  transition(state, event);
  return Object.freeze({ event, snapshot: snapshotOf(state) });
}

/**
 * Advisory retention disposition for one resource against a fresh host observation taken at registry `checkpoint`.
 *
 * `protected`: protected state. `retained`: evidence class, live references, an active writer or observed writing,
 * retained failed diagnostics, non-evictable reusable content, non-reproducible content or an unexpired retention window.
 * `unknown`: unregistered, pending or uncertain resources, unknown owner or reproducibility, a stale checkpoint, a missing
 * or mismatched identity, an incomplete observation, unknown activity or an inconsistent clock. `eligible` only when no
 * such reason applies to a completed resource with a confirmed outcome that is scratch or verified reproducible.
 * Reasons are sorted and stable. The result includes the head and bound identity so a collector can revalidate both;
 * eligibility grants no removal and policy authorization remains a separate host capability. Pure: no filesystem effect.
 */
export function assessResourceRetention(snapshot: ResourceRegistrySnapshot, resourceId: string, observation: ResourceRetentionObservation): ResourceRetentionAssessment {
  const state = stateOf(snapshot);
  const facts = guard(() => {
    const data = closedRecord(observation, ['activity', 'at', 'checkpoint', 'completeness', 'identity'], 'retention observation');
    return {
      activity: enumeration(data.activity, activities, 'observed activity'),
      at: timestamp(data.at, 'observation time'),
      checkpoint: checkpoint(data.checkpoint, 'observed registry checkpoint'),
      completeness: enumeration(data.completeness, completenesses, 'observation completeness'),
      id: identifier(resourceId, 'resource ID'),
      identity: data.identity === null ? null : identity(data.identity)
    };
  });
  return assessment(state, facts.id, facts);
}

/**
 * Start a new empty registry: validate `{ at, policy, registryId }`, normalize the policy and seal the sequence-0
 * `registry-created` event binding registry ID, realm and policy digest. Throws `ResourceRegistryError`.
 */
export function createResourceRegistry(genesis: ResourceRegistryGenesis): ResourceRegistryTransition {
  const event = guard(() => {
    const data = closedRecord(genesis, ['at', 'policy', 'registryId'], 'resource registry genesis');
    const policy = normalizeResourceStoragePolicy(data.policy);
    return seal({ at: timestamp(data.at, 'genesis time'), policy, policySha256: digestOf(policy), previousSha256: null, realm: policy.realm, registryId: identifier(data.registryId, 'registry ID'), schemaVersion: 1, sequence: 0, type: 'registry-created' }) as ResourceRegistryCreatedEvent;
  });
  return Object.freeze({ event, snapshot: snapshotOf(genesisState(event)) });
}

/**
 * Canonical encoding of one event (see `canonicalJson`): members sorted by code unit, no whitespace, safe integers only.
 * An event's `sha256` is the SHA-256 of this encoding of every member except `sha256`; the stored record is this
 * encoding including `sha256`. Ledger byte bounds count these UTF-8 bytes.
 */
export function encodeResourceEvent(event: ResourceEvent): string {
  return canonicalJson(event);
}

/**
 * Validate an unknown value as a complete `ResourceRecord` and return a deeply frozen normalized copy with references
 * sorted by ID. Refuses unknown members, malformed IDs, unsafe paths, invalid literals, unsafe or negative numbers,
 * duplicate references and inconsistent lifecycle facts: `intended` has no identity, writer, outcome or references;
 * `active` has an identity and active writer; `completed` has an exited writer, outcome and completion time; `uncertain`
 * names its reason and has an identity and unknown writer only for `writer-ambiguous`. `verified` reproducibility requires
 * provenance; `scratch` requires the disposable class. A W05 record without `reclamation` normalizes to null. A
 * reclamation requires a completed resource with an exited writer, its bound identity, no references and an observation
 * older than the claim. Throws `TypeError` or `RangeError`.
 */
export function normalizeResourceRecord(value: unknown): ResourceRecord {
  const legacy = value !== null && typeof value === 'object' && !Object.hasOwn(value, 'reclamation');
  const data = closedRecord(value, legacy ? legacyRecordMembers : recordMembers, 'resource record');
  if (data.schemaVersion !== 1) {
    throw new TypeError('Unsupported resource record schema');
  }

  const policyData = closedRecord(data.policy, ['policyId', 'sha256'], 'resource policy identity');
  const observationData = closedRecord(data.observation, observationMembers, 'resource observation');
  const observation: ResourceObservation = {
    activity: enumeration(observationData.activity, activities, 'observed activity'),
    completeness: enumeration(observationData.completeness, completenesses, 'observation completeness'),
    entries: nullableCount(observationData.entries, 'observed entries'),
    logicalBytes: nullableCount(observationData.logicalBytes, 'observed logical bytes'),
    observedAt: nullableTimestamp(observationData.observedAt, 'observation time'),
    physicalBytes: nullableCount(observationData.physicalBytes, 'observed physical bytes'),
    sequence: observationData.sequence === null ? null : integer(observationData.sequence, 1, resourceBounds.maximumEvents - 1, 'observation sequence')
  };
  const references = plainArray(data.references, resourceBounds.maximumReferences, 'resource references').map(entry => {
    const reference = closedRecord(entry, ['holderId', 'referenceId'], 'resource reference');
    return { holderId: identifier(reference.holderId, 'reference holder ID'), referenceId: identifier(reference.referenceId, 'reference ID') } as ResourceReference;
  }).sort((left, right) => compareText(left.referenceId, right.referenceId));
  const writerData = data.writer === null ? null : closedRecord(data.writer, ['state', 'writerId'], 'resource writer');
  const normalized = {
    assignmentId: nullableIdentifier(data.assignmentId, 'assignment ID'),
    category: enumeration(data.category, resourceCategories, 'resource category'),
    completedAt: nullableTimestamp(data.completedAt, 'completion time'),
    createdAt: timestamp(data.createdAt, 'creation time'),
    identity: data.identity === null ? null : identity(data.identity),
    observation,
    outcome: data.outcome === null ? null : enumeration(data.outcome, outcomes, 'resource outcome'),
    outcomeEvidenceSha256: nullableSha256(data.outcomeEvidenceSha256, 'outcome evidence digest'),
    ownerId: nullableIdentifier(data.ownerId, 'owner ID'),
    policy: { policyId: identifier(policyData.policyId, 'policy ID'), sha256: sha256(policyData.sha256, 'policy digest') },
    projectId: nullableIdentifier(data.projectId, 'project ID'),
    provenanceSha256: nullableSha256(data.provenanceSha256, 'provenance digest'),
    purpose: text(data.purpose, 'resource purpose'),
    realm: identifier(data.realm, 'realm'),
    reclamation: legacy || data.reclamation === null ? null : reclamationOf(data.reclamation),
    references,
    relativePath: relativeResourcePath(data.relativePath),
    reproducibility: enumeration(data.reproducibility, reproducibilities, 'reproducibility'),
    resourceId: identifier(data.resourceId, 'resource ID'),
    retention: enumeration(data.retention, retentionClasses, 'retention class'),
    rootId: identifier(data.rootId, 'resource root ID'),
    runId: nullableIdentifier(data.runId, 'run ID'),
    schemaVersion: 1 as const,
    scratch: booleanValue(data.scratch, 'scratch allocation'),
    state: enumeration(data.state, lifecycleStates, 'lifecycle state'),
    uncertainty: data.uncertainty === null ? null : enumeration(data.uncertainty, uncertaintyReasons, 'uncertainty reason'),
    updatedSequence: integer(data.updatedSequence, 1, resourceBounds.maximumEvents - 1, 'updated sequence'),
    writer: writerData && { state: enumeration(writerData.state, ['active', 'exited', 'unknown'] as const, 'writer state'), writerId: identifier(writerData.writerId, 'writer ID') }
  };

  const { state, writer } = normalized;
  const lifecycle = state === 'intended' ? !normalized.identity && !writer && !references.length :
    state === 'active' ? Boolean(normalized.identity) && writer?.state === 'active' :
      state === 'completed' ? Boolean(normalized.identity) && writer?.state === 'exited' && normalized.outcome !== null && normalized.completedAt !== null :
        normalized.uncertainty === 'writer-ambiguous' ? Boolean(normalized.identity) && writer?.state === 'unknown' : !normalized.identity && !writer;
  const completion = state === 'completed' || (normalized.outcome === null && normalized.outcomeEvidenceSha256 === null && normalized.completedAt === null);
  const uncertainty = (state === 'uncertain') === (normalized.uncertainty !== null);
  const observed = observation.sequence === null ? observation.observedAt === null && observation.completeness === 'unknown' && observation.activity === 'unknown' && observation.physicalBytes === null : observation.observedAt !== null && observation.sequence <= normalized.updatedSequence && Boolean(normalized.identity);
  if (!lifecycle || !completion || !uncertainty || !observed || !observationConsistent(observation.completeness, observation.logicalBytes, observation.entries)) {
    throw new TypeError('Inconsistent resource lifecycle facts');
  }

  if (new Set(references.map(entry => entry.referenceId)).size !== references.length) {
    throw new TypeError('Duplicate resource reference');
  }

  const claim = normalized.reclamation;
  if (claim && (state !== 'completed' || writer?.state !== 'exited' || !sameIdentity(claim.identity, normalized.identity) || references.length || observation.sequence === null || observation.sequence >= claim.sequence || claim.sequence > normalized.updatedSequence)) {
    throw new TypeError('Inconsistent resource reclamation facts');
  }

  if ((normalized.reproducibility === 'verified' && normalized.provenanceSha256 === null) || (normalized.scratch && normalized.retention !== 'disposable')) {
    throw new TypeError('Verified reproducibility requires provenance, and scratch allocations must be disposable');
  }

  return deepFreeze(normalized);
}

/**
 * Verify and replay a complete event list from genesis: closed event shapes, canonical digests, contiguous sequences,
 * predecessor digests, one registry/realm/policy binding, policy bounds and every lifecycle transition. Linear in the
 * number of events. Gaps, reordering, tampering, foreign events and invalid transitions throw `ResourceRegistryError`.
 */
export function replayResourceRegistry(events: readonly unknown[]): ResourceRegistrySnapshot {
  if (!Array.isArray(events) || !events.length) {
    return refuse('invalid', 'Resource registry replay requires its genesis event');
  }

  if (events.length > resourceBounds.maximumEvents) {
    return refuse('capacity', 'Resource registry exceeds the hard event bound');
  }

  const list = guard(() => plainArray(events, resourceBounds.maximumEvents, 'resource events'));
  const genesis = guard(() => decodeEvent(list[0]));
  if (genesis.type !== 'registry-created') {
    return refuse('tampered', 'Resource registry does not start with its genesis event');
  }

  const state = genesisState(genesis);
  if (list.length > state.policy.limits.maximumEvents) {
    return refuse('capacity', 'Resource registry exceeds its policy event bound');
  }

  for (let index = 1; index < list.length; index += 1) {
    transition(state, guard(() => decodeEvent(list[index])));
  }

  return snapshotOf(state);
}

/** A typed registry refusal. `reason` is stable; the message is diagnostic only. */
export class ResourceRegistryError extends Error {
  readonly reason: ResourceRegistryRefusal;

  constructor(reason: ResourceRegistryRefusal, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ResourceRegistryError';
    this.reason = reason;
  }
}

/** The checkpoint an event establishes. */
export function resourceEventCheckpoint(event: ResourceEvent): ResourceCheckpoint {
  return Object.freeze({ sequence: event.sequence, sha256: event.sha256 });
}

/**
 * Used, reserved and available event and canonical-byte capacity of a revalidated snapshot. Every in-flight reclamation
 * claim holds capacity for its uncertainty and terminal records; a host admits new work only from `available`.
 */
export function resourceRegistryCapacity(snapshot: ResourceRegistrySnapshot): ResourceRegistryCapacity {
  const state = stateOf(snapshot);
  const { limits } = state.policy;
  return deepFreeze({
    bytes: {
      available: limits.maximumLedgerBytes - state.eventBytes - state.reserved.bytes,
      maximum: limits.maximumLedgerBytes,
      reserved: state.reserved.bytes,
      used: state.eventBytes
    },
    events: {
      available: limits.maximumEvents - state.events - state.reserved.events,
      maximum: limits.maximumEvents,
      reserved: state.reserved.events,
      used: state.events
    }
  });
}

/**
 * Deterministic bounded accounting by root, category, owner, project, assignment and run over unique resource IDs.
 * Only measured logical bytes and entries are summed; partial or unknown observations make a quantity a lower bound or
 * unknown, never zero, and safe-integer overflow is reported rather than rounded. Physical bytes stay unknown unless
 * every contribution was explicitly observed; logical bytes never imply physical allocation. Overlapping claims are
 * refused rather than double-counted. Roots report `exceeded`, `within` or `unknown` against their configured limits.
 */
export function summarizeResourceUsage(snapshot: ResourceRegistrySnapshot): ResourceUsageSummary {
  const state = stateOf(snapshot);
  const total = emptyAccumulator();
  const roots = new Map(state.policy.roots.map(entry => [entry.rootId, emptyAccumulator()]));
  const groups = {
    byAssignment: new Map<string | null, Accumulator>(),
    byCategory: new Map<string | null, Accumulator>(),
    byOwner: new Map<string | null, Accumulator>(),
    byProject: new Map<string | null, Accumulator>(),
    byRun: new Map<string | null, Accumulator>()
  };
  const keyOf = (resource: ResourceRecord, group: keyof typeof groups): string | null => group === 'byAssignment' ? resource.assignmentId : group === 'byCategory' ? resource.category : group === 'byOwner' ? resource.ownerId : group === 'byProject' ? resource.projectId : resource.runId;
  for (const resource of state.resources.values()) {
    const rule = retentionRule(state.policy, resource.category);
    const root = roots.get(resource.rootId);
    if (!root) {
      return refuse('binding-mismatch', 'Resource record names a root outside its policy');
    }

    accumulate(total, resource, rule);
    accumulate(root, resource, rule);
    for (const group of Object.keys(groups) as (keyof typeof groups)[]) {
      const key = keyOf(resource, group);
      const accumulator = groups[group].get(key) ?? emptyAccumulator();
      groups[group].set(key, accumulator);
      accumulate(accumulator, resource, rule);
    }
  }

  const ordered = (map: Map<string | null, Accumulator>): ResourceUsageGroup[] => [...map.entries()]
    .sort(([left], [right]) => left === right ? 0 : left === null ? -1 : right === null ? 1 : compareText(left, right))
    .map(([key, accumulator]) => ({ key, usage: summarize(accumulator) }));
  const byRoot = state.policy.roots.map((entry): ResourceRootUsage => {
    const usage = summarize(roots.get(entry.rootId)!);
    const exceeded = usage.logicalBytes.state === 'overflow' || usage.entries.state === 'overflow' || (usage.logicalBytes.value ?? 0) > entry.maximumLogicalBytes || (usage.entries.value ?? 0) > entry.maximumEntries;
    const exact = usage.logicalBytes.state === 'exact' && usage.entries.state === 'exact';
    return { limits: { maximumEntries: entry.maximumEntries, maximumLogicalBytes: entry.maximumLogicalBytes }, rootId: entry.rootId, status: exceeded ? 'exceeded' : exact ? 'within' : 'unknown', usage };
  });
  return deepFreeze({
    byAssignment: ordered(groups.byAssignment),
    byCategory: ordered(groups.byCategory),
    byOwner: ordered(groups.byOwner),
    byProject: ordered(groups.byProject),
    byRoot,
    byRun: ordered(groups.byRun),
    checkpoint: state.head,
    registryId: state.registryId,
    schemaVersion: 1 as const,
    total: summarize(total)
  });
}

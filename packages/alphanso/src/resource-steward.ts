import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import type { ResourceCategory, ResourceCheckpoint, ResourceEventInput, ResourceIdentity, ResourceLifecycleState, ResourceReclamationUncertaintyReason, ResourceRecord, ResourceStoragePolicy } from './domains/resources/index.js';
import { assessResourceRetention, resolveResourcePlacement, resourceBounds, resourceRegistryCapacity, ResourceRegistryError } from './domains/resources/index.js';
import type { FileResourceRegistry, FileResourceRegistryAnchor } from './resource-registry.js';
import type { ResourceStewardDirectory } from './resource-steward-files.js';
import { createResourceStewardDirectory, hostResourceStewardDialect, inventoryResourceStewardDirectory, observeResourceStewardEntry, observeResourceStewardRoot, removeResourceStewardInventory, resourceStewardFault, resourceStewardIdentity, resourceStewardLocation, resourceStewardPathContains, ResourceStewardRemovalError, resourceStewardRootToken } from './resource-steward-files.js';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type UnanchoredInput = DistributiveOmit<ResourceEventInput, 'expected'>;

/**
 * Explicit host-owned collection configuration; nothing is implied. `allowedRootIds` names the policy roots from where
 * this host may allocate in and collect. `reclamation: 'authorized'` is the separate host permission for physical
 * removal; `disabled` still allocates, records and reconciles but never removes. `retainAnchor` must durably store the
 * supplied registry anchor outside every managed root before the steward continues; a rejection fails the operation closed.
 * It must not call the steward. The host owns authorization: no model-provided grant is accepted or authenticated here.
 */
export type FileResourceStewardConfiguration = Readonly<{
  allowedRootIds: readonly string[];
  limits: FileResourceStewardLimits;
  reclamation: 'authorized' | 'disabled';
  retainAnchor: (anchor: FileResourceRegistryAnchor) => Promise<void> | void;
}>;

/** Bounds for one physical inventory and one automatic pass. Exceeding an inventory bound blocks that resource's collection. */
export type FileResourceStewardLimits = Readonly<{
  maximumDepth: number;
  maximumEntries: number;
  maximumLogicalBytes: number;
  maximumResourcesPerPass: number;
}>;

/** An opened steward and its automatic opening passes: restart reconciliation, then collection. */
export type FileResourceStewardOpening = Readonly<{
  passes: readonly ResourceStewardPass[];
  steward: FileResourceSteward;
}>;

/** The exact owned scratch directory handed to a trusted cooperating writer for the duration of its callback only. */
export type ResourceScratch = Readonly<{
  path: string;
  relativePath: string;
  resourceId: string;
  rootId: string;
  writerId: string;
}>;

/**
 * Ownership facts for one managed scratch allocation. The host generates the resource ID, path and writer ID; callers
 * never supply a path. `retention` must be the explicit literal `disposable`. The category must be assigned by the
 * registry policy to an enabled root. Identifier syntax is validated by the registry before any directory exists.
 */
export type ResourceScratchRequest = Readonly<{
  assignmentId: string | null;
  category: ResourceCategory;
  ownerId: string;
  projectId: string | null;
  purpose: string;
  retention: 'disposable';
  runId: string | null;
}>;

/**
 * Result of a scratch scope whose writer was invoked. `writer` preserves the callback's value or original error.
 * `bookkeeping` reports the recorded lifecycle state, or the failure that prevented recording it; a bookkeeping failure
 * never substitutes for the writer's outcome. `collection` is the automatic pass that followed recording.
 */
export type ResourceScratchSettlement<T> = Readonly<{
  bookkeeping: Readonly<{
    state: ResourceLifecycleState;
    status: 'recorded';
  }> | Readonly<{
    error: unknown;
    status: 'failed';
  }>;
  collection: Readonly<{
    pass: ResourceStewardPass;
    status: 'completed';
  }> | Readonly<{
    error: unknown;
    status: 'failed';
  }> | Readonly<{
    status: 'skipped';
  }>;
  resourceId: string;
  writer: Readonly<{
    outcome: 'succeeded';
    value: T;
  }> | Readonly<{
    error: unknown;
    outcome: 'failed';
  }>;
}>;

export type ResourceStewardErrorReason = 'allocation' | 'anchor' | 'capacity' | 'configuration' | 'reentrant' | 'root-unavailable';

/** One resource acted on by a pass. Resources deferred by policy are only counted in `deferred`. */
export type ResourceStewardOutcome = Readonly<{
  reason: ResourceStewardReason;
  resourceId: string;
  status: ResourceStewardStatus;
}>;

/**
 * Compact typed pass result. `deferred` counts resources a pure assessment kept (retention window, references,
 * failed diagnostics, unknown facts). `pressure`: registry capacity stopped the pass. `truncated`: the per-pass bound
 * was reached; remaining candidates are revisited by the next automatic pass.
 */
export type ResourceStewardPass = Readonly<{
  checkpoint: ResourceCheckpoint;
  deferred: number;
  kind: 'collect' | 'reconcile';
  outcomes: readonly ResourceStewardOutcome[];
  pressure: boolean;
  truncated: boolean;
}>;

export type ResourceStewardReason = 'absent-observed' | 'anchor-unavailable' | 'capacity' | 'contended' | 'effect-interrupted' | 'identity-changed' | 'inventory-changed' | 'inventory-refused' | 'not-eligible' | 'partial-removal' | 'path-survives' | 'publication-ambiguous' | 'removal-refused' | 'removed' | 'root-unavailable' | 'terminal-unrecorded';

/**
 * `reclaimed`: this steward's own claim removed the resource and recorded `removed`. `absent-observed`: restart
 * reconciliation recorded the exact location absent. `uncertain`: a claim was recorded but the effect was refused,
 * interrupted or unconfirmed; it is never retried. `retained`/`contended`: no effect was attempted.
 */
export type ResourceStewardStatus = 'absent-observed' | 'contended' | 'reclaimed' | 'retained' | 'uncertain';

const hostCallback = new AsyncLocalStorage<FileResourceSteward>();
const lifecycleEvents = 4;
const recordAttempts = 4;
const stewardBounds = Object.freeze({ maximumDepth: 64, maximumEntries: 100_000, maximumResourcesPerPass: 1024 });

function bounded(value: unknown, maximum: number, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new ResourceStewardError('configuration', `Invalid resource steward ${label}`);
  }

  return value;
}

/** Own enumerable data members of a plain object: exactly `members`, read without invoking accessors. */
function closedMembers(value: unknown, members: readonly string[], label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new ResourceStewardError('configuration', `Invalid ${label}`);
  }

  const keys = Reflect.ownKeys(value);
  const plain = keys.every(key => {
    const descriptor = typeof key === 'string' ? Object.getOwnPropertyDescriptor(value, key) : undefined;
    return descriptor !== undefined && Object.hasOwn(descriptor, 'value') && descriptor.enumerable === true && members.includes(key as string);
  });
  if (!plain || keys.length !== members.length) {
    throw new ResourceStewardError('configuration', `Invalid ${label} members`);
  }

  return Object.fromEntries(members.map(member => [member, Object.getOwnPropertyDescriptor(value, member)!.value]));
}

function now(): string {
  return new Date().toISOString();
}

/** Resume a bounded pass after its last attempted resource, wrapping the stable resource-ID order. */
function orderedResources(resources: readonly ResourceRecord[], cursor: string | null): readonly ResourceRecord[] {
  if (cursor === null) {
    return resources;
  }

  const index = resources.findIndex(resource => resource.resourceId > cursor);
  return index > 0 ? [...resources.slice(index), ...resources.slice(0, index)] : resources;
}

function pass(kind: ResourceStewardPass['kind'], checkpoint: ResourceCheckpoint, outcomes: readonly ResourceStewardOutcome[], deferred: number, pressure: boolean, truncated: boolean): ResourceStewardPass {
  return Object.freeze({ checkpoint, deferred, kind, outcomes: Object.freeze([...outcomes]), pressure, truncated });
}

function sameIdentity(left: ResourceIdentity, right: ResourceIdentity | null): boolean {
  return right !== null && left.resourceToken === right.resourceToken && left.rootToken === right.rootToken;
}

function scratchRequest(value: unknown): ResourceScratchRequest {
  const data = closedMembers(value, ['assignmentId', 'category', 'ownerId', 'projectId', 'purpose', 'retention', 'runId'], 'scratch request');
  if (data.retention !== 'disposable') {
    throw new ResourceStewardError('configuration', 'Managed scratch requires the explicit disposable retention class');
  }

  if (typeof data.ownerId !== 'string' || typeof data.category !== 'string' || typeof data.purpose !== 'string') {
    throw new ResourceStewardError('configuration', 'Managed scratch requires a known owner, category and purpose');
  }

  return Object.freeze(data) as unknown as ResourceScratchRequest;
}

function stewardConfiguration(value: unknown, policy: ResourceStoragePolicy): FileResourceStewardConfiguration {
  const data = closedMembers(value, ['allowedRootIds', 'limits', 'reclamation', 'retainAnchor'], 'resource steward configuration');
  const rootIds = data.allowedRootIds;
  if (!Array.isArray(rootIds) || !rootIds.length || rootIds.length > resourceBounds.maximumRoots || rootIds.some(rootId => typeof rootId !== 'string' || !policy.roots.some(root => root.rootId === rootId)) || new Set(rootIds).size !== rootIds.length) {
    throw new ResourceStewardError('configuration', 'Allowed root IDs must be distinct roots of the registry policy');
  }

  const limits = closedMembers(data.limits, ['maximumDepth', 'maximumEntries', 'maximumLogicalBytes', 'maximumResourcesPerPass'], 'resource steward limits');
  const reclamation = data.reclamation;
  if (reclamation !== 'authorized' && reclamation !== 'disabled') {
    throw new ResourceStewardError('configuration', 'Reclamation permission must be explicitly authorized or disabled');
  }

  if (typeof data.retainAnchor !== 'function') {
    throw new ResourceStewardError('configuration', 'A host anchor retention operation is required');
  }

  return Object.freeze({
    allowedRootIds: Object.freeze([...(rootIds as string[])].sort()),
    limits: Object.freeze({
      maximumDepth: bounded(limits.maximumDepth, stewardBounds.maximumDepth, 'maximum depth'),
      maximumEntries: bounded(limits.maximumEntries, stewardBounds.maximumEntries, 'maximum entries'),
      maximumLogicalBytes: bounded(limits.maximumLogicalBytes, Number.MAX_SAFE_INTEGER, 'maximum logical bytes'),
      maximumResourcesPerPass: bounded(limits.maximumResourcesPerPass, stewardBounds.maximumResourcesPerPass, 'maximum resources per pass')
    }),
    reclamation,
    retainAnchor: data.retainAnchor as FileResourceStewardConfiguration['retainAnchor']
  });
}

/**
 * Typed steward refusal. `allocation`, `anchor` and `capacity` refuse a scratch scope before its writer runs.
 * `configuration`, `root-unavailable` and `reentrant` refuse unsafe setup or use.
 */
export class ResourceStewardError extends Error {
  readonly reason: ResourceStewardErrorReason;

  constructor(reason: ResourceStewardErrorReason, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ResourceStewardError';
    this.reason = reason;
  }
}

/**
 * Native resource steward for cooperating, explicitly enrolled local writers. It allocates host-named scratch
 * directories directly below enabled owner-selected roots, records every lifecycle fact in a trusted, verified
 * `FileResourceRegistry` and automatically reclaims eligible scratch it can prove it owns.
 *
 * Lifecycle: intent is recorded and the anchor retained before a directory exists; the directory is created exclusively
 * and its root/resource identity and a unique writer are bound and anchored before the writer callback runs. When the
 * callback settles, completion and a fresh bounded observation are recorded, then a collection pass runs. Collection
 * also runs before each allocation and when a steward opens; opening first reconciles pending or uncertain claims.
 * `withUnconfirmedScratch` shares that allocation, but its writer's lifetime is never confirmed: the settled scope is
 * recorded as `writer-ambiguous` uncertainty, which ordinary collection never acts on.
 *
 * Collection acts only on registered, completed, unclaimed resources whose pure assessment is eligible. It revalidates
 * the root, the exact identity and a complete bounded metadata inventory, appends a one-use claim from the exact head
 * and only its own appended claim enters the effect. After retaining the anchor and observing the same inventory again,
 * it removes exactly the observed entries bottom-up, confirms absence and records `removed`. Refusals, interruptions and
 * partial removal become `reclamation-uncertain` and are never retried; restart reconciliation only records observed
 * absence and never removes a surviving path. Pending allocations and unknown or unregistered paths are never touched.
 *
 * Operations on one handle are serialized; independent processes compete through the registry's exact-head claims.
 * Limits: a cooperating local protocol, not a sandbox, adversarial race immunity or proof of power-loss durability.
 * Node cannot prove every filesystem fact; unprovable facts block collection. Logical bytes are not allocated blocks.
 */
export class FileResourceSteward {
  #collectCursor: string | null = null;
  readonly #configuration: FileResourceStewardConfiguration;
  #queue: Promise<void> = Promise.resolve();
  #reconcileCursor: string | null = null;
  readonly #registry: FileResourceRegistry;
  readonly #roots: ReadonlyMap<string, ResourceStewardDirectory>;

  async #allocate(request: ResourceScratchRequest): Promise<ResourceScratch> {
    const fields = scratchRequest(request);
    await this.#collect();
    const snapshot = this.#registry.readSnapshot();
    const resourceId = `scratch-${randomUUID()}`;
    const placement = resolveResourcePlacement(snapshot.policy, fields.category, resourceId);
    if (placement.status !== 'placed' || !this.#roots.has(placement.rootId)) {
      throw new ResourceStewardError('configuration', 'Scratch category is not assigned to a root enabled for this steward');
    }

    const root = this.#root(placement.rootId);
    const capacity = resourceRegistryCapacity(snapshot);
    const admitted = snapshot.resources.filter(resource => resource.state === 'intended' || resource.state === 'active').length;
    const needed = (admitted + 1) * lifecycleEvents;
    if (snapshot.resources.length >= snapshot.policy.limits.maximumResources || capacity.events.available < needed || capacity.bytes.available < needed * resourceBounds.minimumEventBytes) {
      throw new ResourceStewardError('capacity', 'Registry capacity cannot admit another scratch lifecycle; no bytes were created');
    }

    const path = resourceStewardLocation(root, resourceId);
    const writerId = `writer-${randomUUID()}`;
    const intent = this.#registry.append({
      expected: snapshot.head,
      assignmentId: fields.assignmentId,
      at: now(),
      category: fields.category,
      ownerId: fields.ownerId,
      projectId: fields.projectId,
      provenanceSha256: null,
      purpose: fields.purpose,
      relativePath: resourceId,
      reproducibility: 'unknown',
      resourceId,
      retention: 'disposable',
      runId: fields.runId,
      scratch: true,
      type: 'allocation-intended'
    });
    if (intent.status !== 'appended') {
      throw new ResourceStewardError('allocation', 'Scratch admission changed before intent publication; no bytes were created');
    }

    const uncertain = (reason: 'allocation-ambiguous' | 'allocation-failed' | 'writer-ambiguous'): boolean => this.#tryRecord({ at: now(), reason, resourceId, type: 'resource-uncertain' });
    try {
      await this.#retain();
      const admitted = this.#registry.readSnapshot().resources.find(entry => entry.resourceId === resourceId);
      if (admitted?.state !== 'intended' || admitted.updatedSequence !== intent.checkpoint.sequence) {
        throw new Error('Scratch intent no longer matches the admitted allocation');
      }

      this.#root(placement.rootId);
    } catch (error) {
      uncertain('allocation-failed');
      throw new ResourceStewardError('anchor', 'Registry anchor was not retained; no scratch directory was created', { cause: error });
    }

    let created: BigIntStats;
    try {
      created = createResourceStewardDirectory(root, path);
    } catch (error) {
      uncertain((error as NodeJS.ErrnoException | null)?.code === 'EEXIST' ? 'allocation-failed' : 'allocation-ambiguous');
      throw new ResourceStewardError('allocation', 'Scratch directory could not be created; the writer was not invoked', { cause: error });
    }

    try {
      this.#root(placement.rootId);
      this.#record({ at: now(), identity: resourceStewardIdentity(root, created), resourceId, type: 'allocation-bound', writerId });
    } catch (error) {
      uncertain('allocation-ambiguous');
      throw new ResourceStewardError('allocation', 'Scratch directory could not be bound; the writer was not invoked', { cause: error });
    }

    try {
      await this.#retain();
      const bound = this.#registry.readSnapshot().resources.find(entry => entry.resourceId === resourceId);
      const currentRoot = this.#root(placement.rootId);
      const current = observeResourceStewardEntry(path);
      if (bound?.state !== 'active' || bound.writer?.writerId !== writerId || !bound.identity || !current || !current.isDirectory() || current.isSymbolicLink() || !sameIdentity(bound.identity, resourceStewardIdentity(currentRoot, current))) {
        throw new Error('Scratch binding changed before writer dispatch');
      }
    } catch (error) {
      uncertain('writer-ambiguous');
      throw new ResourceStewardError('anchor', 'Registry anchor was not retained after binding; the writer was not invoked', { cause: error });
    }

    return Object.freeze({ path, relativePath: resourceId, resourceId, rootId: placement.rootId, writerId });
  }

  /** One bounded, deterministic collection pass over registered resources in enabled roots, ordered by resource ID. */
  async #collect(): Promise<ResourceStewardPass> {
    const snapshot = this.#registry.readSnapshot();
    if (this.#configuration.reclamation !== 'authorized') {
      return pass('collect', snapshot.head, [], 0, false, false);
    }

    const at = now();
    const outcomes: ResourceStewardOutcome[] = [];
    let deferred = 0;
    let pressure = false;
    let truncated = false;
    for (const resource of orderedResources(snapshot.resources, this.#collectCursor)) {
      if (!this.#roots.has(resource.rootId) || resource.state !== 'completed' || resource.reclamation || !resource.identity) {
        continue;
      }

      const preview = assessResourceRetention(snapshot, resource.resourceId, { activity: 'idle', at, checkpoint: snapshot.head, completeness: 'complete', identity: resource.identity });
      if (preview.disposition !== 'eligible') {
        deferred += 1;
        continue;
      }

      if (outcomes.length >= this.#configuration.limits.maximumResourcesPerPass) {
        truncated = true;
        break;
      }

      const outcome = await this.#collectOne(resource);
      outcomes.push(outcome);
      this.#collectCursor = resource.resourceId;
      if (outcome.reason === 'capacity') {
        pressure = true;
        break;
      }
    }

    if (!truncated && !pressure) {
      this.#collectCursor = null;
    }

    return pass('collect', this.#registry.readSnapshot().head, outcomes, deferred, pressure, truncated);
  }

  async #collectOne(resource: ResourceRecord): Promise<ResourceStewardOutcome> {
    const { resourceId } = resource;
    const identity = resource.identity!;
    const outcome = (status: ResourceStewardStatus, reason: ResourceStewardReason): ResourceStewardOutcome => Object.freeze({ reason, resourceId, status });
    const { limits } = this.#configuration;
    let root: ResourceStewardDirectory;
    let location: string;
    let observed: BigIntStats | null;
    try {
      root = this.#root(resource.rootId);
      location = resourceStewardLocation(root, resource.relativePath);
      observed = observeResourceStewardEntry(location);
    } catch {
      return outcome('retained', 'root-unavailable');
    }

    if (!observed || !sameIdentity(identity, resourceStewardIdentity(root, observed))) {
      return outcome('retained', 'identity-changed');
    }

    let first: ReturnType<typeof inventoryResourceStewardDirectory>;
    try {
      first = inventoryResourceStewardDirectory(location, root.device, limits);
    } catch {
      return outcome('retained', 'inventory-refused');
    }

    if (first.status !== 'complete') {
      return outcome('retained', 'inventory-refused');
    }

    const recorded = resource.observation;
    const current = recorded.sequence === resource.updatedSequence && recorded.completeness === 'complete' && recorded.activity === 'idle' && recorded.entries === first.members && recorded.logicalBytes === first.logicalBytes;
    if (!current && !this.#tryRecord({ activity: 'idle', at: now(), completeness: 'complete', entries: first.members, identity, logicalBytes: first.logicalBytes, physicalBytes: null, resourceId, type: 'resource-observed' })) {
      return resourceRegistryCapacity(this.#registry.readSnapshot()).events.available < 1 ? outcome('retained', 'capacity') : outcome('contended', 'contended');
    }

    // One-use claim from the exact head. A stale, contended or refused claim never enters the effect or rebases.
    const collectionId = `collection-${randomUUID()}`;
    let claimCheckpoint: ResourceCheckpoint;
    try {
      const claim = this.#registry.append({ at: now(), collectionId, entries: first.members, expected: this.#registry.readSnapshot().head, identity, inventorySha256: first.sha256, logicalBytes: first.logicalBytes, resourceId, type: 'reclamation-intended' });
      if (claim.status !== 'appended') {
        return outcome('contended', 'contended');
      }

      claimCheckpoint = claim.checkpoint;
    } catch (error) {
      if (!(error instanceof ResourceRegistryError)) {
        return outcome('uncertain', 'publication-ambiguous');
      }

      return error.reason === 'capacity' ? outcome('retained', 'capacity') : error.reason === 'conflict' ? outcome('contended', 'contended') : outcome('retained', 'not-eligible');
    }

    const uncertain = (reason: ResourceReclamationUncertaintyReason, reported: ResourceStewardReason): ResourceStewardOutcome => {
      this.#tryRecord({ at: now(), collectionId, reason, resourceId, type: 'reclamation-uncertain' });
      return outcome('uncertain', reported);
    };
    try {
      resourceStewardFault('after-claim', resourceId);
      try {
        await this.#retain();
      } catch {
        return uncertain('anchor-unavailable', 'anchor-unavailable');
      }

      resourceStewardFault('before-removal', resourceId);
      // The host anchor handoff is asynchronous. Revalidate the durable claim and exact path after it,
      // including any intervening independent append, before entering the destructive effect.
      const currentClaim = this.#registry.readSnapshot().resources.find(entry => entry.resourceId === resourceId)?.reclamation;
      if (currentClaim?.state !== 'pending' || currentClaim.collectionId !== collectionId || currentClaim.sequence !== claimCheckpoint.sequence || currentClaim.inventorySha256 !== first.sha256 || !sameIdentity(identity, currentClaim.identity)) {
        return uncertain('publication-ambiguous', 'publication-ambiguous');
      }

      this.#root(resource.rootId);
      if (resourceStewardLocation(root, resource.relativePath) !== location) {
        return uncertain('identity-changed', 'identity-changed');
      }

      let second: ReturnType<typeof inventoryResourceStewardDirectory>;
      try {
        this.#root(resource.rootId);
        const again = observeResourceStewardEntry(location);
        if (!again || !sameIdentity(identity, resourceStewardIdentity(root, again))) {
          return uncertain('identity-changed', 'identity-changed');
        }

        second = inventoryResourceStewardDirectory(location, root.device, limits);
      } catch {
        return uncertain('root-unavailable', 'root-unavailable');
      }

      if (second.status !== 'complete') {
        return uncertain('observation-incomplete', 'inventory-changed');
      }

      if (second.sha256 !== first.sha256) {
        return uncertain('inventory-changed', 'inventory-changed');
      }

      try {
        removeResourceStewardInventory(location, second, root);
      } catch (error) {
        if (!(error instanceof ResourceStewardRemovalError)) {
          throw error;
        }

        if (error.removed) {
          return uncertain('partial-removal', 'partial-removal');
        }

        return error.reason === 'changed' ? uncertain('inventory-changed', 'inventory-changed') : uncertain('removal-refused', 'removal-refused');
      }

      resourceStewardFault('after-removal', resourceId);
      this.#root(resource.rootId);
      if (observeResourceStewardEntry(resourceStewardLocation(root, resource.relativePath))) {
        return uncertain('partial-removal', 'partial-removal');
      }
    } catch {
      return uncertain('effect-interrupted', 'effect-interrupted');
    }

    // Removal and absence are confirmed. An unrecorded terminal leaves the claim pending for restart reconciliation.
    if (!this.#tryRecord({ at: now(), collectionId, identity, resourceId, result: 'removed', type: 'reclamation-completed' })) {
      return outcome('uncertain', 'terminal-unrecorded');
    }

    try {
      await this.#retain();
    } catch {
      return outcome('reclaimed', 'anchor-unavailable');
    }

    return outcome('reclaimed', 'removed');
  }

  /** Serialize registry and effect phases on this handle. The host anchor callback may not re-enter its steward. */
  async #exclusive<T>(action: () => Promise<T>): Promise<T> {
    if (hostCallback.getStore() === this) {
      throw new ResourceStewardError('reentrant', 'The host anchor callback must not call its steward');
    }

    const previous = this.#queue;
    let release: () => void = () => undefined;
    this.#queue = new Promise<void>(resolve => {
      release = resolve;
    });
    await previous;
    try {
      return await action();
    } finally {
      release();
    }
  }

  /** Restart reconciliation: record observed absence for pending or uncertain claims; never remove a surviving path. */
  async #reconcile(): Promise<ResourceStewardPass> {
    const snapshot = this.#registry.readSnapshot();
    const outcomes: ResourceStewardOutcome[] = [];
    let truncated = false;
    for (const resource of orderedResources(snapshot.resources, this.#reconcileCursor)) {
      const claim = resource.reclamation;
      if (!claim || claim.state === 'completed' || !this.#roots.has(resource.rootId)) {
        continue;
      }

      if (outcomes.length >= this.#configuration.limits.maximumResourcesPerPass) {
        truncated = true;
        break;
      }

      outcomes.push(await this.#reconcileOne(resource));
      this.#reconcileCursor = resource.resourceId;
    }

    if (!truncated) {
      this.#reconcileCursor = null;
    }

    return pass('reconcile', this.#registry.readSnapshot().head, outcomes, 0, false, truncated);
  }

  async #reconcileOne(resource: ResourceRecord): Promise<ResourceStewardOutcome> {
    const { resourceId } = resource;
    const claim = resource.reclamation!;
    const outcome = (status: ResourceStewardStatus, reason: ResourceStewardReason): ResourceStewardOutcome => Object.freeze({ reason, resourceId, status });
    let absent: boolean;
    try {
      const root = this.#root(resource.rootId);
      if (resourceStewardRootToken(root) !== claim.identity.rootToken) {
        return outcome('retained', 'root-unavailable');
      }

      absent = observeResourceStewardEntry(resourceStewardLocation(root, resource.relativePath)) === null;
    } catch {
      return outcome('retained', 'root-unavailable');
    }

    if (!absent) {
      return outcome('retained', 'path-survives');
    }

    if (!this.#tryRecord({ at: now(), collectionId: claim.collectionId, identity: claim.identity, resourceId, result: 'absent-observed', type: 'reclamation-completed' })) {
      return outcome('retained', 'publication-ambiguous');
    }

    try {
      await this.#retain();
    } catch {
      return outcome('absent-observed', 'anchor-unavailable');
    }

    return outcome('absent-observed', 'absent-observed');
  }

  /** Append one recorded fact from the current exact head; a moved head is re-read because no effect depends on it. */
  #record(input: UnanchoredInput): void {
    for (let attempt = 0; attempt < recordAttempts; attempt += 1) {
      const result = this.#registry.append({ ...input, expected: this.#registry.readSnapshot().head } as ResourceEventInput);
      if (result.status === 'appended') {
        return;
      }
    }

    throw new Error('Resource registry head kept moving; the record was not appended');
  }

  /** Retain the registry's latest verified anchor through the host before any dependent effect. */
  async #retain(): Promise<void> {
    this.#registry.readSnapshot();
    const anchor = this.#registry.anchor();
    await hostCallback.run(this, async () => {
      await this.#configuration.retainAnchor(anchor);
    });
  }

  /** Revalidate an enabled root against the identity observed when the steward opened. */
  #root(rootId: string): ResourceStewardDirectory {
    const expected = this.#roots.get(rootId);
    if (!expected) {
      throw new ResourceStewardError('configuration', `Resource root ${rootId} is not enabled for this steward`);
    }

    let observed: ResourceStewardDirectory;
    try {
      observed = observeResourceStewardRoot(expected.path);
    } catch (error) {
      throw new ResourceStewardError('root-unavailable', `Resource root ${rootId} is unavailable`, { cause: error });
    }

    if (observed.birthtimeNs !== expected.birthtimeNs || observed.device !== expected.device || observed.inode !== expected.inode) {
      throw new ResourceStewardError('root-unavailable', `Resource root ${rootId} changed identity`);
    }

    return expected;
  }

  /**
   * One scratch scope shared by both writer contracts: serialized allocation, exactly one writer invocation with its
   * preserved result, serialized bookkeeping for the given writer lifetime, then a collection pass after recording.
   */
  async #scope<T>(request: ResourceScratchRequest, writer: (scratch: ResourceScratch) => Promise<T> | T, lifetime: 'confirmed' | 'unconfirmed'): Promise<ResourceScratchSettlement<T>> {
    if (typeof writer !== 'function') {
      throw new ResourceStewardError('configuration', 'A scratch writer callback is required');
    }

    const scratch = await this.#exclusive(() => this.#allocate(request));
    let result: ResourceScratchSettlement<T>['writer'];
    try {
      result = Object.freeze({ outcome: 'succeeded' as const, value: await writer(scratch) });
    } catch (error) {
      result = Object.freeze({ error, outcome: 'failed' as const });
    }

    let bookkeeping: ResourceScratchSettlement<T>['bookkeeping'];
    try {
      bookkeeping = Object.freeze({ state: await this.#exclusive(() => this.#settle(scratch, result.outcome, lifetime)), status: 'recorded' as const });
    } catch (error) {
      bookkeeping = Object.freeze({ error, status: 'failed' as const });
    }

    let collection: ResourceScratchSettlement<T>['collection'] = Object.freeze({ status: 'skipped' as const });
    if (bookkeeping.status === 'recorded') {
      try {
        collection = Object.freeze({ pass: await this.#exclusive(() => this.#collect()), status: 'completed' as const });
      } catch (error) {
        collection = Object.freeze({ error, status: 'failed' as const });
      }
    }

    return Object.freeze({ bookkeeping, collection, resourceId: scratch.resourceId, writer: result });
  }

  /**
   * Record the settled writer from the verified active resource and its exact writer. A confirmed writer gets completion
   * and a fresh observation, or uncertainty when ownership cannot be established. An unconfirmed writer always gets
   * `writer-ambiguous` uncertainty and is never observed or inventoried. The state is returned only once anchored.
   */
  async #settle(scratch: ResourceScratch, outcome: 'failed' | 'succeeded', lifetime: 'confirmed' | 'unconfirmed'): Promise<ResourceLifecycleState> {
    const { resourceId } = scratch;
    const resource = this.#registry.readSnapshot().resources.find(entry => entry.resourceId === resourceId);
    if (!resource?.identity || resource.state !== 'active' || resource.writer?.writerId !== scratch.writerId) {
      throw new Error('Scratch resource is no longer active under its writer; no completion was recorded');
    }

    let root: ResourceStewardDirectory | null = null;
    let observed: BigIntStats | null = null;
    if (lifetime === 'confirmed') {
      try {
        root = this.#root(resource.rootId);
        observed = observeResourceStewardEntry(scratch.path);
      } catch {
        observed = null;
      }
    }

    if (lifetime === 'unconfirmed' || !root || !observed || !observed.isDirectory() || observed.isSymbolicLink() || !sameIdentity(resource.identity, resourceStewardIdentity(root, observed))) {
      this.#record({ at: now(), reason: 'writer-ambiguous', resourceId, type: 'resource-uncertain' });
      await this.#retain();
      return 'uncertain';
    }

    this.#record({ at: now(), outcome, outcomeEvidenceSha256: null, resourceId, type: 'resource-completed' });
    const inventory = inventoryResourceStewardDirectory(scratch.path, root.device, this.#configuration.limits);
    const measured = inventory.status === 'complete' ? { activity: 'idle' as const, completeness: 'complete' as const, entries: inventory.members, logicalBytes: inventory.logicalBytes } : { activity: 'unknown' as const, completeness: 'unknown' as const, entries: null, logicalBytes: null };
    this.#record({ ...measured, at: now(), identity: resource.identity, physicalBytes: null, resourceId, type: 'resource-observed' });
    await this.#retain();
    return 'completed';
  }

  /** Best-effort record for a refusal path; failure leaves the earlier, more protective state in force. */
  #tryRecord(input: UnanchoredInput): boolean {
    try {
      this.#record(input);
      return true;
    } catch {
      return false;
    }
  }

  private constructor(registry: FileResourceRegistry, configuration: FileResourceStewardConfiguration, roots: ReadonlyMap<string, ResourceStewardDirectory>) {
    this.#configuration = configuration;
    this.#registry = registry;
    this.#roots = roots;
  }

  /**
   * Open a steward over a trusted, verified, writable registry handle with explicit host configuration. Fails closed
   * when the configuration is invalid, the policy dialect is not the host's, an enabled root is unavailable or aliased,
   * or the registry lies inside, contains or is a managed root. Then runs restart reconciliation and one collection pass.
   */
  static async open(registry: FileResourceRegistry, configuration: FileResourceStewardConfiguration): Promise<FileResourceStewardOpening> {
    const { policy } = registry.readSnapshot();
    const settings = stewardConfiguration(configuration, policy);
    const dialect = hostResourceStewardDialect();
    if (policy.dialect !== dialect) {
      throw new ResourceStewardError('configuration', `Registry policy dialect ${policy.dialect} does not match this ${dialect} host`);
    }

    const location = registry.location();
    const roots = new Map<string, ResourceStewardDirectory>();
    for (const rootId of settings.allowedRootIds) {
      const configured = policy.roots.find(entry => entry.rootId === rootId)!;
      let root: ResourceStewardDirectory;
      try {
        root = observeResourceStewardRoot(configured.path);
      } catch (error) {
        throw new ResourceStewardError('root-unavailable', `Resource root ${rootId} is unavailable`, { cause: error });
      }

      const overlaps = resourceStewardPathContains(root.path, location.path, dialect) || resourceStewardPathContains(location.path, root.path, dialect) || (root.device === location.device && root.inode === location.inode);
      if (overlaps) {
        throw new ResourceStewardError('configuration', `Resource root ${rootId} overlaps the registry directory`);
      }

      if ([...roots.values()].some(other => other.device === root.device && other.inode === root.inode)) {
        throw new ResourceStewardError('configuration', `Resource root ${rootId} aliases another enabled root`);
      }

      roots.set(rootId, root);
    }

    const steward = new FileResourceSteward(registry, settings, roots);
    const passes = await steward.#exclusive(async () => [await steward.#reconcile(), await steward.#collect()]);
    return Object.freeze({ passes: Object.freeze(passes), steward });
  }

  /** Run one automatic collection pass now, for a host lifecycle trigger. */
  async collect(): Promise<ResourceStewardPass> {
    return this.#exclusive(() => this.#collect());
  }

  /** Run restart reconciliation now, for a host lifecycle trigger. */
  async reconcile(): Promise<ResourceStewardPass> {
    return this.#exclusive(() => this.#reconcile());
  }

  /**
   * Allocate managed scratch, run one trusted cooperating writer and settle it. Before the callback: a collection pass,
   * capacity admission, recorded intent, anchor retention, exclusive creation, recorded binding and anchor retention.
   * Any failure there rejects with `ResourceStewardError` and the writer is not invoked. The writer must finish all
   * writes before its returned promise settles and must not retain the path or start unregistered descendants. After
   * it settles, completion and a fresh observation are recorded and a collection pass runs; disposable scratch with a
   * successful outcome, no references and no retention window is reclaimed then. Never deletes in a `finally`.
   */
  async withScratch<T>(request: ResourceScratchRequest, writer: (scratch: ResourceScratch) => Promise<T> | T): Promise<ResourceScratchSettlement<T>> {
    return this.#scope(request, writer, 'confirmed');
  }

  /**
   * Allocate managed scratch for a trusted host writer whose lifetime cannot be confirmed, such as a direct child process
   * whose descendants may outlive it. Allocation, its refusals before the callback and the preserved writer result are
   * exactly those of `withScratch`. The callback runs once; its value, error, exit status or an empty directory never
   * imply that all writes have stopped. After it settles, `writer-ambiguous` uncertainty is recorded from the verified
   * active resource and writer and its anchor retained; bookkeeping reports `uncertain` only then, and a failure keeps
   * the earlier protective state. That resource is never completed, observed, inventoried, claimed or removed; the
   * collection pass that follows acts only on other completed resources. Never deletes in a `finally`.
   */
  async withUnconfirmedScratch<T>(request: ResourceScratchRequest, writer: (scratch: ResourceScratch) => Promise<T> | T): Promise<ResourceScratchSettlement<T>> {
    return this.#scope(request, writer, 'unconfirmed');
  }
}

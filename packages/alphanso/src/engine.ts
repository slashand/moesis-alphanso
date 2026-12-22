import { createHash } from 'node:crypto';
import { headroom, quantity, release, reservation, reserve, settle } from './budget.js';
import { configurationEntryReference, connectionReference, providerFingerprint, providerSelection, purposeKey, validateBudgetChange, validateConnection, validateConnections, validateProfile, validateProvider } from './configuration.js';
import { prerequisiteFingerprint, validateTaskGraph } from './task-graph.js';
import { planConfigurationAdditions } from './configuration-transfer.js';
import { decodeReadContextReferences } from './read-context.js';
import { decodeDiscussionTurn, decodeDiscussionTurns, decodeEnvelope } from './codec.js';
import { orderedWorkPackageItems, validateWorkPackageGroups } from './work-package.js';
import { planTaskProfileChange } from './task-profile.js';
import { decodeEngineeringIntentCorrection } from './engineering-intent.js';
import { taskIntentCorrectionReference } from './task-intent.js';
import type { Action, Command, Connection, Envelope, EvidenceKind, Ledger, Provider, RouteRequest, Snapshot, StoreState, Task } from './protocol.js';

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** Optimistic revision rejection happens before copying or mutating authoritative state. */
export class StoreRevisionConflict extends Error {
  constructor() {
    super('Stale store revision');
  }
}
const identifier = (value: string) => {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(value) || ['constructor', 'prototype', '__proto__'].includes(value))
    throw new Error('Invalid identity');
};
export function initialState(ledger?: Ledger): StoreState {
  return {
    schemaVersion: 2, revision: 0, tasks: {}, providers: {}, configuration: { profiles: {}, providerTests: {}, connections: {}, learningClearedUtc: {} }, appliedCommands: {}, ledger: ledger ?? {
      unit: 'USD_MICRO', limit: '0', settled: '0', verificationReserve: '0', repairReserve: '0', reservations: {}, events: [],
    }
  };
}

export function sameSnapshot(left: Snapshot, right: Snapshot): boolean {
  return left.uri === right.uri && left.documentVersion === right.documentVersion && left.sourceSha256 === right.sourceSha256 &&
    left.toolSha256 === right.toolSha256 && left.analysisTarget === right.analysisTarget && left.contextSha256 === right.contextSha256;
}

function validateSnapshot(snapshot: Snapshot) {
  if (!snapshot || typeof snapshot.uri !== 'string' || !/^(file|untitled):/.test(snapshot.uri) || !Number.isSafeInteger(snapshot.documentVersion) || snapshot.documentVersion < 0 ||
    ![snapshot.sourceSha256, snapshot.toolSha256, snapshot.contextSha256].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)) ||
    typeof snapshot.analysisTarget !== 'string' || !snapshot.analysisTarget)
    throw new Error('Invalid source/tool/context snapshot');
}

export function authorize(task: Task, action: Action, uri: string, expected: Snapshot): void {
  if (['paused', 'cancelled', 'review-ready'].includes(task.state))
    throw new Error('Task is not executable');
  if (!sameSnapshot(task.snapshot, expected))
    throw new Error('Stale source snapshot');
  if (['edit', 'execute'].includes(action) && task.policy !== 'implement')
    throw new Error('Intent does not permit implementation effects');
  if (!task.authority.actions.includes(action) || !task.authority.files.includes(uri))
    throw new Error('Action or file outside granted authority');
}

export function conditionState(task: Task, kind: EvidenceKind): 'missing' | 'stale' | 'failed' | 'unknown' | 'passed' {
  const receipts = task.evidence.filter(entry => entry.kind === kind);
  const latest = receipts.filter(entry => sameSnapshot(entry.snapshot, task.snapshot)).at(-1);
  if (latest && latest.prerequisiteSha256 !== task.prerequisiteSha256)
    return 'stale';
  if (kind === 'plan' && latest && latest.artifactSha256 !== createHash('sha256').update(task.workspace?.plan ?? '').digest('hex'))
    return 'stale';
  return latest ? latest.outcome : receipts.length ? 'stale' : 'missing';
}
/** Ready here means only the prerequisite's own declared, current acceptance. */
export function taskBlockers(state: StoreState, task: Task): string[] {
  const blockers: string[] = [];
  const visited = new Set<string>();
  const pending = [...(task.prerequisites ?? [])];
  while (pending.length) {
    const id = pending.pop()!;
    if (visited.has(id))
      continue;
    visited.add(id);
    const prerequisite = state.tasks[id];
    if (!prerequisite || prerequisite.state !== 'review-ready' || prerequisite.requiredEvidence.some(kind => conditionState(prerequisite, kind) !== 'passed'))
      blockers.push(id);
    if (prerequisite)
      pending.push(...(prerequisite.prerequisites ?? []));
  }
  return blockers;
}

export function authorizeTask(state: StoreState, task: Task, action: Action, uri: string, expected: Snapshot): void {
  const current = state.tasks[task.id];
  if (!current || task.prerequisiteSha256 !== current.prerequisiteSha256)
    throw new Error('Task prerequisite acceptance changed');
  if (taskBlockers(state, current).length)
    throw new Error('Task is waiting for prerequisite acceptance');
  authorize(current, action, uri, expected);
}

export function selectRoute(providers: Record<string, Provider>, request: RouteRequest): {
  selected?: Provider;
  rejected: Record<string, string>
} {
  const pool = providerSelection(request);
  const rejected: Record<string, string> = {};
  let selected: Provider | undefined;
  for (const provider of Object.values(providers).sort((left, right) => left.id.localeCompare(right.id))) {
    const reason = pool && !pool.includes(provider.id) ? 'Explicit provider pool excludes this route' :
      request.pinnedProvider && request.pinnedProvider !== provider.id ? 'Pinned provider excludes this route' :
        request.capabilities.some(capability => !provider.capabilities.includes(capability)) ? 'Required modality/tool capability absent' :
          request.reasoning && !provider.reasoning.includes(request.reasoning) ? 'Required reasoning control unsupported' : undefined;
    if (reason)
      rejected[provider.id] = reason;
    else
      selected ??= provider;
  }
  return { selected, rejected };
}

function taskFor(state: StoreState, id: string): Task {
  identifier(id);
  const task = state.tasks[id];
  if (!task)
    throw new Error('Unknown task');
  return task;
}

function mutate(state: StoreState, command: Command) {
  if (command.type === 'set-task-intent') {
    const task = taskFor(state, command.taskId);
    if (task.state === 'cancelled')
      throw new Error('Cancelled tasks cannot change engineering interpretation');
    if (command.correction === null) {
      if (task.workspace)
        delete task.workspace.intentCorrection;
    } else {
      task.workspace ??= { plan: '', notes: [] };
      task.workspace.intentCorrection = decodeEngineeringIntentCorrection(command.correction);
    }
    return;
  }
  if (command.type === 'set-task-profile') {
    const parsed = decodeEnvelope({ id: 'task-profile-validation', expectedRevision: 0, command }).command;
    if (parsed.type !== 'set-task-profile')
      throw new Error('Invalid task profile command');
    const plan = planTaskProfileChange(state, parsed.taskId, parsed.profileId);
    if (plan.noChanges)
      return;
    const task = state.tasks[parsed.taskId];
    if (plan.after.profile === null)
      delete task.intelligence; else
      task.intelligence = structuredClone(plan.after.profile);
    task.intelligenceRevision = plan.after.revision;
    return;
  }
  if (command.type === 'create-package') {
    const decoded = decodeEnvelope({ id: 'package-validation', expectedRevision: 0, command }).command;
    if (decoded.type !== 'create-package')
      throw new Error('Invalid work package command');
    if (Object.values(state.tasks).some(task => task.workPackage?.id === decoded.packageId))
      throw new Error('Work package identity already used');
    if (Object.keys(state.tasks).length + decoded.items.length > 10000)
      throw new Error('Task store count bound reached');
    for (const item of orderedWorkPackageItems(decoded.items)) {
      mutate(state, { type: 'create', task: item.task, ...(item.profileId ? { profileId: item.profileId } : {}) });
      state.tasks[item.task.id].workPackage = { id: decoded.packageId, key: item.key };
    }
    validateWorkPackageGroups(state.tasks);
    return;
  }
  if (command.type === 'append-discussion') {
    if (Object.keys(command).length !== 3 || Object.keys(command).some(key => !['type', 'taskId', 'turn'].includes(key)))
      throw new Error('Unsupported discussion command fields');
    const task = taskFor(state, command.taskId);
    const turn = decodeDiscussionTurn(command.turn);
    if (task.state === 'cancelled')
      throw new Error('Cancelled tasks cannot append discussion');
    if (turn.snapshot.uri !== task.snapshot.uri)
      throw new Error('Discussion references another primary source');
    const discussion = decodeDiscussionTurns([...(task.workspace?.discussion ?? []), turn]);
    task.workspace ??= { plan: '', notes: [] };
    task.workspace.discussion = discussion;
    return;
  }
  if (command.type === 'configuration-add') {
    const plan = planConfigurationAdditions(state, { providers: command.providers, profiles: command.profiles });
    for (const provider of plan.providersToAdd)
      state.providers[provider.id] = structuredClone(provider);
    for (const profile of plan.profilesToAdd)
      state.configuration.profiles[profile.id] = structuredClone(profile);
    return;
  }
  if (command.type === 'create') {
    const task = command.task;
    identifier(task.id);
    validateSnapshot(task.snapshot);
    if (Object.hasOwn(task, 'workPackage'))
      throw new Error('Use atomic package creation to assign work package membership');
    if (task.workspace?.readContext !== undefined)
      decodeReadContextReferences(task.workspace.readContext);
    if (task.workspace?.intentCorrection !== undefined)
      decodeEngineeringIntentCorrection(task.workspace.intentCorrection);
    if (task.workspace?.discussion !== undefined && decodeDiscussionTurns(task.workspace.discussion).some(turn => turn.snapshot.uri !== task.snapshot.uri))
      throw new Error('Discussion references another primary source');
    if (task.intelligence)
      throw new Error('Select a registered intelligence profile by ID; task requirements are captured by the store');
    if (Object.hasOwn(task, 'intelligenceRevision'))
      throw new Error('Task intelligence revision is assigned by explicit profile correction only');
    if (Object.hasOwn(task, 'authorityRevision')) {
      throw new Error('Task authority revision is assigned only by the store');
    }
    const profile = command.profileId === undefined ? undefined : state.configuration.profiles[command.profileId];
    if (command.profileId !== undefined) {
      identifier(command.profileId);
      if (!profile || profile.intent !== task.policy)
        throw new Error('Intelligence profile is unavailable or its intent differs from the objective');
      if (profile.disabled)
        throw new Error('This profile is disabled. Enable it or choose another profile.');
      validateProfile(profile, state.providers);
      // A purpose selects among eligible profiles only; it can never make a profile eligible for work it is not set up for.
      if (task.purpose !== undefined && !(profile.purposes ?? []).some(label => purposeKey(label) === purposeKey(task.purpose!)))
        throw new Error(`${profile.label} is not set up for ${task.purpose}. Add the purpose to the profile or choose another profile.`);
    }
    if (state.tasks[task.id])
      throw new Error('Task identity already used');
    if (task.authority.fileKeys && (task.authority.files.some(uri => !/^[a-f0-9]{64}$/.test(task.authority.fileKeys?.[uri] ?? '')) ||
      Object.keys(task.authority.fileKeys).some(uri => !task.authority.files.includes(uri))))
      throw new Error('Canonical file claims must match the granted source scope');
    if (!task.objective.trim() || task.objective.length > 4000 || !['inspect', 'plan', 'implement', 'review'].includes(task.policy) ||
      task.state !== 'planning' || task.evidence.length || task.authority.egress !== 'denied' || !task.requiredEvidence.length ||
      task.requiredEvidence.some(kind => !['compiler', 'tests', 'visual', 'review', 'plan'].includes(kind)) ||
      task.authority.actions.some(action => !['inspect', 'check', 'edit', 'execute'].includes(action)) ||
      task.authority.files.some(uri => typeof uri !== 'string' || !/^(file|untitled):/.test(uri)))
      throw new Error('Invalid task, authority or acceptance contract');
    if (task.policy === 'implement' && task.authority.actions.includes('edit') && Object.values(state.tasks).some(existing =>
      existing.state !== 'cancelled' && existing.policy === 'implement' && existing.authority.actions.includes('edit') &&
      (existing.authority.files.some(uri => task.authority.files.includes(uri)) ||
        Object.values(existing.authority.fileKeys ?? {}).some(key => Object.values(task.authority.fileKeys ?? {}).includes(key)))))
      throw new Error('File already claimed by an implementation task');
    state.tasks[task.id] = { ...structuredClone(task), ...(profile ? { intelligence: structuredClone(profile) } : {}) };
    if (task.workspace?.intentCorrection !== undefined)
      state.tasks[task.id].workspace!.intentCorrection = decodeEngineeringIntentCorrection(task.workspace.intentCorrection);
    validateTaskGraph(state.tasks);
    return;
  }
  if (command.type === 'provider') {
    const provider = command.provider;
    identifier(provider.id);
    validateProvider(provider);
    // A provider takes its address and API style from its connection; a destination changes only through the connection.
    if (provider.connection !== undefined) {
      const connection = state.configuration.connections[provider.connection];
      if (!connection || connection.adapter !== provider.adapter || connection.endpoint !== provider.endpoint)
        throw new Error('A provider must use its connection\'s API style and address');
    }
    if (state.providers[provider.id] && providerFingerprint(state.providers[provider.id]) !== providerFingerprint(provider))
      delete state.configuration.providerTests[provider.id];
    state.providers[provider.id] = structuredClone(provider);
    for (const profile of Object.values(state.configuration.profiles))
      validateProfile(profile, state.providers);
    return;
  }
  if (command.type === 'provider-remove') {
    identifier(command.providerId);
    if (!state.providers[command.providerId])
      throw new Error('Provider is unavailable');
    const references = Object.values(state.configuration.profiles).filter(profile => profile.pinnedProvider === command.providerId || profile.providerPool?.includes(command.providerId));
    if (references.length)
      throw new Error(`Adjust pinned or pooled profiles before removal: ${references.map(profile => profile.label).join(', ')}`);
    delete state.providers[command.providerId];
    delete state.configuration.providerTests[command.providerId];
    return;
  }
  if (command.type === 'provider-test') {
    const provider = state.providers[command.providerId];
    if (!provider || command.fingerprint !== providerFingerprint(provider))
      throw new Error('Provider changed during the test');
    if (!['passed', 'failed', 'unverified'].includes(command.outcome) || !Number.isFinite(Date.parse(command.observedUtc)) || !command.message.trim() || command.message.length > 4000)
      throw new Error('Invalid provider test receipt');
    state.configuration.providerTests[provider.id] = { fingerprint: command.fingerprint, outcome: command.outcome, observedUtc: command.observedUtc, message: command.message };
    return;
  }
  if (command.type === 'profile') {
    identifier(command.profile.id);
    validateProfile(command.profile, state.providers);
    state.configuration.profiles[command.profile.id] = structuredClone(command.profile);
    validateConnections(state);
    return;
  }
  if (command.type === 'profile-remove') {
    identifier(command.profileId);
    if (!state.configuration.profiles[command.profileId])
      throw new Error('Profile is unavailable');
    const relying = Object.values(state.configuration.profiles).filter(profile => profile.fallback?.includes(command.profileId));
    if (relying.length)
      throw new Error(`Remove it from the fallback of ${relying.map(profile => profile.label).join(', ')} first`);
    delete state.configuration.profiles[command.profileId];
    delete state.configuration.learningClearedUtc[command.profileId];
    return;
  }
  if (command.type === 'connection') {
    const proposed = command.connection;
    identifier(proposed.id);
    validateConnection(proposed);
    const existing = state.configuration.connections[proposed.id];
    // The store assigns the credential revision: a new destination always advances it, so a credential saved for the
    // old destination is never sent to the new one, and every provider on the connection moves with it.
    const moved = existing !== undefined && (existing.adapter !== proposed.adapter || existing.endpoint !== proposed.endpoint);
    const connection: Connection = { ...structuredClone(proposed), credentialRevision: existing ? existing.credentialRevision + (moved ? 1 : 0) : 1 };
    state.configuration.connections[connection.id] = connection;
    for (const provider of Object.values(state.providers)) {
      if (provider.connection !== connection.id)
        continue;
      provider.adapter = connection.adapter;
      if (connection.endpoint === undefined)
        delete provider.endpoint;
      else
        provider.endpoint = connection.endpoint;
      validateProvider(provider);
      if (moved)
        delete state.configuration.providerTests[provider.id];
    }
    for (const profile of Object.values(state.configuration.profiles))
      validateProfile(profile, state.providers);
    return;
  }
  if (command.type === 'connection-remove') {
    identifier(command.connectionId);
    if (!state.configuration.connections[command.connectionId])
      throw new Error('Connection is unavailable');
    const using = Object.values(state.providers).filter(provider => provider.connection === command.connectionId);
    if (using.length)
      throw new Error(`Remove the models of this connection first: ${using.map(provider => provider.label).join(', ')}`);
    delete state.configuration.connections[command.connectionId];
    return;
  }
  if (command.type === 'learning-clear') {
    if (!Number.isFinite(Date.parse(command.observedUtc)))
      throw new Error('Invalid learning time');
    const identities = command.profileId === undefined ? Object.keys(state.configuration.profiles) : [command.profileId];
    for (const identity of identities) {
      identifier(identity);
      if (!state.configuration.profiles[identity])
        throw new Error('Profile is unavailable');
      state.configuration.learningClearedUtc[identity] = command.observedUtc;
    }
    return;
  }
  if (command.type === 'budget') {
    validateBudgetChange(state.ledger, command);
    state.ledger.limit = command.limit;
    state.ledger.verificationReserve = command.verificationReserve;
    state.ledger.repairReserve = command.repairReserve;
    return;
  }
  if (command.type === 'reserve') {
    identifier(command.id);
    const task = taskFor(state, command.taskId);
    if (task.state === 'paused' || task.state === 'cancelled' || task.state === 'review-ready')
      throw new Error('Task cannot reserve resources');
    if (taskBlockers(state, task).length)
      throw new Error('Task is waiting for prerequisite acceptance');
    if (!['implementation', 'verification', 'repair'].includes(command.lane))
      throw new Error('Invalid resource lane');
    reserve(state.ledger, command.id, task.id, command.lane, command.maximum);
    return;
  }
  if (['dispatch', 'unknown', 'release', 'settle'].includes(command.type)) {
    const operation = command as Extract<Command, {
      id: string
    }>;
    const entry = reservation(state.ledger, operation.id);
    if (command.type === 'settle')
      settle(state.ledger, command.id, command.actual);
    else if (command.type === 'release')
      release(state.ledger, command.id);
    else if (command.type === 'dispatch') {
      const task = taskFor(state, entry.taskId);
      if (['paused', 'cancelled', 'review-ready'].includes(task.state) || entry.state !== 'reserved')
        throw new Error('Operation cannot dispatch');
      if (taskBlockers(state, task).length)
        throw new Error('Task is waiting for prerequisite acceptance');
      entry.state = 'dispatched';
    } else if (command.type === 'unknown') {
      if (entry.state !== 'dispatched')
        throw new Error('Only dispatched operations can have unknown outcomes');
      entry.state = 'unknown';
    }
    return;
  }
  if (!('taskId' in command))
    throw new Error('Unsupported command');
  const task = taskFor(state, command.taskId);
  if (command.type === 'set-read-context') {
    const references = decodeReadContextReferences(command.readContext);
    validateSnapshot(command.snapshot);
    if (task.state === 'cancelled')
      throw new Error('Cancelled task read context cannot change');
    if (Object.keys(command).length !== 4 || Object.keys(command).some(key => !['type', 'taskId', 'readContext', 'snapshot'].includes(key)))
      throw new Error('Unsupported read context command fields');
    const previous = task.snapshot;
    const current = command.snapshot;
    if (Object.keys(current).length !== 6 || Object.keys(current).some(key => !['uri', 'documentVersion', 'sourceSha256', 'toolSha256', 'analysisTarget', 'contextSha256'].includes(key)))
      throw new Error('Unsupported read context snapshot fields');
    if (previous.uri !== current.uri || previous.documentVersion !== current.documentVersion || previous.sourceSha256 !== current.sourceSha256 ||
      previous.toolSha256 !== current.toolSha256 || previous.analysisTarget !== current.analysisTarget)
      throw new Error('Refresh the primary source snapshot before changing read context');
    const previousReferences = decodeReadContextReferences(task.workspace?.readContext ?? []);
    const changed = digest(previousReferences) !== digest(references);
    if (changed && previous.contextSha256 === current.contextSha256)
      throw new Error('Changed read context requires a new context snapshot identity');
    if (references.length) {
      task.workspace ??= { plan: '', notes: [] };
      task.workspace.readContext = references;
    } else if (task.workspace)
      delete task.workspace.readContext;
    if (changed || !sameSnapshot(previous, current)) {
      task.snapshot = structuredClone(current);
      if (task.state !== 'paused')
        task.state = 'verifying';
      task.reason = 'Read context changed; captured source and acceptance must be revalidated';
    }
  } else if (command.type === 'plan' || command.type === 'note') {
    if (task.state === 'cancelled' || !command.text.trim() || command.text.length > 32000)
      throw new Error('Invalid task workspace update');
    task.workspace ??= { plan: '', notes: [] };
    if (command.type === 'plan') {
      task.workspace.plan = command.text;
      if (task.state === 'review-ready' && task.requiredEvidence.includes('plan') && conditionState(task, 'plan') !== 'passed') {
        task.state = 'verifying';
        task.reason = 'Saved plan changed; its acceptance must be refreshed';
      }
    }
    else {
      identifier(command.id);
      if (!Number.isFinite(Date.parse(command.observedUtc)) || task.workspace.notes.length >= 512 || task.workspace.notes.some(note => note.id === command.id))
        throw new Error('Invalid task note');
      task.workspace.notes.push({ id: command.id, text: command.text, observedUtc: command.observedUtc });
    }
  } else if (command.type === 'verification') {
    authorizeTask(state, task, 'check', command.evidence.snapshot.uri, command.evidence.snapshot);
    mutate(state, { type: 'evidence', taskId: task.id, evidence: command.evidence });
    task.state = 'verifying';
    mutate(state, { type: 'advance', taskId: task.id });
  } else if (command.type === 'snapshot') {
    validateSnapshot(command.snapshot);
    if (task.state === 'cancelled')
      throw new Error('Cancelled tasks cannot resume');
    if (!sameSnapshot(task.snapshot, command.snapshot)) {
      task.snapshot = structuredClone(command.snapshot);
      if (task.state !== 'paused')
        task.state = 'verifying';
      task.reason = 'Source, tool or context changed; evidence must be refreshed';
    }
  } else if (command.type === 'evidence') {
    const evidence = command.evidence;
    identifier(evidence.id);
    validateSnapshot(evidence.snapshot);
    if (task.state === 'cancelled' || task.evidence.some(entry => entry.id === evidence.id) || !['passed', 'failed', 'unknown'].includes(evidence.outcome) ||
      !task.requiredEvidence.includes(evidence.kind) || !evidence.tool || !evidence.receipt || evidence.receipt.length > 32000 ||
      !Number.isFinite(Date.parse(evidence.observedUtc)))
      throw new Error('Invalid evidence receipt');
    if (evidence.prerequisiteSha256 !== task.prerequisiteSha256)
      throw new Error('Prerequisite acceptance changed during verification');
    task.evidence.push(structuredClone(evidence));
  } else if (command.type === 'pause') {
    if (task.state === 'cancelled' || !command.reason.trim())
      throw new Error('Invalid pause');
    task.state = 'paused';
    task.reason = command.reason;
  } else if (command.type === 'resume') {
    if (task.state !== 'paused')
      throw new Error('Only a paused task resumes');
    task.state = 'planning';
    task.reason = 'Revalidate the current source before continuing';
  } else if (command.type === 'cancel') {
    task.state = 'cancelled';
    task.reason = 'Cancelled; dispatched liabilities remain until reconciled';
    for (const entry of Object.values(state.ledger.reservations)) {
      if (entry.taskId === task.id && entry.state === 'reserved')
        release(state.ledger, entry.id);
    }
  } else if (command.type === 'advance') {
    if (['paused', 'cancelled'].includes(task.state))
      throw new Error('Task cannot advance');
    const conditions = task.requiredEvidence.map(kind => conditionState(task, kind));
    if (taskBlockers(state, task).length) {
      task.state = 'verifying';
      task.reason = 'Waiting for prerequisite acceptance';
    } else if (conditions.every(value => value === 'passed')) {
      task.state = 'review-ready';
      task.reason = 'Declared acceptance evidence is current; owner review remains separate';
    } else if (conditions.includes('failed')) {
      task.state = task.policy === 'implement' && task.authority.actions.includes('edit') ? 'repairing' : 'verifying';
      task.reason = 'Failed verification remains unresolved';
    } else {
      task.state = task.state === 'planning' && task.policy === 'implement' ? 'executing' : 'verifying';
      task.reason = 'Mandatory evidence is missing, unknown or stale';
    }
  }
}
/** All changes, command deduplication and accounting commit in one store transaction. */
export function applyCommand(previous: StoreState, envelope: Envelope): StoreState {
  identifier(envelope.id);
  // Validate the closed new command before hashing can invoke untrusted nested data.
  if (envelope.command.type === 'create-package' || envelope.command.type === 'set-task-profile' || envelope.command.type === 'set-task-intent' || envelope.command.type === 'profile' || envelope.command.type === 'provider' && Object.hasOwn(envelope.command, 'expectedEntry'))
    decodeEnvelope(envelope);
  const hash = digest(envelope.command);
  const applied = previous.appliedCommands[envelope.id];
  if (applied) {
    if (applied.hash !== hash)
      throw new Error('Command identity reused with different content');
    return previous;
  }
  if (envelope.expectedRevision !== previous.revision)
    throw new StoreRevisionConflict();
  if (envelope.command.type === 'set-task-intent') {
    const command = envelope.command, task = taskFor(previous, command.taskId);
    if (task.state === 'cancelled')
      throw new Error('Cancelled tasks cannot change engineering interpretation');
    if (command.expectedCorrection !== taskIntentCorrectionReference(task.workspace?.intentCorrection))
      throw new Error('Engineering interpretation changed since this draft began; your correction is preserved. Reload the saved interpretation before replacing it.');
    const correction = command.correction === null ? null : decodeEngineeringIntentCorrection(command.correction);
    if (digest(task.workspace?.intentCorrection ?? null) === digest(correction))
      return previous;
  }
  if (envelope.command.type === 'connection' && Object.hasOwn(envelope.command, 'expectedEntry')) {
    const current = previous.configuration.connections[envelope.command.connection.id];
    if (envelope.command.expectedEntry !== (current === undefined ? null : connectionReference(current)))
      throw new Error('Connection changed since this draft began. Review the current saved connection; your draft is preserved.');
  }
  const guardedConfiguration = (envelope.command.type === 'provider' || envelope.command.type === 'profile') && Object.hasOwn(envelope.command, 'expectedEntry');
  if (guardedConfiguration && (envelope.command.type === 'provider' || envelope.command.type === 'profile')) {
    const command = envelope.command;
    const proposed = command.type === 'provider' ? command.provider : command.profile;
    const current = command.type === 'provider' ? previous.providers[proposed.id] : previous.configuration.profiles[proposed.id];
    const currentReference = current === undefined ? null : configurationEntryReference(current);
    if (command.expectedEntry !== currentReference)
      throw new Error('Configuration entry changed since this draft began. Review the current saved entry; your draft is preserved.');
    // Compare only after the base guard. A stale draft cannot masquerade as a successful no-op.
    if (current && currentReference === configurationEntryReference(proposed))
      return previous;
  }
  if (Object.keys(previous.appliedCommands).length >= 10000)
    throw new Error('Store command bound reached; checkpoint required');
  const next = structuredClone(previous);
  mutate(next, envelope.command);
  // Metadata-only additions cannot change task snapshots, prerequisite acceptance or evidence.
  // Preserve even readable legacy lifecycle states instead of reconciling unrelated task data.
  if (envelope.command.type === 'create-package') {
    // A valid old store cannot refer to these previously absent IDs. Compute only new
    // acceptance identities; unrelated readable legacy tasks remain byte-equivalent.
    for (const item of envelope.command.items) {
      if (!Object.hasOwn(next.tasks, item.task.id))
        throw new Error('Missing package task.');
      const task = next.tasks[item.task.id];
      const fingerprint = prerequisiteFingerprint(next.tasks, task);
      if (fingerprint)
        task.prerequisiteSha256 = fingerprint; else
        delete task.prerequisiteSha256;
    }
  } else if (!guardedConfiguration && envelope.command.type !== 'configuration-add' && envelope.command.type !== 'append-discussion' && envelope.command.type !== 'set-task-profile' && envelope.command.type !== 'set-task-intent') {
    for (const task of Object.values(next.tasks)) {
      const fingerprint = prerequisiteFingerprint(next.tasks, task);
      if (fingerprint)
        task.prerequisiteSha256 = fingerprint;
      else
        delete task.prerequisiteSha256;
    }
    for (const task of Object.values(next.tasks))
      if (task.state === 'review-ready' && taskBlockers(next, task).length) {
        task.state = 'verifying';
        task.reason = 'Prerequisite acceptance changed; dependent evidence must be reviewed';
      }
    for (const task of Object.values(next.tasks))
      if (task.state === 'review-ready' && task.requiredEvidence.some(kind => conditionState(task, kind) !== 'passed')) {
        task.state = 'verifying';
        task.reason = 'Prerequisite evidence changed; dependent acceptance is stale';
      }
  }
  const command = envelope.command;
  // Durable revocation markers are independent of content fingerprints. Restoring a
  // former value cannot reactivate a previously admitted execution. Ordinary plan,
  // source and evidence progress is not an authority change.
  if ('taskId' in command) {
    const before = previous.tasks[command.taskId];
    const after = next.tasks[command.taskId];
    if (before && after && (['pause', 'resume', 'cancel'].includes(command.type) ||
      command.type === 'set-read-context' && digest(before.workspace?.readContext ?? []) !== digest(after.workspace?.readContext ?? []))) {
      after.authorityRevision = next.revision + 1;
    }
  }
  if (command.type === 'provider' || command.type === 'provider-remove' || command.type === 'configuration-add' || command.type === 'connection') {
    // A connection that moves to a new destination moves its providers, which revokes every approval made for them.
    const ids = command.type === 'provider' ? [command.provider.id] : command.type === 'provider-remove' ? [command.providerId]
      : command.type === 'connection' ? Object.keys(next.providers).filter(id => next.providers[id].connection === command.connection.id) : command.providers.map(provider => provider.id);
    for (const id of ids) {
      const before = previous.providers[id];
      const after = next.providers[id];
      if ((!before && after) || (before && !after) || (before && after && providerFingerprint(before) !== providerFingerprint(after))) {
        next.providerRevisions ??= {};
        next.providerRevisions[id] = next.revision + 1;
      }
    }
    if (Object.keys(next.providerRevisions ?? {}).length > 10000) {
      throw new Error('Provider revision bound reached; checkpoint required');
    }
  }
  if (command.type === 'reserve' || command.type === 'dispatch' || command.type === 'unknown' || command.type === 'release' || command.type === 'settle' || command.type === 'cancel') {
    next.ledger.events.push({
      commandId: envelope.id, revision: next.revision + 1, operation: command.type,
      id: command.type === 'cancel' ? command.taskId : command.id,
      ...(command.type === 'reserve' ? { maximum: command.maximum, lane: command.lane } : {}),
      ...(command.type === 'settle' ? { actual: command.actual } : {})
    });
  }
  quantity(next.ledger.verificationReserve);
  quantity(next.ledger.repairReserve);
  if (headroom(next.ledger) < quantity(next.ledger.verificationReserve) + quantity(next.ledger.repairReserve))
    throw new Error('Accounting conservation violated');
  next.revision++;
  next.appliedCommands[envelope.id] = { hash, revision: next.revision };
  return next;
}

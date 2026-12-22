import { headroom, quantity } from './budget.js';
import { prerequisiteFingerprint, validateTaskGraph } from './task-graph.js';
import { providerSelection, upgradeToConnections, validateConnection, validateConnections, validateProfileShape, validateProvider } from './configuration.js';
import { decodeReadContextReferences } from './read-context.js';
import { decodeEngineeringIntentCorrection } from './engineering-intent.js';
import { decodeWorkPackageCommand, decodeWorkPackageMembership, validateWorkPackageGroups } from './work-package.js';
import { createHash } from 'node:crypto';
import { decodeInferenceFacts } from './inference-facts.js';
import type { Action, Authority, BudgetLane, Command, Connection, DiscussionTurn, Envelope, Evidence, EvidenceKind, IntelligenceProfile, Ledger, Provider, Snapshot, StoreState, Task, TaskPolicy, TaskState } from './protocol.js';

export const MAXIMUM_DISCUSSION_TURNS = 8;
export const MAXIMUM_DISCUSSION_BYTES = 64 * 1024;
export const MAXIMUM_DISCUSSION_QUESTION_BYTES = 4 * 1024;
export const MAXIMUM_DISCUSSION_ANSWER_BYTES = 16 * 1024;

function discussionObject(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    required.some(key => !Object.hasOwn(value, key)) || Reflect.ownKeys(value).some(key => typeof key !== 'string' ||
      ![...required, ...optional].includes(key) || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!, 'value')))
    throw new Error('Unknown or missing discussion fields');
  return value as Record<string, unknown>;
}

function freezeDiscussion<Value>(value: Value): Value {
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value))
      freezeDiscussion(entry);
    Object.freeze(value);
  }
  return value;
}
/** Metadata only. A valid origin neither authorizes dispatch nor establishes the server's egress behavior. */
export function decodeDiscussionOrigin(value: unknown): string {
  if (typeof value !== 'string' || Buffer.byteLength(value) > 2048 || Buffer.from(value).toString('utf8') !== value || /[\u0000-\u0020\u007f]/u.test(value))
    throw new Error('Invalid bounded discussion origin');
  try {
    const origin = new URL(value);
    if (!['http:', 'https:'].includes(origin.protocol) || !origin.hostname || origin.origin !== value || origin.username || origin.password || origin.search || origin.hash)
      throw new Error('Not a canonical HTTP origin');
  } catch {
    throw new Error('Discussion origin must be a canonical credential-free HTTP(S) origin');
  }
  return value;
}

function discussionText(value: unknown, maximumBytes: number): string {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value) > maximumBytes || value.includes('\0') || Buffer.from(value).toString('utf8') !== value)
    throw new Error('Invalid bounded discussion text');
  return value;
}

export function decodeDiscussionSnapshot(value: unknown): Snapshot {
  const source = discussionObject(value, ['uri', 'documentVersion', 'sourceSha256', 'toolSha256', 'analysisTarget', 'contextSha256']);
  const snapshot = decodeSnapshot(source);
  if (Buffer.byteLength(snapshot.uri) > 8192 || snapshot.uri.includes('\0') || Buffer.from(snapshot.uri).toString('utf8') !== snapshot.uri ||
    !snapshot.analysisTarget.trim() || Buffer.byteLength(snapshot.analysisTarget) > 256 || snapshot.analysisTarget.includes('\0') || Buffer.from(snapshot.analysisTarget).toString('utf8') !== snapshot.analysisTarget)
    throw new Error('Invalid bounded discussion source binding');
  return snapshot;
}
/** Strict host-supplied reference validation, not authentication of wire bytes, source, provenance or answer correctness. */
export function decodeDiscussionTurn(value: unknown): DiscussionTurn {
  const entry = discussionObject(value, ['id', 'question', 'answer', 'snapshot', 'origin', 'inferenceFacts'], ['prerequisiteSha256']);
  if (typeof entry.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(entry.id) || ['constructor', 'prototype', '__proto__'].includes(entry.id))
    throw new Error('Invalid discussion run identity');
  const question = discussionText(entry.question, MAXIMUM_DISCUSSION_QUESTION_BYTES);
  const answer = discussionText(entry.answer, MAXIMUM_DISCUSSION_ANSWER_BYTES);
  const snapshot = decodeDiscussionSnapshot(entry.snapshot);
  const inferenceFacts = decodeInferenceFacts(entry.inferenceFacts);
  if (inferenceFacts.resultArtifactSha256 !== createHash('sha256').update(JSON.stringify(answer)).digest('hex'))
    throw new Error('Discussion answer does not match its inference artifact reference');
  const prerequisiteSha256 = entry.prerequisiteSha256;
  if (Object.hasOwn(entry, 'prerequisiteSha256') && (typeof prerequisiteSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(prerequisiteSha256)))
    throw new Error('Invalid discussion prerequisite reference');
  const result: DiscussionTurn = {
    id: entry.id, question, answer, snapshot,
    ...(typeof prerequisiteSha256 === 'string' ? { prerequisiteSha256 } : {}), origin: decodeDiscussionOrigin(entry.origin), inferenceFacts
  };
  if (Buffer.byteLength(JSON.stringify(result)) > MAXIMUM_DISCUSSION_BYTES)
    throw new Error('Discussion exceeds its serialized byte bound');
  return freezeDiscussion(result);
}

export function decodeDiscussionTurns(value: unknown): readonly DiscussionTurn[] {
  if (!Array.isArray(value) || value.length > MAXIMUM_DISCUSSION_TURNS || Reflect.ownKeys(value).length !== value.length + 1 ||
    Array.from({ length: value.length }, (unused, index) => index).some(index => !Object.hasOwn(value, index) || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, index)!, 'value')))
    throw new Error('Discussion requires a dense bounded list');
  const turns = value.map(decodeDiscussionTurn);
  if (new Set(turns.map(turn => turn.id)).size !== turns.length)
    throw new Error('Duplicate discussion run identity');
  if (Buffer.byteLength(JSON.stringify(turns)) > MAXIMUM_DISCUSSION_BYTES)
    throw new Error('Discussion exceeds its serialized byte bound');
  return Object.freeze(turns);
}

function object(value: unknown, fields: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key)))
    throw new Error('Unsupported contract fields');
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  if (typeof value !== 'string' || value.length > 32000)
    throw new Error('Expected bounded text');
  return value;
}

function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error('Expected unsigned revision');
  return value;
}

function choice<Kind extends string>(value: unknown, choices: readonly Kind[]): Kind {
  if (typeof value !== 'string' || !choices.includes(value as Kind))
    throw new Error('Unsupported contract value');
  return value as Kind;
}

function list<Kind>(value: unknown, parse: (entry: unknown) => Kind, maximumLength = 512): Kind[] {
  if (!Array.isArray(value) || value.length > maximumLength)
    throw new Error('Expected bounded contract list');
  return value.map(parse);
}
const evidenceKind = (value: unknown) => choice<EvidenceKind>(value, ['compiler', 'tests', 'visual', 'review', 'plan']);
const lane = (value: unknown) => choice<BudgetLane>(value, ['implementation', 'verification', 'repair']);
function exact(value: unknown): string {
  const result = text(value);
  quantity(result);
  return result;
}

export function decodeSnapshot(value: unknown): Snapshot {
  const entry = object(value, ['uri', 'documentVersion', 'sourceSha256', 'toolSha256', 'analysisTarget', 'contextSha256']);
  const hash = (value: unknown) => {
    const result = text(value);
    if (!/^[a-f0-9]{64}$/.test(result))
      throw new Error('Invalid content hash');
    return result;
  };
  const uri = text(entry.uri);
  if (!/^(file|untitled):/.test(uri))
    throw new Error('Unsupported source URI');
  return {
    uri, documentVersion: integer(entry.documentVersion), sourceSha256: hash(entry.sourceSha256),
    toolSha256: hash(entry.toolSha256), analysisTarget: text(entry.analysisTarget), contextSha256: hash(entry.contextSha256)
  };
}

function authority(value: unknown): Authority {
  const entry = object(value, ['actions', 'files', 'egress', 'fileKeys']);
  let fileKeys: Record<string, string> | undefined;
  if (entry.fileKeys !== undefined) {
    const entries = Object.entries(recordForKeys(entry.fileKeys));
    if (entries.length > 512 || entries.some(([uri, key]) => !/^(file|untitled):/.test(uri) || typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)))
      throw new Error('Invalid canonical file claims');
    fileKeys = Object.fromEntries(entries.map(([uri, key]) => [uri, text(key)]));
  }
  const files = list(entry.files, text);
  if (fileKeys && (files.some(uri => !fileKeys?.[uri]) || Object.keys(fileKeys).some(uri => !files.includes(uri))))
    throw new Error('Canonical claims must match granted source scope');
  return {
    actions: list(entry.actions, value => choice<Action>(value, ['inspect', 'check', 'edit', 'execute'])),
    files, egress: choice(entry.egress, ['denied']), ...(fileKeys ? { fileKeys } : {})
  };
}

function recordForKeys(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected file identity map');
  return value as Record<string, unknown>;
}

function evidence(value: unknown): Evidence {
  const entry = object(value, ['id', 'kind', 'snapshot', 'outcome', 'tool', 'observedUtc', 'receipt', 'artifactSha256', 'prerequisiteSha256']);
  return {
    id: text(entry.id), kind: evidenceKind(entry.kind), snapshot: decodeSnapshot(entry.snapshot),
    outcome: choice(entry.outcome, ['passed', 'failed', 'unknown']), tool: text(entry.tool), observedUtc: text(entry.observedUtc), receipt: text(entry.receipt),
    ...(entry.artifactSha256 === undefined ? {} : { artifactSha256: text(entry.artifactSha256) }),
    ...(entry.prerequisiteSha256 === undefined ? {} : { prerequisiteSha256: text(entry.prerequisiteSha256) })
  };
}

function task(value: unknown): Task {
  const entry = object(value, ['id', 'objective', 'policy', 'authority', 'state', 'snapshot', 'requiredEvidence', 'evidence', 'reason', 'workspace', 'prerequisites', 'prerequisiteSha256', 'intelligence', 'intelligenceRevision', 'workPackage', 'authorityRevision', 'purpose']);
  const workspace = entry.workspace === undefined ? undefined : object(entry.workspace, ['plan', 'notes', 'readContext', 'discussion', 'intentCorrection']);
  const result = {
    id: text(entry.id), objective: text(entry.objective), policy: choice<TaskPolicy>(entry.policy, ['inspect', 'plan', 'implement', 'review']),
    authority: authority(entry.authority), state: choice<TaskState>(entry.state, ['planning', 'executing', 'verifying', 'repairing', 'review-ready', 'paused', 'cancelled']),
    snapshot: decodeSnapshot(entry.snapshot), requiredEvidence: list(entry.requiredEvidence, evidenceKind), evidence: list(entry.evidence, evidence),
    ...(entry.reason === undefined ? {} : { reason: text(entry.reason) }),
    ...(entry.prerequisites === undefined ? {} : { prerequisites: list(entry.prerequisites, text, 64) }),
    ...(entry.prerequisiteSha256 === undefined ? {} : { prerequisiteSha256: text(entry.prerequisiteSha256) }),
    ...(entry.intelligence === undefined ? {} : { intelligence: profile(entry.intelligence) }),
    ...(Object.hasOwn(entry, 'intelligenceRevision') ? { intelligenceRevision: taskIntelligenceRevision(entry.intelligenceRevision) } : {}),
    ...(Object.hasOwn(entry, 'workPackage') ? { workPackage: decodeWorkPackageMembership(entry.workPackage) } : {}),
    ...(Object.hasOwn(entry, 'authorityRevision') ? { authorityRevision: integer(entry.authorityRevision) } : {}),
    ...(Object.hasOwn(entry, 'purpose') ? { purpose: purposeLabel(entry.purpose) } : {}),
    ...(workspace ? {
      workspace: {
        plan: text(workspace.plan), notes: list(workspace.notes, value => {
          const note = object(value, ['id', 'text', 'observedUtc']);
          return { id: text(note.id), text: text(note.text), observedUtc: text(note.observedUtc) };
        }), ...(workspace.readContext === undefined ? {} : { readContext: decodeReadContextReferences(workspace.readContext) }),
        ...(workspace.discussion === undefined ? {} : { discussion: decodeDiscussionTurns(workspace.discussion) }),
        ...(workspace.intentCorrection === undefined ? {} : { intentCorrection: decodeEngineeringIntentCorrection(workspace.intentCorrection) })
      }
    } : {})
  };
  if (!result.objective.trim() || !result.requiredEvidence.length || result.authority.files.some(uri => !/^(file|untitled):/.test(uri)))
    throw new Error('Invalid task acceptance or source scope');
  if (result.intelligence?.intent !== undefined && result.intelligence.intent !== result.policy)
    throw new Error('Task intelligence intent differs from its policy');
  if (result.workspace?.discussion?.some(turn => turn.snapshot.uri !== result.snapshot.uri))
    throw new Error('Discussion references another primary source');
  return result;
}

function provider(value: unknown): Provider {
  const entry = object(value, ['id', 'label', 'adapter', 'model', 'capabilities', 'reasoning', 'purpose', 'endpoint', 'connection']);
  return {
    id: text(entry.id), label: text(entry.label), adapter: choice(entry.adapter, ['simulator', 'ollama', 'openai-chat-local', 'openai-responses-local', 'openai-responses', 'openai-chat', 'anthropic-messages', 'gemini-generate-content']), model: text(entry.model),
    capabilities: list(entry.capabilities, value => choice(value, ['text', 'tools', 'image-input'])),
    reasoning: list(entry.reasoning, value => choice(value, ['low', 'medium', 'high'])), purpose: choice(entry.purpose, ['simulation', 'inference']),
    ...(entry.endpoint === undefined ? {} : { endpoint: text(entry.endpoint) }),
    ...(entry.connection === undefined ? {} : { connection: text(entry.connection) })
  };
}

/** A flag that is either absent or exactly true. */
function presentFlag(value: unknown): true {
  if (value !== true)
    throw new Error('Invalid flag');
  return true;
}

/** A purpose label: trimmed, 1 to 60 characters, no control characters. Labels never grant anything. */
function purposeLabel(value: unknown): string {
  const label = text(value);
  if (label !== label.trim() || !label || label.length > 60 || /[\u0000-\u001f\u007f]/u.test(label))
    throw new Error('Invalid purpose label');
  return label;
}

function connection(value: unknown): Connection {
  const entry = object(value, ['id', 'label', 'adapter', 'endpoint', 'credentialRevision']);
  const result: Connection = {
    id: text(entry.id), label: text(entry.label),
    adapter: choice<Connection['adapter']>(entry.adapter, ['ollama', 'openai-chat-local', 'openai-responses-local', 'openai-responses', 'openai-chat', 'anthropic-messages', 'gemini-generate-content']),
    ...(entry.endpoint === undefined ? {} : { endpoint: text(entry.endpoint) }), credentialRevision: integer(entry.credentialRevision)
  };
  validateConnection(result);
  return result;
}

function profile(value: unknown): IntelligenceProfile {
  const entry = object(value, ['id', 'label', 'intent', 'capabilities', 'reasoning', 'pinnedProvider', 'providerPool', 'routingPreference', 'purposes', 'instructions', 'disabled', 'fallback', 'limits']);
  const limits = entry.limits === undefined ? undefined : object(entry.limits, ['maximumOutputTokens', 'timeoutSeconds']);
  const pool = providerSelection(entry);
  const result: IntelligenceProfile = {
    id: text(entry.id), label: text(entry.label), intent: choice(entry.intent, ['inspect', 'plan', 'implement', 'review']),
    capabilities: list(entry.capabilities, value => choice(value, ['text', 'tools', 'image-input'])),
    ...(entry.reasoning === undefined ? {} : { reasoning: choice<NonNullable<IntelligenceProfile['reasoning']>>(entry.reasoning, ['low', 'medium', 'high']) }),
    ...(entry.pinnedProvider === undefined ? {} : { pinnedProvider: text(entry.pinnedProvider) }),
    ...(pool === undefined ? {} : { providerPool: pool }),
    ...(Object.hasOwn(entry, 'routingPreference') ? { routingPreference: choice<NonNullable<IntelligenceProfile['routingPreference']>>(entry.routingPreference, ['reliability-first', 'latency-first']) } : {}),
    ...(entry.purposes === undefined ? {} : { purposes: list(entry.purposes, purposeLabel, 16) }),
    ...(entry.instructions === undefined ? {} : { instructions: text(entry.instructions) }),
    ...(entry.disabled === undefined ? {} : { disabled: presentFlag(entry.disabled) }),
    ...(entry.fallback === undefined ? {} : { fallback: list(entry.fallback, text, 8) }),
    ...(limits === undefined ? {} : {
      limits: {
        ...(limits.maximumOutputTokens === undefined ? {} : { maximumOutputTokens: integer(limits.maximumOutputTokens) }),
        ...(limits.timeoutSeconds === undefined ? {} : { timeoutSeconds: integer(limits.timeoutSeconds) })
      }
    })
  };
  validateProfileShape(result);
  return result;
}
/** Shared strict boundary for captured profile metadata; retained legacy profiles keep their existing decoder. */
export function decodeIntelligenceProfile(value: unknown): IntelligenceProfile {
  const entry = discussionObject(value, ['id', 'label', 'intent', 'capabilities'],
    ['reasoning', 'pinnedProvider', 'providerPool', 'routingPreference', 'purposes', 'instructions', 'disabled', 'fallback', 'limits']);
  if (!Array.isArray(entry.capabilities) || Object.getPrototypeOf(entry.capabilities) !== Array.prototype || entry.capabilities.length > 3 || Reflect.ownKeys(entry.capabilities).length !== entry.capabilities.length + 1 ||
    Array.from({ length: entry.capabilities.length }, (unused, index) => index).some(index => !Object.hasOwn(entry.capabilities!, index) ||
      !Object.hasOwn(Object.getOwnPropertyDescriptor(entry.capabilities!, index)!, 'value')))
    throw new Error('Profile capabilities require a dense bounded list');
  if (Object.hasOwn(entry, 'reasoning') && entry.reasoning === undefined || Object.hasOwn(entry, 'pinnedProvider') && entry.pinnedProvider === undefined)
    throw new Error('Invalid explicit optional profile metadata');
  // Retained profile labels use the existing bounded text contract. Preserve their
  // literal contents so a legacy capture can be inspected and explicitly corrected.
  return profile(entry);
}

function taskIntelligenceRevision(value: unknown): number {
  const revision = integer(value);
  if (revision < 1 || revision > 10000)
    throw new Error('Invalid retained task intelligence revision');
  return revision;
}

function taskProfileIdentity(value: unknown): string {
  const result = text(value);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(result) || ['constructor', 'prototype', '__proto__'].includes(result))
    throw new Error('Invalid task profile identity');
  return result;
}

function expectedConfigurationEntry(entry: Record<string, unknown>): {
  expectedEntry?: string | null
} {
  if (!Object.hasOwn(entry, 'expectedEntry'))
    return {};
  const reference = entry.expectedEntry;
  if (reference !== null && (typeof reference !== 'string' || !/^[a-f0-9]{64}$/.test(reference)))
    throw new Error('Invalid expected configuration entry reference');
  return { expectedEntry: reference };
}

function command(value: unknown): Command {
  if (!value || typeof value !== 'object' || !('type' in value))
    throw new Error('Missing command type');
  switch (value.type) {
    case 'set-task-intent': {
      const entry = discussionObject(value, ['type', 'taskId', 'correction', 'expectedCorrection']);
      if (entry.expectedCorrection !== null && (typeof entry.expectedCorrection !== 'string' || !/^[a-f0-9]{64}$/.test(entry.expectedCorrection)))
        throw new Error('Invalid engineering interpretation base reference');
      return { type: 'set-task-intent', taskId: taskProfileIdentity(entry.taskId), correction: entry.correction === null ? null : decodeEngineeringIntentCorrection(entry.correction), expectedCorrection: entry.expectedCorrection as string | null };
    }
    case 'set-task-profile': {
      const entry = discussionObject(value, ['type', 'taskId', 'profileId']);
      return { type: 'set-task-profile', taskId: taskProfileIdentity(entry.taskId), profileId: entry.profileId === null ? null : taskProfileIdentity(entry.profileId) };
    }
    case 'create-package': return decodeWorkPackageCommand(value, task);
    case 'create': {
      const entry = object(value, ['type', 'task', 'profileId']);
      return { type: 'create', task: task(entry.task), ...(entry.profileId === undefined ? {} : { profileId: text(entry.profileId) }) };
    }
    case 'provider': {
      const entry = discussionObject(value, ['type', 'provider'], ['expectedEntry']);
      return { type: 'provider', provider: provider(entry.provider), ...expectedConfigurationEntry(entry) };
    }
    case 'configuration-add': {
      const entry = object(value, ['type', 'providers', 'profiles']);
      let bytes = 0;
      const bounded = <Value>(parse: (value: unknown) => Value) => (value: unknown): Value => {
        const decoded = parse(value);
        bytes += Buffer.byteLength(JSON.stringify(decoded));
        if (bytes > 256 * 1024)
          throw new Error('Configuration command exceeds 256 KiB');
        return decoded;
      };
      return { type: 'configuration-add', providers: list(entry.providers, bounded(provider), 10000), profiles: list(entry.profiles, bounded(profile), 10000) };
    }
    case 'profile': {
      const entry = discussionObject(value, ['type', 'profile'], ['expectedEntry']);
      return { type: 'profile', profile: profile(entry.profile), ...expectedConfigurationEntry(entry) };
    }
    case 'profile-remove': {
      const entry = object(value, ['type', 'profileId']);
      return { type: 'profile-remove', profileId: text(entry.profileId) };
    }
    case 'provider-remove': {
      const entry = object(value, ['type', 'providerId']);
      return { type: 'provider-remove', providerId: text(entry.providerId) };
    }
    case 'provider-test': {
      const entry = object(value, ['type', 'providerId', 'fingerprint', 'outcome', 'observedUtc', 'message']);
      return {
        type: 'provider-test', providerId: text(entry.providerId), fingerprint: text(entry.fingerprint),
        outcome: choice(entry.outcome, ['passed', 'failed', 'unverified']), observedUtc: text(entry.observedUtc), message: text(entry.message)
      };
    }
    case 'connection': {
      const entry = discussionObject(value, ['type', 'connection'], ['expectedEntry']);
      return { type: 'connection', connection: connection(entry.connection), ...expectedConfigurationEntry(entry) };
    }
    case 'connection-remove': {
      const entry = object(value, ['type', 'connectionId']);
      return { type: 'connection-remove', connectionId: text(entry.connectionId) };
    }
    case 'learning-clear': {
      const entry = object(value, ['type', 'profileId', 'observedUtc']);
      return { type: 'learning-clear', ...(entry.profileId === undefined ? {} : { profileId: text(entry.profileId) }), observedUtc: text(entry.observedUtc) };
    }
    case 'budget': {
      const entry = object(value, ['type', 'limit', 'verificationReserve', 'repairReserve']);
      return { type: 'budget', limit: exact(entry.limit), verificationReserve: exact(entry.verificationReserve), repairReserve: exact(entry.repairReserve) };
    }
    case 'plan': {
      const entry = object(value, ['type', 'taskId', 'text']);
      return { type: 'plan', taskId: text(entry.taskId), text: text(entry.text) };
    }
    case 'note': {
      const entry = object(value, ['type', 'taskId', 'id', 'text', 'observedUtc']);
      return { type: 'note', taskId: text(entry.taskId), id: text(entry.id), text: text(entry.text), observedUtc: text(entry.observedUtc) };
    }
    case 'snapshot': {
      const entry = object(value, ['type', 'taskId', 'snapshot']);
      return { type: 'snapshot', taskId: text(entry.taskId), snapshot: decodeSnapshot(entry.snapshot) };
    }
    case 'set-read-context': {
      const entry = object(value, ['type', 'taskId', 'readContext', 'snapshot']);
      return { type: 'set-read-context', taskId: text(entry.taskId), readContext: decodeReadContextReferences(entry.readContext), snapshot: decodeSnapshot(entry.snapshot) };
    }
    case 'append-discussion': {
      const entry = discussionObject(value, ['type', 'taskId', 'turn']);
      return { type: 'append-discussion', taskId: text(entry.taskId), turn: decodeDiscussionTurn(entry.turn) };
    }
    case 'evidence': case 'verification': {
      const entry = object(value, ['type', 'taskId', 'evidence']);
      return { type: value.type, taskId: text(entry.taskId), evidence: evidence(entry.evidence) };
    }
    case 'advance': case 'resume': case 'cancel': {
      const entry = object(value, ['type', 'taskId']);
      return { type: value.type, taskId: text(entry.taskId) };
    }
    case 'pause': {
      const entry = object(value, ['type', 'taskId', 'reason']);
      return { type: 'pause', taskId: text(entry.taskId), reason: text(entry.reason) };
    }
    case 'reserve': {
      const entry = object(value, ['type', 'id', 'taskId', 'lane', 'maximum']);
      return { type: 'reserve', id: text(entry.id), taskId: text(entry.taskId), lane: lane(entry.lane), maximum: exact(entry.maximum) };
    }
    case 'dispatch': case 'unknown': case 'release': {
      const entry = object(value, ['type', 'id']);
      return { type: value.type, id: text(entry.id) };
    }
    case 'settle': {
      const entry = object(value, ['type', 'id', 'actual']);
      return { type: 'settle', id: text(entry.id), actual: exact(entry.actual) };
    }
    default: throw new Error('Unsupported command');
  }
}

export function decodeEnvelope(value: unknown): Envelope {
  const entry = object(value, ['id', 'expectedRevision', 'command']);
  return { id: text(entry.id), expectedRevision: integer(entry.expectedRevision), command: command(entry.command) };
}

function records<Kind>(value: unknown, parse: (entry: unknown) => Kind): Record<string, Kind> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected record map');
  const entries = Object.entries(value);
  if (entries.length > 10000 || entries.some(([key]) => !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(key) || ['constructor', 'prototype', '__proto__'].includes(key)))
    throw new Error('Invalid map identity or size');
  return Object.fromEntries(entries.map(([key, value]) => [key, parse(value)]));
}

export function decodeStore(value: unknown): StoreState {
  const entry = object(value, ['schemaVersion', 'revision', 'tasks', 'providers', 'ledger', 'appliedCommands', 'configuration', 'providerRevisions']);
  if (entry.schemaVersion !== 1 && entry.schemaVersion !== 2)
    throw new Error('Unsupported store schema');
  const upgrading = entry.schemaVersion === 1;
  const budget = object(entry.ledger, ['unit', 'limit', 'settled', 'verificationReserve', 'repairReserve', 'reservations', 'events']);
  const ledger: Ledger = {
    unit: choice(budget.unit, ['USD_MICRO']), limit: exact(budget.limit), settled: exact(budget.settled),
    verificationReserve: exact(budget.verificationReserve), repairReserve: exact(budget.repairReserve),
    events: list(budget.events, value => {
      const entry = object(value, ['commandId', 'revision', 'operation', 'id', 'maximum', 'actual', 'lane']);
      return {
        commandId: text(entry.commandId), revision: integer(entry.revision), operation: choice(entry.operation, ['reserve', 'dispatch', 'unknown', 'release', 'settle', 'cancel']), id: text(entry.id),
        ...(entry.maximum === undefined ? {} : { maximum: exact(entry.maximum) }), ...(entry.actual === undefined ? {} : { actual: exact(entry.actual) }),
        ...(entry.lane === undefined ? {} : { lane: lane(entry.lane) })
      };
    }, 10000), reservations: records(budget.reservations, value => {
      const entry = object(value, ['id', 'taskId', 'lane', 'maximum', 'protectedAllocation', 'state', 'actual']);
      const result = {
        id: text(entry.id), taskId: text(entry.taskId), lane: lane(entry.lane), maximum: exact(entry.maximum),
        protectedAllocation: exact(entry.protectedAllocation), state: choice(entry.state, ['reserved', 'dispatched', 'unknown', 'settled', 'released']),
        ...(entry.actual === undefined ? {} : { actual: exact(entry.actual) })
      };
      if (quantity(result.protectedAllocation) > quantity(result.maximum) || (result.state === 'settled' && result.actual === undefined))
        throw new Error('Corrupt reservation');
      return result;
    })
  };
  if (headroom(ledger) < quantity(ledger.verificationReserve) + quantity(ledger.repairReserve))
    throw new Error('Corrupt accounting conservation');
  // Version 1 has neither connections nor learning; version 2 always has both.
  const configuration = entry.configuration === undefined ? undefined
    : upgrading ? object(entry.configuration, ['profiles', 'providerTests'])
      : discussionObject(entry.configuration, ['profiles', 'providerTests', 'connections', 'learningClearedUtc'], []);
  const result: StoreState = {
    schemaVersion: 2, revision: integer(entry.revision), tasks: records(entry.tasks, task), providers: records(entry.providers, provider), ledger,
    ...(Object.hasOwn(entry, 'providerRevisions') ? { providerRevisions: records(entry.providerRevisions, integer) } : {}),
    configuration: configuration ? {
      profiles: records(configuration.profiles, profile), providerTests: records(configuration.providerTests, value => {
        const test = object(value, ['fingerprint', 'outcome', 'observedUtc', 'message']);
        return { fingerprint: text(test.fingerprint), outcome: choice(test.outcome, upgrading ? ['passed', 'failed'] : ['passed', 'failed', 'unverified']), observedUtc: text(test.observedUtc), message: text(test.message) };
      }),
      connections: upgrading ? {} : records(configuration.connections, connection),
      learningClearedUtc: upgrading ? {} : records(configuration.learningClearedUtc, value => {
        const observed = text(value);
        if (!Number.isFinite(Date.parse(observed)))
          throw new Error('Corrupt learning time');
        return observed;
      })
    } : { profiles: {}, providerTests: {}, connections: {}, learningClearedUtc: {} },
    appliedCommands: records(entry.appliedCommands, value => {
      const entry = object(value, ['hash', 'revision']);
      const hash = text(entry.hash);
      if (!/^[a-f0-9]{64}$/.test(hash))
        throw new Error('Corrupt command hash');
      return { hash, revision: integer(entry.revision) };
    })
  };
  for (const [id, task] of Object.entries(result.tasks))
    if (task.id !== id || task.authorityRevision !== undefined && (task.authorityRevision < 1 || task.authorityRevision > result.revision)) {
      throw new Error('Corrupt task identity or authority revision');
    }
  for (const revision of Object.values(result.providerRevisions ?? {})) {
    if (revision < 1 || revision > result.revision) {
      throw new Error('Corrupt provider authority revision');
    }
  }
  validateTaskGraph(result.tasks);
  validateWorkPackageGroups(result.tasks);
  for (const task of Object.values(result.tasks))
    if (task.prerequisiteSha256 !== prerequisiteFingerprint(result.tasks, task))
      throw new Error('Corrupt prerequisite acceptance identity');
  for (const [id, provider] of Object.entries(result.providers))
    if (provider.id !== id)
      throw new Error('Corrupt provider identity');
  for (const provider of Object.values(result.providers))
    validateProvider(provider);
  if (upgrading)
    upgradeToConnections(result);
  validateConnections(result);
  for (const [id, profile] of Object.entries(result.configuration.profiles))
    if (profile.id !== id || (profile.pinnedProvider && !result.providers[profile.pinnedProvider]) ||
      profile.providerPool?.some(identity => !Object.hasOwn(result.providers, identity)))
      throw new Error('Corrupt profile identity or provider reference');
  for (const id of Object.keys(result.configuration.providerTests))
    if (!result.providers[id])
      throw new Error('Corrupt provider test reference');
  for (const [id, reservation] of Object.entries(ledger.reservations))
    if (reservation.id !== id || !result.tasks[reservation.taskId])
      throw new Error('Corrupt reservation identity');
  for (const command of Object.values(result.appliedCommands))
    if (command.revision < 1 || command.revision > result.revision)
      throw new Error('Corrupt command revision');
  let previousRevision = 0;
  for (const event of ledger.events) {
    if (event.revision <= previousRevision || result.appliedCommands[event.commandId]?.revision !== event.revision)
      throw new Error('Corrupt accounting event order');
    previousRevision = event.revision;
  }
  return result;
}

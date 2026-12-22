import type { RecoveryFacts, RecoveryWireFacts } from './contracts.js';

const effectKinds = ['infer', 'plan', 'apply', 'verify'];
const observations = ['returned', 'not-dispatched', 'unknown'];
const outcomes = ['review-ready', 'paused', 'cancelled', 'blocked', 'limit', 'unknown', 'failed'];
const states = ['active', 'resolved', 'unresolved'];
const wireOwners = ['direct', 'handoff-prepared', 'worker-claimed', 'abandon-claimed'];
const wireStates = ['prepared-unresolved', 'not-dispatched', 'unknown', 'wire-response'];

function array(value: unknown, maximum: number): asserts value is readonly unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > maximum || Reflect.ownKeys(value).length !== value.length + 1) {
    throw new Error('Recovery facts exceed array bounds');
  }
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(Object.getOwnPropertyDescriptor(value, String(index)) ?? {}, 'value')) {
      throw new Error('Recovery facts require dense data arrays');
    }
  }
}

function closed(value: unknown, fields: readonly string[]): void {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    Reflect.ownKeys(value).length !== fields.length || fields.some(field => (!Object.hasOwn(Object.getOwnPropertyDescriptor(value, field) ?? {}, 'value') || !Object.getOwnPropertyDescriptor(value, field)?.enumerable))) {
    throw new Error('Invalid closed recovery facts');
  }
}

function identity(value: unknown): void {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(value) || ['active', 'constructor', 'prototype', '__proto__'].includes(value)) {
    throw new Error('Invalid recovery identity');
  }
}

function origin(value: unknown): void {
  // The product validates endpoint eligibility. The domain only compares bounded literal identities.
  if (typeof value !== 'string' || !value.length || value.length > 512 || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error('Invalid recovery origin reference');
  }
}

function sha256(value: unknown): void {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) {
    throw new Error('Invalid recovery digest');
  }
}

function validateWire(wire: RecoveryWireFacts): void {
  closed(wire, ['binding', 'deadlineUtc', 'operationId', 'origin', 'owner', 'providerFingerprint', 'requestSha256', 'responseSha256', 'state']);
  identity(wire.operationId);
  origin(wire.origin);
  sha256(wire.providerFingerprint);
  sha256(wire.requestSha256);
  if (!wireOwners.includes(wire.owner) || !wireStates.includes(wire.state)) {
    throw new Error('Invalid recovery wire state');
  }
  if (wire.state === 'wire-response') {
    sha256(wire.responseSha256);
  } else if (wire.responseSha256 !== null) {
    throw new Error('A nonresponse wire fact cannot contain a response digest');
  }
  if (wire.owner === 'direct') {
    if (wire.deadlineUtc !== null) {
      throw new Error('Unexpected direct operation handoff deadline');
    }
  } else {
    validateRecoveryUtc(wire.deadlineUtc);
    if (wire.owner === 'handoff-prepared' && wire.state !== 'prepared-unresolved' ||
      wire.owner === 'abandon-claimed' && !['prepared-unresolved', 'not-dispatched'].includes(wire.state)) {
      throw new Error('Wire outcome contradicts the retained handoff');
    }
  }
  const binding = wire.binding;
  const kind = binding && Object.getOwnPropertyDescriptor(binding, 'kind')?.value;
  if (kind === 'task' && binding.kind === 'task') {
    closed(binding, ['kind', 'admissionId', 'conversationId', 'effectId', 'grantId', 'inputSha256', 'runId', 'taskId', 'workspaceId']);
    for (const id of [binding.admissionId, binding.conversationId, binding.effectId, binding.grantId, binding.runId, binding.taskId, binding.workspaceId]) {
      identity(id);
    }
    sha256(binding.inputSha256);
  } else if (kind === 'native' && binding.kind === 'native') {
    closed(binding, ['kind', 'purpose']);
    if (wire.owner !== 'direct' || !['manual-text', 'model-inventory'].includes(binding.purpose)) {
      throw new Error('Invalid native recovery operation');
    }
  } else {
    throw new Error('Unknown recovery operation binding');
  }
}

/** Reject malformed or unbounded normalized data. Original record authentication stays outside this domain. */
export function validateRecoveryFacts(facts: RecoveryFacts): void {
  closed(facts, ['schemaVersion', 'claim', 'runs', 'wire']);
  if (facts.schemaVersion !== 1) {
    throw new Error('Unsupported recovery fact version');
  }
  if (facts.claim !== null) {
    closed(facts.claim, ['runId', 'taskId']);
    identity(facts.claim.runId);
    identity(facts.claim.taskId);
  }
  array(facts.runs, 128);
  array(facts.wire, 2048);
  const runIds = new Set<string>();
  let effectCount = 0;
  for (const run of facts.runs) {
    closed(run, ['binding', 'effects', 'outcome', 'runId', 'state', 'taskId']);
    identity(run.runId);
    identity(run.taskId);
    if (runIds.has(run.runId) || !states.includes(run.state) || (run.outcome !== null && !outcomes.includes(run.outcome))) {
      throw new Error('Duplicate or invalid recovery run');
    }
    runIds.add(run.runId);
    if (run.binding !== null) {
      closed(run.binding, ['conversationId', 'grantId', 'origin', 'providerFingerprint', 'workspaceId']);
      for (const id of [run.binding.conversationId, run.binding.grantId, run.binding.workspaceId]) {
        identity(id);
      }
      origin(run.binding.origin);
      sha256(run.binding.providerFingerprint);
    }
    if (run.state !== 'active' && run.outcome === null || run.state === 'resolved' && run.outcome === 'unknown') {
      throw new Error('Invalid recovery run terminal state');
    }
    array(run.effects, 1024);
    effectCount += run.effects.length;
    if (effectCount > 16384) {
      throw new Error('Recovery effect capacity exceeded');
    }
    const effectIds = new Set<string>();
    for (const effect of run.effects) {
      closed(effect, ['admissionId', 'effectId', 'inputSha256', 'kind', 'observation', 'returnedWire']);
      identity(effect.effectId);
      identity(effect.admissionId);
      sha256(effect.inputSha256);
      if (effectIds.has(effect.effectId) || !effectKinds.includes(effect.kind) || (effect.observation !== null && !observations.includes(effect.observation))) {
        throw new Error('Duplicate or invalid recovery effect');
      }
      if (run.state === 'resolved' && (effect.observation === null || effect.observation === 'unknown')) {
        throw new Error('Resolved recovery run has an unresolved effect');
      }
      effectIds.add(effect.effectId);
      if (effect.returnedWire !== null) {
        closed(effect.returnedWire, ['providerFingerprint', 'requestSha256', 'responseSha256']);
        if (effect.kind !== 'infer' || effect.observation !== 'returned') {
          throw new Error('Only returned inference can contain journal wire metadata');
        }
        sha256(effect.returnedWire.providerFingerprint);
        sha256(effect.returnedWire.requestSha256);
        sha256(effect.returnedWire.responseSha256);
      }
    }
  }
  const operationIds = new Set<string>();
  for (const wire of facts.wire) {
    validateWire(wire);
    if (operationIds.has(wire.operationId)) {
      throw new Error('Duplicate recovery operation identity');
    }
    operationIds.add(wire.operationId);
  }
}

/** Canonical explicit time, supplied by the observing adapter rather than an ambient domain clock. */
export function validateRecoveryUtc(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
    !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new Error('Invalid recovery observation time');
  }
}

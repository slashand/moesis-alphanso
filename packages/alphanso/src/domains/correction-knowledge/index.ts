import { createHash } from 'node:crypto';

/** Exact identity of an observation or a verification prerequisite. */
export interface CorrectionKnowledgeAnchor {
  readonly id: string;
  readonly sha256: string;
}

/** Current host observations. Scope and environment identities must describe the actual installation. */
export interface CorrectionKnowledgeContext {
  readonly anchors: readonly CorrectionKnowledgeAnchor[];
  readonly environmentSha256: string;
  readonly graphSha256: string;
  readonly scopeSha256: string;
}

/** Bounded, explicit inputs for an advisory comparison of current and retained evidence. */
export interface CorrectionKnowledgeInput {
  readonly current: CorrectionKnowledgeContext;
  readonly observations: readonly CorrectionKnowledgeObservation[];
}

/** A retained investigation and, when present, one retained correction outcome. */
export interface CorrectionKnowledgeObservation {
  readonly environmentSha256: string;
  readonly graphSha256: string;
  readonly id: string;
  readonly reportSha256: string;
  readonly resolution?: CorrectionKnowledgeResolution;
  readonly scopeSha256: string;
}

/** A previous resolution's applicability in the currently supplied context. */
export interface CorrectionKnowledgePattern {
  readonly changedAnchors: readonly string[];
  readonly currentOutcome: CorrectionKnowledgeResolution['currentOutcome'];
  readonly historicalOutcome: CorrectionKnowledgeResolution['outcome'];
  readonly missingAnchors: readonly string[];
  readonly observationId: string;
  readonly providerId: string;
  readonly receiptSha256: string | null;
  readonly state: 'applicable' | 'different' | 'foreign-context' | 'stale' | 'unavailable' | 'unknown' | 'verification-failed';
}

/** Distinct retained investigation contents that match the current graph and host context. */
export interface CorrectionKnowledgeRecurrence {
  readonly count: number;
  readonly observationIds: readonly string[];
}

/** Historical verification and the host's fresh observation of its intended outcome are separate. */
export interface CorrectionKnowledgeResolution {
  readonly currentOutcome: 'different' | 'matches' | 'unavailable';
  readonly outcome: 'unknown' | 'verification-failed' | 'verified';
  readonly providerId: string;
  readonly receiptSha256: string | null;
  readonly requiredAnchors: readonly CorrectionKnowledgeAnchor[];
}

/** Repeat and applicability signals alone carry no dispatch or update authority. */
export interface CorrectionKnowledgeResult {
  readonly inputSha256: string;
  readonly patterns: readonly CorrectionKnowledgePattern[];
  readonly recurrence: CorrectionKnowledgeRecurrence;
  readonly role: 'correction-knowledge-advisory';
  readonly schemaVersion: 1;
}

const anchorLimit = 256;
const byteLimit = 1024 * 1024;
const observationLimit = 64;

function anchor(value: unknown): CorrectionKnowledgeAnchor {
  const record = fields(value, ['id', 'sha256']);
  return Object.freeze({ id: identifier(record.id), sha256: sha256(record.sha256) });
}

function boundedList<T>(value: unknown, limit: number, decode: (entry: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > limit || Reflect.ownKeys(value).length !== value.length + 1) {
    throw new Error('Expected a bounded correction knowledge list.');
  }
  return Array.from({ length: value.length }, (_, index) => {
    const entry = Object.getOwnPropertyDescriptor(value, String(index));
    if (!entry || !Object.hasOwn(entry, 'value')) {
      throw new Error('Expected a dense correction knowledge data list.');
    }
    return decode(entry.value);
  });
}

function choice<const T extends string>(value: unknown, options: readonly T[]): T {
  const selected = options.find(option => option === value);
  if (!selected) {
    throw new Error('Unsupported correction knowledge state.');
  }
  return selected;
}

function context(value: unknown): CorrectionKnowledgeContext {
  const record = fields(value, ['anchors', 'environmentSha256', 'graphSha256', 'scopeSha256']);
  return {
    anchors: orderedUnique(boundedList(record.anchors, anchorLimit, anchor)),
    environmentSha256: sha256(record.environmentSha256),
    graphSha256: sha256(record.graphSha256),
    scopeSha256: sha256(record.scopeSha256)
  };
}

function fields(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || ![null, Object.prototype].includes(Object.getPrototypeOf(value)) || !required.every(key => Object.hasOwn(value, key))) {
    throw new Error('Missing correction knowledge data fields.');
  }
  const keys = [...required, ...optional];
  if (Reflect.ownKeys(value).some(key => typeof key !== 'string' || !keys.includes(key) || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!, 'value'))) {
    throw new Error('Unsupported correction knowledge data fields.');
  }
  return value as Record<string, unknown>;
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$/.test(value) || /[\r\n]/.test(value)) {
    throw new Error('Invalid correction knowledge identifier.');
  }
  return value;
}

function observation(value: unknown): CorrectionKnowledgeObservation {
  const record = fields(value, ['environmentSha256', 'graphSha256', 'id', 'reportSha256', 'scopeSha256'], ['resolution']);
  return {
    environmentSha256: sha256(record.environmentSha256),
    graphSha256: sha256(record.graphSha256),
    id: identifier(record.id),
    reportSha256: sha256(record.reportSha256),
    ...(Object.hasOwn(record, 'resolution') ? { resolution: resolution(record.resolution) } : {}),
    scopeSha256: sha256(record.scopeSha256)
  };
}

function orderedUnique<T extends {
  readonly id: string
}>(items: readonly T[]): T[] {
  const byId = new Map(items.map(item => [item.id, item]));
  if (byId.size !== items.length) {
    throw new Error('Duplicate correction knowledge identity.');
  }
  return [...byId.keys()].sort().map(id => byId.get(id)!);
}

function pattern(observation: CorrectionKnowledgeObservation, resolution: CorrectionKnowledgeResolution, current: CorrectionKnowledgeContext, anchors: ReadonlyMap<string, string>): CorrectionKnowledgePattern {
  const same = sameContext(observation, current);
  const missingAnchors: string[] = [];
  const changedAnchors: string[] = [];
  if (same) {
    for (const anchor of resolution.requiredAnchors) {
      const observed = anchors.get(anchor.id);
      if (observed === undefined) {
        missingAnchors.push(anchor.id);
      } else if (observed !== anchor.sha256) {
        changedAnchors.push(anchor.id);
      }
    }
  }

  let state: CorrectionKnowledgePattern['state'] = 'applicable';
  if (!same) {
    state = 'foreign-context';
  } else if (resolution.outcome !== 'verified') {
    state = resolution.outcome;
  } else if (changedAnchors.length) {
    state = 'stale';
  } else if (missingAnchors.length || resolution.currentOutcome === 'unavailable') {
    state = 'unavailable';
  } else if (resolution.currentOutcome === 'different') {
    state = 'different';
  }
  return Object.freeze({
    changedAnchors: Object.freeze(changedAnchors),
    currentOutcome: resolution.currentOutcome,
    historicalOutcome: resolution.outcome,
    missingAnchors: Object.freeze(missingAnchors),
    observationId: observation.id,
    providerId: resolution.providerId,
    receiptSha256: resolution.receiptSha256,
    state
  });
}

function resolution(value: unknown): CorrectionKnowledgeResolution {
  const record = fields(value, ['currentOutcome', 'outcome', 'providerId', 'receiptSha256', 'requiredAnchors']);
  const outcome = choice(record.outcome, ['unknown', 'verification-failed', 'verified']);
  const receiptSha256 = record.receiptSha256 === null ? null : sha256(record.receiptSha256);
  const requiredAnchors = orderedUnique(boundedList(record.requiredAnchors, anchorLimit, anchor));
  if (outcome === 'verified' && (!receiptSha256 || !requiredAnchors.length)) {
    throw new Error('Verified correction knowledge requires a receipt and applicability anchors.');
  }
  return {
    currentOutcome: choice(record.currentOutcome, ['different', 'matches', 'unavailable']),
    outcome,
    providerId: identifier(record.providerId),
    receiptSha256,
    requiredAnchors
  };
}

function sameContext(observation: CorrectionKnowledgeObservation, current: CorrectionKnowledgeContext): boolean {
  return observation.scopeSha256 === current.scopeSha256 && observation.environmentSha256 === current.environmentSha256;
}

function sha256(value: unknown): string {
  if (typeof value !== 'string' || value.length !== 64 || !/^[a-f0-9]{64}$/.test(value)) {
    throw new Error('Invalid correction knowledge SHA-256.');
  }
  return value;
}

/** Compare bounded host-supplied facts. A matching historical pattern does not authorize another action. */
export function assessCorrectionKnowledge(input: CorrectionKnowledgeInput): CorrectionKnowledgeResult {
  const record = fields(input, ['current', 'observations']);
  const current = context(record.current);
  const observations = orderedUnique(boundedList(record.observations, observationLimit, observation));
  const serialized = JSON.stringify({ schemaVersion: 1, current, observations });
  if (Buffer.byteLength(serialized) > byteLimit) {
    throw new Error('Correction knowledge exceeds its aggregate data limit.');
  }

  const anchors = new Map(current.anchors.map(item => [item.id, item.sha256]));
  const seenReports = new Set<string>();
  const observationIds: string[] = [];
  const patterns: CorrectionKnowledgePattern[] = [];
  for (const retained of observations) {
    if (sameContext(retained, current) && retained.graphSha256 === current.graphSha256 && !seenReports.has(retained.reportSha256)) {
      observationIds.push(retained.id);
      seenReports.add(retained.reportSha256);
    }
    if (retained.resolution) {
      patterns.push(pattern(retained, retained.resolution, current, anchors));
    }
  }
  return Object.freeze({
    inputSha256: createHash('sha256').update(serialized).digest('hex'),
    patterns: Object.freeze(patterns),
    recurrence: Object.freeze({ count: observationIds.length, observationIds: Object.freeze(observationIds) }),
    role: 'correction-knowledge-advisory',
    schemaVersion: 1
  });
}

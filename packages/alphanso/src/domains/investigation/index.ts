import { createHash } from 'node:crypto';

/** A local content identity for a fact and its outgoing relations. */
export interface InvestigationAnchor {
  readonly id: string;
  readonly sha256: string;
}

/** An advisory assessment of an explicit candidate explanation. */
export interface InvestigationAssessment extends InvestigationHypothesis {
  readonly missingEvidence: readonly string[];
  readonly observedOpposition: readonly string[];
  readonly observedSupport: readonly string[];
  readonly staleEvidence: readonly string[];
  readonly status: 'contested' | 'contradicted' | 'needs-evidence' | 'stale' | 'supported';
}

/** A bounded assertion with provenance. A declaration records intent, while unavailable data carries no value. */
export interface InvestigationFact {
  readonly certainty: 'declared' | 'observed' | 'unavailable';
  readonly id: string;
  readonly label: string;
  readonly source: string;
  readonly value: boolean | number | string | null;
}

/** An explanation supplied by a caller with explicit evidence and observation requirements. */
export interface InvestigationHypothesis {
  readonly id: string;
  readonly label: string;
  readonly opposes: readonly string[];
  readonly requires: readonly string[];
  readonly supports: readonly string[];
}

/** Directed graph input. Omit priorAnchors for a first observation. */
export interface InvestigationInput {
  readonly facts: readonly InvestigationFact[];
  readonly hypotheses: readonly InvestigationHypothesis[];
  readonly priorAnchors?: readonly InvestigationAnchor[];
  readonly relations?: readonly InvestigationRelation[];
}

/** A host-supplied relation. A depends-on edge points from a fact to its prerequisite. */
export interface InvestigationRelation {
  readonly certainty: 'declared' | 'inferred' | 'observed';
  readonly from: string;
  readonly kind: 'compares-with' | 'depends-on' | 'observes';
  readonly to: string;
}

/** Exact local graph identities and advisory results. Status supplies no authority or proof of cause. */
export interface InvestigationResult {
  readonly anchors: readonly InvestigationAnchor[];
  readonly changes: Readonly<{
    added: readonly string[];
    changed: readonly string[];
    removed: readonly string[]
  }>;
  readonly facts: readonly InvestigationFact[];
  readonly graphSha256: string;
  readonly hypotheses: readonly InvestigationAssessment[];
  readonly relations: readonly InvestigationRelation[];
  readonly role: 'investigation-advisory';
  readonly schemaVersion: 1;
}

const maximumBytes = 1024 * 1024;
const maximumFacts = 256;
const maximumHypotheses = 64;
const maximumRelations = 1024;

function anchor(value: unknown): InvestigationAnchor {
  const record = object(value, ['id', 'sha256']);
  const sha256 = boundedText(record.sha256, 64);
  if (!/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error('Invalid investigation anchor digest.');
  }
  return { id: identifier(record.id), sha256 };
}

function assess(hypothesis: InvestigationHypothesis, facts: ReadonlyMap<string, InvestigationFact>, prerequisites: ReadonlyMap<string, readonly string[]>, changed: ReadonlySet<string>): InvestigationAssessment {
  const evidence = new Set([...hypothesis.opposes, ...hypothesis.requires, ...hypothesis.supports]);
  const missing = new Set([...evidence].filter(id => facts.get(id)?.certainty !== 'observed'));
  const pending = [...evidence];
  for (let index = 0; index < pending.length; index++) {
    for (const prerequisite of prerequisites.get(pending[index]) ?? []) {
      const fact = facts.get(prerequisite);
      if (!fact || fact.certainty === 'unavailable') {
        missing.add(prerequisite);
      }
      if (!evidence.has(prerequisite)) {
        evidence.add(prerequisite);
        pending.push(prerequisite);
      }
    }
  }

  const observedSupport = hypothesis.supports.filter(id => facts.get(id)?.certainty === 'observed');
  const observedOpposition = hypothesis.opposes.filter(id => facts.get(id)?.certainty === 'observed');
  const missingEvidence = [...missing].sort();
  const staleEvidence = [...evidence].filter(id => changed.has(id)).sort();
  let status: InvestigationAssessment['status'] = 'needs-evidence';
  if (staleEvidence.length) {
    status = 'stale';
  } else if (observedOpposition.length && observedSupport.length) {
    status = 'contested';
  } else if (observedOpposition.length) {
    status = 'contradicted';
  } else if (observedSupport.length && !missingEvidence.length) {
    status = 'supported';
  }
  return { ...hypothesis, missingEvidence, observedOpposition, observedSupport, staleEvidence, status };
}

function boundedText(value: unknown, maximum: number): string {
  if (typeof value !== 'string' || value.length > maximum || Buffer.byteLength(value) > maximum || !value.trim() || /[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(value)) {
    throw new Error('Expected bounded investigation text.');
  }
  return value;
}

function choice<const Value extends string>(value: unknown, allowed: readonly Value[]): Value {
  const selected = allowed.find(candidate => candidate === value);
  if (selected === undefined) {
    throw new Error('Unsupported investigation value.');
  }
  return selected;
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function fact(value: unknown): InvestigationFact {
  const record = object(value, ['certainty', 'id', 'label', 'source', 'value']);
  const certainty = choice(record.certainty, ['declared', 'observed', 'unavailable']);
  const content = record.value;
  if (certainty === 'unavailable' && content !== null) {
    throw new Error('An unavailable fact must carry a null value.');
  }
  if (content !== null && typeof content !== 'boolean' && typeof content !== 'string' && (typeof content !== 'number' || !Number.isFinite(content))) {
    throw new Error('An investigation fact must contain bounded scalar data.');
  }
  return {
    certainty,
    id: identifier(record.id),
    label: boundedText(record.label, 256),
    source: boundedText(record.source, 1024),
    value: typeof content === 'string' && content.length ? boundedText(content, 4096) : content
  };
}

function frozen<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value)) {
      frozen(entry);
    }
    Object.freeze(value);
  }
  return value;
}

function hypothesis(value: unknown): InvestigationHypothesis {
  const record = object(value, ['id', 'label', 'opposes', 'requires', 'supports']);
  const opposes = orderedUnique(list(record.opposes, maximumFacts, identifier), id => id);
  const supports = orderedUnique(list(record.supports, maximumFacts, identifier), id => id);
  const opposition = new Set(opposes);
  if (supports.some(id => opposition.has(id))) {
    throw new Error('A fact cannot support and oppose the same hypothesis.');
  }
  return {
    id: identifier(record.id),
    label: boundedText(record.label, 512),
    opposes,
    requires: orderedUnique(list(record.requires, maximumFacts, identifier), id => id),
    supports
  };
}

function identifier(value: unknown): string {
  const id = boundedText(value, 256);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/.test(id)) {
    throw new Error('Invalid investigation identifier.');
  }
  return id;
}

function list<T>(value: unknown, maximum: number, decode: (entry: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > maximum || Reflect.ownKeys(value).length !== value.length + 1) {
    throw new Error('Expected a bounded investigation list.');
  }
  return Array.from({ length: value.length }, (_, index) => {
    const field = Object.getOwnPropertyDescriptor(value, String(index));
    if (!field || !Object.hasOwn(field, 'value')) {
      throw new Error('Expected a dense investigation data list.');
    }
    return decode(field.value);
  });
}

function object(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || ![null, Object.prototype].includes(Object.getPrototypeOf(value)) || !required.every(key => Object.hasOwn(value, key))) {
    throw new Error('Missing investigation data fields.');
  }
  const keys = [...required, ...optional];
  if (Reflect.ownKeys(value).some(key => typeof key !== 'string' || !keys.includes(key) || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!, 'value'))) {
    throw new Error('Unsupported investigation data fields.');
  }
  return value as Record<string, unknown>;
}

function orderedUnique<T>(values: T[], key: (value: T) => string): T[] {
  const index = new Map(values.map(value => [key(value), value]));
  if (index.size !== values.length) {
    throw new Error('Duplicate investigation identity.');
  }
  return [...index.keys()].sort().map(id => index.get(id)!);
}

function relation(value: unknown): InvestigationRelation {
  const record = object(value, ['certainty', 'from', 'kind', 'to']);
  return {
    certainty: choice(record.certainty, ['declared', 'inferred', 'observed']),
    from: identifier(record.from),
    kind: choice(record.kind, ['compares-with', 'depends-on', 'observes']),
    to: identifier(record.to)
  };
}

/** Reconcile bounded evidence and prerequisite relationships without execution, provider calls or authority. */
export function assessInvestigation(input: InvestigationInput): InvestigationResult {
  const record = object(input, ['facts', 'hypotheses'], ['priorAnchors', 'relations']);
  const facts = orderedUnique(list(record.facts, maximumFacts, fact), item => item.id);
  const hypotheses = orderedUnique(list(record.hypotheses, maximumHypotheses, hypothesis), item => item.id);
  const priorAnchors = record.priorAnchors === undefined ? undefined : orderedUnique(list(record.priorAnchors, maximumFacts, anchor), item => item.id);
  const relations = record.relations === undefined ? [] : orderedUnique(list(record.relations, maximumRelations, relation), item => `${item.from}|${item.kind}|${item.to}`);
  const graph = { schemaVersion: 1, facts, hypotheses, relations };
  if (Buffer.byteLength(JSON.stringify(graph)) > maximumBytes) {
    throw new Error('Investigation graph exceeds its aggregate data limit.');
  }

  const byId = new Map(facts.map(item => [item.id, item]));
  const outgoing = new Map<string, InvestigationRelation[]>();
  const prerequisites = new Map<string, string[]>();
  for (const edge of relations) {
    if (!byId.has(edge.from) || !byId.has(edge.to) || edge.from === edge.to) {
      throw new Error('Investigation relations must link distinct known facts.');
    }
    const edges = outgoing.get(edge.from) ?? [];
    edges.push(edge);
    outgoing.set(edge.from, edges);
    if (edge.kind === 'depends-on') {
      const required = prerequisites.get(edge.from) ?? [];
      required.push(edge.to);
      prerequisites.set(edge.from, required);
    }
  }

  const anchors = facts.map(item => ({ id: item.id, sha256: digest({ schemaVersion: 1, fact: item, relations: outgoing.get(item.id) ?? [] }) }));
  const prior = new Map(priorAnchors?.map(item => [item.id, item.sha256]));
  const added = priorAnchors ? anchors.filter(item => !prior.has(item.id)).map(item => item.id) : [];
  const changed = anchors.filter(item => prior.has(item.id) && prior.get(item.id) !== item.sha256).map(item => item.id);
  const removed = priorAnchors?.filter(item => !byId.has(item.id)).map(item => item.id) ?? [];
  const stale = new Set([...changed, ...removed]);
  return frozen({
    schemaVersion: 1,
    role: 'investigation-advisory',
    anchors,
    changes: { added, changed, removed },
    facts,
    graphSha256: digest(graph),
    hypotheses: hypotheses.map(item => assess(item, byId, prerequisites, stale)),
    relations
  });
}

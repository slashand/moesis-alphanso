import { MAXIMUM_IMPACT_BYTES, MAXIMUM_IMPACT_EDGES, MAXIMUM_IMPACT_NODES, MAXIMUM_IMPACT_WORKFLOWS } from './contracts.js';
import type { ImpactGraph } from './contracts.js';
import { checkKinds, choice, classifications, digest, frozen, identifier, list, object, ordered, reference, snapshot, sorted, source, surfaces, text, unique } from './validation.js';

/** Validate portable facts. References are host-supplied claims; decoding does not authenticate semantics or observations. */
export function decodeImpactGraph(input: unknown): ImpactGraph {
  if (typeof input === 'string') {
    if (Buffer.byteLength(input) > MAXIMUM_IMPACT_BYTES) {
      throw new Error('Impact graph exceeds byte bound');
    }
    input = JSON.parse(input);
  }
  const record = object(input, ['schemaVersion', 'role', 'snapshot', 'scope', 'nodes', 'edges', 'workflows']);
  if (record.schemaVersion !== 1 || record.role !== 'host-supplied-impact-facts') {
    throw new Error('Unsupported impact graph version or role');
  }
  const scope = object(record.scope, ['status', 'description', 'missingAdapters']);
  const missingAdapters = list(scope.missingAdapters, 64, identifier);
  unique(missingAdapters);
  const status = choice(scope.status, ['complete', 'partial']);
  if (status === 'complete' && missingAdapters.length) {
    throw new Error('Complete impact scope cannot declare missing adapters');
  }
  const nodes = ordered(list(record.nodes, MAXIMUM_IMPACT_NODES, value => {
    const node = object(value, ['id', 'label', 'surface', 'source', 'requiredChecks']);
    const requiredChecks = list(node.requiredChecks, checkKinds.length, entry => choice(entry, checkKinds));
    unique(requiredChecks);
    return {
      id: identifier(node.id), label: text(node.label, 256), surface: choice(node.surface, surfaces),
      source: node.source === null ? null : source(node.source), requiredChecks: sorted(requiredChecks)
    };
  }));
  unique(nodes.map(node => node.id));
  const nodeIds = new Set(nodes.map(node => node.id));
  const sourceIdentities = new Map<string, string>();
  for (const node of nodes) {
    if (node.source) {
      const identity = digest(node.source);
      const previous = sourceIdentities.get(node.source.uri);
      if (previous && previous !== identity) {
        throw new Error('Conflicting impact source identities');
      }
      sourceIdentities.set(node.source.uri, identity);
    }
  }
  const binding = snapshot(record.snapshot);
  if (sourceIdentities.has(binding.uri) && sourceIdentities.get(binding.uri) !== digest({ uri: binding.uri, documentVersion: binding.documentVersion, sourceSha256: binding.sourceSha256 })) {
    throw new Error('Graph source conflicts with snapshot');
  }
  const endpoints = new Set<string>();
  const edges = ordered(list(record.edges, MAXIMUM_IMPACT_EDGES, value => {
    const edge = object(value, ['id', 'from', 'to', 'classification', 'relation', 'reference']);
    const from = identifier(edge.from);
    const to = identifier(edge.to);
    const classification = choice(edge.classification, classifications);
    const relation = choice(edge.relation, ['task-prerequisite', 'source-task', 'semantic-consumer', 'runtime-consumer', 'inferred-consumer']);
    if (!nodeIds.has(from) || !nodeIds.has(to)) {
      throw new Error('Dangling impact edge');
    }
    const endpoint = JSON.stringify([from, to, relation]);
    if (endpoints.has(endpoint)) {
      throw new Error('Duplicate impact dependency');
    }
    endpoints.add(endpoint);
    const fact = edge.reference === null ? null : reference(edge.reference);
    if ((classification === 'observed' || classification === 'static') && fact === null) {
      throw new Error('Resolved impact edge requires a fact reference');
    }
    if (relation === 'inferred-consumer' && classification !== 'inferred' && classification !== 'unknown') {
      throw new Error('Inferred relation cannot claim resolved semantics');
    }
    return { id: identifier(edge.id), from, to, classification, relation, reference: fact };
  }));
  unique(edges.map(edge => edge.id));
  const workflows = ordered(list(record.workflows, MAXIMUM_IMPACT_WORKFLOWS, value => {
    const workflow = object(value, ['id', 'label', 'kind', 'nodeIds', 'adapterId', 'available', 'reference']);
    const covered = list(workflow.nodeIds, MAXIMUM_IMPACT_NODES, identifier);
    unique(covered);
    if (!covered.length || covered.some(id => !nodeIds.has(id)) || typeof workflow.available !== 'boolean') {
      throw new Error('Invalid impact workflow coverage');
    }
    return {
      id: identifier(workflow.id), label: text(workflow.label, 256), kind: choice(workflow.kind, checkKinds), nodeIds: sorted(covered),
      adapterId: identifier(workflow.adapterId), available: workflow.available, reference: reference(workflow.reference)
    };
  }));
  unique(workflows.map(workflow => workflow.id));
  const result: ImpactGraph = {
    schemaVersion: 1, role: 'host-supplied-impact-facts', snapshot: binding,
    scope: { status, description: text(scope.description, 2048), missingAdapters: sorted(missingAdapters) }, nodes, edges, workflows
  };
  if (Buffer.byteLength(JSON.stringify(result)) > MAXIMUM_IMPACT_BYTES) {
    throw new Error('Impact graph exceeds byte bound');
  }
  return frozen(result);
}

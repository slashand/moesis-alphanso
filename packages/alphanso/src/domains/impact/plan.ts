import { MAXIMUM_IMPACT_NODES } from './contracts.js';
import type { ImpactCheckKind, ImpactEdge, ImpactedNode, ImpactGraph, ImpactPlanRequest, ImpactRecommendation, ImpactVerificationPlan } from './contracts.js';
import { decodeImpactGraph } from './decode.js';
import { checkKinds, digest, frozen, identifier, integer, list, object, snapshot, sorted, unique } from './validation.js';

/** Compute bounded consumer reachability and verification recommendations; never dispatch, accept evidence or reuse stale graphs. */
export function planImpactVerification(input: ImpactGraph, request: ImpactPlanRequest): ImpactVerificationPlan {
  const graph = decodeImpactGraph(input);
  const options = object(request, ['snapshot', 'changedNodeIds', 'maxDepth', 'maxVisitedNodes']);
  const current = snapshot(options.snapshot);
  if (digest(current) !== digest(graph.snapshot)) {
    throw new Error('Impact graph snapshot is stale; recompute against current source/tool/target/context');
  }
  const changedNodeIds = sorted(list(options.changedNodeIds, 64, identifier));
  unique(changedNodeIds);
  if (!changedNodeIds.length) {
    throw new Error('Require explicitly identified changed nodes');
  }
  const maxDepth = integer(options.maxDepth, 0, 32);
  const maxVisitedNodes = integer(options.maxVisitedNodes, changedNodeIds.length, MAXIMUM_IMPACT_NODES);
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  if (changedNodeIds.some(id => !nodes.has(id))) {
    throw new Error('Changed impact node is absent');
  }
  const consumers = new Map<string, ImpactEdge[]>();
  for (const edge of graph.edges) {
    const edges = consumers.get(edge.from) ?? [];
    edges.push(edge);
    consumers.set(edge.from, edges);
  }
  const impacted: ImpactedNode[] = changedNodeIds.map(nodeId => ({ nodeId, changed: true, depth: 0, pathNodeIds: [nodeId], pathEdgeIds: [], classifications: [] }));
  const visited = new Set(changedNodeIds);
  const uncertain = new Set<string>();
  let truncated = false;
  for (let cursor = 0; cursor < impacted.length; cursor++) {
    const item = impacted[cursor];
    for (const edge of consumers.get(item.nodeId) ?? []) {
      if (edge.classification === 'inferred' || edge.classification === 'unknown') {
        uncertain.add(edge.id);
      }
      if (visited.has(edge.to)) {
        continue;
      }
      if (item.depth >= maxDepth || visited.size >= maxVisitedNodes) {
        truncated = true;
        continue;
      }
      visited.add(edge.to);
      impacted.push({
        nodeId: edge.to, changed: false, depth: item.depth + 1,
        pathNodeIds: [...item.pathNodeIds, edge.to], pathEdgeIds: [...item.pathEdgeIds, edge.id],
        classifications: Array.from(new Set([...item.classifications, edge.classification]))
      });
    }
  }
  const recommendations: ImpactRecommendation[] = [];
  for (const item of impacted) {
    const node = nodes.get(item.nodeId)!;
    const checks = new Map<ImpactCheckKind, string[]>();
    const add = (kind: ImpactCheckKind, reason: string) => checks.set(kind, [...checks.get(kind) ?? [], reason]);
    add('review', 'Affected contract requires developer review; reachability is not acceptance');
    if (['logic', 'ui', 'interaction', 'configuration', 'api', 'compiler', 'data', 'build', 'test'].includes(node.surface)) {
      add('compiler', 'Typed affected surface requires current compiler/build qualification');
      add('tests', 'Affected behavior requires relevant actual tests');
    }
    if (node.surface === 'plan') {
      add('plan', 'Typed planning surface requires explicit plan review');
    }
    if (['ui', 'interaction', 'configuration'].includes(node.surface)) {
      add('visual', 'Typed UI/interaction/configuration impact requires rendered responsive and accessible checks');
      add('interaction', 'Typed UI/interaction/configuration impact requires actual state, error and recovery interactions');
    }
    for (const kind of node.requiredChecks) {
      add(kind, 'Host supplied this explicit surface verification requirement');
    }
    for (const kind of checkKinds) {
      if (checks.has(kind)) {
        const workflows = graph.workflows.filter(workflow => workflow.kind === kind && workflow.nodeIds.includes(node.id));
        const available = workflows.filter(workflow => workflow.available);
        recommendations.push({
          nodeId: node.id, kind, evidenceKind: kind === 'interaction' ? 'tests' : kind,
          reasons: checks.get(kind)!, pathNodeIds: item.pathNodeIds, workflowIds: workflows.map(workflow => workflow.id),
          availableWorkflowIds: available.map(workflow => workflow.id), state: available.length ? 'adapter-advertised' : workflows.length ? 'adapter-unavailable' : 'workflow-missing'
        });
      }
    }
  }
  const unboundSourceNodeIds = impacted.filter(item => nodes.get(item.nodeId)!.source === null).map(item => item.nodeId);
  const scopeGaps = [...graph.scope.missingAdapters.map(adapter => `Missing graph adapter: ${adapter}`)];
  if (graph.scope.status === 'partial') {
    scopeGaps.push(`Partial host graph scope: ${graph.scope.description}`);
  }
  if (truncated) {
    scopeGaps.push('Traversal boundary reached; unvisited consumers may require broader relevant verification');
  }
  if (uncertain.size) {
    scopeGaps.push('Inferred or unknown dependencies are included conservatively; their semantics remain unqualified');
  }
  if (unboundSourceNodeIds.length) {
    scopeGaps.push('Some affected nodes lack exact source identities');
  }
  if (impacted.some(item => nodes.get(item.nodeId)!.surface === 'unknown')) {
    scopeGaps.push('Some affected surface kinds are unknown; absence of UI impact is not established');
  }
  const adapterGaps = recommendations.filter(item => item.state !== 'adapter-advertised').map(item => `${item.nodeId}:${item.kind}:${item.state}`);
  return frozen({
    schemaVersion: 1, role: 'verification-recommendation-only', graphSha256: digest(graph), snapshot: graph.snapshot,
    changedNodeIds, impacted, recommendations, incomplete: scopeGaps.length > 0 || adapterGaps.length > 0, truncated, scopeGaps,
    uncertainEdgeIds: sorted([...uncertain]), unboundSourceNodeIds, adapterGaps,
    limitations: ['Host-supplied graph and workflow references are not authenticated semantic or runtime proof',
      'Shortest bounded consumer paths are explanations, not a complete enumeration of causal paths',
      'Advertised adapters do not grant execution, produce accepted evidence or establish coverage completeness',
      'No prompt classification, test commands, authority, provider configuration or model completion is inferred']
  });
}

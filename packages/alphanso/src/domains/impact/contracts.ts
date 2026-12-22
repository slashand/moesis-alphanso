export const MAXIMUM_IMPACT_BYTES = 1024 * 1024;
export const MAXIMUM_IMPACT_EDGES = 1024;
export const MAXIMUM_IMPACT_NODES = 256;
export const MAXIMUM_IMPACT_WORKFLOWS = 128;

export type ImpactCheckKind = ImpactEvidenceKind | 'interaction';

export type ImpactClassification = 'observed' | 'static' | 'inferred' | 'unknown';

/** Edges point from a dependency/provider to its consumer, including observed dynamic consumers. */
export type ImpactEdge = Readonly<{
  classification: ImpactClassification;
  from: string;
  id: string;
  reference: ImpactReference | null;
  relation: 'task-prerequisite' | 'source-task' | 'semantic-consumer' | 'runtime-consumer' | 'inferred-consumer';
  to: string;
}>;

export type ImpactedNode = Readonly<{
  changed: boolean;
  classifications: readonly ImpactClassification[];
  depth: number;
  nodeId: string;
  pathEdgeIds: readonly string[];
  pathNodeIds: readonly string[];
}>;

/** Evidence vocabulary consumed by impact recommendations, independent of a task engine. */
export type ImpactEvidenceKind = 'compiler' | 'tests' | 'visual' | 'review' | 'plan';

export type ImpactGraph = Readonly<{
  edges: readonly ImpactEdge[];
  nodes: readonly ImpactNode[];
  role: 'host-supplied-impact-facts';
  schemaVersion: 1;
  scope: Readonly<{
    description: string;
    missingAdapters: readonly string[];
    status: 'complete' | 'partial';
  }>;
  snapshot: Readonly<ImpactSnapshot>;
  workflows: readonly ImpactWorkflow[];
}>;

export type ImpactNode = Readonly<{
  id: string;
  label: string;
  requiredChecks: readonly ImpactCheckKind[];
  source: ImpactSource | null;
  surface: ImpactSurface;
}>;

export type ImpactPlanRequest = Readonly<{
  changedNodeIds: readonly string[];
  maxDepth: number;
  maxVisitedNodes: number;
  snapshot: ImpactSnapshot;
}>;

export type ImpactRecommendation = Readonly<{
  availableWorkflowIds: readonly string[];
  evidenceKind: ImpactEvidenceKind;
  kind: ImpactCheckKind;
  nodeId: string;
  pathNodeIds: readonly string[];
  reasons: readonly string[];
  state: 'adapter-advertised' | 'adapter-unavailable' | 'workflow-missing';
  workflowIds: readonly string[];
}>;

export type ImpactReference = Readonly<{
  id: string;
  sha256: string;
}>;

/** Exact source, context and tool observation binding owned by the impact domain. */
export type ImpactSnapshot = {
  analysisTarget: string;
  contextSha256: string;
  documentVersion: number;
  sourceSha256: string;
  toolSha256: string;
  uri: string;
};

export type ImpactSource = Readonly<{
  documentVersion: number;
  sourceSha256: string;
  uri: string;
}>;

export type ImpactSurface = 'source' | 'task' | 'unknown' | 'logic' | 'ui' | 'interaction' | 'configuration' | 'api' | 'compiler' | 'data' | 'build' | 'documentation' | 'test' | 'review' | 'plan';

export type ImpactVerificationPlan = Readonly<{
  adapterGaps: readonly string[];
  changedNodeIds: readonly string[];
  graphSha256: string;
  impacted: readonly ImpactedNode[];
  incomplete: boolean;
  limitations: readonly string[];
  recommendations: readonly ImpactRecommendation[];
  role: 'verification-recommendation-only';
  schemaVersion: 1;
  scopeGaps: readonly string[];
  snapshot: Readonly<ImpactSnapshot>;
  truncated: boolean;
  unboundSourceNodeIds: readonly string[];
  uncertainEdgeIds: readonly string[];
}>;

/** Availability is descriptive host metadata, never permission or evidence that this workflow passed. */
export type ImpactWorkflow = Readonly<{
  adapterId: string;
  available: boolean;
  id: string;
  kind: ImpactCheckKind;
  label: string;
  nodeIds: readonly string[];
  reference: ImpactReference;
}>;

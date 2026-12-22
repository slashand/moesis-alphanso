/** Alphanso compatibility entry point; the implementation belongs to the portable impact domain. */
import type { ImpactEvidenceKind, ImpactSnapshot } from './domains/impact/index.js';
import type { EvidenceKind, Snapshot } from './protocol.js';

export { decodeImpactGraph, MAXIMUM_IMPACT_BYTES, MAXIMUM_IMPACT_EDGES, MAXIMUM_IMPACT_NODES, MAXIMUM_IMPACT_WORKFLOWS, planImpactVerification } from './domains/impact/index.js';
export type { ImpactCheckKind, ImpactClassification, ImpactEdge, ImpactedNode, ImpactEvidenceKind, ImpactGraph, ImpactNode, ImpactPlanRequest, ImpactRecommendation, ImpactReference, ImpactSnapshot, ImpactSource, ImpactSurface, ImpactVerificationPlan, ImpactWorkflow } from './domains/impact/index.js';

/**
 * Whole-project workspace engine: map, check recipes, durable sessions and the managed inference boundary.
 * Deterministic and local. Nothing exported here reads customer model connections or makes a model request.
 */
export { writeJsonAtomic } from './locked-file.js';
export * from './agent-activity.js';
export * from './agent-comparison.js';
export * from './agent-turns.js';
export * from './request-context.js';
export * from './failure-history.js';
export * from './objective-criteria.js';
export * from './output-digest.js';
export * from './ownership.js';
export * from './processing-review.js';
export * from './project-context.js';
export * from './project-insight.js';
export * from './response-shapes.js';
export * from './work-report.js';
export * from './project-answer.js';
export * from './project-brief.js';
export * from './project-checks.js';
export * from './project-intelligence.js';
export * from './project-map.js';
export * from './project-sessions.js';
export * from './project-wiki.js';
export * from './review-priorities.js';
export * from './service-contracts.js';
export * from './timing-comparison.js';
export * from './work-graph.js';
export * from './repeated-work.js';
export * from './release-evidence.js';
export * from './version-comparison.js';
export * from './work-guide.js';
export * from './project-review.js';
export * from './architecture-watch.js';
export * from './context-switch.js';
export * from './push-review.js';
export * from './engineering-documents.js';
export * from './engineering-records.js';
export * from './engineering-store.js';
export * from './package-manifests.js';
export * from './project-question.js';
export * from './project-answers.js';
export * from './saved-answers.js';
export * from './signed-verdict.js';

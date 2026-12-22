/** Portable scheduling domain entry: deterministic advisory admission and an in-process coordinator over host-supplied adapters. */
export { AssignmentCoordinator } from './coordinator.js';
export type { AssignmentCoordinatorInput, AssignmentCoordinatorReport, AssignmentCoordinatorSnapshot, AssignmentCoordinatorStatus, AssignmentDispatchReason, AssignmentDispatchRecord, AssignmentExecution, AssignmentExecutionAdapter, AssignmentExecutionResult, AssignmentOutcome } from './coordinator.js';
export { planParallelAssignments } from './planner.js';
export type { AssignmentBlock, AssignmentClaim, AssignmentResources, AssignmentState, ParallelAssignment, ParallelAssignmentInput, ParallelAssignmentPlan } from './planner.js';

import { createHash } from 'node:crypto';
import { planParallelAssignments } from '../scheduling/index.js';
import type { ParallelAssignmentInput, ParallelAssignmentPlan } from '../scheduling/index.js';
import { assessEngineeringPlan } from './index.js';
import type { EngineeringPlanInput } from './index.js';

/** A fresh objective must be met before host admission can consider this pending assignment. */
export interface EngineeringAssignmentGuard {
  readonly assignmentId: string;
  readonly objectiveId: string;
}

/** Advisory plan with deferred prerequisites, ready to hand to a host-owned coordinator. */
export interface EngineeringContinuation {
  readonly assessment: ReturnType<typeof assessEngineeringPlan>;
  readonly deferred: readonly {
    readonly assignmentId: string;
    readonly evidenceSha256: string;
    readonly objectiveId: string;
    readonly state: 'blocked' | 'unknown'
  }[];
  readonly input: ParallelAssignmentInput;
  readonly plan: ParallelAssignmentPlan;
}

/** Apply observed prerequisites before resource admission. Retained claims and host authority survive changes in evidence. */
export function planEngineeringContinuation(evidence: EngineeringPlanInput, schedule: ParallelAssignmentInput, guards: readonly EngineeringAssignmentGuard[]): EngineeringContinuation {
  if (typeof schedule.observationSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(schedule.observationSha256)) {
    throw new Error('Scheduling requires an independently bound host observation.');
  }
  const assessment = assessEngineeringPlan(evidence);
  const objectives = new Map(assessment.objectives.map(entry => [entry.id, entry]));
  const assignments = new Set(schedule.assignments.map(entry => entry.id));
  const bindings = new Map<string, NonNullable<ReturnType<typeof objectives.get>>>();
  if (!Array.isArray(guards) || guards.length > assignments.size) {
    throw new Error('Engineering assignment guards exceed the scheduling inventory.');
  }
  for (const guard of guards) {
    const objective = objectives.get(guard.objectiveId);
    if (!assignments.has(guard.assignmentId) || !objective || bindings.has(guard.assignmentId)) {
      throw new Error('Engineering assignment guard is duplicate or references an unknown identity.');
    }
    bindings.set(guard.assignmentId, objective);
  }

  const deferred = schedule.assignments.flatMap(assignment => {
    const objective = bindings.get(assignment.id);
    return assignment.state === 'pending' && objective && objective.state !== 'met' ? [
      { assignmentId: assignment.id, objectiveId: objective.id, state: objective.state, evidenceSha256: objective.evidenceSha256 }
    ] : [];
  });
  const inactive = new Set(deferred.map(entry => entry.assignmentId));
  const observationSha256 = createHash('sha256').update(JSON.stringify({
    hostObservation: schedule.observationSha256, plan: assessment.planSha256,
    bindings: [...bindings.entries()].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([assignmentId, objective]) => [assignmentId, objective.id, objective.evidenceSha256])
  })).digest('hex');
  const input: ParallelAssignmentInput = {
    ...schedule, observationSha256,
    assignments: schedule.assignments.map(assignment => inactive.has(assignment.id) ? { ...assignment, scopeComplete: false } : assignment)
  };
  return { assessment, deferred, input, plan: planParallelAssignments(input) };
}

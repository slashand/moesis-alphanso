import { createHash } from 'node:crypto';
import { decodeImpactGraph, planImpactVerification, sameSnapshot } from '@moesis/alphanso';
import type { ImpactEdge, ImpactNode, ImpactWorkflow, Snapshot, StoreState } from '@moesis/alphanso';

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Project actual task dependencies; source semantics and UI impact remain explicitly unknown. */
export function taskImpactReport(state: StoreState, taskId: string, current: Snapshot, availableCommands: readonly string[]) {
  const selected = state.tasks[taskId];
  if (!selected || !sameSnapshot(selected.snapshot, current))
    throw new Error('Objective source snapshot changed; refresh it before inspecting impact');
  const tasks = Object.values(state.tasks);
  if (tasks.length > 255)
    throw new Error('Task impact graph exceeds 255 objectives; no dependencies were silently omitted');
  const sourceId = `source:${current.sourceSha256}`;
  const taskNode = (id: string) => `task:${id}`;
  const source = { uri: current.uri, documentVersion: current.documentVersion, sourceSha256: current.sourceSha256 };
  const nodes: ImpactNode[] = [{ id: sourceId, label: 'Selected source snapshot', surface: 'source', source, requiredChecks: [] },
  ...tasks.map(task => ({
    id: taskNode(task.id), label: `Objective ${task.id}`, surface: 'task' as const,
    source: sameSnapshot(task.snapshot, current) ? source : null, requiredChecks: task.requiredEvidence
  }))];
  const edges: ImpactEdge[] = [];
  for (const task of tasks) {
    if (task.snapshot.uri === current.uri)
      edges.push({
        id: `source-task:${task.id}`, from: sourceId, to: taskNode(task.id),
        classification: 'observed', relation: 'source-task', reference: { id: `task-source:${task.id}`, sha256: digest(task.snapshot) }
      });
    for (const prerequisite of task.prerequisites ?? [])
      edges.push({
        id: `prerequisite:${digest([prerequisite, task.id])}`,
        from: taskNode(prerequisite), to: taskNode(task.id), classification: 'observed', relation: 'task-prerequisite',
        reference: { id: `task-prerequisites:${task.id}`, sha256: digest(task.prerequisites) }
      });
  }
  const workflows: ImpactWorkflow[] = [];
  for (const [kind, command] of [['compiler', 'moesis.verification.compiler'], ['review', 'moesis.workbench.open'], ['plan', 'moesis.workbench.open']] as const) {
    workflows.push({
      id: `selected:${kind}`, label: kind === 'compiler' ? 'Explicit current-source compiler acceptance' : `Explicit developer ${kind} workflow`,
      kind, nodeIds: [taskNode(taskId)], adapterId: command, available: availableCommands.includes(command),
      reference: { id: `command:${kind}`, sha256: digest({ command, snapshot: current }) }
    });
  }
  const graph = decodeImpactGraph({
    schemaVersion: 1, role: 'host-supplied-impact-facts', snapshot: current,
    scope: {
      status: 'partial', description: 'Saved Moesis source associations and explicit task prerequisites only. A same-URI association includes historical objectives conservatively; it does not assert their stored snapshot is current.',
      missingAdapters: ['compiler-semantic-consumers', 'runtime-consumers', 'ui-interaction-impact', 'test-coverage-map']
    }, nodes, edges, workflows
  });
  return {
    schemaVersion: 1, storeRevision: state.revision, taskId,
    graph, plan: planImpactVerification(graph, { snapshot: current, changedNodeIds: [sourceId], maxDepth: 32, maxVisitedNodes: 256 }),
    hostLimits: ['This is a what-if source-change recommendation, not evidence that the source changed or a check passed',
      'Task prerequisites describe work ordering, not compiler dependencies, source references or runtime calls',
      'No provider request, task mutation, tool dispatch, acceptance update or permission change is performed',
      'Native integer expectations are not advertised as general behavior coverage; their individual artifact/source contracts remain separate']
  };
}

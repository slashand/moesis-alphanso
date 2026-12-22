import type { Snapshot, StoreState, Task } from './protocol.js';
import { createHash } from 'node:crypto';

/** Acceptance identity includes transitive source/contract/receipt changes, not lifecycle chatter. */
export function prerequisiteFingerprint(tasks: StoreState['tasks'], task: Task): string | undefined {
  if (!task.prerequisites?.length)
    return undefined;
  const visited = new Set<string>();
  const pending = [...task.prerequisites];
  while (pending.length) {
    const id = pending.pop()!;
    if (visited.has(id))
      continue;
    visited.add(id);
    if (tasks[id])
      pending.push(...(tasks[id].prerequisites ?? []));
  }
  const snapshotIdentity = (snapshot: Snapshot) => [snapshot.uri, snapshot.documentVersion, snapshot.sourceSha256, snapshot.toolSha256, snapshot.analysisTarget, snapshot.contextSha256];
  const facts = [...visited].sort().map(id => {
    const prerequisite = tasks[id];
    if (!prerequisite)
      throw new Error('Unknown task prerequisite');
    return {
      id, snapshot: snapshotIdentity(prerequisite.snapshot), requiredEvidence: prerequisite.requiredEvidence,
      plan: prerequisite.requiredEvidence.includes('plan') ? prerequisite.workspace?.plan ?? '' : undefined,
      evidence: prerequisite.requiredEvidence.map(kind => {
        const latest = prerequisite.evidence.filter(entry => entry.kind === kind).at(-1);
        return latest ? { id: latest.id, kind, snapshot: snapshotIdentity(latest.snapshot), outcome: latest.outcome, artifactSha256: latest.artifactSha256 } : { kind };
      })
    };
  });
  return createHash('sha256').update(JSON.stringify(facts)).digest('hex');
}

/** Check persisted references and cycles without interpreting source or granting permissions. */
export function validateTaskGraph(tasks: StoreState['tasks']): void {
  const complete = new Set<string>();
  for (const root of Object.values(tasks)) {
    const path = new Set<string>();
    const stack: {
      task: Task;
      exiting: boolean
    }[] = [{ task: root, exiting: false }];
    while (stack.length) {
      const entry = stack.pop()!;
      if (entry.exiting) {
        path.delete(entry.task.id);
        complete.add(entry.task.id);
        continue;
      }
      if (path.has(entry.task.id))
        throw new Error('Task prerequisite cycle');
      if (complete.has(entry.task.id))
        continue;
      const prerequisites = entry.task.prerequisites ?? [];
      if (prerequisites.length > 64 || new Set(prerequisites).size !== prerequisites.length)
        throw new Error('Invalid task prerequisites');
      path.add(entry.task.id);
      stack.push({ ...entry, exiting: true });
      for (const id of prerequisites) {
        if (!Object.hasOwn(tasks, id))
          throw new Error('Unknown task prerequisite');
        stack.push({ task: tasks[id], exiting: false });
      }
    }
  }
}

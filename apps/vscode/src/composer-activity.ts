import { createHash } from 'node:crypto';
import type { AgentTurn } from '@moesis/alphanso/project-workspace';

/** Opaque local ownership tag. Never put the account address into an activity card or an agent request. */
export function activityScope(machine: string, account: { host?: string; email?: string }): string {
  return createHash('sha256').update(JSON.stringify([machine, account.host, account.email?.toLowerCase()])).digest('hex');
}

/** Summarize only this objective's own recorded attempts. An interrupted write is not proof of a run. */
export function recordedRuns(records: readonly AgentTurn[] | undefined, scope: string, project: string, session: string, unreadable = 0) {
  const unique = new Map<string, AgentTurn>();
  let incomplete = !records || unreadable > 0;
  for (const record of records ?? []) {
    if (record.project !== project || record.session !== session)
      continue;
    if (!record.activityScope)
      incomplete = true;
    if (record.activityScope !== scope || record.outcome === 'not-sent')
      continue;
    const prior = unique.get(record.id);
    if (!prior || prior.outcome === 'open')
      unique.set(record.id, record);
  }
  const runs = [...unique.values()].filter(run => run.outcome !== 'open').map(run => ({
    id: run.id, investigation: run.investigation, agent: run.agent.label, state: run.outcome,
    elapsed: run.elapsedMs, steps: run.steps?.length, changes: run.changed?.length
  }));
  return { runs, incomplete, open: [...unique.values()].filter(run => run.outcome === 'open').map(run => run.id) };
}

type Workflow = {
  id: string;
  state: string;
  steps: { id: string; after: readonly string[]; session?: string; state: string; agent: string; text: string }[]
};

/** Project an in-window plan only for a participating session. Prerequisite IDs are not parent agent IDs. */
export function visibleWorkflow(plan: Workflow | undefined, session: string, sessions: ReadonlySet<string>) {
  if (!plan || !sessions.has(session) || !plan.steps.some(step => step.session === session))
    return;
  return { id: plan.id, state: plan.state, steps: plan.steps.map(step => ({
    ...step, session: step.session && sessions.has(step.session) ? step.session : undefined
  })) };
}

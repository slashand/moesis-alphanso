import { randomUUID } from 'node:crypto';
import { AgentPlan, validateAgentPlan } from '@moesis/alphanso';
import type { AgentStepResult } from '@moesis/alphanso';
import * as vscode from 'vscode';

/** One message of a plan: what the developer writes, the agent that gets it, and the steps that come before it. */
export type AgentSelection = {
  id: string;
  text: string;
  agent: string;
  after: string[]
};

type Adapter = {
  scope(): string;
  /** Agents and shared profiles that can take a message now. */
  agents(): Promise<{
    id: string;
    label: string
  }[]>;
  /** Puts the text into an objective of its own, hands it to the agent and resolves when that ended. */
  delegate(project: string, text: string, agent: string, signal: AbortSignal, opened: (session: string) => void): Promise<AgentStepResult>;
  /** A plan of the project builder is at work in this project. */
  elsewhere(project: string): boolean;
  notify(): void
};

type Running = {
  id: string;
  plan: AgentPlan;
  scope: string;
  steps: (AgentSelection & {
    label: string;
    session?: string
  })[]
};

/**
 * Plans of dependent messages, each for a coding agent of the developer. Starting a plan is the developer's approval of
 * every message in it; what an agent may do stays the agent's own question. A plan lives in this window: closing it ends
 * the plan, and nothing is resumed or sent again.
 */
export function agentPlans(adapter: Adapter) {
  const plans = new Map<string, Running>();
  const working = (item: Running | undefined) => item?.plan.status().state === 'running';

  /** Starts a plan. It returns at once, and the agents take their turns in the background. */
  async function start(project: string, selections: readonly AgentSelection[]): Promise<void> {
    if (!vscode.workspace.isTrusted)
      throw new Error('Agents need a trusted workspace.');
    if (['running', 'waiting'].includes(plans.get(project)?.plan.status().state ?? ''))
      throw new Error('Stop the current plan of this project first.');
    if (adapter.elsewhere(project))
      throw new Error('A plan of the project builder is at work in this project. Let it finish first.');
    validateAgentPlan(selections);
    const scope = adapter.scope();
    const offered = await adapter.agents();
    const steps: Running['steps'] = selections.map(item => {
      const agent = offered.find(known => known.id === item.agent);
      if (!item.text.trim() || !agent)
        throw new Error(agent ? 'Write what each step asks.' : 'Choose an agent that is on this computer for each step.');
      return { ...item, text: item.text.trim(), label: agent.label };
    });
    const stepOf = (id: string) => steps.find(item => item.id === id)!;
    const plan = new AgentPlan(selections.map(({ after, id }) => ({ after, id })), {
      async validate({ id }) {
        if (scope !== adapter.scope())
          throw new Error('The account changed.');
        if (!vscode.workspace.isTrusted)
          throw new Error('The workspace is no longer trusted.');
        if (!(await adapter.agents()).some(item => item.id === stepOf(id).agent))
          throw new Error(`${stepOf(id).label} is not on this computer any more. No other agent took its place.`);
      },
      run: ({ id }, signal) => adapter.delegate(project, stepOf(id).text, stepOf(id).agent, signal, session => {
        stepOf(id).session = session;
        adapter.notify();
      }),
      changed: () => adapter.notify()
    });
    plans.set(project, { id: randomUUID(), plan, scope, steps });
    void plan.run().catch(error => console.error('Moesis agent plan:', String(error)));
  }

  function current(project: string): AgentPlan {
    const found = plans.get(project);
    if (!found)
      throw new Error('No plan is running.');
    return found.plan;
  }

  return {
    start,
    /** The recorded workflow, without discovering providers or inferring relationships. */
    workflow(project: string) {
      const found = plans.get(project);
      if (!found || found.scope !== adapter.scope() || !vscode.workspace.isTrusted)
        return;
      const status = found.plan.status();
      return { id: found.id, state: status.state, steps: status.steps.map(({ id, after, state }) => {
        const { label, session, text } = found.steps.find(item => item.id === id)!;
        return { id, after: [...after], state, agent: label, session, text: text.slice(0, 300) };
      }) };
    },
    /** A plan is at work, in one project or in any. */
    busy: (project?: string) => project === undefined ? [...plans.values()].some(working) : working(plans.get(project)),
    hold: (project: string, step: string) => current(project).hold(step),
    release: (project: string, step: string) => current(project).release(step),
    stop: (project: string) => plans.get(project)?.plan.stop(),
    /** The current plan of a project, and the agents that a new one can use. */
    async view(project: string) {
      const found = plans.get(project);
      const status = found?.plan.status();
      return {
        agents: await adapter.agents(),
        plan: found && status && {
          id: found.id, state: status.state, steps: status.steps.map(step => {
            const { label, session, text } = found.steps.find(item => item.id === step.id)!;
            return {
              id: step.id, prerequisites: step.after, text, agent: label, session, state: step.state, started: Boolean(step.result), reason: step.reason ?? step.result?.reason,
              after: step.after.map(id => found.steps.find(item => item.id === id)!.text)
            };
          })
        }
      };
    },
    dispose() {
      for (const { plan } of plans.values())
        plan.stop();
    }
  };
}

export type AgentPlans = ReturnType<typeof agentPlans>;

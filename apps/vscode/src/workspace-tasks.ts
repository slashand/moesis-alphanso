import { createHash } from 'node:crypto';
import type { AgentStepResult } from '@moesis/alphanso';
import * as vscode from 'vscode';
import type { WorkspaceProject } from './project-session-service.js';

/** A task that the developer defined for one of the open folders. */
export type WorkspaceTask = {
  id: string;
  /** The identity of its project. */
  project: string;
  label: string;
  task: vscode.Task
};

/** How long a process may take to report its exit code after the editor says that its task ended. */
const settleMs = 500;

/** The same definition keeps its name, and a changed definition gets another one, so a plan never runs something new. */
function taskId({ definition, name, scope, source }: vscode.Task): string {
  const folder = typeof scope === 'object' ? scope.uri.toString() : '';
  return `task:${createHash('sha256').update(JSON.stringify([folder, source, name, definition])).digest('hex').slice(0, 24)}`;
}

/** The tasks of the open projects. Tasks that never end and tasks of no folder are left out. */
export async function workspaceTasks(projects: readonly WorkspaceProject[]): Promise<WorkspaceTask[]> {
  const found = await Promise.resolve(vscode.tasks.fetchTasks()).catch(() => []);
  const tasks = found.flatMap((task): WorkspaceTask[] => {
    const folder = typeof task.scope === 'object' ? task.scope.uri.toString() : undefined;
    const project = folder && projects.find(item => item.folder.toString() === folder);
    return project && !task.isBackground ? [{ id: taskId(task), project: project.identity, label: task.name, task }] : [];
  });
  // Two tasks that cannot be told apart are not offered, because a step has to name exactly one.
  return tasks.filter(item => tasks.filter(other => other.id === item.id).length === 1);
}

/** Runs one task in the editor and waits for its exit code. A task that ends without one has an unknown outcome. */
export function runWorkspaceTask(task: vscode.Task, signal: AbortSignal): Promise<AgentStepResult> {
  return new Promise(resolve => {
    let execution: vscode.TaskExecution | undefined;
    let settled = false;
    const early: (() => void)[] = [];
    const listening: vscode.Disposable[] = [];

    function finish(result: AgentStepResult): void {
      if (settled)
        return;
      settled = true;
      signal.removeEventListener('abort', stop);
      listening.forEach(item => item.dispose());
      resolve(result);
    }

    function stop(): void {
      execution?.terminate();
      finish({ outcome: 'ended', reason: 'You stopped it.' });
    }

    /** An event can arrive before the editor has said which execution is ours. */
    function observe(of: vscode.TaskExecution, act: () => void): void {
      if (!execution)
        early.push(() => observe(of, act));
      else if (of === execution)
        act();
    }

    listening.push(
      vscode.tasks.onDidEndTaskProcess(({ execution: of, exitCode }) => observe(of, () => finish(exitCode === 0 ? { outcome: 'completed' }
        : exitCode === undefined ? { outcome: 'unknown', reason: 'The task ended without an exit code. Look at its terminal.' } : { outcome: 'ended', reason: `It ended with ${exitCode}. Its terminal shows why.` }))),
      vscode.tasks.onDidEndTask(({ execution: of }) => observe(of, () => void setTimeout(() => finish({ outcome: 'unknown', reason: 'The task ended without an exit code. Look at its terminal.' }), settleMs))));
    if (signal.aborted)
      return finish({ outcome: 'ended', reason: 'Stopped before the task started.' });
    signal.addEventListener('abort', stop, { once: true });
    Promise.resolve(vscode.tasks.executeTask(task)).then(started => {
      execution = started;
      if (settled)
        started.terminate();
      else
        early.splice(0).forEach(act => act());
    }, () => finish({ outcome: 'ended', reason: 'The editor could not start this task.' }));
  });
}

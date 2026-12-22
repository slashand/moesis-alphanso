import type * as vscode from 'vscode';

const key = 'moesis.deploymentContract.v1';

/** An interrupted execution remains reserved even when a negative test report is recoverable. */
export function deploymentContractUnresolved(context: vscode.ExtensionContext, taskId: string): boolean {
  return context.workspaceState.get(`${key}.${taskId}`) === 'running';
}

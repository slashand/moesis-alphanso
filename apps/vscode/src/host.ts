import * as vscode from 'vscode';
import { createHash } from 'node:crypto';
import type { HostConnection } from '@moesis/protocol/host';

const identity = { id: 'moesis.editor-context', version: '1.0.0' };

/** What a person reads when a compiler check is asked for and nothing in this editor can run one. */
export const compilerUnavailable = 'Moesis has no compiler check for this file. Errors and warnings from your language extensions are in Problems; they do not show that a build passed.';

/**
 * The editor's own context, the same for every language. No language integration is looked up, started or selected, and
 * the report says plainly that nothing here can verify a build, so a compiler requirement stays open.
 */
export function registerHost(context: vscode.ExtensionContext): vscode.Event<void> {
  const changed = new vscode.EventEmitter<void>();
  const opened = async (uri?: vscode.Uri) => uri ? vscode.workspace.openTextDocument(uri) : vscode.window.activeTextEditor?.document;
  const folders = () => vscode.workspace.workspaceFolders?.map(folder => folder.uri.toString()) ?? [];

  async function connection(uri?: vscode.Uri): Promise<HostConnection> {
    const document = await opened(uri);
    return {
      state: 'Ready', adapterId: identity.id, adapterVersion: identity.version,
      serverSha256: createHash('sha256').update(`${identity.id}/${identity.version}`).digest('hex'),
      analysisTarget: `editor:${document?.languageId ?? 'workspace'}`,
      capabilities: { sourceContext: true, authoritativeDiagnostics: false },
      workspaceFolders: folders()
    };
  }

  context.subscriptions.push(changed,
    vscode.window.onDidChangeActiveTextEditor(() => changed.fire()),
    vscode.commands.registerCommand('moesis.host.connectionReport', connection),
    vscode.commands.registerCommand('moesis.inspectVerificationAvailability', async () => {
      const problems = 'Open Problems';
      if (await vscode.window.showInformationMessage(compilerUnavailable, problems) === problems)
        await vscode.commands.executeCommand('workbench.actions.view.problems');
    }),
    vscode.commands.registerCommand('moesis.host.projectContext', async (uri?: vscode.Uri) => ({
      protocolVersion: 1, kind: 'editor-context', languageId: (await opened(uri))?.languageId, roots: folders(),
      semanticAnalysis: 'unavailable', authoritativeDiagnostics: false
    })),
    vscode.commands.registerCommand('moesis.host.captureDiagnostics', async () => {
      throw new Error(compilerUnavailable);
    }));
  return changed.event;
}

import * as vscode from 'vscode';
import { independentMessage, projectInsight } from '@moesis/alphanso/project-workspace';
import type { ProjectSessionService, WorkspaceProject } from './project-session-service.js';

/** Drafts stay in this webview and local host. No session, history, agent or network request is created. */
export type ContextPreview = {
  project: string;
  serial: number;
  text: string;
  type: 'contextPreview'
};

/** Validate the untrusted composer event before looking at a project. */
export function decodePreview(message: Record<string, unknown>): ContextPreview | undefined {
  const { serial, project, text } = message;
  return typeof serial === 'number' && Number.isSafeInteger(serial) && typeof project === 'string' && project.length <= 256 &&
    typeof text === 'string' && text.length <= 20_000 ? { type: 'contextPreview', serial, project, text } : undefined;
}

/** Suggest source locations from the active saved index. Never treat a draft match as permission to send. */
export async function contextPreview(service: ProjectSessionService, chosen: WorkspaceProject | undefined, request: ContextPreview) {
  const { project, serial, text } = request;
  const ticket = { type: 'contextPreview', project, serial };
  if (!chosen || project !== chosen.identity || !vscode.workspace.isTrusted || !text.trim() || independentMessage(text))
    return ticket;
  if (service.indexView(chosen).state === 'withheld')
    return ticket;
  const index = await service.index(chosen).catch(() => undefined);
  if (!index || !vscode.workspace.isTrusted || service.indexView(chosen).state === 'withheld')
    return ticket;
  const { sources, scope, local } = projectInsight(index, text);
  const dirty = vscode.workspace.textDocuments.some(document => document.isDirty && vscode.workspace.getWorkspaceFolder(document.uri)?.uri.toString() === chosen.folder.toString());
  return { ...ticket, sources, scope, local: !dirty && Boolean(local) };
}

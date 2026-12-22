import { projectFile } from '@moesis/workspace/project-source';
import { AgentFailure } from '@moesis/moesis/agents';
import { relative, sep } from 'node:path';
import * as vscode from 'vscode';
import type { ComposerChoice, ComposerService, ProfileOwner } from './composer-service.js';
import { WorkRefusal } from './project-work.js';
import type { ProjectAttachment, ProjectSessionService, WorkspaceProject } from './project-session-service.js';

/** What a composer asks for: a saved file to attach, files for an `@` mention, the coding agents, or the permissions. */
export type ComposerMenuRequest = {
  type: 'composerMenu';
  kind: 'attach' | 'file' | 'permission' | 'profile';
  project: string;
  query: string;
  ticket: number;
  /** The agent or permission the developer picked. Without one, the choices are listed. */
  choice?: string
};

/** One row of a composer list. A row with a path is a file or folder; any other is an agent or a permission. */
export type ComposerMenuItem =
  | {
    kind: 'file' | 'folder';
    path: string;
    self: boolean
  }
  | ComposerChoice;

/** The answer to one request. The page matches it by ticket and ignores an older one. */
export type ComposerMenuReply = {
  type: 'composerMenu';
  ticket: number;
  error?: string;
  file?: Omit<ProjectAttachment, 'project'>;
  items?: readonly ComposerMenuItem[];
  saved?: boolean
};

const refusedFile = 'Choose a saved text file inside this project. Private and ignored files cannot be attached.';

/** Validates an attachment named by a page. The session service compares its digest with the saved file. */
export function decodeAttachment(value: unknown): ProjectAttachment | undefined {
  if (!value || typeof value !== 'object')
    return undefined;
  const { path, project, sha256 } = value as Record<string, unknown>;
  return typeof path === 'string' && path.length > 0 && path.length <= 1024 && typeof project === 'string' && project.length <= 64 &&
    typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256) ? { path, project, sha256 } : undefined;
}

/** Validates a menu request from a page. Anything else is ignored. */
export function decodeComposerMenu(message: Record<string, unknown>): ComposerMenuRequest | undefined {
  const { choice, kind, project, query, ticket } = message;
  if (kind !== 'attach' && kind !== 'file' && kind !== 'permission' && kind !== 'profile')
    return undefined;
  if (typeof project !== 'string' || !project || project.length > 64 || typeof query !== 'string' || query.length > 200 || !Number.isSafeInteger(ticket))
    return undefined;
  if (choice !== undefined && (typeof choice !== 'string' || !choice || choice.length > 120))
    return undefined;
  return { type: 'composerMenu', kind, project, query, ticket: Number(ticket), choice };
}

/** Asks for one file with the host's own dialog. Only its path and digest reach the page, never its contents. */
async function attach(chosen: WorkspaceProject, service: ProjectSessionService): Promise<Omit<ComposerMenuReply, 'ticket' | 'type'>> {
  const picked = await vscode.window.showOpenDialog({
    defaultUri: chosen.folder, canSelectFiles: true, canSelectFolders: false, canSelectMany: false,
    title: 'Attach a saved file of this project', openLabel: 'Attach'
  });
  if (!picked?.length)
    return {};
  const [uri] = picked;
  const path = relative(chosen.root, uri.fsPath).split(sep).join('/');
  if (uri.scheme !== 'file' || !await projectFile(chosen.root, path))
    return { error: refusedFile };
  if (vscode.workspace.textDocuments.some(document => document.isDirty && document.uri.toString() === uri.toString()))
    return { error: 'Save that file first. Alphanso reads saved files only.' };
  const source = (await service.index(chosen, true)).sources.get(path);
  return source ? { file: { path, sha256: source.sha256 } } : { error: refusedFile };
}

/** The agent of the page that asks. The sidebar has none: it chooses for the next new objective. */
export type MenuOwner = {
  profile: ProfileOwner & {
    /** The agent's own conversation that goes on when its permissions are looked at. */
    resume?: string
  };
  choose(profileId: string): Promise<void>
};

/**
 * Serves the menus of both composers. An agent belongs to the page that asks, and its permission modes are the agent's own.
 * Choosing one sends no message and approves nothing.
 */
export async function composerMenu(request: ComposerMenuRequest, chosen: WorkspaceProject | undefined, composer: ComposerService, service: ProjectSessionService, owner?: MenuOwner): Promise<ComposerMenuReply> {
  const reply = (content: Omit<ComposerMenuReply, 'ticket' | 'type'>): ComposerMenuReply => ({ type: 'composerMenu', ticket: request.ticket, ...content });
  if (!chosen || chosen.identity !== request.project)
    return reply({ error: 'Another project is open now.' });
  if (!vscode.workspace.isTrusted)
    return reply({ error: 'Trust this workspace first.' });
  try {
    if (request.kind === 'attach')
      return reply(await attach(chosen, service));
    if (request.kind === 'file')
      return reply({ items: (await composer.suggest(chosen, request.query)).map(item => ({ kind: item.kind, path: item.path, self: Boolean(item.self) })) });
    const asked = owner?.profile ?? { conversation: `${chosen.identity}/sidebar` };
    if (request.choice !== undefined) {
      if (request.kind === 'permission')
        await composer.choosePermission(chosen, asked, request.choice);
      else if (owner)
        await owner.choose(request.choice);
      else
        await composer.select(chosen.identity, { profileId: request.choice });
      return reply({ saved: true });
    }
    const needle = request.query.trim().toLowerCase();
    const offered = request.kind === 'permission' ? await composer.permissionRows(chosen, asked) : await composer.rows((await composer.selection(chosen.identity, asked)).profileId);
    return reply({ items: offered.filter(item => item.label.toLowerCase().includes(needle)) });
  } catch (error) {
    return reply({ error: error instanceof WorkRefusal || error instanceof AgentFailure ? error.message : 'This list could not be read. Try again.' });
  }
}

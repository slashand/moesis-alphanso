import { projectFile } from '@moesis/workspace/project-source';
import { AgentFailure } from '@moesis/moesis/agents';
import { readFile, stat } from 'node:fs/promises';
import { basename, relative, sep } from 'node:path';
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
  revision?: number;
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
  revision?: number;
  partial?: boolean;
  items?: readonly ComposerMenuItem[];
  /**
   * A file that the developer picked and that is no saved source of this project: one from elsewhere on this computer,
   * a document or a picture. The page reads it like a file that was pasted, with the same limits.
   */
  outside?: {
    name: string;
    data: string
  };
  saved?: boolean
};

/** The largest file that is handed to a page to be read. The page refuses a larger one of its own kind by name. */
const maximumOutsideBytes = 12 * 1024 * 1024;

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
  if (typeof project !== 'string' || !project || project.length > 64 || typeof query !== 'string' || query.length > (kind === 'file' ? 1024 : 200) || !Number.isSafeInteger(ticket))
    return undefined;
  if (choice !== undefined && (typeof choice !== 'string' || !choice || choice.length > 120))
    return undefined;
  if (message.revision !== undefined && !Number.isSafeInteger(message.revision))
    return undefined;
  return { type: 'composerMenu', kind, project, query, ticket: Number(ticket), choice, revision: message.revision as number | undefined };
}

/**
 * A picked file that is no saved source of the project, for the page to read like one that was pasted. The developer
 * chose it in the dialog of this computer; nothing is read that they did not pick.
 */
async function outsideFile(uri: vscode.Uri): Promise<Omit<ComposerMenuReply, 'ticket' | 'type'>> {
  const name = basename(uri.fsPath);
  if (uri.scheme !== 'file')
    return { error: `Couldn’t attach ${name}. Only a file on this computer can be added.` };
  try {
    if ((await stat(uri.fsPath)).size > maximumOutsideBytes)
      return { error: `Couldn’t attach ${name}. A file can be 12 MB at most.` };
    return { outside: { name, data: (await readFile(uri.fsPath)).toString('base64') } };
  } catch {
    return { error: `Couldn’t attach ${name}. It could not be read. Check that it still exists and that you may open it.` };
  }
}

/**
 * Asks for one file with the host's own dialog. For a saved source of the project only its path and digest reach the
 * page. Any other file is handed over to be read like one that was pasted.
 */
async function attach(chosen: WorkspaceProject, service: ProjectSessionService): Promise<Omit<ComposerMenuReply, 'ticket' | 'type'>> {
  const picked = await vscode.window.showOpenDialog({
    defaultUri: chosen.folder, canSelectFiles: true, canSelectFolders: false, canSelectMany: false,
    title: 'Attach a file', openLabel: 'Attach'
  });
  if (!picked?.length)
    return {};
  const [uri] = picked;
  const path = relative(chosen.root, uri.fsPath).split(sep).join('/');
  if (uri.scheme !== 'file' || !await projectFile(chosen.root, path))
    return outsideFile(uri);
  if (vscode.workspace.textDocuments.some(document => document.isDirty && document.uri.toString() === uri.toString()))
    return { error: `Couldn’t attach ${basename(uri.fsPath)}. It has changes that are not saved. Save it first: Alphanso reads saved files only.` };
  const source = (await service.index(chosen, true)).sources.get(path);
  return source ? { file: { path, sha256: source.sha256 } } : outsideFile(uri);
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
export async function composerMenu(request: ComposerMenuRequest, chosen: WorkspaceProject | undefined, composer: ComposerService, service: ProjectSessionService, owner?: MenuOwner, progress?: (reply: ComposerMenuReply) => void): Promise<ComposerMenuReply> {
  const reply = (content: Omit<ComposerMenuReply, 'ticket' | 'type'>): ComposerMenuReply => ({ type: 'composerMenu', ticket: request.ticket, revision: composer.revision(), ...content });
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
      if (request.revision !== undefined && request.revision !== composer.revision())
        return reply({ error: 'The choices changed. Open this menu again.' });
      if (request.kind === 'permission')
        await composer.choosePermission(chosen, asked, request.choice);
      else if (owner)
        await owner.choose(request.choice);
      else
        await composer.select(chosen.identity, { profileId: request.choice });
      if (request.choice === 'connect' && request.kind === 'permission')
        return reply({ items: await composer.permissionRows(chosen, asked) });
      return reply({ saved: true });
    }
    const needle = request.query.trim().toLowerCase();
    const offered = request.kind === 'permission' ? await composer.permissionRows(chosen, asked, request.ticket)
      : await composer.menuRows(chosen, asked, request.ticket, progress && (items => progress(reply({ items, partial: true }))));
    return reply({
      items: !needle ? offered : offered.filter(item => item.label.toLowerCase().includes(needle) ||
        item.group === 'Your providers' && item.detail.toLowerCase().includes(needle))
    });
  } catch (error) {
    return reply({ error: error instanceof WorkRefusal || error instanceof AgentFailure ? error.message : 'This list could not be read. Try again.' });
  }
}

import { AgentTurnStore } from '@moesis/alphanso/project-workspace';
import type { AgentConnection } from '@moesis/moesis/agents';
import { connectOwnModel, ownModes } from '@moesis/moesis/own-model';
import { projectFile } from '@moesis/workspace/project-source';
import { relative, sep } from 'node:path';
import * as vscode from 'vscode';
import { modelTools } from './model-tools.js';
import type { OwnProviders } from './own-providers.js';
import type { ProjectSessionService } from './project-session-service.js';

const commandsKey = 'moesis.allowedCommands.v1';
const maximumCommands = 200;
const maximumAttached = 120_000;

type OwnProfile = Awaited<ReturnType<OwnProviders['profiles']>>[number];

/**
 * Conversations with the work profiles of the developer's own providers, in one window. A profile starts with its saved
 * mode; another mode chosen in a conversation counts until the window closes.
 */
export function ownModels(context: vscode.ExtensionContext, providers: Pick<OwnProviders, 'changed' | 'profiles' | 'routes'>, service: ProjectSessionService) {
  let reviewEpoch = 0;
  const invalidate = () => { reviewEpoch++; };
  context.subscriptions.push(providers.changed(invalidate), vscode.workspace.onDidChangeWorkspaceFolders(invalidate),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('moesis')) invalidate();
    }));
  const commands = (root: string) => context.workspaceState.get<Record<string, string[]>>(commandsKey)?.[root] ?? [];

  async function recall(root: string, conversation: string) {
    const project = (await service.projects()).find(item => item.root === root);
    if (!project)
      return [];
    const [{ turns }, { sessions }] = await Promise.all([new AgentTurnStore(service.homes().alphanso.path).list(project.identity), service.engineering().sessions.list(project.identity)]);
    const questions = new Map(sessions.flatMap(session => session.investigations.map(item => [item.id, item.question] as const)));
    return turns.filter(turn => turn.conversation === conversation && !['not-sent', 'open', 'unknown'].includes(turn.outcome)).map(turn => ({ asked: questions.get(turn.investigation) ?? '', answered: turn.answer?.text ?? '' })).filter(item => item.asked);
  }

  return {
    changed: providers.changed,
    list: () => providers.profiles().catch(() => [] as OwnProfile[]),
    find: async (id: string) => (await providers.profiles()).find(profile => profile.id === id),
    connect(profile: OwnProfile, root: string, client: {
      name: string;
      version: string
    }): AgentConnection {
      let edited = false;
      const index = async () => {
        const project = (await service.projects()).find(item => item.root === root);
        if (!project)
          throw new Error('This project is not open any more.');
        const fresh = edited;
        edited = false;
        return service.index(project, fresh);
      };
      return connectOwnModel(profile.label, {
        routes: () => providers.routes(profile.id), recall: conversation => recall(root, conversation), modes: ownModes.map(item => item.id),
        mode: profile.mode,
        tools: modelTools(root, index, () => {
          edited = true;
        }),
        reviewEpoch: () => reviewEpoch,
        excerptReviewEnabled: () => vscode.workspace.isTrusted && vscode.workspace.getConfiguration('moesis').get('context.reviewExcerpts', false),
        async reviewExcerpts(preview) {
          const detail = [
            `Original ${preview.originalBytes.toLocaleString()} B · Prepared ${preview.bodyBytes.toLocaleString()} B`,
            'Keep the full history if the question needs more than these records.',
            'Keep', ...preview.kept, 'Omit for this request', ...preview.omitted
          ].join('\n');
          const choice = await vscode.window.showInformationMessage('Review saved project excerpts', { modal: true, detail },
            'Keep full history', 'Use these excerpts');
          if (choice === 'Keep full history') return 'full';
          if (choice !== 'Use these excerpts') return 'cancel';
          const send = await vscode.window.showInformationMessage(`Send the reviewed selection to ${profile.label}?`,
            { modal: true, detail: 'Only this message uses the narrower selection. Your saved history stays intact.' }, 'Send message');
          return send === 'Send message' ? 'excerpts' : 'cancel';
        },
        async attached(path) {
          const file = await projectFile(root, relative(root, path).split(sep).join('/'));
          const text = file && Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.file(file))).toString('utf8');
          return text === undefined || text.includes('\0') ? undefined : text.slice(0, maximumAttached);
        },
        remembered: {
          has: command => commands(root).includes(command),
          add(command) {
            void context.workspaceState.update(commandsKey, { ...context.workspaceState.get<Record<string, string[]>>(commandsKey), [root]: [...new Set([...commands(root), command])].slice(-maximumCommands) });
          }
        }
      }, client);
    },
    /** Commands that the developer always allows in a project. */
    allowed: (root: string): readonly string[] => commands(root),
    async forgetCommand(root: string, command: string): Promise<void> {
      await context.workspaceState.update(commandsKey, { ...context.workspaceState.get<Record<string, string[]>>(commandsKey), [root]: commands(root).filter(item => item !== command) });
    }
  };
}

export type OwnModels = ReturnType<typeof ownModels>;

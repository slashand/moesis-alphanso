import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentToolServer } from '@moesis/moesis/agents';
import * as vscode from 'vscode';
import type { ProjectSessionService, WorkspaceProject } from './project-session-service.js';
import type { ProjectWork } from './project-work.js';

const program = require.resolve('@moesis/workspace/project-tools');
const providerId = 'moesis.projectTools';

/**
 * The read-only project tools as an agent starts them. Moesis hands them to the conversations that it opens, offers them to
 * the editor's own agents, and writes a small program by which an agent outside the editor finds the installed version.
 */
export function agentTools(context: vscode.ExtensionContext, service: ProjectSessionService, work: Pick<ProjectWork, 'changed' | 'discover'>, offered: () => Promise<boolean>) {
  const changed = new vscode.EventEmitter<void>();
  const folder = () => join(service.homes().moesis.path, 'bin');
  const launcherPath = () => join(folder(), 'project-tools.cjs');

  async function readable(root: string): Promise<WorkspaceProject | undefined> {
    const chosen = (await service.projects()).find(item => item.root === root);
    return chosen && vscode.workspace.isTrusted && await work.discover(chosen).then(() => true, () => false) ? chosen : undefined;
  }

  /** The tools of one project. Nothing while that project may not be read. */
  async function server(root: string): Promise<AgentToolServer | undefined> {
    return await readable(root) ? { name: 'moesis', command: process.execPath, args: [program, 'mcp', root, '--home', service.homes().alphanso.path], env: { ELECTRON_RUN_AS_NODE: '1' } } : undefined;
  }

  /** Writes the program for agents outside the editor. An update of Moesis changes its path, so it is written again then. */
  async function launcher(create = true): Promise<string> {
    const path = launcherPath();
    const text = `// Starts the read-only project tools of the installed Moesis version. Moesis writes this file again after an update.\nprocess.argv[1] = ${JSON.stringify(program)};\nrequire('node:module').runMain();\n`;
    const known = await readFile(path, 'utf8').catch(() => undefined);
    if (known !== text && (create || known !== undefined)) {
      await mkdir(folder(), { recursive: true });
      await writeFile(path, text);
    }
    return path;
  }

  void launcher(false).catch(error => console.error('Moesis project tools:', String(error)));
  context.subscriptions.push(changed, work.changed(() => changed.fire()), vscode.workspace.onDidChangeWorkspaceFolders(() => changed.fire()), vscode.lm.registerMcpServerDefinitionProvider(providerId, {
    onDidChangeMcpServerDefinitions: changed.event,
    async provideMcpServerDefinitions() {
      if (!await offered())
        return [];
      const open = await Promise.all((await service.projects()).map(async project => ({ project, tools: await server(project.root) })));
      return open.flatMap(({ project, tools }) => tools
        ? [new vscode.McpStdioServerDefinition(`Moesis: ${project.name}`, tools.command, [...tools.args], { ...tools.env }, String(context.extension.packageJSON.version))] : []);
    }
  }));

  return {
    server,
    refresh: () => changed.fire(),
    /** Settings for an agent that runs outside the editor, in the form that most agents read. */
    async settings({ root }: WorkspaceProject): Promise<string> {
      return JSON.stringify({ mcpServers: { moesis: { command: 'node', args: [await launcher(), 'mcp', root, '--home', service.homes().alphanso.path] } } }, null, 2);
    },
    /** A hook that reports which files an agent outside the editor edited. It sends no text and changes no permission. */
    async hook({ root }: WorkspaceProject): Promise<string> {
      const command = ['node', await launcher(), 'observe', root, '--agent', 'My agent', '--home', service.homes().alphanso.path].map(part => /[\s"]/.test(part) ? `"${part.replaceAll('"', '\\"')}"` : part).join(' ');
      return JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'Edit|MultiEdit|Write|NotebookEdit', hooks: [{ type: 'command', command }] }] } }, null, 2);
    }
  };
}

export type AgentTools = ReturnType<typeof agentTools>;

import { join } from 'node:path';
import { connectAcp } from './agent-acp.js';
import { connectAppServer } from './agent-app-server.js';
import { agentProtocols } from './agent-contract.js';
import type { AgentConnection, AgentDefinition } from './agent-contract.js';
import { findCommand } from './agent-process.js';
import { connectStream } from './agent-stream.js';

export * from './agent-contract.js';
export { findCommand, runProgram } from './agent-process.js';

/**
 * How the coding agents that Moesis knows by name start a session. These are the only names in the product: each one is
 * the command that its own installer provides. Any other agent is added with its command.
 */
export const knownAgents: readonly AgentDefinition[] = [
  { id: 'claude', label: 'Claude Code', protocol: 'stream-json', command: 'claude', args: ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--include-partial-messages', '--verbose', '--permission-prompt-tool', 'stdio'] },
  { id: 'cline', label: 'Cline', protocol: 'acp', command: 'cline', args: ['--acp'] },
  { id: 'codex', label: 'Codex', protocol: 'app-server', command: 'codex', args: ['app-server'] },
  { id: 'qwen', label: 'Qwen Code', protocol: 'acp', command: 'qwen', args: ['--acp'] }
];

/**
 * Where the editor extension of an agent carries the agent's own program. Only the program is started, as its maker ships
 * it. Nothing that such an extension stored is read.
 */
const carriedBy: Readonly<Record<string, {
  extension: string;
  program: string
}>> = {
  claude: { extension: 'anthropic.claude-code', program: 'resources/native-binary/claude' },
  codex: { extension: 'openai.chatgpt', program: `bin/${{ darwin: 'macos', linux: 'linux', win32: 'windows' }[process.platform as string] ?? process.platform}-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}/codex` }
};

const credentialLike = /(?:^|[-_])(?:api[-_]?key|auth|credential|password|secret|token)(?:[-_=]|$)|^(?:sk|ghp|xox[a-z])-/i;
const controls = /[\p{Cc}]/u;

/** Checks an agent that the developer described. A key in its command is refused, because settings are no place for one. */
export function agentIssue(value: Partial<AgentDefinition>): string | undefined {
  const { args, command, label, protocol } = value;
  if (typeof label !== 'string' || !label.trim() || label.length > 60 || controls.test(label))
    return 'Give the agent a name of up to 60 characters.';
  if (typeof command !== 'string' || !command.trim() || command.length > 1000 || controls.test(command))
    return 'Give the command that starts the agent, such as its name or its full path.';
  if (!agentProtocols.some(item => item === protocol))
    return 'Choose how the agent is connected.';
  if (!Array.isArray(args) || args.length > 40 || args.some(item => typeof item !== 'string' || item.length > 1000 || controls.test(item)))
    return 'The options of the command cannot be used. Give each one as plain text.';
  if (args.some(item => credentialLike.test(item)))
    return 'An option looks like a credential. Sign in with the agent itself and leave it out here.';
  return undefined;
}

/**
 * The known agents whose program is on this computer, by its command or inside an installed editor extension. Nothing is
 * started and no setting of an agent is read.
 */
export function installedAgents(environment: NodeJS.ProcessEnv = process.env, extensionFolder: (id: string) => string | undefined = () => undefined): {
  agent: AgentDefinition;
  path: string
}[] {
  return knownAgents.flatMap(agent => {
    const found = findCommand(agent.command, environment);
    if (found)
      return [{ agent, path: found }];
    const carried = carriedBy[agent.id];
    const folder = carried && extensionFolder(carried.extension);
    const path = folder && findCommand(join(folder, `${carried.program}${process.platform === 'win32' ? '.exe' : ''}`), environment);
    return path ? [{ agent: { ...agent, command: path }, path }] : [];
  });
}

/** Starts an agent the way its protocol wants it. The agent keeps its own sign-in, settings and permissions. */
export function connectAgent(definition: AgentDefinition, cwd: string, client: {
  name: string;
  version: string
}, environment?: NodeJS.ProcessEnv): Promise<AgentConnection> {
  switch (definition.protocol) {
    case 'acp':
      return connectAcp(definition, cwd, client, environment);
    case 'app-server':
      return connectAppServer(definition, cwd, client, environment);
    default:
      return connectStream(definition, cwd, environment);
  }
}

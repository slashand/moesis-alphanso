import { wire } from './agent-contract.js';
import type { AgentToolServer } from './agent-contract.js';
import { AgentPeer } from './agent-process.js';
import type { ModelTool } from './model-wire.js';

const maximumTools = 40;
const callMs = 120_000;

/** Tools of a local server that speaks the Model Context Protocol over standard input and output. */
export type ToolServer = {
  readonly tools: readonly ModelTool[];
  call(name: string, input: unknown): Promise<{
    text: string;
    failed: boolean
  }>;
  dispose(): void
};

/**
 * Starts a local tool server and reads what it offers. Only tools that say that they change nothing are taken, because
 * nothing asks the developer before one of them runs.
 */
export async function connectToolServer(server: AgentToolServer, cwd: string, client: {
  name: string;
  version: string
}): Promise<ToolServer> {
  const peer = new AgentPeer(server.command, server.args, cwd, () => undefined, () => Promise.reject(new Error('Not offered')), undefined, server.env);
  try {
    await peer.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: client }, 20_000);
    peer.notify('notifications/initialized', {});
    const listed = wire.list(wire.record(await peer.call('tools/list', {}, 20_000)).tools).map(wire.record);
    const tools = listed.filter(tool => wire.record(tool.annotations).readOnlyHint === true && /^[\w-]{1,64}$/.test(String(tool.name))).slice(0, maximumTools)
      .map((tool): ModelTool => ({ name: String(tool.name), description: wire.text(tool.description) ?? '', parameters: wire.record(tool.inputSchema) }));
    return {
      tools,
      async call(name, input) {
        const result = wire.record(await peer.call('tools/call', { name, arguments: wire.record(input) }, callMs));
        return { failed: result.isError === true, text: wire.list(result.content).map(part => wire.text(wire.record(part).text, 200_000) ?? '').join('\n') };
      },
      dispose: () => peer.dispose()
    };
  } catch (error) {
    peer.dispose();
    throw error;
  }
}

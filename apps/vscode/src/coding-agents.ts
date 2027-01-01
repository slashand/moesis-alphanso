import { randomUUID } from 'node:crypto';
import { AgentFailure, agentIssue, connectAgent, installedAgents, knownAgents } from '@moesis/moesis/agents';
import type { AgentConnection, AgentDefinition, AgentEvent, AgentHandler, AgentMode, AgentProtocol, AgentSession, AgentToolServer } from '@moesis/moesis/agents';
import type { ClientHome } from '@moesis/moesis/client-home';
import * as vscode from 'vscode';
import type { OwnModels } from './own-models.js';

/** An agent that a conversation can use now. `added` means that the developer described it here. */
export type AgentView = {
  id: string;
  label: string;
  added: boolean;
  command: string;
  detail: string
};

/** What is known about an open conversation, for the composer and the page. */
export type ConversationView = {
  agent: string;
  version?: string;
  model?: string;
  mode?: string;
  modes: readonly AgentMode[];
  permission?: string
};

/** An open conversation. Reports of the agent go to the listener of the message that is on its way. */
/** Who answers: a coding agent on this computer, or a work profile of the developer's own provider. */
export type Partner = Pick<AgentDefinition, 'id' | 'label'>;

export type Conversation = {
  readonly agent: Partner;
  readonly session: AgentSession;
  readonly tools: boolean;
  listener?: AgentHandler;
  view(): ConversationView
};

type Open = Conversation & {
  /** Tells whether the same program or profile would be reached now. */
  key: string;
  scope: string;
  root: string;
  profile: string;
  connection: Connected;
  used: number
};

type Connected = {
  link: AgentConnection
};

/** A partner with what tells one program or profile from another, and the way to reach it. */
type Reachable = Partner & {
  key: string;
  connect(): Promise<AgentConnection>
};

const idleMs = 30 * 60_000;

/** The identity by which a conversation names a work profile of the developer's own provider. */
export const ownProfileId = (profile: string) => `saved.${profile}`;

/**
 * The developer's own coding agents: which ones are here, and the conversations that this window keeps open with them.
 * Moesis starts the agent's program and talks to it. It never reads the agent's sign-in, keys or settings, chooses no
 * model and adds nothing to a message.
 */
export function codingAgents(context: vscode.ExtensionContext, home: Pick<ClientHome, 'log' | 'readSettings' | 'updateSettings'>, tools: (root: string) => Promise<AgentToolServer | undefined>, models: OwnModels, scope: () => string) {
  const changed = new vscode.EventEmitter<void>();
  const connections = new Map<string, Promise<Connected>>();
  const conversations = new Map<string, Promise<Open>>();
  /** The conversations of `conversations` that are open already. */
  const status = new Map<string, 'Authentication required' | 'Ready' | 'Unavailable'>();
  const ready = new Map<string, Open>();
  let disposed = false;

  const client = { name: 'moesis', version: String(context.extension.packageJSON.version) };

  async function definitions(current?: Awaited<ReturnType<ClientHome['readSettings']>>): Promise<{
    added: boolean;
    agent: AgentDefinition
  }[]> {
    const { agents } = current ?? await home.readSettings();
    const found = installedAgents(process.env, id => vscode.extensions.getExtension(id)?.extensionPath);
    const own = new Set(agents.map(item => item.id));
    return [...found.filter(item => !own.has(item.agent.id)).map(({ agent }) => ({ added: false, agent })), ...agents.map(agent => ({ added: true, agent }))]
      .sort((left, right) => left.agent.label.localeCompare(right.agent.label));
  }

  async function find(id: string): Promise<AgentDefinition | undefined> {
    return (await definitions()).find(item => item.agent.id === id)?.agent;
  }

  async function reach(id: string, root: string): Promise<Reachable> {
    if (id.startsWith(ownProfileId(''))) {
      const own = await models.find(id.slice(ownProfileId('').length));
      if (!own)
        throw new AgentFailure('missing', 'That profile was removed or turned off. Choose another one.');
      if (!own.available)
        throw new AgentFailure('missing', own.detail);
      return { id, label: own.label, key: JSON.stringify([scope(), id, root, providerRevision, own.mode, own.detail]), connect: async () => models.connect(own, root, client) };
    }
    const agent = await find(id);
    if (!agent)
      throw new AgentFailure('missing', 'That agent is not on this computer any more. Choose another one.');
    return { id, label: agent.label, key: JSON.stringify([scope(), agent.protocol, agent.command, agent.args, root]), connect: () => connectAgent(agent, root, client) };
  }

  function connect({ connect: start, key }: Reachable): Promise<Connected> {
    const known = connections.get(key);
    if (known)
      return known;
    const opening = start().then(link => {
      void link.closed.then(() => {
        if (connections.get(key) === opening)
          connections.delete(key);
        for (const [name, pending] of conversations)
          void pending.then(open => {
            if (open.connection.link === link && conversations.get(name) === pending) {
              conversations.delete(name);
              ready.delete(name);
              changed.fire();
            }
          }, () => undefined);
      });
      if (disposed)
        link.dispose();
      return { link };
    });
    connections.set(key, opening);
    opening.catch(() => {
      if (connections.get(key) === opening)
        connections.delete(key);
    });
    return opening;
  }

  /** Closes conversations that nobody used for a while, and the programs that then hold none. The agent keeps its own history. */
  async function tidy(all = false): Promise<void> {
    const held = new Set<AgentConnection>();
    for (const [key, pending] of conversations) {
      const open = await pending.catch(() => undefined);
      if (open && !all && (open.listener || Date.now() - open.used < idleMs))
        held.add(open.connection.link);
      else if (conversations.get(key) === pending) {
        conversations.delete(key);
        ready.delete(key);
      }
    }
    for (const pending of connections.values()) {
      const { link } = await pending.catch(() => ({ link: undefined }));
      if (link && !held.has(link))
        link.dispose();
    }
  }

  let providerRevision = 0;
  context.subscriptions.push(models.changed(() => {
    providerRevision++;
    // A new connection will use the saved model and mode, not the previous session's override.
    for (const [key, open] of ready)
      if (open.agent.id.startsWith(ownProfileId('')) && !open.listener)
        ready.delete(key);
  }));

  function current(key: string, profile?: string, root?: string): Conversation | undefined {
    const item = ready.get(key);
    return item && vscode.workspace.isTrusted && item.scope === scope() &&
      (!profile || item.profile === profile) && (!root || item.root === root) ? item : undefined;
  }

  const timer = setInterval(() => void tidy(), 5 * 60_000);
  context.subscriptions.push(changed, {
    dispose() {
      disposed = true;
      clearInterval(timer);
      void tidy(true);
    }
  });

  return {
    changed: changed.event,
    /** Saves an agent that the developer described. */
    async add(value: Partial<AgentDefinition>): Promise<string> {
      const issue = agentIssue(value);
      if (issue)
        throw new Error(issue);
      const { args = [], command = '', label = '', protocol } = value;
      const id = value.id && /^[a-z0-9-]{1,40}$/.test(value.id) ? value.id : `own-${randomUUID().slice(0, 8)}`;
      await home.updateSettings(current => {
        const agent: AgentDefinition = { id, label: label.trim(), protocol: protocol as AgentProtocol, command: command.trim(), args: [...args] };
        const position = current.agents.findIndex(item => item.id === id);
        if (position < 0 && current.agents.length >= 20)
          throw new Error('You have 20 agents of your own. Remove one first.');
        current.agents.splice(position < 0 ? current.agents.length : position, position < 0 ? 0 : 1, agent);
      });
      status.delete(id);
      home.log('agent.saved', { protocol });
      changed.fire();
      return id;
    },
    /** The agents that are here now, by name. */
    async list(current?: Awaited<ReturnType<ClientHome['readSettings']>>): Promise<AgentView[]> {
      return (await definitions(current)).map(({ added, agent }) => ({
        id: agent.id, label: agent.label, added, command: agent.command, detail: status.get(agent.id) ?? (added ? 'Configured · Authentication unconfirmed' : 'Installed · Authentication unconfirmed')
      }));
    },
    /** Only a real session outcome changes the discovery label. Never probe credentials or send a test prompt. */
    outcome(id: string, outcome: string) {
      if (outcome === 'completed' || outcome === 'sign-in') {
        status.set(id, outcome === 'completed' ? 'Ready' : 'Authentication required');
        changed.fire();
      }
    },
    find,
    async remove(id: string): Promise<void> {
      await home.updateSettings(current => {
        current.agents = current.agents.filter(item => item.id !== id);
      });
      status.delete(id);
      changed.fire();
    },
    /** Names of the agents that Moesis can find by itself, whether they are here or not. */
    known: () => knownAgents.map(({ command, id, label }) => ({ command, id, label })),
    details: async () => (await home.readSettings()).agents,
    /** Whether new conversations offer the read-only project tools. */
    toolsOffered: async () => (await home.readSettings()).agentTools,
    async offerTools(offer: boolean): Promise<void> {
      await home.updateSettings(current => {
        current.agentTools = offer;
      });
      // A conversation keeps the tools with which it started, so the next message opens it again.
      await tidy(true);
      changed.fire();
    },
    /** What is known about a conversation of this window, without opening one. */
    state: (key: string): ConversationView | undefined => current(key)?.view(),
    current,
    /** Whether an agent can shorten a conversation on request, without starting its program to find out. */
    async makesRoom(id: string): Promise<boolean> {
      const agent = await find(id);
      return agent?.protocol === 'app-server' || agent?.id === 'claude';
    },
    /** Moves a conversation that was opened before the first message to the objective of that message. */
    adopt(from: string, to: string): void {
      const pending = conversations.get(from);
      if (pending && !conversations.has(to)) {
        conversations.delete(from);
        conversations.set(to, pending);
        const open = ready.get(from);
        ready.delete(from);
        if (open)
          ready.set(to, open);
      }
    },
    /** Opens the conversation of `key`, or goes on with it. It starts the agent's program and sends no message. */
    async converse(key: string, agentId: string, root: string, resume: string | undefined, profile = agentId): Promise<Conversation> {
      const boundary = scope();
      const partner = await reach(agentId, root);
      const agent: Partner = { id: partner.id, label: partner.label };
      const pending = conversations.get(key);
      const open = await pending?.catch(() => undefined);
      if (!vscode.workspace.isTrusted || boundary !== scope())
        throw new AgentFailure('failed', 'The workspace or account changed.');
      if (open && open.profile === profile && open.agent.id === agentId && open.key === partner.key) {
        open.used = Date.now();
        return open;
      }
      const opening = (async (): Promise<Open> => {
        const connection = await connect(partner);
        const server = (await home.readSettings()).agentTools ? await tools(root) : undefined;
        const handler: AgentHandler = {
          event(event: AgentEvent) {
            if (event.type === 'mode')
              changed.fire();
            conversation.listener?.event(event);
          },
          drain: () => conversation.listener?.drain?.() ?? Promise.resolve(undefined),
          request: request => conversation.listener?.request(request) ?? Promise.resolve(undefined)
        };
        const conversation: Open = {
          agent, connection, key: partner.key, scope: boundary, root, profile,
          get tools() {
            return this.session?.projectTools ?? Boolean(server);
          }, used: Date.now(), listener: undefined, session: undefined as unknown as AgentSession,
          view() {
            const { mode, model, modes, permission } = this.session;
            return { agent: agent.id, version: connection.link.agent.version, mode, model, modes, permission };
          }
        };
        const session = await connection.link.open({ cwd: root, resume, tools: server ? [server] : [] }, handler);
        return Object.assign(conversation, { session });
      })();
      ready.delete(key);
      conversations.set(key, opening);
      opening.then(conversation => {
        const name = [...conversations].find(([, item]) => item === opening)?.[0];
        if (name)
          ready.set(name, conversation);
        changed.fire();
      }, error => {
        status.set(agentId, error instanceof AgentFailure && error.reason === 'sign-in' ? 'Authentication required' : 'Unavailable');
        changed.fire();
        if (conversations.get(key) === opening)
          conversations.delete(key);
      });
      return opening;
    },
    busy: () => [...ready.values()].some(item => item.listener)
  };
}

export type CodingAgents = ReturnType<typeof codingAgents>;

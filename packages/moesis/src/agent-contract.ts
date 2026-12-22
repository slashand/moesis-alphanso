/**
 * What Moesis and a coding agent say to each other. The agent keeps its own sign-in, model, tools, instructions and
 * permissions. Nothing here carries a key, a model choice or an instruction of Moesis.
 */

/** The way an agent accepts a session from another program. */
export const agentProtocols = ['acp', 'app-server', 'stream-json'] as const;
export type AgentProtocol = typeof agentProtocols[number];

/** One coding agent on this computer, as the developer starts it. */
export type AgentDefinition = {
  id: string;
  label: string;
  protocol: AgentProtocol;
  command: string;
  args: readonly string[]
};

/** A server that the agent may start by itself, offered when a session starts. */
export type AgentToolServer = {
  name: string;
  command: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>
};

/** A permission mode that the agent itself offers. */
export type AgentMode = {
  id: string;
  label: string;
  detail?: string
};

export type AgentToolKind = 'delete' | 'edit' | 'execute' | 'fetch' | 'other' | 'read' | 'search' | 'think';
export type AgentToolState = 'completed' | 'failed' | 'pending' | 'running';

/** One thing the agent reported. Text arrives in pieces. `paths` are as the agent wrote them. */
export type AgentEvent =
  | {
    type: 'mode';
    mode: string
  }
  | {
    type: 'notice';
    text: string
  }
  | {
    type: 'plan';
    steps: readonly {
      text: string;
      state: 'completed' | 'pending' | 'running'
    }[]
  }
  | {
    type: 'text';
    text: string
  }
  | {
    type: 'thought';
    text: string
  }
  | {
    type: 'tool';
    id: string;
    title?: string;
    kind?: AgentToolKind;
    state?: AgentToolState;
    paths?: readonly string[];
    /** What a command printed: all of it so far, or the next piece when `more` is set. */
    output?: string;
    /** A sign of life of a command whose output the agent holds back until the end. */
    quiet?: AgentQuiet;
    more?: true
  }
  | {
    type: 'usage';
    usage: AgentUsage
  };

/** What an agent says about a command that runs while it keeps the output to itself. */
export type AgentQuiet = {
  /** How many lines the command printed so far. */
  lines?: number;
  /** After how long the agent ends the command itself. */
  limitMs?: number;
  /** How long nothing was printed. */
  silentMs?: number
};

/** Figures the agent reported itself. A missing figure stays missing. */
export type AgentUsage = {
  cachedTokens?: number;
  contextLimit?: number;
  contextTokens?: number;
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number
};

export type AgentChoice = {
  id: string;
  label: string;
  effect: 'allow' | 'allow-always' | 'deny' | 'other'
};

export type AgentQuestion = {
  id: string;
  title: string;
  text: string;
  options: readonly {
    label: string;
    detail?: string
  }[];
  /** The agent accepts a text that is none of the options. */
  free: boolean;
  secret: boolean
};

/** Something the agent waits for. The choices are the agent's own, with its own words where it sends them. */
export type AgentRequest = {
  id: string;
  kind: 'permission' | 'question';
  title: string;
  detail?: string;
  paths: readonly string[];
  choices: readonly AgentChoice[];
  questions: readonly AgentQuestion[]
};

/** The developer's reply. Without one the request is cancelled in the agent's own terms. */
export type AgentReply = {
  choice?: string;
  answers?: Readonly<Record<string, readonly string[]>>
};

export type AgentHandler = {
  event(event: AgentEvent): void;
  request(request: AgentRequest): Promise<AgentReply | undefined>
};

/** A file or folder that the developer attached. The agent decides whether to read it. */
export type AgentReference = {
  name: string;
  path: string
};

export type AgentMessage = {
  /** Exactly what the developer wrote. */
  text: string;
  /** Notes that the developer chose to send along, such as the handoff of another agent. Each is its own part of the message. */
  notes: readonly {
    name: string;
    text: string
  }[];
  references: readonly AgentReference[]
};

/**
 * How a turn ended. `unknown` means that the message was handed over and no end was reported. It is never sent again by
 * itself.
 */
export type AgentEnd = {
  outcome: 'completed' | 'failed' | 'limit' | 'refused' | 'sign-in' | 'stopped' | 'unknown';
  detail?: string;
  usage?: AgentUsage
};

export type AgentSessionOptions = {
  cwd: string;
  /** The agent's own identity of a conversation that goes on. */
  resume?: string;
  tools: readonly AgentToolServer[]
};

export type AgentSession = {
  /** The agent's own identity of this conversation. */
  readonly id: string;
  /** False when a conversation was asked for and the agent could not go on with it, so this is a new one. */
  readonly continued: boolean;
  /** The model that the agent says it uses. Moesis does not choose it. */
  readonly model?: string;
  /** How the agent itself describes its permissions, when it offers no modes. */
  readonly permission?: string;
  readonly modes: readonly AgentMode[];
  readonly mode?: string;
  /** Sends one message once. `sent` is called when it has left for the agent. */
  send(message: AgentMessage, sent: () => void): Promise<AgentEnd>;
  setMode(id: string): Promise<void>;
  stop(): Promise<void>
};

export type AgentConnection = {
  readonly agent: {
    name: string;
    version?: string
  };
  /** Resolves when the agent's process ended. */
  readonly closed: Promise<string | undefined>;
  open(options: AgentSessionOptions, handler: AgentHandler): Promise<AgentSession>;
  dispose(): void
};

/** A reason that is written for the developer. Nothing was sent. */
export class AgentFailure extends Error {
  public constructor(public readonly reason: 'failed' | 'incompatible' | 'missing' | 'provider' | 'sign-in', message: string) {
    super(message);
  }
}

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown, limit = 4000): string | undefined => typeof value === 'string' && value.trim() ? value.slice(0, limit) : undefined;
/** The end of a text, for what a program printed. */
const tail = (value: unknown, limit = 20_000): string | undefined => typeof value === 'string' && value.trim() ? value.slice(-limit) : undefined;
const count = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

/** Reads values of a message whose shape nobody guarantees. */
export const wire = { count, list, record, tail, text };

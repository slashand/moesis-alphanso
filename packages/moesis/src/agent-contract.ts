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
export type AgentToolState = 'completed' | 'denied' | 'failed' | 'pending' | 'running' | 'stopped';

/** One thing the agent reported. Text arrives in pieces. `paths` are as the agent wrote them. */
export type AgentEvent =
  | { type: 'signal'; kind: 'preparing' | 'heartbeat' | 'summary'; source: string; text?: string }
  | {
    /** Provider lifecycle, distinct from tool steps and external agent events. */
    type: 'exchange';
    phase: 'attempt' | 'response' | 'start';
    offered?: readonly string[]
  }
  | {
    type: 'mode';
    mode: string
  }
  | {
    type: 'notice';
    contextLost?: true;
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
    /** Verified tool identifier, independent of the display title. */
    tool?: string;
    reused?: true;
    title?: string;
    kind?: AgentToolKind;
    state?: AgentToolState;
    paths?: readonly string[];
    /** Display channels supplied by this operation, never permission to execute the input. */
    error?: string;
    summary?: string;
    truncated?: boolean;
    inputRef?: string;
    retry?: boolean;
    poll?: boolean;
    command?: string;
    /** What a command printed: all of it so far, or the next piece when `more` is set. */
    output?: string;
    /** Exit status supplied by the transport. Absence does not mean success. */
    exitCode?: number;
    /** A bounded before and after comparison from a structured edit. Subject to the same disclosure checks as output. */
    diff?: string;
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
  /** Serialized direct exchanges. Installed agents own their provider requests. */
  contextRequests?: readonly import('@moesis/alphanso/project-workspace').ContextReceipt[];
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
  /** What a lasting permission would cover, in one sentence. */
  note?: string;
  effect: 'allow' | 'allow-always' | 'deny' | 'other'
};

export type AgentQuestion = {
  id: string;
  /** More than one of the listed options may be selected. */
  multiple?: boolean;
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
  /** Pull one explicitly armed message at an existing input boundary, never a permission reply. */
  drain?(): Promise<{ text: string; confirm(): Promise<void> } | undefined>;
  event(event: AgentEvent): void;
  request(request: AgentRequest): Promise<AgentReply | undefined>
};

/** A file or folder that the developer attached. The agent decides whether to read it. */
export type AgentReference = {
  name: string;
  path: string
};

export type AgentMessage = {
  /** Host-only checks for a narrowly verifiable local repair. Never part of the provider's input. */
  objective?: {
    unavailable(input: unknown): boolean;
    permits(paths: readonly string[], replacement?: { before: string; after: string }): Promise<boolean>;
    verify(): Promise<string | undefined>
  };
  /** Revalidate host consent after asynchronous route and attachment preparation. */
  active?(): boolean;
  /** Reuse the matching context retained by this live session. */
  reuseContext?: true;
  /** The host has disabled automatic brief selection. Manual inputs remain authorized separately. */
  contextOff?: boolean;
  /** Re-read the selected recipient and rights after an optional host review. */
  reviewActive?(): Promise<boolean>;
  /** Exactly what the developer wrote. */
  text: string;
  /** Notes that the developer chose to send along, such as the handoff of another agent. Each is its own part of the message. */
  notes: readonly {
    context?: true;
    name: string;
    text: string;
    /** From a file that the developer added to this one message. It is never sent to a fallback or with a later message. */
    added?: true
  }[];
  /**
   * Pictures that the developer added to this one message, as PNG in base64. Only a session that says it takes
   * pictures gets any. They go to the chosen recipient alone and are never sent again by themselves.
   */
  pictures?: readonly string[];
  references: readonly AgentReference[]
};

/**
 * How a turn ended. `unknown` means that the message was handed over and no end was reported. It is never sent again by
 * itself.
 */
export type AgentEnd = {
  /** A host-verified result produced without another inference. */
  conclusion?: string;
  outcome: 'completed' | 'failed' | 'limit' | 'refused' | 'sign-in' | 'stopped' | 'unknown';
  detail?: string;
  usage?: AgentUsage
};

/** A context window that the agent itself offers for the same conversation, in its own words. */
export type AgentWindow = {
  id: string;
  label: string;
  detail?: string;
  tokens: number
};

export type AgentSessionOptions = {
  cwd: string;
  /** The agent's own identity of a conversation that goes on. */
  resume?: string;
  tools: readonly AgentToolServer[]
};

export type AgentSession = {
  /** The current transport can request a follow-up during an existing turn. */
  readonly inputWindow?: 'direct' | 'pull';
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
  /** Windows whose size the agent states itself. Absent when it names none, which says nothing about its largest one. */
  readonly windows?: readonly AgentWindow[];
  /** The window that was chosen here for this conversation. */
  readonly window?: string;
  /** True when a picture can go inside a message of this session. Otherwise the host saves it as a file for the agent. */
  readonly pictures?: boolean;
  /** Known project tool availability, when the adapter can verify registration. */
  readonly projectTools?: boolean;
  /** False for a model that cannot open a file of this computer by its path, such as one reached over an API. */
  readonly readsFiles?: boolean;
  /** Stateless HTTP adapters must include retained information in each serialized conversation. */
  retainsContext?(text: string): boolean;
  /** Sends one message once. `sent` is called when it has left for the agent. */
  send(message: AgentMessage, sent: () => void): Promise<AgentEnd>;
  setMode(id: string): Promise<void>;
  setWindow?(id: string): Promise<void>;
  /**
   * The agent shortens its memory of this same conversation, so more fits into it. Absent when it offers no such request.
   * The usage at the end holds the new size of the context only when the agent stated it.
   */
  compact?(): Promise<AgentEnd>;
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

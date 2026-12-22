import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, extname, isAbsolute, join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { AgentFailure } from './agent-contract.js';

const maximumLine = 32 * 1024 * 1024;
const maximumNoise = 4000;
const closeGraceMs = 1500;

/** What an editor's own process carries and a program that the developer starts does not. */
const editorOnly = /^(?:ELECTRON_|VSCODE_|CHROME_DESKTOP$|NODE_OPTIONS$|NODE_CHANNEL_FD$)/i;

const usable = (path: string): boolean => {
  try {
    accessSync(path, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** The program behind a command, from PATH or an absolute path. It is only looked up, never started. */
export function findCommand(command: string, environment: NodeJS.ProcessEnv = process.env): string | undefined {
  const extensions = process.platform === 'win32' ? extname(command) ? [''] : ['.exe', '.cmd', '.bat'] : [''];
  const variable = Object.keys(environment).find(name => name.toUpperCase() === 'PATH');
  const folders = isAbsolute(command) ? [''] : /[\\/]/.test(command) ? [] : (variable ? environment[variable] ?? '' : '').split(delimiter).filter(Boolean);
  for (const folder of folders)
    for (const extension of extensions) {
      const path = folder ? join(folder.replace(/^"|"$/g, ''), command + extension) : command + extension;
      if (usable(path))
        return path;
    }
  return undefined;
}

function start(path: string, args: readonly string[], cwd: string, environment: NodeJS.ProcessEnv, own: Readonly<Record<string, string>>): ChildProcess {
  const env = { ...Object.fromEntries(Object.entries(environment).filter(([name]) => !editorOnly.test(name))), ...own };
  if (process.platform !== 'win32' || !/\.(?:bat|cmd)$/i.test(path))
    return spawn(path, [...args], { cwd, env, stdio: 'pipe', windowsHide: true, detached: process.platform !== 'win32' });
  // A command file runs through the command interpreter, which would read these characters as its own.
  if ([path, ...args].some(value => /["%\r\n\0]/.test(value)))
    throw new AgentFailure('failed', 'The command of this agent holds a character that Windows cannot pass on. Remove quotes, percent signs and line breaks.');
  return spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"${[path, ...args].map(value => `"${value}"`).join(' ')}"`],
    { cwd, env, stdio: 'pipe', windowsHide: true, windowsVerbatimArguments: true });
}

/** Ends a process that was started here and the ones that it started. */
function endTree(child: ChildProcess): void {
  if (!child.pid)
    return;
  if (process.platform === 'win32')
    spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill());
  else
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      child.kill();
    }
}

/**
 * Runs one program to its end, without a shell that could read its arguments differently. `exit` is null when it was
 * stopped, ran out of time, or never started.
 */
export function runProgram(command: string, args: readonly string[], cwd: string, signal: AbortSignal, timeoutMs: number, maximumOutput = 2 * 1024 * 1024): Promise<{
  exit: number | null;
  output: string;
  timedOut: boolean
}> {
  const path = findCommand(command);
  if (!path)
    throw new Error(`${command} was not found on this computer.`);
  return new Promise((resolve, reject) => {
    const child = start(path, args, cwd, process.env, {});
    let output = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      endTree(child);
    }, timeoutMs);
    const stop = () => endTree(child);
    signal.addEventListener('abort', stop, { once: true });
    const collect = (decoder: StringDecoder) => (chunk: Buffer) => {
      output = (output + decoder.write(chunk)).slice(-maximumOutput);
    };
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    };
    child.stdout!.on('data', collect(new StringDecoder('utf8')));
    child.stderr!.on('data', collect(new StringDecoder('utf8')));
    child.stdin!.on('error', () => undefined);
    child.stdin!.end();
    child.once('error', error => {
      done();
      reject(error);
    });
    child.once('close', exit => {
      done();
      resolve({ exit: timedOut || signal.aborted ? null : exit, output, timedOut });
    });
  });
}

/** One agent process that exchanges one JSON value per line. Lines that are no JSON are kept only to explain a failure. */
export class AgentProcess {
  private buffer = '';
  private readonly decoder = new StringDecoder('utf8');
  private ended = false;
  private noise = '';
  private readonly process: ChildProcess;

  private read(chunk: Buffer, receive: (message: Record<string, unknown>) => void): void {
    this.buffer += this.decoder.write(chunk);
    if (this.buffer.length > maximumLine) {
      this.buffer = '';
      this.remember('The agent sent a message that is too large.');
      this.dispose();
      return;
    }
    let end: number;
    while ((end = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, end).trim();
      this.buffer = this.buffer.slice(end + 1);
      if (!line)
        continue;
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        this.remember(line);
        continue;
      }
      if (message && typeof message === 'object' && !Array.isArray(message))
        receive(message as Record<string, unknown>);
    }
  }

  private remember(value: string): void {
    this.noise = `${this.noise}${value}\n`.slice(-maximumNoise);
  }

  public constructor(command: string, args: readonly string[], cwd: string, receive: (message: Record<string, unknown>) => void, environment: NodeJS.ProcessEnv = process.env, own: Readonly<Record<string, string>> = {}) {
    const path = findCommand(command, environment);
    if (!path)
      throw new AgentFailure('missing', `${command} was not found on this computer. Install the agent, or give its full path.`);
    this.process = start(path, args, cwd, environment, own);
    this.closed = new Promise(resolve => {
      const finish = (detail?: string) => {
        this.ended = true;
        resolve(detail ?? (this.noise.trim() || undefined));
      };
      this.process.once('error', error => finish(error.message));
      this.process.once('close', () => finish());
    });
    this.process.stdout!.on('data', (chunk: Buffer) => this.read(chunk, receive));
    this.process.stderr!.on('data', (chunk: Buffer) => this.remember(String(chunk)));
    // A process that ended while a line was written is reported by its end, not by the pipe.
    this.process.stdin!.on('error', () => undefined);
  }

  /** Resolves with what the process said last when it ends. */
  public readonly closed: Promise<string | undefined>;

  /** Ends this process and the ones it started. Nothing else on this computer is touched. */
  public dispose(): void {
    if (this.ended)
      return;
    this.process.stdin!.end();
    const timer = setTimeout(() => {
      if (!this.ended)
        endTree(this.process);
    }, closeGraceMs);
    timer.unref();
    void this.closed.then(() => clearTimeout(timer));
  }

  /** Hands one message to the operating system. False when the process is gone, so nothing left. */
  public write(message: unknown): boolean {
    return !this.ended && !this.process.stdin!.destroyed && this.process.stdin!.writable && (this.process.stdin!.write(`${JSON.stringify(message)}\n`), true);
  }
}

/** An error that the agent itself returned for one request. */
export class AgentRefusal extends Error {
  public constructor(message: string, public readonly code?: number, public readonly data?: unknown) {
    super(message);
  }
}

type Waiting = {
  resolve(value: unknown): void;
  reject(error: Error): void
};

/** JSON-RPC in both directions over an agent process. */
export class AgentPeer {
  private readonly process: AgentProcess;
  private sequence = 0;
  private readonly waiting = new Map<number, Waiting>();

  private receive(message: Record<string, unknown>, notify: (method: string, params: unknown) => void, answer: (method: string, params: unknown, id: string) => Promise<unknown>): void {
    const { id, method } = message;
    if (typeof method === 'string' && (typeof id === 'number' || typeof id === 'string')) {
      const reply = (body: object) => this.process.write({ jsonrpc: '2.0', id, ...body });
      answer(method, message.params, String(id)).then(result => reply({ result }),
        (error: unknown) => reply({ error: { code: error instanceof AgentRefusal && error.code ? error.code : -32603, message: 'This client cannot answer that request.' } }));
      return;
    }
    if (typeof method === 'string') {
      notify(method, message.params);
      return;
    }
    const waiting = this.waiting.get(Number(id));
    if (!waiting)
      return;
    this.waiting.delete(Number(id));
    if (message.error && typeof message.error === 'object') {
      const error = message.error as {
        code?: unknown;
        data?: unknown;
        message?: unknown
      };
      waiting.reject(new AgentRefusal(String(error.message ?? 'The agent refused the request.'), typeof error.code === 'number' ? error.code : undefined, error.data));
    } else
      waiting.resolve(message.result);
  }

  public constructor(command: string, args: readonly string[], cwd: string, notify: (method: string, params: unknown) => void,
    answer: (method: string, params: unknown, id: string) => Promise<unknown>, environment?: NodeJS.ProcessEnv, own?: Readonly<Record<string, string>>) {
    this.process = new AgentProcess(command, args, cwd, message => this.receive(message, notify, answer), environment, own);
    this.closed = this.process.closed;
    void this.closed.then(() => {
      for (const { reject } of this.waiting.values())
        reject(new AgentClosed());
      this.waiting.clear();
    });
  }

  public readonly closed: Promise<string | undefined>;

  public call(method: string, params: unknown, timeoutMs?: number): Promise<unknown> {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs ? setTimeout(() => {
        this.waiting.delete(id);
        reject(new AgentFailure('failed', 'The agent did not answer in time.'));
      }, timeoutMs) : undefined;
      const settle = <Value>(next: (value: Value) => void) => (value: Value) => {
        clearTimeout(timer);
        next(value);
      };
      this.waiting.set(id, { resolve: settle(resolve), reject: settle(reject) });
      if (!this.process.write({ jsonrpc: '2.0', id, method, params })) {
        this.waiting.delete(id);
        settle(reject)(new AgentFailure('failed', 'The agent is not running any more.'));
      }
    });
  }

  public dispose(): void {
    this.process.dispose();
  }

  public notify(method: string, params: unknown): void {
    this.process.write({ jsonrpc: '2.0', method, params });
  }
}

/** The process ended while a request was open, so nobody knows what became of it. */
export class AgentClosed extends Error {
  public constructor() {
    super('The agent stopped before it answered.');
  }
}

/** Sends the first request of a protocol. An agent that ends instead is explained by its own last words. */
export async function greet(peer: AgentPeer, label: string, params: unknown): Promise<unknown> {
  try {
    return await peer.call('initialize', params, 60_000);
  } catch (error) {
    if (!(error instanceof AgentClosed))
      throw error;
    const detail = await peer.closed;
    throw new AgentFailure('failed', `${label} ended while it started.${detail ? ` It said: ${detail.slice(-400)}` : ''}`);
  }
}

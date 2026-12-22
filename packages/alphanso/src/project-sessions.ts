import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { processAlive, processInstance, withFileLock, writeJsonAtomic } from './locked-file.js';
import { changeCriteria } from './objective-criteria.js';
import type { CriterionInput, ObjectiveCriterion } from './objective-criteria.js';
import { projectCheckInputs } from './project-checks.js';
import type { ProjectCheckPlan, ProjectCheckRecipe } from './project-checks.js';
import type { ProjectIndex, ProjectInvestigation } from './project-intelligence.js';

/** Where a home directory came from, so hosts can display the effective location. */
export type ProjectHome = Readonly<{
  path: string;
  source: 'default' | 'environment' | 'setting'
}>;

/** Canonical identity of a local project: its resolved root, case-folded on Windows. Never a manifest. */
export type ProjectReference = Readonly<{
  identity: string;
  root: string;
  name: string
}>;

export type ProjectEvidenceOutcome = 'failed' | 'passed' | 'running' | 'unknown';

/** One approved execution with its exact command, inputs, outcome and retained output. */
export type ProjectEvidence = Readonly<{
  id: string;
  check: ProjectCheckRecipe;
  command: Readonly<{
    executable: string;
    executableSha256: string;
    args: readonly string[];
    cwd: string;
    environment: string
  }>;
  inputs: Readonly<{
    identity: string;
    /** Optional verified runtime and dependency inputs. Older evidence remains unverified for handoffs. */
    handoff?: HandoffInputs;
    files: number;
    reference: string
  }>;
  approvedUtc: string;
  startedUtc: string;
  finishedUtc?: string;
  durationMs?: number;
  outcome: ProjectEvidenceOutcome;
  exitCode?: number | null;
  signal?: string | null;
  output: Readonly<{
    reference: string;
    sha256?: string;
    bytes?: number;
    truncated?: boolean
  }>;
  inputsChangedDuringRun?: boolean;
  /** The named runtime that ran it, when the developer chose one. */
  environment?: Readonly<{
    id: string;
    name: string
  }>;
  /** Runs approved together for one revision in several environments share this identity. Each keeps its own outcome. */
  batch?: string;
  note?: string;
}>;

/** One deterministic investigation of an objective over a project index. Model requests are always zero. */
/** The composer selection captured with an investigation. */
export type ProjectSessionStrategy = Readonly<{
  profileId: string;
  profileLabel: string;
  permission: 'ask' | 'read-only';
}>;

export type ProjectSessionInvestigation = Readonly<{
  id: string;
  question: string;
  observedUtc: string;
  indexIdentity: string;
  report: ProjectInvestigation;
  plan: readonly string[];
  checks: ProjectCheckPlan;
  modelRequests: 0;
  /** The working profile and permission the developer had selected. Recorded for continuity; it grants nothing. */
  strategy?: ProjectSessionStrategy;
  /** The file that anchors the dependency walk: one the developer chose, or the only one the question is about. */
  focus?: string;
  /** True when the same request was only looked at again over newer files, so it is no message of its own. */
  renewed?: true;
}>;

/** A durable objective session. Findings and evidence are appended, never rewritten into a different project. */
export type ProjectSession = Readonly<{
  format: 'alphanso.project-session';
  version: 1;
  revision: number;
  id: string;
  project: ProjectReference;
  objective: string;
  createdUtc: string;
  updatedUtc: string;
  decisions?: readonly Readonly<{ id: string; at: string; scope: 'objective' | 'project'; text: string; watch?: string }>[];
  /** What must hold for the objective to be reached. */
  criteria?: readonly ObjectiveCriterion[];
  investigations: readonly ProjectSessionInvestigation[];
  evidence: readonly ProjectEvidence[];
}>;

/** Whether retained evidence still applies to the current saved inputs. */
export type ProjectEvidenceState = Readonly<{
  state: 'current' | 'stale' | 'unavailable';
  changed: readonly string[]
}>;

const outcomeWeight: Record<ProjectEvidenceOutcome, number> = { passed: 0, unknown: 1, failed: 2, running: 3 };

/**
 * The run that decides a check now: its latest run or, when that ran in several environments together, the least
 * favourable of them. One passing environment never hides another that failed or has no outcome.
 */
export function decidingRun<Run extends ProjectEvidence>(runs: readonly Run[], checkId: string): Run | undefined {
  const latest = runs.filter(run => run.check.id === checkId).at(-1);
  return latest?.batch === undefined ? latest : runs.filter(run => run.check.id === checkId && run.batch === latest.batch)
    .reduce((worst, run) => outcomeWeight[run.outcome] > outcomeWeight[worst.outcome] ? run : worst);
}

const maximumOutputBytes = 4 * 1024 * 1024;
const removedEnvironment = /(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|CREDENTIAL|PRIVATE|^AUTH)|^(?:NODE_OPTIONS|ELECTRON_[A-Z_]+|VSCODE_[A-Z_]+)$/i;
const environmentPolicy = 'Inherited host environment without credential-like variables, NODE_OPTIONS, ELECTRON_* or VSCODE_*. No shell.';
const instance = processInstance;

function now(): string {
  return new Date().toISOString();
}

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

async function fileSha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path))
    hash.update(chunk as Buffer);
  return hash.digest('hex');
}

function decodeSession(value: unknown, identity: string): ProjectSession {
  const session = value as ProjectSession;
  if (!session || session.format !== 'alphanso.project-session' || session.version !== 1 || typeof session.id !== 'string' ||
    session.project?.identity !== identity || !Number.isSafeInteger(session.revision) || !Array.isArray(session.investigations) || !Array.isArray(session.evidence))
    throw new Error('The saved session has an unsupported format or belongs to a different project.');
  return session;
}

/** Resolve a product home: an explicit setting, then an environment override, then the user's home directory. */
export function resolveProjectHome(directory: '.alphanso' | '.moesis', setting?: string, environment: NodeJS.ProcessEnv = process.env): ProjectHome {
  const variable = directory === '.alphanso' ? environment.ALPHANSO_HOME : environment.MOESIS_HOME;
  if (setting?.trim()) {
    if (!isAbsolute(setting.trim()))
      throw new Error('A storage location override must be an absolute path.');
    return { path: resolve(setting.trim()), source: 'setting' };
  }
  if (variable?.trim() && isAbsolute(variable.trim()))
    return { path: resolve(variable.trim()), source: 'environment' };
  return { path: join(homedir(), directory), source: 'default' };
}

/** Derive the canonical identity of a local project root from its resolved path. */
export async function projectReference(root: string, name?: string): Promise<ProjectReference> {
  const canonical = await realpath(root);
  const normalized = (process.platform === 'win32' ? canonical.toLowerCase() : canonical).replaceAll('\\', '/');
  return { identity: sha256('local-folder\n' + normalized), root: canonical, name: name ?? canonical.split(/[\\/]/).filter(Boolean).at(-1) ?? canonical };
}

/** Local verification inputs, with no raw environment values or execution authority. */
export type HandoffInputs = {
  sources: string;
  dependencies: string;
  configuration: string;
  environment: string;
  runtime: string;
  ciCommit?: string
};

/** Compare independent, complete inputs. Only a CI result for this exact revision can carry over. */
export function compareHandoffInputs(saved?: HandoffInputs, current?: HandoffInputs, revision?: string, dirty = false) {
  if (!saved || !current || dirty || (saved.ciCommit !== undefined && (!revision || !saved.ciCommit)))
    return 'unverified';
  const fields = ['sources', 'dependencies', 'configuration', 'environment', 'runtime'] as const;
  if (fields.some(key => !saved[key] || !current[key]))
    return 'unverified';
  return fields.some(key => current[key] !== saved[key]) || saved.ciCommit && saved.ciCommit !== revision ? 'stale' : 'current';
}

function checkEnvironment() {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !removedEnvironment.test(name)));
}

function handoffInputs(index: ProjectIndex, check: ProjectCheckRecipe, runtime: string, environment: NodeJS.ProcessEnv): HandoffInputs | undefined {
  const inputs = projectCheckInputs(index, check);
  if (index.partial || !Object.keys(inputs.files).length || Object.values(inputs.files).some(value => !value))
    return;
  const dependencies: string[][] = [];
  const configuration: string[][] = [];
  for (const path of [...index.paths].sort()) {
    if (!/(^|\/)(package\.json|[^/]*lock(?:\.json|\.yaml)?|[^/]*config(?:\.[^/]+)?)$/.test(path))
      continue;
    const source = index.sources.get(path);
    if (!source)
      return;
    if (/(^|\/)package\.json$/.test(path)) {
      try {
        const manifest = JSON.parse(source.text);
        // A lock file cannot prove the installed dependency tree.
        if (['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies'].some(key => Object.keys(manifest[key] ?? {}).length))
          return;
      } catch {
        return;
      }
    }
    (path.includes('lock') || path.endsWith('package.json') ? dependencies : configuration).push([path, source.sha256]);
  }
  return { sources: inputs.identity, runtime, dependencies: sha256(JSON.stringify(dependencies)),
    configuration: sha256(JSON.stringify([check.id, check.cwd, check.args, configuration])),
    environment: sha256(JSON.stringify(Object.entries(environment).sort(([a], [b]) => a.localeCompare(b)))) };
}

/** Recheck a host-selected local runtime once for a handoff. No check or provider is run. */
export async function handoffApplicability(index: ProjectIndex, records: readonly ProjectEvidence[], node?: string) {
  const runtime = node && await fileSha256(node).catch(() => undefined);
  const environment = checkEnvironment();
  return new Map(records.map(record => {
    const current = runtime && !record.environment ? handoffInputs(index, record.check, runtime, environment) : undefined;
    const result = record.inputsChangedDuringRun || record.outcome !== 'passed' ? 'unverified' : compareHandoffInputs(record.inputs.handoff, current);
    return [record.id, result] as const;
  }));
}

/** Compare retained evidence with the current saved inputs and name the files that changed. */
export async function projectEvidenceState(evidence: ProjectEvidence, index: ProjectIndex | undefined): Promise<ProjectEvidenceState> {
  if (!index || evidence.outcome === 'running')
    return { state: 'unavailable', changed: [] };
  const current = projectCheckInputs(index, evidence.check);
  if (current.identity === evidence.inputs.identity && !evidence.inputsChangedDuringRun)
    return { state: 'current', changed: [] };
  let recorded: Record<string, string | null> = {};
  try {
    recorded = JSON.parse(await readFile(evidence.inputs.reference, 'utf8')).files ?? {};
  } catch {
    return { state: 'stale', changed: [] };
  }
  const changed = new Set<string>();
  for (const [path, hash] of Object.entries(current.files))
    if (recorded[path] !== hash)
      changed.add(path);
  for (const path of Object.keys(recorded))
    if (!(path in current.files))
      changed.add(path);
  return { state: 'stale', changed: [...changed].sort().slice(0, 20) };
}

/**
 * File-backed project sessions under `<home>/projects/<identity>/`. Writes are atomic renames under a per-session lock file.
 * A lock is never removed from another live process.
 */
export class ProjectSessionStore {
  private readonly queue = new Map<string, Promise<unknown>>();

  public constructor(public readonly home: string) { }

  private serial<Result>(key: string, operation: () => Promise<Result>): Promise<Result> {
    const next = (this.queue.get(key) ?? Promise.resolve()).then(operation, operation);
    this.queue.set(key, next.catch(() => undefined));
    return next;
  }

  /** Directory holding one project's sessions, evidence and journal. */
  public directory(identity: string): string {
    if (!/^[a-f0-9]{64}$/.test(identity))
      throw new Error('A canonical project identity is required.');
    return join(this.home, 'projects', identity);
  }

  public sessionPath(identity: string, id: string): string {
    if (!/^[a-f0-9-]{36}$/.test(id))
      throw new Error('A session identity is required.');
    return join(this.directory(identity), 'sessions', id + '.json');
  }

  /** Append an investigation to a session, creating the session on first write. */
  public async appendInvestigation(project: ProjectReference, sessionId: string | undefined, objective: string,
    investigation: Omit<ProjectSessionInvestigation, 'id' | 'modelRequests' | 'observedUtc'>): Promise<ProjectSession> {
    const id = sessionId ?? randomUUID();
    const entry: ProjectSessionInvestigation = { ...investigation, id: randomUUID(), observedUtc: now(), modelRequests: 0 };
    return this.update(project, id, current => current ? { ...current, investigations: [...current.investigations, entry] } : {
      format: 'alphanso.project-session', version: 1, revision: 0, id, project, objective: objective.slice(0, 300),
      createdUtc: entry.observedUtc, updatedUtc: entry.observedUtc, investigations: [entry], evidence: []
    });
  }

  /** Keep human decisions in their original objective. A correction replaces the old text under its revision lock. */
  public decide(project: ProjectReference, sessionId: string, revision: number, input: {
    id?: string; text: string; watch?: string; scope: 'objective' | 'project'
  }): Promise<ProjectSession> {
    return this.update(project, sessionId, current => {
      if (!current || current.revision !== revision)
        throw new Error('This objective changed. Review its latest decisions and try again.');
      const text = input.text.trim();
      const watch = input.watch?.trim() || undefined;
      if (watch && (watch.length < 3 || watch.length > 100 || /[\r\n]/.test(watch)))
        throw new Error('Use one literal of 3 to 100 characters to flag an occurrence.');
      const decisions = current.decisions ?? [];
      if (text.length > 500 || !input.id && !text || !['project', 'objective'].includes(input.scope))
        throw new Error('Enter a decision of 1 to 500 characters.');
      if (input.id && !decisions.some(note => note.id === input.id && note.scope === input.scope))
        throw new Error('That decision is no longer available.');
      const next = decisions.filter(note => note.id !== input.id);
      if (text && next.some(note => note.text === text && note.scope === input.scope && note.watch === watch))
        throw new Error('That decision is already saved.');
      if (text && next.length >= 32)
        throw new Error('This objective holds 32 decisions. Update an existing decision.');
      if (text)
        next.push({ id: input.id || randomUUID(), at: now(), scope: input.scope, text, watch });
      return { ...current, decisions: next };
    });
  }

  /** Add, word, judge or remove one requirement of an objective. `index` identifies the saved project that was judged. */
  public require(project: ProjectReference, sessionId: string, input: CriterionInput, index: string): Promise<ProjectSession> {
    return this.update(project, sessionId, current => current && { ...current, criteria: changeCriteria(current.criteria ?? [], input, index, now(), randomUUID()) });
  }

  /** Execute one approved recipe and retain its command, input identity, output and outcome on the session. */
  public async execute(project: ProjectReference, sessionId: string, check: ProjectCheckRecipe, options: {
    node: string;
    index: ProjectIndex;
    approvedUtc: string;
    observe(): Promise<ProjectIndex>;
    timeoutMs?: number;
    started?(evidence: ProjectEvidence): void;
    environment?: ProjectEvidence['environment'];
    batch?: string;
  }): Promise<ProjectEvidence> {
    const session = await this.read(project.identity, sessionId);
    const planned = session.investigations.at(-1)?.checks.recipes.some(item => item.id === check.id);
    if (!planned)
      throw new Error('This check is not part of the current investigation plan. Investigate again before running it.');
    // Runs of one approved batch overlap on purpose; any other running check is waited for.
    if (session.evidence.some(item => item.outcome === 'running' && (options.batch === undefined || item.batch !== options.batch)))
      throw new Error('A check is already running for this objective.');
    const executable = await realpath(options.node);
    const executableSha256 = await fileSha256(executable);
    const cwd = resolve(project.root, check.cwd);
    if (cwd !== project.root && !cwd.startsWith(project.root + (process.platform === 'win32' ? '\\' : '/')))
      throw new Error('The check directory is outside the project.');
    const inputs = projectCheckInputs(options.index, check);
    const id = randomUUID();
    const directory = join(this.directory(project.identity), 'evidence', id);
    await mkdir(directory, { recursive: true });
    await mkdir(join(this.directory(project.identity), 'journal'), { recursive: true });
    const inputsPath = join(directory, 'inputs.json');
    const outputPath = join(directory, 'output.txt');
    const journalPath = join(this.directory(project.identity), 'journal', id + '.json');
    await writeFile(inputsPath, JSON.stringify({ identity: inputs.identity, check: check.id, files: inputs.files }) + '\n', { flag: 'wx' });
    const environment = checkEnvironment();
    const evidence: ProjectEvidence = {
      id, check, approvedUtc: options.approvedUtc, startedUtc: now(), outcome: 'running',
      ...(options.environment ? { environment: options.environment } : {}), ...(options.batch ? { batch: options.batch } : {}),
      command: { executable, executableSha256, args: check.args, cwd, environment: environmentPolicy },
      inputs: { identity: inputs.identity, handoff: handoffInputs(options.index, check, executableSha256, environment), files: Object.keys(inputs.files).length, reference: inputsPath },
      output: { reference: outputPath }
    };
    // The journal is written before dispatch so an interrupted host reports an unknown outcome instead of replaying.
    await writeFile(journalPath, JSON.stringify({ state: 'dispatching', session: sessionId, evidence: id, pid: process.pid, host: hostname(), instance, startedUtc: evidence.startedUtc }) + '\n', { flag: 'wx' });
    await this.update(project, sessionId, current => current && { ...current, evidence: [...current.evidence, evidence] });
    options.started?.(evidence);
    const output = await open(outputPath, 'wx');
    let written = 0;
    let truncated = false;
    let writing = Promise.resolve();
    const started = performance.now();
    const result = await new Promise<{
      code: number | null;
      signal: string | null;
      error?: string
    }>(done => {
      const child = spawn(executable, [...check.args], { cwd, env: environment, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const timer = setTimeout(() => child.kill(), options.timeoutMs ?? 15 * 60 * 1000);
      const capture = (chunk: Buffer) => {
        const room = maximumOutputBytes - written;
        if (room <= 0) {
          truncated = true;
          return;
        }
        const part = chunk.subarray(0, room);
        truncated ||= part.length < chunk.length;
        written += part.length;
        writing = writing.then(() => output.write(part)).then(() => undefined);
      };
      child.stdout.on('data', capture);
      child.stderr.on('data', capture);
      child.on('error', error => {
        clearTimeout(timer);
        done({ code: null, signal: null, error: error.message });
      });
      child.on('close', (code, signal) => {
        clearTimeout(timer);
        done({ code, signal });
      });
    });
    await writing;
    await output.close();
    const durationMs = Math.round(performance.now() - started);
    const outputBytes = await readFile(outputPath);
    // An input observation that fails after the run leaves the result retained but never current.
    const after = await options.observe().then(index => projectCheckInputs(index, check), () => undefined);
    const outcome: ProjectEvidenceOutcome = result.error || result.signal || result.code === null ? 'unknown' : result.code === 0 ? 'passed' : 'failed';
    const settled: ProjectEvidence = {
      ...evidence, outcome, finishedUtc: now(), durationMs, exitCode: result.code, signal: result.signal,
      output: { reference: outputPath, sha256: sha256(outputBytes), bytes: outputBytes.length, truncated },
      ...(!after ? { inputsChangedDuringRun: true, note: 'Saved inputs could not be observed after the check. The result is retained but does not apply to the current inputs.' }
        : after.identity !== inputs.identity ? { inputsChangedDuringRun: true, note: 'Saved inputs changed while the check ran. The result is retained but does not apply to the current inputs.' } : {}),
      ...(result.error ? { note: `The process did not start or report a result: ${result.error}` } : {})
    };
    await writeFile(join(directory, 'result.json'), JSON.stringify(settled, null, 2) + '\n', { flag: 'wx' });
    await this.update(project, sessionId, current => current && { ...current, evidence: current.evidence.map(item => item.id === id ? settled : item) });
    await writeJsonAtomic(journalPath, { state: 'settled', session: sessionId, evidence: id, outcome, finishedUtc: settled.finishedUtc });
    return settled;
  }

  /** Sessions for one project, most recently updated first. Unreadable files are reported, never rewritten. */
  public async list(identity: string): Promise<{
    sessions: ProjectSession[];
    unreadable: string[]
  }> {
    const folder = join(this.directory(identity), 'sessions');
    const names = await readdir(folder).catch(() => [] as string[]);
    const sessions: ProjectSession[] = [];
    const unreadable: string[] = [];
    for (const name of names.filter(item => /^[a-f0-9-]{36}\.json$/.test(item))) {
      try {
        sessions.push(decodeSession(JSON.parse(await readFile(join(folder, name), 'utf8')), identity));
      } catch {
        unreadable.push(join(folder, name));
      }
    }
    return { sessions: sessions.sort((left, right) => right.updatedUtc.localeCompare(left.updatedUtc)), unreadable };
  }

  public async read(identity: string, id: string): Promise<ProjectSession> {
    return decodeSession(JSON.parse(await readFile(this.sessionPath(identity, id), 'utf8')), identity);
  }

  /** Mark checks interrupted by an exited host as unknown. They are never dispatched again automatically. */
  public async reconcile(project: ProjectReference): Promise<number> {
    const folder = join(this.directory(project.identity), 'journal');
    let marked = 0;
    for (const name of await readdir(folder).catch(() => [] as string[])) {
      const path = join(folder, name);
      const record = await readFile(path, 'utf8').then(text => JSON.parse(text)).catch(() => undefined);
      if (!record || record.state !== 'dispatching' || record.instance === instance || record.host === hostname() && processAlive(record.pid))
        continue;
      if (record.host !== hostname())
        continue;
      await this.update(project, record.session, current => current && {
        ...current, evidence: current.evidence.map(item => item.id === record.evidence && item.outcome === 'running'
          ? { ...item, outcome: 'unknown' as const, note: 'The host stopped before this check reported a result. The outcome is unknown and the check was not run again.' } : item)
      }).catch(() => undefined);
      await writeJsonAtomic(path, { ...record, state: 'unknown', reconciledUtc: now() });
      marked++;
    }
    return marked;
  }

  /** Record the project reference this store serves. */
  public async remember(project: ProjectReference): Promise<void> {
    const directory = this.directory(project.identity);
    await mkdir(join(directory, 'sessions'), { recursive: true });
    // A plain description beside the data, so someone browsing the folder knows what it holds and what is durable.
    const about = join(this.home, 'about.json');
    if (!await stat(about).catch(() => undefined)) {
      await writeJsonAtomic(about, {
        format: 'alphanso.home', version: 1, purpose: 'Alphanso objectives and evidence for this user, kept per project. No credentials are stored here.',
        areas: [{ path: 'projects/<project identity>/', kind: 'durable', note: 'project.json, sessions/ (objectives), journal/ (runs in progress) and evidence/ (check inputs, output and results).' }]
      });
    }
    const path = join(directory, 'project.json');
    const existing = await readFile(path, 'utf8').then(text => JSON.parse(text)).catch(() => undefined);
    if (existing?.identity === project.identity && existing.root === project.root && existing.name === project.name)
      return;
    await writeJsonAtomic(path, { format: 'alphanso.project', version: 1, ...project, recordedUtc: now() });
  }

  /** Bytes retained for one project's sessions and evidence. */
  public async retainedBytes(identity: string): Promise<number> {
    let total = 0;
    const walk = async (folder: string): Promise<void> => {
      for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
        const path = join(folder, entry.name);
        if (entry.isDirectory())
          await walk(path);
        else if (entry.isFile())
          total += (await stat(path).catch(() => ({ size: 0 }))).size;
      }
    };
    await walk(this.directory(identity));
    return total;
  }

  /** Replace a session with a revision check under the session lock. */
  public update(project: ProjectReference, id: string, change: (current: ProjectSession | undefined) => ProjectSession | undefined): Promise<ProjectSession> {
    const path = this.sessionPath(project.identity, id);
    return this.serial(path, async () => {
      await mkdir(join(this.directory(project.identity), 'sessions'), { recursive: true });
      return withFileLock(path, async () => {
        const current = await readFile(path, 'utf8').then(text => decodeSession(JSON.parse(text), project.identity), error => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT')
            return undefined;
          throw error;
        });
        const next = change(current);
        if (!next)
          throw new Error('The session is unavailable.');
        if (next.project.identity !== project.identity || next.id !== id)
          throw new Error('A session cannot move to a different project.');
        const saved: ProjectSession = { ...next, revision: (current?.revision ?? 0) + 1, updatedUtc: now() };
        await writeJsonAtomic(path, saved);
        return saved;
      });
    });
  }
}

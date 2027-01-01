import type { StoreState } from '@moesis/alphanso';
import type {
  CheckEnvironment, CriterionInput, ProjectCheckRecipe, ProjectEvidence, ProjectEvidenceState, ProjectHome, ProjectIndex, ProjectReference,
  ProjectSession,
  ProjectSessionStore,
  ProjectSessionStrategy
} from '@moesis/alphanso/project-workspace';
import { indexProject } from '@moesis/alphanso/project-intelligence';
import { search as searchMentions } from '@moesis/alphanso/project-mentions';
import {
  EngineeringStore, investigateProject, projectCheckPlan, projectEvidenceState, projectReference, projectReviewPlan, questionFocus,
  resolveProjectHome, writeJsonAtomic
} from '@moesis/alphanso/project-workspace';
import type { ProjectScanCoverage } from '@moesis/workspace/project-source';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join, relative } from 'node:path';
import * as vscode from 'vscode';
import type { projectIntelligence } from './project-intelligence.js';
import { WorkRefusal } from './project-work.js';
import type { ProjectWork } from './project-work.js';

type Intelligence = ReturnType<typeof projectIntelligence>;

const maximumMessage = 20_000;

/** A project the window can show, bound to the workspace folder from where it came. */
export type WorkspaceProject = ProjectReference & {
  folder: vscode.Uri
};

/** Retained evidence with its applicability to the current saved inputs. */
export type EvidenceView = ProjectEvidence & {
  applicability: ProjectEvidenceState
};

/** A saved project file chosen as the subject of a question. Its digest shows whether it is still the file that was chosen. */
export type ProjectAttachment = {
  path: string;
  project: string;
  sha256: string
};

/** How an investigation is anchored. Without a file or an attachment, a question that names one file is about that file. */
export type InvestigationOptions = {
  attachment?: ProjectAttachment;
  focus?: string;
  /** False for work that runs beside the developer's own objective. */
  follow?: boolean;
  /** The developer asked for nothing new: the latest request is looked at again over the files as they are saved now. */
  renewed?: boolean;
  /** Keep every match, even when the question names one file. */
  whole?: boolean
};

/** The attached file is not the one that was chosen any more. Nothing was started. */
export class AttachmentChanged extends Error {
  public constructor() {
    super('The attached file changed after you chose it. Attach it again, or remove it.');
  }
}

/** A moment when work on an objective came to rest, so what it knows can be handed over. */
export type TaskBoundary = {
  project: WorkspaceProject;
  sessionId: string;
  reason: string
};

/** Counts from one completed read of a project. Kept between windows so they can be shown before the next read finishes. */
export type IndexFacts = {
  identity: string;
  files: number;
  sources: number;
  relationships: number;
  partial: boolean;
  coverage?: ProjectScanCoverage;
  completedUtc: string;
  milliseconds?: number
};

/**
 * The index as a view can show it immediately. `remembered` facts come from an earlier window and are being refreshed.
 * `withheld` is a project outside the Free plan's active one: nothing is read, and earlier facts stay visible.
 */
export type IndexView = {
  state: 'current' | 'failed' | 'reading' | 'untrusted' | 'updating' | 'withheld';
  facts?: IndexFacts;
  remembered: boolean;
  error?: string
};

/** A project Moesis was used with before that is not open in this window. */
export type RecentProject = {
  identity: string;
  name: string;
  root: string
};

/** Storage locations the host can name with certainty. */
export type StorageFacts = {
  moesisHome: ProjectHome & {
    exists: boolean;
    client: string
  };
  alphansoHome: ProjectHome & {
    exists: boolean
  };
  projectStore?: {
    path: string;
    exists: boolean;
    sessions: number;
    unreadable: number;
    bytes: number
  };
  legacyStore: {
    path: string;
    exists: boolean;
    objectives?: number;
    inThisProject?: number;
    owner: string
  };
  comparisonReferences: {
    mechanism: string;
    owner: string;
    count: number
  };
  desktop: {
    path: string;
    exists: boolean;
    owner: string
  };
  credentials: string;
  migration: string;
};

const activeKey = 'moesis.activeProject.v2';
const lastSessionKey = 'moesis.lastProjectSession.v2';
const comparisonKey = 'moesis.sourceControlObjective.v1';
const indexFactsKey = 'moesis.indexFacts.v1';
const maximumRememberedIndexes = 20;
const maximumRecentProjects = 8;

const contained = (root: string, path: string) => {
  const local = relative(root, path);
  return local === '' || !!local && !local.startsWith('..') && !isAbsolute(local);
};

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false);
}

/** Resolve the current configured local check runtime without starting it. */
export async function nodeExecutable(): Promise<string | undefined> {
  const configured = vscode.workspace.getConfiguration('moesis.checks').get<string>('nodePath')?.trim();
  if (configured)
    return isAbsolute(configured) ? realpath(configured).catch(() => undefined) : undefined;
  const name = process.platform === 'win32' ? 'node.exe' : 'node';
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(directory))
      continue;
    const found = await realpath(join(directory, name)).catch(() => undefined);
    if (found)
      return found;
  }
  return undefined;
}

/** Shared project, session and execution service used by the sidebar and every Moesis editor. */
export function projectSessionService(context: vscode.ExtensionContext, intelligence: Intelligence, work: ProjectWork, legacy: {
  directory: string;
  read(): Promise<StoreState>;
}) {
  const changed = new vscode.EventEmitter<void>();
  const indexChanged = new vscode.EventEmitter<void>();
  const boundary = new vscode.EventEmitter<TaskBoundary>();
  const remembered = new Set<string>();
  const references = new Map<string, Promise<WorkspaceProject | undefined>>();
  const running = new Set<string>();
  let selected = context.workspaceState.get<string>(activeKey);
  let store: EngineeringStore | undefined;
  let storeHome = '';

  function homes(): {
    moesis: ProjectHome;
    alphanso: ProjectHome
  } {
    const configuration = vscode.workspace.getConfiguration('moesis.storage');
    return {
      moesis: resolveProjectHome('.moesis', configuration.get<string>('moesisHome')),
      alphanso: resolveProjectHome('.alphanso', configuration.get<string>('alphansoHome'))
    };
  }

  /** Engineering records and objectives share one store, so both use the same locks and the same home. */
  function engineering(): EngineeringStore {
    const home = homes().alphanso.path;
    if (!store || storeHome !== home) {
      store = new EngineeringStore(home);
      storeHome = home;
    }
    return store;
  }

  const sessions = (): ProjectSessionStore => engineering().sessions;

  async function reference(folder: vscode.WorkspaceFolder): Promise<WorkspaceProject | undefined> {
    const key = folder.uri.toString();
    let pending = references.get(key);
    if (!pending) {
      pending = projectReference(folder.uri.fsPath, folder.name).then(project => ({ ...project, folder: folder.uri }), () => undefined);
      references.set(key, pending);
    }
    return pending;
  }

  async function projects(): Promise<WorkspaceProject[]> {
    const folders = (vscode.workspace.workspaceFolders ?? []).filter(folder => folder.uri.scheme === 'file');
    const resolved = await Promise.all(folders.map(reference));
    return resolved.filter((project): project is WorkspaceProject => Boolean(project));
  }

  async function project(identity?: string): Promise<WorkspaceProject | undefined> {
    const available = await projects();
    if (identity)
      return available.find(item => item.identity === identity);
    const chosen = available.find(item => item.identity === selected);
    if (chosen)
      return chosen;
    const document = vscode.window.activeTextEditor?.document.uri;
    const folder = document && vscode.workspace.getWorkspaceFolder(document);
    return (folder && available.find(item => item.folder.toString() === folder.uri.toString())) ?? available[0];
  }

  async function knownProjects(): Promise<{
    identity: string;
    root: string;
    name: string;
    lastOpenedUtc: string
  }[]> {
    const previous = await readFile(join(homes().moesis.path, 'client.json'), 'utf8').then(text => JSON.parse(text), () => undefined);
    const listed: unknown[] = previous?.format === 'moesis.client' && Array.isArray(previous.projects) ? previous.projects : [];
    return listed.filter((item): item is {
      identity: string;
      root: string;
      name: string;
      lastOpenedUtc: string
    } => Boolean(item) && typeof item === 'object' && ['identity', 'root', 'name'].every(key => typeof (item as Record<string, unknown>)[key] === 'string'));
  }

  /** Projects from the Moesis projects list that still exist on disk and are not open in this window. */
  async function recentProjects(): Promise<RecentProject[]> {
    const open = new Set((await projects()).map(item => item.identity));
    const recent: RecentProject[] = [];
    for (const item of await knownProjects()) {
      if (recent.length >= maximumRecentProjects)
        break;
      if (!open.has(item.identity) && isAbsolute(item.root) && await stat(item.root).then(facts => facts.isDirectory(), () => false))
        recent.push({ identity: item.identity, name: item.name.slice(0, 200), root: item.root });
    }
    return recent;
  }

  /**
   * Add a project from the Moesis projects list to this window and select it. Only listed folders can be added.
   * VS Code reloads the window when the first folder is added or a single folder becomes a multi-folder workspace.
   */
  async function addProject(identity: string): Promise<void> {
    const item = (await recentProjects()).find(entry => entry.identity === identity);
    if (!item)
      throw new Error('That project is no longer available on this computer.');
    selected = item.identity;
    await context.workspaceState.update(activeKey, item.identity);
    if (!vscode.workspace.updateWorkspaceFolders(vscode.workspace.workspaceFolders?.length ?? 0, 0, { uri: vscode.Uri.file(item.root) }))
      throw new Error('VS Code did not add that folder to this window.');
  }

  /** Record a project in the Moesis projects list the first time it is shown in this window. */
  function noteShown(active: WorkspaceProject): void {
    if (remembered.has(active.identity))
      return;
    remembered.add(active.identity);
    void rememberClient(active).catch(error => console.error('Moesis client state:', String(error)));
  }

  async function rememberClient(active: WorkspaceProject): Promise<void> {
    const home = homes().moesis.path;
    const path = join(home, 'client.json');
    await mkdir(home, { recursive: true });
    const known = await knownProjects();
    const projectsList = [{ identity: active.identity, root: active.root, name: active.name, lastOpenedUtc: new Date().toISOString() },
    ...known.filter(item => item?.identity !== active.identity)].slice(0, 50);
    await writeJsonAtomic(path, { format: 'moesis.client', version: 1, projects: projectsList });
  }

  async function select(identity: string): Promise<WorkspaceProject | undefined> {
    const chosen = await project(identity);
    if (!chosen)
      return undefined;
    selected = chosen.identity;
    await context.workspaceState.update(activeKey, chosen.identity);
    changed.fire();
    return chosen;
  }

  /**
   * The project's index, refused for a project whose index may not be generated. `settling` reads the files that a
   * check already ran on, so a result that came back keeps its exact inputs even when the Free project moved meanwhile.
   */
  async function index(chosen: WorkspaceProject, fresh = false, settling = false): Promise<ProjectIndex> {
    if (!settling)
      await work.discover(chosen);
    return (await intelligence.load(chosen.folder, fresh)).index;
  }

  const rememberedIndexes = () => context.workspaceState.get<Record<string, IndexFacts>>(indexFactsKey) ?? {};

  /**
   * What can be said about a project's index now. It starts a read when none is running and never waits for one:
   * counts from this window are used when there are any, and counts remembered from an earlier window otherwise.
   */
  function indexView(chosen: WorkspaceProject): IndexView {
    if (!vscode.workspace.isTrusted)
      return { state: 'untrusted', remembered: false };
    const discovery = work.discovery(chosen);
    if (discovery === 'withheld') {
      const facts = rememberedIndexes()[chosen.identity];
      return { state: 'withheld', facts, remembered: Boolean(facts) };
    }
    // While the first answer about this project is on its way nothing is read; the view is drawn again when it arrives.
    if (discovery === 'allowed')
      intelligence.warm(chosen.folder);
    const status = intelligence.status(chosen.folder);
    if (status.project) {
      const { index: current, coverage } = status.project;
      return {
        state: status.state === 'updating' ? 'updating' : 'current', remembered: false,
        facts: {
          identity: current.identity, files: current.paths.size, sources: current.sources.size, relationships: current.relationships, partial: current.partial,
          coverage, completedUtc: status.completedUtc!, milliseconds: status.milliseconds
        }
      };
    }
    const facts = rememberedIndexes()[chosen.identity];
    if (status.state === 'none' && status.error)
      return { state: 'failed', facts, remembered: Boolean(facts), error: status.error };
    return { state: facts ? 'updating' : 'reading', facts, remembered: Boolean(facts) };
  }

  /** Keep the counts of each completed read so the next window can show them before its own read finishes. */
  async function rememberIndexes(): Promise<void> {
    const saved = { ...rememberedIndexes() };
    let changedFacts = false;
    for (const item of await projects()) {
      const status = intelligence.status(item.folder);
      if (!status.project || saved[item.identity]?.completedUtc === status.completedUtc)
        continue;
      const { index: current, coverage } = status.project;
      delete saved[item.identity];
      saved[item.identity] = {
        identity: current.identity, files: current.paths.size, sources: current.sources.size, relationships: current.relationships, partial: current.partial,
        coverage, completedUtc: status.completedUtc!, milliseconds: status.milliseconds
      };
      changedFacts = true;
    }
    if (!changedFacts)
      return;
    const kept = Object.fromEntries(Object.entries(saved).slice(-maximumRememberedIndexes));
    await context.workspaceState.update(indexFactsKey, kept);
  }

  function lastSession(identity: string): string | undefined {
    return context.workspaceState.get<Record<string, string>>(lastSessionKey)?.[identity];
  }

  async function rememberSession(identity: string, id: string | undefined): Promise<void> {
    const saved = { ...context.workspaceState.get<Record<string, string>>(lastSessionKey) };
    const previous = saved[identity];
    if (id)
      saved[identity] = id;
    else
      delete saved[identity];
    await context.workspaceState.update(lastSessionKey, saved);
    const left = previous && previous !== id ? await project(identity) : undefined;
    if (left)
      boundary.fire({ project: left, sessionId: previous, reason: 'Work moved to another objective' });
  }

  async function list(chosen: WorkspaceProject) {
    return sessions().list(chosen.identity);
  }

  async function read(chosen: WorkspaceProject, id: string): Promise<ProjectSession | undefined> {
    return sessions().read(chosen.identity, id).catch(() => undefined);
  }

  async function evidenceViews(session: ProjectSession, current: ProjectIndex | undefined): Promise<EvidenceView[]> {
    return Promise.all(session.evidence.map(async item => ({ ...item, applicability: await projectEvidenceState(item, current) })));
  }

  /** Adds, rewords, removes or judges a requirement of an objective. A judgment holds for the files as they are saved now. */
  async function require(chosen: WorkspaceProject, sessionId: string, input: CriterionInput): Promise<void> {
    if (!vscode.workspace.isTrusted)
      throw new Error('Trust this project before recording a requirement.');
    const dirty = vscode.workspace.textDocuments.some(document => document.isDirty && vscode.workspace.getWorkspaceFolder(document.uri)?.uri.toString() === chosen.folder.toString());
    if (input.met !== undefined && dirty)
      throw new Error('Save your files first. A judgment holds for exactly the saved project.');
    await sessions().require(chosen, sessionId, input, input.met === undefined ? '' : (await index(chosen, true)).identity);
    changed.fire();
  }

  /** Keep a human decision in the same session store as its supporting evidence. */
  async function decide(chosen: WorkspaceProject, sessionId: string, revision: number,
    input: Parameters<ProjectSessionStore['decide']>[3]) {
    if (!vscode.workspace.isTrusted)
      throw new Error('Trust this project before recording a decision.');
    // Forgetting a decision removes the developer's own record, so it is never held back.
    if (input.text.trim())
      await work.confirm(chosen);
    await sessions().decide(chosen, sessionId, revision, input);
    changed.fire();
  }

  /**
   * Investigate an objective deterministically over the whole project and append the result to the session. It becomes the
   * objective the developer is in, unless `follow` is false. An attachment is compared with the file as it is saved now.
   */
  async function investigate(chosen: WorkspaceProject, sessionId: string | undefined, objective: string, strategy?: ProjectSessionStrategy, options: InvestigationOptions = {}): Promise<ProjectSession> {
    if (objective.length > maximumMessage)
      throw new Error('Shorten the message before sending it.');
    const question = objective;
    if (!question.trim())
      throw new Error('Describe the engineering objective to investigate.');
    if (!vscode.workspace.isTrusted)
      throw new Error('Trust this workspace to let Alphanso read the project.');
    const admission = await work.confirm(chosen);
    // A project that cannot be read now never keeps a message from the developer's agent. The record then finds nothing.
    const current = await index(chosen, true).catch((error: unknown) => {
      if (error instanceof WorkRefusal || options.attachment)
        throw error;
      console.error('Moesis project index:', String(error));
      return indexProject([], [], true);
    });
    const { attachment } = options;
    if (attachment && (attachment.project !== chosen.identity || current.sources.get(attachment.path)?.sha256 !== attachment.sha256))
      throw new AttachmentChanged();
    const previous = sessionId ? (await read(chosen, sessionId))?.investigations.at(-1) : undefined;
    // `@path` mentions name project sources; the search reads them as plain paths, and the record keeps what was typed.
    const searched = searchMentions(question).replace(/(^|\s)@(?=\S)/g, '$1');
    const focus = attachment?.path ?? options.focus ?? (options.whole ? undefined : questionFocus(current, searched, previous));
    const changes = intelligence.changesFor(chosen.folder) ?? [];
    // This edition traverses the graph in the editor. Recheck trust after the
    // asynchronous index and session reads, before processing their contents.
    if (!vscode.workspace.isTrusted)
      throw new Error('Trust this workspace to let Alphanso read the project.');
    const report = investigateProject(current, searched, changes, focus);
    const checks = projectCheckPlan(current, report, Boolean(focus));
    await work.still(admission);
    await sessions().remember(chosen);
    const session = await sessions().appendInvestigation(chosen, sessionId, question, {
      question, focus, indexIdentity: current.identity, report, plan: projectReviewPlan(focus ? { ...report, findings: report.findings.filter(item => item.path === focus) } : report), checks, ...(strategy ? { strategy } : {}), ...(previous && options.renewed ? { renewed: true } : {})
    });
    if (options.follow !== false)
      await rememberSession(chosen.identity, session.id);
    await rememberClient(chosen).catch(error => console.error('Moesis client state:', String(error)));
    changed.fire();
    return session;
  }

  /**
   * Run one planned check after the developer approved it in the Moesis editor. With named environments, the same saved
   * files are checked in each of them at once, and every run keeps its own outcome.
   */
  async function run(chosen: WorkspaceProject, sessionId: string, checkId: string, progress: () => void, environments: readonly CheckEnvironment[] = []): Promise<ProjectEvidence[]> {
    if (!vscode.workspace.isTrusted)
      throw new Error('Trust this workspace before running project checks.');
    const key = chosen.identity + '\n' + sessionId;
    if (running.has(key))
      throw new Error('A check is already running for this objective.');
    const admission = await work.confirm(chosen);
    const session = await sessions().read(chosen.identity, sessionId);
    const check: ProjectCheckRecipe | undefined = session.investigations.at(-1)?.checks.recipes.find(item => item.id === checkId);
    if (!check)
      throw new Error('This check is no longer in the objective’s plan. Investigate again.');
    const current = await index(chosen, true);
    const manifest = current.sources.get(check.manifest);
    let scriptText: unknown;
    try {
      scriptText = manifest && JSON.parse(manifest.text).scripts?.[check.script];
    } catch {
      scriptText = undefined;
    }
    if (scriptText !== check.scriptText)
      throw new Error(`${check.manifest} changed its "${check.script}" script since the investigation. Investigate again before running it.`);
    const node = environments.length ? undefined : await nodeExecutable();
    if (!node && !environments.length)
      throw new Error('Node.js was not found on PATH. Set moesis.checks.nodePath to an absolute node executable to run this check.');
    const batch = environments.length > 1 ? randomUUID() : undefined;
    const targets = environments.length ? environments.map(item => ({ node: item.node, environment: { id: item.id, name: item.name }, batch })) : [{ node: node! }];
    await work.still(admission);
    if (running.has(key))
      throw new Error('A check is already running for this objective.');
    running.add(key);
    try {
      const approvedUtc = new Date().toISOString();
      const settled = await Promise.allSettled(targets.map(target => sessions().execute(chosen, sessionId, check, {
        ...target, index: current, approvedUtc,
        observe: () => index(chosen, true, true),
        started: () => {
          changed.fire();
          progress();
        }
      })));
      boundary.fire({ project: chosen, sessionId, reason: `${check.label} finished` });
      const refused = settled.find(item => item.status === 'rejected');
      if (refused)
        throw refused.reason;
      return settled.flatMap(item => item.status === 'fulfilled' ? [item.value] : []);
    } finally {
      running.delete(key);
      changed.fire();
    }
  }

  async function storage(chosen: WorkspaceProject | undefined): Promise<StorageFacts> {
    const { moesis, alphanso } = homes();
    const legacyState = await legacy.read().catch(() => undefined);
    const legacyTasks = legacyState ? Object.values(legacyState.tasks) : undefined;
    const inProject = chosen && legacyTasks?.filter(task => {
      try {
        return contained(chosen.root.toLowerCase(), vscode.Uri.parse(task.snapshot.uri).fsPath.toLowerCase());
      } catch {
        return false;
      }
    }).length;
    let projectStore: StorageFacts['projectStore'];
    if (chosen) {
      const listed = await list(chosen);
      const path = sessions().directory(chosen.identity);
      projectStore = { path, exists: await exists(path), sessions: listed.sessions.length, unreadable: listed.unreadable.length, bytes: await sessions().retainedBytes(chosen.identity) };
    }
    const desktop = join(process.env.LOCALAPPDATA ?? join(process.env.HOME ?? process.env.USERPROFILE ?? '', 'AppData', 'Local'), 'dev.moesis.workbench');
    const comparisons = context.workspaceState.keys().filter(key => key.startsWith(comparisonKey + '.')).length;
    return {
      moesisHome: { ...moesis, exists: await exists(moesis.path), client: join(moesis.path, 'client.json') },
      alphansoHome: { ...alphanso, exists: await exists(alphanso.path) },
      projectStore,
      legacyStore: { path: legacy.directory, exists: await exists(legacy.directory), objectives: legacyTasks?.length, inThisProject: inProject, owner: 'Moesis for VS Code workspace storage (legacy noesis directory)' },
      comparisonReferences: { mechanism: 'VS Code workspace state', owner: 'Moesis for VS Code', count: comparisons },
      desktop: { path: desktop, exists: await exists(desktop), owner: 'Moesis desktop (Tauri app-local data)' },
      credentials: 'Secrets stay in the host credential vault (VS Code SecretStorage). Files hold references only.',
      migration: 'Existing stores stay in place and unchanged. No migration was performed; moving earlier objectives requires an explicit choice.'
    };
  }

  async function legacyObjectives(chosen: WorkspaceProject): Promise<{
    id: string;
    title: string;
    state: string
  }[]> {
    const state = await legacy.read().catch(() => undefined);
    if (!state)
      return [];
    const root = process.platform === 'win32' ? chosen.root.toLowerCase() : chosen.root;
    return Object.values(state.tasks).filter(task => {
      try {
        const uri = vscode.Uri.parse(task.snapshot.uri);
        const path = process.platform === 'win32' ? uri.fsPath.toLowerCase() : uri.fsPath;
        return uri.scheme === 'file' && contained(root, path);
      } catch {
        return false;
      }
    }).map(task => ({ id: task.id, title: task.objective, state: task.state }));
  }

  async function reconcile(chosen: WorkspaceProject): Promise<void> {
    const marked = await sessions().reconcile(chosen).catch(() => 0);
    if (marked)
      changed.fire();
  }

  context.subscriptions.push(changed, indexChanged, boundary, intelligence.changed(() => changed.fire()), work.changed(() => changed.fire()),
    intelligence.statusChanged(() => {
      indexChanged.fire();
      void rememberIndexes().catch(error => console.error('Moesis index facts:', String(error)));
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      references.clear();
      changed.fire();
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('moesis.storage'))
        changed.fire();
    }));

  return {
    addProject, boundary: boundary.event, changed: changed.event, decide, engineering, evidenceViews, homes, index, indexChanged: indexChanged.event, indexView, investigate, lastSession, legacyObjectives, list,
    /** Only a complete in-memory snapshot currently available to this project. Never start a scan for a placeholder. */
    currentIndex(chosen: WorkspaceProject): ProjectIndex | undefined {
      if (!vscode.workspace.isTrusted || work.discovery(chosen) !== 'allowed')
        return;
      const status = intelligence.status(chosen.folder);
      if (status.state !== 'updating' && status.project && !status.project.index.partial)
        return status.project.index;
    },
    noteShown, project, projects, read, recentProjects, reconcile, rememberSession, require, run, select, storage,
    inspectableEvidence: async (chosen: WorkspaceProject, path: string) => {
      const base = sessions().directory(chosen.identity);
      const canonical = await realpath(path).catch(() => undefined);
      return canonical && contained(await realpath(base), canonical) && !canonical.endsWith('.lock') ? canonical : undefined;
    },
    refreshIndex: async (chosen: WorkspaceProject) => {
      await work.discover(chosen);
      intelligence.refresh(chosen.folder);
    },
    sessionFile: (chosen: WorkspaceProject, id: string) => sessions().sessionPath(chosen.identity, id),
    changesFor: (chosen: WorkspaceProject) => intelligence.changesFor(chosen.folder),
    /** Only the stores named in Storage & activity can be revealed, and only once they exist. */
    storageLocation: async (chosen: WorkspaceProject, path: string) => {
      const facts = await storage(chosen);
      const allowed = [facts.moesisHome.path, facts.alphansoHome.path, facts.projectStore?.path, facts.legacyStore.path, facts.desktop.path]
        .filter((item): item is string => Boolean(item));
      return allowed.includes(path) && await exists(path) ? path : undefined;
    }
  };
}

export type ProjectSessionService = ReturnType<typeof projectSessionService>;

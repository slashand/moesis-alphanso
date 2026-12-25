import { AgentTurnStore, contractChanges, contractLinks, maximumWorkSteps, runWorkGraph, validateWorkGraph } from '@moesis/alphanso/project-workspace';
import type { ContractChange, ServiceContracts, WorkStepState } from '@moesis/alphanso/project-workspace';
import type { AgentStepResult } from '@moesis/alphanso';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { sep } from 'node:path';
import * as vscode from 'vscode';
import type { AccountService } from './account.js';
import type { ProjectSessionService, WorkspaceProject } from './project-session-service.js';
import { decodeWorkRequest, failureText } from './project-work.js';
import type { ProjectWork, WorkRequest } from './project-work.js';
import type { ProjectWiki } from './project-wiki.js';
import type { WorkIntelligence } from './work-intelligence.js';
import { runWorkspaceTask, workspaceTasks } from './workspace-tasks.js';
import type { WorkspaceTask } from './workspace-tasks.js';

const viewType = 'moesis.builder';
const savedKey = 'moesis.builder.v1';
const lastRunKey = 'moesis.builder.lastRun.v1';
const maximumText = 20_000;
const maximumInstructions = 100;
const shownActivity = 40;
const activityMs = 10_000;

/** One step as the developer wrote it: a message for an agent, or a task of the editor. */
export type BuilderStep = {
  id: string;
  project: string;
  /** An agent or profile, or a task by `task:` and its digest. */
  who: string;
  text: string;
  after: string[]
};

/** A text that the developer keeps for later steps. */
export type BuilderInstruction = {
  id: string;
  name: string;
  text: string
};

type Saved = {
  steps: BuilderStep[];
  instructions: BuilderInstruction[]
};

type BuilderRequest = WorkRequest | Saved & {
  type: 'save'
} | {
  type: 'run';
  steps: BuilderStep[]
} | {
  type: 'objective';
  project: string;
  session: string
} | {
  type: 'wiki';
  project: string
} | {
  type: 'workspace';
  projects: string[]
} | {
  type: 'agents' | 'plans' | 'ready' | 'refresh' | 'stop'
};

type ProjectFacts = {
  id: string;
  name: string;
  version?: string;
  contracts?: ServiceContracts;
  files: number;
  areas: number;
  partial: boolean;
  first: {
    path: string;
    next: string
  }[];
  removed: ContractChange[];
  /** Why nothing is known about it. */
  unavailable?: string
};

/** What became of one step. It keeps no text of the message. */
type StepRecord = {
  id: string;
  label: string;
  project: string;
  projectName: string;
  state: WorkStepState;
  reason?: string;
  session?: string
};

type Adapter = {
  account: Pick<AccountService, 'changed' | 'current' | 'has'>;
  agents(): Promise<{
    id: string;
    label: string
  }[]>;
  agentsChanged: vscode.Event<unknown>;
  /** Puts the text into an objective of its own, hands it to the agent and resolves when that ended. */
  delegate(project: string, text: string, agent: string, signal: AbortSignal, opened: (session: string) => void): Promise<AgentStepResult>;
  intelligence: Pick<WorkIntelligence, 'activity' | 'changed'>;
  openSession(identity: string, sessionId: string): Promise<void>;
  /** A plan of the Agents page is at work in this project. */
  planned(project: string): boolean;
  service: ProjectSessionService;
  wiki: ProjectWiki;
  work: ProjectWork
};

const named = (value: unknown, limit = 64): value is string => typeof value === 'string' && value.length > 0 && value.length <= limit;

function decodeStep(value: unknown): BuilderStep | undefined {
  const { after, id, project, text, who } = (value ?? {}) as Record<string, unknown>;
  return named(id) && named(project) && named(who, 200) && typeof text === 'string' && text.length <= maximumText && Array.isArray(after) && after.length <= maximumWorkSteps && after.every(item => named(item))
    ? { id, project, who, text, after: [...after] } : undefined;
}

/** Validates a message of the page. Anything else is ignored. */
export function decodeBuilderRequest(message: unknown): BuilderRequest | undefined {
  const value = (message ?? {}) as Record<string, unknown>;
  const stepsOf = (list: unknown): BuilderStep[] | undefined => {
    if (!Array.isArray(list) || list.length > maximumWorkSteps)
      return undefined;
    const steps = list.map(decodeStep);
    return steps.every(item => item !== undefined) ? steps : undefined;
  };
  switch (value.type) {
    case 'agents':
    case 'plans':
    case 'ready':
    case 'refresh':
    case 'stop':
      return { type: value.type };
    case 'objective':
      return named(value.project) && named(value.session) ? { type: 'objective', project: value.project, session: value.session } : undefined;
    case 'run': {
      const steps = stepsOf(value.steps);
      return steps && { type: 'run', steps };
    }
    case 'save': {
      const steps = stepsOf(value.steps);
      const instructions = Array.isArray(value.instructions) && value.instructions.length <= maximumInstructions ? value.instructions as Record<string, unknown>[] : undefined;
      return steps && instructions?.every(item => named(item?.id) && named(item.name, 80) && named(item.text, maximumText))
        ? { type: 'save', steps, instructions: instructions.map(({ id, name, text }) => ({ id, name, text }) as BuilderInstruction) } : undefined;
    }
    case 'wiki':
      return named(value.project) ? { type: 'wiki', project: value.project } : undefined;
    case 'work':
      return decodeWorkRequest(value);
    case 'workspace':
      return Array.isArray(value.projects) && value.projects.length <= 100 && value.projects.every(item => named(item)) ? { type: 'workspace', projects: value.projects as string[] } : undefined;
    default:
      return undefined;
  }
}

function builderPage(webview: vscode.Webview, extension: vscode.Uri): string {
  const nonce = randomUUID().replaceAll('-', '');
  const media = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(extension, 'media', name)).toString();
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; img-src ${webview.cspSource}; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'">
  <link rel="stylesheet" href="${media('engineering.css')}"><link rel="stylesheet" href="${media('project-work.css')}"><link rel="stylesheet" href="${media('project-builder.css')}"><title>Project builder</title></head>
  <body><div id="builder" data-logo="${media('moesis-icon.png')}"><p class="loading">Reading the open projects…</p></div>
  <script nonce="${nonce}" src="${media('project-work.js')}"></script>
  <script nonce="${nonce}" src="${media('project-builder.js')}"></script></body></html>`;
}

/**
 * The project builder: the open projects as one system, and a plan of steps across them. A step is a message for an agent
 * or a task of the editor. The developer approves the exact steps on the page once. A plan lives in this window; after a
 * restart nothing is resumed or sent again.
 */
export function registerProjectBuilder(context: vscode.ExtensionContext, adapter: Adapter) {
  const { account, agents, intelligence, service, wiki, work } = adapter;
  const baselines = new Map<string, ServiceContracts>();
  const facts = new Map<string, ProjectFacts>();
  let panel: vscode.WebviewPanel | undefined;
  let running: {
    stop: AbortController;
    steps: StepRecord[]
  } | undefined;
  let error = '';
  let notice = '';
  let reading: Promise<void> | undefined;
  /** Projects whose files are read again although nothing said that they changed. */
  const fresh = new Set<string>();
  let again = false;
  let rendering: Promise<void> = Promise.resolve();
  let scheduled = false;

  const lastRun = () => context.workspaceState.get<{
    endedUtc: string;
    steps: StepRecord[]
  }>(lastRunKey);

  async function readProject(project: WorkspaceProject): Promise<ProjectFacts> {
    const { identity: id, name } = project;
    try {
      if (fresh.delete(id)) {
        await work.discover(project);
        await service.index(project, true);
      }
      const read = await wiki.facts(project);
      const before = baselines.get(id);
      if (!before)
        baselines.set(id, read.contracts);
      return {
        id, name, version: read.version, contracts: read.contracts, files: read.files, areas: read.areas.length, partial: read.partial, first: read.priorities.slice(0, 5).map(({ next, path }) => ({ next, path })),
        removed: before ? contractChanges(before, read.contracts).slice(0, 20) : []
      };
    } catch (failure) {
      return { id, name, files: 0, areas: 0, partial: true, first: [], removed: [], unavailable: failureText(failure, 'This folder could not be read.') };
    }
  }

  /** Reads the open projects one after another and shows each as soon as it is known. */
  function read(): Promise<void> {
    if (reading) {
      again = true;
      return reading;
    }
    return reading = (async () => {
      do {
        again = false;
        const projects = await service.projects();
        for (const id of [...facts.keys()])
          if (!projects.some(item => item.identity === id))
            facts.delete(id);
        for (const project of projects) {
          if (!panel)
            return;
          facts.set(project.identity, await readProject(project));
          render();
        }
      } while (again);
    })().catch(failure => console.error('Moesis project builder:', String(failure))).finally(() => {
      reading = undefined;
    });
  }

  /** What agents did lately in the open projects, from this window and from others. */
  async function activity(projects: readonly WorkspaceProject[]) {
    const store = new AgentTurnStore(service.homes().alphanso.path);
    const lists = await Promise.all(projects.map(async project => {
      if (work.discovery(project) !== 'allowed')
        return [];
      const [{ edits, overlaps }, { turns }] = await Promise.all([intelligence.activity(project), store.list(project.identity).catch(() => ({ turns: [] }))]);
      const shared = new Set(overlaps.map(item => item.path));
      return [
        ...edits.slice(0, 12).map(({ agent, at, path }) => ({ kind: 'edit' as const, at, agent, project: project.name, id: project.identity, path, overlap: shared.has(path) })),
        ...turns.slice(-12).map(turn => ({ kind: 'turn' as const, at: turn.finishedUtc ?? turn.sentUtc, agent: turn.agent.label, project: project.name, id: project.identity, session: turn.session, outcome: turn.outcome, changed: turn.changed?.length ?? 0 }))
      ];
    }));
    return lists.flat().sort((left, right) => right.at.localeCompare(left.at)).slice(0, shownActivity);
  }

  async function model(first: boolean) {
    const projects = vscode.workspace.isTrusted ? await service.projects() : [];
    const status = account.current();
    const offeredFeatures = status.state === 'entitled' && !status.viewAs?.unsure ? status.features : [];
    const orchestrate = offeredFeatures.includes('agents.orchestrate');
    const links = offeredFeatures.includes('dependencies.crossRepo');
    const [offered, tasks, feed] = await Promise.all([
      projects.length ? agents() : [], workspaceTasks(projects), activity(projects)
    ]);
    const known = projects.map(({ identity, name }) => facts.get(identity) ?? { id: identity, name });
    const refused = projects.find(item => work.view(item).state !== 'active');
    return {
      trusted: vscode.workspace.isTrusted, error, notice, grants: { orchestrate, links }, agents: offered, tasks: tasks.map(({ id, label, project }) => ({ id, label, project })), feed,
      projects: known.map(item => 'contracts' in item ? { ...item, contracts: undefined } : item),
      links: links ? contractLinks(known.flatMap(item => 'contracts' in item && item.contracts ? [{ id: item.id, contracts: item.contracts }] : [])) : [],
      ...(refused ? { work: { project: { identity: refused.identity, name: refused.name }, view: work.view(refused) } } : {}),
      run: running ? { going: true, steps: running.steps } : lastRun() ? { going: false, ...lastRun()! } : undefined,
      ...(first ? { saved: context.workspaceState.get<Saved>(savedKey, { steps: [], instructions: [] }) } : {})
    };
  }

  function render(first = false): void {
    if (!panel || scheduled && !first)
      return;
    scheduled = true;
    rendering = rendering.then(async () => {
      scheduled = false;
      await panel?.webview.postMessage({ type: 'model', model: await model(first) });
    }).catch(failure => console.error('Moesis project builder:', String(failure)));
  }

  /** Everything that must hold before the first step starts. Nothing is sent or run when it throws. */
  async function admit(steps: readonly BuilderStep[]) {
    if (running)
      throw new Error('A plan is running. Stop it or let it finish first.');
    validateWorkGraph(steps);
    if (steps.length > 1 && !await account.has('agents.orchestrate'))
      throw new Error('A plan with several steps needs a plan that includes it, confirmed by your Moesis account. One step at a time always works.');
    const open = await service.projects();
    const projects = [...new Set(steps.map(step => step.project))].map(id => {
      const found = open.find(item => item.identity === id);
      if (!found)
        throw new Error('A step belongs to a project that is not open here. Open its folder, or remove the step.');
      if (adapter.planned(id))
        throw new Error(`A plan of the Agents page is at work in ${found.name}. Let it finish first.`);
      return found;
    });
    if (projects.some(item => projects.some(other => other !== item && (other.root === item.root || other.root.startsWith(item.root + sep)))))
      throw new Error('One of these folders lies inside another one, so their steps could change the same files. Use the steps of one of them.');
    const [offered, tasks] = [await agents(), await workspaceTasks(projects)];
    const labels = steps.map(step => {
      const agent = offered.find(item => item.id === step.who);
      const task = tasks.find(item => item.id === step.who && item.project === step.project);
      if (!agent && !task)
        throw new Error('A step names an agent or a task that is not here any more. Choose it again.');
      if (agent && !step.text.trim())
        throw new Error(`Write what ${agent.label} should do in each of its steps.`);
      return { label: (agent ?? task)!.label, task };
    });
    return { admission: await work.confirm(...projects), labels, projects };
  }

  async function run(steps: readonly BuilderStep[]): Promise<void> {
    const { admission, labels, projects } = await admit(steps);
    if (running)
      throw new Error('A plan is running. Stop it or let it finish first.');
    const own = running = {
      stop: new AbortController(), steps: steps.map((step, at): StepRecord => ({ id: step.id, label: labels[at].label, project: step.project, projectName: projects.find(item => item.identity === step.project)!.name, state: 'queued' }))
    };

    async function take(step: BuilderStep, task: WorkspaceTask | undefined, signal: AbortSignal): Promise<AgentStepResult> {
      try {
        if (!vscode.workspace.isTrusted)
          throw new Error('The workspace is no longer trusted.');
        await work.still(admission);
      } catch (failure) {
        return { outcome: 'ended', reason: failureText(failure, 'It was not started.') };
      }
      if (signal.aborted)
        return { outcome: 'ended', reason: 'Stopped before it started.' };
      if (task) {
        const now = (await workspaceTasks(projects)).find(item => item.id === task.id);
        return now ? runWorkspaceTask(now.task, signal) : { outcome: 'ended', reason: 'That task changed or was removed, so it was not started.' };
      }
      return adapter.delegate(step.project, step.text.trim(), step.who, signal, session => {
        own.steps.find(item => item.id === step.id)!.session = session;
        render();
      });
    }

    void runWorkGraph(steps, ({ id }, signal) => {
      const at = steps.findIndex(step => step.id === id);
      return take(steps[at], labels[at].task, signal);
    }, own.stop.signal, ({ id, reason, state }) => {
      Object.assign(own.steps.find(item => item.id === id)!, { state, reason });
      render();
    }).catch(failure => {
      error = failureText(failure, 'The plan ended early.');
    }).then(async () => {
      running = undefined;
      await context.workspaceState.update(lastRunKey, { endedUtc: new Date().toISOString(), steps: own.steps });
      render();
      await read();
    });
  }

  /** Writes a workspace file with the chosen folders. An existing file is never replaced. */
  async function saveWorkspace(ids: readonly string[]): Promise<void> {
    const folders = (await service.projects()).filter(item => ids.includes(item.identity)).map(item => ({ path: item.root }));
    if (!folders.length)
      throw new Error('Choose at least one project.');
    const target = await vscode.window.showSaveDialog({ title: 'Save these projects as one workspace', filters: { 'Workspace file': ['code-workspace'] } });
    if (!target)
      return;
    if (target.scheme !== 'file' || !target.fsPath.toLowerCase().endsWith('.code-workspace'))
      throw new Error('Save it on this computer with the ending .code-workspace.');
    await writeFile(target.fsPath, `${JSON.stringify({ folders, settings: {} }, null, 2)}\n`, { flag: 'wx' }).catch((failure: NodeJS.ErrnoException) => {
      throw failure.code === 'EEXIST' ? new Error('That file exists and was not changed. Choose another name.') : failure;
    });
    notice = 'Saved. Open the file whenever you want to work on these projects together.';
  }

  async function handle(request: BuilderRequest): Promise<void> {
    const projectOf = async (id: string) => {
      const found = (await service.projects()).find(item => item.identity === id);
      if (!found)
        throw new Error('That project is not open here any more.');
      return found;
    };
    if (request.type === 'plans')
      return void await vscode.env.openExternal(vscode.Uri.parse('https://moesis.dev/pricing'));
    if (request.type === 'stop')
      return running?.stop.abort();
    if (!vscode.workspace.isTrusted)
      throw new Error('Trust this workspace first.');
    switch (request.type) {
      case 'agents':
        return void await vscode.commands.executeCommand('moesis.agents.open');
      case 'objective':
        return adapter.openSession((await projectOf(request.project)).identity, request.session);
      case 'refresh':
        for (const { identity } of await service.projects())
          fresh.add(identity);
        void read();
        return;
      case 'ready':
        void read();
        return;
      case 'run':
        return run(request.steps);
      case 'save':
        return void await context.workspaceState.update(savedKey, { steps: request.steps, instructions: request.instructions } satisfies Saved);
      case 'wiki':
        return wiki.open(await projectOf(request.project));
      case 'work':
        notice = await work.act(request, await projectOf(request.project)) ?? '';
        return;
      case 'workspace':
        return saveWorkspace(request.projects);
    }
  }

  async function receive(value: unknown): Promise<void> {
    const request = decodeBuilderRequest(value);
    if (!request)
      return;
    error = '';
    notice = '';
    try {
      await handle(request);
    } catch (failure) {
      error = failureText(failure, 'The action could not finish.');
    }
    // Keeping what the developer types needs no answer.
    if (request.type !== 'save' || error)
      render(request.type === 'ready');
  }

  function attach(next: vscode.WebviewPanel): void {
    panel = next;
    next.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'moesis-icon.png');
    next.webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')] };
    next.webview.html = builderPage(next.webview, context.extensionUri);
    next.webview.onDidReceiveMessage(receive, undefined, context.subscriptions);
    next.onDidDispose(() => {
      if (panel === next)
        panel = undefined;
    }, undefined, context.subscriptions);
  }

  const timer = setInterval(() => {
    if (panel?.visible)
      render();
  }, activityMs);
  const readWhenOpen = () => {
    if (panel)
      void read();
  };
  context.subscriptions.push(
    service.indexChanged(readWhenOpen), vscode.workspace.onDidChangeWorkspaceFolders(readWhenOpen), work.changed(readWhenOpen), intelligence.changed(() => render()), adapter.agentsChanged(() => render()), account.changed(() => render()),
    vscode.window.registerWebviewPanelSerializer(viewType, {
      async deserializeWebviewPanel(restored) {
        attach(restored);
      }
    }),
    vscode.commands.registerCommand('moesis.builder.open', () => {
      if (!panel)
        attach(vscode.window.createWebviewPanel(viewType, 'Project builder', vscode.ViewColumn.Active, { retainContextWhenHidden: true }));
      panel!.reveal();
    }),
    {
      dispose() {
        clearInterval(timer);
        running?.stop.abort();
        panel?.dispose();
      }
    });

  return {
    /** A plan of the builder is at work, in one project or in any. */
    busy: (project?: string) => Boolean(running) && (project === undefined || running!.steps.some(step => step.project === project && ['queued', 'running'].includes(step.state)))
  };
}

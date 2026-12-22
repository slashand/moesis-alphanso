import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { conditionState } from '@moesis/alphanso';
import type { ModelRunRecord, Task } from '@moesis/alphanso';
import * as vscode from 'vscode';
import { objectiveHtml } from './objective-presentation.js';
import type { ObjectivePresentation } from './objective-presentation.js';

const execute = promisify(execFile);
const storageKey = 'moesis.sourceControlObjective.v1';
const commands = ['moesis.checkSourceControlObjective', 'moesis.diffSourceControlObjective', 'moesis.dispatchSourceControlObjective',
  'moesis.graphSourceControlObjective', 'moesis.inspectObjectiveStorage', 'moesis.modelHistory',
  'moesis.refreshSourceControlObjective', 'moesis.startSourceControlObjective'];

/** The immutable committed comparison selected by the developer. */
export interface SourceControlObjective {
  readonly base: string;
  readonly baseRef: string;
  readonly createdAt: string;
  readonly head: string;
  readonly path: string;
  readonly root: string;
}

interface SavedObjective {
  taskId: string;
  scope: SourceControlObjective;
  session?: string;
  resumedAt?: string;
}

async function git(directory: string, args: readonly string[]): Promise<string> {
  const result = await execute('git', ['--no-replace-objects', ...args], {
    cwd: directory,
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('GIT_'))),
      GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: ''
    },
    maxBuffer: 128 * 1024,
    timeout: 8000,
    windowsHide: true
  });
  return result.stdout;
}

async function repositoryRoot(directory: string): Promise<string | undefined> {
  const response = (await git(directory, ['rev-parse', '--show-toplevel'])).trim();
  return isAbsolute(response) ? realpath(response) : undefined;
}

async function selectRepository(folders: readonly vscode.WorkspaceFolder[]): Promise<string | undefined> {
  const choices = await Promise.all(folders.filter(folder => folder.uri.scheme === 'file').map(async folder => {
    const root = await repositoryRoot(folder.uri.fsPath).catch(() => undefined);
    return root && vscode.workspace.getWorkspaceFolder(vscode.Uri.file(root)) ? { label: basename(root), description: root, root } : undefined;
  }));
  const distinct = [...new Map(choices.flatMap(choice => choice ?
    [[process.platform === 'win32' ? choice.root.toLowerCase() : choice.root, choice] as const] : [])).values()];
  if (!distinct.length)
    throw new Error('Open a local Git repository in VS Code and make sure Git is on PATH.');
  if (distinct.length === 1)
    return distinct[0].root;
  return (await vscode.window.showQuickPick(distinct, {
    title: 'Moesis: Choose a repository',
    placeHolder: 'Select the checkout to review'
  }))?.root;
}

function selectedFile(item: unknown): vscode.Uri | undefined {
  if (item instanceof vscode.Uri)
    return item.scheme === 'file' ? item : undefined;
  if (typeof item !== 'object' || item === null || !('resourceUri' in item))
    return undefined;
  const uri = item.resourceUri;
  return uri instanceof vscode.Uri && uri.scheme === 'file' ? uri : undefined;
}

function scopedUri(scope: SourceControlObjective): vscode.Uri {
  const uri = vscode.Uri.file(resolve(scope.root, scope.path));
  const local = relative(scope.root, uri.fsPath).split(sep).join('/');
  if (!vscode.workspace.isTrusted || !isAbsolute(scope.root) || !vscode.workspace.getWorkspaceFolder(uri) ||
    !local || local.startsWith('../') || isAbsolute(local) || local !== scope.path ||
    ![scope.base, scope.head].every(value => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value))) {
    throw new Error('The saved comparison does not belong to the current trusted workspace.');
  }
  return uri;
}

/** Capture only a saved, tracked path from the chosen committed comparison. */
export async function captureSourceControlObjective(item: unknown): Promise<{
  scope: SourceControlObjective;
  uri: vscode.Uri
} | undefined> {
  if (!vscode.workspace.isTrusted)
    throw new Error('Open a trusted Git checkout before starting a review.');
  const selected = selectedFile(item);
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (selected && !vscode.workspace.getWorkspaceFolder(selected)) {
    throw new Error('Choose a file in the active workspace.');
  }
  const root = selected ? await repositoryRoot(resolve(selected.fsPath, '..')) : await selectRepository(folders);
  if (!root)
    return;
  const baseRef = await vscode.window.showInputBox({
    title: 'Base of the committed comparison',
    value: 'HEAD^',
    prompt: 'Enter the local branch or commit that you want to compare with the current checkout'
  });
  if (baseRef === undefined)
    return;
  const [base, head] = await Promise.all([baseRef, 'HEAD'].map(ref =>
    git(root, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]).then(value => value.trim())));
  if (![base, head].every(value => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value))) {
    throw new Error('Git did not return exact commit identities.');
  }
  const changed = await git(root, ['diff', '--name-only', '--diff-filter=AM', '--no-renames', '--no-ext-diff', '--no-textconv', '-z', base, head]);
  const paths = changed.split('\0').filter(Boolean);
  if (!paths.length) {
    await vscode.window.showInformationMessage('No added or modified files in this comparison. Choose a different Base to review a committed change.');
    return;
  }
  const path = selected ? relative(root, selected.fsPath).split(sep).join('/') :
    await vscode.window.showQuickPick(paths, { title: 'Select a changed file for the objective' });
  if (path === undefined)
    return;
  if (path === '..' || path.startsWith('../') || isAbsolute(path) || !paths.includes(path)) {
    throw new Error('Select a file added or modified between the chosen commits.');
  }
  const uri = vscode.Uri.file(resolve(root, path));
  if (!vscode.workspace.getWorkspaceFolder(uri))
    throw new Error('The changed file is outside the active workspace.');
  const entry = await git(root, ['--literal-pathspecs', 'ls-tree', '-z', head, '--', path]);
  if (!/^100(?:644|755) blob [a-f0-9]+\t/.test(entry) || relative(await realpath(root), await realpath(uri.fsPath)).split(sep).join('/') !== path) {
    throw new Error('The change must resolve to a regular committed file inside the checkout.');
  }
  const scope = { base, baseRef, createdAt: new Date().toISOString(), head, path, root };
  if (!await sourceControlScopeCurrent(scope))
    throw new Error('Save and commit the selected file before reviewing this comparison.');
  return { scope, uri };
}

/** Refuse a checkout or source buffer that has moved since capture. */
export async function sourceControlScopeCurrent(scope: SourceControlObjective): Promise<boolean> {
  const uri = scopedUri(scope);
  const dirty = vscode.workspace.textDocuments.some(document => document.uri.toString() === uri.toString() && document.isDirty);
  if (dirty)
    return false;
  const [head, status] = await Promise.all([
    git(scope.root, ['rev-parse', '--verify', 'HEAD']),
    git(scope.root, ['--literal-pathspecs', 'status', '--porcelain=v1', '--', scope.path])
  ]);
  return head.trim() === scope.head && !status.trim();
}

/** Persist and render the existing task and model journal in the extension workspace. */
export function sourceControlObjectiveView(context: vscode.ExtensionContext, adapter: {
  execution(id: string): Promise<ModelRunRecord | undefined>;
  readTask(id: string): Promise<Task | undefined>;
  hasUnresolvedCheck(id: string): boolean;
  reviewRun(id: string, run?: ModelRunRecord): Promise<{
    id: string;
    text: string
  } | undefined>;
  /** Opens a new objective with this text in its composer. Nothing sends it. */
  continueWithAgent(root: string, text: string): Promise<void>;
}) {
  let panel: vscode.WebviewPanel | undefined;
  const session = randomUUID();
  const compareScheme = 'moesis-committed-change';
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(compareScheme, {
    async provideTextDocumentContent(uri) {
      const [id, version] = uri.path.split('/').slice(1);
      const scope = context.workspaceState.get<SourceControlObjective>(`${storageKey}.${id}`);
      if (!scope || !['base', 'head'].includes(version))
        throw new Error('The retained comparison was not found.');
      scopedUri(scope);
      const revision = version === 'base' ? scope.base : scope.head;
      const entry = await git(scope.root, ['--literal-pathspecs', 'ls-tree', '-z', revision, '--', scope.path]);
      if (!entry && version === 'base')
        return '';
      const blob = /^100(?:644|755) blob ([a-f0-9]{40}|[a-f0-9]{64})\t/.exec(entry)?.[1];
      if (!blob)
        throw new Error('The selected revision is not a regular Git blob.');
      return git(scope.root, ['cat-file', 'blob', blob]);
    }
  }));


  async function inspect(record = latest()): Promise<ObjectivePresentation | undefined> {
    if (!record)
      return;
    const { scope, taskId } = record;
    const task = await adapter.readTask(taskId);
    if (!task)
      return;
    const current = await sourceControlScopeCurrent(scope).catch(() => false);
    const run = await adapter.execution(taskId);
    const review = current ? await adapter.reviewRun(taskId, run) : undefined;
    const observed = task.evidence.filter(evidence => evidence.kind === 'tests').at(-1);
    const unresolved = adapter.hasUnresolvedCheck(taskId);
    const testCondition = conditionState(task, 'tests');
    const activity = [{ label: 'Objective opened', detail: scope.path, at: scope.createdAt }];
    if (run) {
      activity.push({ label: 'Agent handoff recorded', detail: run.runId, at: run.startedUtc });
      if (run.state === 'resolved') {
        activity.push({ label: review ? 'Agent review returned' : 'Agent run closed', detail: run.outcome ?? run.state, at: run.updatedUtc });
      }
    }
    if (observed)
      activity.push({
        label: 'Local check observed',
        detail: current ? observed.outcome : 'Earlier comparison',
        at: observed.observedUtc
      });
    if (record.resumedAt)
      activity.push({ label: 'Objective reopened', detail: 'Same comparison and task', at: record.resumedAt });
    const status = !current ? 'Source changed since capture' :
      run?.state === 'active' ? 'Agent review in progress' : run?.state === 'unresolved' ? 'Agent outcome unresolved' :
        testCondition === 'failed' ? 'Local contract check failed' : review ? 'Agent review returned' : 'Ready to review';
    const next = !current ? { command: 'moesis.startSourceControlObjective', title: 'Open a new comparison' } :
      unresolved || observed || run?.state === 'active' || run?.state === 'unresolved'
        ? { command: 'moesis.inspectObjectiveStorage', title: 'Inspect retained activity' }
        : { command: 'moesis.dispatchSourceControlObjective', title: 'Continue with a coding agent' };
    const conditions = task.requiredEvidence.map(kind => `${kind} · ${!current ? 'stale' :
      kind === 'tests' && testCondition === 'passed' ? 'historical report only' : conditionState(task, kind)}`);
    if (unresolved)
      conditions.push('Original check dispatch · unresolved');
    return { taskId, title: task.objective, scope, status, verified: false, review, conditions, activity, next };
  }

  function latest() {
    return context.workspaceState.get<SavedObjective>(storageKey);
  }

  async function show(record = latest()) {
    if (!record) {
      const action = await vscode.window.showInformationMessage('No committed-change objective is saved in this workspace yet.', 'Open a committed change');
      if (action === 'Open a committed change')
        await vscode.commands.executeCommand('moesis.startSourceControlObjective');
      return;
    }
    if (record.session && record.session !== session) {
      record = { ...record, session, resumedAt: new Date().toISOString() };
      await context.workspaceState.update(storageKey, record);
    }
    const model = await inspect(record);
    if (!model)
      throw new Error('The saved objective is unavailable in this workspace.');
    if (!panel) {
      panel = vscode.window.createWebviewPanel('moesis.sourceControlObjective', 'Moesis Objective', vscode.ViewColumn.Active,
        { enableCommandUris: commands, enableScripts: false });
      panel.onDidDispose(() => {
        panel = undefined;
      });
      context.subscriptions.push(panel);
    }
    panel.webview.html = objectiveHtml(model);
    panel.reveal(vscode.ViewColumn.Active);
  }

  return {
    async check(_taskId: string) {
      throw new Error('No registered local check is available for this comparison.');
    },
    async dispatch(taskId: string) {
      const record = context.workspaceState.get<{
        taskId: string;
        scope: SourceControlObjective
      }>(storageKey);
      if (!record || record.taskId !== taskId || !await sourceControlScopeCurrent(record.scope)) {
        throw new Error('The saved Git comparison is no longer current.');
      }
      const task = await adapter.readTask(taskId);
      const { base, head, path, root } = record.scope;
      await adapter.continueWithAgent(root, `${task?.objective ?? `Review ${path}`}\n\nThe change is in ${path}, between the commits ${base} and ${head}.`);
    },
    async diff(taskId: string) {
      const scope = context.workspaceState.get<SourceControlObjective>(`${storageKey}.${taskId}`);
      if (!scope)
        throw new Error('The retained comparison was not found.');
      const file = basename(scope.path);
      await vscode.commands.executeCommand('vscode.diff',
        vscode.Uri.from({ scheme: compareScheme, path: `/${taskId}/base/${file}` }),
        vscode.Uri.from({ scheme: compareScheme, path: `/${taskId}/head/${file}` }),
        `Moesis · ${file} · Base ↔ Change`, { preview: true });
    },
    async save(taskId: string, scope: SourceControlObjective) {
      const record = { taskId, scope, session };
      await context.workspaceState.update(`${storageKey}.${taskId}`, scope);
      await context.workspaceState.update(storageKey, record);
      await show(record);
    },
    graphSource(taskId: string) {
      const scope = context.workspaceState.get<SourceControlObjective>(`${storageKey}.${taskId}`);
      if (!scope)
        throw new Error('The retained comparison was not found.');
      return scopedUri(scope);
    },
    has(taskId: string) {
      return context.workspaceState.get<SourceControlObjective>(`${storageKey}.${taskId}`) !== undefined;
    },
    async select(taskId: string) {
      const scope = context.workspaceState.get<SourceControlObjective>(`${storageKey}.${taskId}`);
      if (!scope)
        throw new Error('The retained comparison was not found.');
      scopedUri(scope);
      const record = { taskId, scope, session };
      await context.workspaceState.update(storageKey, record);
      await show(record);
    },
    inspect, latest, show
  };
}

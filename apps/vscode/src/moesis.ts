import * as vscode from 'vscode';
import { nativeDiagnosticScope, nativeDiagnosticTool } from './verification-progress.js';
import { SavedAnswerStore } from '@moesis/alphanso/project-workspace';
import { openWorkspaceModelJournal, VerificationWorkers } from '@moesis/alphanso';
import { legacyCommands, persistedIdentity } from './compatibility.js';
import { createHash, randomUUID } from 'node:crypto';
import { basename, dirname, resolve } from 'node:path';
import { realpath } from 'node:fs/promises';
import { authorizeTask, conditionState, FileStore, sameSnapshot } from '@moesis/alphanso';
import type { Action, Command, Snapshot, StoreState, Task } from '@moesis/alphanso';
import { activityScope } from './composer-activity.js';
import { agentPlans } from './agent-plans.js';
import type { AgentPlans } from './agent-plans.js';
import { agentTools } from './agent-tools.js';
import { registerModelHistory } from './model-history.js';
import { ownModels } from './own-models.js';
import { ownProviders } from './own-providers.js';
import { engineeringSkills } from './engineering-skills.js';
import { teamProfiles } from './team-profiles.js';
import { workIntelligence } from './work-intelligence.js';
import type { ComposerService } from './composer-service.js';
import type { HandoffLine } from './engineering.js';
import { observeReadContext, registerReadContext } from './read-context.js';
import { captureSourceControlObjective, sourceControlObjectiveView, sourceControlScopeCurrent } from './source-control-objective.js';
import { deploymentContractUnresolved } from './deployment-contract.js';
import { codeGraph } from './code-graph.js';
import { projectIntelligence } from './project-intelligence.js';
import { editorAccess } from './editor-access.js';
import { accountService } from './account.js';
import { registerGuide } from './guide.js';
import { registerProjectBuilder } from './project-builder.js';
import { registerProjectMaps } from './project-map.js';
import { projectWiki } from './project-wiki.js';
import { projectWork, showFailure } from './project-work.js';
import type { ProjectSessionService } from './project-session-service.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
type TaskItem = vscode.TreeItem & {
  taskId?: string
};
type Connection = {
  state: string;
  serverSha256: string;
  analysisTarget: string;
  capabilities: unknown;
  workspaceFolders: unknown
};
function connection(value: unknown): Connection {
  if (!value || typeof value !== 'object' || !('state' in value) || !['Ready', 'Partial'].includes(String(value.state)) ||
    !('serverSha256' in value) || typeof value.serverSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.serverSha256) ||
    !('analysisTarget' in value) || typeof value.analysisTarget !== 'string')
    throw new Error('A connected native service with a known binary identity is required');
  return {
    state: String(value.state), serverSha256: value.serverSha256, analysisTarget: value.analysisTarget,
    capabilities: 'capabilities' in value ? value.capabilities : undefined, workspaceFolders: 'workspaceFolders' in value ? value.workspaceFolders : []
  };
}
/**
 * Changes that record what started work produced, or stop it. Every other change to an objective is new work and is
 * confirmed first.
 */
const followsWork: ReadonlySet<Command['type']> = new Set<Command['type']>(['append-discussion', 'cancel', 'evidence', 'pause', 'snapshot', 'verification']);
/** Every file an objective reads or may change. */
const filesOf = (task: Task): string[] => [task.snapshot.uri, ...task.authority.files, ...(task.workspace?.readContext ?? []).map(item => item.uri)];
const compilerMissing = 'This objective requires a compiler check, and no compiler adapter is active for this file. No result is recorded, so this requirement stays open.';
/** Native UI adapter. Alphanso owns state, authority and evidence; this file parses no language. */
export async function registerMoesis(context: vscode.ExtensionContext, connectionChanged: vscode.Event<void>): Promise<() => Promise<void>> {
  const directory = resolve((context.storageUri ?? context.globalStorageUri).fsPath, persistedIdentity.taskDirectory);
  // The developer's providers, their models and work profiles stand in one configuration for this editor profile. Each
  // project keeps its own objectives.
  const sharedConfiguration = resolve(context.globalStorageUri.fsPath, 'developer-configuration');
  const store = new FileStore(directory, undefined, { sharedConfigurationDirectory: sharedConfiguration });
  // These modules are required for both entry points. Resolve their independent
  // imports alongside configuration adoption, before registering any handlers.
  // This also avoids yielding to queued account and inventory work between imports.
  const [
    { registerSuite },
    { projectSessionService },
    { registerProjectWorkspace },
    { composerService, localOnly },
    { sharedWork },
    { registerEngineering },
    { registerOverview },
    { registerWorkPackages },
  ] = await Promise.all([
    import('./suite.js'),
    import('./project-session-service.js'),
    import('./project-workspace.js'),
    import('./composer-service.js'),
    import('./shared-work.js'),
    import('./engineering.js'),
    import('./overview.js'),
    import('./work-package.js'),
    store.adoptConfiguration().then(result => {
      if (result.conflicts)
        console.warn(`Moesis kept ${result.conflicts} shared configuration entries over this project's differing copies; they are saved under ${resolve(sharedConfiguration, 'conflicts')}.`);
    }, error => console.error('Moesis could not adopt this project\'s providers into the shared configuration', String(error)))
  ]);
  const intelligence = projectIntelligence(context);
  const workbenchAccount = accountService(context, query => guide.follow(query));
  const work = projectWork(context, workbenchAccount);
  const access = () => editorAccess(workbenchAccount.current());
  const visibility = () => void vscode.commands.executeCommand('setContext', 'moesis.costAnalysis', access().costs);
  context.subscriptions.push(workbenchAccount.changed(visibility));
  visibility();
  const graph = codeGraph(context, async uri => {
    const project = await work.projectOf(uri);
    if (project)
      await work.discover(project);
    return (await intelligence.load(uri)).index;
  });
  // The project page registers last; until then nothing continues with an agent.
  let projects: Pick<ProjectSessionService, 'projects'> | undefined;
  let pages: {
    newObjective(identity?: string, draft?: string): Promise<void>
  } | undefined;
  // A question from the guide opens a new objective with the section in its composer. The developer sends it, or not.
  const guide = registerGuide(context, async draft => {
    await pages?.newObjective(undefined, draft);
  });
  const sessionIdentity = randomUUID();
  const unsavedTasks = new Set<string>();
  const changed = new vscode.EventEmitter<TaskItem | undefined>();
  // Another window that removes a saved connection is shown here too.
  const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(sharedConfiguration), 'configuration.json'));
  context.subscriptions.push(watcher, watcher.onDidChange(() => changed.fire(undefined)), watcher.onDidCreate(() => changed.fire(undefined)));
  const contentChanged = new vscode.EventEmitter<vscode.Uri>();
  let pending: Promise<unknown> = Promise.resolve();
  let stopping = false;
  const background = new Set<Promise<unknown>>();
  function track<Result>(operation: Promise<Result>): Promise<Result> {
    background.add(operation);
    void operation.then(() => background.delete(operation), () => background.delete(operation));
    return operation;
  }

  function observe(operation: Promise<unknown>, label: string) {
    track(operation.catch(error => console.error(label, String(error))));
  }
  const editableSource = (document: vscode.TextDocument | undefined) => document &&
    ['file', 'untitled'].includes(document.uri.scheme) && !document.uri.fsPath.includes(persistedIdentity.proposalDirectory) ? document : undefined;
  let source = editableSource(vscode.window.activeTextEditor?.document);
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(editor => {
    const document = editableSource(editor?.document);
    if (document) {
      source = document;
      changed.fire(undefined);
    }
  }));
  const taskUri = (id: string) => vscode.Uri.from({ scheme: persistedIdentity.taskScheme, path: `/tasks/${id}.json` });
  const taskStorageUri = (id: string) => vscode.Uri.from({ scheme: persistedIdentity.taskScheme, path: `/storage/${id}.json` });
  const executionRecord = async (id: string) => {
    const journal = await openWorkspaceModelJournal(directory).inspect();
    return [...journal.records].reverse().find(record => record.taskId === id);
  };
  /** Opens a new objective with this text in its composer. The developer reads it, changes it and sends it. */
  async function continueWithAgent(root: string | undefined, text: string): Promise<void> {
    const project = (await projects?.projects())?.find(item => item.root === root);
    await pages?.newObjective(project?.identity, text);
  }

  /** Confirms new work on an objective, for every file it covers. */
  async function confirmWork(taskId: string) {
    const task = (await store.read()).tasks[taskId];
    if (!task)
      throw new Error('Task is unavailable');
    return work.confirmFiles(filesOf(task));
  }

  /** Confirms new work that names no file yet, in the project of the source in front or else the window's first one. */
  async function confirmHere() {
    const document = source && !source.isClosed ? source : undefined;
    return work.confirmFiles([document && await work.projectOf(document.uri) ? document.uri.toString() : 'untitled:window']);
  }

  async function transact(command: Command, expectedRevision?: number, commandId?: string, validate?: () => Promise<void>, beforePublish?: (state: StoreState) => void): Promise<StoreState> {
    // A change bound to an effect was confirmed when that effect was admitted. This waits outside the queue, so
    // pausing and cancelling stay available meanwhile.
    if (!beforePublish && !followsWork.has(command.type)) {
      if (command.type === 'create')
        await work.confirmFiles(filesOf(command.task));
      else if (command.type === 'create-package')
        await work.confirmFiles(command.items.flatMap(item => filesOf(item.task)));
      else if ('taskId' in command) {
        if (command.type === 'set-read-context')
          await work.confirmFiles(command.readContext.map(item => item.uri));
        await confirmWork(command.taskId);
      }
    }
    const operation = pending.then(async () => {
      const current = await store.read();
      if (!commandId && expectedRevision === undefined && command.type === 'snapshot') {
        if (current.tasks[command.taskId]?.state === 'cancelled')
          return current;
        const uri = command.snapshot.uri;
        const document = vscode.workspace.textDocuments.find(candidate => !candidate.isClosed && candidate.uri.toString() === uri);
        // Queued editor events may arrive out of order. Observe the live document
        // here rather than allowing an older event to restore stale acceptance.
        if (document)
          command = { ...command, snapshot: await snapshot(document, current.tasks[command.taskId]) };
      }
      if (!commandId && expectedRevision === undefined && command.type === 'snapshot' && current.tasks[command.taskId] && sameSnapshot(current.tasks[command.taskId].snapshot, command.snapshot))
        return current;
      if (validate)
        await validate();
      const next = await store.execute({ id: commandId ?? randomUUID(), expectedRevision: expectedRevision ?? current.revision, command }, beforePublish);
      if (command.type === 'create' && command.task.snapshot.uri.startsWith('untitled:'))
        unsavedTasks.add(command.task.id);
      changed.fire(undefined);
      if ('taskId' in command)
        contentChanged.fire(taskUri(command.taskId));
      return next;
    });
    pending = operation.catch(() => undefined);
    return operation;
  }

  async function snapshot(document: vscode.TextDocument, task?: Task): Promise<Snapshot> {
    const native = connection(await vscode.commands.executeCommand('moesis.host.connectionReport', document.uri));
    const version = document.version;
    const sourceSha256 = hash(document.getText());
    const project = await vscode.commands.executeCommand('moesis.host.projectContext', document.uri);
    const selectedContext = task?.workspace?.readContext?.length ? { references: task.workspace.readContext, observations: (await observeReadContext(task)).identity } : undefined;
    const after = connection(await vscode.commands.executeCommand('moesis.host.connectionReport', document.uri));
    const identity = ({ serverSha256, analysisTarget, capabilities, workspaceFolders }: Connection) => JSON.stringify({ serverSha256, analysisTarget, capabilities, workspaceFolders });
    if (document.isClosed || document.version !== version || hash(document.getText()) !== sourceSha256 || identity(native) !== identity(after))
      throw new Error('Source or native service changed during snapshot collection; retry against the current editor');
    return {
      uri: document.uri.toString(), documentVersion: version, sourceSha256,
      toolSha256: native.serverSha256, analysisTarget: native.analysisTarget,
      // The order of these facts is part of every stored identity, so evidence recorded earlier stays comparable.
      contextSha256: hash(JSON.stringify({
        capabilities: native.capabilities, roots: native.workspaceFolders, project,
        ...(selectedContext ? { readContext: selectedContext } : {})
      }))
    };
  }

  async function selectTask(item?: TaskItem): Promise<Task | undefined> {
    const tasks = (await store.read()).tasks;
    if (item?.taskId)
      return tasks[item.taskId];
    const selected = await vscode.window.showQuickPick(Object.values(tasks).map(task => ({ label: task.objective, description: task.state, taskId: task.id })), { title: 'Moesis: Select a verification task' });
    return selected ? tasks[selected.taskId] : undefined;
  }

  /** Whether a compiler check can run for this file. Only a host that says so counts; silence and editor diagnostics do not. */
  async function compilerAvailable(uri: vscode.Uri): Promise<boolean> {
    const { capabilities } = connection(await vscode.commands.executeCommand('moesis.host.connectionReport', uri));
    return Boolean(capabilities) && typeof capabilities === 'object' && (capabilities as {
      authoritativeDiagnostics?: unknown
    }).authoritativeDiagnostics === true;
  }

  async function check(taskId: string) {
    let task = (await store.read()).tasks[taskId];
    if (!task)
      throw new Error('Task is unavailable');
    if (task.snapshot.uri.startsWith('untitled:') && !unsavedTasks.has(task.id))
      throw new Error('This objective references unsaved source from another editor session. Its task data is preserved; create a new objective from a saved source file to resume safely.');
    if (task.state === 'paused' || task.state === 'cancelled')
      throw new Error('Resume an active task before checking');
    await confirmWork(taskId);
    const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(task.snapshot.uri));
    // Without an adapter nothing starts, so no uncertain result is recorded.
    if (!await compilerAvailable(document.uri))
      throw new Error(compilerMissing);
    const current = await snapshot(document, task);
    // A completed diagnostic snapshot can be refreshed, but a paused task never starts work.
    task = (await transact({ type: 'snapshot', taskId, snapshot: current })).tasks[taskId];
    if (task.state === 'review-ready')
      return task;
    authorizeTask(await store.read(), task, 'check', document.uri.toString(), current);
    const dispatched = await guarded(taskId, current, task.prerequisiteSha256, 'check', () => vscode.commands.executeCommand('moesis.host.captureDiagnostics', document.uri));
    const result: unknown = await dispatched.result;
    const fresh = await snapshot(document, task);
    if (JSON.stringify(fresh) !== JSON.stringify(current)) {
      await transact({ type: 'snapshot', taskId, snapshot: fresh });
      throw new Error('Source or service changed during verification; evidence was not accepted');
    }
    if (!result || typeof result !== 'object' || !('kind' in result) || result.kind !== 'full' || !('items' in result) || !Array.isArray(result.items) ||
      !('resultId' in result) || result.resultId !== String(current.documentVersion))
      throw new Error('Native diagnostic response is incomplete or stale');
    const finalState = await store.read();
    const finalTask = finalState.tasks[taskId];
    authorizeTask(finalState, finalTask, 'check', document.uri.toString(), current);
    // Exploratory and plan objectives can inspect diagnostics without adding an
    // undeclared acceptance condition to their durable evidence.
    if (!finalTask.requiredEvidence.includes('compiler'))
      return finalTask;
    const failed = result.items.some(item => item && typeof item === 'object' && 'severity' in item && item.severity === 1);
    return (await transact({
      type: 'verification', taskId, evidence: {
        id: randomUUID(), kind: 'compiler', snapshot: current,
        ...(task.prerequisiteSha256 ? { prerequisiteSha256: task.prerequisiteSha256 } : {}),
        outcome: failed ? 'failed' : 'passed', tool: nativeDiagnosticTool, observedUtc: new Date().toISOString(),
        receipt: JSON.stringify({ scope: nativeDiagnosticScope, response: result })
      }
    })).tasks[taskId];
  }

  async function guarded<Result>(taskId: string, expected: Snapshot, prerequisiteSha256: string | undefined, action: Action,
    start: (state: StoreState, document: vscode.TextDocument) => Result): Promise<{
      result: Result
    }> {
    // Each effect is confirmed again, so a move or a sign-out stops the work before its next one.
    await confirmWork(taskId);
    const operation = pending.then(async () => {
      if (stopping)
        throw new Error('Editor host is detaching; no new effect admitted');
      if (expected.uri.startsWith('untitled:') && !unsavedTasks.has(taskId))
        throw new Error('Unsaved source belongs to another editor session');
      const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(expected.uri));
      const selectedTask = (await store.read()).tasks[taskId];
      const current = await snapshot(document, selectedTask);
      const canonical = selectedTask?.authority.fileKeys ? await fileIdentity(document) : undefined;
      const state = await store.read();
      const task = state.tasks[taskId];
      if (!task || task.authority.fileKeys && task.authority.fileKeys[current.uri] !== canonical || task.prerequisiteSha256 !== prerequisiteSha256 || !sameSnapshot(current, expected) ||
        document.version !== current.documentVersion || hash(document.getText()) !== current.sourceSha256)
        throw new Error('Source, task or prerequisites changed before dispatch');
      authorizeTask(state, task, action, current.uri, current);
      if (stopping)
        throw new Error('Editor host is detaching; no new effect admitted');
      // Return a nested promise: pause and cancel must remain available while the effect runs.
      // The operation starts synchronously after the final guard, before this queue releases.
      return { result: start(state, document) };
    });
    pending = operation.catch(() => undefined);
    return operation;
  }

  context.subscriptions.push(changed, contentChanged);
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(persistedIdentity.taskScheme, {
    onDidChange: contentChanged.event,
    async provideTextDocumentContent(uri) {
      const state = await store.read();
      const id = uri.path.split('/').at(-1)?.replace(/\.json$/, '') ?? '';
      const task = state.tasks[id];
      if (uri.path.startsWith('/storage/') && task) {
        const run = await executionRecord(id);
        const evidence = task.evidence.filter(item => item.kind === 'tests').at(-1);
        return JSON.stringify({
          extension: { id: context.extension.id, version: context.extension.packageJSON.version, root: context.extensionUri.fsPath },
          objective: { id, title: task.objective, store: resolve(directory, 'state.json'), mechanism: 'Alphanso FileStore', owner: 'packages/alphanso/src/store.ts' },
          comparison: { workspaceStorage: (context.storageUri ?? context.globalStorageUri).fsPath, mechanism: 'VS Code workspaceState', key: `moesis.sourceControlObjective.v1.${id}`, owner: 'apps/vscode/src/source-control-objective.ts' },
          earlierModelRun: {
            directory: resolve(directory, 'model-work'), record: run ? resolve(directory, 'model-work', `${run.runId}.json`) : null,
            state: run?.state ?? 'No model run of an earlier version is kept', owner: 'packages/alphanso/src/model-journal.ts'
          },
          alphansoTestObservation: evidence ? {
            state: evidence.outcome, id: evidence.id, store: resolve(directory, 'state.json'),
            owner: 'packages/alphanso/src/store.ts'
          } : null,
          credentials: 'Your coding agent keeps its own sign-in. Moesis keeps its account token in VS Code ExtensionContext.secrets (SecretStorage).'
        }, null, 2);
      }
      return JSON.stringify(task ? { ...task, conditions: task.requiredEvidence.map(kind => ({ kind, state: conditionState(task, kind) })) } : { error: 'Task unavailable' }, null, 2);
    },
  }));
  // This edition owns its commands directly. There is no independent runtime
  // shell to register them earlier or to forward a pending command.
  function register<Item = TaskItem>(name: string, run: (item?: Item) => Promise<unknown>) {
    context.subscriptions.push(vscode.commands.registerCommand(name, async (item?: Item) => {
      try {
        return await run(item);
      }
      catch (error) {
        await showFailure(error);
        return undefined;
      }
    }));
  }
  register('moesis.newTask', async () => {
    let document = editableSource(vscode.window.activeTextEditor?.document);
    if (document)
      await work.confirmFiles([document.uri.toString()]);
    if (!document) {
      const selected = await vscode.window.showOpenDialog({
        title: 'Choose a source file to review',
        openLabel: 'Review file',
        canSelectFiles: true,
        canSelectFolders: false,
        canSelectMany: false,
        defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri
      });
      if (!selected?.length)
        return;
      document = editableSource(await vscode.workspace.openTextDocument(selected[0]));
      if (!document)
        throw new Error('Choose a local source file in your workspace.');
    }
    const current = await snapshot(document);
    const task: Task = {
      id: randomUUID(), objective: `Review: ${basename(document.uri.fsPath) || 'untitled source'}`,
      policy: 'review', authority: { actions: ['inspect', 'check'], files: [document.uri.toString()], egress: 'denied' },
      state: 'planning', snapshot: current, requiredEvidence: ['review'], evidence: []
    };
    await transact({ type: 'create', task });
    return task;
  });
  const sourceControlView = sourceControlObjectiveView(context, {
    execution: executionRecord,
    hasUnresolvedCheck: id => deploymentContractUnresolved(context, id),
    continueWithAgent: (root, text) => continueWithAgent(root, text),
    readTask: async id => (await store.read()).tasks[id],
    reviewRun: async (id, observedRun) => {
      const task = (await store.read()).tasks[id];
      const plan = task?.workspace?.plan;
      if (!task || !plan)
        return undefined;
      const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(task.snapshot.uri));
      if (!sameSnapshot(task.snapshot, await snapshot(document, task)))
        return undefined;
      const run = observedRun ?? await executionRecord(id);
      if (!run || run.state !== 'resolved')
        return undefined;
      const returned = [...run.entries].reverse().find(entry => entry.type === 'observed' &&
        entry.outcome === 'returned' && entry.effect?.kind === 'plan');
      if (!returned?.effect || !sameSnapshot(returned.effect.snapshot, task.snapshot) ||
        returned.effect.inputSha256 !== hash(JSON.stringify({ text: plan })) ||
        returned.effect.prerequisiteSha256 !== task.prerequisiteSha256)
        return undefined;
      return { id: run.runId, text: plan };
    }
  });
  register<unknown>('moesis.startSourceControlObjective', async item => {
    const captured = await captureSourceControlObjective(item);
    if (!captured)
      return;
    await work.confirmFiles([captured.uri.toString()]);
    const document = await vscode.workspace.openTextDocument(captured.uri);
    const objective = await vscode.window.showInputBox({
      title: 'Engineering objective',
      value: `Review the changes to ${basename(captured.scope.path)}`,
      validateInput: value => value.trim().length > 0 && value.trim().length <= 300 ? undefined : 'Enter an objective of 1–300 characters.'
    });
    if (!objective)
      return;
    const task: Task = {
      id: randomUUID(), objective: objective.trim(),
      policy: 'plan', authority: { actions: ['inspect'], files: [document.uri.toString()], egress: 'denied' },
      state: 'planning', snapshot: await snapshot(document), requiredEvidence: ['review'], evidence: []
    };
    await transact({ type: 'create', task }, undefined, undefined, async () => {
      if (!await sourceControlScopeCurrent(captured.scope) || !sameSnapshot(task.snapshot, await snapshot(document))) {
        throw new Error('The selected change moved while opening the objective.');
      }
    });
    await sourceControlView.save(task.id, captured.scope);
    changed.fire(undefined);
    return task;
  });
  register('moesis.refreshSourceControlObjective', async () => {
    await sourceControlView.show();
    changed.fire(undefined);
  });
  register<string>('moesis.dispatchSourceControlObjective', async id => {
    if (typeof id !== 'string')
      throw new Error('An objective identity is required.');
    await sourceControlView.dispatch(id);
  });
  register<string>('moesis.diffSourceControlObjective', async id => {
    if (typeof id !== 'string')
      throw new Error('An objective identity is required.');
    await sourceControlView.diff(id);
  });
  register<string>('moesis.checkSourceControlObjective', async id => {
    if (typeof id !== 'string')
      throw new Error('An objective identity is required.');
    await sourceControlView.check(id);
  });
  register<string>('moesis.selectSourceControlObjective', async id => {
    if (typeof id !== 'string')
      throw new Error('An objective identity is required.');
    await sourceControlView.select(id);
    changed.fire(undefined);
  });
  register<string>('moesis.graphSourceControlObjective', async id => {
    if (typeof id !== 'string')
      throw new Error('Open a committed-change objective first.');
    await graph.open(sourceControlView.graphSource(id));
  });
  register<string>('moesis.inspectObjectiveStorage', async id => {
    const taskId = typeof id === 'string' ? id : sourceControlView.latest()?.taskId;
    if (!taskId || !(await store.read()).tasks[taskId]) {
      await vscode.window.showInformationMessage('Open a committed-change objective to inspect where its work is saved.');
      return;
    }
    const document = await vscode.workspace.openTextDocument(taskStorageUri(taskId));
    await vscode.window.showTextDocument(document, { preview: true });
  });
  register('moesis.check', async item => {
    const task = await selectTask(item);
    return task ? check(task.id) : undefined;
  });
  register('moesis.inspect', async item => {
    const task = await selectTask(item);
    if (task)
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(taskUri(task.id)), { preview: true });
  });
  for (const action of ['pause', 'resume', 'cancel'] as const)
    register(`moesis.${action}`, async item => {
      const task = await selectTask(item);
      return task ? transact(action === 'pause' ? { type: action, taskId: task.id, reason: 'Paused by the developer' } : { type: action, taskId: task.id }) : undefined;
    });
  for (const [previous, current] of Object.entries(legacyCommands))
    context.subscriptions.push(vscode.commands.registerCommand(previous, (...argumentsList: unknown[]) => vscode.commands.executeCommand(current, ...argumentsList)));
  async function fileIdentity(document: vscode.TextDocument) {
    const canonical = document.uri.scheme === 'file' ? await realpath(document.uri.fsPath) : document.uri.toString();
    return hash(document.uri.scheme === 'untitled' ? `${sessionIdentity}:${canonical}` : process.platform === 'win32' && document.uri.scheme === 'file' ? canonical.toLowerCase() : canonical);
  }

  async function edit(taskId: string, document: vscode.TextDocument, expected: Snapshot, proposedText: string,
    reviewed: {
      document: vscode.TextDocument;
      version: number;
      sha256: string;
      prerequisiteSha256?: string
    }): Promise<boolean> {
    await confirmWork(taskId);
    const operation = pending.then(async () => {
      const editor = await vscode.window.showTextDocument(document, { preview: false });
      const current = await snapshot(document, (await store.read()).tasks[taskId]);
      const canonical = await fileIdentity(document);
      const state = await store.read();
      const task = state.tasks[taskId];
      if (!task || !sameSnapshot(current, expected) || document.version !== current.documentVersion || hash(document.getText()) !== current.sourceSha256)
        throw new Error('Stale source or context before the native editor transaction');
      if (task.authority.fileKeys?.[current.uri] !== canonical)
        throw new Error('Canonical source changed or no host file claim was granted');
      authorizeTask(state, task, 'edit', current.uri, current);
      if (task.prerequisiteSha256 !== reviewed.prerequisiteSha256)
        throw new Error('Task prerequisite acceptance changed before the edit');
      if (reviewed.document.isClosed || reviewed.document.version !== reviewed.version || hash(reviewed.document.getText()) !== reviewed.sha256 || hash(proposedText) !== reviewed.sha256)
        throw new Error('Reviewed proposal changed before the native editor transaction; review the current diff again');
      // Palette pause/cancel and native writes share this queue. The native editor
      // also rejects a transaction if the document changes while it is applied.
      return editor.edit(builder => builder.replace(new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), proposedText), { undoStopBefore: true, undoStopAfter: true });
    });
    pending = operation.catch(() => undefined);
    return operation;
  }
  registerReadContext(context, { confirmWork, read: () => store.read(), transact, snapshot });
  const workers = new VerificationWorkers({
    read: () => store.read(), check: taskId => {
      if (stopping)
        return Promise.reject(new Error('Moesis is shutting down'));
      return track(check(taskId));
    }, changed: () => changed.fire(undefined)
  });
  context.subscriptions.push(workers, changed.event(() => workers.wake()), vscode.commands.registerCommand('moesis.workers', async (enabled: boolean, concurrency = 1) => {
    if (typeof enabled !== 'boolean')
      throw new Error('Choose Start or Stop workers in the Suite');
    if (enabled) {
      const open = await Promise.all((vscode.workspace.workspaceFolders ?? []).map(folder => work.projectOf(folder.uri)));
      const answers = await Promise.allSettled(open.filter(item => item !== undefined).map(item => work.confirm(item)));
      // Each check is confirmed for its own files. Workers do not start at all when no open project allows new work.
      const held = answers.find(item => item.status === 'rejected');
      if (held && answers.every(item => item.status === 'rejected'))
        throw held.reason;
    }
    workers.configure(enabled, concurrency);
    return workers.status();
  }), vscode.commands.registerCommand('moesis.workerStatus', async () => {
    const state = await store.read();
    return { ...workers.status(), tasks: Object.fromEntries(Object.keys(state.tasks).map(taskId => [taskId, workers.inspect(state, taskId)])) };
  }), vscode.commands.registerCommand('moesis.retryVerification', async (taskId: unknown) => {
    if (stopping || !vscode.workspace.isTrusted)
      throw new Error('Verification retry requires an active trusted workspace');
    if (typeof taskId !== 'string')
      throw new Error('Choose an existing objective to retry verification');
    return workers.requestRetry(await store.read(), taskId);
  }));
  const history = registerModelHistory(context, directory, async () => Object.fromEntries(Object.values((await store.read()).tasks).map(task => [task.id, task.objective])));
  const agentsChanged = new vscode.EventEmitter<void>();
  context.subscriptions.push(agentsChanged);
  let composing: ComposerService | undefined;
  let plans: AgentPlans | undefined;
  // The composer registers below; until then the Tools page names no project.
  let projectPolicy: NonNullable<Parameters<typeof registerSuite>[1]['project']> = async () => undefined;
  const suite = await registerSuite(context, {
    read: () => store.read(), transact, snapshot, fileIdentity, check, compilerAvailable, confirmWork, edit, source: () => source?.isClosed ? undefined : source,
    accountHas: feature => workbenchAccount.has(feature), project: () => projectPolicy(), changed: changed.event,
    agents: async () => (await composing?.agents.list())?.map(item => item.label) ?? [], earlierRuns: () => history.counts(),
    async continueWithAgent(task) {
      const uri = vscode.Uri.parse(task.snapshot.uri);
      const project = await work.projectOf(uri);
      await continueWithAgent(project?.root, project ? `${task.objective}\n\nFile: ${vscode.workspace.asRelativePath(uri, false)}` : task.objective);
    }
  });
  const projectService = projectSessionService(context, intelligence, work, { directory, read: () => store.read() });
  const team = teamProfiles(context, workbenchAccount);
  const tools = agentTools(context, projectService, work, async () => await composing?.agents.toolsOffered() ?? false);
  // Skills name the profiles that receive them; the profiles are read only when the Skills page is drawn.
  const skills = engineeringSkills(context, () => providers.profiles());
  const providers = ownProviders(context, { read: () => store.read(), transact }, skills);
  const models = ownModels(context, providers, projectService);
  const scope = () => activityScope(vscode.env.machineId, workbenchAccount.current());
  const composer = composerService(context, projectService, { scope, tools: tools.server, team: async () => access().teams ? team.profiles(false) : [], models });
  context.subscriptions.push(team.changed(composer.invalidate), workbenchAccount.changed(composer.invalidate));
  composing = composer;
  projectPolicy = async () => {
    const chosen = await projectService.project();
    if (!chosen || !vscode.workspace.isTrusted)
      return undefined;
    const { permission } = await composer.selection(chosen.identity);
    return { name: chosen.name, permission, permissionLabel: (await composer.summary(chosen.identity)).permissionLabel };
  };
  const shared = sharedWork(context, workbenchAccount, projectService);
  const facts = workIntelligence(context, projectService, work);
  const wiki = projectWiki(context, projectService, work);
  const maps = registerProjectMaps(context, projectService, wiki, workbenchAccount);
  // The engineering page registers below; until then the project page shows no handoff.
  let handoffs: HandoffLine | undefined;
  let savedAnswers: SavedAnswerStore | undefined;
  const projectWorkspace = registerProjectWorkspace(context, projectService, composer, workbenchAccount.managed, shared, work, {
    scope, workflow: project => plans?.workflow(project),
    handoffs: () => handoffs, intelligence: facts, pictures: workbenchAccount.pictures, plan: workbenchAccount.current, viewAs: workbenchAccount.viewAs,
    loadChoices: (workbenchAccount as { loadChoices?(): Promise<void> }).loadChoices,
    savedAnswers: () => {
      const home = projectService.homes().alphanso.path;
      return savedAnswers = savedAnswers?.home === home ? savedAnswers : new SavedAnswerStore(home);
    }
  });
  const engineering = registerEngineering(context, {
    account: workbenchAccount, service: projectService, shared, work, openSession: projectWorkspace.openSession, intelligence: facts, maps, wiki,
    agents: { composer, models, own: providers, plans: () => plans, team, tools }, agentsChanged: agentsChanged.event, skills
  });
  handoffs = engineering.handoffs;
  context.subscriptions.push(workbenchAccount.changed(projectWorkspace.refresh));
  projects = projectService;
  pages = projectWorkspace;
  context.subscriptions.push(handoffs.changed(projectWorkspace.refresh));
  context.subscriptions.push(team.changed(() => agentsChanged.fire()), composer.agents.changed(() => agentsChanged.fire()));
  // Deterministic analysis starts with the window; saved inputs and Git state refresh the index.
  intelligence.startObserving();
  registerOverview(context, {
    account: workbenchAccount, composer, engineering, voice: composer.voice, work,
    service: projectService, workspace: projectWorkspace, strategy: composer.summary, used: projectWorkspace.used,
    openLegacy: id => sourceControlView.has(id) ? sourceControlView.select(id) : suite.openObjective(id),
    changed: changed.event
  });
  registerWorkPackages(context, { confirmHere, read: () => store.read(), transact, snapshot, fileIdentity });
  const planAgents = async () => (await composer.rows('')).filter(item => item.available && item.id !== localOnly).map(({ id, label }) => ({ id, label }));
  const builder = registerProjectBuilder(context, {
    account: workbenchAccount, agents: planAgents, agentsChanged: agentsChanged.event, delegate: projectWorkspace.delegate, intelligence: facts, openSession: projectWorkspace.openSession, planned: project => plans?.busy(project) ?? false, service: projectService,
    wiki, work
  });
  plans = agentPlans({
    agents: planAgents, elsewhere: builder.busy,
    delegate: projectWorkspace.delegate, scope, notify: () => {
      agentsChanged.fire();
      projectWorkspace.workflowChanged();
    }
  });
  context.subscriptions.push({ dispose: () => plans?.dispose() });
  work.beforeMove(async active => {
    if (plans?.busy() || builder.busy() || projectWorkspace.questionBusy())
      return 'A coding agent is still working in this window. Let it finish or stop it before asking for the move.';
    const running = active && (await projectService.engineering().sessions.list(active.identity)).sessions.some(item => item.evidence.some(run => run.outcome === 'running'));
    return running ? `A check is still recorded as running in ${active.name}. Open that project and let it finish before asking for the move.` : undefined;
  });
  const refreshConnection = () => {
    if (stopping)
      return;
    observe((async () => {
      const native: unknown = await vscode.commands.executeCommand('moesis.host.connectionReport');
      if (!native || typeof native !== 'object' || !('state' in native) || !['Ready', 'Partial'].includes(String(native.state)))
        return;
      connection(native);
      for (const task of Object.values((await store.read()).tasks)) {
        if (stopping)
          break;
        if (task.state === 'cancelled')
          continue;
        if (task.snapshot.uri.startsWith('untitled:') && !unsavedTasks.has(task.id))
          continue;
        try {
          const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(task.snapshot.uri));
          await transact({ type: 'snapshot', taskId: task.id, snapshot: await snapshot(document, task) });
        } catch (error) {
          await transact({ type: 'pause', taskId: task.id, reason: `Source cannot be revalidated: ${String(error)}` });
        }
      }
    })(), 'Moesis connection refresh:');
  };
  context.subscriptions.push(connectionChanged(refreshConnection));
  const contextWatchers = new Map<string, vscode.FileSystemWatcher>();
  let watcherRefresh: Promise<void> = Promise.resolve();
  function synchronizeContextWatchers() {
    watcherRefresh = watcherRefresh.then(async () => {
      if (stopping)
        return;
      const tasks = Object.values((await store.read()).tasks);
      const references = new Map(tasks.filter(task => task.state !== 'cancelled').flatMap(task =>
        (task.workspace?.readContext ?? []).map(reference => [reference.uri, reference] as const)));
      for (const [uri, watcher] of contextWatchers)
        if (!references.has(uri)) {
          watcher.dispose();
          contextWatchers.delete(uri);
        }
      for (const uri of references.keys())
        if (!contextWatchers.has(uri)) {
          const path = vscode.Uri.parse(uri).fsPath;
          const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(dirname(path), basename(path)));
          const refresh = () => {
            if (stopping)
              return;
            observe((async () => {
              for (const task of Object.values((await store.read()).tasks)) {
                if (stopping)
                  break;
                if (task.state === 'cancelled' || !task.workspace?.readContext?.some(reference => reference.uri === uri))
                  continue;
                const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(task.snapshot.uri));
                await transact({ type: 'snapshot', taskId: task.id, snapshot: await snapshot(document, task) });
              }
            })(), 'Moesis read context refresh:');
          };
          watcher.onDidChange(refresh);
          watcher.onDidCreate(refresh);
          watcher.onDidDelete(refresh);
          contextWatchers.set(uri, watcher);
        }
    }).catch(error => console.error('Moesis read context watchers:', String(error)));
    track(watcherRefresh);
  }
  context.subscriptions.push(changed.event(synchronizeContextWatchers), {
    dispose() {
      for (const watcher of contextWatchers.values())
        watcher.dispose();
      contextWatchers.clear();
    }
  });
  synchronizeContextWatchers();
  context.subscriptions.push(vscode.workspace.onDidChangeTextDocument(event => {
    if (stopping || !event.contentChanges.length)
      return;
    observe((async () => {
      const state = await store.read();
      for (const task of Object.values(state.tasks)) {
        if (stopping)
          break;
        if ((task.snapshot.uri === event.document.uri.toString() || task.workspace?.readContext?.some(reference => reference.uri.toLowerCase() === event.document.uri.toString().toLowerCase())) && task.state !== 'cancelled' &&
          (event.document.uri.scheme !== 'untitled' || unsavedTasks.has(task.id))) {
          const primary = task.snapshot.uri === event.document.uri.toString() ? event.document : await vscode.workspace.openTextDocument(vscode.Uri.parse(task.snapshot.uri));
          await transact({ type: 'snapshot', taskId: task.id, snapshot: await snapshot(primary, task) });
        }
      }
    })(), 'Moesis snapshot refresh:');
  }));
  // Read at activation to surface corrupt/newer state rather than silently resetting it.
  try {
    await store.read();
  } catch (error) {
    console.error('Moesis store unavailable:', String(error));
  }
  refreshConnection();
  const stop = async () => {
    stopping = true;
    workers.dispose();
    // Finish already admitted local transactions before a normal host exit.
    // Abrupt process loss still fails closed; this never steals an existing claim.
    await Promise.allSettled([...background]);
    await pending;
  };
  return stop;
}

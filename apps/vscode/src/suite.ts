import * as vscode from 'vscode';
import { openDocumentIdentities } from './document-tabs.js';
import { persistedIdentity } from './compatibility.js';
import { createHash, randomUUID } from 'node:crypto';
import { authorizeTask, conditionState, sameSnapshot, taskBlockers } from '@moesis/alphanso';
import type { Command, Snapshot, StoreState, Task } from '@moesis/alphanso';
import { suiteHtml } from './suite-html.js';
import type { HostConnection } from '@moesis/protocol/host';
import { decodeSuiteRequest } from './suite-protocol.js';
import type { SuiteRequest } from './suite-protocol.js';
import { taskImpactReport } from './impact-projection.js';
import { testEvidence } from './test-evidence.js';
import { acceptanceReport } from './acceptance-report.js';
import { assessEngineeringIntent, engineeringObjectives, engineeringDeliverables, engineeringImpacts, taskIntentCorrectionReference } from '@moesis/alphanso';

type Proposal = {
  id: string;
  taskId: string;
  snapshot: Snapshot;
  base: string;
  uri: string;
  status: 'staged' | 'applying' | 'applied' | 'result-observed' | 'rejected' | 'conflict';
  resultingSha256?: string;
  reason?: string;
  reviewedVersion?: number;
  prerequisiteSha256?: string;
  observation?: {
    sourceSha256: string;
    bufferDirty: boolean;
    observedUtc: string
  }
};
type SuiteAdapter = {
  read(): Promise<StoreState>;
  transact(command: Command, expectedRevision?: number, commandId?: string): Promise<StoreState>;
  snapshot(document: vscode.TextDocument, task?: Task): Promise<Snapshot>;
  fileIdentity(document: vscode.TextDocument): Promise<string>;
  source(): vscode.TextDocument | undefined;
  check(taskId: string): Promise<Task>;
  /** Whether a compiler check can run for this file. When it cannot, the requirement stays open and nothing is started. */
  compilerAvailable(uri: vscode.Uri): Promise<boolean>;
  /** Confirms that new work on this objective may start. Throws before anything has started. */
  confirmWork(taskId: string): Promise<unknown>;
  edit(taskId: string, document: vscode.TextDocument, expected: Snapshot, proposedText: string,
    reviewed: {
      document: vscode.TextDocument;
      version: number;
      sha256: string;
      prerequisiteSha256?: string
    }): Promise<boolean>;
  changed: vscode.Event<unknown>;
  /** The selected project and the permission its questions and checks use. Undefined without an open project. */
  project?(): Promise<{
    name: string;
    permission: string;
    permissionLabel: string
  } | undefined>;
  /** Names of the coding agents on this computer. */
  agents(): Promise<readonly string[]>;
  /** Opens a new objective with the text of this one in its composer. Nothing sends it. */
  continueWithAgent(task: Task): Promise<void>;
  /** How many model runs of an earlier version are kept for each objective. */
  earlierRuns(): Promise<Readonly<Record<string, number>>>;
  /** Whether the Moesis account service currently confirms a feature for this account. Unknown or unreachable is false. */
  accountHas?(feature: string): Promise<boolean>;
};
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const maximumJournalBytes = 4 * 1024 * 1024;
const maximumProposalBytes = 256000;
const maximumProposals = 100;
const maximumListedProblems = 5;
/** Custom workbench surrounds native source/diff editors; Alphanso remains the state authority. */
export async function registerSuite(context: vscode.ExtensionContext, adapter: SuiteAdapter) {
  let panel: vscode.WebviewPanel | undefined;
  let activeTaskId: string | undefined;
  let serial: Promise<unknown> = Promise.resolve();
  let publicationSequence = 0;
  let backgroundPublicationPending = false;
  let backgroundPublicationRunning = false;
  const requests = new Map<string, string>();
  const committedIntentReferences = new Map<string, string | null>();
  const pendingPreviews = new Map<string, number>();
  async function showPreview(uri: vscode.Uri) {
    const identity = uri.toString();
    pendingPreviews.set(identity, (pendingPreviews.get(identity) ?? 0) + 1);
    try {
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), { preview: false, viewColumn: vscode.ViewColumn.Beside });
    }
    finally {
      const remaining = pendingPreviews.get(identity)! - 1;
      if (remaining)
        pendingPreviews.set(identity, remaining); else
        pendingPreviews.delete(identity);
    }
  }
  const impactPreviews = new Map<string, string>();
  const impactReports = new Map<string, ReturnType<typeof taskImpactReport>>();
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider('moesis-impact', {
    provideTextDocumentContent(uri) {
      const content = impactPreviews.get(uri.toString());
      if (!content)
        throw new Error('Impact preview expired; inspect the objective again');
      return content;
    },
  }));
  async function inspectImpact(taskId?: string) {
    const state = await adapter.read();
    if (taskId !== undefined && typeof taskId !== 'string')
      throw new Error('Expected an objective identity');
    const selected = taskId ?? (await vscode.window.showQuickPick(Object.values(state.tasks).map(task => ({ label: task.objective, taskId: task.id })),
      { title: 'Moesis: Inspect affected objectives and verification gaps' }))?.taskId;
    if (!selected)
      return;
    const task = state.tasks[selected];
    if (!task)
      throw new Error('Objective is unavailable');
    const uri = vscode.Uri.parse(task.snapshot.uri);
    const existing = vscode.workspace.textDocuments.find(document => !document.isClosed && document.uri.toString() === uri.toString());
    if (uri.scheme !== 'file' && !existing)
      throw new Error('This objective references unsaved source from another editor session; its facts are preserved');
    if (!task.authority.actions.includes('inspect') || !task.authority.files.includes(uri.toString()))
      throw new Error('Source inspection is outside this objective scope');
    const document = existing ?? await vscode.workspace.openTextDocument(uri);
    const current = await adapter.snapshot(document, task);
    const fileKey = task.authority.fileKeys?.[current.uri];
    if (fileKey && fileKey !== await adapter.fileIdentity(document))
      throw new Error('Canonical source identity changed; inspect the current objective scope');
    const report = taskImpactReport(state, selected, current, await vscode.commands.getCommands(true));
    if ((await adapter.read()).revision !== state.revision || !sameSnapshot(current, await adapter.snapshot(document, task)))
      throw new Error('Source or task graph changed during inspection; refresh the objective and retry');
    const formatted = JSON.stringify(report, null, 2) + '\n';
    if (Buffer.byteLength(formatted) > 2 * 1024 * 1024)
      throw new Error('Impact presentation exceeds 2 MiB; no task data was changed');
    const opened = openDocumentIdentities();
    for (const key of impactPreviews.keys())
      if (!opened.has(key) && !pendingPreviews.has(key))
        impactPreviews.delete(key);
    if (impactPreviews.size >= 16)
      throw new Error('Close an impact report before opening another');
    const preview = vscode.Uri.from({ scheme: 'moesis-impact', path: `/${randomUUID()}.json` });
    impactPreviews.set(preview.toString(), formatted);
    if (!impactReports.has(selected) && impactReports.size >= 16)
      impactReports.delete(impactReports.keys().next().value!);
    impactReports.set(selected, report);
    await showPreview(preview);
    return { uri: preview.toString(), report };
  }
  const acceptanceScheme = 'moesis-acceptance';
  const acceptanceReports = new Map<string, string>();
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(acceptanceScheme, {
    provideTextDocumentContent(uri) {
      const content = acceptanceReports.get(uri.toString());
      if (!content)
        throw new Error('Acceptance report expired; open it from the objective again');
      return content;
    },
  }));
  /** Opens the objective's acceptance report beside the workbench, read-only. Plans that grant acceptance-report include it. */
  async function openAcceptanceReport(taskId: string) {
    if (!await adapter.accountHas?.('acceptance-report'))
      throw new Error('Acceptance reports are included in Moesis Pro and above. Your objectives and their evidence are unchanged.');
    await adapter.confirmWork(taskId);
    const content = acceptanceReport(await adapter.read(), taskId, new Date().toISOString());
    const uri = vscode.Uri.from({ scheme: acceptanceScheme, path: `/objective-${taskId}.acceptance.md`, fragment: hash(content).slice(0, 16) });
    const open = openDocumentIdentities();
    for (const key of acceptanceReports.keys())
      if (!open.has(key) && !pendingPreviews.has(key))
        acceptanceReports.delete(key);
    if (!acceptanceReports.has(uri.toString()) && acceptanceReports.size >= 16)
      throw new Error('Close an acceptance report before opening another');
    acceptanceReports.set(uri.toString(), content);
    await showPreview(uri);
    return { uri: uri.toString() };
  }
  const proposalDirectory = vscode.Uri.joinPath(context.storageUri ?? context.globalStorageUri, persistedIdentity.proposalDirectory);
  const { proposalKey } = persistedIdentity;
  const proposals = new Map<string, Proposal>(Object.entries(context.workspaceState.get<Record<string, Proposal>>(proposalKey, {})));
  const facts = new Map<string, {
    snapshot: Snapshot;
    position: {
      line: number;
      character: number
    };
    hover: string[];
    outline: {
      name: string;
      kind: number;
      line: number
    }[];
    project: unknown
  }>();
  const baseUri = (id: string) => vscode.Uri.from({ scheme: persistedIdentity.proposalScheme, path: `/${id}.txt` });
  let proposalWarning: string | undefined;
  async function saveProposals() {
    const journal = Object.fromEntries(proposals);
    if (Buffer.byteLength(JSON.stringify(journal)) > maximumJournalBytes)
      throw new Error('Proposal journal exceeds 4 MiB; existing changes have been preserved');
    await context.workspaceState.update(proposalKey, journal);
  }

  function observe(document: vscode.TextDocument) {
    return { sourceSha256: hash(document.getText()), bufferDirty: document.isDirty, observedUtc: new Date().toISOString() };
  }
  // Never replay a possibly applied edit after a host crash. Reconciliation is read-only.
  for (const proposal of proposals.values())
    if (proposal.status === 'applying') {
      const document = await Promise.resolve(vscode.workspace.openTextDocument(vscode.Uri.parse(proposal.snapshot.uri))).catch(() => undefined);
      proposal.observation = document ? observe(document) : undefined;
      proposal.status = proposal.resultingSha256 && proposal.observation?.sourceSha256 === proposal.resultingSha256 ? 'result-observed' : 'conflict';
      proposal.reason = 'Interrupted edit: current buffer observed without replay. Matching text does not prove which operation wrote it; inspect and reverify source.';
    }
  try {
    await saveProposals();
  }
  catch (error) {
    proposalWarning = `Proposal journal was preserved but recovery observations could not be saved: ${String(error)}`;
  }
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(persistedIdentity.proposalScheme, {
    provideTextDocumentContent(uri) {
      return proposals.get(uri.path.slice(1).replace(/\.txt$/, ''))?.base ?? '';
    },
  }));
  function engineeringIntent(task: Task) {
    try {
      return assessEngineeringIntent({
        objective: task.objective, policy: task.policy,
        ...(task.workspace?.intentCorrection ? { correction: task.workspace.intentCorrection } : {})
      });
    }
    catch {
      return { status: 'unavailable', reason: 'This preserved objective is outside the bounded strategy assessment contract. Its text and engineering state remain available.' };
    }
  }

  /** What the Tools page says is possible now. Problems are the editor's own for the active file, and never a build result. */
  async function toolFacts() {
    const document = adapter.source();
    const trusted = vscode.workspace.isTrusted;
    const reported = document && trusted ? vscode.languages.getDiagnostics(document.uri)
      .filter(item => item.severity === vscode.DiagnosticSeverity.Error || item.severity === vscode.DiagnosticSeverity.Warning)
      .sort((left, right) => left.severity - right.severity || left.range.start.line - right.range.start.line) : [];
    return {
      trusted, project: await adapter.project?.().catch(() => undefined),
      compiler: Boolean(document) && await adapter.compilerAvailable(document!.uri).catch(() => false),
      ...(document && trusted ? {
        problems: {
          file: vscode.workspace.asRelativePath(document.uri),
          errors: reported.filter(item => item.severity === vscode.DiagnosticSeverity.Error).length,
          warnings: reported.filter(item => item.severity === vscode.DiagnosticSeverity.Warning).length,
          items: reported.slice(0, maximumListedProblems).map(item => ({
            severity: item.severity === vscode.DiagnosticSeverity.Error ? 'error' : 'warning', line: item.range.start.line + 1,
            message: item.message.slice(0, 300), source: item.source?.slice(0, 60)
          }))
        }
      } : {}),
      agents: await adapter.agents().catch(() => [])
    };
  }

  async function publish(requestId?: string, message?: string, error = false, committedIntentReference?: string | null) {
    if (!panel)
      return;
    const sequence = ++publicationSequence;
    let state: StoreState;
    try {
      state = await adapter.read();
    }
    catch (failure) {
      await panel.webview.postMessage({ type: 'fault', message: `Local state is unavailable and has been preserved: ${String(failure)}` });
      return;
    }
    const native = await vscode.commands.executeCommand<HostConnection>('moesis.host.connectionReport', adapter.source()?.uri);
    await panel.webview.postMessage({
      type: 'state', sequence, requestId, ...(committedIntentReference === undefined ? {} : { committedIntentReference }), message: message ?? proposalWarning, error: error || Boolean(proposalWarning), model: {
        revision: state.revision, activeTaskId, engineeringIntentChoices: { objectives: engineeringObjectives, deliverables: engineeringDeliverables, impacts: engineeringImpacts }, workers: await vscode.commands.executeCommand('moesis.workerStatus'), earlierRuns: await adapter.earlierRuns().catch(() => ({})), tasks: await Promise.all(Object.values(state.tasks).map(async task => ({
          ...task, blockers: taskBlockers(state, task),
          engineeringIntent: engineeringIntent(task), intentCorrectionReference: taskIntentCorrectionReference(task.workspace?.intentCorrection),
          tests: testEvidence(task),
          compilerMissing: task.requiredEvidence.includes('compiler') && !await adapter.compilerAvailable(vscode.Uri.parse(task.snapshot.uri)).catch(() => false),
          scopedFiles: task.authority.files.map(file => vscode.workspace.asRelativePath(vscode.Uri.parse(file), false)),
          conditions: task.requiredEvidence.map(kind => ({ kind, state: conditionState(task, kind) }))
        }))),
        source: adapter.source() ? {
          uri: adapter.source()!.uri.toString(), name: adapter.source()!.fileName, version: adapter.source()!.version,
          identity: hash(JSON.stringify([adapter.source()!.uri.toString(), adapter.source()!.version]))
        } : undefined,
        connection: native,
        proposals: [...proposals.values()].map(({ base, ...proposal }) => proposal),
        facts: Object.fromEntries([...facts].map(([taskId, value]) => [taskId, { ...value, stale: !state.tasks[taskId] || !sameSnapshot(value.snapshot, state.tasks[taskId].snapshot) }])),
        impacts: Object.fromEntries([...impactReports].map(([taskId, report]) => [taskId, {
          stale: report.storeRevision !== state.revision || !state.tasks[taskId] || !sameSnapshot(report.plan.snapshot, state.tasks[taskId].snapshot),
          graphSha256: report.plan.graphSha256, incomplete: report.plan.incomplete, truncated: report.plan.truncated,
          impacted: report.plan.impacted.filter(entry => entry.nodeId.startsWith('task:')).map(entry => ({
            taskId: entry.nodeId.slice(5), depth: entry.depth,
            path: entry.pathNodeIds.filter(id => id.startsWith('task:')).map(id => id.slice(5))
          })),
          checks: report.plan.recommendations.map(entry => ({ kind: entry.kind, state: entry.state })),
          gaps: report.plan.scopeGaps, missingWorkflows: report.plan.adapterGaps.length,
        }])),
        toolFacts: await toolFacts()
      }
    });
  }

  async function taskFor(taskId: string): Promise<Task> {
    const task = (await adapter.read()).tasks[taskId];
    if (!task)
      throw new Error('Task is unavailable');
    activeTaskId = taskId;
    return task;
  }
  /** Collapse unsolicited event bursts into one in-flight read and one latest refresh.
   * Explicit request receipts still publish directly, retaining their exact ACK identity. */
  function refreshInBackground() {
    if (!panel)
      return;
    backgroundPublicationPending = true;
    if (backgroundPublicationRunning)
      return;
    backgroundPublicationRunning = true;
    void (async () => {
      try {
        while (backgroundPublicationPending && panel) {
          backgroundPublicationPending = false;
          await publish();
        }
      } catch (error) {
        backgroundPublicationPending = false;
        console.error('Suite refresh:', String(error));
      }
      finally {
        backgroundPublicationRunning = false;
      }
    })();
  }

  async function showDiff(proposal: Proposal) {
    await vscode.commands.executeCommand('vscode.diff', baseUri(proposal.id), vscode.Uri.parse(proposal.uri), 'Moesis proposed change — edit the right side', { preview: false });
  }

  async function stage(task: Task) {
    const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(task.snapshot.uri));
    const current = await adapter.snapshot(document, task);
    const base = document.getText();
    if (hash(base) !== current.sourceSha256)
      throw new Error('Source changed before staging the diff');
    authorizeTask(await adapter.read(), task, 'edit', document.uri.toString(), current);
    const other = Object.values((await adapter.read()).tasks).find(candidate => candidate.id !== task.id && candidate.state !== 'cancelled' &&
      candidate.authority.actions.includes('edit') && candidate.authority.files.includes(current.uri));
    if (other)
      throw new Error(`File is claimed by ${other.objective}. Cancel that task before transferring its edit claim.`);
    if (proposals.size >= maximumProposals)
      throw new Error('Proposal retention bound reached; checkpoint required');
    const id = randomUUID();
    const uri = vscode.Uri.joinPath(proposalDirectory, `${id}.txt`);
    if (Buffer.byteLength(base) > maximumProposalBytes)
      throw new Error('Source exceeds the single-file proposal bound');
    const proposal: Proposal = {
      id, taskId: task.id, snapshot: current, base, uri: uri.toString(), status: 'staged',
      ...(task.prerequisiteSha256 ? { prerequisiteSha256: task.prerequisiteSha256 } : {})
    };
    if (Buffer.byteLength(JSON.stringify({ ...Object.fromEntries(proposals), [id]: proposal })) > maximumJournalBytes)
      throw new Error('Proposal journal exceeds 4 MiB; existing changes have been preserved');
    await vscode.workspace.fs.createDirectory(proposalDirectory);
    if ((await vscode.workspace.fs.readDirectory(proposalDirectory)).length >= maximumProposals)
      throw new Error('Proposal directory retention bound reached; existing drafts have been preserved');
    await vscode.workspace.fs.writeFile(uri, Buffer.from(base));
    proposals.set(id, proposal);
    try {
      await saveProposals();
    }
    catch (error) {
      proposals.delete(id);
      throw error;
    }
    await showDiff(proposal);
    return proposal;
  }

  async function apply(proposal: Proposal) {
    if (proposal.status !== 'staged')
      throw new Error('Only a staged change can apply; interrupted or conflicting changes require a new proposal');
    const task = await taskFor(proposal.taskId);
    if (task.prerequisiteSha256 !== proposal.prerequisiteSha256)
      throw new Error('Prerequisite acceptance changed; create a new proposal after reviewing current facts');
    const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(proposal.snapshot.uri));
    const candidate = await vscode.workspace.openTextDocument(vscode.Uri.parse(proposal.uri));
    const proposedText = candidate.getText();
    const reviewed = { document: candidate, version: candidate.version, sha256: hash(proposedText), prerequisiteSha256: task.prerequisiteSha256 };
    if (Buffer.byteLength(proposedText) > maximumProposalBytes || proposedText === proposal.base)
      throw new Error('Edit the proposed source before applying; source bound is 256 KB');
    const current = await adapter.snapshot(document, task);
    if (!sameSnapshot(current, proposal.snapshot))
      throw new Error('Source or native context changed; the proposal remains inspectable but cannot overwrite current edits');
    authorizeTask(await adapter.read(), task, 'edit', current.uri, current);
    proposal.status = 'applying';
    proposal.resultingSha256 = reviewed.sha256;
    proposal.reviewedVersion = reviewed.version;
    await saveProposals();
    let applied: boolean;
    try {
      applied = await adapter.edit(task.id, document, proposal.snapshot, proposedText, reviewed);
    }
    catch (failure) {
      proposal.observation = observe(document);
      proposal.status = proposal.observation.sourceSha256 === proposal.snapshot.sourceSha256 ? 'rejected' : 'conflict';
      proposal.reason = `Edit did not complete: ${String(failure)}`;
      await saveProposals();
      throw failure;
    }
    proposal.observation = observe(document);
    proposal.status = applied && hash(document.getText()) === proposal.resultingSha256 ? 'applied' : 'conflict';
    if (!applied && proposal.observation.sourceSha256 === proposal.snapshot.sourceSha256)
      proposal.status = 'rejected';
    proposal.reason = proposal.status === 'applied' ? 'Applied to the editor buffer; save and Git actions remain separate' : 'The editor changed or rejected the transaction; inspect current source';
    await saveProposals();
    await adapter.transact({ type: 'snapshot', taskId: task.id, snapshot: await adapter.snapshot(document, task) });
    if (proposal.status !== 'applied')
      throw new Error(proposal.reason);
    if (task.requiredEvidence.includes('compiler') && await adapter.compilerAvailable(document.uri))
      await adapter.check(task.id);
    return proposal;
  }

  async function perform(request: SuiteRequest) {
    const state = await adapter.read();
    const readonly = ['ready', 'refresh', 'source', 'inspect', 'diff', 'acceptance-report', 'agent', 'agents', 'model-history', 'tool-problems', 'tool-project'].includes(request.action);
    if (!readonly && state.revision !== request.expectedRevision)
      throw new Error('Workspace changed. Review the refreshed state and retry your action.');
    if (request.action === 'ready' || request.action === 'refresh')
      return;
    if (request.action === 'agents')
      return vscode.commands.executeCommand('moesis.agents.open');
    if (request.action === 'tool-problems')
      return vscode.commands.executeCommand('workbench.actions.view.problems');
    if (request.action === 'tool-project')
      return vscode.commands.executeCommand('moesis.project.open');
    if (request.action === 'workers')
      return vscode.commands.executeCommand('moesis.workers', request.enabled, request.concurrency);
    if (request.action === 'model-history')
      return vscode.commands.executeCommand('moesis.modelHistory');
    if (request.action === 'read-context')
      return vscode.commands.executeCommand('moesis.readContext', request.taskId);
    if (request.action === 'work-package-template')
      return vscode.commands.executeCommand('moesis.newWorkPackage');
    if (request.action === 'work-package-review')
      return vscode.commands.executeCommand('moesis.reviewWorkPackage');
    if (request.action === 'impact')
      return inspectImpact(request.taskId);
    if (request.action === 'acceptance-report')
      return openAcceptanceReport(request.taskId);
    if (request.action === 'objective') {
      const document = adapter.source();
      if (!document || !['file', 'untitled'].includes(document.uri.scheme))
        throw new Error('Open an editable source document before creating an objective');
      if (hash(JSON.stringify([document.uri.toString(), document.version])) !== request.sourceIdentity)
        throw new Error('Selected source changed; review the refreshed source scope before creating the objective');
      const current = await adapter.snapshot(document);
      if (request.policy === 'implement') {
        const claim = Object.values(state.tasks).find(task => task.state !== 'cancelled' && task.authority.actions.includes('edit') && task.authority.files.includes(current.uri));
        if (claim)
          throw new Error(`Source already claimed by ${claim.objective}; cancel that task before transferring its edit claim`);
      }
      const requiredEvidence = request.policy === 'plan' ? ['plan' as const] : [...new Set([...request.requiredEvidence, 'review' as const])];
      const task: Task = {
        id: randomUUID(), objective: request.objective, policy: request.policy,
        authority: { actions: request.policy === 'implement' ? ['inspect', 'check', 'edit'] : ['inspect', 'check'], files: [current.uri], fileKeys: { [current.uri]: await adapter.fileIdentity(document) }, egress: 'denied' },
        state: 'planning', snapshot: current, requiredEvidence, evidence: [], workspace: { plan: '', notes: [] }, prerequisites: request.prerequisites ?? []
      };
      await adapter.transact({ type: 'create', task }, request.expectedRevision, request.id);
      activeTaskId = task.id;
      if (requiredEvidence.includes('compiler') && await adapter.compilerAvailable(document.uri) && !taskBlockers(await adapter.read(), task).length)
        await adapter.check(task.id);
      return task;
    }
    if (request.action === 'apply' || request.action === 'diff') {
      const proposal = proposals.get(request.proposalId);
      if (!proposal)
        throw new Error('Proposal is unavailable');
      return request.action === 'diff' ? showDiff(proposal) : apply(proposal);
    }
    if (!('taskId' in request))
      throw new Error('Missing task action');
    const task = await taskFor(request.taskId);
    if (request.action === 'task-intent')
      return adapter.transact({ type: 'set-task-intent', taskId: task.id, correction: request.correction, expectedCorrection: request.expectedCorrection }, request.expectedRevision, request.id);
    if (request.action === 'facts') {
      const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(task.snapshot.uri));
      const current = await adapter.snapshot(document, task);
      authorizeTask(await adapter.read(), task, 'inspect', current.uri, current);
      const editor = vscode.window.visibleTextEditors.find(candidate => candidate.document.uri.toString() === current.uri);
      const position = editor?.selection.active ?? new vscode.Position(0, 0);
      const [hover, symbols, project] = await Promise.all([
        vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', document.uri, position),
        vscode.commands.executeCommand<(vscode.DocumentSymbol | vscode.SymbolInformation)[]>('vscode.executeDocumentSymbolProvider', document.uri),
        vscode.commands.executeCommand('moesis.host.projectContext', document.uri),
      ]);
      if (!sameSnapshot(current, await adapter.snapshot(document, task)))
        throw new Error('Source changed during native inspection; inspect again against the current snapshot');
      const outline: {
        name: string;
        kind: number;
        line: number
      }[] = [];
      function append(entries: (vscode.DocumentSymbol | vscode.SymbolInformation)[]) {
        for (const entry of entries) {
          outline.push({ name: entry.name, kind: entry.kind, line: ('location' in entry ? entry.location.range : entry.range).start.line });
          if ('children' in entry)
            append(entry.children);
        }
      }
      append(symbols ?? []);
      const result = {
        snapshot: current, position: { line: position.line, character: position.character },
        hover: (hover ?? []).flatMap(item => item.contents.map(content => typeof content === 'string' ? content : content.value)), outline, project
      };
      facts.set(task.id, result);
      return result;
    }
    if (request.action === 'agent')
      return adapter.continueWithAgent(task);
    if (request.action === 'source')
      return vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.parse(task.snapshot.uri)), { preview: false });
    if (request.action === 'inspect')
      return vscode.commands.executeCommand('moesis.inspect', { taskId: task.id });
    if (request.action === 'check')
      return adapter.check(task.id);
    if (request.action === 'worker-retry')
      return vscode.commands.executeCommand('moesis.retryVerification', task.id);
    if (request.action === 'propose') {
      await adapter.confirmWork(task.id);
      return stage(task);
    }
    if (request.action === 'plan' || request.action === 'note')
      return adapter.transact(request.action === 'plan'
        ? { type: 'plan', taskId: task.id, text: request.text }
        : { type: 'note', taskId: task.id, id: randomUUID(), text: request.text, observedUtc: new Date().toISOString() }, request.expectedRevision, request.id);
    if (request.action === 'review') {
      await adapter.confirmWork(task.id);
      const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(task.snapshot.uri));
      const current = await adapter.snapshot(document, task);
      if (!sameSnapshot(task.snapshot, current))
        throw new Error('Source changed; refresh compiler evidence before recording review');
      const kind = task.policy === 'plan' ? 'plan' : 'review';
      if (kind === 'plan' && !task.workspace?.plan.trim())
        throw new Error('Save an actionable plan before accepting it');
      return adapter.transact({
        type: 'verification', taskId: task.id, evidence: {
          id: randomUUID(), kind, snapshot: current,
          ...(task.prerequisiteSha256 ? { prerequisiteSha256: task.prerequisiteSha256 } : {}),
          outcome: 'passed', tool: 'Explicit developer review in Moesis', observedUtc: new Date().toISOString(),
          ...(kind === 'plan' ? { artifactSha256: hash(task.workspace?.plan ?? '') } : {}),
          receipt: kind === 'plan' ? 'Developer accepted the saved plan. This does not implement an application objective.' : 'Developer recorded source review for this snapshot. Tests and visual checks remain independently required.'
        }
      }, request.expectedRevision, request.id);
    }
    return adapter.transact(request.action === 'pause' ? { type: 'pause', taskId: task.id, reason: 'Paused by the developer in Moesis' } : { type: request.action, taskId: task.id }, request.expectedRevision, request.id);
  }

  async function receive(value: unknown) {
    let request: SuiteRequest | undefined;
    try {
      request = decodeSuiteRequest(value);
      const fingerprint = hash(JSON.stringify(request));
      if (requests.has(request.id)) {
        if (requests.get(request.id) !== fingerprint)
          throw new Error('Request identity reused with different content');
        const committedIntentReference = committedIntentReferences.get(request.id);
        if (request.action === 'task-intent' && !committedIntentReferences.has(request.id))
          throw new Error('This interpretation request did not commit; your draft is preserved. Review it and submit a new request.');
        await publish(request.id, 'This request was already handled; state refreshed', false, committedIntentReference);
        return { ...(committedIntentReference === undefined ? {} : { committedIntentReference }) };
      }
      if (requests.size >= 10000)
        throw new Error('Request bound reached; reopen the workspace tab');
      requests.set(request.id, fingerprint);
      const result = await perform(request);
      const committedIntentReference = request.action === 'task-intent' ? taskIntentCorrectionReference(request.correction) : undefined;
      if (committedIntentReference !== undefined)
        committedIntentReferences.set(request.id, committedIntentReference);
      const message = request.action === 'ready' || request.action === 'refresh' ? undefined
        : request.action === 'task-intent' ? 'Saved provisional interpretation. Permissions, worker approvals and verification evidence are unchanged.'
          : request.action === 'worker-retry' ? 'Requested one verification retry within the enabled worker scheduler. Completion and acceptance are reported separately.'
            : request.action === 'acceptance-report' ? 'Opened the acceptance report beside the workbench.'
              : request.action === 'agent' ? 'Opened a new objective with this text. Read it, then send it yourself.' : 'Saved local result';
      await publish(request.id, message, false, committedIntentReference);
      return { result, ...(committedIntentReference === undefined ? {} : { committedIntentReference }) };
    } catch (error) {
      // A request that could not be read is answered too, or the page would wait for it with its forms locked.
      const unread = value && typeof value === 'object' && 'id' in value && typeof value.id === 'string' && value.id.length <= 100 ? value.id : undefined;
      await publish(request?.id ?? unread, String(error), true);
      return { error: String(error) };
    }
  }

  function open(section = 'tasks', taskId?: string) {
    if (panel) {
      panel.reveal();
      void panel.webview.postMessage({ type: 'navigate', section, taskId });
      if (taskId)
        refreshInBackground();
      return;
    }
    requests.clear();
    committedIntentReferences.clear();
    panel = vscode.window.createWebviewPanel('moesis.workbench', 'Moesis', vscode.ViewColumn.Active,
      {
        enableCommandUris: ['moesis.openCodeGraph', 'moesis.newTask', 'moesis.startSourceControlObjective', 'moesis.refreshSourceControlObjective'],
        enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')]
      });
    const currentPanel = panel;
    const nonce = randomUUID().replace(/-/g, '');
    const script = panel.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, 'media', 'suite.js'));
    const style = panel.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, 'media', 'suite.css'));
    const brandUri = (name: string) => currentPanel.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, 'media', name)).toString();
    panel.webview.html = suiteHtml(currentPanel.webview.cspSource, nonce, script.toString(), style.toString(), section,
      { moesisLogo: brandUri('moesis-logo.png'), alphansoLogo: brandUri('alphanso-logo.png'), favicon: brandUri('moesis-favicon.ico') }, taskId);
    currentPanel.onDidDispose(() => {
      if (panel === currentPanel)
        panel = undefined;
    });
    currentPanel.webview.onDidReceiveMessage(value => {
      serial = serial.then(() => receive(value), () => receive(value));
    }, undefined, context.subscriptions);
  }
  context.subscriptions.push(vscode.commands.registerCommand('moesis.workbench.open', () => open()),
    vscode.commands.registerCommand('moesis.impact', inspectImpact),
    adapter.changed(refreshInBackground));
  context.subscriptions.push(vscode.languages.onDidChangeDiagnostics(event => {
    const active = adapter.source()?.uri.toString();
    if (active && event.uris.some(uri => uri.toString() === active))
      refreshInBackground();
  }));
  return {
    async openObjective(taskId: string) {
      await taskFor(taskId);
      open('tasks', taskId);
    }
  };
}

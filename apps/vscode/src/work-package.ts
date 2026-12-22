import * as vscode from 'vscode';
import { openDocumentIdentities } from './document-tabs.js';
import { showFailure } from './project-work.js';
import { createHash, randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { applyCommand, decodeWorkPackageProposal, sameSnapshot } from '@moesis/alphanso';
import type { Command, Snapshot, StoreState, Task, TaskPolicy, WorkPackageProposal } from '@moesis/alphanso';

type Adapter = {
  /** Confirms that new work may start in this window's project. */
  confirmHere(): Promise<unknown>;
  read(): Promise<StoreState>;
  transact(command: Command, expectedRevision: number, commandId: string, validate: () => Promise<void>): Promise<StoreState>;
  snapshot(document: vscode.TextDocument): Promise<Snapshot>;
  fileIdentity(document: vscode.TextDocument): Promise<string>
};
type Binding = {
  uri: vscode.Uri;
  policy: TaskPolicy;
  profileId?: string
};
type TestReview = {
  proposal: unknown;
  bindings: readonly Binding[];
  accept: boolean;
  beforeCommit?: () => Promise<void>
};
const policies: TaskPolicy[] = ['inspect', 'plan', 'implement', 'review'];

/** Explicit creation of scoped task groups. A proposal supplies neither authority nor execution. */
export function registerWorkPackages(context: vscode.ExtensionContext, adapter: Adapter) {
  let busy = false;
  const previews = new Map<string, string>();
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider('moesis-work-package', {
    provideTextDocumentContent(uri) {
      const content = previews.get(uri.toString());
      if (!content)
        throw new Error('Work package review expired');
      return content;
    },
  }));
  async function template() {
    const proposal: WorkPackageProposal = {
      schemaVersion: 1, nodes: [
        { key: 'contract', objective: 'Review the actual source contract and failure cases', requiredEvidence: ['plan'], dependsOn: [] },
        { key: 'implementation', objective: 'Implement and verify the reviewed behavior', requiredEvidence: ['compiler', 'review'], dependsOn: ['contract'] },
      ]
    };
    const document = await vscode.workspace.openTextDocument({ language: 'json', content: JSON.stringify(proposal, null, 2) + '\n' });
    await vscode.window.showTextDocument(document, { preview: false });
    return { uri: document.uri.toString() };
  }

  async function source(binding: Binding) {
    if (!policies.includes(binding.policy) || binding.uri.scheme !== 'file' || binding.uri.authority)
      throw new Error('Choose a local saved source and a supported task policy');
    const canonical = vscode.Uri.file(await realpath(binding.uri.fsPath));
    if (!(await stat(canonical.fsPath)).isFile())
      throw new Error('A work package source must be a regular file');
    const document = await vscode.workspace.openTextDocument(canonical);
    const fileKey = await adapter.fileIdentity(document);
    for (const candidate of vscode.workspace.textDocuments)
      if (candidate.isDirty && candidate.uri.scheme === 'file' &&
        await adapter.fileIdentity(candidate) === fileKey)
        throw new Error('Save source edits before reviewing a work package');
    if (!['file', 'untitled'].includes(document.uri.scheme) || document.isDirty)
      throw new Error('Choose a saved source file');
    const snapshot = await adapter.snapshot(document);
    return { document, fileKey, snapshot };
  }

  async function review(test?: TestReview) {
    if (busy || !vscode.workspace.isTrusted)
      throw new Error('Work package review requires a trusted workspace with no other package review');
    busy = true;
    try {
      await adapter.confirmHere();
      const activeDocument = vscode.window.activeTextEditor?.document;
      const proposalDocument = test?.proposal !== undefined ? undefined : activeDocument?.languageId === 'json' ? activeDocument :
        (await vscode.window.showQuickPick(vscode.workspace.textDocuments.filter(document => !document.isClosed && document.languageId === 'json' &&
          ['file', 'untitled'].includes(document.uri.scheme)).map(document => ({ label: document.fileName, document })),
          { title: 'Moesis: Choose the work package JSON proposal' }))?.document;
      if (!test && !proposalDocument)
        throw new Error('Open the work package JSON proposal before reviewing it');
      const proposalText = proposalDocument?.getText();
      const proposalVersion = proposalDocument?.version;
      const proposal = decodeWorkPackageProposal(test?.proposal !== undefined ? test.proposal : proposalText);
      const state = await adapter.read();
      const packageId = randomUUID();
      const identities = new Map(proposal.nodes.map(node => [node.key, randomUUID()]));
      const items: Extract<Command, {
        type: 'create-package'
      }>['items'][number][] = [];
      const captured: Awaited<ReturnType<typeof source>>[] = [];
      if (test && test.bindings.length !== proposal.nodes.length)
        throw new Error('Every package node requires an explicit native source and policy binding');
      for (const [index, node] of proposal.nodes.entries()) {
        let binding = test?.bindings[index];
        if (!binding) {
          const selected = await vscode.window.showOpenDialog({
            title: `Moesis: Source for ${node.key}`, canSelectFiles: true, canSelectFolders: false,
            canSelectMany: false, filters: { 'Source files': ['*'] }, openLabel: 'Bind source to task'
          });
          if (!selected?.[0])
            return { accepted: false };
          const policy = (await vscode.window.showQuickPick(policies.map(policy => ({
            label: policy, policy,
            description: policy === 'implement' ? 'Inspect, compiler checks and unsaved single-file edits' : 'Inspect and compiler checks; no edits'
          })), { title: `Moesis: Policy for ${node.key}` }))?.policy;
          if (!policy)
            return { accepted: false };
          const profile = await vscode.window.showQuickPick([{ label: 'No captured work profile', profileId: undefined as string | undefined },
          ...Object.values(state.configuration.profiles).filter(profile => profile.intent === policy).map(profile => ({ label: profile.label, profileId: profile.id }))],
            { title: `Moesis: Work profile for ${node.key}` });
          if (!profile)
            return { accepted: false };
          binding = { uri: selected[0], policy, profileId: profile.profileId };
        }
        if (binding.policy === 'plan' && (node.requiredEvidence.length !== 1 || node.requiredEvidence[0] !== 'plan'))
          throw new Error(`Plan node ${node.key} must declare only plan acceptance; revise its proposal or choose another policy`);
        const capturedSource = await source(binding);
        captured.push(capturedSource);
        const task: Task = {
          id: identities.get(node.key)!, objective: node.objective, policy: binding.policy, state: 'planning',
          authority: {
            actions: binding.policy === 'implement' ? ['inspect', 'check', 'edit'] : ['inspect', 'check'], files: [capturedSource.snapshot.uri],
            fileKeys: { [capturedSource.snapshot.uri]: capturedSource.fileKey }, egress: 'denied'
          }, snapshot: capturedSource.snapshot,
          requiredEvidence: binding.policy === 'plan' ? ['plan'] : [...new Set([...node.requiredEvidence, 'review' as const])], evidence: [],
          workspace: { plan: '', notes: [] }, prerequisites: node.dependsOn.map(key => identities.get(key)!)
        };
        items.push({ key: node.key, task, ...(binding.profileId ? { profileId: binding.profileId } : {}) });
      }
      const command: Command = { type: 'create-package', packageId, items };
      const commandId = randomUUID();
      applyCommand(state, { id: commandId, expectedRevision: state.revision, command });
      const opened = openDocumentIdentities();
      for (const identity of previews.keys())
        if (!opened.has(identity))
          previews.delete(identity);
      if (previews.size >= 8)
        throw new Error('Close a work package review before opening another');
      const uri = vscode.Uri.from({ scheme: 'moesis-work-package', path: `/${packageId}.json` });
      previews.set(uri.toString(), JSON.stringify({
        role: 'reviewed-work-package-creation', proposal, command,
        scope: 'Create these tasks atomically. Group membership grants no parent authority or aggregate acceptance. Each source, policy, profile and prerequisite is explicit. No model request, program execution, source edit or plan acceptance occurs. Existing enabled verification workers may check admitted tasks under their displayed check grants.'
      }, null, 2) + '\n');
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), { preview: false, viewColumn: vscode.ViewColumn.Beside });
      const accepted = test ? test.accept : (await vscode.window.showInformationMessage('Create the reviewed work package?', {
        modal: true,
        detail: `${items.length} tasks with separately displayed sources, policies and acceptance criteria. The complete package is open in read-only JSON. No source is edited or model dispatched by creation.`
      }, 'Create reviewed tasks')) === 'Create reviewed tasks';
      if (!accepted)
        return { accepted: false, uri: uri.toString() };
      await test?.beforeCommit?.();
      if (!vscode.workspace.isTrusted || (await adapter.read()).revision !== state.revision || proposalDocument &&
        (proposalDocument.isClosed || proposalDocument.version !== proposalVersion || proposalDocument.getText() !== proposalText))
        throw new Error('Proposal, trust or task store changed during package review; review again');
      const after = await adapter.transact(command, state.revision, commandId, async () => {
        if (!vscode.workspace.isTrusted || proposalDocument && (proposalDocument.isClosed || proposalDocument.version !== proposalVersion ||
          proposalDocument.getText() !== proposalText))
          throw new Error('Proposal or trust changed before package admission');
        for (const [index, entry] of captured.entries()) {
          const fresh = await source({ uri: entry.document.uri, policy: items[index].task.policy });
          if (fresh.fileKey !== entry.fileKey || !sameSnapshot(fresh.snapshot, entry.snapshot))
            throw new Error('A bound source changed during package review; review again');
        }
        // Check all buffers together after asynchronous collection, inside the
        // native task-write queue. Later edits are independently guarded effects.
        for (const entry of captured)
          if (entry.document.isClosed || entry.document.isDirty || entry.document.version !== entry.snapshot.documentVersion ||
            createHash('sha256').update(entry.document.getText()).digest('hex') !== entry.snapshot.sourceSha256)
            throw new Error('A bound source changed before package admission');
      });
      return { accepted: true, uri: uri.toString(), packageId, tasks: items.map(item => after.tasks[item.task.id]) };
    } finally {
      busy = false;
    }
  }
  for (const [name, action] of [['moesis.newWorkPackage', template], ['moesis.reviewWorkPackage', () => review()]] as const)
    context.subscriptions.push(vscode.commands.registerCommand(name, async () => {
      try {
        return await action();
      } catch (error) {
        await showFailure(error);
        return undefined;
      }
    }));
}

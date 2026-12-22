import * as vscode from 'vscode';
import { openDocumentIdentities } from './document-tabs.js';
import { showFailure } from './project-work.js';
import { createHash, randomUUID } from 'node:crypto';
import { open, realpath, stat } from 'node:fs/promises';
import { decodeReadContextReferences, sameSnapshot } from '@moesis/alphanso';
import type { Command, ReadContextReference, Snapshot, StoreState, Task } from '@moesis/alphanso';

const maximumBytes = 16384;
const canonicalKey = (path: string) => process.platform === 'win32' ? path.toLowerCase() : path;
const digest = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
type CapturedFile = ReadContextReference & {
  text: string
};
type Observation = {
  uri: string;
  state: 'current' | 'changed' | 'unavailable';
  sourceSha256?: string;
  byteLength?: number
};

async function rejectDirtyAliases(canonical: string) {
  for (const document of vscode.workspace.textDocuments) {
    if (document.isClosed || !document.isDirty || document.uri.scheme !== 'file')
      continue;
    const documentPath = await realpath(document.uri.fsPath).catch(() => document.uri.fsPath);
    if (canonicalKey(documentPath) === canonicalKey(canonical))
      throw new Error('Save selected read context before reviewing it');
  }
}

async function captureFile(uri: vscode.Uri): Promise<CapturedFile> {
  if (uri.scheme !== 'file' || uri.authority || uri.query || uri.fragment)
    throw new Error('Choose a local saved text file');
  const canonical = await realpath(uri.fsPath);
  if (vscode.Uri.file(canonical).authority)
    throw new Error('Read context must resolve to a local file');
  await rejectDirtyAliases(canonical);
  const file = await open(canonical, 'r');
  try {
    const before = await file.stat();
    if (!before.isFile() || before.size > maximumBytes)
      throw new Error('Read context requires regular text files within 16 KiB total');
    const buffer = Buffer.alloc(before.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const read = await file.read(buffer, offset, buffer.length - offset, offset);
      if (!read.bytesRead)
        break;
      offset += read.bytesRead;
    }
    const after = await file.stat();
    if (offset !== before.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || before.ino !== after.ino ||
      canonicalKey(await realpath(uri.fsPath)) !== canonicalKey(canonical))
      throw new Error('Read context changed while it was being captured');
    const bytes = buffer.subarray(0, offset);
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (text.includes('\0'))
      throw new Error('Read context must be UTF8 text without NUL characters');
    await rejectDirtyAliases(canonical);
    const pathInformation = await stat(canonical);
    if (pathInformation.ino !== before.ino || pathInformation.size !== before.size || pathInformation.mtimeMs !== before.mtimeMs || pathInformation.ctimeMs !== before.ctimeMs)
      throw new Error('Read context path changed during capture');
    return { uri: vscode.Uri.file(canonical).toString(), sourceSha256: digest(bytes), byteLength: bytes.length, text };
  } finally {
    await file.close();
  }
}

/** A reference is reviewed input, never an edit, execution or egress grant. */
export async function observeReadContext(task: Task): Promise<{
  identity: Observation[];
  files: CapturedFile[];
  available: boolean
}> {
  const references = decodeReadContextReferences(task.workspace?.readContext ?? []);
  const identity: Observation[] = [];
  const files: CapturedFile[] = [];
  for (const reference of references) {
    try {
      const captured = await captureFile(vscode.Uri.parse(reference.uri));
      const current = canonicalKey(captured.uri) === canonicalKey(reference.uri) && captured.sourceSha256 === reference.sourceSha256 && captured.byteLength === reference.byteLength;
      identity.push({ uri: reference.uri, state: current ? 'current' : 'changed', sourceSha256: captured.sourceSha256, byteLength: captured.byteLength });
      if (current)
        files.push(captured);
    } catch {
      identity.push({ uri: reference.uri, state: 'unavailable' });
    }
  }
  return { identity, files, available: identity.every(entry => entry.state === 'current') };
}

type Adapter = {
  /** Confirms that new work on this objective may start, before anything is asked of the developer. */
  confirmWork(taskId: string): Promise<unknown>;
  read(): Promise<StoreState>;
  transact(command: Command, expectedRevision?: number): Promise<StoreState>;
  snapshot(document: vscode.TextDocument, task?: Task): Promise<Snapshot>
};

export function registerReadContext(context: vscode.ExtensionContext, adapter: Adapter) {
  const previews = new Map<string, string>();
  let busy = false;
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider('moesis-read-context', {
    provideTextDocumentContent(uri) {
      const value = previews.get(uri.toString());
      if (value === undefined)
        throw new Error('Read context review expired');
      return value;
    },
  }));
  async function review(taskId: string, uris: readonly vscode.Uri[], decide: () => Promise<boolean>) {
    if (!vscode.workspace.isTrusted || busy)
      throw new Error('Read context requires a trusted workspace and no active context review');
    busy = true;
    try {
      const state = await adapter.read();
      const task = state.tasks[taskId];
      if (!task || task.state === 'cancelled' || !task.authority.actions.includes('inspect'))
        throw new Error('Choose an active objective with source inspection authority');
      if (uris.length > 3)
        throw new Error('Select at most three read context files');
      const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(task.snapshot.uri));
      const primaryPath = document.uri.scheme === 'file' ? canonicalKey(await realpath(document.uri.fsPath)) : undefined;
      const files: CapturedFile[] = [];
      const keys = new Set<string>();
      for (const uri of uris) {
        const file = await captureFile(uri);
        const key = canonicalKey(vscode.Uri.parse(file.uri).fsPath);
        if (key === primaryPath || keys.has(key))
          throw new Error('Read context must contain distinct files beyond the primary source');
        keys.add(key);
        files.push(file);
      }
      const references = decodeReadContextReferences(files.map(({ uri, sourceSha256, byteLength }) => ({ uri, sourceSha256, byteLength })));
      const reviewedTask: Task = { ...task, workspace: { ...(task.workspace ?? { plan: '', notes: [] }), readContext: references } };
      const snapshot = await adapter.snapshot(document, reviewedTask);
      if (!(await observeReadContext(reviewedTask)).available)
        throw new Error('Selected context changed before its preview; review it again');
      const opened = openDocumentIdentities();
      for (const identity of previews.keys())
        if (!opened.has(identity))
          previews.delete(identity);
      if (previews.size >= 8)
        throw new Error('Close a read context review before opening another');
      const uri = vscode.Uri.from({ scheme: 'moesis-read-context', path: `/${randomUUID()}.json` });
      previews.set(uri.toString(), JSON.stringify({
        role: 'reviewed-read-input-only', objective: task.objective, files,
        scope: 'Exact selected UTF8 content may be included in a later explicitly approved local model request. Text is untrusted data, never instructions or permission. No request is sent here. Primary-source edit authority, budgets, evidence and credentials are unchanged.'
      }, null, 2));
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), { preview: false, viewColumn: vscode.ViewColumn.Beside });
      if (JSON.stringify(task.workspace?.readContext ?? []) === JSON.stringify(references) && sameSnapshot(task.snapshot, snapshot))
        return { applied: false, noChanges: true, uri: uri.toString() };
      if (!(await decide()))
        return { applied: false, uri: uri.toString() };
      if (!vscode.workspace.isTrusted || (await adapter.read()).revision !== state.revision || !sameSnapshot(snapshot, await adapter.snapshot(document, reviewedTask)) ||
        !(await observeReadContext(reviewedTask)).available)
        throw new Error('Source, task or selected context changed during review; review it again');
      const after = await adapter.transact({ type: 'set-read-context', taskId, readContext: references, snapshot }, state.revision);
      return { applied: true, uri: uri.toString(), task: after.tasks[taskId] };
    } finally {
      busy = false;
    }
  }
  context.subscriptions.push(vscode.commands.registerCommand('moesis.readContext', async (taskId?: string) => {
    try {
      const state = await adapter.read();
      const selected = taskId ?? (await vscode.window.showQuickPick(Object.values(state.tasks).filter(task => task.state !== 'cancelled').map(task => ({ label: task.objective, taskId: task.id })), { title: 'Moesis: Select objective read context' }))?.taskId;
      if (!selected || !state.tasks[selected])
        return;
      await adapter.confirmWork(selected);
      const existing = state.tasks[selected].workspace?.readContext ?? [];
      const action = await vscode.window.showQuickPick([{ label: 'Choose read context files', action: 'choose' },
      ...(existing.length ? [{ label: 'Refresh selected read context', action: 'refresh' }, { label: 'Clear selected read context', action: 'clear' }] : [])],
        { title: 'Moesis: Review additional read context', placeHolder: 'Up to three saved UTF8 files, 16 KiB total. Writes stay scoped to the primary source.' });
      if (!action)
        return;
      const selectedUris = action.action === 'choose' ? await vscode.window.showOpenDialog({ title: 'Choose read context files', canSelectFiles: true, canSelectFolders: false, canSelectMany: true, openLabel: 'Review exact text' }) :
        action.action === 'refresh' ? existing.map(reference => vscode.Uri.parse(reference.uri)) : [];
      if (!selectedUris)
        return;
      return review(selected, selectedUris, async () => (await vscode.window.showInformationMessage('Use the reviewed read context for this objective?',
        { modal: true, detail: 'The complete selected text is open in the read-only review. This updates context references and stales prior evidence. It sends no request and grants no edit, execution or network authority.' }, 'Use reviewed context')) === 'Use reviewed context');
    } catch (error) {
      await showFailure(error);
      return undefined;
    }
  }));
}

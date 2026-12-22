import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, sep } from 'node:path';
import type { ProjectIndex } from '@moesis/alphanso/project-intelligence';
import { projectPathExcluded } from '@moesis/workspace/project-source';
import * as vscode from 'vscode';
import { isPrivateProjectEntry } from './project-tree.js';
import { showFailure } from './project-work.js';

type Lane = {
  label: string;
  nodes: Node[]
};
type Navigation = {
  node: Node;
  offset: number
};
type Node = {
  label: string;
  position?: vscode.Position;
  uri: vscode.Uri
};
const actions = ['moesis.codeGraphNavigate'];
const edgeLimit = 120;
const historyLimit = 64;
const pageSize = 36;

function escape(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function excluded(name: string): boolean {
  const normalized = name.toLowerCase();
  return normalized === 'node_modules' || projectPathExcluded(name) || isPrivateProjectEntry(name);
}

/** Draw the selected neighborhood. Targets are resolved by the extension host. */
function graphHtml(title: string, location: string, lanes: readonly {
  label: string;
  rows: readonly string[]
}[],
  controls: string, note: string): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'">
  <style>
  *{box-sizing:border-box}body{margin:0;color:var(--vscode-foreground);background:var(--vscode-editor-background);font-family:var(--vscode-font-family)}
  main{padding:24px}h1{margin:5px 0 8px;font-size:24px}h2{font-size:13px;margin:0 0 11px}
  p{color:var(--vscode-descriptionForeground)}a{color:var(--vscode-textLink-foreground)}
  header{border-bottom:1px solid var(--vscode-panel-border);padding:0 0 14px}
  .controls{display:flex;gap:16px;flex-wrap:wrap}.lanes{display:grid;grid-template-columns:minmax(0,1fr) minmax(160px,.85fr) minmax(0,1fr);gap:20px;margin-top:20px}
  .focus{align-self:start;padding:14px;border:1px solid var(--vscode-focusBorder);border-radius:6px;background:var(--vscode-sideBar-background)}
  .edge{position:relative;background:var(--vscode-sideBar-background);border:1px solid var(--vscode-panel-border);border-radius:5px;margin:7px 0;padding:8px 10px;overflow-wrap:anywhere}
  .incoming .edge::after,.outgoing .edge::before{position:absolute;content:'';width:20px;top:50%;border-top:1px solid var(--vscode-panel-border)}
  .incoming .edge::after{right:-21px}.outgoing .edge::before{left:-21px}.shelves{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:19px;margin-top:22px}
  code,small{display:block;overflow-wrap:anywhere;color:var(--vscode-descriptionForeground);margin-top:4px}
  @media(max-width:650px){.lanes{grid-template-columns:1fr}.focus{grid-row:1}.edge::before,.edge::after{display:none}}
  </style><main><header><small>Moesis / Code graph</small><h1>${escape(title)}</h1><div class="controls">${controls}</div></header>
  <div class="lanes"><section class="incoming">${laneHtml(lanes[0])}</section><section class="focus"><h2>Selected node</h2><strong>${escape(title)}</strong><code>${escape(location)}</code></section>
  <section class="outgoing">${laneHtml(lanes[1])}</section></div><p>${escape(note)}</p>
  <div class="shelves">${lanes.slice(2).map(lane => '<section>' + laneHtml(lane) + '</section>').join('')}</div></main></html>`;
}

function laneHtml(lane: {
  label: string;
  rows: readonly string[]
} | undefined): string {
  return lane ? `<h2>${escape(lane.label)}</h2>${lane.rows.join('') || '<small>No in-workspace results returned.</small>'}` : '';
}

function symbols(items: readonly (vscode.DocumentSymbol | vscode.SymbolInformation)[], uri: vscode.Uri, limit: number): Node[] {
  const result: Node[] = [];
  for (const symbol of items) {
    if (result.length >= limit) {
      break;
    }
    if ('location' in symbol) {
      result.push({ label: symbol.name, uri: symbol.location.uri, position: symbol.location.range.start });
    }
    else {
      result.push({ label: symbol.name, uri, position: symbol.selectionRange.start });
      result.push(...symbols(symbol.children ?? [], uri, limit - result.length));
    }
  }
  return result;
}

async function workspaceContains(root: vscode.WorkspaceFolder, rootPath: string, uri: vscode.Uri): Promise<boolean> {
  if (!vscode.workspace.isTrusted || uri.scheme !== 'file' || uri.query || uri.fragment ||
    vscode.workspace.getWorkspaceFolder(uri)?.uri.toString() !== root.uri.toString() ||
    !workspacePath(relative(root.uri.fsPath, uri.fsPath))) {
    return false;
  }
  const resolved = await realpath(uri.fsPath).catch(() => undefined);
  return resolved !== undefined && workspacePath(relative(rootPath, resolved));
}

function workspacePath(path: string): boolean {
  return !isAbsolute(path) && !path.split(sep).some(segment => segment === '..' || excluded(segment));
}

/** Browse files for any language and follow relationships returned by installed VS Code providers. */
export function codeGraph(context: vscode.ExtensionContext, readIndex?: (uri: vscode.Uri) => Promise<ProjectIndex>) {
  let panel: vscode.WebviewPanel | undefined;
  let ticket = '';
  let sequence = 0;
  let current: Navigation | undefined;
  let navigating = false;
  const trail: Navigation[] = [];
  let targets: Array<() => Promise<void>> = [];
  const provider = async <T>(command: string, ...args: unknown[]): Promise<T[]> => {
    try {
      const values = await vscode.commands.executeCommand<T[]>(command, ...args);
      return Array.isArray(values) ? values : [];
    } catch {
      return [];
    }
  };

  async function handle(operation: () => Promise<void>): Promise<void> {
    if (navigating) {
      return;
    }
    navigating = true;
    try {
      await operation();
    }
    catch (error) {
      await showFailure(error);
    }
    finally {
      navigating = false;
    }
  }

  async function open(uri?: vscode.Uri, position?: vscode.Position): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!vscode.workspace.isTrusted) {
      throw new Error('Open a trusted local workspace first.');
    }
    const active = editor?.document.uri;
    const roots = (vscode.workspace.workspaceFolders ?? []).filter(folder => folder.uri.scheme === 'file');
    let target = uri ?? (active?.scheme === 'file' && vscode.workspace.getWorkspaceFolder(active) ? active : undefined);
    if (!target && roots.length > 1) {
      target = (await vscode.window.showQuickPick(roots.map(folder => ({ label: folder.name, description: folder.uri.fsPath, uri: folder.uri })), {
        title: 'Moesis: Choose a workspace folder'
      }))?.uri;
      if (!target) {
        return;
      }
    }
    target ??= roots[0]?.uri;
    const root = target?.scheme === 'file' && vscode.workspace.getWorkspaceFolder(target);
    if (!target || !root) {
      throw new Error('Open a local workspace or select one of its files.');
    }
    const caret = position ?? (editor?.document.uri.toString() === target.toString() ? editor.selection.active : undefined);
    await show({ node: { uri: target, label: basename(target.fsPath), position: caret }, offset: 0 });
    panel?.reveal();
  }

  async function show(entry: Navigation): Promise<void> {
    const stamp = ++sequence;
    const { node, offset } = entry;
    const root = vscode.workspace.getWorkspaceFolder(node.uri);
    if (!vscode.workspace.isTrusted || !root || node.uri.scheme !== 'file') {
      throw new Error('Choose a local file or folder in a trusted workspace.');
    }
    const rootPath = await realpath(root.uri.fsPath);
    const inside = (uri: vscode.Uri) => workspaceContains(root, rootPath, uri);
    if (!await inside(node.uri)) {
      throw new Error('Choose a file or folder inside the workspace that Moesis can browse.');
    }
    const rootSelected = relative(root.uri.fsPath, node.uri.fsPath) === '';
    const type = (await vscode.workspace.fs.stat(node.uri)).type;
    const directory = Boolean(type & vscode.FileType.Directory);
    if (!directory && !(type & vscode.FileType.File)) {
      throw new Error('Choose a regular file or folder.');
    }
    const folder = directory ? node.uri : vscode.Uri.file(dirname(node.uri.fsPath));
    if (!await inside(folder)) {
      throw new Error('The containing folder is outside the workspace.');
    }
    const listing = await vscode.workspace.fs.readDirectory(folder);
    listing.sort(([left], [right]) => left.localeCompare(right));
    const visible = listing.filter(([name, type]) =>
      !(type & vscode.FileType.SymbolicLink) && (type & (vscode.FileType.Directory | vscode.FileType.File)) && !excluded(name));
    const directoryNodes = visible.slice(offset, offset + pageSize).map(([name]) => ({
      uri: vscode.Uri.joinPath(folder, name), label: name
    }));
    const lanes: Lane[] = [
      { label: 'Incoming', nodes: [] }, { label: 'Outgoing', nodes: [] },
      { label: 'Symbols in file', nodes: [] }, { label: 'Files and folders', nodes: directoryNodes }
    ];
    const indexed = await readIndex?.(root.uri).catch(() => undefined);
    const path = relative(root.uri.fsPath, node.uri.fsPath).split(sep).join('/');
    const uriFor = (target: string) => vscode.Uri.joinPath(root.uri, ...target.split('/'));
    const indexedIncoming = (indexed?.incoming.get(path) ?? []).map(edge => ({
      label: `${edge.kind} · ${basename(edge.source)}`, uri: uriFor(edge.source), position: new vscode.Position(edge.line - 1, 0)
    }));
    const indexedOutgoing = (indexed?.outgoing.get(path) ?? []).map(edge => ({
      label: `${edge.kind} · ${basename(edge.target)}`, uri: uriFor(edge.target)
    }));
    if (directory && indexed) {
      const connected = [...indexed.incoming.entries()].filter(([item]) => !path || item.startsWith(path + '/'))
        .sort(([left, a], [right, b]) => b.length - a.length || left.localeCompare(right)).slice(0, 24);
      lanes[0] = { label: 'Shared source', nodes: connected.map(([item, edges]) => ({ label: `${basename(item)} · ${edges.length} incoming`, uri: uriFor(item) })) };
      const modules = [...indexed.outgoing.entries()].filter(([item]) => !path || item.startsWith(path + '/'))
        .sort(([left, a], [right, b]) => b.length - a.length || left.localeCompare(right)).slice(0, 24);
      lanes[1] = { label: 'Connected source', nodes: modules.map(([item, edges]) => ({ label: `${basename(item)} · ${edges.length} outgoing`, uri: uriFor(item) })) };
    }
    if (!directory) {
      const [found, links] = await Promise.all([
        provider<vscode.DocumentSymbol | vscode.SymbolInformation>('vscode.executeDocumentSymbolProvider', node.uri),
        provider<vscode.DocumentLink>('vscode.executeLinkProvider', node.uri, 32)
      ]);
      lanes[2].nodes = symbols(found, node.uri, edgeLimit + 1);
      const linkedFiles = links.flatMap(({ target }) => target?.scheme === 'file'
        ? [{ label: 'File link · ' + basename(target.fsPath), uri: target }]
        : []);
      lanes[1].nodes = linkedFiles;
      if (node.position) {
        const [definitions, references, calls] = await Promise.all([
          provider<vscode.Location | vscode.LocationLink>('vscode.executeDefinitionProvider', node.uri, node.position),
          provider<vscode.Location>('vscode.executeReferenceProvider', node.uri, node.position),
          provider<vscode.CallHierarchyItem>('vscode.prepareCallHierarchy', node.uri, node.position)
        ]);
        const [incoming, outgoing] = calls.length === 1 ? await Promise.all([
          provider<vscode.CallHierarchyIncomingCall>('vscode.provideIncomingCalls', calls[0]),
          provider<vscode.CallHierarchyOutgoingCall>('vscode.provideOutgoingCalls', calls[0])
        ]) : [[], []];
        lanes[0].nodes = [...incoming.map(({ from }) => ({ label: 'Caller · ' + from.name, uri: from.uri, position: from.selectionRange.start })),
        ...references.map(ref => ({ label: 'Reference · ' + basename(ref.uri.fsPath), uri: ref.uri, position: ref.range.start }))];
        lanes[1].nodes = [...outgoing.map(({ to }) => ({ label: 'Calls · ' + to.name, uri: to.uri, position: to.selectionRange.start })),
        ...definitions.map(def => 'targetUri' in def
          ? ({ label: 'Definition · ' + basename(def.targetUri.fsPath), uri: def.targetUri, position: (def.targetSelectionRange ?? def.targetRange).start })
          : ({ label: 'Definition · ' + basename(def.uri.fsPath), uri: def.uri, position: def.range.start })), ...linkedFiles];
      }
      lanes[0].nodes.push(...indexedIncoming);
      lanes[1].nodes.push(...indexedOutgoing);
      if (!lanes[2].nodes.length && indexed)
        lanes[2].nodes = (indexed.symbols.get(path) ?? []).map(symbol => ({
          label: symbol.name, uri: node.uri, position: new vscode.Position(symbol.line - 1, 0)
        }));
    }
    const limited: string[] = [];
    for (const lane of lanes) {
      const matches = await Promise.all(lane.nodes.slice(0, edgeLimit).map(async target => await inside(target.uri) ? target : undefined));
      if (lane.nodes.length > edgeLimit) {
        limited.push(lane.label);
      }
      lane.nodes = matches.filter((target): target is Node => target !== undefined);
    }
    if (!await inside(node.uri) || stamp !== sequence) {
      return;
    }
    if (!panel) {
      panel = vscode.window.createWebviewPanel('moesis.codeGraph', 'Moesis Code Graph', vscode.ViewColumn.Active,
        { enableCommandUris: actions, enableScripts: false });
      panel.onDidDispose(() => {
        panel = undefined;
        current = undefined;
        targets = [];
        ticket = '';
        sequence++;
        trail.length = 0;
      });
    }
    current = entry;
    ticket = randomUUID();
    targets = [];
    const link = (title: string, action: () => Promise<void>) => {
      const index = targets.push(action) - 1;
      return `<a href="command:moesis.codeGraphNavigate?${encodeURIComponent(JSON.stringify([ticket, index]))}">${escape(title)}</a>`;
    };
    const traverse = (target: Node) => async () => {
      const previous = trail.slice();
      trail.push(entry);
      if (trail.length > historyLimit) {
        trail.shift();
      }
      try {
        await show({ node: target, offset: 0 });
      }
      catch (error) {
        if (panel) {
          trail.splice(0, trail.length, ...previous);
        }
        throw error;
      }
    };
    const controls: string[] = [];
    if (trail.length) {
      controls.push(link('Back', async () => {
        const previous = trail.pop();
        if (previous) {
          await show(previous);
        }
      }));
    }
    if (!rootSelected) {
      controls.push(link('Workspace root', traverse({ uri: root.uri, label: root.name })));
    }
    if (!rootSelected) {
      const parent = directory ? vscode.Uri.file(dirname(node.uri.fsPath)) : folder;
      controls.push(link('Containing folder', traverse({ uri: parent, label: basename(parent.fsPath) })));
    }
    if (!directory) {
      controls.push(link('Open file', async () => {
        if (!await inside(node.uri)) {
          throw new Error('The source is outside the workspace.');
        }
        if (node.position) {
          await vscode.window.showTextDocument(node.uri, { selection: new vscode.Range(node.position, node.position) });
        } else {
          await vscode.commands.executeCommand('vscode.open', node.uri);
        }
      }));
    }
    if (offset > 0) {
      controls.push(link('Previous files', () => show({ node, offset: offset - pageSize })));
    }
    if (offset + pageSize < visible.length) {
      controls.push(link('More files', () => show({ node, offset: offset + pageSize })));
    }
    const rows = lanes.map(lane => ({
      label: lane.label, rows: lane.nodes.map(target =>
        `<div class="edge">${link(target.label, traverse(target))}<small>${escape(vscode.workspace.asRelativePath(target.uri))}${target.position ? ':' + (target.position.line + 1) : ''}</small></div>`)
    }));
    const explanation = directory ? indexed ? `${indexed.sources.size.toLocaleString()} saved source files read · ${indexed.relationships.toLocaleString()} resolved relationships${indexed.partial ? ' · Partial coverage' : ''}` : 'Choose a file or folder to keep browsing.' : node.position
      ? 'Relationships come from saved source references and available editor language tooling.'
      : 'Choose a symbol to follow calls, definitions and references. Files remain browsable without a language provider.';
    panel.webview.html = graphHtml(node.label, rootSelected ? root.name : vscode.workspace.asRelativePath(node.uri),
      rows, controls.join(''), explanation + (limited.length ? ` First ${edgeLimit} provider results: ${limited.join(', ')}.` : ''));
  }
  context.subscriptions.push(
    vscode.commands.registerCommand('moesis.openCodeGraph', (uri?: unknown) =>
      handle(() => open(uri instanceof vscode.Uri ? uri : undefined))),
    vscode.commands.registerCommand('moesis.codeGraphNavigate', (requested: unknown, index: unknown) => {
      if (current && requested === ticket && Number.isSafeInteger(index) && typeof index === 'number' && index >= 0 && targets[index]) {
        return handle(targets[index]);
      }
    }),
    { dispose: () => panel?.dispose() }
  );
  return { open: (uri: vscode.Uri, position?: vscode.Position) => handle(() => open(uri, position)) };
}

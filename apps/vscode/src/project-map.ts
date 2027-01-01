import { projectWikiDocument } from '@moesis/alphanso/project-workspace';
import { wikiFacts } from '@moesis/workspace/project-inspection';
import { publicRepositoryName, readPublicRepository } from '@moesis/workspace/public-repository';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import * as vscode from 'vscode';
import type { AccountService } from './account.js';
import { pageColors } from './page-colors.js';
import { atlasOf, projectAtlas } from './project-atlas.js';
import type { ProjectAtlas } from './project-atlas.js';
import type { Pictures } from './project-pictures.js';
import type { ProjectSessionService, WorkspaceProject } from './project-session-service.js';
import type { ProjectWiki } from './project-wiki.js';

const viewType = 'moesis.publicMap';
const maximumCopy = 400_000;
const scripts = ['icons.js', 'vendor/d3.min.js', 'atlas-analysis.js', 'atlas-space.js', 'atlas-plots.js', 'project-atlas.js', 'project-path.js', 'project-map.js'];
const styles = ['project-workspace.css', 'project-atlas.css', 'project-map.css'];

/** One state of a project as its map shows it. It carries names, figures and dates, and never a line of source. */
type MapSnapshot = {
  name: string;
  /** Which state it is, in words. */
  stamp: string;
  atlas: ProjectAtlas;
  /** The wiki of the same state. */
  about: string;
  /** How the plan of the person who read it draws each picture. */
  pictures: Pictures;
  /** The address under which its files are published. */
  home?: string
};

const media = (extension: vscode.Uri, name: string): vscode.Uri => vscode.Uri.joinPath(extension, 'media', name);
const day = (): string => new Date().toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric' });

/** The same page as in the editor, with everything inside one file. It opens in any browser and reaches no network. */
async function savedMap(extension: vscode.Uri, snapshot: MapSnapshot): Promise<string> {
  const nonce = randomUUID().replaceAll('-', '');
  const read = (names: readonly string[]) => Promise.all(names.map(name => readFile(media(extension, name).fsPath, 'utf8')));
  const [code, design, [notice]] = await Promise.all([read(scripts), read(styles), read(['vendor/d3.LICENSE.txt'])]);
  const facts = JSON.stringify(snapshot).replaceAll('<', '\\u003c');
  return `<!DOCTYPE html><html lang="en"><!-- The pictures are drawn with D3 (https://d3js.org).
${notice.replaceAll('--', '- -').trim()}
--><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; worker-src blob:; base-uri 'none'; form-action 'none'">
<title>Moesis</title>${design.map(text => `<style nonce="${nonce}">${text.replace(/<\/style/gi, '<\\/style')}</style>`).join('\n')}</head>
<body class="map-page saved"><div id="map-app"></div><script type="application/json" id="map-data">${facts}</script>
${code.map(text => `<script nonce="${nonce}">${text.replace(/<\/script/gi, '<\\/script')}</script>`).join('\n')}</body></html>
`;
}

/** Asks where to keep a map and writes a new file. One that exists is never replaced. */
async function saveMap(extension: vscode.Uri, snapshot: MapSnapshot): Promise<string | undefined> {
  const target = await vscode.window.showSaveDialog({ title: 'Save the map', filters: { 'Web page': ['html'] }, defaultUri: vscode.Uri.joinPath(vscode.workspace.workspaceFolders?.[0]?.uri ?? vscode.Uri.file('/'), `${snapshot.name.replace(/[^\w.-]+/g, '-')}-map.html`) });
  if (!target)
    return undefined;
  if (target.scheme !== 'file')
    throw new Error('Save it on this computer.');
  await writeFile(target.fsPath, await savedMap(extension, snapshot), { flag: 'wx' }).catch((failure: NodeJS.ErrnoException) => {
    throw failure.code === 'EEXIST' ? new Error('That file exists and was not changed. Choose another name.') : failure;
  });
  return 'Saved. It holds file names, figures and dates, and no source text. Share it as you would share those.';
}

/** The map of a public repository in a tab of its own, and maps saved as files. */
export function registerProjectMaps(context: vscode.ExtensionContext, service: ProjectSessionService, wiki: ProjectWiki, { changed, pictures }: Pick<AccountService, 'changed' | 'pictures'>) {
  const extension = context.extensionUri;
  let panel: vscode.WebviewPanel | undefined;
  let reading: AbortController | undefined;
  let snapshot: MapSnapshot | undefined;
  let state: {
    name: string;
    reading: boolean;
    error?: string;
    notice?: string
  } = { name: '', reading: false };

  const send = (next?: MapSnapshot) => void panel?.webview.postMessage({ type: 'map', state, ...(next ? { snapshot: next } : {}) });

  async function read(text: string): Promise<void> {
    const name = publicRepositoryName(text);
    reading?.abort();
    const own = reading = new AbortController();
    state = { name, reading: true };
    send();
    try {
      const { commit, index } = await readPublicRepository(name, own.signal);
      if (reading !== own)
        return;
      snapshot = {
        name, pictures: pictures(), stamp: `Commit ${commit.slice(0, 10)}, read on ${day()}`, atlas: atlasOf(index), about: projectWikiDocument(wikiFacts(index, name)), home: `https://github.com/${name}/blob/${commit}`
      };
      state = { name, reading: false };
      send(snapshot);
    } finally {
      if (reading === own)
        reading = undefined;
    }
  }

  async function handle(message: Record<string, unknown>): Promise<void> {
    switch (message.type) {
      case 'ready':
        return send(snapshot);
      case 'read':
        return typeof message.name === 'string' && message.name.length <= 200 ? read(message.name) : undefined;
      case 'stop':
        return reading?.abort();
      case 'copy':
        return typeof message.text === 'string' && message.text.length <= maximumCopy ? void await vscode.env.clipboard.writeText(message.text) : undefined;
      case 'source': {
        const file = snapshot?.atlas.files.find(item => item.path === message.path);
        const line = Number.isInteger(message.line) && Number(message.line) > 0 ? `#L${Number(message.line)}` : '';
        if (file && snapshot?.home)
          await vscode.env.openExternal(vscode.Uri.parse(`${snapshot.home}/${file.path.split('/').map(encodeURIComponent).join('/')}${line}`, true));
        return;
      }
      case 'save':
        if (snapshot) {
          state = { name: snapshot.name, reading: false, notice: await saveMap(extension, snapshot) };
          send();
        }
    }
  }

  function attach(next: vscode.WebviewPanel): void {
    panel = next;
    const nonce = randomUUID().replaceAll('-', '');
    const address = (name: string) => next.webview.asWebviewUri(media(extension, name)).toString();
    next.iconPath = media(extension, 'moesis-icon.png');
    next.webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [vscode.Uri.joinPath(extension, 'media')] };
    next.webview.html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; img-src ${next.webview.cspSource}; style-src ${next.webview.cspSource}; script-src 'nonce-${nonce}'; worker-src blob:">
  ${styles.map(name => `<link rel="stylesheet" href="${address(name)}">`).join('')}<title>Map of a public repository</title></head>
  <body class="map-page" data-colors="${pageColors()}"><div id="map-app"></div>${scripts.map(name => `<script nonce="${nonce}" src="${address(name)}"></script>`).join('')}</body></html>`;
    next.webview.onDidReceiveMessage(async (message: unknown) => {
      try {
        await handle((message ?? {}) as Record<string, unknown>);
      } catch (failure) {
        state = { name: state.name, reading: Boolean(reading), error: failure instanceof Error ? failure.message : 'The map could not be read.' };
        send();
      }
    }, undefined, context.subscriptions);
    next.onDidDispose(() => {
      if (panel !== next)
        return;
      panel = undefined;
      reading?.abort();
    }, undefined, context.subscriptions);
  }

  context.subscriptions.push(
    // Another plan draws the same facts in another way.
    changed(() => {
      const next = pictures();
      if (!snapshot || JSON.stringify(next) === JSON.stringify(snapshot.pictures))
        return;
      snapshot = { ...snapshot, pictures: next };
      send(snapshot);
    }),
    vscode.commands.registerCommand('moesis.publicMap.open', () => {
      if (!panel)
        attach(vscode.window.createWebviewPanel(viewType, 'Public map', vscode.ViewColumn.Active, { retainContextWhenHidden: true }));
      panel!.reveal();
    }),
    { dispose: () => panel?.dispose() });

  return {
    /** Saves the map of an open project. Its files have no public address, so the map only names them. */
    async save(project: WorkspaceProject): Promise<string | undefined> {
      const facts = await wiki.facts(project);
      return saveMap(extension, { name: project.name, pictures: pictures(), stamp: `Saved state ${facts.version.slice(0, 10)}, read on ${day()}`, atlas: await projectAtlas(project, await service.index(project), pictures()), about: projectWikiDocument(facts) });
    }
  };
}

export type ProjectMaps = ReturnType<typeof registerProjectMaps>;

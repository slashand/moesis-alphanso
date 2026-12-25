import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import * as vscode from 'vscode';
import type { EngineeringTab } from './engineering-contract.js';

const viewType = 'moesis.guide';
const imageName = /^[a-z0-9-]+\.webp$/;
const maximumQuote = 1200;

/** One page of the guide as the website publishes it. The text of its sections comes with it for search and for questions. */
export type GuidePage = {
  slug: string;
  title: string;
  label: string;
  section: string;
  description: string;
  html: string;
  headings: {
    id: string;
    level: 2 | 3;
    text: string;
    body: string
  }[]
};

type Guide = {
  format: 'moesis.guide';
  version: 1;
  site: string;
  pages: GuidePage[]
};

type Place = {
  page: string;
  section?: string
};

/** The page that explains each section of the engineering records. */
export const guideOfTab: Readonly<Record<EngineeringTab, string>> = {
  overview: 'portfolio', wiki: 'map', architecture: 'architecture', checks: 'checks', agents: 'agents', skills: 'skills', providers: 'providers',
  shared: 'team', machines: 'machines', history: 'handoffs', reports: 'release', costs: 'usage'
};

function shell(webview: vscode.Webview, extension: vscode.Uri): string {
  const nonce = randomUUID().replaceAll('-', '');
  const media = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(extension, 'media', name)).toString();
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; img-src ${webview.cspSource}; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'">
  <link rel="stylesheet" href="${media('guide.css')}"><title>Guide</title></head>
  <body><div id="app" data-logo="${media('moesis-icon.png')}" data-images="${webview.asWebviewUri(vscode.Uri.joinPath(extension, 'guide', 'images')).toString()}"><p class="loading">Opening the guide…</p></div>
  <script nonce="${nonce}" src="${media('icons.js')}"></script><script nonce="${nonce}" src="${media('guide.js')}"></script></body></html>`;
}

/**
 * The guide inside the editor: the pages of the website, shipped with this version and read without a connection. Opening
 * it or coming from a link changes nothing. A question goes into the composer as text, and only the developer sends it.
 */
export function registerGuide(context: vscode.ExtensionContext, ask: (draft: string) => Promise<void>) {
  let panel: vscode.WebviewPanel | undefined;
  let guide: Promise<Guide> | undefined;
  let place: Place = { page: 'index' };

  const read = () => guide ??= readFile(vscode.Uri.joinPath(context.extensionUri, 'guide', 'guide.json').fsPath, 'utf8').then(text => JSON.parse(text) as Guide);

  /** The place when this version has it: an unknown page gives the introduction, an unknown section the top of its page. */
  async function known({ page, section }: Place): Promise<Place> {
    const found = (await read()).pages.find(item => item.slug === page);
    return found ? { page: found.slug, ...found.headings.some(item => item.id === section) ? { section } : {} } : { page: 'index' };
  }

  async function draft(at: Place): Promise<string> {
    const { pages, site } = await read();
    const page = pages.find(item => item.slug === at.page)!;
    const heading = page.headings.find(item => item.id === at.section);
    const text = (heading?.body ?? page.description).slice(0, maximumQuote).trim();
    return `About "${heading?.text ?? page.title}" in the Moesis guide (${site}/docs${page.slug === 'index' ? '' : `/${page.slug}`}${heading ? `#${heading.id}` : ''}):\n${text.split('\n').map(line => `> ${line}`).join('\n')}\n\nHow does this apply to this project?`;
  }

  async function receive(message: unknown): Promise<void> {
    if (!message || typeof message !== 'object')
      return;
    const { name, page, section, type } = message as Record<string, unknown>;
    const at = typeof page === 'string' ? { page, ...typeof section === 'string' ? { section } : {} } : undefined;
    if (type === 'ready') {
      const { pages, site } = await read();
      place = await known(place);
      await panel?.webview.postMessage({ type: 'guide', pages, place, site });
    } else if (type === 'at' && at)
      place = await known(at);
    else if (type === 'ask' && at)
      await ask(await draft(await known(at)));
    else if (type === 'image' && typeof name === 'string' && imageName.test(name))
      await vscode.commands.executeCommand('vscode.open', vscode.Uri.joinPath(context.extensionUri, 'guide', 'images', name));
  }

  function attach(next: vscode.WebviewPanel): void {
    panel = next;
    next.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'moesis-icon.png');
    next.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media'), vscode.Uri.joinPath(context.extensionUri, 'guide')] };
    next.webview.html = shell(next.webview, context.extensionUri);
    next.webview.onDidReceiveMessage(message => receive(message).catch(failure => {
      console.error('Moesis guide:', String(failure));
      void vscode.window.showErrorMessage(failure instanceof Error ? failure.message : 'The guide could not do this.');
    }), undefined, context.subscriptions);
    next.onDidDispose(() => {
      if (panel === next)
        panel = undefined;
    }, undefined, context.subscriptions);
  }

  async function open(requested: Place = { page: 'index' }): Promise<void> {
    if (!panel) {
      // Validate the destination when the webview is ready, not while restoring the editor.
      place = requested;
      attach(vscode.window.createWebviewPanel(viewType, 'Moesis Guide', vscode.ViewColumn.Active, { enableFindWidget: true, retainContextWhenHidden: true }));
    } else {
      place = await known(requested);
      await panel?.webview.postMessage({ type: 'go', place });
    }
    panel?.reveal();
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('moesis.guide.open', (page?: unknown, section?: unknown) => open({ page: typeof page === 'string' ? page : 'index', ...typeof section === 'string' ? { section } : {} })),
    vscode.window.registerWebviewPanelSerializer(viewType, {
      async deserializeWebviewPanel(restored, state: Partial<Place> | undefined) {
        place = { page: String(state?.page ?? 'index'), section: typeof state?.section === 'string' ? state.section : undefined };
        attach(restored);
      }
    })
  );

  return {
    open,
    /**
     * A link from the website: vscode://slashand.moesis/docs?page=profiles&section=set-the-permissions&mode=read. It names
     * a place and nothing else. In the mode `ask` the section goes into the composer of a new objective and stays there unsent.
     */
    async follow(query: string): Promise<void> {
      const asked = new URLSearchParams(query);
      const at = await known({ page: asked.get('page') ?? 'index', section: asked.get('section') ?? undefined });
      const mode = asked.get('mode') ?? 'read';
      if (mode === 'ask' && vscode.workspace.workspaceFolders?.length)
        return ask(await draft(at));
      if (mode !== 'read' && mode !== 'ask')
        return;
      await open(at);
      if (mode === 'ask')
        void vscode.window.showInformationMessage('Open a project to ask about it. This is the section of the guide.');
    }
  };
}

export type GuidePages = ReturnType<typeof registerGuide>;

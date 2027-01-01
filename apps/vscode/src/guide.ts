import { randomUUID } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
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

const timing = channel('moesis.guide');
type Renderer = { css: string; script: string };
const compress = promisify(gzip);

// Only these fixed assets in the installed extension enter nonce-bearing elements.
// Only packaged guide data enters the inert template. Deep links and restored state
// select numeric positions in that data, never HTML or script source.
async function renderer(extension: vscode.Uri): Promise<Renderer> {
  const [css, script] = await Promise.all(['guide.css', 'guide.js'].map(name =>
    readFile(vscode.Uri.joinPath(extension, 'media', name).fsPath, 'utf8')));
  if (/<\/style/i.test(css) || /<\/script/i.test(script))
    throw new Error('Invalid guide renderer assets.');
  return { css, script };
}

// The webview transport copies and reparses its entire HTML document. Send one
// compact inert string instead of HTML-escaping the book or reading it per page.
async function packagedData(source: Buffer | string): Promise<string> {
  return (await compress(source, { level: 1 })).toString('base64');
}

function shell(webview: vscode.Webview, extension: vscode.Uri, assets: Renderer,
  data: string, page: number, section: number): string {
  const nonce = randomUUID().replaceAll('-', '');
  const media = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(extension, 'media', name)).toString();
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; img-src ${webview.cspSource}; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
  <style nonce="${nonce}">${assets.css}</style><title>Guide</title></head>
  <body><div id="app" data-logo="${media('moesis-icon.png')}" data-images="${webview.asWebviewUri(vscode.Uri.joinPath(extension, 'guide', 'images')).toString()}"><p class="loading">Opening the guide…</p></div>
  <template id="guide-data" data-page="${page}" data-section="${section}">${data}</template>
  <script nonce="${nonce}">${assets.script}</script></body></html>`;
}

/**
 * The guide inside the editor: the pages of the website, shipped with this version and read without a connection. Opening
 * it or coming from a link changes nothing. A question goes into the composer as text, and only the developer sends it.
 */
export function registerGuide(context: vscode.ExtensionContext, ask: (draft: string) => Promise<void>) {
  let assets: Promise<Renderer> | undefined;
  let panel: vscode.WebviewPanel | undefined;
  let guide: Promise<Guide> | undefined;
  let data: Promise<string> | undefined;
  let place: Place = { page: 'index' };

  const read = () => guide ??= readFile(vscode.Uri.joinPath(context.extensionUri, 'guide', 'guide.json').fsPath, 'utf8').then(text => JSON.parse(text) as Guide);

  // The first panel needs both forms. Compress the original bytes while the
  // host parses the book. A draft-only deep link still needs just the text.
  function prepare(): Promise<string> {
    if (data) return data;
    let payload: Promise<string>;
    if (guide) {
      payload = guide.then(book => packagedData(JSON.stringify(book)));
    } else {
      const bytes = readFile(vscode.Uri.joinPath(context.extensionUri, 'guide', 'guide.json').fsPath);
      payload = bytes.then(packagedData);
      guide = bytes.then(source => JSON.parse(source.toString('utf8')) as Guide)
        .catch(error => { guide = undefined; throw error; });
    }
    data = Promise.all([guide, payload]).then(([, encoded]) => encoded)
      .catch(error => { data = undefined; throw error; });
    return data;
  }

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

  async function receive(sender: vscode.WebviewPanel, message: unknown, mark: (phase: string) => void): Promise<void> {
    if (panel !== sender || !message || typeof message !== 'object')
      return;
    const { name, page, section, type } = message as Record<string, unknown>;
    const at = typeof page === 'string' ? { page, ...typeof section === 'string' ? { section } : {} } : undefined;
    if (type === 'ready') {
      mark('ready');
      const { pages, site } = await read();
      const destination = await known(place);
      if (sender !== panel) return;
      place = destination;
      // The first page is already interactive. A concurrent open may have changed
      // its destination during navigation. Older renderers still need the pages.
      if (!at)
        await sender.webview.postMessage({ type: 'guide', pages, place, site });
      else if (at.page !== place.page || at.section !== place.section)
        await sender.webview.postMessage({ type: 'go', place });
      mark('sent');
    } else if (type === 'at' && at) {
      const destination = await known(at);
      if (sender === panel) place = destination;
    } else if (type === 'ask' && at) {
      const text = await draft(await known(at));
      if (sender === panel) await ask(text);
    } else if (type === 'image' && typeof name === 'string' && imageName.test(name))
      await vscode.commands.executeCommand('vscode.open', vscode.Uri.joinPath(context.extensionUri, 'guide', 'images', name));
  }

  async function attach(next: vscode.WebviewPanel): Promise<void> {
    const started = performance.now();
    const mark = (phase: string) => {
      if (timing.hasSubscribers) timing.publish({ phase, elapsed: performance.now() - started });
    };
    mark('attach');
    panel = next;
    next.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'moesis-icon.png');
    next.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media'), vscode.Uri.joinPath(context.extensionUri, 'guide')] };
    const messages = next.webview.onDidReceiveMessage(message => receive(next, message, mark).catch(failure => {
      console.error('Moesis guide:', String(failure));
      void vscode.window.showErrorMessage(failure instanceof Error ? failure.message : 'The guide could not do this.');
    }));
    next.onDidDispose(() => {
      messages.dispose();
      if (panel === next)
        panel = undefined;
    });
    try {
      const encoded = prepare();
      const [contents, pages, payload] = await Promise.all([
        assets ??= renderer(context.extensionUri).catch(error => {
          assets = undefined;
          throw error;
        }),
        read().then(value => value.pages),
        encoded
      ]);
      if (panel !== next) return;
      mark('assets');
      const page = pages.findIndex(item => item.slug === place.page);
      const section = pages[page]?.headings.findIndex(item => item.id === place.section) ?? -1;
      next.webview.html = shell(next.webview, context.extensionUri, contents, payload, page, section);
      mark('mounted');
    } catch (error) {
      if (panel === next) next.dispose();
      throw error;
    }
  }

  async function open(requested: Place = { page: 'index' }): Promise<void> {
    if (!panel) {
      // Validate the destination when the webview is ready, not while restoring the editor.
      place = requested;
      return attach(vscode.window.createWebviewPanel(viewType, 'Moesis Guide', vscode.ViewColumn.Active, { enableFindWidget: true, retainContextWhenHidden: true }));
    }
    const current = panel;
    const destination = await known(requested);
    if (panel !== current) return;
    place = destination;
    await current.webview.postMessage({ type: 'go', place });
    if (panel === current) current.reveal();
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('moesis.guide.open', (page?: unknown, section?: unknown) => open({ page: typeof page === 'string' ? page : 'index', ...typeof section === 'string' ? { section } : {} })),
    vscode.window.registerWebviewPanelSerializer(viewType, {
      async deserializeWebviewPanel(restored, state: Partial<Place> | undefined) {
        place = { page: String(state?.page ?? 'index'), section: typeof state?.section === 'string' ? state.section : undefined };
        await attach(restored);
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

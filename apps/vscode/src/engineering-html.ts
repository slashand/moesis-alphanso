import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';

/** The document of the engineering page: one stylesheet and one script from the extension, and no inline code. */
export function engineeringShell(webview: vscode.Webview, extension: vscode.Uri): string {
  const nonce = randomUUID().replaceAll('-', '');
  const media = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(extension, 'media', name)).toString();
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; img-src ${webview.cspSource}; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'">
  <link rel="stylesheet" href="${media('engineering.css')}"><link rel="stylesheet" href="${media('project-work.css')}"><title>Engineering</title></head>
  <body><div id="app" data-logo="${media('moesis-icon.png')}"><p class="loading">Reading the project…</p></div>
  <script nonce="${nonce}" src="${media('project-work.js')}"></script>
  <script nonce="${nonce}" src="${media('engineering-shared.js')}"></script>
  <script nonce="${nonce}" src="${media('engineering-agents.js')}"></script>
  <script nonce="${nonce}" src="${media('engineering-providers.js')}"></script>
  <script nonce="${nonce}" src="${media('engineering-skills.js')}"></script>
  <script nonce="${nonce}" src="${media('engineering-wiki.js')}"></script>
  <script nonce="${nonce}" src="${media('engineering-push.js')}"></script>
  <script nonce="${nonce}" src="${media('engineering.js')}"></script></body></html>`;
}

import { basename } from 'node:path';
import type { SourceControlObjective } from './source-control-objective.js';

export interface ObjectiveActivity {
  readonly label: string;
  readonly detail: string;
  readonly at?: string;
}

export interface ObjectivePresentation {
  readonly taskId: string;
  readonly title: string;
  readonly scope: SourceControlObjective;
  readonly status: string;
  readonly contract?: string;
  readonly contractState?: string;
  readonly verified: boolean;
  readonly review?: {
    id: string;
    text: string
  };
  readonly conditions: readonly string[];
  readonly activity: readonly ObjectiveActivity[];
  readonly next?: {
    command: string;
    title: string
  };
}

function escape(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

/** Render a pinned engineering objective using only host-bound actions. */
export function objectiveHtml(model: ObjectivePresentation): string {
  const { scope, review, verified, next, contract } = model;
  const action = (command: string, title: string, style = '') =>
    `<a class="${style}" href="command:${command}?${encodeURIComponent(JSON.stringify([model.taskId]))}">${escape(title)}</a>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'">
  <title>Moesis Objective</title><style>
  :root{color-scheme:light dark;--ink:var(--vscode-editor-foreground);--muted:var(--vscode-descriptionForeground);--bg:var(--vscode-editor-background);--panel:color-mix(in srgb,var(--bg),var(--vscode-textLink-foreground) 4%);--line:var(--vscode-widget-border,color-mix(in srgb,var(--ink),transparent 78%));--accent:var(--vscode-textLink-foreground)}
  *{box-sizing:border-box} body{margin:0;background:var(--bg);color:var(--ink);font:var(--vscode-font-size,13px)/1.55 var(--vscode-font-family,system-ui)}
  main{max-width:1470px;margin:auto;padding:24px 28px} .muted,small{color:var(--muted)} code{overflow-wrap:anywhere} h1{font-size:clamp(23px,4vw,34px);line-height:1.15;margin:8px 0} h2{font-size:17px;margin:0 0 6px} p{margin:5px 0 12px}
  .headline{display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex-wrap:wrap}.repo{font-weight:600}
  .status{display:flex;align-items:center;flex-wrap:wrap;justify-content:space-between;gap:12px;padding:12px 14px;border:1px solid var(--line);border-inline-start:3px solid var(--accent);border-radius:6px;margin:16px 0;background:var(--panel)}
  .status strong{font-size:16px}.status p{margin:2px 0 0}.button{display:inline-block;padding:6px 11px;border:1px solid var(--line);border-radius:4px;text-decoration:none}.primary{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
  a{color:var(--accent);text-underline-offset:3px} a:hover{text-decoration:underline} a:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:3px}
  .layout{display:grid;grid-template-columns:minmax(0,2fr) minmax(240px,1fr);gap:12px}.card{background:var(--panel);border:1px solid var(--line);border-radius:7px;padding:14px;min-width:0}
  .map{min-height:300px;position:relative;display:grid;align-content:center;isolation:isolate;overflow:hidden;padding:20px 2px}
  .map::before{content:'';position:absolute;inset:22% 5%;z-index:-1;background:repeating-linear-gradient(0deg,transparent 0 25px,var(--line) 25px 26px),repeating-linear-gradient(90deg,transparent 0 25px,var(--line) 25px 26px);border:1px solid var(--line);transform:perspective(420px) rotateX(54deg) scale(1.2);opacity:.66}
  .path{display:grid;grid-template-columns:minmax(0,1fr) 22px minmax(0,1fr) 22px minmax(0,1fr);align-items:center;gap:4px}
  .node{border:1px solid var(--line);border-top:2px solid var(--accent);border-radius:5px;padding:7px;min-width:0;background:var(--bg);overflow-wrap:anywhere}
  .node small{display:block}.connector{text-align:center;color:var(--accent)} .node:nth-of-type(3){transform:translateY(-26px)} .node:nth-of-type(5){transform:translateY(-49px)}
  .inspector h3{font-size:14px;margin:13px 0 5px}.inspector hr{border:0;border-bottom:1px solid var(--line);margin:12px 0}
  pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:210px;overflow:auto;margin:6px 0 12px;font:inherit}
  .history{margin-top:12px}.timeline{list-style:none;padding:4px 0 0;margin:0;display:flex;flex-wrap:wrap;gap:0}
  .timeline li{min-width:140px;flex:1;border-top:1px solid var(--line);margin-top:14px;padding:12px 10px 0 0;position:relative}.timeline li::before{content:'';position:absolute;top:-4px;left:0;width:7px;height:7px;background:var(--accent);;border-radius:50%}
  .timeline small{display:block}.secondary{margin-left:8px}
  @media(max-width:780px){main{padding:16px}.layout{grid-template-columns:1fr}.map{min-height:235px}}@media(max-width:400px){.path{grid-template-columns:1fr}.node:nth-of-type(n){transform:none}.connector{transform:rotate(90deg)}}
  </style></head><body><main>
  <div class="headline"><span class="muted">Moesis / Objectives</span><span class="repo">${escape(basename(scope.root))}</span></div>
  <h1>${escape(model.title)}</h1><p class="muted">Base <code>${escape(scope.baseRef)} · ${escape(scope.base.slice(0, 12))}</code> → Change <code>${escape(scope.head.slice(0, 12))}</code></p>
  <section class="status" aria-label="Objective decision"><div><strong>${escape(model.status)}</strong><p>Objective <code>${escape(model.taskId)}</code></p></div>
  <div>${next ? action(next.command, next.title, 'button primary') : ''}${action('moesis.refreshSourceControlObjective', 'Refresh', 'secondary')}</div></section>
  <div class="layout"><section class="card" aria-label="Project map"><h2>Project map</h2><p class="muted">${contract ? 'Committed file → objective → local contract' : 'Committed file → engineering objective'}</p>
  <div class="map"><div class="path"><div class="node"><small>Changed file</small>${action('moesis.diffSourceControlObjective', basename(scope.path))}</div>
  <div class="connector" aria-hidden="true">→</div><div class="node"><small>Objective</small>${escape(model.title)}</div>
  ${contract ? `<div class="connector" aria-hidden="true">→</div><div class="node"><small>${escape(model.contractState ?? 'Planned check')}</small>${escape(basename(contract))}</div>` : ''}</div></div></section>
  <section class="card inspector"><h2>Inspect</h2><code>${escape(scope.path)}</code><p>${action('moesis.graphSourceControlObjective', 'Explore code graph (working tree)')}</p><p>${action('moesis.diffSourceControlObjective', 'Open Base ↔ Change diff')}</p>
  <hr><h3>Coding agent</h3><p>${action('moesis.dispatchSourceControlObjective', 'Continue with a coding agent')}</p>${review ? `<small>Run ${escape(review.id)}</small><pre>${escape(review.text)}</pre>${action('moesis.modelHistory', 'Show earlier model runs')}` :
      '<p class="muted">Your coding agent gets the comparison as text that you can change before you send it.</p>'}
  <hr><h3>Alphanso evidence</h3>${model.conditions.map(condition => `<p>${escape(condition)}</p>`).join('')}
  ${contract ? `<code>${escape(contract)}</code>` : '<p>No registered local check for this comparison.</p>'}
  <p>${action('moesis.inspectObjectiveStorage', verified ? 'Inspect saved evidence and storage' : 'Inspect saved storage')}</p></section></div>
  <section class="card history"><h2>Objective activity</h2><ol class="timeline">${model.activity.map(event =>
        `<li><strong>${escape(event.label)}</strong><small>${escape(event.detail)}</small>${event.at ? `<small><time>${escape(event.at)}</time></small>` : ''}</li>`).join('')}</ol></section>
  </main></body></html>`;
}

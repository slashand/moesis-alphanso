import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const ui = file => read('packages/ui/' + file + '.js');
const workspace = ui('project-workspace');
const marker = '"><b data-mark data-action="approve">untrusted</b>';
const id = 'a'.repeat(64);
const model = { project: { name: marker, root: marker }, session: { checks: [{ id }] } };

// Exercise the actual closure-local renderers without starting an editor or touching a workspace.
function renderer(file, name, scope = {}) {
  const body = ui(file).match(new RegExp('  function ' + name + '\\([^]*?\\n  }'));
  assert.ok(body, name);
  return runInNewContext('(' + body[0] + ')', { escape, model, plural, ...scope });
}

const escape = runInNewContext(workspace.match(/const escape = (.*);/)[1]);
const plural = runInNewContext(workspace.match(/const plural = (.*);/)[1]);

function safe(html, approvals = 0) {
  assert.match(html, /untrusted/);
  assert.doesNotMatch(html, /<b data-mark|"\s*data-mark/);
  assert.equal(html.match(/data-action="approve"/g)?.length ?? 0, approvals);
}

test('15 and 16 keep supported views and reject inherited and stale names', () => {
  const window = { moesisAtlasAnalysis: () => ({}) };
  runInNewContext(ui('atlas-plots'), { window });
  const paint = window.moesisAtlasPlots.paint;
  const messages = [];
  const context = { fillRect() {}, fillText: text => messages.push(text) };
  const engineering = ui('engineering');
  const select = runInNewContext('(incoming, sections) => { ' + engineering.match(/const tab = typeof incoming.*;/)[0] + ' return tab; }');
  const sections = { overview: true, history: true };
  for (const view of ['constructor', 'toString', '__proto__', 'retired', undefined, ['history']]) {
    paint(context, 100, 100, { list: [{}], view });
    assert.equal(messages.pop(), 'No file matches');
    assert.equal(select({ tab: view }, sections), 'overview');
  }
  paint(context, 100, 100, { layout: [], list: [{}], view: 'bubbles' });
  assert.equal(messages.length, 0);
  assert.equal(select({ tab: 'history' }, sections), 'history');
});

test('17 and 19 keep atlas file identifiers and names inside their fields', () => {
  const atlas = ui('project-atlas');
  const node = () => ({ name: marker, path: marker });
  const fileRow = runInNewContext(atlas.match(/const fileRow = (.*);/)[1], { node, escape });
  const inspect = renderer('project-atlas', 'inspectPart', {
    action: () => '', active: undefined, choices: {}, chosenPair: undefined, fileRow, metrics: {}, number: Number
  });
  safe(inspect([{ id: marker }]));
  const valid = runInNewContext(atlas.match(/const validNode = (.*);/)[1], { node: key => key === 0 });
  assert.equal(valid('0'), true);
  for (const invalid of [marker, '', '1', '-1', '0e0', 'constructor'])
    assert.equal(valid(invalid), false);
});

test('18 accepts only packaged guide markup and simple navigation identifiers', () => {
  const allowed = new Set('figure img figcaption h2 h3 p ul li a span div table thead tr th tbody td ol strong pre code blockquote em'.split(' '));
  for (const page of JSON.parse(read('apps/vscode/guide/guide.json')).pages) {
    assert.match(page.slug, /^[a-z0-9-]+$/);
    for (const heading of page.headings)
      assert.match(heading.id, /^[a-z0-9-]+$/);
    assert.doesNotMatch(page.html, /\son\w+\s*=|javascript\s*:\s*|data-action\s*=/i);
    for (const [, tag] of page.html.matchAll(/<\/?([^\s/>]+)/g))
      assert.ok(allowed.has(tag), tag);
  }
});

test('20–23 escape relationship, node, list and storage fields including counts and lines', () => {
  const edge = { count: marker, coverage: [marker], example: { line: marker, path: marker }, kinds: [marker], source: marker, target: marker };
  const node = { files: marker, id: marker, kind: marker, symbols: [{ line: marker, name: marker }], tests: marker };
  const view = { breadcrumbs: [{ label: marker }], nodes: [node], edges: [edge] };
  const panel = {};
  const location = { path: marker, owner: marker };
  const storage = { alphansoHome: location, comparisonReferences: location, desktop: location, legacyStore: location, moesisHome: location };
  const scope = {
    document: { getElementById: () => panel }, model: { sessions: [], storageOpen: true, storage, view },
    path: { observe() {} }, selection: { edge, type: 'edge' }
  };
  scope.relationshipCounts = renderer('project-workspace', 'relationshipCounts', scope);
  scope.badge = renderer('project-workspace', 'badge');
  const inspect = renderer('project-workspace', 'renderInspector', scope);
  inspect();
  safe(panel.innerHTML);
  Object.assign(scope.selection, { id: marker, type: 'node' });
  inspect();
  safe(panel.innerHTML);
  scope.selection = undefined;
  renderer('project-workspace', 'renderList', scope)(panel);
  safe(panel.innerHTML);
  renderer('project-workspace', 'renderStorage', scope)();
  safe(panel.innerHTML);
});

test('24 redraw keeps agent, live and evidence text inert and only approves a reviewed check', () => {
  const messages = [];
  const window = {};
  runInNewContext(ui('project-turn'), { window });
  const turn = window.moesisTurn({ escape, plural });
  const live = renderer('project-live', 'card', { chosen: undefined, icons: { svg: () => '' }, sidePart: () => '' });
  const tools = { approving: () => undefined, model: () => model };
  const checkCard = renderer('project-results', 'checkCard', { statusText: {}, tools });
  const check = { basis: marker, cwd: marker, display: marker, id, label: marker, status: 'not-run' };
  const redraw = renderer('project-workspace', 'redraw', { restorePlace() {} });
  const panel = { dataset: {}, querySelectorAll: () => [] };
  for (const html of [turn.answer({ id: marker, text: marker }, []), live({ id: marker, shade: marker, work: { name: marker, files: [] } }), checkCard(check)]) {
    panel.dataset.objective = 'previous';
    redraw(panel, html);
    safe(panel.innerHTML);
  }
  tools.approving = () => id;
  safe(checkCard(check), 1);
  const handler = workspace.split("else if (action === 'approve') {")[1].split('} else if')[0];
  const click = runInNewContext('(approving, target) => {' + handler + '}', { model, post: message => messages.push(message) });
  click(undefined, { dataset: { id } });
  click(id, { dataset: { id: marker } });
  assert.equal(messages.length, 0);
  click(id, { dataset: { id } });
  assert.equal(messages.length, 1);
  assert.equal(messages[0].checkId, id);
});

test('34 saved maps open only a GitHub source revision', () => {
  const snapshot = { home: 'javascript:void(0)' };
  const opened = [];
  const source = renderer('project-map', 'source', { show() {}, snapshot, vscode: undefined, window: { open: url => opened.push(url) } });
  source({ path: 'a b' });
  assert.equal(opened.length, 0);
  snapshot.home = 'https://github.com/example/project/blob/' + 'a'.repeat(40);
  source({ path: 'a b' });
  assert.deepEqual(opened, [snapshot.home + '/a%20b']);
});

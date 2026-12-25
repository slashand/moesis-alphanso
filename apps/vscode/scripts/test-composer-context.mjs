import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { indexProject, projectKnowledge, workGuide } = require('@moesis/alphanso/project-workspace');
const workspace = { isTrusted: true, onDidGrantWorkspaceTrust() {}, onDidChangeWorkspaceFolders() {} };
const vscode = {
  workspace, window: {}, extensions: { getExtension() {} }, lm: { registerMcpServerDefinitionProvider() {} },
  EventEmitter: class { event() {} fire() {} }
};
const load = Module._load;
Module._load = function(id, ...args) {
  return id === 'vscode' ? vscode : load.call(this, id, ...args);
};
const { agentConversations, projectBriefPreference } = require('../out/agent-conversation.js');
const { projectWork } = require('../out/project-work.js');
const { agentTools } = require('../out/agent-tools.js');
const { verificationMachines } = require('../out/verification-machines.js');
const { ServiceRefusal } = require('../out/account.js');
Module._load = load;

const folder = 'packages/alphanso/src/domains/scheduling';
const path = folder + '/schedule.ts';
const source = (path, text) => ({ path, text, bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') });
const files = [
  source(path, "import { now } from './time';\nexport function scheduleJob() { return now() }"),
  source(folder + '/time.ts', 'export const now = () => 42;'),
  source('schedule.test.ts', `import { scheduleJob } from './${folder}/schedule';\nscheduleJob();`)
];
const index = indexProject(files.map(file => file.path), files);
const question = 'Where is scheduleJob defined?';

function recorder(t, plan, root) {
  const saved = new Map();
  const globalState = { get: name => saved.get(name), async update(name, value) { saved.set(name, value); } };
  const context = { globalState, subscriptions: [] };
  const project = { identity: 'example', name: 'Example', root };
  const account = {
    current: () => ({ state: 'entitled', plan, email: 'test@example.invalid' }), site: () => 'example.invalid',
    paidEarlier: () => false, changed() {},
    freeProject: async () => plan === 'Free' ? { state: 'registered', thisProject: state.allowed, projectId: 'fixture' } : { state: 'paid', plan }
  };
  const work = projectWork(context, account);
  const tools = agentTools(context, {
    projects: async () => [project],
    homes: () => ({ moesis: { path: root }, alphanso: { path: root } })
  }, work, async () => state.tools);
  const records = [], payloads = [], errors = [];
  const state = { allowed: true, tools: true, id: 'one', agentId: 'recorder', preference: projectBriefPreference(globalState), expected: 0 };
  const store = {
    list: async () => ({ turns: records }),
    async open(record) {
      await state.onOpen?.();
      const row = { ...record, id: String(records.length), outcome: 'open' };
      records.push(row);
      return row;
    },
    async close(record, patch) { return Object.assign(record, patch); }
  };
  const sessions = new Map();
  const turns = agentConversations({
    turns: () => store, briefs: () => state.preference.enabled(), scope: () => plan,
    refresh() {}, moved() {}, subject: async () => undefined,
    composer: { selection: async () => ({ agentId: state.agentId }), log(type, detail) { if (type === 'agent.failed') errors.push(detail.message); } },
    guide: async () => workGuide(index, { changes: [], earlier: [], question, turns: [] }),
    agents: {
      async converse() {
        const server = state.tools && state.supported !== false && await tools.server(root);
        const open = sessions.get(state.id);
        if (open)
          return Object.assign(open, { server, tools: Boolean(server) });
        const conversation = {
          server, tools: Boolean(server), agent: { id: 'recorder', label: 'Recorder' }, view: () => ({}),
          session: {
            id: state.id,
            async send(payload, sent) {
              if (payloads.length >= state.expected)
                throw new Error('Unexpected provider request');
              payloads.push({ payload, server: conversation.server });
              sent();
              state.listener = conversation.listener;
              await state.during?.();
              return { outcome: 'completed' };
            },
            async stop() { state.stops = (state.stops ?? 0) + 1; }
          }
        };
        sessions.set(state.id, conversation);
        return conversation;
      }
    }
  });
  const subject = { project, index, checks: [], session: { id: 'task', investigations: [{ id: 'ask', question }] } };
  async function send(delegated = false) {
    await work.confirm(project);
    if (state.agentId && !state.onOpen) {
      state.expected++;
    }
    await turns.submit(subject, { brief: !delegated && state.preference.enabled(), files: [], handoff: false, delegated: delegated || undefined }, () => true);
    assert.equal(payloads.length, state.expected, errors.join(', '));
    return payloads.at(-1);
  }
  t.after(() => {
    turns.dispose();
    assert.equal(payloads.length, state.expected);
    assert.deepEqual(errors, []);
  });
  return { state, work, project, turns, subject, send, tools, saved, payloads, errors, records, reload: () => projectBriefPreference(globalState) };
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'moesis-composer-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, folder), { recursive: true });
  for (const file of files)
    writeFileSync(join(root, file.path), file.text);
  return root;
}

function lookup(server) {
  const calls = [
    ...['.', 'packages', 'packages/alphanso', 'packages/alphanso/src', 'packages/alphanso/src/domains', folder].map(folder => ['project_wiki', { folder }]),
    ['project_wiki', { area: folder }], ['project_card', { path }], ['project_brief', { query: 'scheduleJob' }], ['project_context', { query: 'scheduleJob' }]
  ];
  const input = calls.map(([name, args], id) => JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })).join('\n') + '\n';
  assert.equal(server.args[0], require.resolve('@moesis/workspace/project-tools'));
  const result = spawnSync(process.execPath, server.args, { input, encoding: 'utf8', timeout: 20000 });
  assert.equal(result.status, 0, result.stderr);
  const rows = result.stdout.trim().split('\n').map(line => JSON.parse(line)).sort((a, b) => a.id - b.id).map(row => {
    assert.ok(!row.result.isError, row.result.content[0].text);
    return JSON.parse(row.result.content[0].text);
  });
  assert.equal(rows.length, calls.length);
  for (let i = 0; i < 5; i++)
    assert.ok(rows[i].entries.some(entry => entry.folder === calls[i + 1][1].folder));
  assert.deepEqual(rows[5], rows[6]);
  assert.ok(rows[5].entries.find(file => file.path === path).at.includes('scheduleJob@2'));
  assert.equal(rows[7].uses[0][0], folder + '/time.ts');
  assert.ok(rows[7].tests.includes('schedule.test.ts'));
  assert.equal(rows[7].directUsers, 1);
  for (const answer of rows.slice(8))
    assert.ok(JSON.stringify(answer).includes(path));
}

for (const plan of ['Free', 'Pro', 'Principal', 'Team', 'Business']) {
  test(plan + ' fixture: first payload, repeat, separate MCP lookup and persisted Off', async t => {
    const { state, send, reload, saved, payloads } = recorder(t, plan, fixture(t));
    assert.equal(state.preference.enabled(), true);
    const first = await send();
    assert.equal(first.payload.text, question);
    assert.equal(first.payload.notes.length, 1);
    assert.ok(first.payload.notes[0].text.includes(path));
    assert.ok(first.payload.notes[0].text.length <= 5000);
    assert.equal((await send()).payload.notes.length, 0);
    state.id = 'second';
    assert.equal((await send()).payload.notes.length, 1);
    state.tools = false;
    state.id = 'third';
    const on = await send();
    assert.equal(on.payload.notes.length, 1);
    assert.ok(!on.server);
    await state.preference.set(false);
    assert.equal(saved.get('moesis.projectBrief.v1'), false);
    state.preference = reload();
    assert.equal(state.preference.enabled(), false);
    assert.equal(payloads.length, 4);
    state.id = 'fourth';
    const off = await send();
    assert.deepEqual(off.payload.notes, []);
    assert.ok(!off.server);
    state.tools = true;
    const offered = await send();
    assert.deepEqual(offered.payload.notes, []);
    assert.ok(offered.server);
    lookup(offered.server);
    await state.preference.set(true);
    const step = await send(true);
    assert.deepEqual(step.payload.notes, []);
    assert.deepEqual(step.payload.references, []);
  });
}

test('Free needs no registration, untrusted work and missing agents never start a request', async t => {
  const root = fixture(t);
  const { state, send, tools } = recorder(t, 'Free', root);
  state.allowed = false;
  await send();
  assert.ok(await tools.server(root));
  const other = recorder(t, 'Pro', root);
  workspace.isTrusted = false;
  try { assert.equal(await other.tools.server(root), undefined); } finally { workspace.isTrusted = true; }
  other.state.agentId = undefined;
  await other.send();
});

test('an agent without MCP can receive the bounded brief without a tool offer or call', async t => {
  const { state, send } = recorder(t, 'Future', fixture(t));
  state.supported = false;
  const { payload, server } = await send();
  assert.ok(!server);
  assert.equal(payload.notes.length, 1);
  assert.doesNotMatch(payload.notes[0].text, /project_\*/);
});

test('repeated tool notifications and late events stay within their one recorded attempt', async t => {
  const { state, send, records, turns } = recorder(t, 'Team', fixture(t));
  const event = { type: 'tool', id: 'same', title: 'Read schedule', state: 'completed' };
  state.during = async () => {
    state.listener.event(event);
    state.listener.event(event);
  };
  await send();
  const late = state.listener;
  state.during = async () => {
    late.event({ ...event, id: 'late' });
    late.event({ type: 'text', text: 'Wrong turn' });
    assert.equal(turns.live('example', 'task').answer, '');
  };
  await send();
  assert.deepEqual(records.map(item => item.steps.length), [1, 0]);
});

test('a stale stop cannot cancel the next request, and an exact stop only acts once', async t => {
  const { state, send, turns, subject } = recorder(t, 'Team', fixture(t));
  let checked = false;
  state.during = async () => {
    const ticket = turns.live('example', 'task').stopTicket;
    const stop = ticket => turns.act(subject, { ticket, action: 'stop' }, () => true);
    await assert.rejects(stop('other'));
    await stop(ticket);
    await stop(ticket);
    checked = true;
  };
  await send();
  assert.ok(checked);
  assert.equal(state.stops, 1);
});

test('a last-moment opt-out prevents dispatch and a deliberate retry sends no brief', async t => {
  const { state, send, turns, subject, errors, payloads } = recorder(t, 'Free', fixture(t));
  state.onOpen = () => state.preference.set(false);
  await send();
  assert.match(errors.shift(), /context changed/);
  state.onOpen = undefined;
  state.expected++;
  await turns.act(subject, { ticket: turns.live('example', 'task').ticket, action: 'again' }, () => true);
  assert.deepEqual(payloads[0].payload.notes, []);
});

test('folder boundaries, incomplete indexes, bounded pages and invalidated cursors', () => {
  const sources = [...files, ...Array.from({ length: 75 }, (_, n) => source(folder + '/' + n + '.ts', 'export const example = 0;'))];
  const facts = projectKnowledge(indexProject(sources.map(file => file.path), sources, true));
  const first = facts.folder(folder);
  assert.equal(first.partial, true);
  assert.ok(Buffer.byteLength(JSON.stringify(first)) <= 8192);
  assert.equal(first.next, 20);
  const more = facts.folder(folder, first.next, first.version);
  assert.notEqual(more.entries[0].path, first.entries[0].path);
  const changed = projectKnowledge(index);
  assert.throws(() => changed.folder(folder, first.next, first.version));
  for (const bad of ['../', 'x/../y', 'C:/root', '\\root', '/tmp', 'a//b'])
    assert.throws(() => facts.folder(bad));
  for (const absent of ['node_modules', '.git', folder.slice(0, -1)])
    assert.deepEqual(facts.folder(absent).entries, []);
});

test('registered editor: no idle queue scans, durable wake, reconnect, cancellation and grant loss', async t => {
  const machine = { id: 'm', account: 'owner@example.invalid', origin: 'site', workspace: null };
  const saved = new Map([['moesis.machines.registered.v1', [machine]], ['moesis.machines.listening.v1', true]]);
  const state = { get: key => saved.get(key), async update(key, value) { saved.set(key, value); } };
  const context = { subscriptions: [], globalState: state, workspaceState: state, secrets: { async get() { return 'fixture'; } } };
  const paid = { state: 'entitled', features: ['machines.personal'], email: machine.account };
  let view = paid, notify, checks = 0, job = null, prompts = 0, cancelled = false;
  const claims = [], retries = [], intervals = [];
  const account = {
    site: () => machine.origin, current: () => view, changed(fn) { notify = fn; },
    async recheck() { checks++; change(paid); return view; },
    async request(method, path, body) {
      if (path.endsWith('/confirm')) {
        if (cancelled) throw new ServiceRefusal('Cancelled', 'job-unavailable');
        return null;
      }
      assert.equal(path, '/v1/machines/m/next');
      claims.push(body.claim);
      return { job };
    }
  };
  const change = next => { view = next; notify(); };
  const event = () => { change({ state: 'checking', features: [] }); change(paid); };
  const flush = () => new Promise(resolve => setImmediate(resolve));
  t.mock.method(globalThis, 'setInterval', fn => intervals.push(fn));
  t.mock.method(globalThis, 'setTimeout', fn => {
    retries.push(fn);
    return { unref() { return this; } };
  });
  vscode.window = { async showInformationMessage() { prompts++; }, onDidChangeWindowState() {} };
  const activate = () => verificationMachines(context, account, { projects: async () => [{}] },
    { portable: async () => ({ digest: 'here' }) }, { discovery: () => 'allowed' });
  const stop = () => context.subscriptions.splice(0).forEach(item => item?.dispose?.());
  t.after(stop);
  activate();
  await flush();
  assert.equal(claims.length, 1);
  for (let second = 0; second < 3600; second += 20) {
    intervals.forEach(fn => fn());
    notify();
    await flush();
  }
  assert.equal(intervals.length + retries.length + checks, 0);
  assert.equal(claims.length, 1);
  job = { id: 'one', commit: 'c'.repeat(40), project: { digest: 'here' } };
  event();
  await flush();
  assert.equal(prompts, 1);
  stop();
  activate();
  await flush();
  assert.equal(prompts, 2);
  assert.equal(new Set(claims).size, 1);
  cancelled = true;
  job = null;
  event();
  await flush();
  assert.equal(claims.length, 4);
  change({ ...paid, state: 'service-unavailable', features: [] });
  assert.equal(retries.length, 1);
  retries.shift()();
  await flush();
  assert.equal(checks, 1);
  assert.equal(claims.length, 5);
  assert.equal(retries.length, 0);
  change({ ...paid, features: [] });
  change({ ...paid, email: 'other@example.invalid' });
  change({ state: 'no-account', features: [] });
  await flush();
  assert.equal(claims.length, 5);
});

import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { editorAccess } = require('../out/editor-access.js');
const { localFree, pictureDepths } = require('../out/project-pictures.js');
const workspace = { isTrusted: true, onDidChangeWorkspaceFolders() { } };
const vscode = {
  __esModule: true, workspace, extensions: { getExtension() { } }, EventEmitter: class {
    event() { }

    fire() { }
  }
};
const load = Module._load;
Module._load = function(id, ...args) {
  return id === 'vscode' ? vscode : load.call(this, id, ...args);
};
const { projectWork } = require('../out/project-work.js');
const { accountService } = require('../out/account.js');
Module._load = load;
const a = { identity: 'project-a', name: 'One' };
const b = { identity: 'project-b', name: 'Two' };
function fixture(saved = new Map()) {
  const globalState = { get: name => saved.get(name), update: async (name, value) => saved.set(name, value) };
  const data = { state: 'no-account', plan: 'Free', contacts: 0, answer: { state: 'registered', thisProject: true, projectId: 'one', revision: 1 } };
  const account = {
    site: () => 'offline.invalid',
    current: () => ({ state: data.state, email: data.email, plan: data.plan, features: [] }),
    changed(listener) {
      data.refresh = listener;
    },
    paidEarlier: () => false,
    async freeProject() {
      data.contacts++;
      return data.answer;
    }
  };
  return { data, work: projectWork({ globalState, subscriptions: [] }, account) };
}

test('trusted A, B and A again work concurrently without selecting a project or contacting an account', async () => {
  const saved = new Map([['previous-records', ['original']]]);
  const { work, data } = fixture(saved);
  const [admission] = await Promise.all([work.confirm(a), work.confirm(b)]);
  await work.confirm(a);
  await work.still(admission);
  assert.equal(work.view(b).state, 'active');
  assert.equal(fixture(saved).work.permitted(b), true);
  assert.equal(data.contacts, 0);
  assert.deepEqual([...saved.keys()], ['previous-records']);
  workspace.isTrusted = false;
  try {
    await assert.rejects(work.confirm(b), /Trust/);
    await assert.rejects(work.still(admission), /Trust/);
    assert.equal(await work.automatic(a), false);
    assert.equal(work.permitted(b), false);
  } finally {
    workspace.isTrusted = true;
  }
});

test('authority changes invalidate in-flight effects without gating local Free on hosted registration', async () => {
  const { data, work } = fixture();
  for (const state of ['checking', 'signing-in', 'service-unavailable', 'not-entitled', 'limit-exhausted', 'entitled', 'no-account']) {
    const previous = await work.confirm(a);
    Object.assign(data, { state, email: 'test@example.invalid', answer: { state: 'refused' } });
    data.refresh();
    await assert.rejects(work.still(previous));
    await work.confirm(b);
  }
  assert.equal(data.contacts, 0);
});

test('the versioned fallback has five views and no inherited grants', () => {
  assert.equal(localFree.version, 1);
  for (const malformed of [undefined, {}, { history: true, live: 'enterprise' }]) {
    const visible = Object.entries(pictureDepths(malformed)).filter(([, depth]) => depth !== 'off');
    assert.deepEqual(visible.map(([name]) => name), ['map', 'list', 'bubbles', 'city', 'files']);
  }

  assert.equal(pictureDepths({ city: 'off' }).city, 'off');
  const features = ['investigation.history', 'machines.team', 'agents.collaborate', 'cost.analysis', 'workspace.shared'];
  for (const status of [{ state: 'service-unavailable' }, { state: 'no-account' }, { state: 'entitled', viewAs: { unsure: true } }]) {
    const denied = editorAccess({ ...status, features, plan: 'Business' });
    assert.ok(!denied.managed && !denied.shared && !denied.costs && !denied.machines && !denied.teams);
  }
  const access = editorAccess({ state: 'entitled', plan: 'Team', features });

  assert.ok(access.teams && access.machines && access.costs && access.tabs.includes('history'));
  const free = editorAccess({ state: 'entitled', features: [], plan: 'Free', viewAs: { plan: 'Business', viewing: 'free' } });

  assert.ok(!free.managed && !free.teams && !free.costs);
  assert.ok(free.tabs.includes('agents') && free.tabs.includes('providers'));
});

test('a delayed paid response cannot restore access after sign-out', async t => {
  const saved = new Map();
  const subscriptions = [];
  let token = 'offline-fixture';
  let request;
  let release;
  const arrived = new Promise(resolve => {
    request = resolve;
  });
  const pending = new Promise(resolve => {
    release = resolve;
  });
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async url => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path === '/v1/sign-out')
      return Response.json({});
    assert.equal(path, '/v1/entitlement');
    request();
    return pending;
  };
  t.after(() => {
    globalThis.fetch = original;
    for (const item of subscriptions)
      item?.dispose?.();
  });
  Object.assign(workspace, { getConfiguration: () => ({ get() { } }), onDidChangeConfiguration() { } });
  Object.assign(vscode, {
    commands: { registerCommand() { } }, StatusBarAlignment: { Right: 2 },
    window: { state: {}, onDidChangeWindowState() { }, createStatusBarItem: () => ({ hide() { } }), registerUriHandler() { } }
  });
  const service = accountService({
    subscriptions, secrets: {
      get: async () => token, delete: async () => {
        token = undefined;
      }, onDidChange() { }
    },
    globalState: { get: key => saved.get(key), update: async (key, value) => saved.set(key, value) }
  });
  const outstanding = service.recheck();
  await arrived;
  await service.signOut();
  release(Response.json({ account: { email: 'fixture@example.invalid' }, plan: 'Team', features: ['cost.analysis'], state: 'entitled', pictures: { live: 'flat' } }));

  assert.equal((await outstanding).state, 'no-account');
  assert.equal(service.pictures().live, 'off');
  assert.equal(await service.has('cost.analysis'), false);
  assert.deepEqual(calls, ['/v1/entitlement', '/v1/sign-out']);
});

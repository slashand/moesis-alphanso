import assert from 'node:assert/strict';
import { createRequire, Module } from 'node:module';
import { test } from 'node:test';
import { activityScope, recordedRuns, visibleWorkflow } from '../out/composer-activity.js';

const require = createRequire(import.meta.url);
const account = activityScope('local', { host: 'one', email: 'test@example.invalid' });
const item = { project: 'project', session: 'session', agent: { label: 'Program' }, activityScope: account, id: 'attempt', outcome: 'completed', steps: [{}, {}] };
const list = records => recordedRuns(records, account, 'project', 'session');

test('runs deduplicate attempts, exclude other accounts, projects and sessions and separate unknown from zero', () => {
  assert.equal(list([]).incomplete, false);
  assert.equal(list(undefined).incomplete, true);
  assert.equal(list([{ ...item, activityScope: undefined }]).incomplete, true);
  assert.notEqual(account, activityScope('local', { host: 'two', email: 'test@example.invalid' }));
  const rows = list([{ ...item, outcome: 'open' }, item, item, { ...item, outcome: 'open' },
    { ...item, id: 'retry', outcome: 'failed' }, { ...item, id: 'unsent', outcome: 'not-sent' },
    { ...item, id: 'foreign', activityScope: 'other' }, { ...item, id: 'other', session: 'another' },
    { ...item, id: 'cross', project: 'other' }]);
  assert.deepEqual(rows.runs.map(row => [row.id, row.state]), [['attempt', 'completed'], ['retry', 'failed']]);
  assert.equal(rows.open.length, 0);
  assert.deepEqual(list(JSON.parse(JSON.stringify([item]))).runs[0], rows.runs[0]);
});

test('serial execution of independent steps retains prerequisites and IDs, including when two tasks have identical text', async t => {
  const load = Module._load;
  const workspace = { isTrusted: true };
  Module._load = function(id, ...args) {
    return id === 'vscode' ? { workspace } : load.call(this, id, ...args);
  };
  let agentPlans;
  try { ({ agentPlans } = require('../out/agent-plans.js')); } finally { Module._load = load; }
  const wait = () => new Promise(resolve => setImmediate(resolve));
  const ends = [];
  let scope = account;
  let discovery = 0;
  const plans = agentPlans({
    async agents() { discovery++; return [{ id: 'test', label: 'Recorder' }]; },
    scope: () => scope, elsewhere: () => false, notify() {},
    delegate(project, text, agent, signal, opened) {
      opened('session' + ends.length);
      return new Promise(resolve => ends.push(() => resolve({ outcome: 'completed' })));
    }
  });
  t.after(() => plans.dispose());
  await plans.start('p', ['a', 'b', 'c'].map(id => ({ id, agent: 'test', text: 'Same task', after: id === 'c' ? ['a', 'b'] : [] })));
  await wait();
  const before = discovery;
  const workflow = plans.workflow('p');
  assert.equal(ends.length, 1);
  assert.deepEqual(workflow.steps.map(step => step.state), ['running', 'queued', 'queued']);
  // A projection can also represent a concurrent snapshot. It must preserve both sessions.
  const parallel = structuredClone(workflow);
  Object.assign(parallel.steps[1], { session: 'session1', state: 'running' });
  const both = visibleWorkflow(parallel, 'session0', new Set(['session0', 'session1']));
  assert.deepEqual(both.steps.filter(step => step.state === 'running').map(step => step.session), ['session0', 'session1']);
  assert.deepEqual(workflow.steps[2].after, ['a', 'b']);
  assert.equal(workflow.steps.some(step => 'parent' in step), false);
  const sessions = new Set(['session0']);
  assert.equal(visibleWorkflow(workflow, 'session0', sessions).steps[1].session, undefined);
  assert.equal(visibleWorkflow(workflow, 'different', sessions), undefined);
  assert.equal(plans.workflow('elsewhere'), undefined);
  scope = 'other';
  assert.equal(plans.workflow('p'), undefined);
  scope = account;
  workspace.isTrusted = false;
  assert.equal(plans.workflow('p'), undefined);
  workspace.isTrusted = true;
  assert.equal(discovery, before);
  ends[0]();
  await wait();
  assert.equal(ends.length, 2);
  ends[1]();
  await wait();
  assert.equal(ends.length, 3);
  ends[2]();
  await wait();
  assert.equal(plans.workflow('p').id, workflow.id);
  assert.deepEqual(plans.workflow('p').steps.map(s => [s.id, s.session, s.state]),
    [['a', 'session0', 'completed'], ['b', 'session1', 'completed'], ['c', 'session2', 'completed']]);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as drained } from 'node:timers/promises';
import { AssignmentCoordinator } from '../dist/domains/scheduling/index.js';

const observationSha256 = 'b'.repeat(64);

function assignment(id, path, overrides = {}) {
  return {
    id,
    dependsOn: [],
    claims: [{ path, access: 'write' }],
    scopeComplete: true,
    resources: { slots: 1 },
    priority: 0,
    state: 'pending',
    ...overrides
  };
}

/** Deterministic fake adapters: every invocation is recorded and stays pending until the test settles it. */
function controlledAdapters(ids) {
  const adapters = {};
  const calls = [];
  const results = new Map();
  const starts = new Map();
  let active = 0;
  let peak = 0;

  for (const id of ids) {
    starts.set(id, deferred());
    adapters[id] = execution => {
      const result = deferred();
      calls.push(execution);
      results.set(id, result);
      active += 1;
      peak = Math.max(peak, active);
      starts.get(id).resolve(execution);

      return result.promise.finally(() => {
        active -= 1;
      });
    };
  }

  return {
    adapters,
    calls,
    complete: (id, outcome = 'completed') => results.get(id).resolve({ outcome }),
    dispatched: () => calls.map(execution => execution.assignmentId).sort(),
    peak: () => peak,
    reject: id => results.get(id).reject(new Error('adapter transport lost')),
    resolve: (id, value) => results.get(id).resolve(value),
    started: id => starts.get(id).promise
  };
}

function deferred() {
  let reject;
  let resolve;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });

  return { promise, reject, resolve };
}

function plan(assignments, slots = 4) {
  return { schemaVersion: 1, realm: 'repo:moesis', observationSha256, capacity: { slots }, assignments };
}

function reasons(report) {
  return Object.fromEntries(report.dispatches.map(record => [record.assignmentId, `${record.outcome}:${record.reason}`]));
}

test('a malformed, rejected or thrown adapter result is retained as unknown with its claims', async () => {
  const fake = controlledAdapters(['malformed', 'rejected']);
  const adapters = {
    ...fake.adapters,
    thrown: () => {
      throw new Error('adapter failed before reporting');
    },
    waiting: () => assert.fail('a scope-blocked assignment must not be dispatched')
  };
  const coordinator = new AssignmentCoordinator({
    adapters,
    plan: plan([
      assignment('malformed', 'website'),
      assignment('rejected', 'packages/core', { priority: 10 }),
      assignment('thrown', 'docs'),
      assignment('waiting', 'packages/core/a.ts')
    ])
  });

  const completion = coordinator.run();
  await fake.started('malformed');
  await fake.started('rejected');
  fake.resolve('malformed', { outcome: 'done' });
  fake.reject('rejected');
  const report = await completion;

  assert.equal(report.status, 'settled');
  assert.deepEqual(report.states, { malformed: 'unknown', rejected: 'unknown', thrown: 'unknown', waiting: 'pending' });
  assert.deepEqual(report.retained, ['malformed', 'rejected', 'thrown']);
  assert.deepEqual(report.blocked, [{ id: 'waiting', reason: 'collision', references: ['rejected'] }]);
  assert.deepEqual(reasons(report), {
    malformed: 'unknown:invalid-result',
    rejected: 'unknown:adapter-rejected',
    thrown: 'unknown:adapter-rejected'
  });
  assert.deepEqual(fake.dispatched(), ['malformed', 'rejected']);
});

test('an adapter calling run reentrantly shares the completion and dispatches nothing twice', async () => {
  let coordinator;
  const calls = [];
  const reentrant = [];
  const record = execution => {
    calls.push(execution.assignmentId);
    reentrant.push(coordinator.run());
    return { outcome: 'completed' };
  };
  coordinator = new AssignmentCoordinator({
    adapters: { first: record, second: record },
    plan: plan([assignment('first', 'packages/first', { priority: 10 }), assignment('second', 'packages/second')])
  });

  const completion = coordinator.run();
  const report = await completion;

  assert.deepEqual(calls, ['first', 'second']);
  assert.equal(reentrant.length, 2);
  assert.ok(reentrant.every(value => value === completion));
  assert.equal(report.status, 'settled');
  assert.deepEqual(report.states, { first: 'completed', second: 'completed' });
  assert.equal(report.dispatches.length, 2);
});

test('cancellation before run invokes no adapter', async () => {
  const fake = controlledAdapters(['first']);
  const coordinator = new AssignmentCoordinator({ adapters: fake.adapters, plan: plan([assignment('first', 'website')]) });

  coordinator.cancel();
  const report = await coordinator.run();

  assert.equal(report.status, 'cancelled');
  assert.deepEqual(report.states, { first: 'pending' });
  assert.deepEqual(report.dispatches, []);
  assert.deepEqual(fake.calls, []);
});

test('cancellation stops admission and retains in-flight claims as unknown', async () => {
  const fake = controlledAdapters(['first', 'second']);
  const coordinator = new AssignmentCoordinator({
    adapters: fake.adapters,
    plan: plan([assignment('first', 'packages/core', { priority: 10 }), assignment('second', 'website')], 1)
  });
  const completion = coordinator.run();
  const execution = await fake.started('first');

  coordinator.cancel();
  const report = await completion;
  fake.complete('first');
  await drained();

  assert.equal(report.status, 'cancelled');
  assert.deepEqual(report.states, { first: 'unknown', second: 'pending' });
  assert.deepEqual(report.retained, ['first']);
  assert.deepEqual(reasons(report), { first: 'unknown:cancelled' });
  assert.equal(execution.signal.aborted, true);
  assert.deepEqual(fake.dispatched(), ['first']);
  assert.deepEqual(coordinator.inspect().states, { first: 'unknown', second: 'pending' });
});

test('capacity limits overlap and a completed assignment releases its slot', async () => {
  const fake = controlledAdapters(['alpha', 'beta', 'gamma']);
  const coordinator = new AssignmentCoordinator({
    adapters: fake.adapters,
    plan: plan([assignment('alpha', 'packages/alpha'), assignment('beta', 'packages/beta'), assignment('gamma', 'packages/gamma')], 2)
  });

  const completion = coordinator.run();
  await fake.started('alpha');
  await fake.started('beta');
  await drained();

  assert.deepEqual(fake.dispatched(), ['alpha', 'beta']);
  assert.deepEqual(coordinator.inspect().inFlight, ['alpha', 'beta']);

  fake.complete('alpha');
  await fake.started('gamma');

  assert.deepEqual(coordinator.inspect().inFlight, ['beta', 'gamma']);

  fake.complete('beta');
  fake.complete('gamma');
  const report = await completion;

  assert.equal(report.status, 'settled');
  assert.deepEqual(report.states, { alpha: 'completed', beta: 'completed', gamma: 'completed' });
  assert.deepEqual(report.retained, []);
  assert.equal(fake.peak(), 2);
});

test('claims are recorded before an adapter is invoked', async () => {
  let coordinator;
  let observed;
  const adapters = {
    only: () => {
      observed = coordinator.inspect();
      return { outcome: 'completed' };
    }
  };
  coordinator = new AssignmentCoordinator({ adapters, plan: plan([assignment('only', 'website')]) });

  const report = await coordinator.run();

  assert.equal(observed.status, 'running');
  assert.deepEqual(observed.inFlight, ['only']);
  assert.deepEqual(observed.states, { only: 'running' });
  assert.deepEqual(reasons(report), { only: 'completed:reported' });
});

test('construction refuses invalid input and missing, extra or non-function adapters', () => {
  const pending = plan([assignment('task', 'website')]);
  const observed = plan([assignment('task', 'website', { state: 'unknown' })]);
  const run = () => ({ outcome: 'completed' });

  assert.throws(() => new AssignmentCoordinator({ plan: pending }), /Invalid assignment coordinator input/);
  assert.throws(() => new AssignmentCoordinator({ adapters: {}, plan: pending }), /no execution adapter/);
  assert.throws(() => new AssignmentCoordinator({ adapters: { ghost: run, task: run }, plan: pending }), /does not name a pending assignment/);
  assert.throws(() => new AssignmentCoordinator({ adapters: { task: run }, plan: observed }), /does not name a pending assignment/);
  assert.throws(() => new AssignmentCoordinator({ adapters: { task: 'run' }, plan: pending }), /not a function/);
  assert.throws(() => new AssignmentCoordinator({ adapters: { task: run }, plan: plan([assignment('task', '../escape')]) }), /path/i);
});

test('dependent work starts only after its prerequisite completes', async () => {
  const fake = controlledAdapters(['base', 'consumer']);
  const coordinator = new AssignmentCoordinator({
    adapters: fake.adapters,
    plan: plan([assignment('base', 'packages/protocol'), assignment('consumer', 'packages/editor', { dependsOn: ['base'], priority: 100 })])
  });

  const completion = coordinator.run();
  await fake.started('base');
  await drained();

  assert.deepEqual(fake.dispatched(), ['base']);

  fake.complete('base');
  await fake.started('consumer');
  fake.complete('consumer');
  const report = await completion;

  assert.deepEqual(report.states, { base: 'completed', consumer: 'completed' });
  assert.deepEqual(report.blocked, []);
});

test('dispatch identities are stable for the same admitted input', async () => {
  const executions = [];
  const adapters = {
    task: execution => {
      executions.push(execution);
      return { outcome: 'completed' };
    }
  };

  await new AssignmentCoordinator({ adapters, plan: plan([assignment('task', 'website')]) }).run();
  await new AssignmentCoordinator({ adapters, plan: plan([assignment('task', 'website')]) }).run();

  const [first, second] = executions;

  assert.ok(Object.isFrozen(first));
  assert.deepEqual(Object.keys(first).sort(), ['assignmentId', 'dispatchId', 'planSha256', 'signal']);
  assert.match(first.dispatchId, /^[0-9a-f]{64}$/);
  assert.match(first.planSha256, /^[0-9a-f]{64}$/);
  assert.equal(first.dispatchId, second.dispatchId);
  assert.equal(first.signal.aborted, false);
});

test('failed prerequisite leaves its dependent blocked without dispatch', async () => {
  const fake = controlledAdapters(['base', 'consumer']);
  const coordinator = new AssignmentCoordinator({
    adapters: fake.adapters,
    plan: plan([assignment('base', 'packages/protocol'), assignment('consumer', 'packages/editor', { dependsOn: ['base'] })])
  });

  const completion = coordinator.run();
  await fake.started('base');
  fake.complete('base', 'failed');
  const report = await completion;

  assert.equal(report.status, 'settled');
  assert.deepEqual(report.states, { base: 'failed', consumer: 'pending' });
  assert.deepEqual(report.blocked, [{ id: 'consumer', reason: 'dependency', references: ['base'] }]);
  assert.deepEqual(fake.dispatched(), ['base']);
});

test('intersecting scopes wait while independent assignments overlap', async () => {
  const fake = controlledAdapters(['reader', 'website', 'writer']);
  const reader = assignment('reader', 'unused', { claims: [{ path: 'packages/core/a.ts', access: 'read' }], priority: 5 });
  const coordinator = new AssignmentCoordinator({
    adapters: fake.adapters,
    plan: plan([reader, assignment('website', 'website'), assignment('writer', 'packages/core', { priority: 10 })])
  });

  const completion = coordinator.run();
  await fake.started('writer');
  await fake.started('website');
  await drained();

  assert.deepEqual(fake.dispatched(), ['website', 'writer']);
  assert.deepEqual(coordinator.inspect().inFlight, ['website', 'writer']);

  fake.complete('writer');
  await fake.started('reader');

  assert.deepEqual(coordinator.inspect().inFlight, ['reader', 'website']);

  fake.complete('reader');
  fake.complete('website');
  const report = await completion;

  assert.deepEqual(report.states, { reader: 'completed', website: 'completed', writer: 'completed' });
  assert.equal(fake.peak(), 2);
});

test('later host mutation of the supplied input does not change the admitted scope', async () => {
  const fake = controlledAdapters(['core', 'website']);
  const input = plan([assignment('core', 'packages/core'), assignment('website', 'website')], 2);
  const coordinator = new AssignmentCoordinator({ adapters: fake.adapters, plan: input });

  input.assignments[1].claims[0].path = 'packages/core';
  input.capacity.slots = 1;
  const completion = coordinator.run();
  await fake.started('core');
  await fake.started('website');
  fake.complete('core');
  fake.complete('website');
  const report = await completion;

  assert.deepEqual(fake.dispatched(), ['core', 'website']);
  assert.deepEqual(report.states, { core: 'completed', website: 'completed' });
});

test('observed running and unknown assignments are never dispatched and keep their claims', async () => {
  const fake = controlledAdapters(['overlap', 'website']);
  const coordinator = new AssignmentCoordinator({
    adapters: fake.adapters,
    plan: plan([
      assignment('observed-running', 'packages/core', { state: 'running' }),
      assignment('observed-unknown', 'docs', { state: 'unknown' }),
      assignment('overlap', 'packages/core/a.ts'),
      assignment('website', 'website')
    ])
  });

  const completion = coordinator.run();
  await fake.started('website');
  fake.complete('website');
  const report = await completion;

  assert.equal(report.status, 'settled');
  assert.deepEqual(report.retained, ['observed-running', 'observed-unknown']);
  assert.deepEqual(report.blocked, [{ id: 'overlap', reason: 'collision', references: ['observed-running'] }]);
  assert.deepEqual(fake.dispatched(), ['website']);
});

test('repeated run calls share one completion and never dispatch twice', async () => {
  const fake = controlledAdapters(['task']);
  const coordinator = new AssignmentCoordinator({ adapters: fake.adapters, plan: plan([assignment('task', 'website')]) });

  const first = coordinator.run();
  const second = coordinator.run();
  await fake.started('task');
  fake.complete('task');
  const report = await first;

  assert.equal(first, second);
  assert.equal(coordinator.run(), first);
  assert.equal(fake.calls.length, 1);
  assert.deepEqual(report.states, { task: 'completed' });
});

test('reported unknown outcome is never retried and keeps conflicting work blocked', async () => {
  const fake = controlledAdapters(['effect', 'follower']);
  const coordinator = new AssignmentCoordinator({
    adapters: fake.adapters,
    plan: plan([assignment('effect', 'packages/core', { priority: 10 }), assignment('follower', 'packages/core/x.ts')])
  });

  const completion = coordinator.run();
  await fake.started('effect');
  fake.complete('effect', 'unknown');
  const report = await completion;

  assert.deepEqual(report.states, { effect: 'unknown', follower: 'pending' });
  assert.deepEqual(report.retained, ['effect']);
  assert.deepEqual(report.blocked, [{ id: 'follower', reason: 'collision', references: ['effect'] }]);
  assert.deepEqual(reasons(report), { effect: 'unknown:reported' });
  assert.equal(fake.calls.length, 1);
});

test('synchronous cancellation from an adapter stops the rest of the selected pass', async () => {
  let coordinator;
  let execution;
  const calls = [];
  const adapters = {
    first: value => {
      calls.push(value.assignmentId);
      execution = value;
      coordinator.cancel();
      return { outcome: 'completed' };
    },
    second: value => {
      calls.push(value.assignmentId);
      return { outcome: 'completed' };
    },
    third: value => {
      calls.push(value.assignmentId);
      return { outcome: 'completed' };
    }
  };
  coordinator = new AssignmentCoordinator({
    adapters,
    plan: plan([
      assignment('first', 'packages/first', { priority: 10 }),
      assignment('observed', 'docs', { state: 'unknown' }),
      assignment('second', 'packages/second'),
      assignment('third', 'packages/third')
    ])
  });

  const report = await coordinator.run();
  await drained();

  assert.deepEqual(calls, ['first']);
  assert.equal(report.status, 'cancelled');
  assert.deepEqual(report.states, { first: 'unknown', observed: 'unknown', second: 'pending', third: 'pending' });
  assert.deepEqual(report.retained, ['first', 'observed']);
  assert.deepEqual(reasons(report), { first: 'unknown:cancelled' });
  assert.equal(execution.signal.aborted, true);
  assert.deepEqual(coordinator.inspect().states, report.states);
});

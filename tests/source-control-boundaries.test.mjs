import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = name => readFileSync(new URL('../apps/vscode/src/' + name + '.ts', import.meta.url), 'utf8');

test('new comparisons grant inspection only and saved comparisons cannot start a suite', async () => {
  const host = source('moesis');
  const view = source('source-control-objective');
  assert.match(host, /objective: objective.trim\(\),\s+policy: 'plan', authority: \{ actions: \['inspect'\]/);
  assert.doesNotMatch(view, /package\.json|adapter\.check\(/);
  assert.doesNotMatch(source('deployment-contract'), /child_process/);
  const check = view.match(/async check\(_taskId: string\) \{([^]*?)\n    \},/)[1];
  await assert.rejects(runInNewContext('(async () => {' + check + '})()'), /No registered local check/);
  assert.match(view, /Original check dispatch · unresolved/);
});

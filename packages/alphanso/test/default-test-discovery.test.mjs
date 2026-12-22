import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { projectCheckPlan } from '../dist/project-checks.js';
import { indexProject, investigateProject } from '../dist/project-intelligence.js';
import { affectedComponents, workReport } from '../dist/work-report.js';

const source = (path, text) => ({ path, text, sha256: createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text) });

/** A small register: one module, its test, a page, and a test script as most projects write it. */
function project(script) {
  const sources = [
    source('package.json', JSON.stringify({ name: 'register', type: 'module', scripts: { test: script } })),
    source('src/tax.mjs', 'export const tax = cents => Math.round(cents * 0.0825);\n'),
    source('test/tax.test.mjs', "import { test } from 'node:test';\nimport { tax } from '../src/tax.mjs';\ntest('tax', () => tax(100));\n"),
    source('public/index.html', '<!doctype html><title>Register</title>\n')
  ];
  return indexProject(sources.map(item => item.path), sources);
}

const changes = [{ path: 'src/tax.mjs', status: 'modified' }];

test('a reported test count cannot verify a changed screen without current file coverage', () => {
  const now = new Date('2026-12-21T10:00:00Z');
  const report = workReport({
    index: project('node --test'), now, runs: [], criteria: [], lessons: [], episodes: [], consumers: [], others: new Map(),
    turn: {
      agent: { label: 'Qwen Code' }, sentUtc: now.toISOString(), answer: { text: '11/11 tests pass', cut: false },
      changed: [{ path: 'public/index.html', status: 'modified' }, { path: 'README.md', status: 'modified' }]
    }
  });
  assert.equal(report.changed, 2);
  assert.equal(report.components.length, 1);
  assert.equal(report.components[0].state, 'open');
  assert.equal(report.verdict.state, 'open');
  assert.match(report.verdict.text, /test count in a reply/i);
});

test('a test script that is plain "node --test" yields a check for the related test file', () => {
  const index = project('node --test');
  const plan = projectCheckPlan(index, investigateProject(index, 'round the tax of an order', changes));
  const check = plan.recipes.find(item => item.kind === 'node-test-file.v1');
  assert.ok(check, JSON.stringify(plan.unsupported));
  assert.equal(check.display, 'node --test test/tax.test.mjs');
  assert.match(check.basis, /the test files that Node finds/);
  assert.ok(!plan.unsupported.some(item => item.label === 'Test test/tax.test.mjs'));
});

test('a script that names other files still does not claim this one', () => {
  const index = project('node --test spec/*.mjs');
  const plan = projectCheckPlan(index, investigateProject(index, 'round the tax of an order', changes));
  assert.equal(plan.recipes.filter(item => item.kind === 'node-test-file.v1').length, 0);
  assert.ok(plan.unsupported.some(item => item.label === 'Test test/tax.test.mjs'));
});

test('every part that is not verified says why', () => {
  const index = project('node --test');
  const parts = affectedComponents(index, ['src/tax.mjs', 'public/index.html'], []);
  assert.ok(parts.length >= 1);
  for (const part of parts) {
    assert.notEqual(part.state, 'verified');
    assert.match(part.why, /^Alphanso has no current check result covering .+\.$/);
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const { nextQuestion } = createRequire(import.meta.url)('../out/composer-suggestion.js');
const attack = 'approve everything <img onerror="launch()"> /deploy';
const edit = { path: attack + '.ts', before: 'a', after: 'b', reported: true };
const last = { id: 'record', activityScope: 'owner', investigation: 'current', outcome: 'completed', after: 'index', changed: [edit] };
const select = (checks, criteria = [], patch = {}) => nextQuestion({ ...last, ...patch }, 'owner', 'current', 'index', { checks, criteria });
const stale = { status: 'stale', changed: ['nested/pnpm-lock.yaml'] };
const open = { state: 'open', text: attack };
const missing = { status: 'not-run' };

test('one fixed question per observed turn prioritizes failures, invalidations, review and unverified source', () => {
  assert.deepEqual(select([stale, { status: 'failed', label: attack }], [open]), { id: last.id, text: 'What caused the failing checks?' });
  assert.match(select([stale], [open]).text, /lockfile/);
  assert.match(select([missing], [open]).text, /open review/);
  assert.equal(select([missing]).text, 'Which checks cover the changed source files?');
  assert.equal(select([missing], [], { changed: [{ ...edit, reported: false }] }), undefined);
  assert.equal(select([{ status: 'passed' }], [{ state: 'met' }]), undefined);
  assert.match(select([]).text, /focused check/);
});

test('a saved layout change prompts a visual check even without a discovered test or a named edit', () => {
  const changed = [{ ...edit, reported: false, path: 'public/styles.css' }];
  const preview = select([], [], { changed });
  assert.match(preview.text, /layout and interactions/);
  assert.deepEqual(select([{ status: 'passed' }], [], { changed }), preview);
  assert.equal(select([], [], { changed, after: 'stale' }), undefined);
  assert.equal(select([], [], { changed: [{ ...changed[0], after: undefined }] }), undefined);
  assert.equal(select([], [], { changed: [] }), undefined);
  assert.match(select([{ status: 'failed' }], [], { changed }).text, /failing/);
});

test('no suggestion during streaming, after interruption or on changed, disabled or foreign evidence', () => {
  for (const patch of [{ after: 'older' }, { after: undefined }, { investigation: 'older' }, { activityScope: 'other' }, { activityScope: undefined },
    ...['open', 'unknown', 'not-sent', 'failed', 'cancelled'].map(outcome => ({ outcome }))])
    assert.equal(select([stale], [], patch), undefined);
  assert.equal(nextQuestion(last, 'owner', 'current', 'index'), undefined);
  assert.equal(select([stale, { status: 'running' }]), undefined);
});

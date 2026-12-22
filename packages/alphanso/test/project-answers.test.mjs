import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AnswerReceiptStore, writeJsonAtomic } from '../dist/project-workspace.js';

const project = 'a'.repeat(64);
const attempt = {
  project, session: 'session', investigation: 'investigation', approvedUtc: '2026-12-15T00:00:00.000Z', routing: 'automatic', profileId: 'reader',
  providerFingerprint: 'b'.repeat(64), origin: 'http://127.0.0.1:1', promptSha256: 'c'.repeat(64), promptBytes: 100, maximumOutputTokens: 2048, timeoutMs: 60000
};

test('a record is replaced while other parts of the program keep reading it', async t => {
  const home = await mkdtemp(join(tmpdir(), 'alphanso-replace-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const path = join(home, 'record.json');
  const padding = 'x'.repeat(200_000);
  await writeJsonAtomic(path, { value: 0, padding });
  // Race each replacement against three readers. Continuous reopening can starve
  // Windows rename indefinitely. Join every operation before fixture teardown.
  for (let value = 1; value <= 60; value++) {
    const writer = writeJsonAtomic(path, { value, padding });
    const readers = Array.from({ length: 3 }, async () => {
      const record = JSON.parse(await readFile(path, 'utf8'));
      assert.ok(record.value === value - 1 || record.value === value);
      assert.equal(record.padding, padding);
    });
    for (const result of await Promise.allSettled([writer, ...readers]))
      if (result.status === 'rejected')
        throw result.reason;
  }

  assert.equal(JSON.parse(await readFile(path, 'utf8')).value, 60);
  assert.deepEqual(await readdir(home), ['record.json']);
});

test('a receipt is written before sending, ends once and reads as unknown when its process has gone', async t => {
  const home = await mkdtemp(join(tmpdir(), 'alphanso-answers-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = new AnswerReceiptStore(home);
  const first = await store.open(attempt);

  assert.equal((await store.list(project)).receipts[0].outcome, 'open');
  const closed = await store.close(first, { outcome: 'answered', elapsedMs: 5, citations: { matched: 1, total: 2 }, notes: 1 });

  assert.equal(closed.outcome, 'answered');
  assert.equal((await store.close(first, { outcome: 'refused' })).outcome, 'answered');

  const second = await store.open({ ...attempt, approvedUtc: '2026-12-15T00:01:00.000Z' });
  const path = join(home, 'projects', project, 'answers', second.id + '.json');
  const saved = JSON.parse(await readFile(path, 'utf8'));
  await writeFile(path, JSON.stringify({ ...saved, owner: { ...saved.owner, pid: 2147483646, instance: 'ended' } }));

  assert.deepEqual((await store.list(project)).receipts.map(item => item.outcome), ['answered', 'unknown']);
  assert.equal((await readdir(join(home, 'projects', project, 'answers'))).length, 2);
  assert.deepEqual((await store.list('d'.repeat(64))).receipts, []);
  await assert.rejects(store.open({ ...attempt, project: '../other' }), /canonical project identity/);
});

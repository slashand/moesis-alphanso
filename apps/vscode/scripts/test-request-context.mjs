// Offline acceptance against the compiled workspace or an isolated installed extension.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = process.env.MOESIS_REPLAY_PACKAGE ?? fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(join(root, 'package.json'));
const { outgoingContext, fileSections } = require('@moesis/alphanso/project-workspace');
const { askModel, modelStyles, serializeModelRequest } = require('@moesis/moesis/model-wire');
const { connectOwnModel } = require('@moesis/moesis/own-model');
const questions = ['Review this order log.', 'Which total was wrong?', 'What about tax?'];
const brief = 'Project policy: Round tax once at 8.25 percent.'.padEnd(8000, ' ');
const log = 'Order 73 | subtotal 1000 | tax 83 | recorded total 1082'.padEnd(12000, ' ');
const entry = (text, version = '1') => ({ kind: 'project', key: 'guide', version, text });
const user = text => ({ role: 'user', text });
const assistant = text => ({ role: 'assistant', calls: [], text });
const count = (text, term) => text.split(term).length - 1;
const reader = { sent() {}, text() {}, thought() {} };
const route = { model: 'fixture', label: 'Synthetic', chosen: true, endpoint: 'https://offline.invalid/v1', style: 'openai-chat', silenceMs: 1000, key: async () => 'fixture' };
const plan = (turns, question) => ({ turns, question, scope: 'one', epoch: 'r1', route: 'local', authorized: () => true, serialize: JSON.stringify });
const script = (text = 'Recorded answer') => Response.json({ choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }] });

test('63 final transport comparisons across the seven encoders, including marked historical briefs', async () => {
  let attempts = 0;
  for (const style of modelStyles) for (const scenario of ['repeated', 'import', 'saved']) {
    const engine = outgoingContext('one'), history = [];
    for (const [index, question] of questions.entries()) {
      const access = { ...route, style };
      const prefix = !index || scenario === 'repeated' ? brief : '';
      const tail = (!index && scenario === 'saved' ? log : '') + question;
      const temporary = !index && scenario !== 'saved' ? log : '';
      const canonical = user(prefix + tail);
      const current = temporary ? { ...user(prefix + temporary + tail), pictures: ['cGljdHVyZQ=='] } : canonical;
      if (prefix) {
        engine.bind(canonical, [entry(prefix), tail]);
        if (temporary) engine.bind(current, [entry(prefix), temporary + tail]);
      }
      const turns = [...history, current], request = { system: 'Do not edit.', turns, tools: [], maximumOutputTokens: 400 };
      const serialize = selected => serializeModelRequest(access, { ...request, turns: selected });
      const original = serialize(turns);
      const attempt = engine.prepare({ ...plan(turns, question), serialize });
      let wire;
      await assert.rejects(askModel(access, request, reader, new AbortController().signal, 1000, async (url, init) => {
        attempts++;
        assert.equal(new URL(url).hostname, 'offline.invalid');
        wire = init.body;
        return Response.json({}, { status: 403 });
      }, attempt), /refused/);
      const receipt = attempt.finish('refused');
      assert.equal(receipt.originalBytes, Buffer.byteLength(original));
      assert.equal(receipt.bodyBytes, Buffer.byteLength(wire));
      assert.equal(count(wire, brief), 1);
      assert.equal(count(wire, log), Number(!index || scenario === 'saved'));
      assert.equal(count(wire, 'cGljdHVyZQ=='), Number(Boolean(temporary)));
      assert.ok(wire.includes(question));
      assert.equal(serialize(turns), original);
      if (scenario !== 'repeated' || !index) assert.equal(wire, original);
      else assert.equal(count(original, brief), index + 1);
      if (style === 'openai-chat') console.log('Fixture', scenario, index + 1, receipt.originalBytes, receipt.bodyBytes,
        'brief', count(original, brief), count(wire, brief), 'reference', count(wire, log), 'picture', count(wire, 'cGljdHVyZQ=='));
      history.push(canonical, assistant('Recorded answer ' + index));
      assert.throws(() => attempt.take());
      assert.throws(() => attempt.finish('responded'));
    }
    engine.dispose();
  }
  assert.equal(attempts, 63);
});

async function sessionFor(t, overrides = {}, resume) {
  const bodies = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new URL(url).hostname, 'offline.invalid');
    bodies.push(options.body);
    return overrides.reply ? overrides.reply(bodies.length) : script();
  });
  const host = { mode: 'chat', modes: ['chat'], tools: [], recall: async () => [], attached: async () => log,
    routes: async () => [route], reviewExcerpts: async () => 'excerpts', excerptReviewEnabled: () => true, ...overrides };
  const link = connectOwnModel('fixture', host, { name: 'offline', version: '1' });
  const session = await link.open({ cwd: process.cwd(), tools: [], resume }, { event() {} });
  const send = (text, opts) => session.send({ text, notes: [], references: [], ...opts }, () => {});
  t.after(() => link.dispose());
  return { session, link, host, send, bodies };
}

const reference = name => [{ name, path: join(process.cwd(), name) }];
const note = { context: true, name: 'Alphanso context', text: brief };
const imported = { added: true, name: 'input.txt', text: log };

for (const kind of ['import', 'saved', 'duplicates']) test('current conversation and serialized follow-ups · ' + kind, async t => {
  const { bodies, session, send } = await sessionFor(t);
  for (const [i, question] of questions.entries()) {
    const first = kind === 'saved' ? { references: reference('orders.txt'), notes: [note] } :
      { notes: [note, imported], pictures: ['cGljdHVyZQ=='] };
    const result = await send(question, i === 0 ? first : kind === 'duplicates' ? { notes: Array(i + 1).fill(note) } : { reuseContext: true });
    assert.equal(result.outcome, 'completed');
    const wire = bodies.at(-1), [receipt] = result.usage.contextRequests;
    assert.equal(receipt.state, 'responded');
    assert.equal(receipt.duplicates, kind === 'duplicates' ? i : 0);
    assert.equal(receipt.bodyBytes, Buffer.byteLength(wire));
    assert.equal(count(wire, brief), 1);
    assert.equal(count(wire, log), Number(!i || kind === 'saved'));
    assert.equal(count(wire, 'cGljdHVyZQ=='), Number(!i && kind !== 'saved'));
    assert.equal(count(JSON.stringify(session.turns), log), Number(kind === 'saved'));
    assert.equal(count(JSON.stringify(session.turns), 'cGljdHVyZQ=='), 0);
    assert.ok(wire.includes(question));
    assert.equal(bodies.length, i + 1);
    console.log('Session', kind, i + 1, receipt.originalBytes, receipt.bodyBytes, 'brief', receipt.duplicates + 1, 1, 'saved', Number(kind === 'saved'), 'import', Number(kind !== 'saved' && !i));
  }
});

const table = 'order,subtotal,tax,total\n' + Array.from({ length: 480 }, (_, i) => `${100 + i},1000,83,1083\n`).join('').replace('172,1000,83,1083', '73,1000,83,1082');
const specific = 'What tax was recorded for order 73?';
const start = send => send('Keep the checkout read only. Tax is 8.25 percent. No adjustments apply.', { references: reference('log.csv') });

test('reviewed ranges preserve the original file, policy and one-cent discrepancy', async t => {
  let shown;
  const { send, bodies, session } = await sessionFor(t, { attached: async () => table, reviewExcerpts: async preview => {
    shown = preview;
    assert.equal(bodies.length, 1);
    return 'excerpts';
  } });
  await start(send);
  const end = await send(specific);
  assert.ok(shown.omitted.length && shown.kept.length);
  assert.doesNotMatch(JSON.stringify(shown), /1000,83|https|token/);
  const wire = bodies.at(-1);
  assert.match(wire, /read only.*No adjustments apply/);
  const [, subtotal, tax, total] = wire.match(/73,(\d+),(\d+),(\d+)/).map(Number);
  assert.equal(Math.round(subtotal * 0.0825), tax);
  assert.equal(subtotal + tax - total, 1);
  assert.ok(session.turns[0].text.includes(table));
  assert.equal(bodies.length, 2);
  const [receipt] = end.usage.contextRequests;
  assert.equal(receipt.bodyBytes, Buffer.byteLength(wire));
  console.log('Approved CSV', receipt.originalBytes, receipt.bodyBytes, receipt.excluded);
  for (const query of ['What about tax?', 'Compare order 73 to all others', 'No changes to order 73', '¿Cuánto pagó el 73?', 'Mina’s decision', 'Earlier order 73']) {
    await send(query);
    assert.ok(JSON.parse(bodies.at(-1)).messages[1].content.includes(table));
  }
});

for (const change of ['file', 'settings', 'model', 'permissions', 'workspace', 'cancel', 'dispose']) test('review expires on ' + change, async t => {
  let permitted = true;
  const { send, host, link, bodies } = await sessionFor(t, { attached: async () => table, reviewExcerpts: async () => {
    if (change === 'file') host.attached = async () => table + '777,12,0,12\n';
    if (change === 'settings') host.excerptReviewEnabled = () => false;
    if (change === 'model') host.routes = async () => [{ ...route, model: 'other' }];
    if (change === 'permissions' || change === 'workspace') permitted = false;
    if (change === 'dispose') link.dispose();
    return change === 'cancel' ? 'cancel' : 'excerpts';
  } });
  await start(send);
  if (change === 'dispose') assert.equal((await send(specific)).outcome, 'stopped');
  else await assert.rejects(send(specific, { active: () => permitted }));
  assert.equal(bodies.length, 1);
});

test('Off, resumed legacy turns and a new objective never revive private overlays', async t => {
  const { send, bodies, link } = await sessionFor(t, { recall: async () => [{ asked: 'Keep Mina and 明. Do not charge twice.', answered: 'Noted.' }] }, 'earlier');
  await send('Review', { notes: [note, imported] });
  await send('Next', { contextOff: true, notes: [note] });
  assert.match(bodies[1], /Keep Mina and 明. Do not charge twice./);
  assert.equal(count(bodies[1], brief) + count(bodies[1], log), 0);
  const next = await link.open({ cwd: process.cwd(), tools: [] }, { event() {} });
  await next.send({ text: 'New objective', notes: [], references: [] }, () => {});
  assert.doesNotMatch(bodies[2], /Mina|Project policy|Order 73/);
});

test('cache pricing, conflicting revisions, uncertain delivery and permission check', () => {
  const engine = outgoingContext('one'), question = 'Keep all evidence.';
  const turns = ['A', 'B', 'A', 'A'].map(version => {
    const part = entry(version + brief, version), turn = user(part.text + question);
    engine.bind(turn, [part, question]);
    return turn;
  });
  const args = plan(turns, question), original = JSON.stringify(turns);
  const quote = body => ({ complete: true, rateId: 'fixture', extraMicros: 0, freshRate: 4, readRate: .1, writeRate: 5,
    input: body === original ? 2000 : 1500, read: body === original ? 1800 : 0, write: 0 });
  for (const options of [{ prefixLocked: true }, { estimate: () => null }, { estimate: quote }])
    assert.equal(engine.prepare({ ...args, ...options }).take(), original);
  const chosen = engine.prepare({ ...args, estimate: body => ({ ...quote(body), read: 0 }) });
  assert.equal(count(chosen.take(), brief), 3);
  assert.equal(chosen.finish('unknown').inputTokens, undefined);
  let allowed = true;
  const attempt = engine.prepare({ ...args, authorized: () => allowed });
  allowed = false;
  assert.throws(() => attempt.take());
  engine.dispose();
});

test('dependency closure, single-use consent, stale scope and exact history integrity', () => {
  const engine = outgoingContext('one');
  const chunks = ['Order 73 and tax.\n', 'Adjustment for Mina.\n', 'Auxiliary\n'.repeat(90)];
  let end = 0;
  const parts = fileSections('orders.csv', '1', chunks.join(''), chunks.map((chunk, i) => ({
    id: String(i), end: end += chunk.length, optional: true, requires: !i ? ['1'] : []
  })));
  const original = user(chunks.join(''));
  engine.bind(original, parts);
  const args = plan([original, assistant('Read only.'), user(specific)], specific);
  assert.ok(engine.preview(args));
  assert.throws(() => engine.prepare({ ...args, epoch: 'changed' }, true));
  assert.throws(() => engine.prepare(args, true));
  assert.throws(() => engine.prepare({ ...args, scope: 'new' }));
  assert.ok(engine.preview(args));
  const approved = engine.prepare(args, true);
  assert.match(approved.take(), /Adjustment for Mina/);
  assert.throws(() => engine.prepare(args, true));
});

test('network interruption stays unknown with no fallback or retry', async t => {
  const { send, bodies } = await sessionFor(t, { routes: async () => [route, { ...route, chosen: false }], reply: () => { throw Error('stopped'); } });
  const result = await send('test');
  assert.equal(result.outcome, 'unknown');
  assert.equal(result.usage.contextRequests[0].state, 'unknown');
  assert.equal(bodies.length, 1);
});

test('fallback gets its own receipt only on a confirmed connection failure', async t => {
  const { send, bodies } = await sessionFor(t, { routes: async () => [route, { ...route, chosen: false, model: 'backup' }],
    reply: n => n === 1 ? Promise.reject(new TypeError('failed', { cause: { code: 'ECONNREFUSED' } })) : script() });
  const result = await send('test');
  assert.deepEqual(result.usage.contextRequests.map(row => row.state), ['not sent', 'responded']);
  assert.equal(JSON.parse(bodies[1]).model, 'backup');
});

test('a tool round preserves results and the current picture, the next message retains only the result', async t => {
  const { send, bodies } = await sessionFor(t, { mode: 'read', modes: ['read'],
    tools: [{ name: 'read_fixture', description: 'Read', parameters: { type: 'object' }, kind: 'search', right: 'read',
      prepare: async () => ({ title: 'Read', paths: [], run: async () => 'Observed checkout 73' }) }],
    reply: n => n !== 1 ? script() : Response.json({ choices: [{ message: { role: 'assistant', tool_calls: [
      { id: 'call1', type: 'function', function: { name: 'read_fixture', arguments: '{}' } }
    ] }, finish_reason: 'tool_calls' }] }) });
  const end = await send('Check order', { notes: [imported, note], pictures: ['cGljdHVyZQ=='] });
  assert.equal(end.usage.contextRequests.length, 2);
  assert.equal(count(bodies[1], 'Observed checkout 73'), 1);
  assert.equal(count(bodies[1], log), 1);
  await send('Follow up');
  assert.equal(count(bodies[2], 'Observed checkout 73'), 1);
  assert.equal(count(bodies[2], log) + count(bodies[2], 'cGljdHVyZQ=='), 0);
});

test('installed agents have handoff-only explanations and both folder separators still work', () => {
  const window = {};
  runInNewContext(readFileSync(join(root, 'media/project-turn.js'), 'utf8'), { window });
  const { contextReceipt } = window.moesisTurn({ escape: String });
  for (const agent of ['Qwen Code', 'Codex', 'Claude Code']) {
    const evidence = contextReceipt({ agent, agentManaged: true });
    assert.ok(evidence.includes(agent));
    assert.match(evidence, /manages its own requests/);
    assert.doesNotMatch(evidence, /Original|Prepared|Cache read|Cache write|tokens/);
  }
  const mentions = require('@moesis/alphanso/project-mentions');
  for (const separator of ['/', '\\']) {
    const draft = 'Check @src' + separator + 'menu' + separator;
    const state = mentions.current(draft, draft.length, draft.length);
    assert.equal(state.query, 'src/menu/');
    assert.equal(mentions.complete(draft, state, { kind: 'folder', path: 'src/menu/Food sales' }).replacement,
      '@"src' + separator + 'menu' + separator + 'Food sales' + separator);
    assert.equal(mentions.outgoing(draft + 'orders.csv'), draft + 'orders.csv');
    assert.equal(mentions.search(draft + 'orders.csv'), 'Check src/menu/orders.csv');
    assert.equal(mentions.tokens(draft + 'orders.csv')[0].path, 'src/menu/orders.csv');
  }
});

test('140 long and mixed histories never collapse a decision, revision boundary, tool result or manual lookalike', () => {
  for (let seed = 0; seed < 140; seed++) {
    const engine = outgoingContext('one'), turns = [];
    const question = 'Mina said no. Do not delete anything. 先检查税额。';
    let previous, copies = 0;
    const length = 4 + (seed * 19) % 95;
    for (let i = 0; i < length; i++) {
      const id = (Math.floor(i / (seed % 5 + 1)) + seed) % 3;
      const part = entry('Automatic record ' + String(id).repeat(150), String(id));
      if (id !== previous) copies++;
      previous = id;
      const current = user(part.text + question);
      engine.bind(current, [part, question]);
      turns.push(current);
      if (i + 1 < length) turns.push(assistant('Do not reset the ledger. Approval denied.'), { role: 'tool', text: 'Record ' + i });
    }
    turns.unshift(user('Earlier decision. Automatic record ' + '0'.repeat(150)));
    const unchanged = JSON.stringify(turns);
    const attempt = engine.prepare(plan(turns, question));
    const body = attempt.take();
    assert.equal(count(body, question), length);
    assert.equal(count(body, 'Approval denied.'), length - 1);
    assert.equal(count(body, 'Automatic record '), copies + 1);
    assert.deepEqual(JSON.parse(body).filter(t => t.role === 'tool'), turns.filter(t => t.role === 'tool'));
    assert.equal(JSON.stringify(turns), unchanged);
    assert.equal(attempt.finish('responded').duplicates, length - copies);
    engine.dispose();
  }
});

test('reported cache creation and reads remain separate, cumulative stream events count once', async t => {
  const events = [
    { type: 'message_start', message: { usage: { input_tokens: 30, cache_read_input_tokens: 40, cache_creation_input_tokens: 20, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Recorded.' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } },
    { type: 'message_stop' }
  ];
  const { send, bodies } = await sessionFor(t, { routes: async () => [{ ...route, style: 'anthropic-messages' }],
    reply: () => new Response(events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join(''), { headers: { 'Content-Type': 'text/event-stream' } }) });
  const end = await send('Review', { notes: [note, note] });
  assert.equal(bodies.length, 1);
  assert.equal(count(bodies[0], brief), 2);
  const [row] = end.usage.contextRequests;
  assert.equal(row.reason, 'keep cached prefix');
  assert.deepEqual([row.inputTokens, row.cachedTokens, row.cacheWriteTokens, row.outputTokens], [90, 40, 20, 7]);
  assert.doesNotMatch(JSON.stringify(row), /fixture|Project policy|offline\.invalid|Review/);
});

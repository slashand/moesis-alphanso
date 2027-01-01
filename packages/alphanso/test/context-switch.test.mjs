import assert from 'node:assert/strict';
import test from 'node:test';
import { contextSwitch, maximumPassedTokens } from '../dist/project-workspace.js';

const session = {
  id: 's', objective: 'Make the export resumable', decisions: [
    { id: '1', at: '2026-01-01T00:00:00Z', text: 'Keep the file format', scope: 'project' },
    { id: '2', at: '2026-01-05T00:00:00Z', text: 'Use one retry', scope: 'project' }
  ], investigations: [1, 2, 3, 4].map(at => ({ id: 'i' + at, question: 'Question ' + at }))
};
const turn = (at, agent, extra = {}) => ({
  id: 't' + at, session: 's', investigation: 'i' + at, agent: { id: agent, label: agent.toUpperCase() }, sentUtc: `2026-01-0${at}T00:00:00Z`,
  outcome: 'completed', answer: { cut: false, text: 'Answer ' + at }, changed: [{ path: `src/file${at}.ts`, reported: true }], steps: [], ...extra
});

test('a new recipient gets one short record of the whole objective', () => {
  const result = contextSwitch({ session, turns: [turn(1, 'a'), turn(2, 'a')], recipient: 'b' });
  assert.equal(result.missed, 2);
  for (const text of ['You take over an objective from A', 'Make the export resumable', 'Keep the file format', 'Use one retry', 'src/file1.ts', 'Answer 2'])
    assert.ok(result.text.includes(text), text);
  assert.ok(result.text.indexOf('Answer 2') < result.text.indexOf('Answer 1'), 'newest first');
});

test('a recipient that returns gets only what it missed', () => {
  const result = contextSwitch({ session, turns: [turn(1, 'b'), turn(2, 'b'), turn(3, 'a')], recipient: 'b' });
  assert.equal(result.missed, 1);
  assert.match(result.text, /You worked on this objective before\. Since your last answer one message went to A/);
  for (const text of ['Answer 1', 'Answer 2', 'src/file1.ts', 'Keep the file format'])
    assert.ok(!result.text.includes(text), text);
  assert.ok(result.text.includes('Answer 3') && result.text.includes('Use one retry'));
  assert.equal(contextSwitch({ session, turns: [turn(1, 'a'), turn(2, 'b')], recipient: 'b' }), undefined, 'it missed nothing');
});

test('a message that nobody received and other objectives never count', () => {
  const turns = [turn(1, 'a', { outcome: 'not-sent' }), turn(2, 'a', { session: 'other' }), turn(3, 'a', { outcome: 'sign-in' })];
  assert.equal(contextSwitch({ session, turns, recipient: 'b' }), undefined);
});

test('the text stays inside its budget however long the conversation is, and says what it left out', () => {
  const output = 'x'.repeat(40_000);
  const turns = Array.from({ length: 60 }, (_, at) => turn(at % 4 + 1, 'a', { answer: { cut: false, text: 'begin ' + 'word '.repeat(4000) + 'the result' }, steps: [{ title: 'Run', output }],
    changed: [{ path: `src/${'deep/'.repeat(20)}file${at}.ts`, reported: true }] }));
  const criteria = [{ text: 'It resumes after a restart', state: 'open' }, { text: 'Done already', state: 'met' }];
  const standings = [{ label: 'export tests', state: 'failed', changed: [] }, { label: 'lint', state: 'passed', changed: [] }];
  const result = contextSwitch({ session, turns, recipient: 'b', criteria, standings });
  assert.ok(result.passed <= maximumPassedTokens + 60, String(result.passed));
  assert.ok(result.full > 500_000, String(result.full));
  for (const text of ['It resumes after a restart', 'export tests: failed', 'left out to save tokens', 'Keep the file format'])
    assert.ok(result.text.includes(text), text);
  assert.ok(!result.text.includes('Done already') && !result.text.includes('lint') && !result.text.includes(output.slice(0, 200)));
});

test('a long last answer keeps its result', () => {
  const result = contextSwitch({ session, turns: [turn(1, 'a', { answer: { cut: false, text: 'begin ' + 'word '.repeat(2000) + 'THE RESULT' } })], recipient: 'b' });
  assert.ok(result.text.includes('begin') && result.text.includes('THE RESULT'));
});

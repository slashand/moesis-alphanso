import assert from 'node:assert/strict';
import { test } from 'node:test';
import { smallTalk } from '../dist/project-workspace.js';

test('a greeting or a microphone test gets a reply of its own, and a real question never does', () => {
  for (const text of ['So can you hear me speak right now?', 'mic test one two', 'Hello Alphanso!'])
    assert.ok(smallTalk(text), text);
  for (const text of ['can you hear the event in sidebar.js?', 'how does the microphone start?', 'hello world example', 'test'])
    assert.equal(smallTalk(text), undefined, text);
});

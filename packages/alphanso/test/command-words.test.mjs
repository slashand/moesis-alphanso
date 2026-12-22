import assert from 'node:assert/strict';
import test from 'node:test';
import { commandWords } from '../dist/work-guide.js';

test('ambiguous and long history entries stay whole', () => {
  for (const input of ['pwsh -File "test.ps1"', 'sh -c "one" "two"', 'sh -c "one', 'sh -c "one\ntwo"', 'sh -c "' + 'a'.repeat(200000) + '"'])
    assert.equal(commandWords(input), input);
});

test('recognizes shell labels and complete quoted command arguments', () => {
  for (const input of ['run pnpm test', 'shell: pnpm test (check)', 'bash -lc "pnpm test"', 'cmd /c "pnpm test"',
    '"C:\\Program Files\\PowerShell\\pwsh.exe" -c "pnpm test"', "pwsh -NoProfile -Command 'pnpm test'"])
    assert.equal(commandWords(input), 'pnpm test');
});

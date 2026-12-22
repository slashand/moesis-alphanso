import assert from 'node:assert/strict';
import test from 'node:test';
import { applyCommand, decodeEnvelope, initialState } from '../dist/index.js';

function envelope(id) {
  const uri = 'file:///project/main.ts';
  const snapshot = {
    uri, documentVersion: 1, sourceSha256: 'a'.repeat(64), toolSha256: 'b'.repeat(64),
    contextSha256: 'c'.repeat(64), analysisTarget: 'host'
  };
  const task = {
    id, objective: 'Inspect the input contract', policy: 'plan', state: 'planning', snapshot,
    authority: { actions: ['inspect'], files: [uri], egress: 'denied' },
    requiredEvidence: ['plan'], evidence: []
  };
  return {
    id: 'package-command', expectedRevision: 0,
    command: { type: 'create-package', packageId: 'package-1', items: [{ key: 'contract', task }] }
  };
}

test('a package rejects reserved task identities before admission or mutation', () => {
  const state = initialState();
  assert.equal(decodeEnvelope(envelope('inspection')).command.items[0].task.id, 'inspection');

  for (const id of ['__proto__', 'constructor', 'prototype']) {
    assert.throws(() => decodeEnvelope(envelope(id)), /Invalid work package identity/);
    assert.throws(() => applyCommand(state, envelope(id)), /Invalid work package identity/);
    assert.equal(Object.hasOwn({}, 'prerequisiteSha256'), false);
    assert.equal(Object.keys(state.tasks).length, 0);
  }
});

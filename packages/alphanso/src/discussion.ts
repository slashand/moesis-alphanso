import { createHash } from 'node:crypto';
import { decodeDiscussionOrigin, decodeDiscussionSnapshot, decodeDiscussionTurns, MAXIMUM_DISCUSSION_TURNS } from './codec.js';
import { sameSnapshot } from './engine.js';
import type { Snapshot, Task } from './protocol.js';

export {
  decodeDiscussionTurn, decodeDiscussionTurns, MAXIMUM_DISCUSSION_TURNS, MAXIMUM_DISCUSSION_BYTES,
  MAXIMUM_DISCUSSION_QUESTION_BYTES, MAXIMUM_DISCUSSION_ANSWER_BYTES
} from './codec.js';

export type DiscussionReference = Readonly<{
  id: string;
  snapshot: Snapshot;
  prerequisiteSha256: string | null;
  questionSha256: string;
  answerSha256: string;
  origin: string;
  providerFingerprint: string;
  observedUtc: string;
  sourceState: 'current' | 'stale';
  content: 'omitted-untrusted-text'
}>;
type SourceBinding = {
  snapshot: Snapshot;
  prerequisiteSha256?: string | null
};
const hash = (text: string) => createHash('sha256').update(JSON.stringify(text)).digest('hex');

/** Current means matching source/context/prerequisite identity, never a correct or accepted answer. */
export function discussionSourceState(task: SourceBinding, binding: SourceBinding): 'current' | 'stale' {
  return sameSnapshot(task.snapshot, binding.snapshot) && (task.prerequisiteSha256 ?? undefined) === (binding.prerequisiteSha256 ?? undefined) ? 'current' : 'stale';
}

function freeze<Value>(value: Value): Value {
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value))
      freeze(entry);
    Object.freeze(value);
  }
  return value;
}
/** Content-minimized local references; no automatic sharing, execution, evidence or credential import. */
export function createDiscussionReferences(task: Pick<Task, 'snapshot' | 'prerequisiteSha256' | 'workspace'>): readonly DiscussionReference[] {
  return freeze(decodeDiscussionTurns(task.workspace?.discussion ?? []).map(turn => ({
    id: turn.id, snapshot: structuredClone(turn.snapshot),
    prerequisiteSha256: turn.prerequisiteSha256 ?? null, questionSha256: hash(turn.question), answerSha256: hash(turn.answer),
    origin: turn.origin, providerFingerprint: turn.inferenceFacts.providerFingerprint, observedUtc: turn.inferenceFacts.observedUtc,
    sourceState: discussionSourceState(task, turn), content: 'omitted-untrusted-text' as const
  })));
}

export function decodeDiscussionReferences(value: unknown): readonly DiscussionReference[] {
  if (!Array.isArray(value) || value.length > MAXIMUM_DISCUSSION_TURNS || Reflect.ownKeys(value).length !== value.length + 1 ||
    Array.from({ length: value.length }, (unused, index) => index).some(index => !Object.hasOwn(value, index) || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, index)!, 'value')))
    throw new Error('Invalid discussion reference list');
  const references = value.map(input => {
    const fields = ['id', 'snapshot', 'prerequisiteSha256', 'questionSha256', 'answerSha256', 'origin', 'providerFingerprint', 'observedUtc', 'sourceState', 'content'];
    if (!input || typeof input !== 'object' || Array.isArray(input) || ![Object.prototype, null].includes(Object.getPrototypeOf(input)) ||
      Reflect.ownKeys(input).length !== fields.length || fields.some(key => !Object.hasOwn(input, key)) || Reflect.ownKeys(input).some(key =>
        typeof key !== 'string' || !fields.includes(key) || !Object.hasOwn(Object.getOwnPropertyDescriptor(input, key)!, 'value')))
      throw new Error('Invalid closed discussion reference');
    const entry = input as Record<string, unknown>;
    if (typeof entry.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(entry.id) || ['constructor', 'prototype', '__proto__'].includes(entry.id) ||
      ![entry.questionSha256, entry.answerSha256, entry.providerFingerprint].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)) ||
      entry.prerequisiteSha256 !== null && (typeof entry.prerequisiteSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.prerequisiteSha256)) ||
      typeof entry.observedUtc !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(entry.observedUtc) || !Number.isFinite(Date.parse(entry.observedUtc)) ||
      new Date(entry.observedUtc).toISOString() !== entry.observedUtc || (entry.sourceState !== 'current' && entry.sourceState !== 'stale') || entry.content !== 'omitted-untrusted-text')
      throw new Error('Invalid discussion reference provenance');
    return {
      id: entry.id, snapshot: decodeDiscussionSnapshot(entry.snapshot), prerequisiteSha256: entry.prerequisiteSha256 as string | null,
      questionSha256: entry.questionSha256 as string, answerSha256: entry.answerSha256 as string, origin: decodeDiscussionOrigin(entry.origin),
      providerFingerprint: entry.providerFingerprint as string, observedUtc: entry.observedUtc, sourceState: entry.sourceState as 'current' | 'stale', content: 'omitted-untrusted-text' as const
    };
  });
  if (new Set(references.map(reference => reference.id)).size !== references.length || Buffer.byteLength(JSON.stringify(references)) > 64 * 1024)
    throw new Error('Discussion reference identity or byte bound exceeded');
  return freeze(references);
}

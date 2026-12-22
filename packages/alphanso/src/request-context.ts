// Adapted from the supplied Moesis Context Kit, context.cjs, history.cjs, outgoing.cjs and receipts.cjs.
// Only the host can bind a source. There is no transport, storage or authorization in this module.
import { createHash } from 'node:crypto';

type RecordPart = Readonly<{
  kind: 'project' | 'file';
  key: string;
  version: string;
  text: string;
  optional?: boolean;
  requires?: readonly string[];
  range?: string
}>;

/** A literal is protected verbatim. Only host-issued project and saved-file records are selectable. */
export type ContextPart = string | RecordPart;

/** Split an authorized historical file at complete line ends. Unknown relationships must stay mandatory. */
export function fileSections(key: string, version: string, text: string, ranges: readonly {
  id: string; end: number; optional?: boolean; requires?: readonly string[]
}[]): readonly RecordPart[] {
  const ids = new Set(ranges.map(item => item.id));
  if (!key || !version || !text || !ranges.length || ranges.length > 512 || ids.size !== ranges.length)
    throw new Error('Invalid section source.');
  let position = 0, line = 1;
  const sections = ranges.map(({ id, end, optional, requires = [] }): RecordPart => {
    if (!id || !Number.isSafeInteger(end) || end <= position || end > text.length ||
      (end < text.length && text[end - 1] !== '\n') || requires.some(name => !ids.has(name)))
      throw new Error('Use complete lines and known dependencies.');
    const slice = text.slice(position, end);
    const first = line;
    line += (slice.match(/\n/g) ?? []).length;
    position = end;
    return { kind: 'file', key: JSON.stringify([key, id]), version, text: slice, optional,
      range: `${key} · lines ${first}–${line - Number(slice.endsWith('\n'))}`,
      requires: requires.map(name => JSON.stringify([key, name])) };
  });
  if (position !== text.length)
    throw new Error('Incomplete historical file.');
  return sections;
}

/** Complete, local, same-tier input quote. Rates are USD per million tokens. Input includes reads and writes. */
export type InputQuote = Readonly<{
  rateId: string; complete: true; input: number; read: number; write: number; freshRate: number;
  readRate: number; writeRate: number; extraMicros: number
}>;

const count = (value: number) => Number.isSafeInteger(value) && value >= 0;
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const words = (text: string) => new Set(text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]*/gu) ?? []);
const stop = words('the this that for what which why who would could should with and about from please was were your can you its how show tell only are our did has have had into give does');
const ambiguous = /\b(all|entire|everything|every|complete|full|compare|summari[sz]e|changes?|diff|earlier|previous|above|again|them|it|that|these|those|review|other|both|except|not|never|without|ignore|instead|same|before|after|across|total[s]? for)\b/i;

function microUSD(quote: InputQuote) {
  const { input, read, write, freshRate, readRate, writeRate, extraMicros } = quote;
  if (!quote.complete || !quote.rateId || ![input, read, write, extraMicros].every(count) || read + write > input ||
      ![freshRate, readRate, writeRate].every(rate => Number.isFinite(rate) && rate >= 0))
    return undefined;
  const value = extraMicros + (input - read - write) * freshRate + read * readRate + write * writeRate;
  return Number.isFinite(value) && value <= Number.MAX_SAFE_INTEGER ? value : undefined;
}

type SourceTurn = { role: string; text?: string };
type Reason = 'bytes' | 'estimated lower input cost' | 'keep cached prefix' | 'uncertain pricing' | 'full history' |
  'no identical project records' | 'unbound history' | 'protected request' | 'automatic context off';

/** Bounded numeric evidence for one exchange. A byte difference says nothing about a bill. */
export type ContextReceipt = Readonly<{
  originalBytes: number; bodyBytes: number; duplicates: number; excluded: number; reason: Reason;
  state: 'responded' | 'unknown' | 'not sent' | 'refused';
  inputTokens?: number; outputTokens?: number; cachedTokens?: number; cacheWriteTokens?: number; usageConflict?: boolean
}>;

/** Show only section labels and counts in trusted review UI. The private body is never a preview DTO. */
export type ContextReview = Readonly<{
  originalBytes: number; bodyBytes: number; kept: readonly string[]; omitted: readonly string[]
}>;

type Plan<T extends SourceTurn> = {
  scope: string; epoch: string; route: string; turns: readonly T[]; question: string;
  authorized: () => boolean; serialize: (turns: readonly T[]) => string;
  estimate?: (body: string) => InputQuote | null;
  prefixLocked?: boolean; preserve?: boolean; off?: boolean
};

/** A live scope with immutable source bindings and one-use proposals. Always rebuild from permitted turns. */
export function outgoingContext(scope: string) {
  let spans = new WeakMap<SourceTurn, { text: string; parts: readonly ContextPart[] }>();
  let pending: string | undefined;
  let live = true;
  const bind = (turn: SourceTurn, parts: readonly ContextPart[]) => {
    if (!live || turn.role !== 'user' || !turn.text || spans.has(turn) || parts.length > 2048 ||
      parts.some(p => typeof p !== 'string' && (!p.key || !p.version || !p.text)) ||
      parts.map(p => typeof p === 'string' ? p : p.text).join('') !== turn.text)
      throw new Error('Context boundaries do not match this turn.');
    spans.set(turn, { text: turn.text, parts: parts.map(p => typeof p === 'string' ? p : { ...p, requires: [...(p.requires ?? [])] }) });
  };
  function build<T extends SourceTurn>(input: Plan<T>, focus: boolean) {
    const { turns, question, serialize, estimate } = input;
    const valid = () => live && scope && scope === input.scope && input.epoch && input.route && input.authorized();
    if (!valid())
      throw new Error('Review this request again. Access or the destination changed.');
    const base = serialize(turns);
    const originalBytes = Buffer.byteLength(base);
    const kept: string[] = [], omitted: string[] = [];
    const result = (reason: Reason, body = base, duplicates = 0, excluded = 0) => {
      const bodyBytes = Buffer.byteLength(body);
      const stamp = focus ? digest(JSON.stringify([scope, input.epoch, input.route, question, base, body, kept, omitted])) : '';
      return { body, valid, stamp, kept, omitted, receipt: { reason, originalBytes, bodyBytes, duplicates, excluded } };
    };
    if (input.off) return result('automatic context off');
    if (input.preserve || originalBytes > 8 * 1024 * 1024) return result('protected request');
    let current = turns.length - 1;
    while (current >= 0 && turns[current].role !== 'user') current--;
    if (current < 0 || !question || !turns[current].text?.endsWith(question)) return result('unbound history');
    const entries: { part: RecordPart; index: number; locator: string }[] = [];
    const seen = new Map<string, { part: RecordPart; index: number }>();
    const replacements = new Map<string, string>();
    for (const [index, turn] of turns.entries()) {
      const binding = spans.get(turn);
      if (!binding) continue;
      const last = binding.parts.at(-1);
      if (turn.role !== 'user' || binding.text !== turn.text || index === current && (typeof last !== 'string' || !last.endsWith(question)))
        return result('unbound history');
      for (const [at, part] of binding.parts.entries()) {
        if (typeof part === 'string') continue;
        if (entries.length >= 2048) return result('protected request');
        const locator = index + '-' + at;
        entries.push({ part, index, locator });
        const previous = seen.get(part.key);
        if (part.kind === 'project' && previous?.part.kind === 'project' && part.version === previous.part.version &&
          part.text === previous.part.text && part.optional === previous.part.optional &&
          JSON.stringify(part.requires) === JSON.stringify(previous.part.requires)) {
          const pointer = '[Same project context as message ' + (previous.index + 1) + '.]';
          if (Buffer.byteLength(pointer) < Buffer.byteLength(part.text)) replacements.set(locator, pointer);
        } else seen.set(part.key, { part, index });
      }
    }
    const duplicates = replacements.size;
    if (focus) {
      const terms = [...words(question)].filter(term => term.length > 1 && !stop.has(term));
      const identifiers = question.match(/\d+/g);
      if (!terms.length || question.length > 4096 || ambiguous.test(question) || /[^\x00-\x7f]/.test(question) ||
        current !== turns.length - 1 || identifiers?.length !== 1 ||
        !/\b(?:order|ticket|invoice|record|id)\s*(?:#\s*)?\d+\b/i.test(question)) return result('full history');
      const keep = new Set<string>(), graph = new Map<string, Set<string>>();
      let matched = false;
      for (const { part, index } of entries) {
        const edges = graph.get(part.key) ?? new Set<string>();
        for (const key of part.requires ?? []) edges.add(key);
        graph.set(part.key, edges);
        if (!part.optional || index >= current || part.kind !== 'file') keep.add(part.key);
        const tokens = words(part.text);
        if (terms.some(term => tokens.has(term))) keep.add(part.key);
        if (index < current && part.kind === 'file' && terms.some(term => /^\d+$/.test(term) && tokens.has(term)))
          matched = true;
      }
      if (!matched) return result('full history');
      for (const key of keep) {
        const edges = graph.get(key);
        if (!edges) return result('full history');
        for (const dependency of edges) keep.add(dependency);
      }
      for (const { part, locator } of entries) {
        if (!keep.has(part.key)) {
          if (!part.range) return result('full history');
          replacements.set(locator, '[Earlier project excerpt omitted.]');
          omitted.push(part.range);
        } else if (part.range) kept.push(part.range);
      }
      if (!omitted.length) return result('full history');
    }
    if (!replacements.size) return result('no identical project records');
    if (input.prefixLocked) return result('keep cached prefix');
    const projected = turns.map((turn, index) => {
      const binding = spans.get(turn);
      return !binding ? turn : { ...turn, text: binding.parts.map((part, at) => typeof part === 'string' ? part :
        replacements.get(index + '-' + at) ?? part.text).join('') };
    });
    const body = serialize(projected);
    if (!projected[current].text?.endsWith(question) || Buffer.byteLength(body) >= originalBytes) return result('full history');
    if (estimate) {
      try {
        const a = estimate(base), b = estimate(body);
        const first = a && microUSD(a), next = b && microUSD(b);
        if (!a || !b || a.rateId !== b.rateId || first == null || next == null) return result('uncertain pricing');
        if (next >= first) return result('keep cached prefix');
      } catch { return result('uncertain pricing'); }
    }
    return result(estimate ? 'estimated lower input cost' : 'bytes', body, duplicates, omitted.length);
  }
  return {
    bind,
    preview<T extends SourceTurn>(input: Plan<T>): ContextReview | undefined {
      pending = undefined;
      const { receipt, kept, omitted, stamp } = build(input, true);
      if (!receipt.excluded) return undefined;
      pending = stamp;
      return { originalBytes: receipt.originalBytes, bodyBytes: receipt.bodyBytes, kept, omitted };
    },
    prepare<T extends SourceTurn>(input: Plan<T>, confirm = false) {
      const prior = pending;
      pending = undefined;
      const { valid, body, receipt, stamp } = build(input, confirm);
      if (confirm && (!prior || stamp !== prior || !receipt.excluded)) throw new Error('The selection expired. Review it again.');
      let taken = false, finished = false;
      return {
        take() {
          if (taken || finished || !valid()) throw new Error('Request no longer available.');
          taken = true;
          return body;
        },
        finish(state: ContextReceipt['state'], usage: Pick<ContextReceipt, 'inputTokens' | 'outputTokens' | 'cachedTokens' | 'cacheWriteTokens'> = {}): ContextReceipt {
          if (finished || !taken && state !== 'not sent') throw new Error('Invalid delivery transition.');
          finished = true;
          if (state !== 'responded') return { ...receipt, state };
          const { inputTokens, outputTokens, cachedTokens, cacheWriteTokens } = usage;
          const conflict = inputTokens !== undefined && (cachedTokens ?? 0) + (cacheWriteTokens ?? 0) > inputTokens;
          return { ...receipt, state, inputTokens, outputTokens, ...(conflict ? { usageConflict: true } : { cachedTokens, cacheWriteTokens }) };
        }
      };
    },
    cancel() { pending = undefined; },
    dispose() { live = false; pending = undefined; spans = new WeakMap(); }
  };
}

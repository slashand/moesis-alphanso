import { createHash } from 'node:crypto';
import type { AgentEvent } from '@moesis/moesis/agents';
import type { AgentTurnStep } from '@moesis/alphanso/project-workspace';

type Tool = Extract<AgentEvent, { type: 'tool' }>;
type Limits = { quietSeconds: number; identicalReads: number; stopSeconds: number };
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const secret = /(?:-----BEGIN [^\n]*PRIVATE KEY|(?:^|[\s"'])(?:authorization|cookie|token|api[_-]?key|password|passwd|secret|access[_-]?token|client[_-]?secret)["']?\s*[:=]|bearer\s+\S+|(?:sk-|gh[pousr]_|github_pat_|AKIA)[\w-]{12,}|:\/\/[^/\s]+:[^/\s]+@|(?:^|[\\/])(?:\.env(?:\.|$)|id_rsa|credentials(?:\.|$)))/i;

/** Keep private material out of both the webview and the local operation receipt. */
export function displayText(text: string, limit = 6000): string {
  return secret.test(text) ? '[Withheld]' : text.slice(0, limit).replace(/\x1b\[[0-9;]*[a-z]/gi, '');
}

/** A bounded projection of tool snapshots. Delta channels append only within their own call. */
export function resultChannels(event: Tool, known: AgentTurnStep | undefined, budget: number) {
  const raw = {
    command: event.command ?? known?.command, error: event.error ?? known?.error,
    output: event.output === undefined ? known?.output : (event.more ? known?.output ?? '' : '') + event.output,
    diff: event.diff ?? known?.diff, summary: event.summary ?? known?.summary
  };
  const withheld = known?.limitation === 'withheld' || [event.title, ...event.paths ?? [], ...Object.values(raw)].some(value => value && secret.test(value));
  let truncated = event.truncated || known?.limitation === 'truncated';
  for (const name of Object.keys(raw) as (keyof typeof raw)[]) {
    const text = raw[name];
    if (text === undefined)
      continue;
    const size = Math.min(budget, 6000);
    truncated ||= text.length > size;
    raw[name] = withheld ? undefined : displayText(text, size);
    budget -= raw[name]?.length ?? 0;
  }
  const limitation: AgentTurnStep['limitation'] = withheld ? 'withheld' : truncated ? 'truncated' :
    raw.output === '' && !raw.error && !raw.diff && !raw.summary ? 'empty' : undefined;
  return { ...raw, limitation };
}

/** Local evidence clock for one run. Connection traffic never advances the evidence clock. */
export class RunHealth {
  private readonly start: number;
  private progress: number;
  private contact: number;
  private stopped?: number;
  private repeated?: { key: string; count: number; operation: string };
  private readonly reads = new Map<string, string>();
  private readonly inputs = new Map<string, string>();
  private readonly seen = new Set<string>();
  private last = '';
  private first?: number;
  private waiting = false;
  private publicSummary?: { source: string; text: string };
  private preparation = false;

  public constructor(private readonly limits: Limits, private readonly now = () => performance.now()) {
    this.start = this.progress = this.contact = now();
  }

  /** Freeze quiet advice for the entire decision interval. */
  public question(open: boolean): void {
    this.waiting = open;
    this.progress = this.now();
  }

  /** Keep counting until a terminal outcome arrives, even after an unconfirmed Stop. */
  public stop(): void {
    this.stopped ??= this.now();
  }

  /** Accept only host observations. No timer can create a tool or count a read. */
  public observe(event: AgentEvent, step?: AgentTurnStep, before?: AgentTurnStep): void {
    this.contact = this.now();
    if (event.type === 'usage' || event.type === 'signal' && event.kind === 'heartbeat')
      return;
    this.preparation = event.type === 'signal' && event.kind === 'preparing';
    if (event.type === 'signal' && event.kind === 'summary' && event.text) {
      const text = (this.publicSummary?.text ?? '') + event.text;
      this.publicSummary = { source: displayText(event.source, 120), text: displayText(text, 3000) };
      this.progress = this.contact;
    }
    if (event.type === 'text' && event.text || event.type === 'plan' && JSON.stringify(event.steps) !== this.last) {
      this.progress = this.contact;
      if (event.type === 'plan')
        this.last = JSON.stringify(event.steps);
      else
        this.first ??= this.contact - this.start;
    }
    if (event.type !== 'tool' || !step)
      return;
    if (!this.inputs.has(event.id) && event.inputRef)
      this.inputs.set(event.id, event.inputRef);
    if (this.inputs.size > 512)
      this.inputs.delete(this.inputs.keys().next().value!);
    if (event.output !== undefined && step.kind === 'read')
      this.reads.set(event.id, digest(event.more ? step.output ?? '' : event.output));
    const changed = step.output !== before?.output || step.error !== before?.error || step.diff !== before?.diff || step.summary !== before?.summary;
    if (changed || !before || before.state !== step.state)
      this.progress = this.contact;
    if (changed && !step.limitation)
      this.first ??= this.contact - this.start;
    if (step.kind !== 'read') {
      if (changed || step.state === 'completed')
        this.repeated = undefined;
      return;
    }
    if (step.state === 'running' || step.state === 'pending' || this.seen.has(event.id))
      return;
    this.seen.add(event.id);
    if (this.seen.size > 512) {
      const id = this.seen.values().next().value!;
      this.seen.delete(id);
      this.reads.delete(id);
    }
    const input = this.inputs.get(event.id) ?? (step.paths.length ? JSON.stringify([step.paths, step.command ?? step.title]) : undefined);
    const result = this.reads.get(event.id);
    if (step.state !== 'completed' || !result || !input || !step.output || step.limitation || step.reused || event.poll || event.retry) {
      this.repeated = undefined;
      return;
    }
    const key = digest(JSON.stringify([input, result]));
    if (this.repeated?.key === key)
      this.repeated.count++;
    else
      this.repeated = { key, count: 1, operation: step.operation ?? '' };
  }

  /** One current advisory, never a cancellation or a retry. */
  public view() {
    const at = this.now();
    const quiet = Math.floor((at - this.progress) / 1000);
    const repeat = this.repeated && this.repeated.count >= this.limits.identicalReads ? this.repeated : undefined;
    const stopping = this.stopped !== undefined;
    const unconfirmed = stopping && at - this.stopped! >= this.limits.stopSeconds * 1000;
    const advice = stopping || this.waiting ? undefined : repeat
      ? { text: 'The same input returned the same result ' + repeat.count + ' times. The remaining question is unresolved.', operation: repeat.operation }
      : quiet >= this.limits.quietSeconds ? { text: (this.contact > this.progress ? 'Connection activity only. ' : '') + 'No new result for ' + quiet + ' s. Work may still be running.' } : undefined;
    return { elapsedMs: Math.floor(at - this.start), firstResultMs: this.first, stopping, unconfirmed, advice, preparing: this.preparation, summary: this.publicSummary };
  }
}

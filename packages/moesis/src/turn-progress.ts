import { createHash } from 'node:crypto';
import type { AgentUsage } from './agent-contract.js';
import type { ModelCall } from './model-wire.js';
import type { PreparedTool, WorkspaceTool } from './own-model.js';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

/** Compare observations only. A shared literal target says nothing about permissions, side effects or network activity. */
function commandEvidence(call: ModelCall, text: string, failed: boolean, key: string): string {
  const args = (call.input as {
    arguments?: unknown
  }).arguments;
  const targets = Array.isArray(args) ? args.flatMap(arg =>
    typeof arg === 'string' ? arg.match(/https?:\/\/[^\s"'`<>\\)]+/gi) ?? [] : []) : [];
  const result = text.replace(/\r\n?/g, '\n').replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/^(?:elapsed|duration):\s*\d+(?:\.\d+)?\s*(?:ms|s)\s*$/gim, '').trim();
  const negative = failed || /^Exit code -?[1-9]\d*\./.test(result) ||
    /^(?:no (?:matches|results|match|records)\.?|\[\]|\{\}|null)$/im.test(result);
  // Different successful builds or edits can print the same acknowledgement. Keep opaque operations separate.
  const body = result.replace(/^Exit code -?\d+\. \d+ lines of output\.\n/, '').trim();
  const structured = (body.startsWith('{') && body.endsWith('}')) || (body.startsWith('[') && body.endsWith(']'));
  const scope = targets.length ? targets : negative || structured ? 'observation' : key;
  return digest(JSON.stringify([call.name, scope, failed, result]));
}

/** Normalize transport noise only for a known read of the same resource. Keep version and publication dates. */
function observationResult(text: string): string {
  const cleaned = text.replace(/\r\n?/g, '\n').replace(/\x1b\[[0-9;]*m/g, '').trim();
  const status = cleaned.match(/^Exit code (-?\d+)\. \d+ lines of output\.\n/);
  const body = cleaned.slice(status?.[0].length ?? 0).replace(/^(?:date|elapsed|duration|x-request-id):[^\n]*\n/gim, '').trim();
  const prefix = (status?.[1] ?? '') + '\n';
  try {
    const value: unknown = JSON.parse(body);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const fields = Object.entries(value).filter(([key]) => !/^(?:timestamp|observedUtc|requestId|elapsedMs)$/i.test(key));
      if (fields.length) {
        return prefix + JSON.stringify(ordered(Object.fromEntries(fields)));
      }
    }
  } catch {
    // Formatting of opaque output may carry information.
  }
  return prefix + body;
}

function ordered(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(ordered);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1).map(([key, item]) => [key, ordered(item)]));
  }
  return value;
}

/** Only validated snapshots in one live session can supply results to an explicit continuation. */
export class TurnProgress {
  private readonly began = Date.now();
  private readonly blocked = new Set<string>();
  private readonly declined = new Set<string>();
  private readonly fresh = new Map<string, string>();
  private history = 0;
  private readonly observed = new Set<string>();
  private repeatedOperation = false;
  private readonly repeats = new Map<string, number>();
  private stale = 0;
  private timeout = false;

  public constructor(private readonly cache: Map<string, string>) { }

  /** Observe one exchange as a unit. A productive tool in the batch breaks a sequence of unchanged results. */
  public check(bytes: number, usage: AgentUsage): string | undefined {
    const growing = bytes > this.history;
    this.history = bytes;
    const productive = [...this.fresh.keys()].some(key => !this.blocked.has(key));
    this.stale = productive ? 0 : this.stale + 1;
    if (productive) {
      // Only consecutive retries justify blocking an operation. A fresh observation can justify a later recheck.
      this.repeats.clear();
      for (const [key, signature] of this.fresh) {
        if (!this.blocked.has(key)) {
          this.repeats.set(signature, 1);
        }
      }
      this.blocked.clear();
      this.repeatedOperation = false;
      this.timeout = false;
    }
    this.fresh.clear();
    if (!this.timeout && !this.repeatedOperation && this.stale < (growing ? 3 : 4)) {
      return;
    }
    const reason = this.timeout ? 'the same operation timed out twice' : 'tool results repeated without new evidence';
    const tokens = usage.inputTokens === undefined ? '' : ' · ' + usage.inputTokens + ' input tokens including cached reads';
    return 'Moesis stopped for lack of progress because ' + reason + ' (' + (Date.now() - this.began) + ' ms' + tokens + ').';
  }

  /** Form a private operation key. Only the tool can attest equivalence or a stable snapshot. */
  public operation(call: ModelCall, tool: WorkspaceTool, prepared: PreparedTool) {
    const read = tool.right === 'read';
    const input = prepared.observation ?? prepared.equivalent ?? ordered(call.input);
    const key = digest(JSON.stringify([tool.name, input, prepared.snapshot]));
    const reusable = read && Boolean(prepared.snapshot);
    const cached = reusable ? this.cache.get(key) : undefined;
    if (!read) {
      this.cache.clear();
    }

    return {
      cached,
      blocked: this.blocked.has(key) || this.declined.has(key),
      decline: () => {
        if (prepared.observation) {
          this.declined.add(key);
        }
      },
      finish: (text: string, failed: boolean) => {
        const timedOut = failed && /timed? ?out|timeout/i.test(text);
        const signature = digest(JSON.stringify([key, failed, timedOut ? 'timeout' : prepared.observation ? observationResult(text) : text]));
        if (!failed && reusable && cached === undefined) {
          if (this.cache.size >= 20) {
            this.cache.delete(this.cache.keys().next().value!);
          }
          this.cache.set(key, text);
        }
        if (!failed && tool.right === 'edit') {
          this.fresh.clear();
          this.observed.clear();
          this.blocked.clear();
          this.repeatedOperation = false;
          this.timeout = false;
          this.repeats.clear();
        }
        const evidence = prepared.observation ? signature : tool.kind === 'search' ? digest(JSON.stringify([tool.name, prepared.snapshot, failed, text]))
          : tool.kind === 'execute' ? commandEvidence(call, timedOut ? 'timeout' : text, failed, key) : signature;
        if (!this.observed.has(evidence)) {
          this.fresh.set(key, signature);
          this.observed.add(evidence);
        }
        const attempts = (this.repeats.get(signature) ?? 0) + 1;
        this.repeats.set(signature, attempts);
        if (attempts >= (cached === undefined ? 2 : 3)) {
          this.blocked.add(key);
          this.repeatedOperation = true;
          this.timeout ||= timedOut;
        }
      }
    };
  }
}

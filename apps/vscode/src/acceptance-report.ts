import { conditionState, taskBlockers } from '@moesis/alphanso';
import type { EvidenceKind, StoreState, Task } from '@moesis/alphanso';

const checkNames: Record<EvidenceKind, string> = {
  compiler: 'Compiler check', tests: 'Tests', visual: 'Visual review', review: 'Review', plan: 'Plan'
};
const stateNames = { passed: 'Passed', failed: 'Failed', unknown: 'Outcome unknown', stale: 'Out of date', missing: 'No evidence yet' } as const;
const policyNames: Record<Task['policy'], string> = { implement: 'Make changes', plan: 'Plan only', review: 'Review', inspect: 'Inspect' };

/** Table cell text: one line, no table separators, bounded. */
function cell(value: string, limit = 160): string {
  const line = value.replace(/\s+/g, ' ').replace(/\|/g, '/').trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line || '—';
}

/** The readable part of a stored receipt: its scope or summary when it is JSON, otherwise its text. */
function receiptSummary(receipt: string): string {
  try {
    const parsed: unknown = JSON.parse(receipt);
    if (parsed && typeof parsed === 'object') {
      for (const field of ['summary', 'scope', 'message', 'reason'])
        if (typeof (parsed as Record<string, unknown>)[field] === 'string')
          return (parsed as Record<string, string>)[field]!;
    }
  } catch {
    // Not JSON: the receipt is its own text.
  }
  return receipt;
}

/**
 * A read-only report of what an objective's acceptance rests on: each required check with its current state and the
 * evidence behind it, the objectives it waits for and what is still unverified. It lists saved evidence only;
 * nothing is run, sent or changed to produce it.
 */
export function acceptanceReport(state: StoreState, taskId: string, observedUtc: string): string {
  const task = state.tasks[taskId];
  if (!task)
    throw new Error('This objective was removed. Refresh the page.');
  const rows = task.requiredEvidence.map(kind => {
    const status = conditionState(task, kind);
    const latest = task.evidence.filter(entry => entry.kind === kind).at(-1);
    return { kind, status, latest };
  });
  const open = rows.filter(row => row.status !== 'passed');
  const blockers = taskBlockers(state, task).map(id => state.tasks[id]?.objective ?? `${id} (removed)`);
  const source = task.snapshot.uri.replace(/^file:\/\/\/?/, '');
  const lines = [
    '# Acceptance report', '',
    `**Objective:** ${cell(task.objective, 400)}  `,
    `**State:** ${task.state} · **Rights:** ${policyNames[task.policy]}  `,
    `**Source:** \`${cell(decodeURIComponent(source), 300)}\`  `,
    `**Prepared:** ${observedUtc}`, '',
    open.length || blockers.length
      ? `**Not yet accepted.** ${open.length} of ${rows.length} required checks ${open.length === 1 ? 'is' : 'are'} not passed${blockers.length ? `, and it waits for ${blockers.length} other objective${blockers.length === 1 ? '' : 's'}` : ''}.`
      : `**Every required check passed** for the current source and prerequisites (${rows.length} of ${rows.length}).`,
    '', '## Required checks', '',
    '| Check | State | Latest evidence | Tool | Recorded |',
    '| --- | --- | --- | --- | --- |',
    ...rows.map(({ kind, status, latest }) => `| ${checkNames[kind]} | ${stateNames[status]} | ${latest ? cell(receiptSummary(latest.receipt)) : '—'} | ${latest ? cell(latest.tool, 60) : '—'} | ${latest ? latest.observedUtc : '—'} |`)
  ];
  if (blockers.length)
    lines.push('', '## Waiting for', '', ...blockers.map(objective => `- ${cell(objective, 300)}`));
  if (open.length)
    lines.push('', '## Still unverified', '', ...open.map(({ kind, status }) => `- ${checkNames[kind]}: ${stateNames[status].toLowerCase()}.`));
  const other = task.evidence.filter(entry => !task.requiredEvidence.includes(entry.kind));
  if (other.length)
    lines.push('', '## Other evidence on record', '', ...other.slice(-10).map(entry => `- ${checkNames[entry.kind]} · ${entry.outcome} · ${entry.observedUtc}`));
  lines.push('', '---', '',
    'This report lists the evidence Moesis has saved for this objective. Nothing was run, sent or changed to prepare it. ' +
    'Out of date means the source or a prerequisite changed after the evidence was recorded.', '');
  return lines.join('\n');
}

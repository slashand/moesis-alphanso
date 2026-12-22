import { createHash } from 'node:crypto';
import { sameSnapshot } from '@moesis/alphanso';
import type { ModelWorkObservation, Task } from '@moesis/alphanso';

export const nativeDiagnosticTool = 'Native diagnostic provider';
export const nativeDiagnosticScope = 'Native diagnostic response only; no program execution or whole-objective implementation claim';

/** Exact native diagnostic payload identity, not semantic equivalence or a model score.
 * Ignore resultId (the document version) while retaining all diagnostic items, ordering,
 * tool, target and analysis context. Stale, passed, foreign or malformed receipts supply
 * no signal; the existing bounded worker still retains their ordinary acceptance state.
 */
export function nativeVerificationFailure(task: Task): ModelWorkObservation['verificationFailure'] {
  if (!task.requiredEvidence.includes('compiler')) return undefined;
  const latest = task.evidence.filter(evidence => evidence.kind === 'compiler' && sameSnapshot(evidence.snapshot, task.snapshot)).at(-1);
  if (latest?.outcome !== 'failed' || latest.prerequisiteSha256 !== task.prerequisiteSha256 || latest.tool !== nativeDiagnosticTool ||
    typeof latest.receipt !== 'string' || Buffer.byteLength(latest.receipt) > 128000) return undefined;
  try {
    const receipt: unknown = JSON.parse(latest.receipt);
    if (!receipt || typeof receipt !== 'object' || !('scope' in receipt) || receipt.scope !== nativeDiagnosticScope || !('response' in receipt)) return undefined;
    const response = receipt.response;
    if (!response || typeof response !== 'object' || !('kind' in response) || response.kind !== 'full' || !('resultId' in response) ||
      response.resultId !== String(task.snapshot.documentVersion) || !('items' in response) || !Array.isArray(response.items) ||
      !response.items.some(item => item && typeof item === 'object' && item.severity === 1)) return undefined;
    const fingerprint = createHash('sha256').update(JSON.stringify([task.snapshot.toolSha256, task.snapshot.contextSha256,
    task.snapshot.analysisTarget, response.items])).digest('hex');
    return Object.freeze({ kind: 'compiler', fingerprint });
  } catch { return undefined; }
}

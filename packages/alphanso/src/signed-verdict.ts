import { createHash, createPublicKey, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

/** One thing that an independent verifier has to establish, and how. `core` decides the verdict by itself. */
export type VerdictCriterion = Readonly<{
  id: string;
  method: string;
  core: boolean;
  /** What to do when it is not met. */
  action: string
}>;

/** What a verifier is asked to establish. It is kept outside the project that is verified. */
export type VerdictPlan = Readonly<{
  task: string;
  baseline: string;
  environment: string;
  budget: string;
  criteria: readonly VerdictCriterion[]
}>;

export type VerdictResult = 'FAIL' | 'PARTIAL' | 'PASS' | 'UNVERIFIED';

/** What a signed report establishes about exactly one saved project. */
export type SignedVerdict = Readonly<{
  result: VerdictResult;
  reason: string;
  next: string;
  rows: readonly Readonly<{
    id: string;
    outcome: 'fail' | 'pass' | 'unknown';
    reference?: string;
    core: boolean;
    next: string
  }>[];
  /** The saved project to which it belongs. */
  candidate?: string;
  /** Fingerprint of the verifier's key. */
  verifier?: string
}>;

const form = /^[a-z0-9][a-z0-9._:-]{0,99}$/i;
const pemForm = /^-----BEGIN PUBLIC KEY-----[\r\n]+[a-zA-Z0-9+/=\r\n]+-----END PUBLIC KEY-----\s*$/;
const named = (value: unknown): value is string => typeof value === 'string' && form.test(value);
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');

/** Reads an Ed25519 public key and the fingerprint by which people compare it. A private key is refused. */
export function trustedPublicKey(pem: string): {
  key: KeyObject;
  pin: string
} {
  let key: KeyObject | undefined;
  try {
    key = pem.length <= 4096 && pemForm.test(pem) ? createPublicKey(pem) : undefined;
  } catch {
    key = undefined;
  }
  if (key?.asymmetricKeyType !== 'ed25519')
    throw new Error('An Ed25519 public key is required.');
  return { key, pin: sha256(key.export({ type: 'spki', format: 'der' })) };
}

/** Whether these exact bytes carry this signature. */
export const signatureMatches = (key: KeyObject, body: Buffer, signature: Buffer): boolean => signature.length === 64 && verify(null, body, key, signature);

/** A fingerprint as people write it, in the form that is compared. */
export const normalizedPin = (pin: string): string => pin.trim().toLowerCase().replaceAll(':', '');

/** Identifies the criteria of a plan, so a report can name exactly the plan that it answers. */
export const verdictRubric = (plan: Pick<VerdictPlan, 'criteria'>): string => sha256(JSON.stringify(plan.criteria.map(({ core, id, method }) => [id, core, method])));

function readPlan(value: unknown): VerdictPlan | undefined {
  const { baseline, budget, criteria, environment, task } = record(value);
  if (![baseline, budget, environment, task].every(named) || !Array.isArray(criteria) || !criteria.length || criteria.length > 100)
    return undefined;
  const read = criteria.map(record);
  const valid = read.every(({ action, core, id, method }) => named(id) && named(method) && typeof core === 'boolean' && typeof action === 'string' && action.length <= 500) &&
    read.some(item => item.core) && new Set(read.map(item => item.id)).size === read.length;
  return valid ? { task, baseline, environment, budget, criteria: read } as unknown as VerdictPlan : undefined;
}

/**
 * Decides what an independent verifier established. The report counts only when the pinned key signed it, when it names
 * exactly the saved project and the plan, and when its baseline was sound. Anything else is unverified, which is neither
 * a pass nor a failure. Nothing in the report is run.
 */
export function decideSignedVerdict(planValue: unknown, project: {
  identity: string;
  partial: boolean
}, report: {
  body: Buffer;
  signature: Buffer;
  publicKey: string;
  pin: string
}): SignedVerdict {
  const unverified = (reason: string, next: string, rows: SignedVerdict['rows'] = []): SignedVerdict => ({ result: 'UNVERIFIED', reason, next, rows });
  const { key, pin } = trustedPublicKey(report.publicKey);
  if (pin !== normalizedPin(report.pin) || report.body.length > 1024 * 1024 || !signatureMatches(key, report.body, report.signature))
    return unverified('The report was not signed by the verifier that you trust.', 'Compare the fingerprint of the verifier with its operator.');
  const plan = readPlan(planValue);
  if (!plan)
    return unverified('The plan cannot be read.', 'A plan names its task, baseline, environment, budget and unique criteria, at least one of them core.');
  let run: Record<string, unknown>;
  try {
    run = record(JSON.parse(report.body.toString('utf8')));
  } catch {
    return unverified('The report cannot be read.', 'Ask the verifier for its report again.');
  }
  if (project.partial)
    return unverified('This project could be read only in part, so it has no complete identity.', 'Reduce what is not read, then verify again.');
  if (run.candidate !== project.identity)
    return unverified('The saved project changed after the verification.', 'Verify the project as it is saved now.');
  if (['baseline', 'budget', 'environment', 'task'].some(name => run[name] !== plan[name as keyof VerdictPlan]) || run.rubric !== verdictRubric(plan))
    return unverified('The report answers another plan.', 'Use the same task, baseline, environment, budget and criteria on both sides.');
  if (run.infrastructure !== 'ready' || run.baselineVerified !== true)
    return unverified('The baseline or the runner was not confirmed.', 'Verify the baseline and the runner first. This is not a failure of the work.');
  const events = Array.isArray(run.events) ? run.events.map(record) : undefined;
  if (!events || events.some(event => !named(event.ref) || event.outcome !== 'pass' && event.outcome !== 'fail' || event.artifact !== project.identity || !plan.criteria.some(item => item.id === event.criterion && item.method === event.method)))
    return unverified('The report holds a result for an unknown check, method or project.', 'Ask the verifier for a report of this plan.');
  const rows = plan.criteria.map(item => {
    const own = events.filter(event => event.criterion === item.id);
    const outcomes = new Set(own.map(event => event.outcome as 'fail' | 'pass'));
    return { id: item.id, core: item.core, next: item.action, outcome: outcomes.size === 1 ? [...outcomes][0] : 'unknown' as const, contradictory: outcomes.size > 1, ...(own[0] ? { reference: String(own[0].ref) } : {}) };
  });
  const shown = rows.map(({ contradictory: _, ...row }) => row);
  const contradiction = rows.find(row => row.contradictory);
  if (contradiction)
    return unverified(`The results for ${contradiction.id} contradict each other.`, 'Resolve the contradiction for the same saved project.', shown);
  const coreFailure = rows.find(row => row.core && row.outcome === 'fail');
  const gap = rows.find(row => row.outcome === 'unknown');
  const miss = rows.find(row => row.outcome === 'fail');
  const decided = coreFailure ?? gap ?? miss;
  return {
    result: coreFailure ? 'FAIL' : gap ? 'UNVERIFIED' : miss ? 'PARTIAL' : 'PASS', rows: shown, candidate: project.identity, verifier: pin,
    reason: !decided ? 'Every criterion of the plan is met.' : `${decided.id} ${decided.outcome === 'unknown' ? 'has no result' : 'is not met'}.`, next: decided?.next ?? 'Keep the report with this revision.'
  };
}

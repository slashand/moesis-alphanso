import { createHash } from 'node:crypto';
import { planParallelAssignments } from '../scheduling/index.js';
import type { OperationalEnvironment } from './operational.js';

/** One declared release marker and the independently retained observation that supports it. */
export interface ReleaseObservation {
  readonly artifactSha256?: string;
  readonly environment: OperationalEnvironment;
  readonly expectedSha256: string;
  readonly expectedStatus: number;
  readonly observedSha256?: string;
  readonly observedStatus?: number;
  readonly reportSha256: string;
  readonly route: string;
  readonly status: 'observed' | 'blocked' | 'unknown';
}

const digest = /^[a-f0-9]{64}$(?![\s\S])/;

function validate(snapshot: ReleaseObservation): void {
  if (!snapshot || !snapshot.environment || !['win32', 'linux'].includes(snapshot.environment.platform) ||
    !['observed', 'blocked', 'unknown'].includes(snapshot.status) || typeof snapshot.route !== 'string' ||
    !/^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]*$(?![\s\S])/.test(snapshot.route) || snapshot.route.length > 256 ||
    ![snapshot.environment.fingerprint, snapshot.expectedSha256, snapshot.reportSha256].every(value => typeof value === 'string' && digest.test(value)) ||
    [snapshot.artifactSha256, snapshot.observedSha256].some(value => value !== undefined && (typeof value !== 'string' || !digest.test(value))) ||
    !validStatus(snapshot.expectedStatus) || snapshot.observedStatus !== undefined && !validStatus(snapshot.observedStatus)) {
    throw new Error('Release comparison requires bounded, exact environment and response evidence.');
  }
}

function validStatus(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 200 && value <= 599;
}

/** Compare release evidence across distinct environments and produce advisory re-observation placement. */
export function compareOperationalReleases(left: ReleaseObservation, right: ReleaseObservation) {
  validate(left);
  validate(right);
  const current = [left, right].map(snapshot => {
    const mismatch = (snapshot.artifactSha256 !== undefined && snapshot.artifactSha256 !== snapshot.expectedSha256) ||
      (snapshot.observedSha256 !== undefined && snapshot.observedSha256 !== snapshot.expectedSha256) ||
      (snapshot.observedStatus !== undefined && snapshot.observedStatus !== snapshot.expectedStatus);
    const verified = snapshot.status === 'observed' && snapshot.artifactSha256 === snapshot.expectedSha256 &&
      snapshot.observedSha256 === snapshot.expectedSha256 && snapshot.observedStatus === snapshot.expectedStatus;
    return { ...snapshot, verification: mismatch ? 'mismatch' as const : verified ? 'verified' as const : 'unavailable' as const };
  });
  const sameEnvironment = left.environment.fingerprint === right.environment.fingerprint;
  const sameIntent = left.route === right.route && left.expectedSha256 === right.expectedSha256 && left.expectedStatus === right.expectedStatus;
  const status = sameEnvironment ? 'same-environment' : !sameIntent || current.some(entry => entry.verification === 'mismatch') ? 'diverged' :
    current.every(entry => entry.verification === 'verified') ? 'verified-match' : 'unavailable';
  const work = current.flatMap((entry, index) => {
    if (entry.verification === 'verified' || sameEnvironment) {
      return [];
    }
    return [{ id: `reobserve-${index + 1}`, environment: entry.environment.fingerprint, reportSha256: entry.reportSha256 }];
  });
  const capacities = Object.fromEntries(work.map(entry => [entry.environment, 1]));
  const advice = planParallelAssignments({
    schemaVersion: 1, realm: 'cross-environment-observation', observationSha256: createHash('sha256').update(JSON.stringify(current)).digest('hex'),
    capacity: capacities, assignments: work.map(entry => ({
      id: entry.id, state: 'pending', dependsOn: [], claims: [], scopeComplete: true, resources: { [entry.environment]: 1 }, priority: 1
    }))
  });
  return { status, sameIntent, snapshots: current, reobserve: work.filter(entry => advice.selected.includes(entry.id)), planSha256: advice.sha256 };
}

import { createHash } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import type { AssignmentDispatchClaim } from './dispatch-claim.js';
import { signExecutionRequest, verifyExecutionRequest } from './signed-execution.js';
import type { SignedExecutionRecord } from './signed-execution.js';

interface CoordinatedRequest {
  readonly capability: string;
  readonly inputSha256: string;
}

function requestId(claim: AssignmentDispatchClaim): string {
  if (![claim.dispatchId, claim.claimSha256, claim.storeId].every(value => /^[a-f0-9]{64}$(?![\s\S])/.test(value))) {
    throw new Error('Execution request requires an exact durable claim and dispatch ID.');
  }
  return createHash('sha256').update(JSON.stringify([claim.storeId, claim.dispatchId, claim.claimSha256])).digest('hex').slice(0, 32);
}

/** Bind an already-authorized exact operation to an independently retained durable assignment claim. */
export function signClaimRequest(claim: AssignmentDispatchClaim, operation: CoordinatedRequest, issuedAt: number, signer: KeyObject): SignedExecutionRecord {
  return signExecutionRequest({
    schemaVersion: 1, capability: operation.capability, claimSha256: claim.claimSha256,
    id: requestId(claim), issuedAt, expiresAt: issuedAt + 600000, inputSha256: operation.inputSha256,
    realm: claim.realm, worker: claim.workerId
  }, signer);
}

/** Verify that a signed request still names the retained claim, placement and exact operation. */
export function verifyClaimRequest(record: SignedExecutionRecord, claim: AssignmentDispatchClaim, operation: CoordinatedRequest, signer: KeyObject) {
  const request = verifyExecutionRequest(record, signer);
  if (request.claimSha256 !== claim.claimSha256 || request.id !== requestId(claim) ||
    request.worker !== claim.workerId || request.realm !== claim.realm ||
    request.capability !== operation.capability || request.inputSha256 !== operation.inputSha256) {
    throw new Error('Signed request does not belong to the retained durable claim and operation.');
  }
  return request;
}

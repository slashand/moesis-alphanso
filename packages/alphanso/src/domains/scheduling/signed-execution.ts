import { createHash, createPublicKey, sign, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

/** One short-lived dispatch that a host must independently authorize and claim before execution. */
export interface ExecutionRequest {
  readonly capability: string;
  readonly claimSha256?: string;
  readonly expiresAt: number;
  readonly id: string;
  readonly inputSha256: string;
  readonly issuedAt: number;
  readonly realm: string;
  readonly schemaVersion: 1;
  readonly worker: string;
}

/** A worker's terminal observation. Its signature does not establish semantic correctness. */
export interface ExecutionReceipt {
  readonly completedAt: number;
  readonly outputSha256: string;
  readonly requestSha256: string;
  readonly schemaVersion: 1;
  readonly status: 'observed' | 'failed';
  readonly worker: string;
}

/** Detached, domain-separated signature over a canonical request or receipt body. */
export interface SignedExecutionRecord {
  readonly body: string;
  readonly signature: string;
}

const digest = /^[a-f0-9]{64}$(?![\s\S])/;
const identifier = /^[a-z0-9][a-z0-9._-]{0,63}$(?![\s\S])/;
const nonce = /^[a-f0-9]{32}$(?![\s\S])/;
const signatureText = /^[a-zA-Z0-9_-]{86}$(?![\s\S])/;
const utf8 = new TextDecoder('utf-8', { fatal: true });

function bytes(kind: 'request' | 'receipt', body: string): Buffer {
  if (typeof body !== 'string' || Buffer.byteLength(body) > 2048) {
    throw new Error('Signed execution body exceeds its bounds.');
  }
  return Buffer.from(`Alphanso signed execution/v1\0${kind}\0${body}`, 'utf8');
}

function isDigest(value: unknown): value is string {
  return typeof value === 'string' && digest.test(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && identifier.test(value);
}

function open<T>(record: SignedExecutionRecord, key: KeyObject, kind: 'request' | 'receipt', normalize: (value: T) => T): T {
  if (!record || typeof record.body !== 'string' || typeof record.signature !== 'string' || Object.keys(record).length !== 2 ||
    key.type !== 'public' || key.asymmetricKeyType !== 'ed25519' || !signatureText.test(record.signature)) {
    throw new Error('Require an exact Ed25519 execution envelope and a pinned public key.');
  }
  const signature = Buffer.from(record.signature, 'base64url');
  const data = bytes(kind, record.body);
  if (signature.toString('base64url') !== record.signature || !verify(null, data, key, signature)) {
    throw new Error('Execution signature does not match the pinned public key.');
  }
  const normalized = normalize(JSON.parse(utf8.decode(Buffer.from(record.body, 'utf8'))) as T);
  if (JSON.stringify(normalized) !== record.body) {
    throw new Error('Execution body is not canonical.');
  }
  return normalized;
}

function receipt(value: ExecutionReceipt): ExecutionReceipt {
  if (!value || value.schemaVersion !== 1 || !['observed', 'failed'].includes(value.status) || !Number.isSafeInteger(value.completedAt) ||
    value.completedAt <= 0 || ![value.outputSha256, value.requestSha256, value.worker].every(isDigest)) {
    throw new Error('Invalid signed execution receipt.');
  }
  const { completedAt, outputSha256, requestSha256, status, worker } = value;
  return { schemaVersion: 1, completedAt, outputSha256, requestSha256, status, worker };
}

function request(value: ExecutionRequest): ExecutionRequest {
  if (!value || value.schemaVersion !== 1 || !isIdentifier(value.capability) || !isIdentifier(value.realm) ||
    typeof value.id !== 'string' || !nonce.test(value.id) || !isDigest(value.worker) || !isDigest(value.inputSha256) ||
    value.claimSha256 !== undefined && !isDigest(value.claimSha256) ||
    !Number.isSafeInteger(value.issuedAt) || value.issuedAt <= 0 || !Number.isSafeInteger(value.expiresAt) ||
    value.expiresAt <= value.issuedAt || value.expiresAt - value.issuedAt > 15 * 60 * 1000) {
    throw new Error('Invalid signed execution scope, identity or lifetime.');
  }
  const { capability, claimSha256, expiresAt, id, inputSha256, issuedAt, realm, worker } = value;
  return { schemaVersion: 1, capability, ...(claimSha256 === undefined ? {} : { claimSha256 }), expiresAt, id, inputSha256, issuedAt, realm, worker };
}

function seal(body: object, key: KeyObject, kind: 'request' | 'receipt'): SignedExecutionRecord {
  if (key.type !== 'private' || key.asymmetricKeyType !== 'ed25519') {
    throw new Error('An Ed25519 private key is required.');
  }
  const serialized = JSON.stringify(body);
  return { body: serialized, signature: sign(null, bytes(kind, serialized), key).toString('base64url') };
}

/** Stable SHA-256 identity for a public Ed25519 key, independent of PEM formatting. */
export function executionKeyIdentity(key: KeyObject): string {
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new Error('An Ed25519 execution key is required.');
  }
  const publicKey = key.type === 'private' ? createPublicKey(key) : key;
  return createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
}

/** Bind a receipt to one controller-signed request, including its signature. */
export function executionRequestIdentity(record: SignedExecutionRecord): string {
  return createHash('sha256').update(JSON.stringify([record.body, record.signature])).digest('hex');
}

/** Issue a terminal receipt with the key matching the claimed worker. */
export function signExecutionReceipt(value: ExecutionReceipt, key: KeyObject): SignedExecutionRecord {
  if (executionKeyIdentity(key) !== value.worker) {
    throw new Error('Receipt worker identity does not match its signing key.');
  }
  return seal(receipt(value), key, 'receipt');
}

/** Issue an execution request with a host-owned private key. */
export function signExecutionRequest(value: ExecutionRequest, key: KeyObject): SignedExecutionRecord {
  return seal(request(value), key, 'request');
}

/** Verify terminal evidence against the pinned worker key and the original signed request. */
export function verifyExecutionReceipt(record: SignedExecutionRecord, key: KeyObject, original: SignedExecutionRecord, worker: string): ExecutionReceipt {
  const observed = open(record, key, 'receipt', receipt);
  if (observed.worker !== worker || worker !== executionKeyIdentity(key) || observed.requestSha256 !== executionRequestIdentity(original)) {
    throw new Error('Receipt does not bind the expected request and worker.');
  }
  return observed;
}

/** Check the controller's signature and request shape. Dispatch hosts separately enforce expiry and local authority. */
export function verifyExecutionRequest(record: SignedExecutionRecord, key: KeyObject): ExecutionRequest {
  return open(record, key, 'request', request);
}

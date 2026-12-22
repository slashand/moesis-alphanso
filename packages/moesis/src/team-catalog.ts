import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { normalizedPin, signatureMatches, trustedPublicKey } from '@moesis/alphanso/project-workspace';

/** How the agent of a shared profile signs in. Moesis shows it and takes no part in it. */
export const profileSources = ['agent-settings', 'company-sso', 'enterprise-gateway'] as const;
export type ProfileSource = typeof profileSources[number];

/**
 * A setup that a team agreed on, by name: which agent, and which alias that agent or its gateway resolves. It holds no
 * address, key, price or model, and it grants nothing.
 */
export type TeamProfile = Readonly<{
  id: string;
  name: string;
  runtime: string;
  source: ProfileSource;
  alias: string
}>;

export type CatalogIssuer = Readonly<{
  /** The account service that distributes it. */
  issuer: string;
  workspace: string;
  team: string
}>;

/** A directory as its signature covers it. Only the exact bytes of `body` count. */
export type SignedCatalog = Readonly<{
  body: string;
  signature: string;
  publicKey: string
}>;

/** A verified directory. `pin` is the fingerprint of the key that signed it. */
export type TeamCatalog = Readonly<{
  team: string;
  revision: number;
  expires: number;
  profiles: readonly TeamProfile[];
  digest: string;
  pin: string
}>;

/** A directory that cannot be used, with a reason that is written for the developer. */
export class CatalogFailure extends Error {
  public constructor(public readonly reason: 'conflict' | 'expired' | 'invalid' | 'key-changed' | 'signature', message: string) {
    super(message);
  }
}

const day = 86_400_000;
export const maximumCatalogDays = 31;
const maximumProfiles = 100;
const maximumBody = 64 * 1024;
const name = /^[\p{L}\p{N} ._()-]{1,64}$/u;
const identifier = /^[a-z0-9][a-z0-9._-]{0,62}$/i;
const digestOf = (value: Buffer) => createHash('sha256').update(value).digest('hex');

function exactFields(value: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join() !== [...fields].sort().join())
    throw new CatalogFailure('invalid', 'The directory has missing or unexpected fields.');
  return value as Record<string, unknown>;
}

/** Why a list of profiles cannot be published, or nothing. A label that looks like a credential is refused. */
export function profilesIssue(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length > maximumProfiles)
    return `A directory holds up to ${maximumProfiles} profiles.`;
  const ids = new Set<string>();
  for (const item of value) {
    try {
      const { alias, id, name: label, runtime, source } = exactFields(item, ['alias', 'id', 'name', 'runtime', 'source']);
      if (![alias, id, runtime].every(text => typeof text === 'string' && identifier.test(text)) || typeof label !== 'string' || !name.test(label) || !profileSources.some(known => known === source))
        return 'Give every profile a name, an agent, an alias and how it signs in. Letters, digits, dots and hyphens are allowed.';
      if ([alias, label].some(text => /^(?:sk|pk|ghp|xox[a-z])[-_]|[a-z0-9]{32,}/i.test(String(text))))
        return `“${label}” looks like a credential. A profile holds names only.`;
      if (ids.has(String(id)))
        return `The profile “${id}” is listed twice.`;
      ids.add(String(id));
    } catch (error) {
      return error instanceof Error ? error.message : 'A profile cannot be read.';
    }
  }
  return undefined;
}

function content(body: Buffer, pin: string, value: Record<string, unknown>, previous: Pick<TeamCatalog, 'digest' | 'revision'> | undefined, now: number): TeamCatalog {
  const { expires, profiles, revision, team } = value;
  if (typeof team !== 'string' || !identifier.test(team) || !Number.isSafeInteger(revision) || Number(revision) < 1 || !Number.isSafeInteger(expires) || Number(expires) > now + maximumCatalogDays * day)
    throw new CatalogFailure('invalid', `The directory needs a team, a revision and an expiry within ${maximumCatalogDays} days.`);
  if (Number(expires) <= now)
    throw new CatalogFailure('expired', 'This directory has expired. Ask for a newer revision.');
  const issue = profilesIssue(profiles);
  if (issue)
    throw new CatalogFailure('invalid', issue);
  const digest = digestOf(body);
  if (previous && (previous.revision > Number(revision) || previous.revision === revision && previous.digest !== digest))
    throw new CatalogFailure('conflict', 'This directory is older than the one you have, or differs from it at the same revision. The one you have stays in use.');
  return { team, revision: Number(revision), expires: Number(expires), profiles: profiles as TeamProfile[], digest, pin };
}

function open(body: Buffer, signature: Buffer, publicKey: string): {
  pin: string;
  value: unknown
} {
  const { key, pin } = trustedPublicKey(publicKey);
  if (body.length > maximumBody || !signatureMatches(key, body, signature))
    throw new CatalogFailure('signature', 'The signature does not match this directory. It was not used.');
  try {
    return { pin, value: JSON.parse(body.toString('utf8')) };
  } catch {
    throw new CatalogFailure('invalid', 'The directory cannot be read.');
  }
}

/**
 * Verifies a signed directory that an administrator distributes as files. The fingerprint of the key has to come through
 * another channel, because a key beside an untrusted file proves nothing.
 */
export function verifyFileCatalog(files: {
  body: Buffer;
  signature: Buffer;
  publicKey: string
}, pin: string, team: string, previous?: Pick<TeamCatalog, 'digest' | 'revision'>, now = Date.now()): TeamCatalog {
  const opened = open(files.body, files.signature, files.publicKey);
  if (opened.pin !== normalizedPin(pin))
    throw new CatalogFailure('signature', 'The key is not the one with that fingerprint. The directory was not used.');
  const value = exactFields(opened.value, ['expires', 'profiles', 'revision', 'team']);
  if (value.team !== team)
    throw new CatalogFailure('invalid', 'The directory belongs to another team.');
  return content(files.body, opened.pin, value, previous, now);
}

/** Verifies a directory from the account service for exactly this service, workspace and team. */
export function verifyTeamCatalog(signed: SignedCatalog, expected: CatalogIssuer, previous?: Pick<TeamCatalog, 'digest' | 'pin' | 'revision'>, now = Date.now()): TeamCatalog {
  const body = Buffer.from(signed.body, 'base64');
  const opened = open(body, Buffer.from(signed.signature, 'base64'), signed.publicKey);
  const { format, issuer, version, workspace, ...value } = exactFields(opened.value, ['expires', 'format', 'issuer', 'profiles', 'revision', 'team', 'version', 'workspace']);
  if (format !== 'moesis.team-profiles' || version !== 2 || issuer !== expected.issuer || workspace !== expected.workspace || value.team !== expected.team)
    throw new CatalogFailure('invalid', 'The directory was signed for another service, organization or team.');
  if (previous && previous.pin !== opened.pin)
    throw new CatalogFailure('key-changed', 'This team now signs with another key. Compare its fingerprint with an administrator before you trust it.');
  return content(body, opened.pin, value, previous, now);
}

/** Makes the key with which an administrator signs directories. It has nothing to do with any provider. */
export function catalogSigner(): {
  privateKey: string;
  publicKey: string
} {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString() };
}

/** Signs the next revision of a directory. The bytes that are signed are the bytes that are sent. */
export function signTeamCatalog(to: CatalogIssuer, catalog: Pick<TeamCatalog, 'expires' | 'profiles' | 'revision'>, signer: {
  privateKey: string;
  publicKey: string
}): SignedCatalog {
  const issue = profilesIssue(catalog.profiles);
  if (issue)
    throw new CatalogFailure('invalid', issue);
  const profiles = catalog.profiles.map(({ alias, id, name: label, runtime, source }) => ({ id, name: label, runtime, source, alias }));
  const body = Buffer.from(JSON.stringify({ format: 'moesis.team-profiles', version: 2, issuer: to.issuer, workspace: to.workspace, team: to.team, revision: catalog.revision, expires: catalog.expires, profiles }));
  const signed = { body: body.toString('base64'), signature: sign(null, body, signer.privateKey).toString('base64'), publicKey: signer.publicKey };
  verifyTeamCatalog(signed, to);
  return signed;
}

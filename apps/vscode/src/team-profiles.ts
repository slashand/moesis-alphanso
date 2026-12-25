import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { CatalogFailure, catalogSigner, maximumCatalogDays, profilesIssue, signTeamCatalog, verifyFileCatalog, verifyTeamCatalog } from '@moesis/moesis/team-catalog';
import type { SignedCatalog, TeamCatalog, TeamProfile } from '@moesis/moesis/team-catalog';
import { trustedPublicKey } from '@moesis/alphanso/project-workspace';
import * as vscode from 'vscode';
import { editorAccess } from './editor-access.js';
import { ServiceRefusal } from './account.js';
import type { AccountService } from './account.js';
import { workspaceClient } from './workspace-client.js';
import type { Person, TeamDirectory } from './workspace-client.js';

const savedKey = 'moesis.teamProfiles.v1';
const signerKey = 'moesis.teamSigner.v1';
const readAgainMs = 5 * 60_000;
const maximumFile = 64 * 1024;

/** A verified directory as it is kept in this editor profile. Its signature is checked again whenever it is read. */
type Kept = {
  key: string;
  origin: 'account' | 'file';
  team: Person;
  organization?: Person;
  issuer?: string;
  signed: SignedCatalog;
  pin: string;
  revision: number;
  digest: string;
  verifiedUtc: string;
  publishedBy?: string
};

/** A shared profile that a composer can offer. `agentId` names the agent that it asks for. */
export type TeamProfileView = {
  expires?: number;
  id: string;
  name: string;
  team: string;
  agentId: string;
  runtime: string;
  detail: string
};

/** One directory as the Coding agents page shows it. */
export type TeamDirectoryView = {
  key: string;
  team: string;
  organization?: string;
  origin: 'account' | 'file';
  state: 'expired' | 'invalid' | 'valid';
  revision: number;
  expires?: string;
  verifiedUtc: string;
  publishedBy?: string;
  pin: string;
  profiles: readonly (TeamProfile & {
    signIn: string
  })[]
};

/** What happened the last time the account service was asked, in words that tell the causes apart. */
type Standing = {
  state: 'denied' | 'none' | 'read' | 'signed-out' | 'unavailable';
  message: string
};

const signIns: Record<TeamProfile['source'], string> = { 'agent-settings': 'Signs in with the agent’s own settings', 'company-sso': 'Signs in through your company', 'enterprise-gateway': 'Signs in at your company’s gateway' };
const short = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 16);

/**
 * Shared profiles of the developer's teams: which agent to use and under which alias, as an administrator signed it. They
 * name a setup and carry no access. The agent signs in by itself, and nothing here knows an address, a key or a model.
 */
export function teamProfiles(context: vscode.ExtensionContext, account: AccountService) {
  const changed = new vscode.EventEmitter<void>();
  const client = workspaceClient(account);
  /** Directories of the service, for the people who manage them, as they were last read. */
  let managed: (TeamDirectory & {
    organization: Person
  })[] = [];
  /** A directory that is signed with another key than the one that is trusted here. */
  const otherKeys = new Map<string, {
    kept: Kept;
    pin: string
  }>();
  let standing: Standing = { state: 'none', message: '' };
  let read = 0;
  let reading: Promise<void> | undefined;
  let signedInAs = account.current().email;

  const kept = () => context.globalState.get<Kept[]>(savedKey) ?? [];
  const save = (list: readonly Kept[]) => context.globalState.update(savedKey, list);

  /** Reads what is kept as if it had just arrived, so an edited or expired copy is never offered. */
  function open(item: Kept, now = Date.now()): TeamCatalog {
    return item.origin === 'file'
      ? verifyFileCatalog({ body: Buffer.from(item.signed.body, 'base64'), signature: Buffer.from(item.signed.signature, 'base64'), publicKey: item.signed.publicKey }, item.pin, item.team.id, undefined, now)
      : verifyTeamCatalog(item.signed, { issuer: item.issuer!, workspace: item.organization!.id, team: item.team.id }, { digest: item.digest, pin: item.pin, revision: item.revision }, now);
  }

  async function keep(next: Kept): Promise<void> {
    await save([...kept().filter(item => item.key !== next.key), next]);
    otherKeys.delete(next.key);
    changed.fire();
  }

  async function refresh(force = false): Promise<void> {
    if (reading)
      return reading;
    if (!force && Date.now() - read < readAgainMs)
      return undefined;
    reading = (async () => {
      const view = await account.view();
      if (!editorAccess(view).teams) {
        standing = { state: 'signed-out', message: 'Sign in to read the profiles of your organization.' };
        managed = [];
        return;
      }
      const issuer = account.site();
      const organizations = await client.workspaces();
      const found: typeof managed = [];
      let refused = 0;
      for (const { id, name } of organizations) {
        const own = kept().filter(item => item.origin === 'account' && item.organization?.id === id);
        let teams: TeamDirectory[];
        try {
          teams = await client.profiles(id, own.map(item => item.digest.slice(0, 32)));
        } catch (error) {
          if (!(error instanceof ServiceRefusal && error.decided))
            throw error;
          // The service decided that this person may not read them any more, so the copies here go as well.
          refused++;
          await save(kept().filter(item => item.organization?.id !== id));
          continue;
        }
        const listed = new Set(teams.filter(item => item.directory).map(item => item.team.id));
        await save(kept().filter(item => item.organization?.id !== id || listed.has(item.team.id)));
        for (const entry of teams) {
          found.push({ ...entry, organization: { id, name } });
          const signed = entry.directory?.signed;
          if (!entry.directory || !signed)
            continue;
          const key = JSON.stringify([issuer, id, entry.team.id]);
          const earlier = kept().find(item => item.key === key);
          const { pin } = trustedPublicKey(signed.publicKey);
          const next: Kept = {
            key, origin: 'account', team: entry.team, organization: { id, name }, issuer, signed, pin, revision: entry.directory.revision, digest: entry.directory.digest, verifiedUtc: new Date().toISOString(), publishedBy: entry.directory.publisher?.name
          };
          try {
            const catalog = verifyTeamCatalog(signed, { issuer, workspace: id, team: entry.team.id }, earlier);
            await keep({ ...next, digest: catalog.digest, revision: catalog.revision });
          } catch (error) {
            // The last valid copy stays until it expires. Another key is trusted only after the developer compared it.
            if (error instanceof CatalogFailure && error.reason === 'key-changed')
              otherKeys.set(key, { kept: next, pin });
            else
              console.error('Moesis team profiles:', error instanceof Error ? error.message : 'unreadable');
          }
        }
      }
      managed = found;
      standing = !organizations.length ? { state: 'none', message: 'You belong to no organization.' }
        : refused === organizations.length ? { state: 'denied', message: 'Your seat or role does not include shared profiles.' }
          : found.some(item => item.directory) ? { state: 'read', message: '' } : { state: 'none', message: 'No team of your organization has published profiles.' };
    })().catch(error => {
      standing = { state: 'unavailable', message: `${error instanceof ServiceRefusal ? error.message : 'The account service could not be reached.'} Profiles that are here stay in use until they expire.` };
    }).finally(() => {
      read = Date.now();
      reading = undefined;
      changed.fire();
    });
    return reading;
  }

  context.subscriptions.push(changed, account.changed(() => {
    const { email, state } = account.current();
    // Another person signed in, or nobody is. References of the earlier person do not stay behind.
    if (state === 'no-account' || email && signedInAs && email !== signedInAs) {
      managed = [];
      otherKeys.clear();
      void save(kept().filter(item => item.origin === 'file')).then(() => changed.fire());
      read = 0;
    } else if (email && email !== signedInAs && editorAccess(account.current()).teams)
      void refresh(true);
    signedInAs = email ?? (state === 'no-account' ? undefined : signedInAs);
  }));

  /** The directory that this person is about to publish for a team, with the key that signs it. */
  async function publish(organization: string, team: string, profiles: readonly TeamProfile[]): Promise<string> {
    const target = managed.find(item => item.organization.id === organization && item.team.id === team);
    if (!target?.manages)
      throw new Error('Only an administrator of that team can publish its profiles.');
    const issue = profilesIssue(profiles);
    if (issue)
      throw new Error(issue);
    const secret = `${signerKey}.${organization}`;
    const stored = await context.secrets.get(secret);
    const signer = stored ? JSON.parse(stored) as ReturnType<typeof catalogSigner> : catalogSigner();
    if (!stored)
      await context.secrets.store(secret, JSON.stringify(signer));
    const signed = signTeamCatalog({ issuer: account.site(), workspace: organization, team }, { profiles, revision: target.lastRevision + 1, expires: Date.now() + (maximumCatalogDays - 1) * 86_400_000 }, signer);
    await client.publishProfiles(organization, team, signed);
    await refresh(true);
    return trustedPublicKey(signer.publicKey).pin;
  }

  return {
    changed: changed.event,
    refresh,
    publish,
    async withdraw(organization: string, team: string): Promise<void> {
      await client.withdrawProfiles(organization, team);
      await refresh(true);
    },
    /** Trusts the new key of a team after the developer compared its fingerprint. */
    async trust(key: string, pin: string): Promise<void> {
      const other = otherKeys.get(key);
      if (!other || other.pin !== pin)
        throw new Error('That key is not waiting for an answer any more. Read the profiles again.');
      const { issuer, organization, signed, team } = other.kept;
      const catalog = verifyTeamCatalog(signed, { issuer: issuer!, workspace: organization!.id, team: team.id });
      await keep({ ...other.kept, digest: catalog.digest, revision: catalog.revision });
    },
    async remove(key: string): Promise<void> {
      await save(kept().filter(item => item.key !== key || item.origin !== 'file'));
      changed.fire();
    },
    /** Reads a signed directory that an administrator handed over as files. The fingerprint comes from them in person. */
    async importFiles(team: string, pin: string): Promise<string | undefined> {
      const picked = await vscode.window.showOpenDialog({ title: 'Choose the directory (.json), its signature (.sig) and the public key (.pem)', openLabel: 'Import', canSelectMany: true, filters: { 'Signed directory': ['json', 'sig', 'pem'] } });
      if (!picked?.length)
        return undefined;
      const one = async (extension: string) => {
        const found = picked.filter(uri => uri.fsPath.toLowerCase().endsWith(extension));
        if (found.length !== 1 || (await stat(found[0].fsPath)).size > maximumFile)
          throw new Error('Choose one .json, one .sig and one .pem file together.');
        return readFile(found[0].fsPath);
      };
      const [body, signature, publicKey] = await Promise.all([one('.json'), one('.sig'), one('.pem')]);
      const key = JSON.stringify(['file', team]);
      const earlier = kept().find(item => item.key === key);
      const catalog = verifyFileCatalog({ body, signature, publicKey: publicKey.toString('utf8') }, pin, team, earlier);
      if (earlier && earlier.pin !== catalog.pin)
        throw new Error('This team already uses another key here. Remove its directory first if the key really changed.');
      await keep({
        key, origin: 'file', team: { id: team, name: team }, pin: catalog.pin, revision: catalog.revision, digest: catalog.digest, verifiedUtc: new Date().toISOString(),
        signed: { body: body.toString('base64'), signature: signature.toString('base64'), publicKey: publicKey.toString('utf8') }
      });
      return `${catalog.profiles.length} ${catalog.profiles.length === 1 ? 'profile' : 'profiles'} of ${team} added.`;
    },
    /** Profiles that are valid now, for the composers. */
    async profiles(update = true): Promise<TeamProfileView[]> {
      if (update)
        void refresh().catch(() => undefined);
      return kept().flatMap(item => {
        try {
          const catalog = open(item);
          return catalog.profiles.map(profile => ({
            expires: catalog.expires,
            id: short(`${item.key}/${profile.id}`), name: profile.name, team: item.organization ? `${item.organization.name} · ${item.team.name}` : item.team.name, agentId: profile.runtime.toLowerCase(), runtime: profile.runtime, detail: `${signIns[profile.source]} · alias ${profile.alias}`
          }));
        } catch {
          return [];
        }
      });
    },
    view() {
      return {
        standing, refreshing: Boolean(reading),
        directories: kept().map((item): TeamDirectoryView => {
          const common = { key: item.key, team: item.team.name, organization: item.organization?.name, origin: item.origin, revision: item.revision, verifiedUtc: item.verifiedUtc, publishedBy: item.publishedBy, pin: item.pin };
          try {
            const catalog = open(item);
            return { ...common, state: 'valid', expires: new Date(catalog.expires).toISOString(), profiles: catalog.profiles.map(profile => ({ ...profile, signIn: signIns[profile.source] })) };
          } catch (error) {
            return { ...common, state: error instanceof CatalogFailure && error.reason === 'expired' ? 'expired' : 'invalid', profiles: [] };
          }
        }),
        otherKeys: [...otherKeys].map(([key, { kept: item, pin }]) => ({ key, pin, team: item.team.name, organization: item.organization?.name, trusted: kept().find(known => known.key === key)?.pin })),
        managed: managed.filter(item => item.manages).map(({ directory, lastRevision, organization, team }) => ({
          organization, team, lastRevision, published: directory && { revision: directory.revision, expiresAt: directory.expiresAt, publisher: directory.publisher?.name },
          profiles: kept().filter(item => item.organization?.id === organization.id && item.team.id === team.id).flatMap(item => {
            try {
              return [...open(item).profiles];
            } catch {
              return [];
            }
          })
        }))
      };
    }
  };
}

export type TeamProfiles = ReturnType<typeof teamProfiles>;

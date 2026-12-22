import { appendFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeJsonAtomic } from '@moesis/alphanso/project-workspace';
import { agentIssue } from './agents.js';
import type { AgentDefinition } from './agents.js';

/**
 * The Moesis home folder shared by every Moesis client on this computer: preferences, a bounded diagnostics log and
 * an inventory of what each area holds. It never stores credentials, source text or objective text; secrets stay in
 * the host's credential vault.
 */

/** Preferences any Moesis client may read and change. Unknown fields written by a newer client are preserved. */
export type ClientSettings = {
  format: 'moesis.settings';
  version: 1;
  revision: number;
  /** Working profile and permission last chosen for each project, by project identity. */
  composer: Record<string, {
    profileId: string;
    permission: 'ask' | 'read-only'
  }>;
  /** Extra files and folders the developer asked Moesis to look in for model connections. Paths only. */
  connectionLocations: string[];
  /** Coding agents that the developer added, each with the command that starts it. No key and no account. */
  agents: AgentDefinition[];
  /** Whether an agent may use the read-only project tools of Alphanso in conversations that start here. */
  agentTools: boolean;
  /** One-time adoptions already performed, so a value the developer later removes is not copied back. */
  adopted: string[];
};

/** `durable` holds the developer's work; `disposable` can be deleted at any time and Moesis recreates or re-offers it. */
export type StorageClass = 'disposable' | 'durable';

export type StorageArea = {
  id: string;
  label: string;
  path: string;
  kind: StorageClass;
  note: string;
  exists: boolean;
  bytes: number;
  files: number;
  /** True when counting stopped at the entry limit, so `bytes` and `files` are lower bounds. */
  partial: boolean;
};

const maximumLogBytes = 512 * 1024;
const maximumLogField = 300;
const maximumMeasuredEntries = 20000;
const maximumAgents = 20;
const maximumLocations = 24;

const emptySettings = (): ClientSettings => ({ format: 'moesis.settings', version: 1, revision: 0, composer: {}, agents: [], agentTools: true, connectionLocations: [], adopted: [] });

/** Reads saved agents. One that could not be added today, such as one with a key in its command, is left out. */
function agentsOf(value: unknown): AgentDefinition[] {
  return (Array.isArray(value) ? value : []).filter((item): item is AgentDefinition => Boolean(item) && typeof item === 'object' && /^[a-z0-9-]{1,40}$/.test(String((item as AgentDefinition).id)) && !agentIssue(item as AgentDefinition))
    .slice(0, maximumAgents).map(({ args, command, id, label, protocol }) => ({ id, label, protocol, command, args: [...args] }));
}

function decodeSettings(value: unknown): ClientSettings {
  if (!value || typeof value !== 'object' || (value as {
    format?: unknown
  }).format !== 'moesis.settings')
    return emptySettings();
  const raw = value as Record<string, unknown>;
  const composer: ClientSettings['composer'] = {};
  if (raw.composer && typeof raw.composer === 'object') {
    for (const [identity, entry] of Object.entries(raw.composer as Record<string, unknown>).slice(0, 500)) {
      const choice = entry as {
        profileId?: unknown;
        permission?: unknown
      } | null;
      if (/^[a-f0-9]{64}$/.test(identity) && choice && typeof choice.profileId === 'string' && choice.profileId.length <= 120)
        composer[identity] = { profileId: choice.profileId, permission: choice.permission === 'read-only' ? 'read-only' : 'ask' };
    }
  }
  const strings = (list: unknown, limit: number) => Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string' && item.length <= 4096).slice(0, limit) : [];
  return {
    ...(raw as object), format: 'moesis.settings', version: 1, revision: Number.isSafeInteger(raw.revision) ? raw.revision as number : 0,
    composer, agents: agentsOf(raw.agents), agentTools: raw.agentTools !== false, connectionLocations: strings(raw.connectionLocations, maximumLocations), adopted: strings(raw.adopted, 50)
  };
}

async function measure(path: string): Promise<{
  exists: boolean;
  bytes: number;
  files: number;
  partial: boolean
}> {
  const root = await stat(path).catch(() => undefined);
  if (!root)
    return { exists: false, bytes: 0, files: 0, partial: false };
  if (root.isFile())
    return { exists: true, bytes: root.size, files: 1, partial: false };
  let bytes = 0;
  let files = 0;
  let visited = 0;
  const pending = [path];
  while (pending.length && visited < maximumMeasuredEntries) {
    const directory = pending.pop()!;
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      if (++visited > maximumMeasuredEntries)
        break;
      const child = join(directory, entry.name);
      if (entry.isDirectory()) {
        pending.push(child);
      } else if (entry.isFile()) {
        bytes += (await stat(child).catch(() => undefined))?.size ?? 0;
        files++;
      }
    }
  }
  return { exists: true, bytes, files, partial: visited >= maximumMeasuredEntries };
}

/** Access to one Moesis home. `directory` is resolved on every call so a changed setting takes effect at once. */
export function clientHome(directory: () => string) {
  let writes: Promise<unknown> = Promise.resolve();
  const settingsPath = () => join(directory(), 'settings.json');
  const logDirectory = () => join(directory(), 'logs');

  async function readSettings(): Promise<ClientSettings> {
    return decodeSettings(await readFile(settingsPath(), 'utf8').then(text => JSON.parse(text) as unknown, () => undefined));
  }

  /** Applies one change on top of the newest saved settings and replaces the file atomically. */
  function updateSettings(change: (current: ClientSettings) => void): Promise<ClientSettings> {
    const next = writes.then(async () => {
      const current = await readSettings();
      change(current);
      current.revision++;
      await mkdir(directory(), { recursive: true });
      await writeJsonAtomic(settingsPath(), current);
      return current;
    });
    writes = next.catch(() => undefined);
    return next;
  }

  /**
   * Appends one diagnostic line. Callers pass event names, counts and error messages only; never objective text,
   * source text or credentials. The log keeps at most two files of 512 KiB and failures to write are ignored.
   */
  function log(event: string, facts: Record<string, boolean | number | string | undefined> = {}): void {
    const line = JSON.stringify({
      utc: new Date().toISOString(), event: event.slice(0, 80),
      ...Object.fromEntries(Object.entries(facts).filter(([, value]) => value !== undefined).map(([name, value]) => [name, typeof value === 'string' ? value.slice(0, maximumLogField) : value]))
    }) + '\n';
    writes = writes.then(async () => {
      const path = join(logDirectory(), 'moesis.log');
      await mkdir(logDirectory(), { recursive: true });
      if (((await stat(path).catch(() => undefined))?.size ?? 0) + line.length > maximumLogBytes)
        await rename(path, join(logDirectory(), 'moesis.1.log')).catch(() => undefined);
      await appendFile(path, line, 'utf8');
    }).catch(() => undefined);
  }

  /** Writes a plain description of the folder next to the data, so someone browsing it knows what may be deleted. */
  async function describe(): Promise<void> {
    const path = join(directory(), 'about.json');
    if (await stat(path).catch(() => undefined))
      return;
    await mkdir(directory(), { recursive: true });
    await writeFile(path, JSON.stringify({
      format: 'moesis.home', version: 1, purpose: 'Moesis preferences and local tools for this user. No credentials or source code are stored here.',
      areas: [
        { path: 'client.json', kind: 'durable', note: 'Projects opened in Moesis.' },
        { path: 'settings.json', kind: 'durable', note: 'Preferences shared by Moesis clients.' },
        { path: 'speech/', kind: 'disposable', note: 'Local voice model and runner. Moesis offers the download again.' },
        { path: 'logs/', kind: 'disposable', note: 'Diagnostics, at most about 1 MiB.' }
      ]
    }, null, 2), 'utf8');
  }

  /** Sizes and purposes of everything Moesis and Alphanso keep in their home folders. Read-only. */
  async function inventory(alphansoHome: string): Promise<StorageArea[]> {
    const areas: Omit<StorageArea, 'bytes' | 'exists' | 'files' | 'partial'>[] = [
      { id: 'moesis.client', label: 'Projects list', path: join(directory(), 'client.json'), kind: 'durable', note: 'The projects you opened in Moesis.' },
      { id: 'moesis.settings', label: 'Preferences', path: settingsPath(), kind: 'durable', note: 'Coding agent and permission choices shared by Moesis clients.' },
      { id: 'moesis.speech', label: 'Voice model', path: join(directory(), 'speech'), kind: 'disposable', note: 'Local Whisper model and runner. Clearing it turns voice input off until you download it again.' },
      { id: 'moesis.logs', label: 'Diagnostics log', path: logDirectory(), kind: 'disposable', note: 'Event names, counts and error messages. Capped at about 1 MiB.' },
      { id: 'alphanso.projects', label: 'Objectives and evidence', path: join(alphansoHome, 'projects'), kind: 'durable', note: 'Saved objectives, conversations with your agents, handoffs and check evidence for every project.' }
    ];
    return Promise.all(areas.map(async area => ({ ...area, ...await measure(area.path) })));
  }

  /** Deletes one disposable area. Durable areas are refused. */
  async function clear(id: string, alphansoHome: string): Promise<void> {
    const area = (await inventory(alphansoHome)).find(item => item.id === id);
    if (!area || area.kind !== 'disposable')
      throw new Error('Only disposable Moesis storage can be cleared here.');
    await writes;
    await rm(area.path, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }

  return { clear, describe, inventory, log, readSettings, updateSettings };
}

export type ClientHome = ReturnType<typeof clientHome>;

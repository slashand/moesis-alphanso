import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { withFileLock, writeJsonAtomic } from './locked-file.js';

/** Files that one agent conversation edited lately. `outside` was reported by an agent that runs without Moesis. */
export type AgentActivity = Readonly<{
  format: 'alphanso.agent-activity';
  version: 1;
  agent: string;
  /** A digest that tells conversations apart. The conversation itself is not named. */
  session: string;
  source: 'moesis' | 'outside';
  files: Readonly<Record<string, string>>
}>;

/** One file that two conversations edited within a short time. */
export type EditOverlap = Readonly<{
  path: string;
  edits: readonly Readonly<{
    agent: string;
    session: string;
    at: string
  }>[]
}>;

const projectForm = /^[a-f0-9]{64}$/;
const maximumFiles = 400;
const maximumSessions = 200;
const keptMs = 24 * 60 * 60 * 1000;
const overlapMs = 30 * 60 * 1000;

/** Tells one conversation from another without keeping its identity. */
export const activitySession = (identity: string): string => createHash('sha256').update(identity).digest('hex').slice(0, 24);

/**
 * Which files agents edited in the last day, kept per project on this computer, so that every window and every agent can
 * see where work overlaps. It holds names and times, never content, and it approves or blocks nothing.
 */
export class AgentActivityStore {
  private directory(project: string): string {
    if (!projectForm.test(project))
      throw new Error('A canonical project identity is required.');
    return join(this.home, 'projects', project, 'agent-activity');
  }

  private async read(path: string): Promise<AgentActivity | undefined> {
    try {
      const value = JSON.parse(await readFile(path, 'utf8')) as AgentActivity;
      return value.format === 'alphanso.agent-activity' && value.version === 1 && typeof value.agent === 'string' && typeof value.session === 'string' && value.files && typeof value.files === 'object' ? value : undefined;
    } catch {
      return undefined;
    }
  }

  public constructor(public readonly home: string) { }

  /** Records that a conversation edited files now. The newest time of each file counts. */
  public async note(project: string, entry: Pick<AgentActivity, 'agent' | 'session' | 'source'>, paths: readonly string[], at = new Date()): Promise<void> {
    const directory = this.directory(project);
    const path = join(directory, `${activitySession(entry.session)}.json`);
    await mkdir(directory, { recursive: true });
    await withFileLock(path, async () => {
      const current = await this.read(path);
      const recent = Object.entries(current?.files ?? {}).filter(([, time]) => at.getTime() - Date.parse(time) < keptMs);
      const files = Object.fromEntries([...recent, ...paths.slice(0, maximumFiles).map(file => [file, at.toISOString()] as const)].slice(-maximumFiles));
      await writeJsonAtomic(path, { format: 'alphanso.agent-activity', version: 1, agent: entry.agent.slice(0, 80), session: activitySession(entry.session), source: entry.source, files });
    });
  }

  /** Conversations with an edit in the last day. Files that are older are removed, because they say nothing about now. */
  public async list(project: string, now = Date.now()): Promise<AgentActivity[]> {
    const directory = this.directory(project);
    const names = (await readdir(directory).catch(() => [] as string[])).filter(name => /^[a-f0-9]{24}\.json$/.test(name)).slice(0, maximumSessions);
    const read = await Promise.all(names.map(async name => {
      const path = join(directory, name);
      const changed = (await stat(path).catch(() => undefined))?.mtimeMs ?? 0;
      if (changed && now - changed > keptMs) {
        await rm(path, { force: true });
        return undefined;
      }
      return this.read(path);
    }));
    return read.filter(item => item !== undefined);
  }
}

/** Files that different conversations edited within half an hour of each other, newest first. */
export function editOverlaps(activity: readonly AgentActivity[], now = Date.now()): EditOverlap[] {
  const edits = new Map<string, {
    agent: string;
    at: string;
    session: string
  }[]>();
  for (const { agent, files, session } of activity)
    for (const [path, at] of Object.entries(files))
      if (now - Date.parse(at) < overlapMs)
        edits.set(path, [...edits.get(path) ?? [], { agent, session, at }]);
  return [...edits].filter(([, list]) => new Set(list.map(item => item.session)).size > 1).map(([path, list]) => ({ path, edits: list.sort((left, right) => right.at.localeCompare(left.at)) }))
    .sort((left, right) => right.edits[0].at.localeCompare(left.edits[0].at));
}

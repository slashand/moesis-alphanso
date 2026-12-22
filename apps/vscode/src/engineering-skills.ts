import { knownAgents } from '@moesis/moesis/agents';
import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative, sep } from 'node:path';
import * as vscode from 'vscode';

/**
 * Skills in the open Agent Skills format: a folder with a SKILL.md, found wherever each agent looks for them, kept in the
 * developer's own library and sent to other agents only when the developer says so. Moesis reads skills and copies them;
 * it never runs a skill's scripts, never moves or replaces a skill it did not copy, and a skill never widens what a
 * profile may do.
 */

/** Where each agent looks for skills, as its maker documents it. An agent missing here simply has no skill folder. */
const agentFolders: Readonly<Record<string, {
  personal: string;
  /** The first is where Moesis sends a skill for that agent. */
  project: readonly string[];
  /** What the agent does when two skills share a name, when its maker says so. */
  clash?: string
}>> = {
  claude: { personal: '.claude/skills', project: ['.claude/skills'] },
  cline: { personal: '.cline/skills', project: ['.cline/skills', '.clinerules/skills', '.claude/skills'], clash: 'Cline uses the personal one.' },
  codex: { personal: '.agents/skills', project: ['.agents/skills'] },
  qwen: { personal: '.qwen/skills', project: ['.qwen/skills'] }
};

const libraryKey = 'moesis.skills.library.v1';
const copiesKey = 'moesis.skills.copies.v1';
const trustKey = 'moesis.skills.trusted.v1';
const versionsKey = 'moesis.skills.versions.v1';
const assignedKey = 'moesis.skills.profiles.v1';
const maximumFiles = 300;
const maximumBytes = 8 * 1024 * 1024;
const maximumSkillFile = 256 * 1024;
const maximumVersions = 20;
/** What a profile receives in all, so assigned skills never crowd out the conversation. */
const maximumSupplied = 32_000;
const maximumEach = 16_000;
const namePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const runnable = /\.(?:sh|bash|zsh|ps1|psm1|bat|cmd|py|js|mjs|cjs|ts|rb|pl|exe|dll|so|dylib)$/i;

export type SkillScope = 'personal' | 'project';

/** One skill as the Skills page shows it. */
export type SkillEntry = {
  /** `moesis/<name>`, `library/<name>`, or the folder of a skill an agent reads. */
  id: string;
  name: string;
  description: string;
  where: 'moesis' | 'library' | 'agent';
  /** For a skill an agent reads: which agents read its folder, and whether it is personal or this project's. */
  place?: {
    label: string;
    scope: SkillScope;
    readers: string[]
  };
  path: string;
  origin: string;
  sha256: string;
  files: number;
  bytes: number;
  /** Files that could run as a program. Moesis never runs them; an agent might. */
  scripts: string[];
  allowedTools?: string;
  compatibility?: string;
  license?: string;
  version?: string;
  problems: string[];
  /** Whether the developer trusted this exact content. A skill with scripts or tools needs it before Moesis supplies or sends it. */
  trusted: boolean;
  needsTrust: boolean;
  /** A copy that Moesis made: whether it changed since, and whether its source has moved on (with the outdated grant). */
  copy?: {
    of: string;
    changed: boolean;
    outdated?: boolean
  };
  /** Earlier versions of a library skill, newest first, with the history grant. */
  versions?: {
    id: string;
    at: string;
    current: boolean
  }[];
  /** Profiles that receive it. */
  profiles: string[]
};

export type SkillsView = {
  skills: SkillEntry[];
  conflicts: string[];
  /** Where a skill can be sent. */
  targets: {
    id: string;
    label: string;
    scope: SkillScope
  }[];
  library: string;
  project: boolean;
  grants: {
    outdated: boolean;
    history: boolean
  }
};

export type SkillsRequest =
  | { type: 'skillCreate'; name: string; description: string; instructions: string }
  | { type: 'skillImport' | 'skillsRefresh' }
  | { type: 'skillAdopt' | 'skillExport' | 'skillOpen' | 'skillTrust' | 'skillDistrust' | 'skillRemove' | 'skillReplaceCopy'; skill: string }
  | { type: 'skillSend'; skill: string; targets: string[] }
  | { type: 'skillRestore'; skill: string; version: string };

type Read = {
  name: string;
  description: string;
  body: string;
  sha256: string;
  files: number;
  bytes: number;
  scripts: string[];
  fields: Record<string, string>;
  metadata: Record<string, string>;
  problems: string[]
};

type Place = {
  id: string;
  folder: string;
  label: string;
  scope: SkillScope;
  readers: string[]
};

const labelOf = (agent: string) => knownAgents.find(item => item.id === agent)?.label ?? agent;
const shown = (path: string) => path.startsWith(homedir()) ? `~${path.slice(homedir().length)}` : path;

/**
 * The front matter of a SKILL.md: `key: value` lines, `metadata` as indented pairs, and folded or literal blocks. Anything
 * else is reported as a problem rather than guessed.
 */
export function skillFrontMatter(text: string): {
  fields: Record<string, string>;
  metadata: Record<string, string>;
  body: string;
  problems: string[]
} {
  const problems: string[] = [];
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text.replace(/^\uFEFF/, ''));
  if (!match)
    return { fields: {}, metadata: {}, body: text, problems: ['SKILL.md does not start with front matter between --- lines.'] };
  const fields: Record<string, string> = {};
  const metadata: Record<string, string> = {};
  const lines = match[1]!.split(/\r?\n/);
  const unquote = (value: string) => {
    const trimmed = value.trim();
    return /^(['"]).*\1$/.test(trimmed) ? trimmed.slice(1, -1) : trimmed;
  };
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at]!;
    if (!line.trim() || line.trimStart().startsWith('#'))
      continue;
    const pair = /^([A-Za-z][\w-]*):(?:\s+(.*))?$/.exec(line);
    if (!pair) {
      problems.push(`Front matter line ${at + 2} could not be read.`);
      continue;
    }
    const [, key, rest = ''] = pair;
    const nested: string[] = [];
    while (at + 1 < lines.length && /^\s+\S/.test(lines[at + 1]!))
      nested.push(lines[++at]!);
    if (key === 'metadata') {
      for (const item of nested) {
        const inner = /^\s+([\w.-]+):\s*(.*)$/.exec(item);
        if (inner)
          metadata[inner[1]!] = unquote(inner[2]!);
      }
      continue;
    }
    fields[key!] = /^[>|][+-]?$/.test(rest.trim())
      ? nested.map(item => item.trim()).join(rest.trim().startsWith('>') ? ' ' : '\n')
      : unquote([rest, ...nested.map(item => item.trim())].join(' '));
  }
  return { fields, metadata, body: match[2]!, problems };
}

/** What the Agent Skills format asks of a skill, said in plain words. */
function formatProblems(folderName: string, fields: Record<string, string>, body: string): string[] {
  const problems: string[] = [];
  const name = fields.name ?? '';
  if (!name)
    problems.push('It has no name.');
  else if (name.length > 64 || !namePattern.test(name))
    problems.push('Its name should be up to 64 lowercase letters, digits and single hyphens.');
  else if (name !== folderName)
    problems.push(`Its name, ${name}, differs from its folder, ${folderName}. Agents may not find it.`);
  if (!fields.description)
    problems.push('It has no description, so an agent cannot tell when to use it.');
  else if (fields.description.length > 1024)
    problems.push('Its description is longer than 1,024 characters.');
  if ((fields.compatibility?.length ?? 0) > 500)
    problems.push('Its compatibility note is longer than 500 characters.');
  if (body.split(/\r?\n/).length > 500)
    problems.push('Its instructions are longer than the 500 lines the format recommends; move detail into references.');
  return problems;
}

/** Reads one skill folder without following links out of it. Undefined when there is no SKILL.md. */
async function readSkill(folder: string): Promise<Read | undefined> {
  const skillFile = join(folder, 'SKILL.md');
  const info = await lstat(skillFile).catch(() => undefined);
  if (!info?.isFile())
    return undefined;
  const problems: string[] = [];
  const text = info.size > maximumSkillFile ? '' : await readFile(skillFile, 'utf8');
  if (info.size > maximumSkillFile)
    problems.push('SKILL.md is larger than 256 KB and was not read.');
  const entries: { path: string; digest: string }[] = [];
  const scripts: string[] = [];
  let bytes = 0;
  let linked = false;
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entries.length > maximumFiles || bytes > maximumBytes)
        return;
      const full = join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        linked = true;
        continue;
      }
      if (entry.isDirectory()) {
        if (entry.name !== '.git' && entry.name !== 'node_modules')
          await walk(full);
        continue;
      }
      if (!entry.isFile())
        continue;
      const content = await readFile(full);
      bytes += content.length;
      const path = relative(folder, full).split(sep).join('/');
      entries.push({ path, digest: createHash('sha256').update(content).digest('hex') });
      if (path.startsWith('scripts/') || runnable.test(path))
        scripts.push(path);
    }
  };
  await walk(folder);
  if (entries.length > maximumFiles || bytes > maximumBytes)
    problems.push('It holds more than 300 files or 8 MB, so only part of it was read.');
  if (linked)
    problems.push('It holds links to other places, which Moesis neither follows nor copies.');
  const sha256 = createHash('sha256').update(entries.sort((left, right) => left.path.localeCompare(right.path)).map(item => `${item.path}\0${item.digest}\n`).join('')).digest('hex');
  const parsed = skillFrontMatter(text);
  const folderName = folder.split(/[\\/]/).at(-1) ?? '';
  return {
    name: parsed.fields.name || folderName, description: parsed.fields.description ?? '', body: parsed.body, sha256, files: entries.length, bytes, scripts: scripts.sort(),
    fields: parsed.fields, metadata: parsed.metadata, problems: [...problems, ...parsed.problems, ...formatProblems(folderName, parsed.fields, parsed.body)]
  };
}

const childFolders = async (folder: string) => (await readdir(folder, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => join(folder, entry.name));

/** Copies a skill folder to a new place. An existing folder is never replaced, and links are left behind. */
async function copySkill(from: string, to: string): Promise<void> {
  await mkdir(join(to, '..'), { recursive: true });
  await mkdir(to).catch((failure: NodeJS.ErrnoException) => {
    throw failure.code === 'EEXIST' ? Object.assign(new Error('exists'), { code: 'EEXIST' }) : failure;
  });
  // The folder was just created for this copy and is empty, so nothing in it can be overwritten.
  await cp(from, to, { recursive: true, force: false, filter: async source => !(await lstat(source)).isSymbolicLink() && !/[\\/](?:\.git|node_modules)$/.test(source) });
}

export function engineeringSkills(context: vscode.ExtensionContext, profiles: () => Promise<readonly { id: string; label: string }[]>) {
  const changed = new vscode.EventEmitter<void>();
  context.subscriptions.push(changed);
  const libraryFolder = join(context.globalStorageUri.fsPath, 'skills');
  const versionsFolder = join(context.globalStorageUri.fsPath, 'skill-versions');
  const builtInFolder = join(context.extensionPath, 'skills');

  const stored = <Value>(key: string): Record<string, Value> => context.globalState.get<Record<string, Value>>(key) ?? {};
  const keep = async <Value>(key: string, id: string, value: Value | undefined) => {
    const { [id]: _, ...others } = stored<Value>(key);
    await context.globalState.update(key, value === undefined ? others : { ...others, [id]: value });
  };
  const trusted = (sha256: string) => stored<boolean>(trustKey)[sha256] === true;

  /** Every folder an agent reads skills from: personal ones always, a project's only while the workspace is trusted. */
  function places(): Place[] {
    const found = new Map<string, Place>();
    const add = (folder: string, label: string, scope: SkillScope, agent: string) => {
      const known = found.get(folder);
      if (known)
        known.readers.push(agent);
      else
        found.set(folder, { id: folder, folder, label, scope, readers: [agent] });
    };
    for (const [agent, folders] of Object.entries(agentFolders)) {
      add(join(homedir(), folders.personal), `Personal · ${folders.personal}`, 'personal', agent);
      if (vscode.workspace.isTrusted)
        for (const root of vscode.workspace.workspaceFolders ?? [])
          for (const folder of folders.project)
            add(join(root.uri.fsPath, folder), `${root.name} · ${folder}`, 'project', agent);
    }
    return [...found.values()];
  }

  /** Where the developer can send a skill: each agent's own folder, personal or in the open project. */
  function targets(): SkillsView['targets'] {
    const root = vscode.workspace.isTrusted ? vscode.workspace.workspaceFolders?.[0] : undefined;
    return Object.entries(agentFolders).flatMap(([agent, folders]) => [
      { id: `${agent}:personal`, label: `${labelOf(agent)}, for all your projects`, scope: 'personal' as const },
      ...root ? [{ id: `${agent}:project`, label: `${labelOf(agent)}, in ${root.name} only`, scope: 'project' as const }] : []
    ]);
  }

  function targetFolder(target: string): string {
    const [agent, scope] = target.split(':');
    const folders = agentFolders[agent ?? ''];
    const root = vscode.workspace.workspaceFolders?.[0];
    if (!folders || scope !== 'personal' && scope !== 'project' || scope === 'project' && (!root || !vscode.workspace.isTrusted))
      throw new Error('That place is not available. Open and trust a project to send a skill to it.');
    return scope === 'personal' ? join(homedir(), folders.personal) : join(root!.uri.fsPath, folders.project[0]!);
  }

  /** Keeps a version of a library skill the first time its content is seen, and at most the latest twenty. */
  async function remember(name: string, read: Read): Promise<void> {
    const list = stored<{ sha256: string; at: string }[]>(versionsKey)[name] ?? [];
    if (list.at(-1)?.sha256 === read.sha256)
      return;
    const target = join(versionsFolder, name, read.sha256.slice(0, 16));
    await copySkill(join(libraryFolder, name), target).catch((failure: NodeJS.ErrnoException) => {
      if (failure.code !== 'EEXIST')
        throw failure;
    });
    const next = [...list.filter(item => item.sha256 !== read.sha256), { sha256: read.sha256, at: new Date().toISOString() }];
    for (const dropped of next.slice(0, -maximumVersions))
      await rm(join(versionsFolder, name, dropped.sha256.slice(0, 16)), { recursive: true, force: true });
    await keep(versionsKey, name, next.slice(-maximumVersions));
  }

  type Located = { id: string; folder: string; where: SkillEntry['where']; place?: Place; read: Read };

  /** Every skill there is. Without `agents`, only Moesis's own and the library's, which is all a profile can receive. */
  async function locate(agents = true): Promise<Located[]> {
    const found: Located[] = [];
    for (const folder of await childFolders(builtInFolder)) {
      const read = await readSkill(folder);
      if (read)
        found.push({ id: `moesis/${read.name}`, folder, where: 'moesis', read });
    }
    for (const folder of await childFolders(libraryFolder)) {
      const read = await readSkill(folder);
      if (read) {
        const name = folder.split(/[\\/]/).at(-1)!;
        found.push({ id: `library/${name}`, folder, where: 'library', read });
        await remember(name, read);
      }
    }
    for (const place of agents ? places() : [])
      for (const folder of await childFolders(place.folder)) {
        const read = await readSkill(folder);
        if (read)
          found.push({ id: folder, folder, where: 'agent', place, read });
      }
    return found;
  }

  async function view(grants: SkillsView['grants']): Promise<SkillsView> {
    const [found, named] = await Promise.all([locate(), profiles()]);
    const library = stored<{ origin: string }>(libraryKey);
    const copies = stored<{ of: string; sha256: string; source: string }>(copiesKey);
    const versions = stored<{ sha256: string; at: string }[]>(versionsKey);
    const assigned = stored<string[]>(assignedKey);
    const byId = new Map(found.map(item => [item.id, item]));
    const skills = found.map(({ id, folder, where, place, read }): SkillEntry => {
      const copy = copies[folder];
      const source = copy && byId.get(copy.of);
      const name = folder.split(/[\\/]/).at(-1)!;
      return {
        id, name: read.name, description: read.description, where, path: shown(folder), sha256: read.sha256, files: read.files, bytes: read.bytes, scripts: read.scripts,
        allowedTools: read.fields['allowed-tools'], compatibility: read.fields.compatibility, license: read.fields.license, version: read.metadata.version, problems: read.problems,
        origin: where === 'moesis' ? 'Moesis engineering skill' : where === 'library' ? library[name]?.origin ?? 'In your library' : copy ? `Sent by Moesis from ${copy.of.startsWith('moesis/') ? 'Moesis' : 'your library'}` : read.metadata.author ? `By ${read.metadata.author}` : 'Found here',
        trusted: where === 'moesis' || trusted(read.sha256), needsTrust: where !== 'moesis' && (read.scripts.length > 0 || Boolean(read.fields['allowed-tools'])),
        ...place ? { place: { label: place.label, scope: place.scope, readers: place.readers.map(labelOf) } } : {},
        ...copy ? { copy: { of: copy.of, changed: copy.sha256 !== read.sha256, ...grants.outdated && source ? { outdated: source.read.sha256 !== copy.source } : {} } } : {},
        ...where === 'library' && grants.history ? { versions: [...versions[name] ?? []].reverse().map(item => ({ id: item.sha256.slice(0, 16), at: item.at, current: item.sha256 === read.sha256 })) } : {},
        profiles: named.filter(profile => assigned[profile.id]?.includes(id)).map(profile => profile.label)
      };
    });
    return { skills, conflicts: conflicts(found, named, assigned), targets: targets(), library: shown(libraryFolder), project: Boolean(vscode.workspace.isTrusted && vscode.workspace.workspaceFolders?.length), grants };
  }

  /** What could make an agent or a profile follow the wrong skill. Moesis explains each one and changes nothing. */
  function conflicts(found: readonly Located[], named: readonly { id: string; label: string }[], assigned: Record<string, string[]>): string[] {
    const notes: string[] = [];
    for (const [agent, folders] of Object.entries(agentFolders)) {
      const seen = new Map<string, Located[]>();
      for (const item of found.filter(item => item.place?.readers.includes(agent)))
        seen.set(item.read.name, [...seen.get(item.read.name) ?? [], item]);
      for (const [name, same] of seen) {
        if (new Set(same.map(item => item.read.sha256)).size > 1)
          notes.push(`${labelOf(agent)} finds ${same.length} different skills named ${name}: ${same.map(item => shown(item.folder)).join(', ')}. ${folders.clash ?? 'Which one it follows is up to the agent; rename or remove one of them.'}`);
      }
    }
    const copies = stored<{ of: string }>(copiesKey);
    for (const own of found.filter(item => item.where === 'library')) {
      const others = found.filter(item => item.where === 'agent' && item.read.name === own.read.name && item.read.sha256 !== own.read.sha256 && copies[item.folder]?.of !== own.id);
      for (const other of others)
        notes.push(`Your library's ${own.read.name} differs from the one in ${shown(other.folder)}. Moesis changes neither.`);
    }
    const words = (text: string) => new Set(text.toLowerCase().match(/[a-z]{4,}/g) ?? []);
    for (const profile of named) {
      const chosen = (assigned[profile.id] ?? []).flatMap(id => found.filter(item => item.id === id));
      for (const missing of (assigned[profile.id] ?? []).filter(id => !found.some(item => item.id === id)))
        notes.push(`${profile.label} is given ${missing.replace(/^(?:library|moesis)\//, '')}, which is no longer there. It is left out.`);
      for (const item of chosen.filter(item => item.where !== 'moesis' && (item.read.scripts.length || item.read.fields['allowed-tools']) && !trusted(item.read.sha256)))
        notes.push(`${profile.label} is given ${item.read.name}, which is left out until you trust its current content.`);
      for (let left = 0; left < chosen.length; left++)
        for (let right = left + 1; right < chosen.length; right++) {
          const [one, two] = [words(chosen[left]!.read.description), words(chosen[right]!.read.description)];
          const shared = [...one].filter(word => two.has(word)).length;
          if (shared && shared / new Set([...one, ...two]).size >= 0.5)
            notes.push(`${profile.label} is given ${chosen[left]!.read.name} and ${chosen[right]!.read.name}, which describe much the same work. The model may follow either.`);
        }
    }
    return notes;
  }

  async function find(id: string): Promise<Located> {
    const found = (await locate()).find(item => item.id === id);
    if (!found)
      throw new Error('That skill is no longer there. Look again.');
    return found;
  }

  function checkName(name: string): void {
    if (!namePattern.test(name) || name.length > 64)
      throw new Error('Name a skill with up to 64 lowercase letters, digits and single hyphens, such as review-migrations.');
  }

  async function intoLibrary(from: string, name: string, origin: string): Promise<string> {
    checkName(name);
    await copySkill(from, join(libraryFolder, name)).catch((failure: NodeJS.ErrnoException) => {
      throw failure.code === 'EEXIST' ? new Error(`Your library has a skill named ${name} already. Nothing was changed.`) : failure;
    });
    await keep(libraryKey, name, { origin });
    changed.fire();
    return `${name} is in your library.`;
  }

  async function handle(request: SkillsRequest, grants: SkillsView['grants']): Promise<string | undefined> {
    switch (request.type) {
      case 'skillsRefresh':
        changed.fire();
        return undefined;
      case 'skillCreate': {
        const name = request.name.trim();
        checkName(name);
        const description = request.description.replace(/\s+/g, ' ').trim();
        if (!description)
          throw new Error('Describe when an agent should use this skill.');
        const folder = join(libraryFolder, name);
        await mkdir(libraryFolder, { recursive: true });
        await mkdir(folder).catch((failure: NodeJS.ErrnoException) => {
          throw failure.code === 'EEXIST' ? new Error(`Your library has a skill named ${name} already. Nothing was changed.`) : failure;
        });
        await writeFile(join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${request.instructions.trim()}\n`, { encoding: 'utf8', flag: 'wx' });
        await keep(libraryKey, name, { origin: 'Created here' });
        changed.fire();
        return `${name} is in your library. Open it to write more, or give it to a profile under Providers.`;
      }
      case 'skillImport': {
        const chosen = await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: true, canSelectMany: false, openLabel: 'Import skill', title: 'Choose a skill folder, or its SKILL.md' });
        if (!chosen?.[0])
          return undefined;
        const folder = /[\\/]SKILL\.md$/i.test(chosen[0].fsPath) ? join(chosen[0].fsPath, '..') : chosen[0].fsPath;
        const read = await readSkill(folder);
        if (!read)
          throw new Error('That folder has no SKILL.md, so it is not a skill.');
        return intoLibrary(folder, read.fields.name ?? read.name, `Imported from ${shown(folder)}`);
      }
      case 'skillAdopt': {
        const found = await find(request.skill);
        if (found.where === 'library')
          throw new Error('That skill is in your library already.');
        return intoLibrary(found.folder, found.read.fields.name ?? found.read.name, found.where === 'moesis' ? 'Copied from the Moesis engineering skills' : `Added from ${shown(found.folder)}`);
      }
      case 'skillExport': {
        const found = await find(request.skill);
        const chosen = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: false, openLabel: 'Export here', title: `Export ${found.read.name}` });
        if (!chosen?.[0])
          return undefined;
        const target = join(chosen[0].fsPath, found.read.name);
        await copySkill(found.folder, target).catch((failure: NodeJS.ErrnoException) => {
          throw failure.code === 'EEXIST' ? new Error(`${shown(target)} exists already. Nothing was changed.`) : failure;
        });
        return `${found.read.name} was exported to ${shown(target)}. It is a plain folder; it stays yours wherever it goes.`;
      }
      case 'skillOpen': {
        const found = await find(request.skill);
        await vscode.window.showTextDocument(vscode.Uri.file(join(found.folder, 'SKILL.md')), { preview: false, viewColumn: vscode.ViewColumn.Beside });
        return found.where === 'moesis' ? 'This skill comes with Moesis. Add it to your library to change your own copy.' : undefined;
      }
      case 'skillTrust':
      case 'skillDistrust': {
        const found = await find(request.skill);
        await keep(trustKey, found.read.sha256, request.type === 'skillTrust' ? true : undefined);
        changed.fire();
        return request.type === 'skillTrust'
          ? `${found.read.name} is trusted as it is now. Moesis still never runs its scripts, and any change to it asks for trust again.`
          : `${found.read.name} is no longer trusted. Moesis neither supplies nor sends it.`;
      }
      case 'skillRemove': {
        const found = await find(request.skill);
        if (found.where !== 'library')
          throw new Error('Moesis removes only skills of your library. A skill an agent reads stays where it is.');
        const name = found.folder.split(/[\\/]/).at(-1)!;
        await rm(found.folder, { recursive: true, force: true });
        await rm(join(versionsFolder, name), { recursive: true, force: true });
        await keep(libraryKey, name, undefined);
        await keep(versionsKey, name, undefined);
        changed.fire();
        return `${name} was removed from your library. Copies already sent to agents stay where they are.`;
      }
      case 'skillSend': {
        const found = await find(request.skill);
        if (found.where === 'agent')
          throw new Error('Add this skill to your library first, so Moesis knows which copy is the source.');
        if (found.read.problems.some(problem => problem.startsWith('Its name')))
          throw new Error(`Fix the name of ${found.read.name} first, so agents can find it.`);
        if ((found.read.scripts.length || found.read.fields['allowed-tools']) && found.where !== 'moesis' && !trusted(found.read.sha256))
          throw new Error(`Trust ${found.read.name} first: it holds scripts or asks for tools, and an agent may run them.`);
        const outcomes: string[] = [];
        for (const target of [...new Set(request.targets)]) {
          const folder = join(targetFolder(target), found.read.name);
          const there = await readSkill(folder);
          if (there) {
            outcomes.push(there.sha256 === found.read.sha256 ? `${shown(folder)} has it already` : `${shown(folder)} holds a different skill with this name, which was not changed`);
            continue;
          }
          await copySkill(found.folder, folder);
          await keep(copiesKey, folder, { of: found.id, sha256: found.read.sha256, source: found.read.sha256 });
          outcomes.push(`sent to ${shown(folder)}`);
        }
        changed.fire();
        return `${found.read.name}: ${outcomes.join('; ')}.`;
      }
      case 'skillReplaceCopy': {
        if (!grants.outdated)
          throw new Error('Your plan does not include updating outdated skills.');
        const found = await find(request.skill);
        const copy = stored<{ of: string; sha256: string; source: string }>(copiesKey)[found.folder];
        if (found.where !== 'agent' || !copy)
          throw new Error('Moesis updates only copies it made.');
        if (copy.sha256 !== found.read.sha256)
          throw new Error(`${shown(found.folder)} was changed after Moesis copied it, so Moesis leaves it alone.`);
        const source = await find(copy.of);
        await rm(found.folder, { recursive: true, force: true });
        await copySkill(source.folder, found.folder);
        await keep(copiesKey, found.folder, { of: copy.of, sha256: source.read.sha256, source: source.read.sha256 });
        changed.fire();
        return `${shown(found.folder)} now matches ${source.read.name} as it is in ${source.where === 'moesis' ? 'Moesis' : 'your library'}.`;
      }
      case 'skillRestore': {
        if (!grants.history)
          throw new Error('Your plan does not include skill versions.');
        const found = await find(request.skill);
        const name = found.folder.split(/[\\/]/).at(-1)!;
        const version = (stored<{ sha256: string; at: string }[]>(versionsKey)[name] ?? []).find(item => item.sha256.startsWith(request.version));
        if (found.where !== 'library' || !version)
          throw new Error('That version is no longer kept.');
        await remember(name, found.read);
        const staging = `${found.folder}.restoring`;
        await rm(staging, { recursive: true, force: true });
        await copySkill(join(versionsFolder, name, version.sha256.slice(0, 16)), staging);
        // The earlier version is complete beside the skill before the skill is replaced, and the swap is one rename.
        await rm(found.folder, { recursive: true, force: true });
        await rename(staging, found.folder);
        changed.fire();
        return `${name} is back as it was on ${new Date(version.at).toLocaleString('en-US')}. The version it replaced is kept too.`;
      }
    }
  }

  return {
    changed: changed.event,
    view,
    handle,
    /** The skills a profile receives. */
    assigned: (profile: string): readonly string[] => stored<string[]>(assignedKey)[profile] ?? [],
    assign: (profile: string, skills: readonly string[]) => keep(assignedKey, profile, skills.length ? [...new Set(skills)] : undefined).then(() => changed.fire()),
    /** Skills that can be given to a profile: Moesis's own and those of the library. */
    async choices(): Promise<{ id: string; name: string; description: string; usable: boolean }[]> {
      return (await locate(false)).map(item => ({
        id: item.id, name: item.read.name, description: item.read.description, usable: item.where === 'moesis' || !(item.read.scripts.length || item.read.fields['allowed-tools']) || trusted(item.read.sha256)
      }));
    },
    /**
     * The instructions of the skills given to a profile, as a direct model receives them. A skill whose content is not
     * trusted is left out, and so are its scripts and files: only SKILL.md is sent, and the profile's permissions stay as
     * they are.
     */
    async instructions(profile: string): Promise<string | undefined> {
      const ids = stored<string[]>(assignedKey)[profile] ?? [];
      if (!ids.length)
        return undefined;
      const found = (await locate(false)).filter(item => ids.includes(item.id) && (item.where === 'moesis' || !(item.read.scripts.length || item.read.fields['allowed-tools']) || trusted(item.read.sha256)));
      let room = maximumSupplied;
      const parts: string[] = [];
      for (const item of found) {
        const body = item.read.body.trim();
        const text = `## Skill: ${item.read.name}\nUse it when: ${item.read.description}\n\n${body.length > maximumEach ? `${body.slice(0, maximumEach)}\n[The rest of this skill was left out.]` : body}`;
        if (text.length > room)
          break;
        parts.push(text);
        room -= text.length;
      }
      return parts.length
        ? `The developer gave you these skills. Follow one when a request fits what it is for. Its scripts and other files are not available to you here, so never say you ran or read them.\n\n${parts.join('\n\n')}`
        : undefined;
    }
  };
}

export type EngineeringSkills = ReturnType<typeof engineeringSkills>;

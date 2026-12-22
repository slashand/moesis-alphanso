import { posix } from 'node:path';
import type { ProjectIndex } from './project-intelligence.js';

/** One package a saved manifest declares, with the packages it asks for. */
export type PackageManifest = Readonly<{
  path: string;
  ecosystem: 'cargo' | 'go' | 'npm' | 'python';
  name: string;
  version?: string;
  dependencies: Readonly<Record<string, string>>;
}>;

/** How a declared version requirement compares with the version another project declares now. */
export type VersionAgreement = 'linked' | 'no' | 'unknown' | 'yes';

const maximumManifests = 200;
const maximumDependencies = 2000;
const npmGroups = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

function npmManifest(path: string, text: string): PackageManifest | undefined {
  const manifest: unknown = JSON.parse(text);
  if (!manifest || typeof manifest !== 'object')
    return undefined;
  const entry = manifest as Record<string, unknown>;
  const dependencies: Record<string, string> = {};
  for (const group of npmGroups)
    for (const [name, range] of Object.entries((entry[group] ?? {}) as Record<string, unknown>))
      if (typeof range === 'string')
        dependencies[name] ??= range;
  return { path, ecosystem: 'npm', name: typeof entry.name === 'string' ? entry.name : '', ...(typeof entry.version === 'string' ? { version: entry.version } : {}), dependencies };
}

/** The `[section]` tables of a TOML manifest with their plain `key = value` lines. Multi-line values are not followed. */
function tomlTables(text: string): Map<string, Map<string, string>> {
  const tables = new Map<string, Map<string, string>>();
  let table = new Map<string, string>();
  tables.set('', table);
  for (const line of text.split('\n')) {
    const heading = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/.exec(line);
    if (heading) {
      table = tables.get(heading[1].trim()) ?? new Map<string, string>();
      tables.set(heading[1].trim(), table);
      continue;
    }
    const pair = /^\s*"?([\w.-]+)"?\s*=\s*(.+?)\s*$/.exec(line);
    if (pair)
      table.set(pair[1], pair[2]);
  }
  return tables;
}

const quoted = (value: string | undefined) => value && /^["']([^"']*)["']/.exec(value)?.[1];

function cargoManifest(path: string, text: string): PackageManifest | undefined {
  const tables = tomlTables(text);
  const dependencies: Record<string, string> = {};
  for (const group of ['dependencies', 'dev-dependencies', 'build-dependencies'])
    for (const [name, value] of tables.get(group) ?? [])
      dependencies[name] ??= quoted(value) ?? (/\bpath\s*=\s*"([^"]+)"/.test(value) ? 'path:' + /\bpath\s*=\s*"([^"]+)"/.exec(value)![1] : /\bversion\s*=\s*"([^"]+)"/.exec(value)?.[1] ?? '');
  return { path, ecosystem: 'cargo', name: quoted(tables.get('package')?.get('name')) ?? '', version: quoted(tables.get('package')?.get('version')), dependencies };
}

function goManifest(path: string, text: string): PackageManifest | undefined {
  const dependencies: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const required = /^\s*(?:require\s+)?([\w.-]+\.[a-z]+\/[\w./-]+)\s+(v[\w.+-]+)/.exec(line);
    if (required)
      dependencies[required[1]] = required[2];
  }
  return { path, ecosystem: 'go', name: /^\s*module\s+(\S+)/m.exec(text)?.[1] ?? '', dependencies };
}

function pythonManifest(path: string, text: string): PackageManifest | undefined {
  const project = tomlTables(text).get('project');
  const dependencies: Record<string, string> = {};
  const listed = /^\s*dependencies\s*=\s*\[([\s\S]*?)\]/m.exec(text)?.[1] ?? '';
  for (const [, requirement] of listed.matchAll(/["']([^"']+)["']/g)) {
    const parts = /^([\w.-]+)(?:\[[^\]]*\])?\s*(.*)$/.exec(requirement.trim());
    if (parts)
      dependencies[parts[1].toLowerCase().replace(/[-_.]+/g, '-')] = parts[2] || '*';
  }
  return { path, ecosystem: 'python', name: (quoted(project?.get('name')) ?? '').toLowerCase().replace(/[-_.]+/g, '-'), version: quoted(project?.get('version')), dependencies };
}

/** Read the package manifests of a saved project. An unreadable manifest contributes nothing; nothing is installed or resolved. */
export function packageManifests(index: ProjectIndex): PackageManifest[] {
  const readers: Record<string, (path: string, text: string) => PackageManifest | undefined> = {
    'package.json': npmManifest, 'Cargo.toml': cargoManifest, 'go.mod': goManifest, 'pyproject.toml': pythonManifest
  };
  const manifests: PackageManifest[] = [];
  let dependencies = 0;
  for (const path of [...index.sources.keys()].sort()) {
    const read = readers[posix.basename(path)];
    if (!read || manifests.length === maximumManifests)
      continue;
    try {
      const manifest = read(path, index.sources.get(path)!.text);
      dependencies += Object.keys(manifest?.dependencies ?? {}).length;
      if (manifest && dependencies <= maximumDependencies)
        manifests.push(manifest);
    } catch {
      // A manifest that cannot be parsed declares nothing that can be relied on.
    }
  }
  return manifests;
}

/** Compare a declared requirement with a version. Only plain versions and the `^`, `~` and `>=` forms are judged; anything else is unknown. */
export function versionAgreement(requirement: string, version: string | undefined): VersionAgreement {
  const wanted = requirement.trim();
  if (/^(?:workspace|file|link|path|portal):/.test(wanted))
    return 'linked';
  const numbers = (value: string) => /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(value.trim())?.slice(1).map(part => part === undefined ? undefined : Number(part));
  const actual = version === undefined ? undefined : numbers(version);
  if (!actual)
    return 'unknown';
  if (wanted === '*' || wanted === '')
    return 'yes';
  const parts = /^(\^|~|>=|==|=)?\s*(\S.*)$/.exec(wanted);
  const base = parts && numbers(parts[2]);
  if (!parts || !base)
    return 'unknown';
  const have = [actual[0]!, actual[1] ?? 0, actual[2] ?? 0], need = [base[0]!, base[1] ?? 0, base[2] ?? 0];
  const atLeast = have[0] > need[0] || have[0] === need[0] && (have[1] > need[1] || have[1] === need[1] && have[2] >= need[2]);
  switch (parts[1]) {
    case '>=':
      return atLeast ? 'yes' : 'no';
    case '^': {
      const fixed = need[0] ? 1 : need[1] || base[1] === undefined ? 2 : 3;
      return atLeast && have.slice(0, fixed).every((part, position) => part === need[position]) ? 'yes' : 'no';
    }
    case '~':
      return atLeast && have[0] === need[0] && (base[1] === undefined || have[1] === need[1]) ? 'yes' : 'no';
    default:
      return base.every((part, position) => part === undefined || part === have[position]) ? 'yes' : 'no';
  }
}

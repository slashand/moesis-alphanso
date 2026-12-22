import type { VerificationInput } from './verification-input.js';

interface WorkspacePackage {
  readonly dependencies: readonly string[];
  readonly name: string;
  readonly path: string;
  readonly version: string;
}

/** Exact local package links derived from a committed npm workspace and its v3 lockfile. */
export interface VerificationWorkspace {
  readonly lockfileSha256: string;
  readonly packages: readonly WorkspacePackage[];
}

const decoder = new TextDecoder('utf-8', { fatal: true });
const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$(?![\s\S])/;
const pathPattern = /^[A-Za-z0-9@._-]+(?:\/[A-Za-z0-9@._-]+)*$(?![\s\S])/;
const versionPattern = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[a-zA-Z0-9.-]+)?$(?![\s\S])/;
const prohibitedFields = ['bundleDependencies', 'bundledDependencies', 'cpu', 'libc', 'optionalDependencies', 'os', 'overrides', 'peerDependencies'];
const lifecycleScripts = ['install', 'postinstall', 'postprepare', 'preinstall', 'prepare', 'preprepare', 'prepublish'];

function dependencies(manifest: Record<string, unknown>, locked: Record<string, unknown>, label: string): Map<string, string> {
  if (prohibitedFields.some(field => Object.hasOwn(manifest, field) || Object.hasOwn(locked, field))) {
    throw new Error(`${label} declares a package installation feature outside local workspace verification.`);
  }
  if (manifest.scripts !== undefined && lifecycleScripts.some(script => Object.hasOwn(record(manifest.scripts, label), script)) || locked.hasInstallScript) {
    throw new Error(`${label} needs package lifecycle handling outside this registered layout.`);
  }
  const result = new Map<string, string>();
  for (const group of ['dependencies', 'devDependencies']) {
    const values = manifest[group] === undefined ? {} : record(manifest[group], label);
    const entries = locked[group] === undefined ? {} : record(locked[group], label);
    if (Object.keys(values).length !== Object.keys(entries).length) {
      throw new Error(`${label} dependency declarations differ from the committed npm lockfile.`);
    }
    for (const [name, version] of Object.entries(values)) {
      if (!validName(name) || typeof version !== 'string' || !versionPattern.test(version) || entries[name] !== version ||
        (result.has(name) && result.get(name) !== version)) {
        throw new Error(`${label} needs matching, exact local workspace dependency versions.`);
      }
      result.set(name, version);
    }
  }
  return result;
}

function readJson(input: VerificationInput | undefined, label: string): Record<string, unknown> {
  if (!input || input.bytes.length > 512 * 1024) {
    throw new Error(`Provide a bounded, committed ${label}.`);
  }
  try {
    return record(JSON.parse(decoder.decode(input.bytes)), label);
  } catch {
    throw new Error(`The committed ${label} must be a JSON object.`);
  }
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object.`);
  }
  return value as Record<string, unknown>;
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 100 && packageName.test(value) &&
    !/(?:^|\/)(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/.test(value) && !value.endsWith('.');
}

function workspacePaths(specifiers: unknown, locked: unknown, paths: readonly string[]): string[] {
  if (!Array.isArray(specifiers) || !specifiers.length || specifiers.length > 24 || JSON.stringify(specifiers) !== JSON.stringify(locked)) {
    throw new Error('Declare matching npm workspaces in the root manifest and lockfile.');
  }
  const selected = new Set<string>();
  for (const value of specifiers) {
    if (typeof value !== 'string') {
      throw new Error('Specify literal workspace directories or a final /* segment.');
    }
    const wildcard = value.endsWith('/*');
    const prefix = wildcard ? value.slice(0, -2) : value;
    if (prefix.length > 280 || !pathPattern.test(prefix) || prefix.split('/').some(part => part === '.' || part === '..')) {
      throw new Error('Specify literal workspace directories or a final /* segment.');
    }
    const matches = paths.filter(path => wildcard ? path.startsWith(`${prefix}/`) && !path.slice(prefix.length + 1).includes('/') : path === prefix);
    if (!matches.length) {
      throw new Error(`No committed workspace manifest matches ${value}.`);
    }
    for (const path of matches) {
      selected.add(path);
    }
  }
  const result = [...selected].sort();
  if (result.length > 24 || result.some(path => result.some(other => other.startsWith(`${path}/`)))) {
    throw new Error('Select at most 24 non-nested local workspaces.');
  }
  return result;
}

/** Validate a complete local-only npm lock before constructing any package links or running a compiler. */
export function verificationWorkspaces(inputs: readonly VerificationInput[]): VerificationWorkspace {
  const files = new Map(inputs.map(file => [file.path, file]));
  const manifest = readJson(files.get('project/package.json'), 'package.json');
  const lockfile = files.get('project/package-lock.json');
  const lock = readJson(lockfile, 'package-lock.json');
  if (lock.lockfileVersion !== 3 || lock.name !== manifest.name || lock.version !== manifest.version) {
    throw new Error('Provide a matching npm v3 workspace lockfile.');
  }
  const packages = record(lock.packages, 'npm lock package inventory');
  const lockedRoot = record(packages[''], 'npm lock root');
  if (lockedRoot.name !== manifest.name || lockedRoot.version !== manifest.version) {
    throw new Error('The npm lock root differs from the committed package manifest.');
  }
  const directories = inputs.filter(input => /^project\/.+\/package\.json$/.test(input.path)).map(input => input.path.slice(8, -13));
  const paths = workspacePaths(manifest.workspaces, lockedRoot.workspaces, directories);
  const remaining = new Set(Object.keys(packages));
  const requested = new Map([['Workspace root', dependencies(manifest, lockedRoot, 'Workspace root')]]);
  const versions = new Map<string, string>();
  remaining.delete('');
  const local = paths.map(path => {
    const packageJson = readJson(files.get(`project/${path}/package.json`), `${path}/package.json`);
    const locked = record(packages[path], `npm lock workspace ${path}`);
    const { name, version } = packageJson;
    if (!validName(name) || typeof version !== 'string' || !versionPattern.test(version) || versions.has(name) ||
      locked.version !== version || (locked.name ?? path.split('/').at(-1)) !== name || packageJson.workspaces !== undefined || locked.resolved !== undefined || locked.link) {
      throw new Error(`The local package declaration and npm workspace record differ at ${path}.`);
    }
    const linkPath = `node_modules/${name}`;
    const link = record(packages[linkPath], `npm lock link for ${name}`);
    if (link.link !== true || link.resolved !== path || Object.keys(link).length !== 2) {
      throw new Error(`The npm lock must link ${name} to its exact committed local workspace.`);
    }
    remaining.delete(path);
    remaining.delete(linkPath);
    versions.set(name, version);
    const declared = dependencies(packageJson, locked, name);
    requested.set(name, declared);
    return { name, path, version, dependencies: [...declared.keys()].sort() };
  });
  for (const [label, declared] of requested) {
    for (const [name, expectedVersion] of declared) {
      if (versions.get(name) !== expectedVersion) {
        throw new Error(`${label} requires ${name}@${expectedVersion}, which is outside the locked local workspace.`);
      }
    }
  }
  if (remaining.size) {
    throw new Error('The npm lockfile includes packages outside the registered local workspace layout.');
  }
  return { lockfileSha256: lockfile!.sha256, packages: local };
}

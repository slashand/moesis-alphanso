import { posix } from 'node:path';
import { packageManifests } from './package-manifests.js';
import type { ProjectIndex } from './project-intelligence.js';
import { projectArea } from './project-map.js';

/** Who a project says is responsible for a path. `source` is the file and line, or the developer's own entry. */
export type PathOwner = Readonly<{
  owners: readonly string[];
  source: string;
  line?: number
}>;

/** A team that the developer named for a folder. It comes before the project's own owners file. */
export type OwnerRule = Readonly<{
  folder: string;
  team: string
}>;

type OwnerPattern = PathOwner & {
  expression: RegExp
};

/** Where code hosts look for an owners file, in their order. The first one that exists counts. */
const ownerFiles = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS', '.gitlab/CODEOWNERS'];

function patternExpression(pattern: string): RegExp | undefined {
  if (pattern.length > 300 || pattern.startsWith('!') || pattern.includes('['))
    return undefined;
  const anchored = pattern.startsWith('/') || pattern.slice(0, -1).includes('/');
  const folder = pattern.endsWith('/');
  const body = pattern.replace(/^\/|\/$/g, '');
  const expression = body.split(/(\*\*\/|\*\*|\*|\?)/).map(part => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[part] ?? part.replace(/[.+^${}()|[\]\\]/g, '\\$&')).join('');
  // `docs/*` names the files of one folder only, and `docs/` everything below it.
  return new RegExp(`${anchored ? '^' : '^(?:.*/)?'}${expression}${folder ? '/.*' : /\/\*$/.test(pattern) ? '' : '(?:/.*)?'}$`);
}

/** Reads the owners file of a project. A line with a form that cannot be judged is left out and counted. */
export function projectOwners(index: ProjectIndex, rules: readonly OwnerRule[] = []): Readonly<{
  file?: string;
  of(path: string): PathOwner | undefined;
  unread: number
}> {
  const file = ownerFiles.find(path => index.sources.has(path));
  const patterns: OwnerPattern[] = [];
  let unread = 0;
  for (const [position, text] of (file ? index.sources.get(file)!.text.split('\n') : []).entries()) {
    const line = text.replace(/(?:^|\s)#.*$/, '').trim();
    // A section heading of a GitLab file names no path.
    if (!line || /^\^?\[/.test(line))
      continue;
    const [pattern, ...owners] = line.split(/\s+/);
    const expression = patternExpression(pattern);
    if (expression)
      patterns.push({ expression, owners: owners.filter(owner => owner.includes('@')).slice(0, 10), source: file!, line: position + 1 });
    else
      unread++;
  }
  const declared = [...rules].sort((left, right) => right.folder.length - left.folder.length);
  const known = new Map<string, PathOwner | undefined>();
  return {
    file, unread,
    of(path) {
      if (!known.has(path)) {
        const own = declared.find(rule => !rule.folder || path === rule.folder || path.startsWith(rule.folder + '/'));
        const match = own ? { owners: [own.team], source: 'Your teams' } : patterns.filter(item => item.expression.test(path)).at(-1);
        known.set(path, match?.owners.length ? { owners: match.owners, source: match.source, ...('line' in match ? { line: match.line } : {}) } : undefined);
      }
      return known.get(path);
    }
  };
}

/**
 * The part of a project to which a path belongs: the nearest folder with its own package manifest, otherwise the area.
 * A project that is one package is told apart by its folders, because "the project" would say nothing.
 */
export function projectComponents(index: ProjectIndex): (path: string) => string {
  const folders = packageManifests(index).map(manifest => posix.dirname(manifest.path)).filter(folder => folder !== '.').sort((left, right) => right.length - left.length);
  return path => {
    const owner = folders.find(folder => path.startsWith(folder + '/'));
    if (owner)
      return owner;
    if (folders.length)
      return projectArea(path);
    const parts = path.split('/').slice(0, -1);
    return parts.slice(0, /^(?:src|lib|app|source|packages|internal|pkg)$/i.test(parts[0] ?? '') ? 2 : 1).join('/') || '(root files)';
  };
}

/** Whether a component is something a person runs, such as an app or a service, by the folder that holds it. */
export const applicationComponent = (component: string): boolean => /(?:^|\/)(?:apps?|applications?|services?|clients?|sites?|cmd|bin|desktop|mobile|web)(?:\/[^/]+)?$/i.test(component);

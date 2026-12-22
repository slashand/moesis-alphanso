import { projectComponents, projectOwners } from './ownership.js';
import type { OwnerRule } from './ownership.js';
import { projectTestPath } from './project-intelligence.js';
import type { ProjectIndex } from './project-intelligence.js';

/** One source file with the structural reasons to look at it before others. None of them is the chance of a defect. */
export type ReviewPriority = Readonly<{
  path: string;
  area: string;
  owners: readonly string[];
  lines: number;
  /** Words that start a branch or a loop, comments included. */
  branches: number;
  /** Files that refer to this one. */
  users: number;
  /** Test files that refer to it directly. */
  tests: number;
  /** Commits of the recent history that touched it. Absent when no history was read. */
  changes?: number;
  /** Orders the list and means nothing on its own. */
  priority: number;
  /** No saved file refers to it or names it, and its name is not that of an entry point. */
  unreferenced: boolean;
  next: string
}>;

const sourceFile = /\.(?:[jt]sx?|[cm][jt]s|rs|py|go|java|cs|kt|rb|c|cc|cpp|h|hpp|php|swift|svelte|vue)$/i;
const branchWords = /\b(?:if|elif|unless|case|when|catch|except|for|while|loop|match|switch)\b/g;
/** Names that a runtime, a framework or a person starts, so no reference to them is expected. */
const startingPoint = /(?:^|\/)(?:index|main|mod|lib|server|cli|app|extension|setup|conftest|manage|build)\.[^/.]+$|(?:^|\/)\+[^/]+$|(?:^|\/)(?:bin|cmd|scripts|migrations|pages|routes)\/|\.(?:config|d)\.[^/]+$/i;
const manyBranches = 25;
const fileNames = /(?<![\w-])[\w-][\w.-]*\.[A-Za-z]\w{0,5}\b/g;

const stemOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');

/** The names of files that stand in the text of another file, as a page, a build script or a manifest names them. */
function namedElsewhere(index: ProjectIndex, paths: readonly string[]): Set<string> {
  const wanted = new Map(paths.map(path => [stemOf(path), path]));
  const named = new Set<string>();
  for (const { path, text } of wanted.size ? index.sources.values() : [])
    for (const [name] of text.matchAll(fileNames)) {
      const stem = stemOf(name);
      if (wanted.has(stem) && wanted.get(stem) !== path)
        named.add(stem);
    }
  return named;
}

function advice({ branches, tests, unreferenced }: Pick<ReviewPriority, 'branches' | 'tests' | 'unreferenced'>): string {
  if (unreferenced)
    return 'Check exports, configuration and loading by name before you remove it.';
  if (!tests)
    return 'No test refers to it directly. Find the test of something that uses it before you change behavior.';
  if (branches > manyBranches)
    return 'Separate the decisions and compare behavior at the boundary.';
  return 'Read it together with the tests that refer to it.';
}

/**
 * Source files in the order in which a review gains most: large, often changed, full of branches and used by many others.
 * `changes` holds how many recent commits touched each file.
 */
export function reviewPriorities(index: ProjectIndex, changes?: ReadonlyMap<string, number>, rules: readonly OwnerRule[] = []): ReviewPriority[] {
  const areaOf = projectComponents(index);
  const owners = projectOwners(index, rules);
  const files = [...index.sources.values()].filter(({ path }) => sourceFile.test(path) && !projectTestPath(path));
  const alone = files.filter(({ path }) => !index.incoming.get(path)?.length && !startingPoint.test(path)).map(({ path }) => path);
  const named = namedElsewhere(index, alone);
  const candidates = new Set(alone.filter(path => !named.has(stemOf(path))));
  return files.map(({ path, text }): ReviewPriority => {
    const lines = text ? text.split('\n').length : 0;
    const branches = text.match(branchWords)?.length ?? 0;
    const referring = [...new Set((index.incoming.get(path) ?? []).map(edge => edge.source))];
    const tests = referring.filter(projectTestPath).length;
    const touched = changes ? changes.get(path) ?? 0 : undefined;
    const unreferenced = candidates.has(path);
    const weight = Math.log2(lines + 1) * (1 + Math.log2(1 + (touched ?? 0))) * (1 + Math.log2(1 + branches)) * (1 + Math.log2(1 + referring.length) / 4);
    return {
      path, area: areaOf(path), owners: owners.of(path)?.owners.slice(0, 5) ?? [], lines, branches, users: referring.length, tests, ...(touched === undefined ? {} : { changes: touched }), priority: Math.round(weight * 100) / 100, unreferenced,
      next: advice({ branches, tests, unreferenced })
    };
  }).sort((left, right) => right.priority - left.priority || left.path.localeCompare(right.path));
}

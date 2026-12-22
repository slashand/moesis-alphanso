import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { applicationComponent, projectComponents, projectTestPath } from '@moesis/alphanso/project-workspace';
import type { ProjectIndex } from '@moesis/alphanso/project-workspace';
import type { Pictures } from './project-pictures.js';
import { projectHistory } from '@moesis/workspace/project-history';
import type { ProjectHistory } from '@moesis/workspace/project-history';
import type { WorkspaceProject } from './project-session-service.js';

const maximumFiles = 5000;
const maximumLinks = 40_000;
const maximumPairs = 400;
const readAgainMs = 60_000;

/** One file as the project pictures draw it. Times are seconds, and 0 stands for no commit in the history that was read. */
export type AtlasFile = {
  path: string;
  /** The start of the hash of its text, so a change of equal size is noticed too. */
  fingerprint: string;
  area: string;
  application: boolean;
  language: string;
  lines: number;
  symbols: number;
  commits: number;
  first: number;
  last: number;
  test: boolean
};

/** What every picture of a project is drawn from: its saved files, the references between them and its own history. */
export type ProjectAtlas = {
  identity: string;
  /** Files that were left out because the project is larger than the pictures can show. */
  omitted: number;
  partial: boolean;
  history: boolean;
  files: readonly AtlasFile[];
  /** Each reference as [from, to, line, kind], with files by their position. */
  links: readonly (readonly [number, number, number, string])[];
  pairs: readonly {
    a: number;
    b: number;
    count: number;
    share: number
  }[];
  commits: readonly {
    at: number;
    files: readonly number[]
  }[]
};

const histories = new Map<string, {
  index: string;
  read: number;
  history: Promise<ProjectHistory | undefined>
}>();

/** The history of a project, read again at most once a minute. */
export function historyOf(project: WorkspaceProject, index: ProjectIndex): Promise<ProjectHistory | undefined> {
  const known = histories.get(project.identity);
  if (known && known.index === index.identity && Date.now() - known.read < readAgainMs)
    return known.history;
  const history = projectHistory(project.root, index).catch(() => undefined);
  histories.set(project.identity, { index: index.identity, read: Date.now(), history });
  return history;
}

/** Collects the facts behind the project pictures from the saved index and the Git history. It runs nothing of the project. */
export async function projectAtlas(project: WorkspaceProject, index: ProjectIndex, pictures: Pictures): Promise<ProjectAtlas> {
  const atlas = atlasOf(index, await historyOf(project, index));
  return { ...atlas, commits: pictures.history === 'off' ? [] : atlas.commits, pairs: pictures.pairs === 'off' ? [] : atlas.pairs };
}

/** The same facts for files that have no folder here, such as those of a public repository. */
export function atlasOf(index: ProjectIndex, history?: ProjectHistory): ProjectAtlas {
  const areaOf = projectComponents(index);
  const linked = (path: string) => (index.incoming.get(path)?.length ?? 0) + (index.outgoing.get(path)?.length ?? 0);
  const paths = [...index.sources.keys()];
  // In a project beyond the limit, the files with the most references stay in the picture.
  const shown = paths.length > maximumFiles ? paths.sort((left, right) => linked(right) - linked(left)).slice(0, maximumFiles).sort() : paths;
  const position = new Map(shown.map((path, at) => [path, at]));
  const seconds = (utc: string) => Math.floor(Date.parse(utc) / 1000);
  const first = new Map<string, number>();
  const last = new Map<string, number>();
  for (const commit of history?.commits ?? []) {
    const at = seconds(commit.utc);
    for (const path of commit.files) {
      first.set(path, Math.min(first.get(path) ?? at, at));
      last.set(path, Math.max(last.get(path) ?? at, at));
    }
  }
  const files = shown.map((path): AtlasFile => {
    const { text } = index.sources.get(path)!;
    const area = areaOf(path);
    return {
      path, fingerprint: createHash('sha256').update(text ?? '').digest('hex').slice(0, 16), area, application: applicationComponent(area), language: extname(path).slice(1).toLowerCase() || 'text', lines: text ? text.split('\n').length : 0, symbols: index.symbols.get(path)?.length ?? 0,
      commits: history?.changes.get(path) ?? 0, first: first.get(path) ?? 0, last: last.get(path) ?? 0, test: projectTestPath(path)
    };
  });
  const links = new Map<string, readonly [number, number, number, string]>();
  for (const [at, path] of shown.entries())
    for (const item of index.outgoing.get(path) ?? []) {
      const target = position.get(item.target);
      if (target !== undefined && target !== at && links.size < maximumLinks)
        links.set(`${at} ${target}`, links.get(`${at} ${target}`) ?? [at, target, item.line, item.kind]);
    }
  return {
    identity: index.identity, omitted: paths.length - shown.length, partial: index.partial, history: Boolean(history), files, links: [...links.values()],
    pairs: (history?.pairs ?? []).flatMap(({ left, right, share, together }) => {
      const a = position.get(left);
      const b = position.get(right);
      return a === undefined || b === undefined ? [] : [{ a, b, count: together, share }];
    }).slice(0, maximumPairs),
    commits: (history?.commits ?? []).map(({ files: touched, utc }) => ({ at: seconds(utc), files: touched.flatMap(path => position.get(path) ?? []) })).filter(item => item.files.length)
  };
}

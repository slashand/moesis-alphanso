import { readFile, stat, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import {
  compareTimings, contractChanges, contractLinks, digestOutput, omittedOutput, placeTimings, projectKnowledge, projectOwners, projectTestPath, projectWikiDocument, reviewPriorities, serviceContracts
} from '@moesis/alphanso/project-workspace';
import type { OutputDigest, ProjectIndex, ProjectWikiFacts } from '@moesis/alphanso/project-workspace';
import { projectHistory } from './project-history.js';
import type { ProjectHistory } from './project-history.js';
import { scanProject } from './project-source.js';

/** What a command prints and how it ends. */
export type Inspection = Readonly<{
  text: string;
  exitCode: number
}>;

/** What a review service needs to know about one commit: who looks after each file, and what reaches it. */
export type CommitFacts = Readonly<{
  commit: string;
  identity: string;
  partial: boolean;
  files: Readonly<Record<string, {
    owners: readonly string[];
    tests: readonly string[];
    consumers: readonly string[]
  }>>;
  /** Outside packages that a file names, with the manifest that would declare them. */
  imports: readonly {
    name: string;
    path: string;
    manifest?: string
  }[]
}>;

const maximumLog = 64 * 1024 * 1024;
const maximumDocument = 8 * 1024 * 1024;
const packageNames = /(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(?\s*)['"]((?:@[\w.-]+\/)?[\w-][\w.-]*)(?:\/[^'"]*)?['"]/g;

/** The commands that look at saved files and records of measurements, apart from the tools that agents use. */
export const inspections: ReadonlySet<string> = new Set(['compare', 'contracts', 'digest', 'facts', 'guard', 'recover', 'timings', 'wiki']);

async function document(path: string, limit = maximumDocument): Promise<string> {
  if ((await stat(path)).size > limit)
    throw new Error(`${basename(path)} is too large to read.`);
  return readFile(path, 'utf8');
}

const json = async <Value>(path: string): Promise<Value> => JSON.parse(await document(path)) as Value;
const printed = (value: unknown, exitCode = 0): Inspection => ({ text: JSON.stringify(value, null, 2), exitCode });

/** Everything the project document is written from, for files that have no folder here or a history that was read already. */
export function wikiFacts(index: ProjectIndex, project: string, history?: ProjectHistory): ProjectWikiFacts {
  return {
    project, version: index.identity, partial: index.partial, files: index.sources.size, references: index.relationships, ...(history ? { commits: history.commits.length } : {}),
    areas: projectKnowledge(index).areas(), priorities: reviewPriorities(index, history?.changes), contracts: serviceContracts(index)
  };
}

/** Everything the project document is written from, for one saved state of a folder. */
export async function projectWikiFacts(root: string, index: ProjectIndex, project = basename(root)): Promise<ProjectWikiFacts> {
  return wikiFacts(index, project, await projectHistory(root, index).catch(() => undefined));
}

/** The facts of one commit. The caller says which commit the folder holds, and answers for that. */
export function commitFacts(index: ProjectIndex, commit: string): CommitFacts {
  const owners = projectOwners(index);
  const manifests = [...index.paths].filter(path => /(?:^|\/)package\.json$/.test(path)).sort((left, right) => right.length - left.length);
  const imports = new Map<string, CommitFacts['imports'][number]>();
  const files = [...index.sources.values()].map(({ path, text }) => {
    if (/\.[cm]?[jt]sx?$/i.test(path))
      for (const [, name] of text.matchAll(packageNames))
        imports.set(`${path} ${name}`, { name, path, manifest: manifests.find(item => item === 'package.json' || path.startsWith(item.slice(0, -'package.json'.length))) });
    const consumers = [...new Set((index.incoming.get(path) ?? []).map(edge => edge.source))];
    return [path, { owners: owners.of(path)?.owners ?? [], tests: consumers.filter(projectTestPath), consumers }] as const;
  });
  return { commit, identity: index.identity, partial: index.partial, files: Object.fromEntries(files), imports: [...imports.values()] };
}

/** Carries out one command. It reads what it is given, runs nothing, and writes only the new file that `out` names. */
export async function inspection(command: string, [first = '', ...rest]: readonly string[], { commit, exit, out }: Readonly<Partial<Record<'commit' | 'exit' | 'out', string>>>): Promise<Inspection> {
  const scan = async (folder: string) => (await scanProject(resolve(folder))).index;
  const need = (value: string | undefined, what: string): string => {
    if (!value)
      throw new Error(`Give ${what}.`);
    return value;
  };
  switch (command) {
    case 'wiki': {
      const text = projectWikiDocument(await projectWikiFacts(first, await scan(first)));
      if (!out)
        return { text, exitCode: 0 };
      await writeFile(resolve(out), text, { flag: 'wx' });
      return { text: '', exitCode: 0 };
    }
    case 'contracts': {
      const folders = [first, ...rest.map(item => resolve(item))];
      const projects = await Promise.all(folders.map(async id => ({ id, contracts: serviceContracts(await scan(id)) })));
      return printed(contractLinks(projects));
    }
    case 'guard': {
      const [before, after] = await Promise.all([scan(first), scan(need(rest[0], 'the folder of the later state'))]);
      const removed = contractChanges(serviceContracts(before), serviceContracts(after));
      return printed({ removed, partial: before.partial || after.partial }, removed.length ? 1 : 0);
    }
    case 'timings':
      return printed(placeTimings(await scan(first), await json(need(rest[0], 'a JSON file with the measurements'))));
    case 'compare':
      return printed(compareTimings(await json(first), await json(need(rest[0], 'a JSON file with the later durations'))));
    case 'digest': {
      const code = Number(exit);
      if (exit === undefined || !Number.isInteger(code) || code < 0 || code > 255)
        throw new Error('Give --exit with the number with which the program ended.');
      // The program's own end is kept, so this can stand between it and whoever waits for the result.
      return printed(digestOutput(await document(first, maximumLog), code), code);
    }
    case 'recover':
      return { text: omittedOutput(await document(first, maximumLog), await json<OutputDigest>(need(rest[0], 'the digest')), Number(rest[1]), Number(rest[2])), exitCode: 0 };
    case 'facts': {
      if (!/^[a-f\d]{40,64}$/.test(commit ?? ''))
        throw new Error('Give --commit with the full identity of the commit that this folder holds.');
      return printed(commitFacts(await scan(first), commit!));
    }
    default:
      throw new Error('That command is not known.');
  }
}

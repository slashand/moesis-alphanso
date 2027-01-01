import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { ArchitectureBoundary, ArchitectureChange, ArchitectureSnapshot, BoundaryViolation } from './architecture-watch.js';
import { withFileLock, writeJsonAtomic } from './locked-file.js';
import type { OwnerRule } from './ownership.js';
import type { SignedVerdict } from './signed-verdict.js';
import type { PackageManifest } from './package-manifests.js';
import { ProjectSessionStore } from './project-sessions.js';
import type { ProjectReference } from './project-sessions.js';

/** A named architecture baseline. Its relationships are kept in their own file, addressed by the same identity. */
export type ArchitectureBaseline = Readonly<{
  id: string;
  name: string;
  createdUtc: string;
  indexIdentity: string;
  commit?: string;
  edges: number;
  partial: boolean;
  sha256: string;
}>;

/** A check result reported by a continuous integration service for one commit. */
export type ExternalCheck = Readonly<{
  id: string;
  name: string;
  commit: string;
  outcome: 'failed' | 'passed' | 'unknown';
  finishedUtc: string;
  url?: string;
  importedUtc: string;
}>;

/** A local runtime a check can use, beside the one found on PATH. */
export type CheckEnvironment = Readonly<{
  id: string;
  name: string;
  node: string;
}>;

/** A saved engineering document with the state it describes. The text never changes after it is saved. */
export type EngineeringReport = Readonly<{
  id: string;
  kind: 'delivery' | 'handoff' | 'pull-request' | 'push-review' | 'readiness';
  title: string;
  createdUtc: string;
  indexIdentity: string;
  commit?: string;
  dirty?: boolean;
  sessionId?: string;
  sessionRevision?: number;
  /** Why an automatic document was prepared. */
  reason?: string;
  /** The client space the document was drawn from; absent outside client spaces. */
  space?: string;
  decision?: 'not-ready' | 'ready';
  markdown: string;
}>;

/** A condition worth the developer's attention, with the objective or source behind it. */
export type ProjectRisk = Readonly<{
  kind: 'boundary' | 'drift' | 'failed' | 'stale' | 'unknown';
  label: string;
  sessionId?: string;
  path?: string;
  line?: number;
}>;

/** What was last observed about a project while it was open. A portfolio shows it with its time and never as current. */
export type ProjectObservation = Readonly<{
  observedUtc: string;
  indexIdentity: string;
  commit?: string;
  branch?: string;
  dirty?: boolean;
  files: number;
  sources: number;
  relationships: number;
  partial: boolean;
  manifests: readonly PackageManifest[];
  drift?: Readonly<{
    baselineId: string;
    baseline: string;
    added: number;
    removed: number;
    changes: readonly ArchitectureChange[];
  }>;
  violations: readonly BoundaryViolation[];
  risks: readonly ProjectRisk[];
}>;

/** Engineering records of one project, kept beside its objectives. */
export type ProjectEngineering = Readonly<{
  format: 'alphanso.project-engineering';
  version: 1;
  revision: number;
  project: ProjectReference;
  baselines: readonly ArchitectureBaseline[];
  boundaries: readonly ArchitectureBoundary[];
  environments: readonly CheckEnvironment[];
  external: readonly ExternalCheck[];
  reports: readonly EngineeringReport[];
  automaticHandoffs: boolean;
  /** Teams that the developer named for folders of the project. */
  owners?: readonly OwnerRule[];
  /** What independent verifiers established. Each one counts only for the saved project that it names. */
  verdicts?: readonly StoredVerdict[];
  observation?: ProjectObservation;
}>;

/** A signed report that the developer imported, as it was decided then. */
export type StoredVerdict = SignedVerdict & Readonly<{
  id: string;
  task: string;
  importedUtc: string;
  /** Fingerprint of the report's exact bytes. */
  sha256: string;
  /** The saved project with which it was compared. */
  indexIdentity: string
}>;

/** A client space. Projects in different spaces never see each other's records. */
export type ClientSpace = Readonly<{
  id: string;
  name: string;
  createdUtc: string;
}>;

/** A decision the developer chose to share with other projects. Its text stays with the objective that owns it. */
export type SharedDecision = Readonly<{
  id: string;
  project: string;
  sessionId: string;
  decisionId: string;
  targets: readonly string[];
  sharedUtc: string;
}>;

/** A personal acceptance rule, for one project or for every project of the space where it was written. */
export type AcceptanceRule = Readonly<{
  id: string;
  name: string;
  kind: 'baseline' | 'boundaries' | 'check' | 'ci';
  /** The check a `check` rule names, or the result name a `ci` rule names. */
  target?: string;
  project?: string;
  space?: string;
  createdUtc: string;
}>;

/** What the developer says their own model costs, in US dollars per million tokens. Moesis never supplies a rate. */
export type ModelRate = Readonly<{
  input: number;
  output: number;
}>;

/** Records that span projects on this computer. They name projects by identity and hold no source. */
export type EngineeringPortfolio = Readonly<{
  format: 'alphanso.portfolio';
  version: 1;
  revision: number;
  spaces: readonly ClientSpace[];
  assignments: Readonly<Record<string, string>>;
  shared: readonly SharedDecision[];
  rules: readonly AcceptanceRule[];
  /** Rates by model route, as the developer entered them. */
  rates?: Readonly<Record<string, ModelRate>>;
}>;

const maximum = { baselines: 20, boundaries: 50, environments: 10, external: 500, reports: 60, rules: 50, shared: 200, spaces: 50 };

function decodeProject(value: unknown, project: ProjectReference): ProjectEngineering {
  const record = value as ProjectEngineering;
  if (!record || record.format !== 'alphanso.project-engineering' || record.version !== 1 || record.project?.identity !== project.identity || !Number.isSafeInteger(record.revision) ||
    ![record.baselines, record.boundaries, record.environments, record.external, record.reports].every(Array.isArray))
    throw new Error('The saved engineering records have an unsupported format or belong to a different project.');
  return record;
}

function decodePortfolio(value: unknown): EngineeringPortfolio {
  const record = value as EngineeringPortfolio;
  if (!record || record.format !== 'alphanso.portfolio' || record.version !== 1 || !Number.isSafeInteger(record.revision) || !record.assignments ||
    ![record.spaces, record.shared, record.rules].every(Array.isArray))
    throw new Error('The saved portfolio has an unsupported format.');
  return record;
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

/** The space that owns a project, or undefined for projects outside every client space. */
export const spaceOf = (portfolio: EngineeringPortfolio, identity: string): string | undefined => portfolio.assignments[identity];

/** Whether records of one project may be shown while working in another: only inside the same space. */
export const sameSpace = (portfolio: EngineeringPortfolio, left: string, right: string): boolean => spaceOf(portfolio, left) === spaceOf(portfolio, right);

/**
 * Engineering records under the Alphanso home: `projects/<identity>/engineering.json` with its baselines, and
 * `portfolio.json` for what spans projects. Writes are atomic under a file lock, and a file this version cannot read is
 * reported and never rewritten.
 */
export class EngineeringStore {
  public readonly sessions: ProjectSessionStore;
  private readonly queue = new Map<string, Promise<unknown>>();

  public constructor(public readonly home: string) {
    this.sessions = new ProjectSessionStore(home);
  }

  private serial<Result>(key: string, operation: () => Promise<Result>): Promise<Result> {
    const next = (this.queue.get(key) ?? Promise.resolve()).then(operation, operation);
    this.queue.set(key, next.catch(() => undefined));
    return next;
  }

  private projectPath(identity: string): string {
    return join(this.sessions.directory(identity), 'engineering.json');
  }

  private baselinePath(identity: string, id: string): string {
    if (!/^[a-f0-9-]{36}$/.test(id))
      throw new Error('A baseline identity is required.');
    return join(this.sessions.directory(identity), 'baselines', id + '.json');
  }

  /** One project's records, or empty records when nothing was saved. */
  public async read(project: ProjectReference): Promise<ProjectEngineering> {
    return readFile(this.projectPath(project.identity), 'utf8').then(text => decodeProject(JSON.parse(text), project), error => {
      if (missing(error))
        return { format: 'alphanso.project-engineering', version: 1, revision: 0, project, baselines: [], boundaries: [], environments: [], external: [], reports: [], automaticHandoffs: false };
      throw error;
    });
  }

  /** Change one project's records under their lock. The change sees the latest saved records. */
  public update(project: ProjectReference, change: (current: ProjectEngineering) => ProjectEngineering): Promise<ProjectEngineering> {
    const path = this.projectPath(project.identity);
    return this.serial(path, async () => {
      await mkdir(this.sessions.directory(project.identity), { recursive: true });
      return withFileLock(path, async () => {
        const current = await this.read(project);
        const next = change(current);
        if (next === current)
          return current;
        const saved: ProjectEngineering = {
          ...next, revision: current.revision + 1, project,
          external: next.external.slice(-maximum.external), reports: next.reports.slice(-maximum.reports)
        };
        if (saved.baselines.length > maximum.baselines || saved.boundaries.length > maximum.boundaries || saved.environments.length > maximum.environments)
          throw new Error('This project holds the most records of that kind. Remove one before adding another.');
        await writeJsonAtomic(path, saved);
        return saved;
      });
    });
  }

  /** Save the relationships of a new baseline, then list it. A baseline without its file is never listed. */
  public async addBaseline(project: ProjectReference, name: string, snapshot: ArchitectureSnapshot, commit?: string): Promise<ArchitectureBaseline> {
    const label = name.trim().slice(0, 120);
    if (!label)
      throw new Error('Name the baseline.');
    const id = randomUUID();
    const path = this.baselinePath(project.identity, id);
    const baseline: ArchitectureBaseline = {
      id, name: label, createdUtc: new Date().toISOString(), indexIdentity: snapshot.indexIdentity, ...(commit ? { commit } : {}),
      edges: snapshot.edges.length, partial: snapshot.partial, sha256: snapshot.sha256
    };
    await mkdir(join(path, '..'), { recursive: true });
    await writeJsonAtomic(path, snapshot);
    try {
      await this.update(project, current => ({ ...current, baselines: [...current.baselines, baseline] }));
    } catch (error) {
      await rm(path, { force: true });
      throw error;
    }
    return baseline;
  }

  /** The relationships of a saved baseline, or undefined when the file is absent or no longer matches its record. */
  public async baseline(project: ProjectReference, baseline: ArchitectureBaseline): Promise<ArchitectureSnapshot | undefined> {
    const snapshot = await readFile(this.baselinePath(project.identity, baseline.id), 'utf8').then(text => JSON.parse(text) as ArchitectureSnapshot, () => undefined);
    return snapshot && snapshot.sha256 === baseline.sha256 && Array.isArray(snapshot.edges) ? snapshot : undefined;
  }

  /** Remove a baseline from the records, then its file. */
  public async removeBaseline(project: ProjectReference, id: string): Promise<void> {
    await this.update(project, current => ({ ...current, baselines: current.baselines.filter(item => item.id !== id) }));
    await rm(this.baselinePath(project.identity, id), { force: true });
  }

  /** Records that span projects, or an empty portfolio when none was saved. */
  public async portfolio(): Promise<EngineeringPortfolio> {
    return readFile(join(this.home, 'portfolio.json'), 'utf8').then(text => decodePortfolio(JSON.parse(text)), error => {
      if (missing(error))
        return { format: 'alphanso.portfolio', version: 1, revision: 0, spaces: [], assignments: {}, shared: [], rules: [] };
      throw error;
    });
  }

  /** Change the portfolio under its lock. The change sees the latest saved portfolio. */
  public updatePortfolio(change: (current: EngineeringPortfolio) => EngineeringPortfolio): Promise<EngineeringPortfolio> {
    const path = join(this.home, 'portfolio.json');
    return this.serial(path, async () => {
      await mkdir(this.home, { recursive: true });
      return withFileLock(path, async () => {
        const current = await this.portfolio();
        const saved: EngineeringPortfolio = { ...change(current), revision: current.revision + 1 };
        if (saved.spaces.length > maximum.spaces || saved.shared.length > maximum.shared || saved.rules.length > maximum.rules)
          throw new Error('The portfolio holds the most records of that kind. Remove one before adding another.');
        await writeJsonAtomic(path, saved);
        return saved;
      });
    });
  }

  /** Every project with saved objectives or records on this computer, by its own description. */
  public async projects(): Promise<ProjectReference[]> {
    const folder = join(this.home, 'projects');
    const found: ProjectReference[] = [];
    for (const identity of (await readdir(folder).catch(() => [] as string[])).filter(name => /^[a-f0-9]{64}$/.test(name))) {
      const project = await readFile(join(folder, identity, 'project.json'), 'utf8').then(text => JSON.parse(text) as ProjectReference & {
        format?: string
      }, () => undefined);
      if (project?.format === 'alphanso.project' && project.identity === identity && typeof project.root === 'string' && typeof project.name === 'string')
        found.push({ identity, root: project.root, name: project.name });
    }
    return found.sort((left, right) => left.name.localeCompare(right.name));
  }

  /** The projects whose records may be shown while working in this one: those of its space, itself included. */
  public async visibleProjects(project: ProjectReference): Promise<ProjectReference[]> {
    const portfolio = await this.portfolio();
    const known = await this.projects();
    return [...(known.some(item => item.identity === project.identity) ? [] : [project]), ...known].filter(item => sameSpace(portfolio, item.identity, project.identity));
  }
}

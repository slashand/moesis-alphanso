import { isMainThread, parentPort } from 'node:worker_threads';
import {
  AgentTurnStore, EngineeringStore, FailureHistory, checkStandings, compareAgents, criterionStandings, crossProjectDependencies, dependencyReview, observeProject, processingReview, projectEvidenceState, projectOwners,
  projectComponents, projectReference, sameSpace, workLessons, workReport
} from '@moesis/alphanso/project-workspace';
import type {
  AgentFigures, AgentPairing, AgentTurn, DependencyReview, Lesson, ProcessingReview, ProjectIndex, ProjectReference, ProjectSession, RetainedRun, WorkReport
} from '@moesis/alphanso/project-workspace';
import { scanProject } from './project-source.js';
import type { ProjectScan } from './project-source.js';

/** What one request is about. `others` are further projects that may be read now, by folder. */
export type FactsRequest = Readonly<{
  home: string;
  root: string;
  others: readonly string[]
}>;

export type ReportRequest = FactsRequest & Readonly<{
  kind: 'report';
  session: string;
  turn: string
}>;

export type ReviewRequest = FactsRequest & Readonly<{
  kind: 'reviews'
}>;

/** What the engineering records say about the project beyond one message. */
export type ProjectReviews = Readonly<{
  comparison: Readonly<{
    agents: readonly AgentFigures[];
    pairs: readonly AgentPairing[]
  }>;
  dependencies: DependencyReview;
  lessons: readonly Lesson[];
  owners: Readonly<{
    file?: string;
    unread: number;
    parts: readonly Readonly<{
      part: string;
      files: number;
      teams: readonly string[]
    }>[]
  }>;
  processing: ProcessingReview
}>;

type Records = {
  index: ProjectIndex;
  project: ProjectReference;
  runs: RetainedRun[];
  sessions: ProjectSession[];
  turns: readonly AgentTurn[]
};

/**
 * Reads what is saved about a project on this computer and reports from it. It keeps the last reading of each project, so
 * a later request reads only files that changed. It runs no check, asks no agent and makes no request.
 */
export class WorkFactsReader {
  private readonly scans = new Map<string, ProjectScan>();
  private readonly histories = new Map<string, FailureHistory>();

  private async scan(root: string): Promise<ProjectScan> {
    const next = await scanProject(root, this.scans.get(root));
    this.scans.set(root, next);
    return next;
  }

  private async records({ home, root }: FactsRequest): Promise<Records & {
    store: EngineeringStore
  }> {
    const store = new EngineeringStore(home);
    const [{ index }, project] = await Promise.all([this.scan(root), projectReference(root)]);
    const [{ sessions }, { turns }] = await Promise.all([store.sessions.list(project.identity), new AgentTurnStore(home).list(project.identity)]);
    const runs = (await Promise.all(sessions.map(session => Promise.all(session.evidence.map(async evidence => ({
      ...evidence, applicability: await projectEvidenceState(evidence, index), objective: session.objective, sessionId: session.id
    })))))).flat();
    return { index, project, runs, sessions: [...sessions], store, turns };
  }

  private history(home: string): FailureHistory {
    const known = this.histories.get(home) ?? new FailureHistory();
    this.histories.set(home, known);
    return known;
  }

  /** What one message to an agent changed, affected, invalidated and left unverified. */
  public async report(request: ReportRequest): Promise<WorkReport | undefined> {
    const { home, others, session: sessionId, turn: turnId } = request;
    const { index, project, runs, sessions, store, turns } = await this.records(request);
    const turn = turns.find(item => item.id === turnId);
    const session = sessions.find(item => item.id === sessionId);
    if (!turn || !session)
      return undefined;
    const now = new Date();
    const [portfolio, known, engineering, episodes] = await Promise.all([store.portfolio(), store.projects(), store.read(project), this.history(home).episodes(runs)]);
    const near = known.filter(item => item.identity !== project.identity && sameSpace(portfolio, item.identity, project.identity));
    const open = new Map<string, {
      index: ProjectIndex;
      name: string
    }>();
    for (const root of others) {
      const reference = await projectReference(root).catch(() => undefined);
      if (reference && reference.identity !== project.identity && sameSpace(portfolio, reference.identity, project.identity)) {
        open.set(reference.identity, { index: (await this.scan(root)).index, name: reference.name });
        if (!near.some(item => item.identity === reference.identity))
          near.push(reference);
      }
    }
    const observe = (of: ProjectIndex, records: Parameters<typeof observeProject>[1]) => observeProject(of, records, {}, [], undefined, now.toISOString());
    const entries = await Promise.all(near.map(async item => {
      const records = await store.read(item).catch(() => undefined);
      const here = open.get(item.identity);
      return { project: item, observation: here && records ? observe(here.index, records) : records?.observation };
    }));
    const consumers = crossProjectDependencies([{ project, observation: observe(index, engineering) }, ...entries]).filter(item => item.provider.identity === project.identity);
    return workReport({
      turn, index, runs, episodes, lessons: workLessons(turns, episodes), criteria: criterionStandings(session.criteria ?? [], checkStandings(runs), index), rules: engineering.owners ?? [], consumers, others: open, now
    });
  }

  /** Dependencies, build and check effort, owners, lessons and what each agent's recorded messages show. */
  public async reviews(request: ReviewRequest): Promise<ProjectReviews> {
    const { index, project, runs, store, turns } = await this.records(request);
    const [{ owners: rules = [] }, episodes] = await Promise.all([store.read(project), this.history(request.home).episodes(runs)]);
    const owners = projectOwners(index, rules);
    const componentOf = projectComponents(index);
    const parts = new Map<string, {
      files: number;
      teams: Set<string>
    }>();
    for (const path of index.sources.keys()) {
      const part = parts.get(componentOf(path)) ?? { files: 0, teams: new Set<string>() };
      part.files++;
      for (const team of owners.of(path)?.owners ?? [])
        part.teams.add(team);
      parts.set(componentOf(path), part);
    }
    return {
      comparison: compareAgents(turns), dependencies: dependencyReview(index), lessons: workLessons(turns, episodes).slice(0, 20), processing: processingReview(index, runs),
      owners: { file: owners.file, unread: owners.unread, parts: [...parts].map(([part, { files, teams }]) => ({ part, files, teams: [...teams] })).sort((left, right) => right.files - left.files).slice(0, 60) }
    };
  }
}

export type WorkerRequest = (ReportRequest | ReviewRequest) & Readonly<{
  id: number
}>;

export type WorkerReply = Readonly<{
  id: number;
  error?: string;
  report?: WorkReport;
  reviews?: ProjectReviews
}>;

if (!isMainThread && parentPort) {
  const port = parentPort;
  const reader = new WorkFactsReader();
  let last: Promise<unknown> = Promise.resolve();
  port.on('message', (request: WorkerRequest) => {
    // One after another: a second reading of the same project then finds the files of the first.
    last = last.then(async () => {
      try {
        port.postMessage({ id: request.id, ...(request.kind === 'report' ? { report: await reader.report(request) } : { reviews: await reader.reviews(request) }) } satisfies WorkerReply);
      } catch (error) {
        port.postMessage({ id: request.id, error: error instanceof Error ? error.message : 'The saved records could not be read.' } satisfies WorkerReply);
      }
    });
  });
}

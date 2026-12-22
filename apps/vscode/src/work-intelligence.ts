import { Worker } from 'node:worker_threads';
import { AgentActivityStore, editOverlaps } from '@moesis/alphanso/project-workspace';
import type { AgentTurn, EditOverlap, ProjectSession, WorkReport } from '@moesis/alphanso/project-workspace';
import type { ProjectReviews, ReportRequest, ReviewRequest, WorkerReply } from '@moesis/workspace/work-facts';
import * as vscode from 'vscode';
import type { ProjectSessionService, WorkspaceProject } from './project-session-service.js';
import type { ProjectWork } from './project-work.js';

/** A file that an agent edited lately, with everyone who did. */
export type RecentEdit = {
  path: string;
  agent: string;
  at: string
};

const recentMs = 30 * 60_000;
const answerMs = 180_000;
const keptReports = 60;
const program = require.resolve('@moesis/workspace/work-facts');

/**
 * Reports and reviews that Alphanso derives from the saved records. They are computed in a worker, because reading a large
 * project would otherwise hold up the editor and the conversation with the agent.
 */
export function workIntelligence(context: vscode.ExtensionContext, service: ProjectSessionService, work: Pick<ProjectWork, 'discover'>) {
  const changed = new vscode.EventEmitter<string>();
  const waiting = new Map<number, {
    resolve(reply: WorkerReply): void;
    reject(error: Error): void;
    timer: NodeJS.Timeout
  }>();
  const reports = new Map<string, WorkReport | undefined>();
  const computing = new Set<string>();
  const activity = new Map<string, {
    edits: readonly RecentEdit[];
    overlaps: readonly EditOverlap[];
    read: number
  }>();
  let sequence = 0;
  let worker: Worker | undefined;
  let disposed = false;

  function end(reason: string): void {
    const failed = [...waiting.values()];
    waiting.clear();
    const ended = worker;
    worker = undefined;
    for (const { reject, timer } of failed) {
      clearTimeout(timer);
      reject(new Error(reason));
    }
    void ended?.terminate();
  }

  function ask(request: ReportRequest | ReviewRequest): Promise<WorkerReply> {
    if (disposed)
      return Promise.reject(new Error('The window is closing.'));
    if (!worker) {
      const started = worker = new Worker(program);
      started.unref();
      started.on('message', (reply: WorkerReply) => {
        const asked = waiting.get(reply.id);
        waiting.delete(reply.id);
        clearTimeout(asked?.timer);
        if (reply.error)
          asked?.reject(new Error(reply.error));
        else
          asked?.resolve(reply);
      });
      const gone = () => {
        if (worker === started)
          end('The review ended before it was complete.');
      };
      started.on('error', gone);
      started.on('exit', gone);
    }
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => end('The review took too long and was stopped.'), answerMs);
      waiting.set(id, { resolve, reject, timer });
      worker!.postMessage({ ...request, id });
    });
  }

  const requestFor = async (project: WorkspaceProject) => {
    const others: string[] = [];
    for (const other of await service.projects())
      if (other.identity !== project.identity && await work.discover(other).then(() => true, () => false))
        others.push(other.root);
    return { home: service.homes().alphanso.path, root: project.root, others };
  };

  const activityStore = () => new AgentActivityStore(service.homes().alphanso.path);

  context.subscriptions.push(changed, {
    dispose() {
      disposed = true;
      end('The window is closing.');
    }
  });

  return {
    /** A project's report or its recent edits changed. Carries the identity of the project. */
    changed: changed.event,
    /**
     * The report about one message, for the project and the evidence as they are saved now. It answers at once with what is
     * known and computes the rest beside it; `changed` fires when that is ready.
     */
    report(project: WorkspaceProject, session: ProjectSession, turn: AgentTurn, state: string): {
      pending: boolean;
      report?: WorkReport
    } {
      const key = JSON.stringify([project.identity, turn.id, turn.after, state]);
      if (reports.has(key))
        return { pending: false, report: reports.get(key) };
      const earlier = [...reports].filter(([name]) => JSON.parse(name)[1] === turn.id).at(-1)?.[1];
      if (!computing.has(key)) {
        computing.add(key);
        void requestFor(project).then(request => ask({ ...request, kind: 'report', session: session.id, turn: turn.id })).then(({ report }) => {
          reports.set(key, report);
          for (const name of [...reports.keys()].slice(0, Math.max(0, reports.size - keptReports)))
            reports.delete(name);
        }, error => {
          // A report that could not be made is not tried again until the project or its evidence changes.
          reports.set(key, undefined);
          console.error('Moesis work report:', String(error));
        }).finally(() => {
          computing.delete(key);
          changed.fire(project.identity);
        });
      }
      return { pending: true, report: earlier };
    },
    async reviews(project: WorkspaceProject): Promise<ProjectReviews> {
      const { reviews } = await ask({ ...await requestFor(project), kind: 'reviews' });
      if (!reviews)
        throw new Error('The project could not be reviewed.');
      return reviews;
    },
    /** Records files that an agent reported as edited, so every window and every agent can see where work overlaps. */
    working(project: WorkspaceProject, session: string, agent: string, files: readonly string[]): void {
      void activityStore().note(project.identity, { agent, session, source: 'moesis' }, files).then(() => {
        activity.delete(project.identity);
        changed.fire(project.identity);
      }).catch(error => console.error('Moesis agent activity:', String(error)));
    },
    /** Which files agents edited in the last half hour, in this window or outside Moesis, and where two of them met. */
    async activity(project: WorkspaceProject) {
      const known = activity.get(project.identity);
      if (known && Date.now() - known.read < 3000)
        return known;
      const list = await activityStore().list(project.identity).catch(() => []);
      const now = Date.now();
      const edits = list.flatMap(({ agent, files }) => Object.entries(files).filter(([, at]) => now - Date.parse(at) < recentMs).map(([path, at]): RecentEdit => ({ path, agent, at })))
        .sort((left, right) => right.at.localeCompare(left.at)).slice(0, 60);
      const next = { edits, overlaps: editOverlaps(list, now).slice(0, 20), read: now };
      activity.set(project.identity, next);
      return next;
    }
  };
}

export type WorkIntelligence = ReturnType<typeof workIntelligence>;

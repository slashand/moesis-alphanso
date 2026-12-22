import { projectWikiDocument } from '@moesis/alphanso/project-workspace';
import type { ProjectIndex, ProjectWikiFacts } from '@moesis/alphanso/project-workspace';
import { projectWikiFacts } from '@moesis/workspace/project-inspection';
import * as vscode from 'vscode';
import type { ProjectSessionService, WorkspaceProject } from './project-session-service.js';
import type { ProjectWork } from './project-work.js';

const scheme = 'moesis-wiki';
const shownAreas = 200;
const shownFiles = 40;
const shownRoutes = 200;

/**
 * The project described from its saved files: its areas, who looks after them, where to start and what to review first.
 * It is written again whenever the index changes, no model writes any of it, and nothing of it is saved.
 */
export function projectWiki(context: vscode.ExtensionContext, service: ProjectSessionService, work: Pick<ProjectWork, 'discover'>) {
  const known = new Map<string, {
    version: string;
    facts: Promise<ProjectWikiFacts>
  }>();
  const written = new vscode.EventEmitter<vscode.Uri>();

  /** The facts of one saved state. They are read once, however many pages ask for them. */
  async function facts(project: WorkspaceProject): Promise<ProjectWikiFacts> {
    await work.discover(project);
    const index: ProjectIndex = await service.index(project);
    const current = known.get(project.identity);
    if (current?.version === index.identity)
      return current.facts;
    const read = projectWikiFacts(project.root, index, project.name);
    known.set(project.identity, { version: index.identity, facts: read });
    read.catch(() => known.delete(project.identity));
    return read;
  }

  context.subscriptions.push(written,
    vscode.workspace.registerTextDocumentContentProvider(scheme, {
      onDidChange: written.event,
      async provideTextDocumentContent(uri) {
        const project = (await service.projects()).find(item => item.identity === uri.authority);
        return project ? projectWikiDocument(await facts(project)) : 'This project is not open in this window.';
      }
    }),
    service.indexChanged(() => {
      for (const { uri } of vscode.workspace.textDocuments)
        if (uri.scheme === scheme)
          written.fire(uri);
    }));

  return {
    facts,
    /** What the page shows. Long lists are cut, and the totals stay. */
    async view(project: WorkspaceProject) {
      const { areas, commits, contracts, files, partial, priorities, references, version } = await facts(project);
      const unreferenced = priorities.filter(item => item.unreferenced);
      return {
        version: version.slice(0, 16), partial, files, references, commits, areas: areas.slice(0, shownAreas), areasTotal: areas.length, routes: contracts.routes.slice(0, shownRoutes).map(({ line, path, url, verb }) => ({ line, path, url, verb })),
        routesTotal: contracts.routes.length, first: priorities.slice(0, shownFiles), unreferenced: unreferenced.slice(0, shownFiles).map(item => item.path), unreferencedTotal: unreferenced.length
      };
    },
    /** Opens the same facts as a document that follows the project. It can be saved, searched and sent on like any other. */
    async open(project: WorkspaceProject): Promise<void> {
      await facts(project);
      await vscode.window.showTextDocument(vscode.Uri.from({ scheme, authority: project.identity, path: `/${project.name}.md` }), { preview: false, viewColumn: vscode.ViewColumn.Beside });
    }
  };
}

export type ProjectWiki = ReturnType<typeof projectWiki>;

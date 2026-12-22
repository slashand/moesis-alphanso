import { applicationComponent, projectComponents } from '@moesis/alphanso/project-workspace';
import type { ProjectChange, ProjectIndex } from '@moesis/alphanso/project-workspace';
import { projectPeople } from '@moesis/workspace/project-people';
import type { ProjectPeople } from '@moesis/workspace/project-people';
import type { WorkspaceProject } from './project-session-service.js';

const maximumChanges = 300;
const maximumFiles = 12_000;
const readAgainMs = 30_000;

/** What the Live and Team views are drawn from: the areas of a project, its files with how many use them, and who works where. */
export type LiveFacts = {
  identity: string;
  areas: readonly {
    application: boolean;
    files: number;
    name: string
  }[];
  /** Each file as [path, area, users], with the area by its position. */
  files: readonly (readonly [string, number, number])[];
  /** Files that differ from the last commit. */
  changed: readonly string[];
  /** Nothing without a Git repository. */
  people?: ProjectPeople
};

const read = new Map<string, {
  at: number;
  index: string;
  people: Promise<ProjectPeople | undefined>
}>();

function peopleOf({ identity, root }: WorkspaceProject, index: ProjectIndex): Promise<ProjectPeople | undefined> {
  const known = read.get(identity);
  if (known && known.index === index.identity && Date.now() - known.at < readAgainMs)
    return known.people;
  const people = projectPeople(root, index).catch(() => undefined);
  read.set(identity, { at: Date.now(), index: index.identity, people });
  return people;
}

/**
 * Collects these facts from the saved index and from Git. They stay on this computer and never enter a saved map. Who
 * works where is read only `withPeople`, for a plan that has the Team view.
 */
export async function liveFacts(project: WorkspaceProject, index: ProjectIndex, changes: readonly ProjectChange[], withPeople: boolean): Promise<LiveFacts> {
  const areaOf = projectComponents(index);
  const areas = new Map<string, {
    at: number;
    files: number
  }>();
  const files = [...index.sources.keys()].slice(0, maximumFiles).map(path => {
    const name = areaOf(path);
    const area = areas.get(name) ?? { at: areas.size, files: 0 };
    area.files++;
    areas.set(name, area);
    return [path, area.at, new Set((index.incoming.get(path) ?? []).map(edge => edge.source)).size] as const;
  });
  return {
    identity: index.identity, areas: [...areas].map(([name, area]) => ({ application: applicationComponent(name), files: area.files, name })), files,
    changed: changes.slice(0, maximumChanges).map(({ path }) => path), people: withPeople ? await peopleOf(project, index) : undefined
  };
}

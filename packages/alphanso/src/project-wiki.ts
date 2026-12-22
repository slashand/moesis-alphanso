import type { ProjectAreaFacts } from './project-brief.js';
import type { ReviewPriority } from './review-priorities.js';
import type { ServiceContracts } from './service-contracts.js';

/** What the project document is written from. All of it comes from the saved files and the Git history of one state. */
export type ProjectWikiFacts = Readonly<{
  project: string;
  version: string;
  partial: boolean;
  files: number;
  references: number;
  /** Commits that were read, or nothing when the folder has no history. */
  commits?: number;
  areas: readonly ProjectAreaFacts[];
  priorities: readonly ReviewPriority[];
  contracts: ServiceContracts
}>;

const count = (value: number, one: string, many = `${one}s`): string => `${value.toLocaleString('en-US')} ${value === 1 ? one : many}`;
/** Characters that would change the meaning of a Markdown line are written as they are read. */
const plain = (value: string): string => value.replace(/\p{Cc}/gu, ' ').replace(/[\\`*_[\]<>#|!]/g, '\\$&');
const list = (values: readonly string[], none: string): string => values.length ? values.map(plain).join(', ') : none;

/** The project as one Markdown document: its areas, what to review first, what nothing refers to, and its HTTP routes. */
export function projectWikiDocument({ areas, commits, contracts, files, partial, priorities, project, references, version }: ProjectWikiFacts): string {
  const unreferenced = priorities.filter(item => item.unreferenced);
  return [
    `# ${plain(project)}`, `${count(files, 'file')}, ${count(references, 'reference')}${commits === undefined ? '' : `, ${count(commits, 'recent commit')}`}. Saved state \`${version.slice(0, 16)}\`.${partial ? ' Some files were too large or too many to read.' : ''}`,
    '## Areas', ...areas.map(area => [
      `### ${plain(area.area)}`, '', `${count(area.files, 'file')}, ${count(area.tests, 'test file')}`, '', `- Looked after by: ${list(area.owners, 'nobody named')}`, `- Start with: ${list(area.entryPoints, 'no file that others refer to')}`,
      `- Uses: ${list(area.uses, 'no other area')}`, `- Used by: ${list(area.usedBy, 'no other area')}`
    ].join('\n')),
    '## Review first', 'Ordered by size, recent changes, branches and how many files refer to each. This is not the chance of a defect.',
    priorities.slice(0, 40).map(item => `- ${plain(item.path)}: ${count(item.lines, 'line')}, ${count(item.branches, 'branch', 'branches')}, ${count(item.users, 'user')}. ${item.next}`).join('\n') || 'No source files.',
    ...(unreferenced.length ? ['## Nothing refers to these', 'Loading by name and by configuration does not appear here. Check before you remove anything.', unreferenced.slice(0, 50).map(item => `- ${plain(item.path)}`).join('\n')] : []),
    ...(contracts.routes.length ? ['## HTTP routes', contracts.routes.slice(0, 200).map(route => `- ${route.verb} ${plain(route.url)}: ${plain(route.path)}${route.line ? `:${route.line}` : ''}`).join('\n')] : [])
  ].join('\n\n') + '\n';
}

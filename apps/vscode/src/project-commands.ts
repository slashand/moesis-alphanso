import * as vscode from 'vscode';

/** The commands a composer can open. A page names an entry; it can never name another command or pass an argument. */
const commands = {
  referenceGuide: 'moesis.guide.open',
  visualGuide: 'moesis.guide.open',
  contextGuide: 'moesis.guide.open',
  agents: 'moesis.agents.open',
  builder: 'moesis.builder.open',
  providers: 'moesis.providers.open',
  engineering: 'moesis.engineering.open',
  history: 'moesis.modelHistory',
  objective: 'moesis.investigateProject',
  project: 'moesis.project.open',
  publicMap: 'moesis.publicMap.open',
  storage: 'moesis.storage',
  usage: 'moesis.usage.open',
  wiki: 'moesis.wiki.open',
  workbench: 'moesis.workbench.open'
} as const;

export type ProjectCommand = keyof typeof commands;

/** A command picked in a composer, with the project that the page showed. */
export type PaletteRequest = {
  type: 'palette';
  id: ProjectCommand;
  project: string
};

/** Validates a command request from a page. Anything that is not on the list is ignored. */
export function decodePalette(message: Record<string, unknown>): PaletteRequest | undefined {
  const { id, project } = message;
  return typeof id === 'string' && Object.hasOwn(commands, id) && typeof project === 'string' && project.length > 0 && project.length <= 64
    ? { type: 'palette', id: id as ProjectCommand, project } : undefined;
}

/** Opens a page for the project in front. It starts no work, and a page of another project opens nothing. */
export async function openPalette(request: PaletteRequest, project: string | undefined): Promise<void> {
  if (!vscode.workspace.isTrusted)
    throw new Error('Trust this workspace first.');
  if (request.project !== project)
    throw new Error('Another project is open now. Choose the command again.');
  const guides: Partial<Record<ProjectCommand, string>> = {
    referenceGuide: 'import-references', visualGuide: 'visual-inspiration', contextGuide: 'request-context'
  };
  const guide = guides[request.id];
  if (guide)
    await vscode.commands.executeCommand('moesis.guide.open', guide);
  else
    await vscode.commands.executeCommand(commands[request.id]);
}

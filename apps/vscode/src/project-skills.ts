import { repeatedWork } from '@moesis/alphanso/project-workspace';
import type { AgentTurn, ProjectSession, SkillProposal } from '@moesis/alphanso/project-workspace';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import * as vscode from 'vscode';
import type { WorkspaceProject } from './project-session-service.js';

/** The folder of the open Agent Skills format. Agents that follow it find a skill there by themselves. */
const skillFolder = '.agents/skills';
const declinedKey = 'moesis.skills.declined.v1';
const maximumDeclined = 200;

export type SkillOffer = SkillProposal & {
  /** Where the file would be. */
  path: string
};

/** Work that repeats in a project, offered as a skill. A file is written only after the developer saw it and chose it. */
export function projectSkills(context: vscode.ExtensionContext) {
  const found = new Map<string, {
    key: string;
    offers: readonly SkillProposal[]
  }>();
  const declined = () => context.workspaceState.get<readonly string[]>(declinedKey) ?? [];

  /** The proposals for a project that were neither declined nor created. */
  async function offers(project: WorkspaceProject, sessions: readonly ProjectSession[], turns: readonly AgentTurn[]): Promise<SkillOffer[]> {
    const requests = sessions.flatMap(session => session.investigations.map(({ id, observedUtc, question }) => ({ investigation: id, question, utc: observedUtc })));
    const key = JSON.stringify([requests.length, requests.reduce((latest, { utc }) => utc > latest ? utc : latest, ''), turns.length, turns.at(-1)?.outcome]);
    const known = found.get(project.identity);
    const list = known?.key === key ? known.offers : repeatedWork(requests, turns);
    found.set(project.identity, { key, offers: list });
    const open = list.filter(item => !declined().includes(item.id)).map(item => ({ ...item, path: `${skillFolder}/${item.name}/SKILL.md` }));
    const missing = await Promise.all(open.map(({ path }) => stat(join(project.root, path)).then(() => false, () => true)));
    return open.filter((_, at) => missing[at]);
  }

  /** Writes the proposal exactly as the page showed it. A skill that exists is never replaced. */
  async function create(project: WorkspaceProject, id: string): Promise<string> {
    const proposal = found.get(project.identity)?.offers.find(item => item.id === id);
    if (!proposal || !vscode.workspace.isTrusted)
      throw new Error('This proposal is no longer current. Look at it again.');
    const path = `${skillFolder}/${proposal.name}/SKILL.md`;
    const target = join(project.root, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, proposal.text, { encoding: 'utf8', flag: 'wx' }).catch((failure: NodeJS.ErrnoException) => {
      throw failure.code === 'EEXIST' ? new Error(`${path} exists already and was not changed.`) : failure;
    });
    await vscode.window.showTextDocument(vscode.Uri.file(target), { preview: false, viewColumn: vscode.ViewColumn.Beside });
    return `Created ${path}. Agents that follow the Agent Skills format load it when a request fits. It is a file of your project, so edit it as you like.`;
  }

  return {
    create, offers,
    decline: (id: string) => context.workspaceState.update(declinedKey, [...declined().filter(item => item !== id), id].slice(-maximumDeclined))
  };
}

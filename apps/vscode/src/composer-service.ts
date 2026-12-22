import { join } from 'node:path';
import type { ProjectSession, ProjectSessionStrategy } from '@moesis/alphanso/project-workspace';
import { AgentFailure } from '@moesis/moesis/agents';
import { clientHome } from '@moesis/moesis/client-home';
import * as vscode from 'vscode';
import { codingAgents, ownProfileId } from './coding-agents.js';
import { dictation } from './dictation.js';
import type { OwnModels } from './own-models.js';
import type { ProjectSessionService, WorkspaceProject } from './project-session-service.js';
import type { TeamProfileView } from './team-profiles.js';

const selectionKey = 'moesis.composerSelection.v1';
const objectiveAgentsKey = 'moesis.objectiveProfiles.v1';
const maximumObjectiveAgents = 300;
const maximumSuggestions = 20;
const maximumChildren = 80;

/** One row of a composer menu. Rows of one group stand together under its name. */
export type ComposerChoice = {
  id: string;
  label: string;
  detail: string;
  available: boolean;
  selected: boolean;
  group?: string
};

type Selection = {
  /** A coding agent, a shared team profile as `team.<id>`, or `local`. */
  profileId: string;
  /** The coding agent that receives the messages. Absent for `local` and while none is here. */
  agentId?: string;
  permission: ProjectSessionStrategy['permission']
};

export const localOnly = 'local';
const missingAgent = 'Choose who answers';
const localChoice = { id: localOnly, label: 'Local only', detail: 'No agent gets the message. You see what Alphanso finds on this computer.' };

/**
 * Whose coding agent is meant: that of an objective, or the one chosen in a tab that has no message yet. Without an owner
 * it is the agent for the next new objective. What Alphanso may run belongs to the whole project.
 */
export type ProfileOwner = Readonly<{
  profileId?: string;
  session?: Pick<ProjectSession, 'id' | 'investigations'>;
  /** Names the conversation whose permission modes are shown and changed. */
  conversation?: string
}>;

const checkRights = [
  { id: 'ask', label: 'Ask before a check runs', detail: 'Alphanso runs a check only after you approve its exact command.' },
  { id: 'read-only', label: 'Run no checks', detail: 'Alphanso reads the project and runs nothing.' }
] as const;

/**
 * Composer state for the Moesis editor: the coding agent, its own permission mode, file mentions and voice input. It
 * records the developer's selection. It reads no key.
 */
export function composerService(context: vscode.ExtensionContext, service: ProjectSessionService, links: {
  /** The program that offers the read-only project tools to an agent. */
  tools: Parameters<typeof codingAgents>[2];
  /** Work profiles of the developer's own providers. */
  models: OwnModels;
  /** Shared profiles of the developer's team that are valid now. */
  team(): Promise<readonly TeamProfileView[]>
}) {
  const home = clientHome(() => service.homes().moesis.path);
  const voice = dictation(() => join(service.homes().moesis.path, 'speech'));
  const agents = codingAgents(context, home, links.tools, links.models);
  /** Carries the objective whose agent changed, or nothing when the change concerns the whole project. */
  const selectionChanged = new vscode.EventEmitter<string | undefined>();
  let observedSelections = '';
  context.subscriptions.push({ dispose: () => voice.dispose() }, selectionChanged, agents.changed(() => selectionChanged.fire(undefined)), links.models.changed(() => selectionChanged.fire(undefined)), vscode.window.onDidChangeWindowState(state => {
    // Another window may have changed the shared selection meanwhile.
    if (state.focused)
      void home.readSettings().then(({ composer }) => {
        const next = JSON.stringify(composer);
        if (observedSelections !== next)
          selectionChanged.fire(undefined);
        observedSelections = next;
      }).catch(() => undefined);
  }));

  const teamProfiles = () => links.team().catch(() => [] as readonly TeamProfileView[]);

  /**
   * Preferences live in the Moesis home so every Moesis client shares them. Values an earlier version kept in the
   * editor's own storage are copied over once; the originals are left where they were.
   */
  async function settings() {
    const current = await home.readSettings();
    const earlier = Object.entries(context.workspaceState.get<Record<string, Partial<Selection>>>(selectionKey) ?? {})
      .filter(([identity, saved]) => !current.composer[identity] && typeof saved?.profileId === 'string');
    if (!earlier.length)
      return current;
    const adopted = await home.updateSettings(next => {
      for (const [identity, saved] of earlier)
        next.composer[identity] ??= { profileId: saved.profileId as string, permission: saved.permission === 'read-only' ? 'read-only' : 'ask' };
    });
    await home.describe();
    home.log('settings.adopted', { selections: earlier.length });
    return adopted;
  }

  const objectiveAgents = () => context.workspaceState.get<Record<string, string>>(objectiveAgentsKey) ?? {};
  const ownChoice = (owner: ProfileOwner | undefined) => owner?.session
    ? objectiveAgents()[owner.session.id] ?? owner.session.investigations.at(-1)?.strategy?.profileId : owner?.profileId;

  /**
   * What a composer uses now. A routing mode of an earlier version has no successor, so it becomes what was used last, or
   * the first agent on this computer, or else the first work profile. One that is gone is never replaced silently.
   */
  async function selection(identity: string, owner?: ProfileOwner): Promise<Selection> {
    const [{ composer }, here, shared, profiles] = await Promise.all([settings(), agents.list(), teamProfiles(), links.models.list()]);
    const known = new Set([...here.map(agent => agent.id), ...profiles.filter(profile => profile.available).map(profile => ownProfileId(profile.id))]);
    const saved = composer[identity];
    const permission = saved?.permission ?? 'ask';
    const retired = (id: string | undefined) => !id || id === 'automatic';
    const usual = Object.values(composer).map(item => item.profileId).filter(id => known.has(id)).at(-1) ?? [...known][0] ?? '';
    const own = ownChoice(owner);
    const profileId = !retired(own) ? own! : !retired(saved?.profileId) ? saved!.profileId : usual;
    const agentId = profileId.startsWith('team.') ? shared.find(item => `team.${item.id}` === profileId)?.agentId : profileId;
    return { profileId, permission, ...(agentId && agentId !== localOnly && known.has(agentId) ? { agentId } : {}) };
  }

  async function requireChoice(profileId: string): Promise<void> {
    if (profileId !== localOnly && !(await rows(profileId)).some(item => item.id === profileId && item.available))
      throw new Error('That agent or profile is not available.');
  }

  /** Records the agent of one objective. Other objectives and the next new one keep theirs. */
  async function assign(sessionId: string, profileId: string): Promise<void> {
    await requireChoice(profileId);
    const { [sessionId]: _, ...others } = objectiveAgents();
    await context.workspaceState.update(objectiveAgentsKey, Object.fromEntries([...Object.entries(others).slice(1 - maximumObjectiveAgents), [sessionId, profileId]]));
    selectionChanged.fire(sessionId);
    home.log('composer.selection', { agent: profileId, objective: true });
  }

  async function select(identity: string, change: {
    profileId?: string;
    permission?: string
  }): Promise<void> {
    const { permission, profileId } = await selection(identity);
    if (change.profileId !== undefined)
      await requireChoice(change.profileId);
    if (change.permission !== undefined && !checkRights.some(item => item.id === change.permission))
      throw new Error('That choice does not exist.');
    const saved = await home.updateSettings(current => {
      // Only the changed half is written, so a choice made in another window at the same time is kept.
      const earlier = current.composer[identity] ?? { permission, profileId };
      current.composer[identity] = { profileId: change.profileId ?? earlier.profileId, permission: (change.permission as Selection['permission'] | undefined) ?? earlier.permission };
    });
    observedSelections = JSON.stringify(saved.composer);
    selectionChanged.fire(undefined);
    await home.describe();
    home.log('composer.selection', { agent: change.profileId, checks: change.permission });
  }

  /** Everyone that a composer offers: agents on this computer, the developer's own profiles, the team's, and nobody. */
  async function rows(selected: string): Promise<ComposerChoice[]> {
    const [here, shared, profiles] = await Promise.all([agents.list(), teamProfiles(), links.models.list()]);
    return [
      ...here.map(agent => ({ id: agent.id, label: agent.label, detail: agent.added ? agent.detail : 'Uses its own account, model and permissions', available: true, group: 'Coding agents' })),
      ...profiles.map(profile => ({ id: ownProfileId(profile.id), label: profile.label, detail: profile.detail, available: profile.available, group: 'Your providers' })),
      ...shared.map(item => ({
        id: `team.${item.id}`, label: item.name, group: `Shared by ${item.team}`, available: here.some(agent => agent.id === item.agentId),
        detail: here.some(agent => agent.id === item.agentId) ? item.detail : `${item.detail}. ${item.runtime} is not on this computer.`
      })),
      { ...localChoice, available: true, group: 'On this computer only' }
    ].map(item => ({ ...item, selected: item.id === selected }));
  }

  /** What a composer shows without opening a menu. */
  async function choices(identity: string, owner?: ProfileOwner) {
    const current = await selection(identity, owner);
    const listed = await rows(current.profileId);
    const chosen = listed.find(item => item.selected && item.available);
    const state = owner?.conversation ? agents.state(owner.conversation) : undefined;
    const known = state?.agent === current.agentId ? state : undefined;
    const mode = known?.modes.find(item => item.id === known.mode)?.label ?? known?.permission;
    return {
      agentId: current.agentId, agentCount: listed.filter(item => item.available && item.id !== localOnly).length, checks: current.permission, local: current.profileId === localOnly, mode, model: known?.model,
      permissionLabel: current.profileId === localOnly ? checkRights.find(item => item.id === current.permission)!.label : mode ?? `Set by ${chosen?.label ?? 'the agent'}`,
      profileAvailable: Boolean(chosen), profileId: current.profileId, profileLabel: chosen?.label ?? missingAgent
    };
  }

  /**
   * The permission menu: the modes that the agent itself offers, then what Alphanso may run. Looking at the modes starts
   * the agent's program, because only the agent knows them. No message is sent.
   */
  async function permissionRows(chosen: WorkspaceProject, owner: ProfileOwner & {
    resume?: string
  }): Promise<ComposerChoice[]> {
    const { agentId, permission } = await selection(chosen.identity, owner);
    const checks = checkRights.map(item => ({ ...item, available: true, group: 'Checks by Alphanso', selected: item.id === permission }));
    if (!agentId || !owner.conversation)
      return checks;
    const conversation = await agents.converse(owner.conversation, agentId, chosen.root, owner.resume);
    const { mode, modes, permission: words } = conversation.view();
    const group = `Permissions of ${conversation.agent.label}`;
    const offered = modes.map(item => ({ id: `mode.${item.id}`, label: item.label, detail: item.detail ?? '', available: true, group, selected: item.id === mode }));
    return [...(offered.length ? offered : [{ id: 'agent', label: words ?? 'Set in the agent', detail: 'This agent offers no modes here. It asks you in the conversation when it needs a permission.', available: false, group, selected: true }]), ...checks];
  }

  /** Changes the agent's own mode, in the agent, or what Alphanso may run. */
  async function choosePermission(chosen: WorkspaceProject, owner: ProfileOwner & {
    resume?: string
  }, choice: string): Promise<void> {
    if (!choice.startsWith('mode.'))
      return select(chosen.identity, { permission: choice });
    const { agentId } = await selection(chosen.identity, owner);
    if (!agentId || !owner.conversation)
      throw new AgentFailure('missing', 'Choose who answers first.');
    const conversation = await agents.converse(owner.conversation, agentId, chosen.root, owner.resume);
    await conversation.session.setMode(choice.slice('mode.'.length));
    selectionChanged.fire(undefined);
  }

  /** The selection to record with an investigation, under the name it has now. */
  async function strategy(identity: string, owner?: ProfileOwner): Promise<ProjectSessionStrategy> {
    const { checks, profileId, profileLabel } = await choices(identity, owner);
    return { profileId, profileLabel, permission: checks };
  }

  /** The agent and permission for the next new objective of a project, by the names the composer shows. */
  async function summary(identity: string): Promise<{
    agents: number;
    local: boolean;
    permissionLabel: string;
    profileAvailable: boolean;
    profileLabel: string
  }> {
    const { agentCount, local, permissionLabel, profileAvailable, profileLabel } = await choices(identity);
    return { agents: agentCount, local, permissionLabel, profileAvailable, profileLabel };
  }

  /**
   * Project paths for an `@` mention. An empty query lists the project root; a query ending in a folder lists that
   * folder's children so the developer can drill down to a file; anything else searches the whole project.
   */
  async function suggest(chosen: WorkspaceProject, query: string): Promise<{
    path: string;
    kind: 'file' | 'folder';
    self?: boolean
  }[]> {
    if (!vscode.workspace.isTrusted)
      return [];
    const index = await service.index(chosen);
    // Only what was read can be asked about, so pictures and other unread files are not offered.
    const paths = [...index.sources.keys()];
    const folders = new Set<string>();
    for (const path of paths) {
      for (let slash = path.indexOf('/'); slash > 0; slash = path.indexOf('/', slash + 1))
        folders.add(path.slice(0, slash));
    }
    const last = (path: string) => path.slice(path.lastIndexOf('/') + 1).toLowerCase();
    const slash = query.lastIndexOf('/');
    const directory = slash >= 0 ? query.slice(0, slash) : '';
    const partial = (slash >= 0 ? query.slice(slash + 1) : query).toLowerCase();
    if (!query || (slash >= 0 && folders.has(directory))) {
      const prefix = directory ? `${directory}/` : '';
      const childFolders = new Set<string>();
      const files: string[] = [];
      for (const path of paths) {
        if (!path.startsWith(prefix))
          continue;
        const rest = path.slice(prefix.length);
        const next = rest.indexOf('/');
        if (next < 0)
          files.push(path);
        else
          childFolders.add(prefix + rest.slice(0, next));
      }
      const children = [...[...childFolders].sort().map(path => ({ path, kind: 'folder' as const })), ...files.sort().map(path => ({ path, kind: 'file' as const }))]
        .filter(item => !partial || last(item.path).includes(partial))
        .sort((left, right) => Number(last(right.path).startsWith(partial)) - Number(last(left.path).startsWith(partial)));
      if (children.length)
        return [...(directory && !partial ? [{ path: directory, kind: 'folder' as const, self: true }] : []), ...children].slice(0, maximumChildren);
    }
    const needle = query.toLowerCase();
    const rank = (path: string): number => {
      const lower = path.toLowerCase();
      const name = last(path);
      return lower === needle ? 0 : name.startsWith(needle) ? 1 : lower.startsWith(needle) ? 2 : name.includes(needle) ? 3 : lower.includes(needle) ? 4 : -1;
    };
    return [...[...folders].map(path => ({ path, kind: 'folder' as const })), ...paths.map(path => ({ path, kind: 'file' as const }))]
      .map(item => ({ ...item, rank: rank(item.path) })).filter(item => item.rank >= 0)
      .sort((left, right) => left.rank - right.rank || left.path.length - right.path.length || left.path.localeCompare(right.path))
      .slice(0, maximumSuggestions).map(({ path, kind }) => ({ path, kind }));
  }

  async function model(chosen: WorkspaceProject, owner?: ProfileOwner) {
    const availability = voice.availability();
    return {
      ...await choices(chosen.identity, owner),
      voice: { available: availability.available, reason: availability.reason, state: voice.state(), installed: availability.installed, downloadMegabytes: Math.round(availability.downloadBytes / 1e6) }
    };
  }

  /** Everything Moesis and Alphanso keep in their home folders, with sizes and whether each area may be cleared. */
  function inventory() {
    return home.inventory(service.homes().alphanso.path);
  }

  /** Clears one disposable area after the developer confirmed it in Storage & activity. */
  async function clearStorage(id: string): Promise<void> {
    if (id === 'moesis.speech')
      voice.dispose();
    await home.clear(id, service.homes().alphanso.path);
    if (id !== 'moesis.logs')
      home.log('storage.cleared', { area: id });
  }

  return { agents, assign, choices, choosePermission, clearStorage, inventory, log: home.log, model, permissionRows, requireChoice, rows, select, selection, selectionChanged: selectionChanged.event, strategy, suggest, summary, voice };
}

export type ComposerService = ReturnType<typeof composerService>;

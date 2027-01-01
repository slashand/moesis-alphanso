import { channel } from 'node:diagnostics_channel';
import { join } from 'node:path';
import { suggest as suggestMentions } from '@moesis/alphanso/project-mentions';
import type { ProjectSession, ProjectSessionStrategy } from '@moesis/alphanso/project-workspace';
import { AgentFailure } from '@moesis/moesis/agents';
import { ownModes } from '@moesis/moesis/own-model';
import type { OwnMode } from '@moesis/moesis/own-model';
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
  problem?: string;
  direct?: {
    mode: OwnMode;
    model: string
  };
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
  /** The active local account boundary. */
  scope(): string;
  /** The program that offers the read-only project tools to an agent. */
  tools: Parameters<typeof codingAgents>[2];
  /** Work profiles of the developer's own providers. */
  models: OwnModels;
  /** Shared profiles of the developer's team that are valid now. */
  team(): Promise<readonly TeamProfileView[]>
}) {
  const home = clientHome(() => service.homes().moesis.path);
  const voice = dictation(() => join(service.homes().moesis.path, 'speech'));
  const agents = codingAgents(context, home, links.tools, links.models, links.scope);
  /** Carries the objective whose agent changed, or nothing when the change concerns the whole project. */
  const selectionChanged = new vscode.EventEmitter<string | undefined>();
  let observedSelections = '';
  context.subscriptions.push({ dispose: () => voice.dispose() }, selectionChanged, agents.changed(() => selectionChanged.fire(undefined)), links.models.changed(() => selectionChanged.fire(undefined)), vscode.window.onDidChangeWindowState(state => {
    // Another window may have changed the shared selection meanwhile.
    if (state.focused) {
      invalidate();
      void home.readSettings().then(({ composer }) => {
        const next = JSON.stringify(composer);
        if (observedSelections !== next)
          selectionChanged.fire(undefined);
        observedSelections = next;
      }).catch(() => undefined);
    }
  }));

  type Snapshot = Readonly<{
    settings: Awaited<ReturnType<typeof settings>>;
    here: Readonly<Awaited<ReturnType<typeof agents.list>>>;
    shared: readonly TeamProfileView[];
    profiles: Readonly<Awaited<ReturnType<typeof links.models.list>>>
  }>;
  type Notify = (data: Snapshot) => void;
  class InventoryChanged extends AgentFailure {}
  const trace = channel('moesis.inventory');
  let revision = 0;
  let workspaceEpoch = 0;
  const boundary = (identity: string, generation = revision) => JSON.stringify([identity, links.scope(), service.homes().moesis.path,
    vscode.env?.remoteName, vscode.workspace.isTrusted, workspaceEpoch, generation]);
  let cached: { key: string; expires: number; pending: Promise<Snapshot>; notify: Set<Notify> } | undefined;
  function invalidate() {
    revision++;
    cached = undefined;
  }
  context.subscriptions.push(agents.changed(invalidate), links.models.changed(invalidate),
    vscode.workspace.onDidChangeWorkspaceFolders(() => { workspaceEpoch++; invalidate(); }), vscode.workspace.onDidChangeConfiguration(invalidate));
  if (vscode.workspace.onDidGrantWorkspaceTrust)
    context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(invalidate));

  // Coalesce readers, never mutations. Only one workspace snapshot is retained per host.
  function profileInventory(identity: string, ticket?: number, notify?: Notify, fresh = false): Promise<Snapshot> {
    const key = boundary(identity);
    if (!fresh && cached?.key === key && cached.expires > Date.now()) {
      const hit = cached;
      if (notify)
        hit.notify.add(notify);
      trace.publish({ kind: 'cache', elapsed: 0, ticket });
      return hit.pending.then(snapshot => {
        if (key !== boundary(identity))
          throw new InventoryChanged('failed', 'The project or account changed.');
        return snapshot;
      }).finally(() => notify && hit.notify.delete(notify));
    }
    const listeners = new Set<Notify>();
    if (notify)
      listeners.add(notify);
    async function timed<T>(kind: string, run: () => Promise<T>) {
      const start = performance.now();
      try {
        return await run();
      } finally {
        trace.publish({ kind, elapsed: performance.now() - start, ticket });
      }
    }
    let partial: Snapshot | undefined;
    const prefs = timed('preferences', settings);
    const snapshot = async (patch: Partial<Snapshot>) => {
      const config = await prefs;
      partial = Object.freeze({ settings: config, here: [], shared: [], profiles: [], ...partial, ...patch });
      if (key === boundary(identity))
        for (const publish of listeners)
          publish(partial);
    };
    const pending = Promise.all([
      prefs.then(current => timed('local', () => agents.list(current))).then(here => snapshot({ here: Object.freeze(here) })),
      timed('shared', () => links.team()).catch(() => []).then(shared => snapshot({ shared: Object.freeze([...shared]) })),
      timed('own', () => links.models.list()).catch(() => []).then(profiles => snapshot({ profiles: Object.freeze(profiles) }))
    ]).then(() => {
      if (!partial || key !== boundary(identity))
        throw new InventoryChanged('failed', 'The available profiles changed. Open the menu again.');
      return partial;
    });
    if (!fresh) {
      // An unfinished refresh must not expire while readers are still waiting for it.
      const entry = cached = { key, expires: Infinity, pending, notify: listeners };
      pending.then(data => {
        entry.expires = Math.min(Date.now() + 5000, ...data.shared.map(item => item.expires ?? Infinity));
      }, () => {
        if (cached === entry)
          cached = undefined;
      });
    }
    return pending.finally(() => listeners.clear());
  }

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
    return selected(await profileInventory(identity, undefined, undefined, true), identity, owner);
  }

  function selected({ settings: { composer }, here, shared, profiles }: Snapshot, identity: string, owner?: ProfileOwner): Selection {
    const known = new Set([...here.map(agent => agent.id), ...profiles.filter(profile => profile.available).map(profile => ownProfileId(profile.id))]);
    const saved = composer[identity];
    const permission = saved?.permission ?? 'ask';
    const retired = (id: string | undefined) => !id || id === 'automatic';
    const usual = [...known][0] ?? localOnly;
    const own = ownChoice(owner);
    const profileId = !retired(own) ? own! : !retired(saved?.profileId) ? saved!.profileId : usual;
    const agentId = profileId.startsWith('team.') ? shared.find(item => `team.${item.id}` === profileId && (item.expires === undefined || item.expires > Date.now()))?.agentId : profileId;
    const profile = profiles.find(item => ownProfileId(item.id) === profileId);
    const problem = profile && !profile.available ? profile.detail : undefined;
    return { profileId, permission, problem, ...(profile?.available ? { direct: { mode: profile.mode, model: profile.model } } : {}), ...(agentId && agentId !== localOnly && known.has(agentId) ? { agentId } : {}) };
  }

  async function requireChoice(profileId: string): Promise<void> {
    if (profileId !== localOnly && !(await rows(profileId)).some(item => item.id === profileId && item.available))
      throw new Error('That agent or profile is not available.');
  }

  /** Pins this objective to its chosen profile independently of the project default. */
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
    const key = boundary(identity);
    const data = change.profileId && change.profileId !== localOnly ? await profileInventory(identity, undefined, undefined, true) : undefined;
    if (data && !listed(data, '').some(row => row.available && row.id === change.profileId))
      throw new AgentFailure('missing', 'That profile is no longer available.');
    const { permission, profileId } = data ? selected(data, identity) :
      (await settings()).composer[identity] ?? { permission: 'ask', profileId: 'automatic' };
    if (change.permission !== undefined && !checkRights.some(item => item.id === change.permission))
      throw new Error('That choice does not exist.');
    const saved = await home.updateSettings(current => {
      if (key !== boundary(identity) || !vscode.workspace.isTrusted)
        throw new AgentFailure('failed', 'The project or account changed.');
      // Only the changed half is written, so a choice made in another window at the same time is kept.
      const earlier = current.composer[identity] ?? { permission, profileId };
      current.composer[identity] = { profileId: change.profileId ?? earlier.profileId, permission: (change.permission as Selection['permission'] | undefined) ?? earlier.permission };
    });
    invalidate();
    observedSelections = JSON.stringify(saved.composer);
    selectionChanged.fire(undefined);
    await home.describe();
    home.log('composer.selection', { agent: change.profileId, checks: change.permission });
  }

  /** Everyone that a composer offers: agents on this computer, the developer's own profiles, the team's, and nobody. */
  async function rows(selected: string): Promise<ComposerChoice[]> {
    return listed(await profileInventory('', undefined, undefined, true), selected);
  }

  function listed({ here, shared, profiles }: Snapshot, selected: string): ComposerChoice[] {
    return [
      // An agent chooses its own model and reasoning. Moesis reads neither, and says where they are set.
      ...here.map(agent => ({ id: agent.id, label: agent.label, detail: `${agent.detail} · Model and reasoning are set in ${agent.label}`, available: true, group: 'Coding agents' })),
      ...profiles.map(profile => ({ id: ownProfileId(profile.id), label: profile.label, detail: profile.detail, available: profile.available, group: 'Your providers' })),
      ...shared.filter(item => item.expires === undefined || item.expires > Date.now()).map(item => ({
        id: `team.${item.id}`, label: item.name, group: `Shared by ${item.team}`, available: here.some(agent => agent.id === item.agentId),
        detail: here.some(agent => agent.id === item.agentId) ? item.detail : `${item.detail}. ${item.runtime} is not on this computer.`
      })),
      { ...localChoice, available: true, group: 'On this computer only' }
    ].map(item => ({ ...item, selected: item.id === selected }));
  }

  /** What a composer shows without opening a menu. */
  async function choices(identity: string, owner?: ProfileOwner) {
    const data = await profileInventory(identity);
    const current = selected(data, identity, owner);
    const options = listed(data, current.profileId);
    const chosen = options.find(item => item.selected);
    const state = owner?.conversation ? agents.current(owner.conversation, current.profileId)?.view() : undefined;
    const known = state?.agent === current.agentId ? state : undefined;
    const mode = known?.modes.find(item => item.id === known.mode)?.label ?? known?.permission ?? ownModes.find(item => item.id === current.direct?.mode)?.label;
    return {
      agentId: current.agentId, agentCount: options.filter(item => item.available && item.id !== localOnly).length, checks: current.permission, local: current.profileId === localOnly, mode, model: known?.model ?? current.direct?.model,
      permissionLabel: current.profileId === localOnly ? checkRights.find(item => item.id === current.permission)!.label : mode ?? `Set by ${chosen?.label ?? 'the agent'}`,
      profileAvailable: Boolean(chosen?.available), profileId: current.profileId, profileLabel: chosen ? chosen.label + (chosen.available ? '' : ' (unavailable)') : current.profileId ? 'Selected agent unavailable' : missingAgent
    };
  }

  /** Reads confirmed session state without starting a program or resuming a conversation. */
  async function permissionRows(chosen: WorkspaceProject, owner: ProfileOwner, ticket?: number): Promise<ComposerChoice[]> {
    const current = selected(await profileInventory(chosen.identity, ticket), chosen.identity, owner);
    const { agentId, permission, direct, profileId } = current;
    const checks = checkRights.map(item => ({ ...item, available: true, group: 'Checks by Alphanso', selected: item.id === permission }));
    if (!agentId || !owner.conversation)
      return checks;
    const session = agents.current(owner.conversation, profileId, chosen.root);
    const live = session?.agent.id === agentId ? session.view() : undefined;
    const modes = live?.modes ?? (direct ? ownModes : []);
    const group = 'Agent permissions';
    const offered: ComposerChoice[] = modes.map(item => ({
      id: 'mode.' + item.id, label: item.label, detail: item.detail ?? '', available: true, group, selected: item.id === (live?.mode ?? direct?.mode)
    }));
    if (!live && !direct)
      offered.push({ id: 'connect', label: 'Connect for agent permissions', detail: 'No live session. Start the agent without sending a message.', available: true, selected: false, group });
    else if (!offered.length)
      offered.push({ id: 'agent', label: live?.permission ?? 'Set in the agent', detail: 'This agent lets you change it only in its own settings. Your Moesis plan does not limit it.', available: false, selected: false, group });
    return [...offered, ...checks];
  }

  async function menuRows(chosen: WorkspaceProject, owner: ProfileOwner, ticket: number, offer?: (items: ComposerChoice[]) => void) {
    const render = (data: Snapshot) => listed(data, selected(data, chosen.identity, owner).profileId);
    const all = await profileInventory(chosen.identity, ticket, offer && (data => offer(render(data))));
    return render(all);
  }

  /** Only an explicit connect or direct-provider mode selection may open a session. */
  async function choosePermission(chosen: WorkspaceProject, owner: ProfileOwner & { resume?: string }, choice: string): Promise<void> {
    if (!choice.startsWith('mode.') && choice !== 'connect')
      return select(chosen.identity, { permission: choice });
    const { agentId, profileId, direct } = await selection(chosen.identity, owner);
    if (!agentId || !owner.conversation || !vscode.workspace.isTrusted)
      throw new AgentFailure('missing', 'Choose who answers first.');
    let conversation = agents.current(owner.conversation, profileId, chosen.root);
    if (choice === 'connect' || direct && !conversation)
      conversation = await agents.converse(owner.conversation, agentId, chosen.root, owner.resume, profileId);
    if (!conversation || conversation.agent.id !== agentId || conversation !== agents.current(owner.conversation, profileId, chosen.root))
      throw new AgentFailure('failed', 'This session is no longer available. Reopen Permissions.');
    if (choice === 'connect')
      return;
    const mode = choice.slice('mode.'.length);
    const current = await selection(chosen.identity, owner);
    if (!conversation.session.modes.some(item => item.id === mode) || current.agentId !== agentId || current.profileId !== profileId ||
      conversation !== agents.current(owner.conversation, profileId, chosen.root))
      throw new AgentFailure('failed', 'This mode is unavailable for the current agent. Reopen Permissions.');
    try {
      await conversation.session.setMode(mode);
    } finally {
      selectionChanged.fire(undefined);
    }
  }

  /** The selection to record with an investigation, under the name it has now. */
  async function strategy(identity: string, owner?: ProfileOwner): Promise<ProjectSessionStrategy> {
    const { checks, profileId, profileLabel } = await choices(identity, owner);
    return { profileId, profileLabel, permission: checks };
  }

  /** The agent and permission for the next new objective of a project, by the names the composer shows. */
  async function summary(identity: string, session?: ProjectSession): Promise<{
    agentId?: string;
    agents: number;
    local: boolean;
    permissionLabel: string;
    profileAvailable: boolean;
    profileId: string;
    profileLabel: string
  }> {
    const { agentCount, agentId, local, permissionLabel, profileAvailable, profileId, profileLabel } = await choices(identity, { session, conversation: `${identity}/${session?.id ?? 'sidebar'}` });
    return { agentId, agents: agentCount, local, permissionLabel, profileAvailable, profileId, profileLabel };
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
    return suggestMentions(index.sources.keys(), query, maximumChildren, maximumSuggestions);
  }

  async function model(chosen: WorkspaceProject, owner?: ProfileOwner) {
    const availability = voice.availability();
    const generation = revision;
    const scope = boundary(chosen.identity, generation);
    // A focus or profile notification can invalidate discovery during the first draw.
    // Re-read once for display only, never across a workspace, trust or account change.
    const display = await choices(chosen.identity, owner).catch(error => {
      if (!(error instanceof InventoryChanged) || revision === generation || scope !== boundary(chosen.identity, generation))
        throw error;
      return choices(chosen.identity, owner);
    });
    return {
      ...display,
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

  return { agents, assign, choices, invalidate, menuRows, revision: () => revision, choosePermission, clearStorage, inventory, log: home.log, model, permissionRows, requireChoice, rows, select, selection, selectionChanged: selectionChanged.event, strategy, suggest, summary, voice };
}

export type ComposerService = ReturnType<typeof composerService>;

import { projectBriefPreference } from './agent-conversation.js';
import { contextPreview, decodePreview } from './context-preview.js';
import type { ContextPreview } from './context-preview.js';
import { nodeExecutable } from './project-session-service.js';
import { handoffApplicability } from '@moesis/alphanso/project-workspace';
import { sessionHandoff } from './session-handoff.js';
import { decodeViewChoice } from './account.js';
import type { AccountService, ViewRole } from './account.js';
import { composerMenu, decodeAttachment, decodeComposerMenu } from './composer-menu.js';
import type { ComposerMenuRequest } from './composer-menu.js';
import type { ComposerService } from './composer-service.js';
import { decodePalette, openPalette } from './project-commands.js';
import type { PaletteRequest } from './project-commands.js';
import { editorAccess } from './editor-access.js';
import { WorkRefusal, decodeWorkRequest, failureText } from './project-work.js';
import type { ProjectWork, WorkRequest } from './project-work.js';
import { randomUUID } from 'node:crypto';
import { decidingRun } from '@moesis/alphanso/project-workspace';
import type { ProjectEvidence, ProjectSession, SavedAnswer } from '@moesis/alphanso/project-workspace';
import * as vscode from 'vscode';
import type { dictation, DictationEvent } from './dictation.js';
import { sidebarShell } from './overview-html.js';
import type { SidebarModel, SidebarObjective } from './overview-html.js';
import type { ProjectAttachment, ProjectSessionService, WorkspaceProject } from './project-session-service.js';
import { maximumMessageText } from './project-workspace.js';
import type { SubmissionResult } from './project-workspace.js';

/** Where the latest message of an objective stands. */
type Progress = {
  agent?: string;
  changed?: number;
  state: string
};

type OverviewAdapter = {
  service: ProjectSessionService;
  /** The agent and permission menus and the file list, shared with the project page. */
  composer: ComposerService;
  workspace: {
    followUp(project: WorkspaceProject, session: ProjectSession): Promise<{ id: string; text: string } | undefined>;
    staging(project: string, session: string): string | undefined;
    stage(project: string, session: string, turn: string, text: string, id: string): Promise<boolean>;
    ask(request: {
      requestId: string;
      project: string;
      text: string;
      attachment?: ProjectAttachment;
      reviewed?: unknown
    }): Promise<SubmissionResult>;
    newObjective(identity?: string): Promise<void>;
    blanks(identity: string): Promise<{
      tab: string;
      active: boolean;
      profile: string
    }[]>;
    changed: vscode.Event<void>;
    progress(project: WorkspaceProject, session: ProjectSession): Promise<Progress | undefined>;
    revealTab(tab: string): void;
    savedAnswers(identity: string): Promise<readonly SavedAnswer[]>;
    open(options?: {
      identity?: string
    }): Promise<void>;
    openSession(identity: string, sessionId: string, options?: {
      fresh?: boolean;
      reveal?: string
    }): Promise<void>;
    storage(identity?: string): Promise<void>;
  };
  /** The coding agent and permission for the next objective of a project, as the composer names them. */
  strategy(identity: string, session?: import('@moesis/alphanso/project-workspace').ProjectSession): Promise<{
    agentId?: string;
    profileId: string;
    agents: number;
    local: boolean;
    permissionLabel: string;
    profileAvailable: boolean;
    profileLabel: string
  }>;
  /** Who worked in a project, the latest first. */
  used(identity: string): Promise<NonNullable<SidebarModel['engine']>['used']>;
  openLegacy(taskId: string): Promise<unknown>;
  changed: vscode.Event<unknown>;
  // Older account adapters already include the full picker in the initial response.
  account: AccountService & { loadChoices?(): Promise<void> };
  work: ProjectWork;
  /** The engineering page, and how many new architecture changes it holds for a project. */
  engineering: {
    open(identity?: string): Promise<void>;
    alerts(identity: string): number;
    attention: vscode.Event<void>
  };
  /** The composer's voice input, shared with the project page: one microphone, held by whichever started it. */
  voice?: ReturnType<typeof dictation>;
};

/** The message contract accepted from the sidebar page. Everything else is ignored. */
type Request =
  | ContextPreview
  | WorkRequest
  | {
    type: 'handoff';
    id: string;
    project: string;
    ticket: number
  }
  | {
    type: 'accountChoices' | 'accountCancel' | 'accountLegal' | 'accountRefresh' | 'accountSignIn' | 'accountSignOut' | 'dismissError' | 'engineering' | 'openProject' | 'ready' | 'refreshIndex' | 'storage' | 'usage' | 'voiceInstall'
  }
  | {
    type: 'accountView';
    id: string | null;
    role?: ViewRole
  }
  | {
    type: 'voice';
    listen: boolean
  }
  | {
    type: 'addProject' | 'legacy' | 'project' | 'savedAnswer' | 'tab';
    id: string
  }
  | {
    type: 'session';
    id: string;
    fresh: boolean
  }
  | {
    type: 'newObjective'
  }
  | ComposerMenuRequest
  | PaletteRequest
  | {
    type: 'submit';
    stage?: string;
    session?: string;
    project: string;
    requestId: string;
    text: string;
    attachment?: ProjectAttachment;
    /** What the developer added to the message, as the page handed it over. The workspace checks it. */
    reviewed?: unknown
  };

const viewId = 'moesis.projectWorkspace';

function decodeRequest(value: unknown): Request | undefined {
  if (!value || typeof value !== 'object' || !('type' in value))
    return undefined;
  const message = value as Record<string, unknown>;
  switch (message.type) {
    case 'accountCancel':
    case 'accountLegal':
    case 'accountChoices':
    case 'accountRefresh':
    case 'accountSignIn':
    case 'accountSignOut':
    case 'dismissError':
    case 'engineering':
    case 'newObjective':
    case 'openProject':
    case 'ready':
    case 'refreshIndex':
    case 'storage':
    case 'usage':
    case 'voiceInstall':
      return { type: message.type };
    case 'accountView':
      return decodeViewChoice(message);
    case 'work':
      return decodeWorkRequest(message);
    case 'voice':
      return typeof message.listen === 'boolean' ? { type: 'voice', listen: message.listen } : undefined;
    case 'handoff':
      if (typeof message.id === 'string' && message.id.length <= 128 &&
        typeof message.project === 'string' && typeof message.ticket === 'number' && Number.isSafeInteger(message.ticket))
        return { type: 'handoff', id: message.id, project: message.project, ticket: message.ticket };
      return undefined;
    case 'addProject':
    case 'legacy':
    case 'project':
    case 'savedAnswer':
    case 'tab':
      return typeof message.id === 'string' && message.id.length <= 128 ? { type: message.type, id: message.id } : undefined;
    case 'session':
      return typeof message.id === 'string' && message.id.length <= 128 ? { type: 'session', id: message.id, fresh: message.fresh === true } : undefined;
    case 'contextPreview':
      return decodePreview(message);
    case 'composerMenu':
      return decodeComposerMenu(message);
    case 'palette':
      return decodePalette(message);
    case 'submit': {
      const attachment = message.attachment === undefined ? undefined : decodeAttachment(message.attachment);
      return typeof message.text === 'string' && message.text.length <= maximumMessageText && typeof message.project === 'string' && message.project.length <= 64 &&
        typeof message.requestId === 'string' && message.requestId.length <= 64 && (message.attachment === undefined || attachment)
        ? { type: 'submit', stage: typeof message.stage === 'string' ? message.stage : undefined, session: typeof message.session === 'string' ? message.session : undefined, project: message.project, requestId: message.requestId, text: message.text, attachment, reviewed: message.reviewed } : undefined;
    }
    default:
      return undefined;
  }
}

/** Where a message stands, in the words of the list. An objective that was only read needs none. */
function progressText(progress: Progress | undefined): string | undefined {
  if (!progress)
    return undefined;
  const { agent = 'Your agent', changed, state } = progress;
  const words: Record<string, string | undefined> = {
    asking: `${agent} waits for you`, blocked: 'Not sent. Open it to see why', completed: changed ? `${agent} changed ${changed} ${changed === 1 ? 'file' : 'files'}` : `Answered by ${agent}`, failed: `${agent} failed`,
    limit: `${agent} reached a limit`, 'not-sent': 'Not sent. Open it to see why', open: `${agent} went away. The end is unknown`, refused: `${agent} declined`, 'sign-in': `${agent} needs you to sign in`, starting: `Starting ${progress.agent ?? 'your agent'}`,
    stopped: 'Stopped', unknown: `${agent} went away. The end is unknown`, working: `${agent} is working`
  };
  return words[state];
}

function objectiveStatus(evidence: readonly ProjectEvidence[]): SidebarObjective['status'] {
  if (evidence.some(item => item.outcome === 'running'))
    return 'running';
  const outcomes = [...new Set(evidence.map(item => item.check.id))].map(id => decidingRun(evidence, id)!.outcome);
  if (outcomes.includes('failed'))
    return 'failed';
  return outcomes.length && outcomes.every(outcome => outcome === 'passed') ? 'passed' : 'open';
}

/**
 * The Activity Bar view: the selected project, its saved work, the Alphanso index and the account. It draws what is
 * already known at once and updates in place; it never waits for a project read or the network, and opening it has
 * no provider effects.
 */
export function registerOverview(context: vscode.ExtensionContext, adapter: OverviewAdapter): void {
  const { service } = adapter;
  let view: vscode.WebviewView | undefined;
  let posted = '';
  let latest: SidebarModel | undefined;
  let error = '';
  let pending = false;
  let collecting = false;
  let notice = '';
  // True while this sidebar holds the shared microphone; the project page holds it otherwise.
  let voiceHere = false;
  let submitting = false;

  /** Words and levels go to the page as they come; a state change or a failure redraws the whole model. */
  function hearVoice(event: DictationEvent): void {
    if (event.type === 'state') {
      if (event.state === 'idle')
        voiceHere = false;
      refresh();
      return;
    }
    if (event.type === 'error') {
      voiceHere = false;
      error = event.message;
      refresh();
      return;
    }
    void view?.webview.postMessage({ ...event, type: 'voice', kind: event.type });
  }

  function voiceView(): SidebarModel['voice'] {
    if (!adapter.voice)
      return undefined;
    const availability = adapter.voice.availability();
    return {
      available: availability.available, reason: availability.reason, installed: availability.installed,
      downloadMegabytes: Math.round(availability.downloadBytes / 1e6), state: adapter.voice.state(), here: voiceHere
    };
  }

  /** The name of the account site, or nothing while the setting is not valid. */
  function accountHost(): string | undefined {
    try {
      return new URL(adapter.account.site()).host;
    } catch {
      return undefined;
    }
  }

  async function collect(): Promise<SidebarModel> {
    const [projects, chosen, recent] = await Promise.all([service.projects(), service.project(), service.recentProjects().catch(() => [])]);
    const account = { ...adapter.account.current(), host: accountHost() };
    const managed: SidebarModel['managed'] = !editorAccess(account).managed
      ? { state: 'unavailable', message: 'Free local work uses your own agent or provider.' }
      : { state: 'unchecked', message: 'Open an objective to see the managed operations your account can use.' };
    const base = {
      brief: projectBriefPreference(context.globalState).enabled(), trusted: vscode.workspace.isTrusted, projects: projects.map(item => ({ identity: item.identity, name: item.name, root: item.root })), recent,
      account, managed, error: error || undefined, notice: notice || undefined, voice: voiceView()
    };
    if (!chosen)
      return { ...base, blanks: [], savedAnswers: [], objectives: [], objectivesAvailable: true, earlier: [] };
    service.noteShown(chosen);
    const signedIn = !['no-account', 'signing-in', 'checking'].includes(account.state);
    // Reading it here also refreshes an older answer in the background; the sidebar is drawn again when that changes.
    const work = adapter.work.view(chosen);
    const freeProject = signedIn && vscode.workspace.isTrusted ? adapter.work.answer(chosen) : undefined;
    const [blanks, savedAnswers, listed, earlier] = await Promise.all([
      adapter.workspace.blanks(chosen.identity), adapter.workspace.savedAnswers(chosen.identity).catch(() => []), service.list(chosen).catch(() => undefined), service.legacyObjectives(chosen).catch(() => [])
    ]);
    const objectives = await Promise.all((listed?.sessions ?? []).slice(0, 60).map(async (session): Promise<SidebarObjective> => {
      const passed = session.evidence.filter(item => item.outcome === 'passed').length;
      const progress = await adapter.workspace.progress(chosen, session).catch(() => undefined);
      return {
        id: session.id, progress: progressText(progress), waiting: ['starting', 'working'].includes(progress?.state ?? ''), asks: progress?.state === 'asking', objective: session.investigations.at(-1)?.question ?? session.objective, updatedUtc: session.updatedUtc, status: objectiveStatus(session.evidence),
        summary: session.evidence.length ? `${session.evidence.length} check run${session.evidence.length === 1 ? '' : 's'} · ${passed} passed` : undefined
      };
    }));
    const last = service.lastSession(chosen.identity);
    const active = listed?.sessions.find(item => item.id === last);
    const [strategy, used] = await Promise.all([adapter.strategy(chosen.identity, active).catch(() => undefined), adapter.used(chosen.identity).catch(() => [])]);
    const currentId = blanks.some(item => item.active) ? undefined : (objectives.find(item => item.id === last) ?? objectives.find(item => item.status === 'running'))?.id;
    const suggestion = active && currentId === active.id && !listed?.unreadable.length && vscode.workspace.isTrusted
      ? await adapter.workspace.followUp(chosen, active).catch(() => undefined) : undefined;
    return {
      ...base, project: { identity: chosen.identity, name: chosen.name, root: chosen.root }, index: service.indexView(chosen), freeProject, work, engineeringAlerts: adapter.engineering.alerts(chosen.identity),
      changes: vscode.workspace.isTrusted ? service.changesFor(chosen)?.length : undefined,
      staging: last && adapter.workspace.staging(chosen.identity, last),
      currentId, suggestion, tabMovesFocus: vscode.workspace.getConfiguration('editor').get('tabFocusMode', false) ||
        vscode.workspace.getConfiguration('editor').get<string>('accessibilitySupport') === 'on',
      blanks, savedAnswers: savedAnswers.map(({ id, model, profile, question, savedUtc, session }) => ({ id, model, profile, question, savedUtc, session })),
      objectives, objectivesAvailable: Boolean(listed), earlier: earlier.slice(0, 12),
      engine: strategy && { agentId: strategy.agentId, agents: strategy.agents, available: strategy.profileAvailable, local: strategy.local, permission: strategy.permissionLabel, profile: strategy.profileLabel, profileId: strategy.profileId, session: last ?? '', used: used.slice(0, 6) }
    };
  }

  function post(model: SidebarModel): void {
    latest = model;
    const serialized = JSON.stringify(model);
    if (!view || serialized === posted)
      return;
    posted = serialized;
    void view.webview.postMessage({ type: 'model', model });
  }

  /** Collect and post. A model that finished collecting is always shown, even when a newer one is already wanted. */
  function refresh(): void {
    if (!view?.visible)
      return;
    pending = true;
    if (collecting)
      return;
    collecting = true;
    void (async () => {
      try {
        while (view?.visible && pending) {
          pending = false;
          const requested: vscode.WebviewView = view;
          const model = await collect().catch((): SidebarModel | undefined => undefined);
          if (requested !== view)
            continue;
          if (model)
            post(model);
          else if (view)
            void view.webview.postMessage({ type: 'failed' });
        }
      } finally {
        collecting = false;
      }
    })();
  }

  async function submit(request: {
    requestId: string;
    project: string;
    text: string;
    attachment?: ProjectAttachment;
    reviewed?: unknown
  }): Promise<SubmissionResult> {
    submitting = true;
    try {
      return await adapter.workspace.ask(request);
    } catch {
      return { accepted: false, message: 'Delivery is uncertain. Check your saved objectives before sending again.' };
    } finally {
      submitting = false;
    }
  }

  async function handle(request: Request): Promise<void> {
    const chosen = await service.project();
    switch (request.type) {
      case 'contextPreview': {
        const preview = await contextPreview(service, chosen, request);
        if ((await service.project())?.identity === request.project)
          void view?.webview.postMessage(preview);
        return;
      }
      case 'newObjective':
        return adapter.workspace.newObjective(chosen?.identity);
      case 'submit': {
        const asked = view;
        if (request.stage !== undefined) {
          const accepted = Boolean(!request.attachment && request.reviewed === undefined && chosen && request.session && chosen.identity === request.project &&
            service.lastSession(request.project) === request.session &&
            await adapter.workspace.stage(request.project, request.session, request.stage, request.text, request.requestId).catch(() => false));
          void asked?.webview.postMessage({ type: 'submitted', requestId: request.requestId, accepted,
            message: accepted ? 'Staged locally. Open the conversation to review.' : 'Could not stage this text. Check the run and remove any attachment.' });
          return;
        }
        const result: SubmissionResult = submitting ? { accepted: false, message: 'Another investigation is still running.' }
          : chosen?.identity !== request.project ? { accepted: false, message: 'Another project is open now. Look at it, then send again.' }
            : await submit(request);
        void asked?.webview.postMessage({ type: 'submitted', requestId: request.requestId, accepted: result.accepted, message: result.message });
        return;
      }
      case 'composerMenu': {
        const asked = view;
        const last = chosen && service.lastSession(chosen.identity);
        const session = last ? await service.read(chosen!, last) : undefined;
        void asked?.webview.postMessage(await composerMenu(request, chosen, adapter.composer, service, chosen && session ? {
          profile: { session, conversation: chosen.identity + '/' + session.id },
          choose: async profileId => {
            await adapter.composer.select(chosen.identity, { profileId });
            await adapter.composer.assign(session.id, profileId);
          }
        } : undefined, update => void asked?.webview.postMessage(update)));
        return;
      }
      case 'palette':
        return openPalette(request, chosen?.identity);
      case 'openProject':
        return adapter.workspace.open({ identity: chosen?.identity });
      case 'handoff': {
        const respond = (detail: ReturnType<typeof sessionHandoff> | string) =>
          view?.webview.postMessage({ ...request, detail });
        try {
          if (!chosen || request.project !== chosen.identity || !vscode.workspace.isTrusted ||
            latest?.project?.identity !== chosen.identity || !latest.objectives.some(item => item.id === request.id))
            throw new Error();
          if (!await adapter.account.has('context.reconstruct')) {
            await respond('Handoff is unavailable for this account. Open the saved objective to continue.');
            return;
          }
          const session = await service.read(chosen, request.id);
          if (!session || session.project.identity !== chosen.identity || !vscode.workspace.isTrusted)
            throw new Error();
          const index = await service.index(chosen, true);
          const views = await service.evidenceViews(session, index);
          const applicability = await handoffApplicability(index, views, await nodeExecutable());
          const same = await service.read(chosen, session.id);
          if (same?.revision !== session.revision || (await service.project())?.identity !== chosen.identity ||
            !vscode.workspace.isTrusted || !await adapter.account.has('context.reconstruct'))
            throw new Error();
          const dirty = vscode.workspace.textDocuments.some(doc => doc.isDirty &&
            vscode.workspace.getWorkspaceFolder(doc.uri)?.uri.toString() === chosen.folder.toString());
          await respond(sessionHandoff(session, views, index.identity, dirty, applicability));
        } catch (failure) {
          await respond(failure instanceof WorkRefusal ? failure.message : 'Unable to confirm this objective. Refresh the project and try again.');
        }
        return;
      }
      case 'session':
        if (chosen)
          await adapter.workspace.openSession(chosen.identity, request.id, { fresh: request.fresh });
        return;
      case 'savedAnswer': {
        const saved = chosen && (await adapter.workspace.savedAnswers(chosen.identity)).find(item => item.id === request.id);
        if (saved)
          await adapter.workspace.openSession(chosen.identity, saved.session, { reveal: saved.id });
        return;
      }
      case 'tab':
        return adapter.workspace.revealTab(request.id);
      case 'project':
        await service.select(request.id);
        return;
      case 'addProject':
        return service.addProject(request.id);
      case 'refreshIndex':
        if (chosen)
          await service.refreshIndex(chosen);
        return;
      case 'storage':
        return adapter.workspace.storage(chosen?.identity);
      case 'engineering':
        return adapter.engineering.open(chosen?.identity);
      case 'usage':
        await vscode.commands.executeCommand('moesis.usage.open');
        return;
      case 'legacy':
        if (chosen && (await service.legacyObjectives(chosen)).some(item => item.id === request.id))
          await adapter.openLegacy(request.id);
        return;
      case 'accountSignIn':
        void adapter.account.signIn();
        return;
      case 'work':
        notice = await adapter.work.act(request, chosen) ?? '';
        return;
      case 'accountCancel':
        adapter.account.cancelSignIn();
        return;
      case 'accountChoices':
        return adapter.account.loadChoices?.();
      case 'accountRefresh':
        notice = (await adapter.account.recheck()).message;
        return;
      case 'accountView':
        await adapter.account.viewAs(request.id, request.role);
        return;
      case 'accountLegal':
        return adapter.account.openLegal('account/legal');
      case 'accountSignOut':
        return adapter.account.signOut();
      case 'dismissError':
        return;
      case 'voiceInstall':
        // The developer asked for the one-time speech model download from the sidebar composer.
        if (!adapter.voice)
          return;
        if (adapter.voice.state() !== 'idle')
          throw new Error('Voice input is busy. Try again when it has finished.');
        voiceHere = true;
        void adapter.voice.install(hearVoice);
        return;
      case 'voice':
        if (!adapter.voice)
          return;
        if (!request.listen) {
          if (voiceHere)
            adapter.voice.stop();
          return;
        }
        if (adapter.voice.state() !== 'idle')
          throw new Error(voiceHere ? 'Voice input is already starting.' : 'Voice input is in use in the project page. Stop it there first.');
        if (!vscode.workspace.isTrusted)
          throw new Error('Trust this workspace to use voice input.');
        voiceHere = true;
        try {
          await adapter.voice.start(hearVoice);
        } catch (failure) {
          voiceHere = false;
          throw failure;
        }
        return;
    }
  }

  /** Failures are shown in the sidebar itself, next to the action that caused them. */
  async function receive(value: unknown): Promise<void> {
    const request = decodeRequest(value);
    if (!request)
      return;
    if (request.type === 'ready') {
      // Attachment already requested a collection. Replay only this view's model
      // if it completed before the renderer subscribed, not a second disk scan.
      if (posted && latest) {
        posted = '';
        post(latest);
      } else if (!collecting)
        refresh();
      return;
    }
    if (request.type === 'composerMenu' || request.type === 'submit' || request.type === 'contextPreview')
      return handle(request).catch(() => undefined);
    const before = error + notice;
    error = '';
    notice = '';
    try {
      await handle(request);
    } catch (failure) {
      error = failureText(failure, 'Moesis could not complete that action.');
    }
    if (error + notice !== before || request.type === 'voice' || request.type === 'voiceInstall')
      refresh();
  }

  context.subscriptions.push(vscode.window.registerWebviewViewProvider(viewId, {
    resolveWebviewView(resolved) {
      view = resolved;
      posted = '';
      const media = (name: string) => resolved.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, 'media', name)).toString();
      resolved.webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')] };
      resolved.webview.html = sidebarShell(randomUUID().replaceAll('-', ''), resolved.webview.cspSource, {
        script: media('sidebar.js'), style: media('sidebar.css'), iconScript: media('icons.js'), workScript: media('project-work.js'), workStyle: media('project-work.css'), composerScripts: ['vendor/sax.js', 'project-mentions.js', 'reference-readers.js', 'alphanso-visual.js', 'project-references.js', 'project-composer.js'].map(media), composerStyle: media('project-composer.css'), moesis: media('moesis-icon.png'), alphanso: media('alphanso-title.svg')
      });
      resolved.webview.onDidReceiveMessage(receive, undefined, context.subscriptions);
      resolved.onDidChangeVisibility(() => refresh(), undefined, context.subscriptions);
      resolved.onDidDispose(() => {
        if (voiceHere)
          adapter.voice?.stop();
        voiceHere = false;
        if (view === resolved)
          view = undefined;
      }, undefined, context.subscriptions);
      refresh();
    }
  }, { webviewOptions: { retainContextWhenHidden: true } }),
    adapter.changed(refresh), adapter.account.changed(refresh), adapter.engineering.attention(refresh), service.changed(refresh), service.indexChanged(refresh), adapter.workspace.changed(refresh), adapter.composer.selectionChanged(refresh),
    vscode.commands.registerCommand('moesis.overviewRefresh', refresh),
    vscode.commands.registerCommand('moesis.openSidebar', () => vscode.commands.executeCommand(`${viewId}.focus`)),
    vscode.commands.registerCommand('moesis.storage', async () => adapter.workspace.storage((await service.project())?.identity)));
}

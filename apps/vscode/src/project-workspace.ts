import { decodeDeck, OnDeck } from './on-deck.js';
import type { DeckRequest, Destination } from './on-deck.js';
import { contextPreview, decodePreview } from './context-preview.js';
import type { ContextPreview } from './context-preview.js';
import { visibleWorkflow } from './composer-activity.js';
import type { AgentPlans } from './agent-plans.js';
import { randomUUID } from 'node:crypto';
import { AgentTurnStore, AnswerReceiptStore, checkKey, checkStandings, criterionStandings, decidingRun, maximumCriteria, objectiveIssue, projectAnswer, projectInsight, projectMapLocate, projectMapView, projectReview, smallTalk, versionRequest, workGuide } from '@moesis/alphanso/project-workspace';
import type { CriterionInput, ProjectCheckRecipe, ProjectIndex, ProjectMapView, ProjectSession, SavedAnswerStore } from '@moesis/alphanso/project-workspace';
import type { AgentStepResult } from '@moesis/alphanso';
import { projectFile } from '@moesis/workspace/project-source';
import * as vscode from 'vscode';
import { decodeViewChoice } from './account.js';
import type { AccountView, ViewRole } from './account.js';
import { managedReview } from './managed-review.js';
import type { ManagedTransport } from './managed-review.js';
import { agentConversations, projectBriefPreference, decodeTurn } from './agent-conversation.js';
import type { TurnExtras, TurnRequest, TurnSubject } from './agent-conversation.js';
import { composerMenu, decodeAttachment, decodeComposerMenu } from './composer-menu.js';
import type { ComposerMenuRequest } from './composer-menu.js';
import { localOnly } from './composer-service.js';
import { ownProfileId } from './coding-agents.js';
import { decodeReviewed, reviewedFor } from './reviewed-inputs.js';
import type { ReviewedBatch } from './reviewed-inputs.js';
import type { ComposerService } from './composer-service.js';
import type { DictationEvent } from './dictation.js';
import type { HandoffLine } from './engineering.js';
import { decodePalette, openPalette } from './project-commands.js';
import type { PaletteRequest } from './project-commands.js';
import { AttachmentChanged } from './project-session-service.js';
import type { EvidenceView, ProjectAttachment, ProjectSessionService, StorageFacts, WorkspaceProject } from './project-session-service.js';
import { editorAccess } from './editor-access.js';
import { colorsSetting, pageColors } from './page-colors.js';
import type { PageColors } from './page-colors.js';
import { picturesSent } from './project-pictures.js';
import type { Pictures } from './project-pictures.js';
import { historyOf, projectAtlas } from './project-atlas.js';
import { liveFacts } from './project-live.js';
import { projectSkills } from './project-skills.js';
import { WorkRefusal, decodeWorkRequest, failureText, refusalText } from './project-work.js';
import type { ProjectWork, WorkRequest } from './project-work.js';
import type { SharedWork } from './shared-work.js';
import type { RecentEdit, WorkIntelligence } from './work-intelligence.js';

const viewType = 'moesis.project';
const mapViewType = 'moesis.map';
const mapWidthKey = 'moesis.mapWidth.v1';
const openObjectivesKey = 'moesis.openObjectives.v1';
const maximumOpenObjectives = 60;
const maximumTitle = 36;
/** An edit counts as work under way on the map for this long. */
const activeMs = 2 * 60_000;
const groupCommands = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth'] as const;
const maximumCopiedText = 40_000;
export const maximumMessageText = 20_000;

/** `earlier`: a finished run whose inputs cannot be compared now, which is not the same as out of date. */
type CheckStatus = 'earlier' | 'failed' | 'not-run' | 'passed' | 'running' | 'stale' | 'unknown';
type CheckView = ProjectCheckRecipe & {
  status: CheckStatus;
  outcome?: string;
  evidenceId?: string;
  changed?: readonly string[]
};
type PanelState = {
  /** Names this tab for as long as it exists, also after a restart. */
  tab?: string;
  projectIdentity?: string;
  sessionId?: string;
  /** The coding agent chosen in a tab that has no message yet. */
  profileId?: string;
  scope?: string;
  storage?: boolean
};

/** What is kept of an open tab, so it returns with its own objective after a restart or a crash. */
type OpenObjective = Pick<PanelState, 'profileId' | 'projectIdentity' | 'sessionId'> & {
  /** The name on the tab, by which VS Code lists a tab that it did not draw yet. */
  title?: string
};

/**
 * A message as a composer sends it, with the project and objective for which it was typed. The answer names the same
 * `requestId`, so a page clears only the text that was really accepted.
 */
type Submission = {
  type: 'submit';
  project: string;
  requestId: string;
  revision?: number;
  session?: string;
  text: string;
  attachment?: ProjectAttachment;
  /** What the developer added to the message, as the page handed it over. It is checked before anything is done with it. */
  reviewed?: unknown;
  /** The developer left the handoff from the previous agent attached. */
  handoff?: boolean
};

/** How a submission ended. A message is for the composer; an accepted question needs none, because its answer is shown. */
export type SubmissionResult = {
  accepted: boolean;
  message?: string
};

/** The message contract accepted from the Moesis editor webview. Everything else is ignored. */
type Request =
  | {
    type: 'room';
    choice: string;
    project: string;
    session: string
  }
  | ContextPreview
  | DeckRequest
  | WorkRequest
  | ComposerMenuRequest
  | PaletteRequest
  | Submission
  | TurnRequest
  | {
    type: 'handoff';
    step: 'create' | 'list' | 'show';
    id?: string;
    project: string;
    revision: number;
    session: string
  }
  | {
    type: 'pane';
    detached: boolean
  }
  | {
    type: 'copy';
    text: string
  }
  | {
    type: 'saveAnswer';
    id: string;
    keep: boolean;
    project: string;
    session: string
  }
  | {
    type: 'followUp';
    choose: boolean
  }
  | {
    type: 'mapTarget';
    path: string
  }
  | {
    type: 'skill';
    create: boolean;
    id: string;
    project: string
  }
  | {
    type: 'addWebsite'
  }
  | {
    type: 'brief';
    on: boolean
  }
  | {
    type: 'mapWidth';
    width?: number
  }
  | {
    type: 'criterion';
    project: string;
    session: string;
    input: CriterionInput
  }
  | {
    type: 'atlas' | 'live';
    project: string
  }
  | {
    type: 'options' | 'sendReview' | 'recheckReview' | 'closeReview';
    project: string;
    session: string;
    revision: number;
    ticket: string;
    version: string
  }
  | {
    type: 'decision' | 'investigateFile';
    project: string;
    session: string;
    revision: number;
    scope: 'objective' | 'project';
    note?: string;
    value: string;
    watch?: string
  }
  | {
    type: 'approve';
    checkId: string
  }
  | {
    type: 'clearStorage';
    id: string
  }
  | {
    type: 'evidence';
    path: string
  }
  | {
    type: 'voice';
    listen: boolean
  }
  | {
    type: 'accountView';
    id: string | null;
    role?: ViewRole
  }
  | {
    type: 'accountChoices' | 'agentTerminal' | 'home' | 'newObjective'
  }
  | {
    type: 'project';
    identity: string
  }
  | {
    type: 'ready'
  }
  | {
    type: 'reveal';
    path: string
  }
  | {
    type: 'colors';
    value: PageColors
  }
  | {
    type: 'scope';
    scope: string
  }
  | {
    type: 'session';
    id: string;
    /** Asks for a tab of its own. */
    fresh: boolean
  }
  | {
    type: 'source';
    path: string;
    line?: number;
    /** Another open project that holds the file. */
    project?: string
  }
  | {
    type: 'voiceInstall'
  }
  | {
    type: 'storage';
    open: boolean
  };

function text(value: unknown, limit = maximumMessageText): value is string {
  return typeof value === 'string' && value.length <= limit;
}

function decodeRequest(value: unknown): Request | undefined {
  if (!value || typeof value !== 'object' || !('type' in value))
    return undefined;
  const message = value as Record<string, unknown>;
  switch (message.type) {
    case 'deck':
      return decodeDeck(message);
    case 'contextPreview':
      return decodePreview(message);
    case 'composerMenu':
      return decodeComposerMenu(message);
    case 'accountChoices':
      return { type: 'accountChoices' };
    case 'accountView':
      return decodeViewChoice(message);
    case 'work':
      return decodeWorkRequest(message);
    case 'palette':
      return decodePalette(message);
    case 'question':
      return decodeTurn(message);
    case 'room':
      return text(message.project, 64) && text(message.session, 36) && text(message.choice, 220) && /^(?:fresh|keep|look|window\..+)$/.test(message.choice)
        ? { type: 'room', choice: message.choice, project: message.project, session: message.session } : undefined;
    case 'handoff':
      return (message.step === 'create' || message.step === 'list' || message.step === 'show') && text(message.project, 64) && text(message.session, 36) &&
        Number.isSafeInteger(message.revision) && (message.id === undefined || text(message.id, 64))
        ? { type: 'handoff', step: message.step, id: message.id, project: message.project, revision: Number(message.revision), session: message.session } : undefined;
    case 'pane':
      return typeof message.detached === 'boolean' ? { type: 'pane', detached: message.detached } : undefined;
    case 'copy':
      return text(message.text, maximumCopiedText) ? { type: 'copy', text: message.text } : undefined;
    case 'saveAnswer':
      return text(message.id, 32) && typeof message.keep === 'boolean' && text(message.project, 64) && text(message.session, 36)
        ? { type: 'saveAnswer', id: message.id, keep: message.keep, project: message.project, session: message.session } : undefined;
    case 'followUp':
      return { type: 'followUp', choose: message.choose === true };
    case 'addWebsite':
      return { type: 'addWebsite' };
    case 'brief':
      return typeof message.on === 'boolean' ? { type: 'brief', on: message.on } : undefined;
    case 'mapWidth':
      return message.width === undefined || Number.isSafeInteger(message.width) && Number(message.width) >= 200 && Number(message.width) <= 10_000
        ? { type: 'mapWidth', width: message.width as number | undefined } : undefined;
    case 'criterion':
      return text(message.project, 64) && text(message.session, 36) && (message.id === undefined || text(message.id, 36)) && (message.text === undefined || text(message.text, 300)) &&
        (message.check === undefined || text(message.check, 200)) && (message.met === undefined || typeof message.met === 'boolean')
        ? { type: 'criterion', project: message.project, session: message.session, input: { id: message.id, text: message.text, check: message.check || undefined, met: message.met } } : undefined;
    case 'atlas':
    case 'live':
      return text(message.project, 64) ? { type: message.type, project: message.project } : undefined;
    case 'skill':
      return typeof message.create === 'boolean' && text(message.id, 64) && text(message.project, 64) ? { type: 'skill', create: message.create, id: message.id, project: message.project } : undefined;
    case 'mapTarget':
      return text(message.path, 1024) ? { type: 'mapTarget', path: message.path } : undefined;
    case 'options':
    case 'sendReview':
    case 'recheckReview':
    case 'closeReview':
      if (text(message.project, 64) && text(message.session, 36) && Number.isSafeInteger(message.revision) &&
        text(message.ticket, 36) && text(message.version, 64))
        return {
          type: message.type, project: message.project, session: message.session, revision: Number(message.revision),
          ticket: message.ticket, version: message.version
        };
      return undefined;
    case 'investigateFile':
    case 'decision':
      if (text(message.project, 64) && text(message.session, 36) && Number.isSafeInteger(message.revision) &&
        (message.scope === 'objective' || message.scope === 'project') && (message.note === undefined || text(message.note, 36)) &&
        (message.watch === undefined || text(message.watch, 100)) && text(message.value, message.type === 'decision' ? 500 : 1024))
        return {
          type: message.type, project: message.project, session: message.session, revision: Number(message.revision),
          scope: message.scope, note: message.note, value: message.value, watch: message.watch
        };
      return undefined;
    case 'agentTerminal':
    case 'ready':
    case 'home':
    case 'newObjective':
    case 'voiceInstall':
      return { type: message.type };
    case 'clearStorage':
      return text(message.id, 120) ? { type: message.type, id: message.id } : undefined;
    case 'voice':
      return typeof message.listen === 'boolean' ? { type: 'voice', listen: message.listen } : undefined;
    case 'approve':
      return text(message.checkId, 64) && /^[a-f0-9]{64}$/.test(message.checkId) ? { type: 'approve', checkId: message.checkId } : undefined;
    case 'project':
      return text(message.identity, 64) ? { type: 'project', identity: message.identity } : undefined;
    case 'session':
      return text(message.id, 36) ? { type: 'session', id: message.id, fresh: message.fresh === true } : undefined;
    case 'colors':
      return message.value === 'editor' || message.value === 'moesis' ? { type: 'colors', value: message.value } : undefined;
    case 'scope':
      return text(message.scope, 1024) ? { type: 'scope', scope: message.scope } : undefined;
    case 'source':
      return text(message.path, 1024) && (message.line === undefined || Number.isSafeInteger(message.line)) && (message.project === undefined || text(message.project, 64))
        ? { type: 'source', path: message.path, line: message.line as number | undefined, project: message.project } : undefined;
    case 'storage':
      return typeof message.open === 'boolean' ? { type: 'storage', open: message.open } : undefined;
    case 'submit': {
      const attachment = message.attachment === undefined ? undefined : decodeAttachment(message.attachment);
      return text(message.text) && text(message.project, 64) && text(message.requestId, 64) && (message.session === undefined || text(message.session, 36)) &&
        (message.revision === undefined || Number.isSafeInteger(message.revision)) && (message.attachment === undefined || attachment)
        ? { type: 'submit', project: message.project, requestId: message.requestId, revision: message.revision as number | undefined, session: message.session, text: message.text, attachment, reviewed: message.reviewed, handoff: message.handoff === true } : undefined;
    }
    case 'evidence':
    case 'reveal':
      return text(message.path, 4096) ? { type: message.type, path: message.path } : undefined;
    default:
      return undefined;
  }
}

/** The question as a tab can show it: whole words, with a sign where it was cut. */
function shortTitle(question: string): string {
  const line = question.replace(/\s+/g, ' ').trim();
  if (line.length <= maximumTitle)
    return line;
  const cut = line.slice(0, maximumTitle);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), maximumTitle / 2)).trimEnd()}…`;
}

/** The size and delay that the developer set for the borders of VS Code, so the one on this page behaves the same. */
function sashSettings() {
  const settings = vscode.workspace.getConfiguration('workbench.sash');
  const bounded = (value: unknown, usual: number, least: number, most: number) => typeof value === 'number' ? Math.min(most, Math.max(least, value)) : usual;
  return { size: bounded(settings.get('size'), 4, 1, 20), delay: bounded(settings.get('hoverDelay'), 300, 0, 2000) };
}

function checkViews(recipes: readonly ProjectCheckRecipe[], evidence: readonly EvidenceView[]): CheckView[] {
  return recipes.map(recipe => {
    const latest = decidingRun(evidence, recipe.id);
    if (!latest)
      return { ...recipe, status: 'not-run' };
    const status: CheckStatus = latest.outcome === 'running' ? 'running' : latest.outcome === 'unknown' ? 'unknown'
      : latest.applicability.state === 'unavailable' ? 'earlier' : latest.applicability.state !== 'current' ? 'stale' : latest.outcome;
    return { ...recipe, status, outcome: latest.outcome, evidenceId: latest.id, changed: latest.applicability.changed };
  });
}

/** The state of a check in the words that a question sends. Only passed and failed are results for the current files. */
const checkWords: Record<CheckStatus, string> = {
  earlier: 'ran earlier, not compared with the current files', failed: 'failed', 'not-run': 'not run', passed: 'passed', running: 'running', stale: 'out of date', unknown: 'outcome unknown'
};

/** The plan as a page names it, with what this person may see Moesis as. Nothing while there is no account or its answer is still on the way. */
const planOf = ({ pictures, plan, state, viewAs }: AccountView) => plan
  ? { name: viewAs?.viewing ? viewAs.name ?? plan : plan, viewing: Boolean(viewAs?.viewing), choices: viewAs, assigned: picturesSent(pictures), settled: state !== 'checking' && (state !== 'service-unavailable' || Boolean(viewAs)) } : undefined;

const latestQuestion = (session: ProjectSession) => session.investigations.at(-1)?.question ?? session.objective;

function highlight(view: ProjectMapView, session: ProjectSession | undefined, checks: readonly CheckView[]) {
  const latest = session?.investigations.at(-1);
  const locate = (path: string) => projectMapLocate(view, path);
  const nodes = (paths: Iterable<string>) => [...new Set([...paths].map(locate).filter((id): id is string => Boolean(id)))];
  if (!latest)
    return { findings: [], impact: [], impactEdges: [], pending: [], verified: [], failed: [], stale: [] };
  const statusNodes = (status: CheckStatus[]) => nodes(checks.filter(check => status.includes(check.status)).map(check => check.testPath ?? '').filter(Boolean));
  const impactEdges = latest.report.impact.map(item => [locate(item.path), locate(item.via)] as const)
    .filter((pair): pair is readonly [string, string] => Boolean(pair[0] && pair[1] && pair[0] !== pair[1]));
  return {
    findings: nodes(latest.report.findings.map(item => item.path)),
    impact: nodes(latest.report.impact.map(item => item.path)),
    impactEdges: [...new Map(impactEdges.map(pair => [pair.join('\n'), pair])).values()],
    pending: statusNodes(['not-run', 'unknown', 'running']),
    verified: statusNodes(['passed']),
    failed: statusNodes(['failed']),
    stale: statusNodes(['stale'])
  };
}

/** A program as the developer's own shell starts it. A path with spaces needs quotes, and PowerShell then a call sign. */
function terminalCommand(command: string): string {
  if (!/\s/.test(command))
    return command;
  return `${/pwsh|powershell/i.test(vscode.env.shell) ? '& ' : ''}"${command.replaceAll('"', '')}"`;
}

/** Where agents work now on the part of the project that the map shows. */
function activeNodes(view: ProjectMapView, edits: readonly RecentEdit[]): string[] {
  const recent = edits.filter(item => Date.now() - Date.parse(item.at) < activeMs).map(item => projectMapLocate(view, item.path));
  return [...new Set(recent.filter((id): id is string => Boolean(id)))];
}

function shell(webview: vscode.Webview, extension: vscode.Uri, nonce: string, pane: 'main' | 'map'): string {
  const media = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(extension, 'media', name)).toString();
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; img-src ${webview.cspSource}; style-src ${webview.cspSource}; font-src ${webview.cspSource}; script-src 'nonce-${nonce}' 'strict-dynamic'; worker-src blob:">
  <link rel="stylesheet" href="${media('project-workspace.css')}"><link rel="stylesheet" href="${media('project-live.css')}"><link rel="stylesheet" href="${media('project-work.css')}"><link rel="stylesheet" href="${media('project-composer.css')}"><link rel="stylesheet" href="${media('project-atlas.css')}"><title>Moesis</title></head>
  <body data-colors="${pageColors()}" data-platform="${process.platform === 'darwin' ? 'mac' : 'other'}"><div id="app" data-pane="${pane}" data-logo="${media('moesis-icon.png')}" aria-live="polite"><div class="top-progress" role="progressbar" aria-label="Loading the project"></div><p class="loading">Loading the project…</p></div>
  <script defer nonce="${nonce}" src="${media('icons.js')}"></script>
  <script defer nonce="${nonce}" src="${media('project-work.js')}"></script>
  <script defer nonce="${nonce}" src="${media('vendor/sax.js')}"></script>
  <script defer nonce="${nonce}" src="${media('project-mentions.js')}"></script>
  <script defer nonce="${nonce}" src="${media('reference-readers.js')}"></script>
  <script defer nonce="${nonce}" src="${media('alphanso-visual.js')}"></script>
  <script defer nonce="${nonce}" src="${media('project-references.js')}"></script>
  <script defer nonce="${nonce}" src="${media('project-composer.js')}"></script>
  <script defer nonce="${nonce}" src="${media('project-turn.js')}"></script>
  <script defer nonce="${nonce}" src="${media('vendor/d3.min.js')}"></script>
  <script defer nonce="${nonce}" src="${media('atlas-analysis.js')}"></script>
  <script defer nonce="${nonce}" src="${media('atlas-space.js')}"></script>
  <script defer nonce="${nonce}" src="${media('atlas-plots.js')}"></script>
  <script defer nonce="${nonce}" src="${media('project-path.js')}"></script>
  <script defer nonce="${nonce}" src="${media('project-atlas.js')}"></script>
  <script defer nonce="${nonce}" src="${media('project-live.js')}"></script>
  <script defer nonce="${nonce}" src="${media('project-results.js')}"></script>
  <script defer nonce="${nonce}" src="${media('project-workspace.js')}"></script>
  </body></html>`;
}

/** The Moesis editor: a conversation with the developer's own agent, the evidence about its work and the project map. */
export function registerProjectWorkspace(context: vscode.ExtensionContext, service: ProjectSessionService, composer: ComposerService, transport: ManagedTransport, shared: Pick<SharedWork, 'changed' | 'confirmedGuidance' | 'guidance'>, work: ProjectWork, links: {
  /** Saved handoffs, once the engineering page is registered. */
  handoffs(): HandoffLine | undefined;
  intelligence: WorkIntelligence;
  /** How the plan in use draws each picture of a project. */
  pictures(): Pictures;
  scope(): string;
  workflow: AgentPlans['workflow'];
  /** Refresh the selector, without changing any authorization. */
  loadChoices?(): Promise<void>;
  /** The account as it is known now. */
  plan(): AccountView;
  /** Sees Moesis as a plan or a member has it. The service decides who may. */
  viewAs(id: string | null, role?: ViewRole): Promise<void>;
  /** Answers that the developer chose to keep. */
  savedAnswers(): SavedAnswerStore
}) {
  // The same webview delivery can arrive twice. Keep only opaque submission identifiers.
  const submitted = new Set<string>();
  function firstDelivery(id: string): boolean {
    if (submitted.has(id))
      return false;
    if (submitted.size >= 1024)
      submitted.delete(submitted.values().next().value!);
    submitted.add(id);
    return true;
  }

  const dirtyState = new WeakMap<vscode.TextDocument, boolean>();
  const panels = new Set<PanelController>();
  let listening: PanelController | undefined;
  const changed = new vscode.EventEmitter<void>();
  let ending = false;
  let uses = 0;
  const renderAll = () => {
    for (const panel of panels)
      panel.render();
    changed.fire();
  };
  const { intelligence } = links;
  const { agents } = composer;
  const openObjectives = () => context.workspaceState.get<Record<string, OpenObjective>>(openObjectivesKey) ?? {};
  let keeping: Promise<unknown> = Promise.resolve();

  /** Keeps what a tab shows, or forgets a tab that was closed. Writes follow each other, so none overtakes a newer one. */
  function keepTab(tab: string, shown: OpenObjective | undefined): void {
    keeping = keeping.then(() => {
      const { [tab]: known, ...others } = openObjectives();
      if (JSON.stringify(known) === JSON.stringify(shown))
        return undefined;
      return context.workspaceState.update(openObjectivesKey, Object.fromEntries([...Object.entries(others).slice(1 - maximumOpenObjectives), ...(shown ? [[tab, shown]] : [])]));
    }).catch(() => undefined);
  }
  const unsaved = (project: WorkspaceProject) => vscode.workspace.textDocuments.some(doc => doc.isDirty &&
    vscode.workspace.getWorkspaceFolder(doc.uri)?.uri.toString() === project.folder.toString());

  /** An objective with the project as it is saved now and the current state of its checks. */
  async function subjectOf(project: WorkspaceProject, session: ProjectSession, index: ProjectIndex | undefined, evidence?: readonly EvidenceView[]): Promise<TurnSubject> {
    const views = evidence ?? await service.evidenceViews(session, unsaved(project) ? undefined : index);
    const checks = checkViews(session.investigations.at(-1)?.checks.recipes ?? [], views);
    return { project, session, index, checks: checks.map(({ label, status }) => ({ label, state: checkWords[status] })) };
  }

  let turnStore: AgentTurnStore | undefined;
  let turnHome = '';
  const { choice, enabled: briefs, set: shareBrief } = projectBriefPreference(context.globalState);
  const skills = projectSkills(context);
  const moving = new Map<string, NodeJS.Timeout>();
  const deck = new OnDeck(context.workspaceState);
  const turns = agentConversations({
    deck,
    async after({ project, session }, next, text) {
      const visible = () => [...panels].find(panel => panel.panel.visible && panel.state.sessionId === session.id && panel.state.projectIdentity === project.identity);
      const selected = await composer.selection(project.identity, { session });
      if (!visible() || turns.waiting(session.id) || next.target.scope !== links.scope() || selected.profileId !== next.target.profile ||
        selected.permission !== next.target.permission || selected.agentId !== next.target.agent || !vscode.workspace.isTrusted || !work.permitted(project))
        return false;
      const current = await service.read(project, session.id);
      if (!current || current.investigations.at(-1)?.id !== session.investigations.at(-1)?.id)
        return false;
      const result = await investigate({ project: project.identity, session: session.id, revision: current.revision, text });
      const controller = visible();
      if (!controller || !result.session || next.target.scope !== links.scope() || turns.waiting(session.id))
        return false;
      answer(controller, project, result.session, {}, next);
      return true;
    },
    permitted: project => work.permitted(project),
    agents, briefs, choice, composer, scope: links.scope, refresh: renderAll, working: intelligence.working,
    async guide({ index, project, session }, earlier) {
      // A transient index failure between investigation and dispatch gets one local readiness check.
      if (!index)
        index = await service.index(project).catch(() => undefined);
      const changes = service.changesFor(project) ?? [];
      const question = session.investigations.at(-1)!.question;
      const history = index && !versionRequest(question) ? await historyOf(project, index) : undefined;
      return index && workGuide(index, {
        pairs: history?.pairs,
        changes, earlier: session.investigations.filter(item => !item.renewed).slice(0, -1).map(item => item.question), question, turns: earlier,
        recorded: [...session.evidence].reverse().flatMap(({ check, durationMs }) => durationMs === undefined ? [] : [{ display: check.display, ms: durationMs }])
      });
    },
    moved(project) {
      if (!moving.has(project))
        moving.set(project, setTimeout(() => {
          moving.delete(project);
          for (const panel of panels)
            panel.follow(project);
        }, 200));
    },
    handoff: async (project, session, recipient, turns) => links.handoffs()?.pass(project, session, recipient, turns),
    receipts: () => new AnswerReceiptStore(service.homes().alphanso.path),
    report: ({ checks, project, session, index }, turn) => intelligence.report(project, session, turn, JSON.stringify([index?.identity, session.criteria, checks.map(check => check.state)])),
    stream(project, session) {
      for (const panel of panels)
        panel.stream(project, session);
    },
    async subject(project, sessionId) {
      const index = await service.index(project, true);
      const session = await service.read(project, sessionId);
      return session && subjectOf(project, session, index);
    },
    turns() {
      const home = service.homes().alphanso.path;
      if (!turnStore || turnHome !== home)
        turnStore = new AgentTurnStore(turnHome = home);
      return turnStore;
    }
  });

  /** The conversation of a page with its agent: that of its objective, or the one that a new objective will take over. */
  const conversationOf = (identity: string, state: PanelState) => `${identity}/${state.sessionId ?? state.tab}`;

  /**
   * Keeps a typed message in a new objective, or in the one named by `session`, with what Alphanso finds for it. Both
   * composers use it. Without an agent Alphanso is the only reader, so only then it asks for words it can search.
   */
  async function investigate(request: Omit<Submission, 'requestId' | 'type'>, profileId?: string): Promise<SubmissionResult & {
    /** What the developer added, checked and addressed to who answers now. */
    reviewed?: ReviewedBatch;
    session?: ProjectSession
  }> {
    const refused = (message: string): SubmissionResult => ({ accepted: false, message });
    if (!request.text.trim())
      return refused('Write a message first.');
    try {
      const chosen = await service.project(request.project);
      if (!chosen)
        return refused('That project is no longer open in this window.');
      if (!vscode.workspace.isTrusted)
        return refused('Trust this workspace to let Alphanso read the project.');
      const continuing = request.session ? await service.read(chosen, request.session) : undefined;
      if (request.session && continuing?.revision !== request.revision)
        return refused('This objective changed meanwhile. Look at it, then send again.');
      const owner = { profileId, session: continuing };
      const selection = await composer.selection(chosen.identity, owner);
      // Added files are checked before the message is saved, so a refusal leaves the text and the files in the box.
      const reviewed = request.reviewed === undefined ? undefined : decodeReviewed(request.reviewed);
      if (request.reviewed !== undefined) {
        if (!reviewed)
          return refused('The added files could not be checked, so nothing was sent. Remove them and add them again.');
        if (/(?:^|\s)@(?:alphanso|moesis)\b/i.test(request.text))
          return refused('A message for Alphanso stays on this computer and takes no files. Remove the files, or the @alphanso.');
        if (selection.profileId === localOnly)
          return refused('Local only is chosen, so nobody would receive the files. Choose who answers, or remove the files.');
        if (!reviewedFor(reviewed, chosen.identity, continuing?.id, selection, localOnly))
          return refused('Who answers changed just now, so nothing was sent. Look at who answers, then send again.');
        if (reviewed.parts.some(part => part.pdf !== undefined) && selection.agentId?.startsWith(ownProfileId('')))
          return refused('A PDF goes to a coding agent as a copy saved in the project. A provider profile cannot open that copy. Remove the PDF, or choose a coding agent.');
      }
      if (selection.profileId === localOnly) {
        const reply = request.attachment ? undefined : smallTalk(request.text);
        if (reply)
          return { accepted: true, message: reply };
        const issue = objectiveIssue(request.text);
        if (issue)
          return refused(issue);
      }
      const began = Date.now();
      const session = await service.investigate(chosen, request.session, request.text, await composer.strategy(chosen.identity, owner), { attachment: request.attachment });
      const latest = session.investigations.at(-1);
      composer.log('investigation.completed', { milliseconds: Date.now() - began, findings: latest?.report.findings.length, checks: latest?.checks.recipes.length });
      return { accepted: true, reviewed, session };
    } catch (error) {
      const known = error instanceof WorkRefusal ? refusalText(error) : error instanceof AttachmentChanged ? error.message : undefined;
      const message = known ?? 'The message could not be saved, so it was not sent. Look at the saved objectives before you send it again.';
      composer.log('action.failed', { action: 'submit', message: known ?? (error instanceof Error ? error.message : String(error)) });
      return refused(message);
    }
  }

  /** Hands a submitted message to the chosen agent and shows how it goes on the page of its objective. */
  function answer(controller: PanelController, project: WorkspaceProject, session: ProjectSession, { attachment, handoff = false, reviewed }: Pick<Submission, 'attachment'> & {
    handoff?: TurnExtras['handoff'];
    reviewed?: ReviewedBatch
  } = {}, followUp?: TurnExtras['followUp']): void {
    const sharing = briefs();
    const here = () => panels.has(controller) && controller.panel.visible && controller.state.projectIdentity === project.identity && controller.state.sessionId === session.id;
    void (async () => {
      const subject = await subjectOf(project, session, await service.index(project).catch(() => undefined));
      await turns.submit(subject, { followUp, brief: sharing, files: attachment ? [attachment.path] : [], handoff, reviewed }, here, () => controller.present());
    })().catch(error => {
      if (here())
        controller.fail(error);
    }).finally(renderAll);
  }

  // A single fresh read serves the entire queue. Both composers use the same turn-scoped choice.
  async function checkDrafts(chosen: WorkspaceProject, request: DeckRequest, target: Destination | undefined, here: () => boolean) {
    const automatic = request.action !== 'local';
    const scope = { project: chosen.identity, session: request.session, scope: links.scope() };
    const valid = () => here() && vscode.workspace.isTrusted && work.permitted(chosen) && scope.scope === links.scope() &&
      target === turns.destination(scope.project, scope.session) && (target?.turn ?? '') === request.turn &&
      (!automatic || deck.assisting(target));
    if (!valid())
      return false;
    const items = deck.view(scope, target).filter(item =>
      (item.state === 'held' || item.state === 'waiting') && (target ? item.active : !automatic) &&
      (request.action === 'assist' || (item.id === request.id && item.revision === (automatic ? 1 : request.revision))));
    if (!items.length)
      return false;
    // Withdraw a manual injection before the first read. A simultaneous pickup may already own it.
    if (!automatic && items[0].state === 'waiting') {
      if (!await deck.change(scope, request, target) || !valid())
        return false;
      items[0].revision++;
      renderAll();
    }
    const index = !unsaved(chosen) && service.indexView(chosen).state !== 'withheld'
      ? await service.index(chosen, true).catch(() => undefined) : undefined;
    if (!valid())
      return false;
    const results = items.map(({ id, revision, text }) => {
      const item = { id, revision, text };
      if (unsaved(chosen))
        return { ...item, advice: 'Save your edits before asking Alphanso to check the project again.' };
      if (!index || service.indexView(chosen).state === 'withheld')
        return { ...item, advice: 'Alphanso could not read the saved project. Try again when the index is available.' };
      const insight = projectInsight(index, text);
      const citation = '\n' + insight.scope + ' · ' + index.identity.slice(0, 10);
      if (insight.local)
        return { ...item, answer: insight.local + citation };
      if (insight.hint)
        return { ...item, advice: insight.hint + citation };
      const explanation = index.partial ? 'The saved index is incomplete.' : 'The saved files do not establish an answer.';
      const leads = insight.sources.slice(0, 2).map(source => source.path + ':' + source.line);
      return { ...item, advice: explanation + (leads.length ? ' Possible matches include ' + leads.join(' and ') + '.' + citation : '') };
    });
    return deck.review(scope, target, results, automatic, () => valid() &&
      (!index || !unsaved(chosen) && service.indexView(chosen).facts?.identity === index.identity));
  }

  class PanelController {
    private readonly assessments = managedReview(transport);
    private busy = '';
    private error = '';
    private notice = '';
    private rendering: Promise<void> = Promise.resolve();
    private scheduled = false;
    private collecting = false;
    private firstDraw = true;
    private subscribed = false;
    private deliverFirst?: () => boolean;
    private showDraft?: () => void;
    private stale = false;
    /** Orders the tabs of a project by the time at which they were last in front. */
    public used = ++uses;
    /** A saved answer to bring into view. The page follows each ticket once, also when it was not ready for the first drawing. */
    private reveal: {
      id: string;
      ticket: string
    } | undefined;
    /** A file to show on the map, which is in another tab. */
    private target: {
      path: string;
      ticket: string
    } | undefined;
    /** The second tab that holds the map of this page, while it is detached. */
    private map: vscode.WebviewPanel | undefined;

    public readonly tab: string;

    public constructor(public readonly panel: vscode.WebviewPanel, public state: PanelState) {
      this.tab = state.tab ?? randomUUID();
      this.state = { ...state, tab: this.tab };
      this.attach(panel, 'main');
      panel.onDidChangeViewState(() => {
        if (panel.active)
          this.activated();
        else if (!panel.visible && this.state.projectIdentity && this.state.sessionId)
          turns.revoke(this.state.projectIdentity, this.state.sessionId);
      }, undefined, context.subscriptions);
      panel.onDidDispose(() => {
        this.deliverFirst = undefined;
        panels.delete(this);
        if (!ending)
          keepTab(this.tab, undefined);
        changed.fire();
        this.map?.dispose();
        if (listening === this)
          composer.voice.stop();
      }, undefined, context.subscriptions);
      panels.add(this);
    }

    private attach(panel: vscode.WebviewPanel, pane: 'main' | 'map'): void {
      panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'moesis-icon.png');
      panel.webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')] };
      panel.webview.html = shell(panel.webview, context.extensionUri, randomUUID().replaceAll('-', ''), pane);
      panel.webview.onDidReceiveMessage(value => this.receive(value, panel), undefined, context.subscriptions);
      panel.onDidChangeViewState(() => {
        if (!panel.visible && this.deliverFirst) {
          this.deliverFirst = undefined;
          this.stale = true;
        }
        if (panel.visible && this.stale)
          this.render();
      }, undefined, context.subscriptions);
    }

    /** The objective in front is the one that the sidebar marks and that a question such as "what remains?" continues. */
    private activated(): void {
      this.used = ++uses;
      const { projectIdentity, sessionId } = this.state;
      if (projectIdentity && service.lastSession(projectIdentity) !== sessionId)
        void service.rememberSession(projectIdentity, sessionId).finally(() => changed.fire());
      else
        changed.fire();
    }

    /** Shows an objective, or a blank page for a new one, and brings a saved answer of it into view. */
    public show(next: Partial<PanelState>, reveal?: string): void {
      this.state = { ...this.state, ...next };
      this.reveal = reveal ? { id: reveal, ticket: randomUUID() } : undefined;
      this.used = ++uses;
    }

    /** The agent this page works with: that of its objective, or the one chosen before the first message. */
    private async choose(profileId: string): Promise<void> {
      const { projectIdentity, sessionId } = this.state;
      if (!projectIdentity)
        throw new Error('Open a project before choosing an agent.');
      await composer.select(projectIdentity, { profileId });
      if (sessionId)
        return composer.assign(sessionId, profileId);
      this.state = { ...this.state, profileId };
      renderAll();
    }

    /** Shows the map in a second editor tab, for another screen. Closing that tab brings the map back beside the conversation. */
    private detach(): void {
      if (this.map)
        return this.map.reveal();
      const map = vscode.window.createWebviewPanel(mapViewType, 'Map', vscode.ViewColumn.Beside, { retainContextWhenHidden: true });
      this.map = map;
      this.attach(map, 'map');
      map.onDidDispose(() => {
        this.map = undefined;
        if (panels.has(this))
          this.render();
      }, undefined, context.subscriptions);
    }

    /** Takes one step back or forward on the map in front, on this page or in its own tab. False when neither is in front. */
    public travel(by: -1 | 1): boolean {
      const front = [this.map, this.panel].find(item => item?.active);
      void front?.webview.postMessage({ type: 'travel', by });
      return front !== undefined;
    }

    /** Send the conversation and its Live counters in the same frame. A detached map never receives conversation text. */
    public stream(project: string, session: string): void {
      if (this.state.projectIdentity !== project)
        return;
      const runs = links.pictures().live === 'off' ? undefined : turns.runs(project);
      if (this.panel.visible && this.state.sessionId === session)
        void this.panel.webview.postMessage({ type: 'turn', project, session, live: turns.live(project, session), runs });
      else if (runs && this.panel.visible)
        void this.panel.webview.postMessage({ type: 'agents', project, runs });
      if (runs && this.map?.visible)
        void this.map.webview.postMessage({ type: 'agents', project, runs });
    }

    /** Sends where the agents of a project are now, to the map beside the conversation and to the one in its own tab. */
    public follow(project: string): void {
      if (this.state.projectIdentity !== project)
        return;
      // A plan without the Live view gets nothing of it, not even unseen.
      if (links.pictures().live === 'off')
        return;
      const message = { type: 'agents', project, runs: turns.runs(project) };
      for (const panel of [this.panel, this.map])
        if (panel?.visible)
          void panel.webview.postMessage(message);
    }

    private activity?: { project: string; session: string; sessions: Set<string>; scope: string };

    /** A plan transition needs no project refresh, indexing or agent discovery. */
    public workflowChanged(): void {
      const state = this.activity;
      if (!state || state.project !== this.state.projectIdentity || state.session !== this.state.sessionId
        || !this.panel.visible || links.pictures().live === 'off' || state.scope !== links.scope())
        return;
      void this.panel.webview.postMessage({ type: 'workflow', project: state.project, session: state.session,
        workflow: visibleWorkflow(links.workflow(state.project), state.session, state.sessions) });
    }

    private async project(): Promise<WorkspaceProject | undefined> {
      const chosen = await service.project(this.state.projectIdentity);
      if (chosen && this.state.projectIdentity !== chosen.identity) {
        this.state = { tab: this.tab, projectIdentity: chosen.identity, sessionId: service.lastSession(chosen.identity) };
      }
      return chosen;
    }

    private async model() {
      const [projects, chosen] = await Promise.all([service.projects(), this.project()]);
      if (!vscode.workspace.isTrusted)
        this.assessments.clear();
      const access = editorAccess(links.plan());
      const base = {
        costs: access.costs,
        projects: projects.map(item => ({ identity: item.identity, name: item.name })), trusted: vscode.workspace.isTrusted, colors: pageColors(),
        busy: this.busy, error: this.error, notice: this.notice, storageOpen: Boolean(this.state.storage),
        plan: planOf(links.plan()), mapWidth: context.globalState.get<number>(mapWidthKey), sash: sashSettings()
      };
      this.activity = undefined;
      if (!chosen)
        return { ...base, project: undefined };
      await service.reconcile(chosen);
      const sessionRows = (sessions: readonly ProjectSession[]) => sessions.map(item => ({
        id: item.id, objective: latestQuestion(item), updatedUtc: item.updatedUtc,
        running: item.evidence.some(entry => entry.outcome === 'running')
      }));
      const tabMovesFocus = vscode.workspace.getConfiguration('editor').get('tabFocusMode', false) ||
        vscode.workspace.getConfiguration('editor').get<string>('accessibilitySupport') === 'on';
      // A new conversation has no saved turn, evidence or index-dependent choice.
      // Resolve its real composer in parallel with the map. Never reconstruct a
      // restored conversation or show controls for a stale project or profile.
      const state = this.state;
      const scope = links.scope();
      const revision = composer.revision();
      const canStart = this.firstDraw && !this.busy && !this.error && base.trusted && !state.sessionId && !state.storage && !this.map;
      const currentDraft = () => state === this.state && scope === links.scope() &&
        revision === composer.revision() && vscode.workspace.isTrusted;
      let indexError = '';
      const [current, [listed, early]] = await Promise.all([
        vscode.workspace.isTrusted ? service.index(chosen).catch(error => {
          indexError = error instanceof WorkRefusal ? 'This map is not read while another project is your Free project. Saved objectives, checks and decisions stay here to read.'
            : error instanceof Error ? error.message : 'The project could not be indexed.';
          return undefined;
        }) : undefined,
        Promise.all([
          service.list(chosen),
          canStart ? composer.model(chosen, this.owner(chosen, undefined)) : undefined
        ]).then(result => {
          const [list, selection] = result;
          if (!selection || !currentDraft() || !this.collecting) return result;
          this.showDraft = () => {
            if (!this.subscribed || !this.panel.visible || !panels.has(this) || !currentDraft()) return;
            this.showDraft = undefined;
            void this.panel.webview.postMessage({ type: 'model', state, model: {
              ...base, pane: 'split', tabMovesFocus, project: { identity: chosen.identity, name: chosen.name, root: chosen.root },
              composer: selection, work: work.view(chosen), pictures: links.pictures(), brief: briefs(),
              sessions: sessionRows(list.sessions),
              unreadableSessions: list.unreadable.length, activity: { edits: [], overlaps: [], runs: [] }
            } }).then(undefined, () => { /* Closed before the initial map was ready. */ });
          };
          this.showDraft();
          return result;
        })
      ]);
      let session = this.state.sessionId ? await service.read(chosen, this.state.sessionId) : undefined;
      if (this.state.sessionId && !session)
        this.state = { ...this.state, sessionId: undefined };
      const name = session ? shortTitle(session.objective) : 'New objective';
      this.panel.title = name;
      if (this.map)
        this.map.title = `Map · ${name}`;
      keepTab(this.tab, { projectIdentity: chosen.identity, sessionId: this.state.sessionId, profileId: this.state.profileId, title: name });
      const latest = session?.investigations.at(-1);
      const dirty = unsaved(chosen);
      const evidence = session ? await service.evidenceViews(session, dirty ? undefined : current) : [];
      const review = session && vscode.workspace.isTrusted
        ? projectReview(session, listed.sessions, current, evidence, dirty, listed.unreadable.length, access.shared ? shared.guidance(chosen).notes : []) : undefined;
      const checks = latest ? checkViews(latest.checks.recipes, evidence) : [];
      const view = current ? projectMapView(current, this.state.scope ?? '') : undefined;
      const changes = service.changesFor(chosen);
      const runs = session?.evidence.map((item, position) => ({ ...item, applicability: evidence[position].applicability, objective: session!.objective, sessionId: session!.id })) ?? [];
      const criteria = criterionStandings(session?.criteria ?? [], checkStandings(runs), dirty ? undefined : current);
      const suggest = !dirty && current && !current.partial && vscode.workspace.getConfiguration('moesis').get('composer.suggestions', true);
      const turn = session && latest ? await turns.view(await subjectOf(chosen, session, current, evidence), suggest ? { checks, criteria } : undefined) : undefined;
      const handoff = session && await links.handoffs()?.latest(chosen, session, current).catch(() => undefined);
      const savedAnswers = session ? (await links.savedAnswers().list(chosen.identity).catch(() => undefined))?.answers.filter(item => item.session === session.id) ?? [] : [];
      const activity = await intelligence.activity(chosen);
      const pictures = links.pictures(), live = pictures.live !== 'off';
      const canSeeActivity = live && Boolean(current) && vscode.workspace.isTrusted;
      this.activity = canSeeActivity && session ? { project: chosen.identity, session: session.id,
        sessions: new Set(listed.sessions.map(item => item.id)), scope: links.scope() } : undefined;
      const workflow = this.activity && visibleWorkflow(links.workflow(chosen.identity), this.activity.session, this.activity.sessions);
      if (current)
        await turns.recall(chosen.identity, current, listed.sessions);
      const last = session && await turns.lastAgent(chosen.identity, session.id);
      const composed = early && !session && currentDraft()
        ? early : await composer.model(chosen, this.owner(chosen, session));
      const storage = this.state.storage ? { ...await service.storage(chosen) satisfies StorageFacts, areas: await composer.inventory() } : undefined;
      return {
        ...base, indexError, work: work.view(chosen),
        project: { identity: chosen.identity, name: chosen.name, root: chosen.root },
        composer: { ...composed, handoffFrom: last && !composed.local && composed.agentId !== last.id ? last.label : undefined }, reveal: this.reveal, target: this.target,
        tabMovesFocus,
        runsAvailable: canSeeActivity, workflow,
        activity: { edits: live ? activity.edits : [], overlaps: live || pictures.team !== 'off' ? activity.overlaps : [], runs: live ? turns.runs(chosen.identity) : [] }, pictures, brief: briefs(),
        skills: await skills.offers(chosen, listed.sessions, await turns.stored(chosen.identity)).catch(() => []),
        index: current && {
          identity: current.identity, files: current.paths.size, sources: current.sources.size, relationships: current.relationships, partial: current.partial,
          gitAvailable: changes !== undefined, changes: (changes ?? []).slice(0, 30)
        },
        view, highlight: view ? { ...highlight(view, session, checks), active: activeNodes(view, live ? activity.edits : []) } : undefined,
        sessions: sessionRows(listed.sessions),
        unreadableSessions: listed.unreadable.length,
        session: session && {
          id: session.id, objective: latestQuestion(session), title: session.objective, turn: turn && { ...turn, activity: canSeeActivity ? turn.activity : undefined }, handoff, savedAnswers, criteria, criteriaLimit: maximumCriteria, createdUtc: session.createdUtc, updatedUtc: session.updatedUtc, file: service.sessionFile(chosen, session.id),
          investigations: session.investigations.map((item, position, all) => position === all.length - 1 ? item
            : { id: item.id, question: item.question, observedUtc: item.observedUtc, indexIdentity: item.indexIdentity }),
          checks: checks.map(check => ({ ...check, key: checkKey(check) })), unsupported: latest?.checks.unsupported ?? [], rules: latest?.checks.rules ?? [], evidence,
          revision: session.revision, review, answer: review ? projectAnswer(session, current, review, dirty) : undefined, assessment: review && access.managed ? this.assessments.view(session, review) : undefined,
          indexChanged: Boolean(current && latest && current.identity !== latest.indexIdentity),
          room: composed.local ? undefined : turns.room(chosen.identity, session.id, composed.agentId)
        },
        storage
      };
    }

    /** Shows why a question that was submitted here could not continue. */
    public fail(error: unknown): void {
      this.error = failureText(error, 'The message could not be sent.');
      composer.log('action.failed', { action: 'submit', message: this.error });
    }

    /** Forwards voice events to this editor: words and levels directly, state changes through a fresh model. */
    private voice(event: DictationEvent): void {
      if (event.type === 'state') {
        composer.log('voice.state', { state: event.state });
        this.render();
        return;
      }
      if (event.type === 'error') {
        this.error = event.message;
        composer.log('voice.error', { message: event.message });
        this.render();
        return;
      }
      void this.panel.webview.postMessage({ ...event, type: 'voice', kind: event.type });
    }

    private async open(path: string, line?: number, project?: string): Promise<void> {
      // Another project is opened only while it is one of this window's own folders.
      const chosen = project ? (await service.projects()).find(item => item.identity === project) : await this.project();
      const source = chosen && await projectFile(chosen.root, path);
      if (!chosen || !source || !vscode.workspace.isTrusted)
        throw new Error('That file is no longer available in this project.');
      const position = new vscode.Position(Math.max(0, (line ?? 1) - 1), 0);
      await vscode.window.showTextDocument(vscode.Uri.file(source), { viewColumn: vscode.ViewColumn.Beside, selection: new vscode.Range(position, position), preview: true });
    }

    private async receive(value: unknown, origin: vscode.WebviewPanel): Promise<void> {
      const request = decodeRequest(value);
      if (!request)
        return;
      if (request.type === 'ready') {
        // A model already being collected will reach this subscribed renderer.
        // Do not queue another scan or clear the outcome of an ongoing action.
        if (origin === this.panel) {
          this.subscribed = true;
          const deliver = this.deliverFirst;
          this.deliverFirst = undefined;
          if (deliver?.()) return;
          this.showDraft?.();
        }
        if (!this.collecting)
          this.render();
        return;
      }
      if (request.type === 'composerMenu') {
        const chosen = await this.project();
        const session = await this.session();
        void origin.webview.postMessage(await composerMenu(request, chosen, composer, service, chosen && {
          profile: { ...this.owner(chosen, session), resume: request.choice === 'connect' && session ? await turns.conversationToResume(chosen.identity, session) : undefined }, choose: id => this.choose(id)
        }, update => void origin.webview.postMessage(update)));
        return;
      }
      if (request.type === 'deck') {
        let accepted = false;
        try {
          if (origin !== this.panel)
            return;
          const chosen = await this.project();
          const session = await this.shown(chosen, request);
          if (!chosen || !work.permitted(chosen))
            return;
          const scope = { scope: links.scope(), project: chosen.identity, session: session.id };
          const target = turns.destination(scope.project, scope.session);
          const here = () => origin === this.panel && links.scope() === scope.scope && this.state.sessionId === scope.session &&
            this.state.projectIdentity === scope.project;
          if (!here() || !vscode.workspace.isTrusted)
            return;
          accepted = request.action === 'local' ? await checkDrafts(chosen, request, target, here)
            : await deck.change(scope, request, target);
          renderAll();
          if (accepted && (request.action === 'assist' || request.action === 'stage') && deck.assisting(target))
            void checkDrafts(chosen, request, target, here).then(renderAll, renderAll);
        } catch {
          accepted = false;
        } finally {
          void origin.webview.postMessage({ type: 'deck', id: request.id, accepted });
        }
        return;
      }
      if (request.type === 'contextPreview') {
        const preview = await contextPreview(service, await this.project(), request);
        if ((await this.project())?.identity === request.project)
          void origin.webview.postMessage(preview);
        return;
      }
      if (request.type === 'atlas') {
        const chosen = await this.project();
        const pictures = links.pictures(), open = Object.keys(pictures).some(name => !['list', 'live', 'map', 'team'].includes(name) && pictures[name] !== 'off');
        const atlas = open && chosen && chosen.identity === request.project && vscode.workspace.isTrusted
          ? await service.index(chosen).then(index => projectAtlas(chosen, index, pictures)).catch(() => undefined) : undefined;
        void origin.webview.postMessage({ type: 'atlas', project: request.project, atlas });
        return;
      }
      if (request.type === 'live') {
        const chosen = await this.project();
        const { live, team } = links.pictures();
        const facts = (live !== 'off' || team !== 'off') && chosen && chosen.identity === request.project && vscode.workspace.isTrusted
          ? await service.index(chosen).then(index => liveFacts(chosen, index, service.changesFor(chosen) ?? [], team !== 'off')).catch(() => undefined) : undefined;
        void origin.webview.postMessage({ type: 'live', project: request.project, facts });
        return;
      }
      this.error = '';
      this.notice = '';
      try {
        await this.handle(request);
      } catch (error) {
        this.error = failureText(error, 'The action could not finish.');
        if (request.type === 'submit')
          void origin.webview.postMessage({ type: 'submitted', requestId: request.requestId, accepted: false, message: 'Delivery is uncertain. Check saved objectives before sending again.' });
        composer.log('action.failed', { action: request.type, message: this.error });
      }
      this.render();
    }

    private owner(chosen: WorkspaceProject, session: ProjectSession | undefined) {
      return { profileId: this.state.profileId, session, conversation: conversationOf(chosen.identity, this.state) };
    }

    /** Takes a message typed here and tells the page how it went. The objective shown changes only on success. */
    private async submit(request: Submission): Promise<void> {
      if (!firstDelivery(request.requestId))
        return;
      const { projectIdentity, sessionId } = this.state;
      let result: SubmissionResult & {
        reviewed?: ReviewedBatch;
        session?: ProjectSession
      };
      if (this.busy)
        result = { accepted: false, message: 'The message before this one is still being prepared.' };
      else if (sessionId && turns.waiting(sessionId))
        result = { accepted: false, message: 'Your agent is still working on the message before this one. Wait for it or stop it first.' };
      else if (request.project !== projectIdentity || request.session !== sessionId)
        result = { accepted: false, message: 'Another objective is open now. Look at it, then send again.' };
      else {
        this.busy = 'Alphanso is reading the project…';
        this.render();
        try {
          result = await investigate(request, this.state.profileId);
        } finally {
          this.busy = '';
        }
        const asked = result.session && await service.project(request.project);
        if (asked && result.session && this.state.projectIdentity === projectIdentity && this.state.sessionId === sessionId) {
          if (!sessionId) {
            agents.adopt(conversationOf(asked.identity, this.state), `${asked.identity}/${result.session.id}`);
            if (this.state.profileId)
              await composer.assign(result.session.id, this.state.profileId);
          }
          this.state = { ...this.state, sessionId: result.session.id, profileId: undefined, storage: false };
          answer(this, asked, result.session, { attachment: request.attachment, handoff: request.handoff, reviewed: result.reviewed });
        } else if (asked && result.session)
          result.message = 'The message is saved with its own objective and was not sent. Open it there to send it.';
      }
      this.render();
      void this.panel.webview.postMessage({ type: 'submitted', requestId: request.requestId, accepted: result.accepted, message: result.message });
    }

    private async session(): Promise<ProjectSession | undefined> {
      const chosen = await this.project();
      return chosen && this.state.sessionId ? service.read(chosen, this.state.sessionId) : undefined;
    }

    /** The objective that a page names, when it is still the one shown here. */
    private async shown(chosen: WorkspaceProject | undefined, request: {
      project: string;
      session: string
    }): Promise<ProjectSession> {
      const session = chosen && chosen.identity === request.project && request.session === this.state.sessionId && vscode.workspace.isTrusted
        ? await service.read(chosen, request.session) : undefined;
      if (!session?.investigations.length)
        throw new Error('Reopen the trusted objective before you continue.');
      return session;
    }

    private async handle(request: Exclude<Request, ComposerMenuRequest>): Promise<void> {
      const chosen = await this.project();
      switch (request.type) {
        case 'accountChoices':
          return links.loadChoices?.();
        case 'accountView':
          return links.viewAs(request.id, request.role);
        case 'work':
          this.notice = await work.act(request, chosen) ?? '';
          return;
        case 'palette':
          return openPalette(request, chosen?.identity);
        case 'pane':
          if (request.detached)
            this.detach();
          else {
            this.map?.dispose();
            // Its group may show another objective behind it.
            this.panel.reveal();
          }
          return;
        case 'followUp':
          this.panel.reveal();
          void this.panel.webview.postMessage({ type: 'focusComposer', choose: request.choose });
          return;
        case 'copy':
          await vscode.env.clipboard.writeText(request.text);
          return;
        case 'saveAnswer': {
          const session = await this.shown(chosen, request);
          const answer = request.keep ? await turns.held(await subjectOf(chosen!, session, await service.index(chosen!).catch(() => undefined)), request.id) : undefined;
          if (!request.keep)
            await links.savedAnswers().remove(chosen!.identity, request.id);
          else if (answer)
            await links.savedAnswers().save(chosen!.identity, session.id, answer);
          else
            throw new Error('That answer is no longer on this computer, so it cannot be saved.');
          renderAll();
          return;
        }
        case 'addWebsite':
          await vscode.commands.executeCommand('workbench.action.addRootFolder');
          return;
        case 'brief':
          await shareBrief(request.on);
          return renderAll();
        case 'mapWidth':
          await context.globalState.update(mapWidthKey, request.width);
          return;
        case 'skill': {
          if (chosen?.identity !== request.project)
            throw new Error('Another project is open now. Look at its proposals.');
          if (request.create)
            this.notice = await skills.create(chosen, request.id);
          else
            await skills.decline(request.id);
          return renderAll();
        }
        case 'mapTarget': {
          // The map follows each ticket once, also when its tab opens only now.
          this.target = { path: request.path, ticket: randomUUID() };
          this.detach();
          return;
        }
        case 'criterion': {
          const session = await this.shown(chosen, request);
          return service.require(chosen!, session.id, request.input);
        }
        case 'agentTerminal': {
          const { agentId } = chosen ? await composer.selection(chosen.identity, this.owner(chosen, await this.session())) : {};
          const agent = agentId && await agents.find(agentId);
          // A profile of the developer's own provider has no program. Its settings are its sign-in.
          if (chosen && agentId?.startsWith('saved.')) {
            await vscode.commands.executeCommand('moesis.providers.open');
            return;
          }
          if (!chosen || !agent)
            throw new Error('Choose a coding agent first.');
          // The agent signs in with its own program. Only its command is started here, without any option of Moesis.
          const terminal = vscode.window.createTerminal({ name: agent.label, cwd: chosen.root });
          terminal.show();
          terminal.sendText(terminalCommand(agent.command));
          return;
        }
        case 'question': {
          if (request.action === 'stop') {
            if (chosen?.identity === request.project && this.state.projectIdentity === request.project)
              await turns.stop(request.project, request.session, request.ticket);
            return;
          }
          const session = await this.shown(chosen, request);
          if (request.action === 'again')
            await work.confirm(chosen!);
          const here = () => panels.has(this) && this.panel.visible && this.state.projectIdentity === request.project && this.state.sessionId === request.session;
          // An answer can take a minute. The page stays usable meanwhile, and Stop has to reach the same question.
          void turns.act(await subjectOf(chosen!, session, await service.index(chosen!).catch(() => undefined)), request, here).catch(error => {
            this.error = failureText(error, 'The message could not continue.');
            composer.log('action.failed', { action: request.action, message: this.error });
          }).finally(() => this.render());
          return;
        }
        case 'room': {
          const session = await this.shown(chosen, request);
          await turns.makeRoom(chosen!, session, request.choice);
          return;
        }
        case 'handoff': {
          const session = await this.shown(chosen, request);
          const handoffs = links.handoffs();
          if (request.step === 'list')
            return handoffs?.list(chosen!);
          if (request.step === 'show')
            return request.id ? handoffs?.show(chosen!, session, request.id) : undefined;
          if (session.revision !== request.revision)
            throw new Error('This objective changed meanwhile. Look at it, then create the handoff again.');
          return handoffs?.create(chosen!, session);
        }
        case 'options':
        case 'sendReview':
        case 'recheckReview':
        case 'closeReview': {
          if (request.type === 'closeReview')
            return this.assessments.clear();
          if (!editorAccess(links.plan()).managed)
            throw new Error('Managed reviews require a confirmed plan. Your local review remains available.');
          if (!chosen || !vscode.workspace.isTrusted || chosen.identity !== request.project || request.session !== this.state.sessionId)
            throw new Error('Reopen the trusted objective before requesting a review.');
          // Asking again for the answer to a request that was sent only settles it, so it stays possible after a move.
          const admission = request.type === 'recheckReview' ? undefined : await work.confirm(chosen);
          const current = await service.index(chosen, true, !admission);
          const listed = await service.list(chosen);
          const session = listed.sessions.find(item => item.id === request.session);
          if (!session || session.revision !== request.revision)
            throw new Error('The objective changed. Review it again.');
          const evidence = await service.evidenceViews(session, current);
          if (!vscode.workspace.isTrusted || chosen.identity !== this.state.projectIdentity || this.state.sessionId !== session.id ||
            vscode.workspace.textDocuments.some(doc => doc.isDirty && vscode.workspace.getWorkspaceFolder(doc.uri)?.uri.toString() === chosen.folder.toString()))
            throw new Error('Save the project and reopen this objective before continuing.');
          // Context that is about to be used takes shared decisions as they are now, so a replaced one never travels.
          const { notes } = editorAccess(links.plan()).shared ? await shared.confirmedGuidance(chosen) : { notes: [] };
          if (admission)
            await work.still(admission);
          const review = projectReview(session, listed.sessions, current, evidence, false, listed.unreadable.length, notes);
          const task = request.type === 'options' ? this.assessments.prepare(session, review)
            : request.type === 'recheckReview' ? this.assessments.recheck(session, review)
              : this.assessments.dispatch(session, review, request.ticket, request.version);
          this.render();
          await task;
          return;
        }
        case 'decision':
        case 'investigateFile': {
          if (!chosen || !vscode.workspace.isTrusted || chosen.identity !== request.project || request.session !== this.state.sessionId)
            throw new Error('Reopen the trusted objective before changing it.');
          const session = await service.read(chosen, request.session);
          if (!session || session.revision !== request.revision)
            throw new Error('This objective changed. Review it again.');
          if (request.type === 'decision')
            return service.decide(chosen, session.id, session.revision, { id: request.note, scope: request.scope, text: request.value, watch: request.watch });
          const latest = session.investigations.at(-1);
          if (!latest || request.value && request.value !== latest.focus && !latest.report.findings.some(item => item.path === request.value))
            throw new Error('Choose a file from this investigation.');
          await service.investigate(chosen, session.id, latest.question, latest.strategy, { focus: request.value || undefined, renewed: true, whole: true });
          return;
        }
        case 'newObjective':
          await open({ identity: chosen?.identity, sessionId: null, focusComposer: true, fresh: true });
          return;
        case 'home': {
          // A start page that is open already is shown. Otherwise this tab becomes it, unless its agent is still at work.
          const { sessionId } = this.state;
          const start = tabsOf(chosen?.identity).find(item => item !== this && !item.state.sessionId && !item.state.storage);
          if (start)
            start.panel.reveal();
          else
            await open({ identity: chosen?.identity, sessionId: null, focusComposer: true, fresh: Boolean(sessionId && turns.waiting(sessionId)) });
          return;
        }
        case 'colors':
          await vscode.workspace.getConfiguration('moesis').update(colorsSetting, request.value, vscode.ConfigurationTarget.Global);
          return;
        case 'project': {
          const next = await service.select(request.identity);
          if (next)
            this.state = { tab: this.tab, projectIdentity: next.identity, sessionId: service.lastSession(next.identity) };
          return;
        }
        case 'scope':
          this.state = { ...this.state, scope: request.scope };
          return;
        case 'session':
          if (chosen && await service.read(chosen, request.id))
            await open({ identity: chosen.identity, sessionId: request.id, fresh: request.fresh });
          return;
        case 'storage':
          this.state = { ...this.state, storage: request.open };
          return;
        case 'source':
          return this.open(request.path, request.line, request.project);
        case 'submit':
          return this.submit(request);
        case 'approve': {
          if (!chosen || !this.state.sessionId)
            throw new Error('Open an objective before approving a check.');
          if ((await composer.selection(chosen.identity)).permission === 'read-only')
            throw new Error('Checks are switched off for this project. Choose “Ask before a check runs” behind the lock to run one.');
          const sessionId = this.state.sessionId;
          // The approval is the developer's click on the exact command shown in this editor. Execution continues in the background.
          void service.run(chosen, sessionId, request.checkId, () => this.render()).then(evidence => composer.log('check.finished', { outcome: evidence.map(item => item.outcome).join() }), error => {
            this.error = failureText(error, 'The check could not run.');
            composer.log('check.failed', { message: this.error });
          }).finally(() => this.render());
          return;
        }
        case 'clearStorage':
          await composer.clearStorage(request.id);
          return;
        case 'voiceInstall':
          // The developer asked for the one-time speech model download in the composer.
          listening = this;
          void composer.voice.install(event => this.voice(event));
          return;
        case 'voice':
          if (!request.listen) {
            composer.voice.stop();
            return;
          }
          listening = this;
          await composer.voice.start(event => this.voice(event));
          return;
        case 'evidence':
        case 'reveal': {
          if (!chosen)
            return;
          const path = request.type === 'evidence' ? await service.inspectableEvidence(chosen, request.path) : await service.storageLocation(chosen, request.path);
          if (!path)
            throw new Error('That location is not one of this project’s Moesis or Alphanso stores.');
          if (request.type === 'evidence')
            await vscode.window.showTextDocument(vscode.Uri.file(path), { viewColumn: vscode.ViewColumn.Beside, preview: true });
          else
            await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(path));
          return;
        }
      }
    }

    /** Queue the saved message and its local findings before starting a provider exchange. */
    public present(): Promise<void> {
      this.render();
      return this.rendering;
    }

    public render(): void {
      this.deliverFirst = undefined;
      // A hidden tab keeps its page. It is drawn once when it comes to the front, however much changed meanwhile.
      if (!this.panel.visible && !this.map?.visible) {
        this.stale = true;
        return;
      }
      this.stale = false;
      if (this.scheduled)
        return;
      this.scheduled = true;
      this.rendering = this.rendering.then(async () => {
        this.scheduled = false;
        const scope = links.scope();
        const revision = composer.revision();
        const initial = this.state;
        this.collecting = true;
        const model = await this.model().catch(error => ({ error: error instanceof Error ? error.message : 'Moesis could not read this project.', projects: [] }));
        this.collecting = false;
        this.showDraft = undefined;
        this.firstDraw = false;
        if (scope !== links.scope())
          return;
        const send = () => this.panel.webview.postMessage({
          type: 'model', model: { ...model, pane: this.map ? 'conversation' : 'split' }, state: this.state
        });
        // A fast first scan can finish before the webview has a listener.
        // Deliver that snapshot once, never across a redraw, tab or grant change.
        if (!this.subscribed && !this.map && !this.scheduled && this.panel.visible && panels.has(this)
          && initial === this.state && !initial.sessionId && !initial.storage && 'trusted' in model && model.trusted) {
          this.deliverFirst = () => {
            if (this.map || !this.panel.visible || !panels.has(this) || initial !== this.state ||
              scope !== links.scope() || revision !== composer.revision() || !vscode.workspace.isTrusted) return false;
            void send().then(delivered => {
              if (!delivered && panels.has(this)) this.render();
            }, () => { /* The panel closed. A restored page requests a new model. */ });
            return true;
          };
          return;
        }
        await Promise.all([
          send(),
          this.map?.webview.postMessage({ type: 'model', model: { ...model, pane: 'map' }, state: this.state })
        ]);
      }).catch(() => {
        // The page was closed while it was being drawn. A later request draws it again.
      });
    }
  }

  /** The tabs of a project, the one last used first. */
  const tabsOf = (identity: string | undefined) => [...panels].filter(item => item.state.projectIdentity === identity).sort((left, right) => right.used - left.used);
  const controllerFor = (identity: string | undefined) => tabsOf(identity).at(0);

  /** The record of a tab with this objective that has no page in this window. */
  function undrawn(identity: string, sessionId: string): [string, OpenObjective] | undefined {
    const drawn = new Set([...panels].map(item => item.tab));
    return Object.entries(openObjectives()).find(([tab, item]) => !drawn.has(tab) && item.projectIdentity === identity && item.sessionId === sessionId);
  }

  /** Where VS Code lists project tabs of this name. */
  const listedTabs = (title: string | undefined) => vscode.window.tabGroups.all.flatMap(({ tabs, viewColumn: column }) => {
    const position = tabs.findIndex(({ input, label }) => label === title && input instanceof vscode.TabInputWebview && input.viewType.endsWith(viewType));
    return position < 0 || column > groupCommands.length ? [] : [{ column, position }];
  });

  /**
   * Opens the last objective again when its tab is gone. VS Code writes its layout now and then, so a window that ended
   * at once loses a tab it had just opened. A tab that a person closed has no record and stays closed.
   */
  async function reopenLost(identity: string, sessionId: string): Promise<void> {
    const record = undrawn(identity, sessionId);
    if (!record || listedTabs(record[1].title).length)
      return;
    keepTab(record[0], undefined);
    await open({ identity, sessionId, fresh: true });
  }

  /**
   * The tab of an objective that VS Code brought back and did not draw yet. It has no page until it comes to the front, so
   * it is found by its title, brought to the front and then compared with its record.
   */
  async function restored(chosen: WorkspaceProject | undefined, sessionId: string): Promise<PanelController | undefined> {
    const record = chosen && undrawn(chosen.identity, sessionId);
    if (!chosen || !record)
      return undefined;
    for (const { column, position } of listedTabs(record[1].title)) {
      await vscode.commands.executeCommand(`workbench.action.focus${groupCommands[column - 1]}EditorGroup`);
      await vscode.commands.executeCommand('workbench.action.openEditorAtIndex', position);
      for (let waited = 0; waited < 3000; waited += 50) {
        const found = tabsOf(chosen.identity).find(item => item.state.sessionId === sessionId);
        if (found)
          return found;
        await new Promise(done => setTimeout(done, 50));
      }
    }
    return undefined;
  }

  async function open(options: {
    sessionId?: string | null;
    identity?: string;
    focusComposer?: boolean;
    /** Opens another tab and leaves the others as they are. */
    fresh?: boolean;
    /** Takes a tab in which nothing was asked or chosen yet, and otherwise opens another one. */
    own?: boolean;
    reveal?: string;
    /** Text for the composer. Nothing sends it. */
    draft?: string
  } = {}): Promise<PanelController> {
    const chosen = await service.project(options.identity);
    const identity = chosen?.identity;
    // An objective that is open already is shown where it is. A tab whose question is on its way is never taken for another one.
    const latest = controllerFor(identity);
    const wanted = options.sessionId ?? (options.sessionId === undefined && !latest && identity ? service.lastSession(identity) : undefined);
    let controller = options.fresh ? undefined : wanted ? tabsOf(identity).find(item => item.state.sessionId === wanted) ?? await restored(chosen, wanted) : latest;
    if (!controller && options.own)
      controller = tabsOf(identity).find(item => !item.state.sessionId && !item.state.profileId);
    else if (!controller && !options.fresh && !(latest?.state.sessionId && turns.waiting(latest.state.sessionId)))
      controller = latest;
    if (!controller) {
      const panel = vscode.window.createWebviewPanel(viewType, 'Moesis', latest?.panel.viewColumn ?? vscode.ViewColumn.Active, { retainContextWhenHidden: true });
      controller = new PanelController(panel, { projectIdentity: identity, sessionId: identity && options.sessionId === undefined ? service.lastSession(identity) : undefined });
    }
    if (options.sessionId !== undefined && (controller.state.sessionId !== (options.sessionId ?? undefined) || options.reveal))
      controller.show({ sessionId: options.sessionId ?? undefined, profileId: undefined, storage: false }, options.reveal);
    if (identity && options.sessionId !== undefined)
      await service.rememberSession(identity, options.sessionId ?? undefined);
    controller.panel.reveal();
    controller.render();
    changed.fire();
    if (options.focusComposer)
      void controller.panel.webview.postMessage({ type: 'focusComposer', draft: options.draft?.slice(0, maximumMessageText) });
    return controller;
  }

  /** Continue the active objective until the developer explicitly opens a new one. */
  async function ask(request: Omit<Submission, 'revision' | 'session' | 'type'>): Promise<SubmissionResult> {
    if (!firstDelivery(request.requestId))
      return { accepted: false, message: 'This message was already submitted. Check its objective.' };
    const chosen = await service.project(request.project);
    const last = chosen && service.lastSession(chosen.identity);
    if (last && turns.waiting(last))
      return { accepted: false, message: 'Your agent is still working. Wait for the answer or stop it first.' };
    const prior = last && await service.read(chosen!, last);
    if (last && !prior)
      return { accepted: false, message: 'This objective could not be opened. Reopen it or choose New objective.' };
    const { reviewed, session, ...result } = await investigate({ ...request, ...prior && { session: prior.id, revision: prior.revision } });
    const asked = session && await service.project(request.project);
    if (!session || !asked)
      return result;
    // A project chosen meanwhile stays in front; the question waits with the project to which it belongs.
    if ((await service.project())?.identity !== request.project)
      return { ...result, message: 'The message is saved with the project in which you wrote it and was not sent. Open it there to send it.' };
    agents.adopt(`${asked.identity}/sidebar`, `${asked.identity}/${session.id}`);
    answer(await open({ identity: request.project, sessionId: session.id, own: true }), asked, session, { attachment: request.attachment, handoff: request.handoff || 'auto', reviewed });
    return result;
  }

  /**
   * One step of an agent plan: a message in an objective of its own, handed to the named agent once. The step is complete
   * when the agent says so and no check that is known for it fails.
   */
  async function delegate(identity: string, text: string, profileId: string, signal: AbortSignal, opened: (session: string) => void): Promise<AgentStepResult> {
    const { message, session } = await investigate({ project: identity, text }, profileId);
    const chosen = session && await service.project(identity);
    if (!session || chosen?.identity !== identity)
      return { outcome: 'ended', reason: message ?? 'That project is no longer open in this window.' };
    await composer.assign(session.id, profileId);
    opened(session.id);
    changed.fire();
    if (signal.aborted)
      return { outcome: 'ended', reason: 'Stopped before the message was sent.' };
    const here = () => [...panels].some(({ panel, state }) => panel.visible && state.sessionId === session.id);
    const subject = await subjectOf(chosen, session, await service.index(chosen).catch(() => undefined));
    const stop = () => {
      const ticket = turns.live(chosen.identity, session.id)?.stopTicket;
      if (ticket)
        void turns.act(subject, { action: 'stop', ticket }, here).catch(error => console.error('Moesis agent plan:', String(error)));
    };
    signal.addEventListener('abort', stop, { once: true });
    try {
      await turns.submit(subject, { brief: false, delegated: true, files: [], handoff: false }, here);
    } finally {
      signal.removeEventListener('abort', stop);
      renderAll();
    }
    const { note, state } = await turns.progress(chosen, session) ?? { state: 'blocked', note: undefined };
    if (state === 'unknown' || state === 'open')
      return { outcome: 'unknown', reason: 'The agent went away before it reported an end. Look at the changed files first.' };
    if (state !== 'completed')
      return { outcome: 'ended', reason: note ?? 'The agent did not complete it. Open the objective to see why.' };
    const index = await service.index(chosen, true).catch(() => undefined);
    const now = index && await service.read(chosen, session.id);
    const failed = now && (await subjectOf(chosen, now, index)).checks.find(check => check.state === checkWords.failed);
    return failed ? { outcome: 'ended', reason: `${failed.label} fails for the project as it is now.` } : { outcome: 'completed' };
  }

  context.subscriptions.push(
    changed,
    composer.selectionChanged(session => {
      turns.revoke(undefined, session);
      renderAll();
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if ([`moesis.${colorsSetting}`, 'moesis.composer.suggestions', 'editor.tabFocusMode', 'editor.accessibilitySupport'].some(key => event.affectsConfiguration(key)))
        renderAll();
    }),
    intelligence.changed(identity => {
      for (const panel of panels)
        if (panel.state.projectIdentity === identity)
          panel.render();
    }),
    {
      dispose() {
        for (const timer of moving.values())
          clearTimeout(timer);
        turns.dispose();
      }
    },
    vscode.window.registerWebviewPanelSerializer(viewType, {
      async deserializeWebviewPanel(panel, saved: unknown) {
        const state = saved && typeof saved === 'object' ? saved as PanelState : {};
        const tab = typeof state.tab === 'string' && state.tab.length <= 36 ? state.tab : undefined;
        // VS Code keeps the page's own note only on an orderly close, so the record of the tab comes first. A page of an
        // earlier version has no record and shows the last objective.
        const kept = tab ? openObjectives()[tab] : undefined;
        const projectIdentity = kept?.projectIdentity ?? (typeof state.projectIdentity === 'string' ? state.projectIdentity : undefined);
        const restored: PanelState = {
          tab, projectIdentity, profileId: kept?.profileId,
          sessionId: kept ? kept.sessionId : (!tab && projectIdentity && service.lastSession(projectIdentity)) || (typeof state.sessionId === 'string' ? state.sessionId : undefined),
          scope: typeof state.scope === 'string' ? state.scope : undefined
        };
        const last = projectIdentity && service.lastSession(projectIdentity);
        new PanelController(panel, restored).render();
        if (last && last !== restored.sessionId)
          await reopenLost(projectIdentity, last);
      }
    }),
    vscode.workspace.onDidChangeTextDocument(event => {
      if (event.document.uri.scheme === 'file' && dirtyState.get(event.document) !== event.document.isDirty) {
        dirtyState.set(event.document, event.document.isDirty);
        renderAll();
      }
    }),
    vscode.workspace.onDidSaveTextDocument(document => {
      dirtyState.delete(document);
      renderAll();
    }),
    service.changed(renderAll),
    shared.changed(renderAll),
    vscode.commands.registerCommand('moesis.project.open', (target?: unknown) => {
      const { identity, sessionId } = target && typeof target === 'object' ? target as Record<string, unknown> : {};
      return open(typeof identity === 'string' && typeof sessionId === 'string' ? { identity, sessionId } : {}).then(() => undefined);
    }),
    vscode.commands.registerCommand('moesis.map.back', () => void [...panels].some(item => item.travel(-1))),
    vscode.commands.registerCommand('moesis.map.forward', () => void [...panels].some(item => item.travel(1))),
    vscode.commands.registerCommand('moesis.investigateProject', () => open({ sessionId: null, focusComposer: true, fresh: true })),
    {
      dispose: () => {
        // The window is closing, not its tabs: they return with their objectives.
        ending = true;
        [...panels].forEach(item => item.panel.dispose());
      }
    });

  const show = async (options?: Parameters<typeof open>[0]): Promise<void> => {
    await open(options);
  };
  return {
    ask,
    /** Use the same check and criterion standings for the active sidebar objective as for its editor. */
    async followUp(project: WorkspaceProject, session: ProjectSession) {
      const latest = session.investigations.at(-1);
      if (!latest || unsaved(project) || !vscode.workspace.getConfiguration('moesis').get('composer.suggestions', true))
        return;
      const index = service.currentIndex(project);
      if (!index)
        return;
      const evidence = await service.evidenceViews(session, index);
      const checks = checkViews(latest.checks.recipes, evidence);
      const runs = session.evidence.map((item, position) => ({ ...item, applicability: evidence[position].applicability, objective: session.objective, sessionId: session.id }));
      const criteria = criterionStandings(session.criteria ?? [], checkStandings(runs), index);
      const item = await turns.followUp(project.identity, session, index.identity, { checks, criteria });
      if (item && service.currentIndex(project)?.identity === index.identity && !unsaved(project) && service.lastSession(project.identity) === session.id)
        return item;
    },
    staging: (project: string, session: string) => turns.destination(project, session)?.turn,
    async stage(project: string, session: string, turn: string, text: string, id: string): Promise<boolean> {
      const chosen = await service.project(project);
      const target = turns.destination(project, session);
      if (!chosen || chosen.identity !== project || !work.permitted(chosen) || !target || target.turn !== turn ||
        service.lastSession(project) !== session || !text.trim() || !/^[\w-]{1,64}$/.test(id))
        return false;
      const request: DeckRequest = { type: 'deck', action: 'stage', id, revision: 0, project, session, turn, text };
      const result = await deck.change(target, request, target);
      renderAll();
      if (result && deck.assisting(target))
        void checkDrafts(chosen, request, target, () => service.lastSession(project) === session).then(renderAll, renderAll);
      return result;
    },
    delegate,
    used: turns.used,
    /** An agent is working on a message in this window. */
    questionBusy: turns.busy,
    refresh: () => {
      turns.revoke();
      renderAll();
    },
    workflowChanged: () => {
      for (const panel of panels)
        panel.workflowChanged();
    },
    /** The open tabs, their objectives or the state of a question changed. */
    changed: changed.event,
    newObjective: (identity?: string, draft?: string) => show({ identity, sessionId: null, focusComposer: true, fresh: true, draft }),
    /** Tabs that have no question yet, with the profile chosen in each. */
    async blanks(identity: string) {
      const blank = tabsOf(identity).filter(item => !item.state.sessionId);
      // A refresh can invalidate profile discovery while the sidebar is opening.
      // A missing display label must not discard the project or select a fallback.
      return Promise.all(blank.map(async item => {
        const choice = await composer.strategy(identity, { profileId: item.state.profileId }).catch(() => undefined);
        return { tab: item.tab, active: item.panel.active, profile: choice?.profileLabel ?? 'Profile unavailable' };
      }));
    },
    revealTab: (tab: string) => [...panels].find(item => item.tab === tab)?.panel.reveal(),
    progress: turns.progress,
    savedAnswers: async (identity: string) => (await links.savedAnswers().list(identity)).answers,
    open: show,
    openSession: (identity: string, sessionId: string, options: {
      fresh?: boolean;
      reveal?: string
    } = {}) => show({ identity, sessionId, ...options }),
    storage: async (identity?: string) => {
      await open({ identity });
      const controller = controllerFor((await service.project(identity))?.identity);
      if (controller) {
        controller.state = { ...controller.state, storage: true };
        controller.render();
      }
    }
  };
}

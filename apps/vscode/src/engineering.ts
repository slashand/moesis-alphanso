import {
  AgentTurnStore, architectureSnapshot, checkStandings, contextSwitch, criterionStandings, decideSignedVerdict, deliveryDocument, externalStandings, handoffDocument, mergeExternalChecks, parseExternalChecks, pullRequestDocument,
  pushReviewDocument, readinessDocument, spaceOf, validateBoundary, verificationPlan
} from '@moesis/alphanso/project-workspace';
import type { AgentTurn, ContextSwitch, EngineeringReport, ProjectEngineering, ProjectIndex, ProjectReference, ProjectSession, PushReview } from '@moesis/alphanso/project-workspace';
import { projectFile } from '@moesis/workspace/project-source';
import { reviewPush } from '@moesis/workspace/push-state';
import type { ProjectReviews } from '@moesis/workspace/work-facts';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import * as vscode from 'vscode';
import type { AccountService } from './account.js';
import { checkAgain } from './check-again.js';
import { decodeEngineeringRequest, engineeringFeatures, isAgentRequest, isMachineRequest, isOwnProviderRequest, isSharedRequest, isSkillsRequest, startsWork } from './engineering-contract.js';
import type { EngineeringFeature, EngineeringRequest, EngineeringTab } from './engineering-contract.js';
import { engineeringAgents } from './engineering-agents.js';
import type { EngineeringAgentsAdapter } from './engineering-agents.js';
import { engineeringShell } from './engineering-html.js';
import type { EngineeringSkills } from './engineering-skills.js';
import { engineeringViews } from './engineering-views.js';
import type { EngineeringScope, Grants } from './engineering-views.js';
import { guideOfTab } from './guide.js';
import type { ProjectSessionService, TaskBoundary, WorkspaceProject } from './project-session-service.js';
import { changedFiles, commitsWithin, defaultBase } from './repository-facts.js';
import type { ProjectMaps } from './project-map.js';
import type { ProjectWiki } from './project-wiki.js';
import { editorAccess } from './editor-access.js';
import { failureText } from './project-work.js';
import type { ProjectWork } from './project-work.js';
import type { SharedWork } from './shared-work.js';
import { verificationMachines } from './verification-machines.js';
import type { WorkIntelligence } from './work-intelligence.js';
import { workspaceClient } from './workspace-client.js';

const reportScheme = 'moesis-report';
const viewType = 'moesis.engineering';
const day = 24 * 60 * 60 * 1000;
const maximumVerdicts = 40;
/** The sections that show what Alphanso derives from the whole project, which takes a moment. */
const reviewedTabs: readonly EngineeringTab[] = ['architecture', 'checks', 'costs', 'history'];

type Adapter = {
  account: AccountService;
  service: ProjectSessionService;
  shared: SharedWork;
  work: ProjectWork;
  openSession(identity: string, sessionId: string): Promise<void>;
  agents: Omit<EngineeringAgentsAdapter, 'intelligence'>;
  intelligence: WorkIntelligence;
  maps: ProjectMaps;
  wiki: ProjectWiki;
  /** An agent, a shared profile or a plan changed. */
  agentsChanged: vscode.Event<unknown>;
  skills: EngineeringSkills
};

/** What is derived from the whole project, with the state of the records from which it came. */
type Reviewed = {
  key: string;
  error?: string;
  pending: boolean;
  value?: ProjectReviews
};

/** A review before a push, with the state of the project that it describes. */
type PushView = {
  pending: boolean;
  error?: string;
  review?: PushReview;
  at?: string;
  index?: string;
  commit?: string
};

/** The saved handoffs of one objective, as the project page shows them beside the question. */
export type HandoffLine = {
  changed: vscode.Event<void>;
  create(chosen: WorkspaceProject, session: ProjectSession): Promise<void>;
  /** `earlier` means that the objective or the project changed after the handoff was prepared. */
  latest(chosen: WorkspaceProject, session: ProjectSession, index: ProjectIndex | undefined): Promise<{
    count: number;
    createdUtc?: string;
    earlier?: boolean;
    id?: string
  }>;
  list(chosen: WorkspaceProject): Promise<void>;
  show(chosen: WorkspaceProject, session: ProjectSession, id: string): Promise<void>;
  /** The state of an objective in the words of a handoff, prepared now and not saved. */
  text(chosen: WorkspaceProject, session: ProjectSession): Promise<string>;
  /** What the agent or model that answers next missed, small enough to go along with a message. */
  pass(chosen: WorkspaceProject, session: ProjectSession, recipient: string, turns: readonly AgentTurn[]): Promise<ContextSwitch | undefined>
};

/**
 * The engineering page: what several objectives, projects and revisions add up to. Reads run locally and on demand.
 * Every action that creates a new paid record checks the account's grant at that moment. Records already saved stay
 * readable, and removing the developer's own records never needs a grant.
 */
export function registerEngineering(context: vscode.ExtensionContext, adapter: Adapter) {
  const { account, service, shared, work } = adapter;
  const views = engineeringViews(service);
  const coding = engineeringAgents({ ...adapter.agents, intelligence: adapter.intelligence });
  const { own, plans } = adapter.agents;
  const machines = verificationMachines(context, account, service, shared, work, views.scopeOf);
  const usage = workspaceClient(account).usage;
  const skillGrants = (status: Awaited<ReturnType<AccountService['view']>>) => ({
    outdated: editorAccess(status).has('skills.outdated'),
    history: editorAccess(status).has('skills.history')
  });
  const attention = new vscode.EventEmitter<void>();
  const reportsChanged = new vscode.EventEmitter<void>();
  const creating = new Set<string>();
  const alerts = new Map<string, number>();
  const observing = new Set<string>();
  const reviews = new Map<string, Reviewed>();
  const pushes = new Map<string, PushView>();
  let panel: vscode.WebviewPanel | undefined;
  let identity: string | undefined;
  let tab: EngineeringTab = 'overview';
  let query = '';
  let days = 14;
  let base = '';
  let error = '';
  let notice = '';
  let rendering: Promise<void> = Promise.resolve();
  let scheduled = false;

  async function requireGrant(feature: EngineeringFeature): Promise<void> {
    if (!await account.has(feature))
      throw new Error('This needs a plan that includes it, confirmed by your Moesis account. Records you already have are unchanged.');
  }

  /** Observe the project and count what is new: dependencies between modules and crossings of a boundary. */
  async function observe(scope: EngineeringScope) {
    const next = await views.observe(scope);
    const count = next.violations.filter(item => item.new !== false).length + (next.drift?.changes.filter(item => item.newBetweenModules).length ?? 0);
    if ((alerts.get(scope.chosen.identity) ?? 0) !== count) {
      alerts.set(scope.chosen.identity, count);
      attention.fire();
    }
    return next;
  }

  /** Watch a project's architecture after each completed read, once it has a baseline or a boundary to compare with. */
  async function watch(chosen: WorkspaceProject): Promise<void> {
    if (observing.has(chosen.identity) || !vscode.workspace.isTrusted)
      return;
    observing.add(chosen.identity);
    try {
      const records = await service.engineering().read(chosen);
      if ((records.baselines.length || records.boundaries.length) && (await account.has('architecture.monitor') || await account.has('architecture.boundaries')) && await work.automatic(chosen))
        await observe(await views.scopeOf(chosen));
    } finally {
      observing.delete(chosen.identity);
    }
  }

  /** Save one finished document with the state it describes. */
  async function saveReport(scope: EngineeringScope, report: Omit<EngineeringReport, 'createdUtc' | 'id' | 'indexIdentity' | 'space'>): Promise<EngineeringReport> {
    await work.confirm(scope.chosen);
    const { space } = await views.spaceFor(scope);
    const saved: EngineeringReport = {
      ...report, id: randomUUID(), createdUtc: new Date().toISOString(), indexIdentity: scope.index.identity, ...(scope.revision.commit ? { commit: scope.revision.commit } : {}),
      ...(scope.revision.dirty === undefined ? {} : { dirty: scope.revision.dirty }), ...(space ? { space: space.id } : {})
    };
    await scope.store.sessions.remember(scope.chosen);
    scope.records = await scope.store.update(scope.chosen, current => ({ ...current, reports: [...current.reports, saved] }));
    reportsChanged.fire();
    return saved;
  }

  async function handoff(scope: EngineeringScope, sessionId: string, reason?: string): Promise<EngineeringReport> {
    const session = scope.sessions.find(item => item.id === sessionId);
    if (!session)
      throw new Error('That objective is no longer available.');
    return saveReport(scope, {
      kind: 'handoff', title: (session.investigations.at(-1)?.question ?? session.objective).slice(0, 200), sessionId, sessionRevision: session.revision, ...(reason ? { reason } : {}),
      markdown: await handoffText(scope, session, reason)
    });
  }

  async function handoffText(scope: EngineeringScope, session: ProjectSession, reason?: string): Promise<string> {
    const { turns } = await new AgentTurnStore(service.homes().alphanso.path).list(scope.chosen.identity).catch(() => ({ turns: [] }));
    const standings = checkStandings(scope.runs.filter(run => run.sessionId === session.id));
    return handoffDocument({
      session, standings, revision: scope.revision, turns: turns.filter(turn => turn.session === session.id), criteria: criterionStandings(session.criteria ?? [], standings, scope.index),
      investigationCurrent: session.investigations.at(-1)?.indexIdentity === scope.index.identity, preparedUtc: new Date().toISOString(), reason
    });
  }

  /** Prepare a handoff when work on an objective comes to rest, once for each revision of the objective. */
  async function atBoundary(event: TaskBoundary): Promise<void> {
    if (!(await service.engineering().read(event.project)).automaticHandoffs || !await account.has('handoff.automated') || !await work.automatic(event.project))
      return;
    const scope = await views.scopeOf(event.project);
    const session = scope.sessions.find(item => item.id === event.sessionId);
    if (session && !scope.records.reports.some(item => item.kind === 'handoff' && item.sessionId === session.id && item.sessionRevision === session.revision))
      await handoff(scope, session.id, event.reason);
    render();
  }

  /** The project with its index, or its saved records alone while another project is the Free plan's active one. */
  async function readable(chosen: WorkspaceProject): Promise<EngineeringScope> {
    return views.scopeOf(chosen, await work.discover(chosen).then(() => false, () => true));
  }

  /**
   * What Alphanso derives from the whole project: where time goes, what it leans on, who owns it and what failed before. It
   * is computed beside the page, which shows the last result until the new one is ready.
   */
  function reviewed(scope: EngineeringScope): Reviewed {
    const { chosen, index, runs, records } = scope;
    const key = JSON.stringify([index.identity, records.revision, runs.length, runs.at(-1)?.outcome]);
    const known = reviews.get(chosen.identity);
    if (known?.key === key)
      return known;
    const next: Reviewed = { key, pending: true, value: known?.value };
    reviews.set(chosen.identity, next);
    void adapter.intelligence.reviews(chosen).then((value): Reviewed => ({ key, pending: false, value }), (failure): Reviewed => ({ key, pending: false, value: next.value, error: failureText(failure, 'The project could not be reviewed.') })).then(done => {
      if (reviews.get(chosen.identity) === next)
        reviews.set(chosen.identity, done);
      render();
    });
    return next;
  }

  async function model() {
    // Another tab can be chosen while this one is read. What is sent always belongs to the tab it names.
    const status = account.current();
    const access = editorAccess(status);
    const shownTab = access.tabs.includes(tab) ? tab : 'overview';
    tab = shownTab;
    const chosen = await service.project(identity);
    const common = { tab: shownTab, tabs: access.tabs, error, notice, ownProviders: true, trusted: vscode.workspace.isTrusted, projects: (await service.projects()).map(item => ({ identity: item.identity, name: item.name })) };
    if (!vscode.workspace.isTrusted)
      return common;
    // Providers and skills belong to the developer, so these sections read no project.
    if (shownTab === 'providers')
      return { ...common, ...(chosen ? { project: { identity: chosen.identity, name: chosen.name } } : {}), providers: await own.view() };
    if (shownTab === 'skills') {
      return { ...common, ...(chosen ? { project: { identity: chosen.identity, name: chosen.name } } : {}), account: { state: status.state }, skills: await adapter.skills.view(skillGrants(status)) };
    }
    if (!chosen)
      return common;
    const grants = Object.fromEntries(engineeringFeatures.map(feature => [feature, access.has(feature)])) as Grants;
    const scope = await readable(chosen);
    const observation = scope.read ? await observe(scope) : undefined;
    if (panel)
      panel.title = `Engineering · ${chosen.name}`;
    const review = scope.read && reviewedTabs.includes(shownTab) ? reviewed(scope) : undefined;
    const shown = {
      ...common, project: { identity: chosen.identity, name: chosen.name }, revision: scope.revision, grants, account: { state: status.state }, work: work.view(chosen),
      reviews: review && { pending: review.pending, error: review.error, ...review.value }
    };
    // These sections compare saved records with the project's files, which are not read here now.
    if (!observation && (shownTab === 'architecture' || shownTab === 'checks' || shownTab === 'wiki'))
      return { ...shown, withheld: true };
    switch (shownTab) {
      case 'overview':
        return { ...shown, overview: await views.overview(scope, grants) };
      case 'wiki':
        return { ...shown, wiki: await adapter.wiki.view(chosen) };
      case 'architecture':
        return { ...shown, architecture: await views.architecture(scope) };
      case 'checks':
        return { ...shown, checks: await views.checks(scope, observation!, grants, days) };
      case 'agents':
        return { ...shown, agents: await coding.view(chosen, access.teams, access.has('agents.orchestrate')) };
      case 'shared':
        base ||= await defaultBase(chosen.root) ?? '';
        return { ...shown, shared: { ...await shared.model(scope), base } };
      case 'machines':
        return { ...shown, machines: await machines.model(scope) };
      case 'history':
        return { ...shown, history: { query, results: grants['investigation.history'] ? await views.history(scope, query) : [] } };
      case 'reports':
        base ||= await defaultBase(chosen.root) ?? '';
        return { ...shown, reports: { ...await views.reports(scope, base), push: pushOf(scope) } };
      case 'costs':
        // Managed counts come from the account and stay apart from what the developer's own agents reported. Unknown is not zero.
        return { ...shown, managed: status.state === 'entitled' ? await usage().catch(() => undefined) : undefined };
    }
  }

  function render(): void {
    if (!panel || scheduled)
      return;
    scheduled = true;
    rendering = rendering.then(async () => {
      scheduled = false;
      const next = await model().catch(failure => ({ tab, error: failure instanceof Error ? failure.message : 'The engineering records could not be read.', trusted: true, projects: [] }));
      await panel?.webview.postMessage({ type: 'model', model: next });
    });
  }

  async function reportOf(scope: EngineeringScope, id: string): Promise<EngineeringReport> {
    const { space } = await views.spaceFor(scope);
    const report = scope.records.reports.find(item => item.id === id && item.space === space?.id);
    if (!report)
      throw new Error('That report is no longer available.');
    return report;
  }

  async function showReport(scope: EngineeringScope, report: EngineeringReport): Promise<void> {
    await vscode.commands.executeCommand('markdown.showPreviewToSide', vscode.Uri.from({ scheme: reportScheme, authority: scope.chosen.identity, path: `/${report.id}/${report.kind}.md` }));
  }

  /** A project of the same client space, by identity. Anything else is refused as if it did not exist. */
  async function visible(scope: EngineeringScope, target: string): Promise<ProjectReference> {
    const found = (await scope.store.visibleProjects(scope.chosen)).find(item => item.identity === target);
    if (!found)
      throw new Error('That project is not available from here.');
    return found;
  }

  /** Run a known check in several environments at once. The objective is investigated again first when the project changed. */
  async function runTogether(scope: EngineeringScope, key: string, environmentIds: readonly string[]): Promise<void> {
    const environments = scope.records.environments.filter(item => environmentIds.includes(item.id));
    if (environments.length < 2)
      throw new Error('Choose at least two environments.');
    void checkAgain(service, scope, item => item.key === key, environments, render).catch(failure => {
      error = failureText(failure, 'The check could not run.');
    }).finally(render);
  }

  async function prepareDelivery(scope: EngineeringScope, length: number): Promise<void> {
    const { space } = await views.spaceFor(scope);
    const period = { fromUtc: new Date(Date.now() - length * day).toISOString(), toUtc: new Date().toISOString() };
    const open = await service.projects();
    const facts = await Promise.all((await scope.store.visibleProjects(scope.chosen)).map(async project => {
      const { sessions } = await scope.store.sessions.list(project.identity);
      const here = open.find(item => item.identity === project.identity);
      const index = here && await service.index(here).catch(() => undefined);
      return {
        project, observation: (await scope.store.read(project)).observation, commits: here ? await commitsWithin(project.root, period.fromUtc, period.toUtc) : undefined,
        standings: checkStandings(await views.runsOf(sessions, index)),
        objectives: sessions.filter(item => item.updatedUtc >= period.fromUtc).map(item => ({ objective: item.objective, updatedUtc: item.updatedUtc, decisions: (shared.withoutNotes(item).decisions ?? []).map(decision => decision.text) }))
      };
    }));
    const title = `Delivery report: ${space?.name ?? 'my projects'}`;
    await showReport(scope, await saveReport(scope, { kind: 'delivery', title, markdown: deliveryDocument(title, period, facts, new Date().toISOString()) }));
  }

  async function pullRequest(scope: EngineeringScope, against: string) {
    const files = await changedFiles(scope.chosen.root, against);
    const standings = checkStandings(scope.runs);
    const current = scope.sessions.find(item => item.id === service.lastSession(scope.chosen.identity));
    return pullRequestDocument({
      project: scope.chosen, base: against, revision: scope.revision, files, standings, external: externalStandings(scope.records.external, scope.revision),
      coverage: verificationPlan(scope.index, files.map(file => ({ path: file.path, status: file.status })), standings),
      objective: current?.objective, decisions: (current ? shared.withoutNotes(current).decisions ?? [] : []).map(decision => decision.text)
    });
  }

  /** The last review before a push in this window, and whether the project is still what it described. */
  function pushOf(scope: EngineeringScope) {
    const known = pushes.get(scope.chosen.identity);
    return known && { pending: known.pending, error: known.error, at: known.at, review: known.review, stale: known.review !== undefined && scope.read && (known.index !== scope.index.identity || known.commit !== scope.revision.commit) };
  }

  /** Compares the local work with origin. It reads Git and saved files on this computer, and the page stays usable meanwhile. */
  function comparePush(scope: EngineeringScope): void {
    const { chosen, index, revision } = scope;
    const pending: PushView = { ...pushes.get(chosen.identity), pending: true, error: undefined };
    pushes.set(chosen.identity, pending);
    void reviewPush(chosen.root, index, base || undefined).then((review): PushView => ({ pending: false, review, at: new Date().toISOString(), index: index.identity, commit: revision.commit }), (failure): PushView => ({ pending: false, error: failureText(failure, 'The work could not be compared with origin.') })).then(done => {
      if (pushes.get(chosen.identity) === pending)
        pushes.set(chosen.identity, done);
      render();
    });
  }

  async function preparePullRequest(scope: EngineeringScope): Promise<void> {
    const { markdown } = await pullRequest(scope, base);
    await showReport(scope, await saveReport(scope, { kind: 'pull-request', title: `Changes against ${base}`, markdown }));
  }

  /** Actions on spaces, shared decisions and rules: records that span projects. */
  async function changePortfolio(request: EngineeringRequest, scope: EngineeringScope): Promise<boolean> {
    const { chosen, store } = scope;
    switch (request.type) {
      case 'createSpace': {
        await requireGrant('clients.isolate');
        const name = request.name.trim(), id = randomUUID();
        await store.sessions.remember(chosen);
        await store.updatePortfolio(current => {
          if (!name || current.spaces.some(item => item.name.toLowerCase() === name.toLowerCase()))
            throw new Error(name ? 'A space with that name exists.' : 'Name the client space.');
          return { ...current, spaces: [...current.spaces, { id, name, createdUtc: new Date().toISOString() }], assignments: { ...current.assignments, [chosen.identity]: id } };
        });
        notice = `${chosen.name} now belongs to ${name}. Other spaces cannot see its records.`;
        return true;
      }
      case 'assignSpace':
        await requireGrant('clients.isolate');
        await store.sessions.remember(chosen);
        await store.updatePortfolio(current => {
          if (request.space && !current.spaces.some(item => item.id === request.space))
            throw new Error('That space no longer exists.');
          const assignments = { ...current.assignments };
          if (request.space)
            assignments[chosen.identity] = request.space;
          else
            delete assignments[chosen.identity];
          return { ...current, assignments };
        });
        return true;
      case 'shareDecision': {
        await requireGrant('memory.crossProject');
        const allowed = new Set((await store.visibleProjects(chosen)).map(item => item.identity));
        const session = scope.sessions.find(item => item.id === request.session);
        if (!session?.decisions?.some(item => item.id === request.decision) || !request.targets.length || request.targets.some(target => target === chosen.identity || !allowed.has(target)))
          throw new Error('Choose a saved decision and at least one project of this space.');
        const share = { id: randomUUID(), project: chosen.identity, sessionId: session.id, decisionId: request.decision, targets: request.targets, sharedUtc: new Date().toISOString() };
        await store.updatePortfolio(current => ({ ...current, shared: [...current.shared.filter(item => item.decisionId !== request.decision || item.project !== chosen.identity), share] }));
        return true;
      }
      case 'unshareDecision':
        await store.updatePortfolio(current => ({ ...current, shared: current.shared.filter(item => item.id !== request.id || item.project !== chosen.identity) }));
        return true;
      case 'addRule': {
        await requireGrant('policy.personal');
        if ((request.kind === 'check' || request.kind === 'ci') && !request.target)
          throw new Error('Choose what the rule requires.');
        const { space } = await views.spaceFor(scope);
        const label = checkStandings(scope.runs).find(item => item.key === request.target)?.label ?? request.target;
        const usual = { baseline: 'No new dependency since the baseline', boundaries: 'Every boundary is kept', check: `${label} passes`, ci: `${label} passes for the commit` }[request.kind];
        await store.updatePortfolio(current => ({
          ...current, rules: [...current.rules, {
            id: randomUUID(), name: request.name.trim() || usual.slice(0, 120), kind: request.kind, ...(request.target ? { target: request.target } : {}),
            ...(request.everywhere ? {} : { project: chosen.identity }), ...(space ? { space: space.id } : {}), createdUtc: new Date().toISOString()
          }]
        }));
        return true;
      }
      case 'removeRule': {
        const { space } = await views.spaceFor(scope);
        await store.updatePortfolio(current => ({ ...current, rules: current.rules.filter(item => item.id !== request.id || item.space !== space?.id) }));
        return true;
      }
      default:
        return false;
    }
  }

  /**
   * Imports the signed report of an independent verifier with the plan that it answers. The report is decided against the
   * project as it is saved now, and nothing in it is run.
   */
  async function importVerdict(scope: EngineeringScope, pin: string): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      title: 'Choose the plan and the report (.json), the signature (.sig) and the verifier’s public key (.pem)', openLabel: 'Import', canSelectMany: true, filters: { 'Signed report': ['json', 'sig', 'pem'] }
    });
    if (!picked?.length)
      return;
    const files = await Promise.all(picked.map(async ({ fsPath }) => {
      if ((await stat(fsPath)).size > 1024 * 1024)
        throw new Error('A file is larger than 1 MB.');
      return { body: await readFile(fsPath), kind: fsPath.toLowerCase().split('.').at(-1) };
    }));
    const of = (kind: string) => files.filter(item => item.kind === kind).map(item => item.body);
    const documents = of('json').map(body => ({ body, value: JSON.parse(body.toString('utf8')) as Record<string, unknown> }));
    const plan = documents.find(item => Array.isArray(item.value?.criteria));
    const report = documents.find(item => item !== plan);
    const [signature] = of('sig'), [publicKey] = of('pem');
    if (documents.length !== 2 || !plan || !report || !signature || !publicKey)
      throw new Error('Choose four files together: the plan, the report, its signature and the public key.');
    const verdict = decideSignedVerdict(plan.value, scope.index, { body: report.body, signature, publicKey: publicKey.toString('utf8'), pin });
    const saved: NonNullable<ProjectEngineering['verdicts']>[number] = {
      ...verdict, id: randomUUID(), task: String(plan.value.task ?? ''), importedUtc: new Date().toISOString(), sha256: createHash('sha256').update(report.body).digest('hex'), indexIdentity: scope.index.identity
    };
    await work.confirm(scope.chosen);
    await scope.store.sessions.remember(scope.chosen);
    await scope.store.update(scope.chosen, current => ({ ...current, verdicts: [...current.verdicts ?? [], saved].slice(-maximumVerdicts) }));
    notice = `${{ FAIL: 'Failed', PARTIAL: 'Passed in part', PASS: 'Passed', UNVERIFIED: 'Not verified' }[verdict.result]}. ${verdict.reason}`;
  }

  /** Actions on the architecture, environments and imported results of one project. */
  async function changeProject(request: EngineeringRequest, scope: EngineeringScope): Promise<boolean> {
    const { chosen, store } = scope;
    switch (request.type) {
      case 'saveBaseline':
        await requireGrant('architecture.monitor');
        await store.sessions.remember(chosen);
        await store.addBaseline(chosen, request.name, architectureSnapshot(scope.index), scope.revision.dirty ? undefined : scope.revision.commit);
        return true;
      case 'removeBaseline':
        await store.removeBaseline(chosen, request.id);
        return true;
      case 'addBoundary': {
        await requireGrant('architecture.boundaries');
        const boundary = validateBoundary(scope.index, request);
        await store.sessions.remember(chosen);
        await store.update(chosen, current => {
          if (current.boundaries.some(item => item.from === boundary.from && item.to === boundary.to))
            throw new Error('That boundary exists.');
          return { ...current, boundaries: [...current.boundaries, { ...boundary, id: randomUUID(), exceptions: [], createdUtc: new Date().toISOString() }] };
        });
        return true;
      }
      case 'removeBoundary':
        await store.update(chosen, current => ({ ...current, boundaries: current.boundaries.filter(item => item.id !== request.id) }));
        return true;
      case 'exceptBoundary':
        await requireGrant('architecture.boundaries');
        await store.update(chosen, current => ({
          ...current, boundaries: current.boundaries.map(item => item.id !== request.id ? item
            : { ...item, exceptions: request.allow ? [...new Set([...item.exceptions, request.edge])].slice(0, 100) : item.exceptions.filter(edge => edge !== request.edge) })
        }));
        return true;
      case 'addEnvironment': {
        await requireGrant('verification.parallel');
        const given = request.node.trim(), name = request.name.trim();
        const node = isAbsolute(given) ? await realpath(given).catch(() => undefined) : undefined;
        if (!node || !(await stat(node)).isFile() || !/^node(?:\.exe)?$/i.test(node.split(/[\\/]/).at(-1)!))
          throw new Error('Enter the full path of a Node.js executable on this computer.');
        await store.sessions.remember(chosen);
        await store.update(chosen, current => {
          if (!name || current.environments.some(item => item.name === name || item.node === node))
            throw new Error(name ? 'That environment exists.' : 'Name the environment.');
          return { ...current, environments: [...current.environments, { id: randomUUID(), name, node }] };
        });
        return true;
      }
      case 'removeEnvironment':
        await store.update(chosen, current => ({ ...current, environments: current.environments.filter(item => item.id !== request.id) }));
        return true;
      case 'importResults': {
        await requireGrant('integration.ciPersonal');
        const picked = await vscode.window.showOpenDialog({ title: 'Import results from continuous integration', filters: { JSON: ['json'] }, canSelectMany: false, defaultUri: chosen.folder });
        if (!picked?.[0])
          return true;
        if ((await stat(picked[0].fsPath)).size > 4 * 1024 * 1024)
          throw new Error('The file is larger than 4 MB.');
        await work.confirm(chosen);
        const imported = parseExternalChecks(await readFile(picked[0].fsPath, 'utf8'), new Date().toISOString());
        await store.sessions.remember(chosen);
        await store.update(chosen, current => ({ ...current, external: mergeExternalChecks(current.external, imported) }));
        notice = `${imported.length} ${imported.length === 1 ? 'result' : 'results'} imported. Only results for the current commit count.`;
        return true;
      }
      case 'importVerdict':
        await importVerdict(scope, request.pin);
        return true;
      case 'removeVerdict':
        await store.update(chosen, current => ({ ...current, verdicts: (current.verdicts ?? []).filter(item => item.id !== request.id) }));
        return true;
      case 'addOwner': {
        const folder = request.folder.trim().replaceAll('\\', '/').replace(/^\.?\/+|\/+$/g, '');
        const team = request.team.trim();
        if (!team)
          throw new Error('Name the team.');
        if (folder && ![...scope.index.sources.keys()].some(path => path === folder || path.startsWith(`${folder}/`)))
          throw new Error('Choose a folder or file of this project.');
        await store.sessions.remember(chosen);
        await store.update(chosen, current => {
          const others = (current.owners ?? []).filter(item => item.folder !== folder);
          if (others.length >= 200)
            throw new Error('This project holds the most owner rules. Remove one before adding another.');
          return { ...current, owners: [...others, { folder, team }] };
        });
        return true;
      }
      case 'removeOwner':
        await store.update(chosen, current => ({ ...current, owners: (current.owners ?? []).filter(item => item.folder !== request.folder) }));
        return true;
      case 'reviewAgain':
        reviews.delete(chosen.identity);
        return true;
      case 'automaticHandoffs':
        if (request.on)
          await requireGrant('handoff.automated');
        await store.sessions.remember(chosen);
        await store.update(chosen, current => ({ ...current, automaticHandoffs: request.on }));
        return true;
      default:
        return false;
    }
  }

  /** Agent plans. Stopping never needs a grant, so ending one can always be done. */
  async function directAgents(request: EngineeringRequest, { identity: project }: WorkspaceProject): Promise<boolean> {
    if (request.type !== 'startAgents' && request.type !== 'holdAgent' && request.type !== 'releaseAgent' && request.type !== 'stopAgents')
      return false;
    const planned = plans();
    if (!planned)
      throw new Error('The project page is still starting. Try again in a moment.');
    if (request.type === 'startAgents') {
      await requireGrant('agents.orchestrate');
      await planned.start(project, request.steps);
    } else if (request.type === 'stopAgents')
      planned.stop(project);
    else {
      await requireGrant('agents.supervise');
      planned[request.type === 'holdAgent' ? 'hold' : 'release'](project, request.step);
    }
    return true;
  }

  async function handle(request: EngineeringRequest): Promise<void> {
    if (request.type === 'ready')
      return;
    const protectedRequest = request.type === 'tab' && ['architecture', 'shared', 'machines', 'history', 'costs'].includes(request.tab)
      || isSharedRequest(request) || isMachineRequest(request) || request.type.startsWith('profiles');
    const access = editorAccess(protectedRequest ? await account.view(true) : account.current());
    if (request.type === 'tab') {
      if (!access.tabs.includes(request.tab))
        throw new Error('This section is unavailable for the current plan.');
      tab = request.tab;
      return;
    }
    if (request.type === 'plans') {
      await vscode.env.openExternal(vscode.Uri.parse('https://moesis.dev/pricing'));
      return;
    }
    if (request.type === 'guide') {
      await vscode.commands.executeCommand('moesis.guide.open', guideOfTab[tab]);
      return;
    }
    if (!vscode.workspace.isTrusted)
      throw new Error('Trust this workspace before making changes.');
    if ((isSharedRequest(request) && !access.shared) || (isMachineRequest(request) && !access.machines) ||
      (request.type.startsWith('profiles') && !access.teams))
      throw new Error('This action needs a current account grant.');
    if (isOwnProviderRequest(request)) {
      notice = await own.handle(request) ?? '';
      return;
    }
    if (isSkillsRequest(request)) {
      // The plan is read at the moment of the request, so a grant that ended is never used.
      notice = await adapter.skills.handle(request, skillGrants(request.type === 'skillRestore' || request.type === 'skillReplaceCopy' ? await account.view(true) : account.current())) ?? '';
      return;
    }
    const chosen = await service.project(identity);
    if (!chosen || !vscode.workspace.isTrusted)
      throw new Error('Open and trust a project folder first.');
    if (request.type === 'work') {
      notice = await work.act(request, chosen) ?? '';
      return;
    }
    if (request.project !== chosen.identity)
      throw new Error('The page moved to another project. Try again.');
    if (request.type === 'query') {
      query = request.text;
      return requireGrant('investigation.history');
    }
    if (request.type === 'days') {
      days = request.days;
      return;
    }
    if (startsWork(request))
      await work.confirm(chosen);
    if (await directAgents(request, chosen))
      return;
    if (isAgentRequest(request)) {
      notice = await coding.handle(request, chosen) ?? '';
      return;
    }
    switch (request.type) {
      case 'mapSave':
        notice = await adapter.maps.save(chosen) ?? '';
        return;
      case 'openBuilder':
        return void await vscode.commands.executeCommand('moesis.builder.open');
      case 'openPublicMap':
        return void await vscode.commands.executeCommand('moesis.publicMap.open');
      case 'wikiOpen':
        return adapter.wiki.open(chosen);
    }
    const scope = await readable(chosen);
    if (isSharedRequest(request)) {
      const done = await shared.handle(request, scope, against => pullRequest(scope, against));
      notice = done.notice ?? '';
      return done.session ? adapter.openSession(chosen.identity, done.session) : undefined;
    }
    if (isMachineRequest(request)) {
      notice = await machines.handle(request, scope) ?? '';
      return;
    }
    if (await changePortfolio(request, scope) || await changeProject(request, scope))
      return;
    switch (request.type) {
      case 'source': {
        const target = await visible(scope, request.target ?? chosen.identity);
        const source = await projectFile(target.root, request.path);
        if (!source)
          throw new Error('That source is no longer in the project.');
        const position = new vscode.Position(Math.max(0, (request.line ?? 1) - 1), 0);
        await vscode.window.showTextDocument(vscode.Uri.file(source), { viewColumn: vscode.ViewColumn.Beside, preview: true, selection: new vscode.Range(position, position) });
        return;
      }
      case 'objective': {
        const target = await visible(scope, request.target);
        if (!(await service.projects()).some(item => item.identity === target.identity))
          throw new Error('Open that project to continue its objective.');
        return adapter.openSession(target.identity, request.session);
      }
      case 'openProject': {
        const target = await visible(scope, request.target);
        if (!await stat(target.root).then(facts => facts.isDirectory(), () => false))
          throw new Error('That folder is no longer on this computer.');
        await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(target.root), { forceNewWindow: true });
        return;
      }
      case 'runTogether':
        await requireGrant('verification.parallel');
        return runTogether(scope, request.check, request.environments);
      case 'verify': {
        await requireGrant('verification.plan');
        if (!(service.changesFor(chosen) ?? []).some(item => item.path === request.path) || !scope.index.sources.has(request.path))
          throw new Error('That file is no longer a pending change. Refresh the plan.');
        const session = await service.investigate(chosen, undefined, `Verify the changes in ${request.path}`, undefined, { focus: request.path });
        return adapter.openSession(chosen.identity, session.id);
      }
      case 'prepareHandoff':
        // A handoff the developer asks for is local and free. Only automatic ones are part of a plan.
        return showReport(scope, await handoff(scope, request.session));
      case 'reviewPush':
        // Like a handoff, this is local and free: it asks no service and uses no tokens.
        base = request.base.trim();
        return comparePush(scope);
      case 'savePushReview': {
        const review = pushes.get(chosen.identity)?.review;
        if (!review)
          throw new Error('Review the work first.');
        return showReport(scope, await saveReport(scope, { kind: 'push-review', title: `${review.state.branch ?? 'Work'} against ${review.state.base}`.slice(0, 200), markdown: pushReviewDocument(review) }));
      }
      case 'preparePullRequest':
        await requireGrant('pr.summary');
        base = request.base.trim();
        return preparePullRequest(scope);
      case 'prepareReadiness': {
        await requireGrant('release.readiness');
        const results = await views.ruleResults(scope, await observe(scope));
        const { decision, markdown } = readinessDocument(chosen, scope.revision, scope.index.identity, results, scope.index.partial, new Date().toISOString());
        return showReport(scope, await saveReport(scope, { kind: 'readiness', title: `Release of ${scope.revision.commit?.slice(0, 12) ?? 'uncommitted work'}`, markdown, decision }));
      }
      case 'prepareDelivery':
        await requireGrant('delivery.reports');
        return prepareDelivery(scope, request.days);
      case 'openReport':
        return showReport(scope, await reportOf(scope, request.id));
      case 'copyReport':
        await vscode.env.clipboard.writeText((await reportOf(scope, request.id)).markdown);
        notice = 'Copied.';
        return;
      case 'exportReport': {
        const report = await reportOf(scope, request.id);
        const target = await vscode.window.showSaveDialog({ title: 'Save the report', filters: { Markdown: ['md'] }, defaultUri: vscode.Uri.joinPath(chosen.folder, `${report.kind}-${report.createdUtc.slice(0, 10)}.md`) });
        if (target)
          await vscode.workspace.fs.writeFile(target, Buffer.from(report.markdown));
        return;
      }
      case 'removeReport': {
        const report = await reportOf(scope, request.id);
        await scope.store.update(chosen, current => ({ ...current, reports: current.reports.filter(item => item.id !== report.id) }));
        reportsChanged.fire();
      }
    }
  }

  async function receive(value: unknown): Promise<void> {
    const request = decodeEngineeringRequest(value);
    if (!request)
      return;
    error = '';
    notice = '';
    try {
      await handle(request);
    } catch (failure) {
      error = failureText(failure, 'The action could not finish.');
    }
    render();
  }

  function attach(next: vscode.WebviewPanel): void {
    panel = next;
    next.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'moesis-icon.png');
    next.webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')] };
    next.webview.html = engineeringShell(next.webview, context.extensionUri);
    next.webview.onDidReceiveMessage(receive, undefined, context.subscriptions);
    next.onDidDispose(() => {
      if (panel === next)
        panel = undefined;
    }, undefined, context.subscriptions);
  }

  async function open(requested?: string, next?: EngineeringTab): Promise<void> {
    identity = (await service.project(requested))?.identity;
    tab = next ?? tab;
    if (!panel)
      attach(vscode.window.createWebviewPanel(viewType, 'Engineering', vscode.ViewColumn.Active, { retainContextWhenHidden: true }));
    panel!.reveal();
    render();
  }

  const watchAll = () => void service.projects().then(projects => Promise.all(projects.map(watch))).catch(failure => console.error('Moesis architecture watch:', String(failure)));
  context.subscriptions.push(attention, reportsChanged,
    vscode.workspace.registerTextDocumentContentProvider(reportScheme, {
      async provideTextDocumentContent(uri) {
        const project = (await service.projects()).find(item => item.identity === uri.authority);
        const id = uri.path.split('/')[1];
        if (!project || !id)
          return 'This report belongs to a project that is not open.';
        return reportOf(await views.scopeOf(project, true), id).then(report => report.markdown, () => 'This report was removed, or belongs to another client space.');
      }
    }),
    vscode.window.registerWebviewPanelSerializer(viewType, {
      async deserializeWebviewPanel(restored) {
        identity = (await service.project())?.identity;
        attach(restored);
        render();
      }
    }),
    service.changed(render), account.changed(render), shared.changed(render), machines.changed(render),
    adapter.agentsChanged(() => {
      if (tab === 'agents')
        render();
    }),
    own.changed(render),
    adapter.skills.changed(() => {
      if (tab === 'skills' || tab === 'providers')
        render();
    }),
    service.indexChanged(() => {
      if (tab === 'wiki')
        render();
    }),
    service.indexChanged(watchAll), work.changed(watchAll),
    service.boundary(event => void atBoundary(event).catch(failure => console.error('Moesis automatic handoff:', String(failure)))),
    adapter.intelligence.changed(project => {
      if (project === identity && (tab === 'agents' || tab === 'costs'))
        render();
    }),
    vscode.commands.registerCommand('moesis.engineering.open', () => open()),
    vscode.commands.registerCommand('moesis.wiki.open', () => open(undefined, 'wiki')),
    vscode.commands.registerCommand('moesis.agents.open', () => open(undefined, 'agents')),
    vscode.commands.registerCommand('moesis.providers.open', () => open(undefined, 'providers')),
    vscode.commands.registerCommand('moesis.skills.open', () => open(undefined, 'skills')),
    vscode.commands.registerCommand('moesis.usage.open', async () => {
      await requireGrant('cost.analysis');
      await open(undefined, 'costs');
    }),
    { dispose: () => panel?.dispose() });

  /** Handoffs of one objective in the project's client space. A handoff prepared for another space is never mentioned. */
  async function handoffsOf(chosen: WorkspaceProject, session: ProjectSession): Promise<EngineeringReport[]> {
    const [records, portfolio] = await Promise.all([service.engineering().read(chosen), service.engineering().portfolio()]);
    const space = spaceOf(portfolio, chosen.identity);
    return records.reports.filter(report => report.kind === 'handoff' && report.sessionId === session.id && report.space === space);
  }

  const handoffs: HandoffLine = {
    changed: reportsChanged.event,
    async latest(chosen, session, index) {
      const found = await handoffsOf(chosen, session);
      const last = found.at(-1);
      return last ? { id: last.id, count: found.length, createdUtc: last.createdUtc, earlier: last.sessionRevision !== session.revision || last.indexIdentity !== index?.identity } : { count: 0 };
    },
    list: chosen => open(chosen.identity, 'reports'),
    text: async (chosen, session) => handoffText(await views.scopeOf(chosen), session),
    async pass(chosen, session, recipient, turns) {
      const scope = await views.scopeOf(chosen);
      const standings = checkStandings(scope.runs.filter(run => run.sessionId === session.id));
      return contextSwitch({ session, turns, recipient, standings, criteria: criterionStandings(session.criteria ?? [], standings, scope.index) });
    },
    async show(chosen, session, id) {
      const report = (await handoffsOf(chosen, session)).find(item => item.id === id);
      if (!report)
        throw new Error('That handoff was removed, or belongs to another objective.');
      await showReport(await views.scopeOf(chosen, true), report);
    },
    async create(chosen, session) {
      const key = `${chosen.identity}/${session.id}`;
      if (creating.has(key))
        return;
      creating.add(key);
      try {
        await work.confirm(chosen);
        const scope = await views.scopeOf(chosen);
        if (scope.sessions.find(item => item.id === session.id)?.revision !== session.revision)
          throw new Error('This objective changed meanwhile. Look at it, then create the handoff again.');
        await showReport(scope, await handoff(scope, session.id));
        render();
      } finally {
        creating.delete(key);
      }
    }
  };

  return { open, handoffs, attention: attention.event, alerts: (project: string) => alerts.get(project) ?? 0 };
}

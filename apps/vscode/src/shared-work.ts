import { checkKey, recallSharedDecisions } from '@moesis/alphanso/project-workspace';
import type { GuidanceNote, ProjectSession } from '@moesis/alphanso/project-workspace';
import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { AccountService } from './account.js';
import { ServiceRefusal } from './account.js';
import type { SharedRequest } from './engineering-contract.js';
import type { EngineeringScope } from './engineering-views.js';
import { portableProjectIdentity } from './free-project.js';
import { sensitive } from './managed-review.js';
import type { ProjectSessionService, WorkspaceProject } from './project-session-service.js';
import { architectureContent, cut, decisionContent, externalModules, moduleSizes, objectiveContent, reportContent, resultContent } from './shared-records.js';
import type { SharedContent } from './shared-records.js';
import { workspaceClient } from './workspace-client.js';
import type { Activity, Audience, Person, SharedArchitecture, SharedRecord, SharedRecordDetail, Step, Verdicts, Workspace, WorkspaceSummary } from './workspace-client.js';

const bindingsKey = 'moesis.sharedProjects.v1';
const linksKey = 'moesis.sharedObjectives.v1';
const namesKey = 'moesis.checkNames.v1';
const readAgain = 60000;
const guidanceAge = 5 * 60000;

/** Which workspace a project on this computer shares with, and its project there once it was added. */
type Binding = {
  origin: string;
  workspace: string;
  project?: string
};
/** A local objective that is also a shared one, with the revision it was last in step with. */
type Link = {
  workspace: string;
  record: string;
  revision: number;
  /** The saved note that says what the shared version left open. It came from there, so it is never shared back. */
  note?: string
};
/** Exactly what will be shared, kept in this window until the developer approves or discards it. */
type Draft = {
  id: string;
  workspace: Person;
  project: string | null;
  content: SharedContent;
  audience: Audience;
  readers: string;
  session?: string;
  replaces?: string;
  link?: Link
};
type Guidance = {
  at: number;
  notes: GuidanceNote[];
  state: 'none' | 'read' | 'unconfirmed'
};

/** What the Shared work section shows. It holds what the service allowed at the moment it was read. */
export type SharedView =
  | {
    state: 'none' | 'signed-out' | 'unavailable' | 'unseated';
    message: string;
    workspaces: WorkspaceSummary[];
    workspace?: Person
  }
  | {
    state: 'ready';
    workspaces: WorkspaceSummary[];
    workspace: Workspace;
    linked: Person | null;
    /** The repository has no address that another computer could recognize. */
    unaddressed: boolean;
    records: SharedRecord[];
    steps?: Step[];
    activity?: Activity[];
    guidance?: (SharedRecord & {
      body: Record<string, unknown>
    })[];
    rules?: Verdicts;
    architecture?: SharedArchitecture
  };

/**
 * Work shared inside a workspace, from this editor. Nothing is shared by opening a view: every share is built here from
 * saved records, shown in full, and sent unchanged only after the developer approves it. A project is recognized by a
 * digest, so its address, path and files stay on this computer. The service decides each request again, so what a seat,
 * role or plan no longer allows disappears at the next read.
 */
export function sharedWork(context: vscode.ExtensionContext, account: AccountService, service: ProjectSessionService) {
  const changed = new vscode.EventEmitter<void>();
  const client = workspaceClient(account);
  const guides = new Map<string, Guidance>();
  const reading = new Set<string>();
  let snapshot: {
    key: string;
    at: number;
    view: SharedView
  } | undefined;
  /** Counts what made earlier reads out of date, so one that was under way then is shown once and not kept. */
  let turn = 0;
  let draft: Draft | undefined;
  let opened: SharedRecordDetail | undefined;

  const stored = <Value>(key: string) => context.globalState.get<Record<string, Value>>(key) ?? {};
  const keep = async <Value>(key: string, name: string, value: Value) => {
    const { [name]: _earlier, ...others } = stored<Value>(key);
    await context.globalState.update(key, Object.fromEntries([...Object.entries(others), [name, value]].slice(-300)));
  };
  const bindingOf = (identity: string): Binding | undefined => {
    const found = stored<Binding>(bindingsKey)[identity];
    return found?.origin === account.site() ? found : undefined;
  };
  const namesOf = (identity: string) => stored<Record<string, string>>(namesKey)[identity] ?? {};
  const portable = (project: WorkspaceProject) => portableProjectIdentity(context, project.folder, project.identity);

  /** A refusal means this part is not for this person now. A missing answer, or being asked to wait, says nothing about that, so it is passed on. */
  const permitted = <Answer>(answer: Promise<Answer>): Promise<Answer | undefined> => answer.catch(failure => {
    if (failure instanceof ServiceRefusal && failure.decided)
      return undefined;
    throw failure;
  });

  async function read(scope: EngineeringScope): Promise<SharedView> {
    const { chosen, revision } = scope;
    const signedOut: SharedView = { state: 'signed-out', message: 'Sign in from the Moesis sidebar to share work with a workspace. Everything on this computer works without it.', workspaces: [] };
    const status = await account.view();
    if (status.state === 'no-account' || status.state === 'signing-in' || status.state === 'checking')
      return signedOut;
    let workspaces: WorkspaceSummary[] = [];
    try {
      workspaces = await client.workspaces();
      const bound = bindingOf(chosen.identity);
      const current = workspaces.find(item => item.id === bound?.workspace) ?? workspaces.find(item => item.seated && item.features.length) ?? workspaces[0];
      if (!current)
        return { state: 'none', message: 'You are not in a workspace yet. Create one, or accept an invitation, on the Moesis account site.', workspaces };
      const named = { id: current.id, name: current.name };
      if (!current.seated)
        return { state: 'unseated', message: `You are in ${current.name} without a developer seat. Its owner or an administrator can give you one.`, workspaces, workspace: named };
      const address = await portable(chosen);
      // Located first, so the workspace's lists can include this project even when none of this developer's teams has it.
      const linked = await permitted(client.locate(current.id, address)) ?? null;
      const workspace = await permitted(client.workspace(current.id, linked?.id));
      if (!workspace)
        return { state: 'unavailable', message: `The current plan of ${current.name} does not include shared work.`, workspaces, workspace: named };
      if (bound?.workspace !== current.id || bound.project !== linked?.id)
        await keep<Binding>(bindingsKey, chosen.identity, { origin: account.site(), workspace: current.id, ...(linked ? { project: linked.id } : {}) });
      const has = (...features: string[]) => features.some(feature => workspace.features.includes(feature));
      const [records, steps, activity, guidance, rules, architecture] = await Promise.all([
        client.records(current.id, linked?.id), has('agents.collaborate', 'agents.crossTeam') ? permitted(client.steps(current.id)) : undefined,
        has('activity.team') ? permitted(client.activity(current.id, linked?.id)) : undefined,
        has('memory.shared', 'memory.organization') ? permitted(client.guidance(current.id, linked?.id)) : undefined,
        linked && has('policy.team', 'policy.organization', 'governance.central') ? permitted(client.rules(current.id, linked.id, revision.dirty ? undefined : revision.commit)) : undefined,
        linked && has('architecture.team', 'architecture.organization') ? permitted(client.architecture(current.id, linked.id)) : undefined
      ]);
      return { state: 'ready', workspaces, workspace, linked, unaddressed: address.kind === 'local', records: records.filter(item => item.kind !== 'review' && item.kind !== 'policy'), steps, activity, guidance, rules, architecture };
    } catch (failure) {
      if (!(failure instanceof ServiceRefusal))
        throw failure;
      return ['signed-out', 'not-signed-in'].includes(failure.code ?? '') ? signedOut : { state: 'unavailable', message: failure.message, workspaces };
    }
  }

  async function current(scope: EngineeringScope, force = false): Promise<SharedView> {
    const key = [scope.chosen.identity, scope.revision.commit, scope.revision.dirty, bindingOf(scope.chosen.identity)?.workspace].join('\n');
    if (force || !snapshot || snapshot.key !== key || Date.now() - snapshot.at > readAgain) {
      const started = turn;
      const view = await read(scope);
      const shown = opened;
      if (shown) {
        // The service decides again whether the open record may still be read, so it closes when access to it ended.
        const again = view.state === 'ready' ? await permitted(client.record(view.workspace.id, shown.id)) : undefined;
        if (opened === shown)
          opened = again;
      }
      if (started !== turn)
        return view;
      // A first read can record the workspace it chose, which changes the key.
      snapshot = { key: [scope.chosen.identity, scope.revision.commit, scope.revision.dirty, bindingOf(scope.chosen.identity)?.workspace].join('\n'), at: Date.now(), view };
    }
    return snapshot.view;
  }

  function forget(): void {
    turn++;
    snapshot = undefined;
    guides.clear();
  }

  async function ready(scope: EngineeringScope) {
    const view = await current(scope);
    if (view.state !== 'ready')
      throw new Error(view.message);
    return view;
  }

  /** The section's model: shared records, what could be shared from here, and the draft waiting for approval. */
  async function model(scope: EngineeringScope) {
    const view = await current(scope);
    const links = stored<Link>(linksKey);
    const names = namesOf(scope.chosen.identity);
    return {
      ...view, opened,
      draft: draft && { id: draft.id, readers: draft.readers, workspace: draft.workspace.name, again: Boolean(draft.link), ...draft.content },
      here: {
        commit: scope.revision.commit, dirty: scope.revision.dirty,
        objectives: scope.sessions.slice(0, 60).map(item => ({ id: item.id, title: item.objective, shared: view.state === 'ready' && links[item.id]?.workspace === view.workspace.id })),
        results: scope.runs.filter(run => run.outcome !== 'running').sort((left, right) => right.startedUtc.localeCompare(left.startedUtc)).slice(0, 60).map(run => ({ id: run.id, title: run.check.label, outcome: run.outcome, at: run.startedUtc, key: checkKey(run.check), state: run.applicability.state })),
        decisions: scope.sessions.flatMap(session => (session.decisions ?? []).map(item => ({ id: item.id, session: session.id, title: item.text }))).slice(0, 100),
        modules: moduleSizes(scope.index).slice(0, 200), checkNames: names
      }
    };
  }

  /** Reads the current shared decisions of a project. What cannot be confirmed now is left out, never reused. */
  async function readGuidance(project: WorkspaceProject): Promise<Guidance> {
    const notes: GuidanceNote[] = [];
    if (await account.has('memory.crossProject')) {
      const store = service.engineering();
      const recalled = await recallSharedDecisions(await store.portfolio(), project, await store.visibleProjects(project), (identity, session) => store.sessions.read(identity, session));
      notes.push(...recalled.map(item => ({ text: item.text, source: item.project.name, revision: item.revision })));
    }
    const bound = bindingOf(project.identity);
    if (!bound?.project)
      return { at: Date.now(), notes, state: notes.length ? 'read' : 'none' };
    try {
      const [name, decisions] = await Promise.all([client.workspaces().then(list => list.find(item => item.id === bound.workspace)?.name ?? 'Workspace'), client.guidance(bound.workspace, bound.project)]);
      notes.push(...decisions.map(item => ({ text: String(item.body.statement ?? item.title).replace(/\s+/g, ' ').trim().slice(0, 1500), source: name, revision: item.revision })));
      return { at: Date.now(), notes, state: 'read' };
    } catch (failure) {
      return { at: Date.now(), notes, state: failure instanceof ServiceRefusal && failure.decided ? 'read' : 'unconfirmed' };
    }
  }

  /**
   * Shared decisions for a view that must not wait: what this window read last. After five minutes a newer read starts in
   * the background, and `changed` fires when it differs.
   */
  function guidance(project: WorkspaceProject): Pick<Guidance, 'notes' | 'state'> {
    const known = guides.get(project.identity);
    const fresh = known && Date.now() - known.at < guidanceAge;
    if (!fresh && !reading.has(project.identity) && vscode.workspace.isTrusted) {
      reading.add(project.identity);
      const started = turn;
      void readGuidance(project).then(next => {
        if (started !== turn)
          return changed.fire();
        guides.set(project.identity, next);
        if (JSON.stringify([next.notes, next.state]) !== JSON.stringify(known ? [known.notes, known.state] : [[], 'none']))
          changed.fire();
      }, failure => console.error('Moesis shared decisions:', String(failure))).finally(() => reading.delete(project.identity));
    }
    return known ?? { notes: [], state: 'none' };
  }

  /** Shared decisions confirmed at this moment, for context that is about to be used. */
  async function confirmedGuidance(project: WorkspaceProject): Promise<Pick<Guidance, 'notes' | 'state'>> {
    const next = await readGuidance(project);
    guides.set(project.identity, next);
    return next;
  }

  function readersOf(audience: Audience, workspace: Workspace, wide: boolean): string {
    if (audience.everyone)
      return `everyone in ${workspace.name}${wide ? '' : ' who can open this project'}`;
    const chosen = [...audience.teams.map(id => workspace.teams.find(item => item.id === id)?.name), ...audience.members.map(id => workspace.members.find(item => item.id === id)?.name)];
    if (!chosen.length || chosen.includes(undefined))
      throw new Error('Choose who can read it.');
    return chosen.join(', ');
  }

  type Preview = Extract<SharedRequest, {
    type: 'sharePreview'
  }>;

  /** An objective without the notes about open work that came with a shared version. They are not the developer's decisions. */
  function withoutNotes(session: ProjectSession): ProjectSession {
    const note = stored<Link>(linksKey)[session.id]?.note;
    return note && session.decisions ? { ...session, decisions: session.decisions.filter(item => item.id !== note) } : session;
  }

  async function contentOf(request: Preview, scope: EngineeringScope, workspace: Workspace, project: Person | null, pullRequest: (base: string) => Promise<{
    markdown: string;
    untested: string[]
  }>): Promise<SharedContent> {
    const names = namesOf(scope.chosen.identity);
    switch (request.what) {
      case 'objective': {
        const session = scope.sessions.find(item => item.id === request.item);
        if (!session)
          throw new Error('That objective is no longer saved here.');
        return objectiveContent(withoutNotes(session), scope.sessions.map(withoutNotes), scope.index, scope.runs, scope.revision, names);
      }
      case 'result': {
        const run = scope.runs.find(item => item.id === request.item);
        if (!run)
          throw new Error('That result is no longer saved here.');
        const key = checkKey(run.check);
        const name = request.name?.trim();
        if (name && name !== names[key])
          await keep(namesKey, scope.chosen.identity, { ...names, [key]: name });
        return resultContent(run, scope.revision, { ...names, ...(name ? { [key]: name } : {}) });
      }
      case 'decision': {
        const session = scope.sessions.find(item => item.decisions?.some(entry => entry.id === request.item));
        if (!session)
          throw new Error('That decision is no longer saved here.');
        return decisionContent(session, request.item!, request.reason ?? '', request.wide || !project ? `Every project of ${workspace.name}` : project.name);
      }
      case 'architecture': {
        const store = service.engineering();
        const observed = await Promise.all((await store.visibleProjects(scope.chosen)).map(async item => ({ project: item, observation: (await store.read(item).catch(() => undefined))?.observation })));
        const linked = (identity: string) => {
          const bound = bindingOf(identity);
          return bound?.workspace === workspace.id ? bound.project : undefined;
        };
        return architectureContent(scope.index, scope.revision, scope.chosen.name, request.owners ?? {}, externalModules(scope.chosen, observed, linked));
      }
      case 'report': {
        const base = request.base?.trim() ?? '';
        return reportContent({ number: request.number, base, ...await pullRequest(base) }, scope.runs, scope.revision, names);
      }
    }
  }

  /** Build exactly what would be shared and hold it for approval. Nothing leaves this computer here. */
  async function prepare(request: Preview, scope: EngineeringScope, pullRequest: Parameters<typeof contentOf>[4]): Promise<void> {
    const { workspace, linked } = await ready(scope);
    const audience: Audience = { everyone: request.everyone, teams: request.everyone ? [] : request.teams, members: request.everyone ? [] : request.members };
    const readers = readersOf(audience, workspace, request.what === 'decision' && Boolean(request.wide));
    if (!linked && !(request.what === 'decision' && request.wide))
      throw new Error(`Add this project to ${workspace.name} first.`);
    const content = await contentOf(request, scope, workspace, linked, pullRequest);
    if (sensitive.test(`${content.title}\n${JSON.stringify(content.body)}`))
      throw new Error('This text may hold a credential. Remove it from the saved record before sharing.');
    const link = request.what === 'objective' ? stored<Link>(linksKey)[request.item!] : undefined;
    draft = {
      id: randomUUID(), workspace: { id: workspace.id, name: workspace.name }, project: request.what === 'decision' && request.wide ? null : linked!.id, content, audience, readers,
      ...(request.what === 'objective' ? { session: request.item } : {}), ...(request.what === 'decision' && request.replaces ? { replaces: request.replaces } : {}), ...(link?.workspace === workspace.id ? { link } : {})
    };
  }

  /** Share the approved draft. After a lost answer it stays here, and sharing it again cannot add a second record. */
  async function share(id: string): Promise<string> {
    const approved = draft;
    if (!approved || approved.id !== id)
      throw new Error('Review the current preview before sharing it.');
    const { content, link, workspace } = approved;
    let revision: number, notice: string;
    if (link) {
      const answer = await client.change(workspace.id, link.record, link.revision, content.title, content.body).catch((failure: unknown): never => {
        if (failure instanceof ServiceRefusal && failure.code === 'record-changed')
          throw new Error('Someone carried this objective on after you opened it. Open the shared version first, then share yours on top of it.');
        throw failure;
      });
      revision = answer.revision;
      notice = answer.changed ? `Shared as version ${revision}. The same people can read it.` : 'Nothing changed since it was last shared.';
      if (approved.session)
        await keep<Link>(linksKey, approved.session, { ...link, revision });
    } else {
      const answer = await client.create(workspace.id, { kind: content.kind, project: approved.project, title: content.title, body: content.body, audience: approved.audience, key: content.key, ...(approved.replaces ? { replaces: approved.replaces } : {}) });
      revision = answer.revision;
      notice = answer.created ? `Shared with ${approved.readers}.` : answer.changed ? `It was shared before, so this is version ${revision} of the same record. Who can read it did not change.` : 'It was already shared. Nothing was added.';
      if (approved.session)
        await keep<Link>(linksKey, approved.session, { workspace: workspace.id, record: answer.id, revision });
    }
    if (draft === approved)
      draft = undefined;
    forget();
    return notice;
  }

  /** Carry a shared objective on here: the objective it already is on this computer, or a new one with its decisions and open work. */
  async function carryOn(scope: EngineeringScope, record: SharedRecordDetail, workspace: Workspace): Promise<string> {
    const links = stored<Link>(linksKey);
    const body = record.body as {
      objective: string;
      decisions: string[];
      pending: string[]
    };
    const known = scope.sessions.find(item => links[item.id]?.workspace === workspace.id && links[item.id]?.record === record.id);
    if (known && links[known.id]!.revision === record.revision)
      return known.id;
    const session = known ?? await service.investigate(scope.chosen, undefined, String(body.objective));
    const store = service.engineering().sessions;
    const from = `${workspace.name}, version ${record.revision}`;
    const open = body.pending.length ? cut(`Still open in ${from}: ${body.pending.join('; ')}`, 500) : '';
    let saved: ProjectSession = session;
    const earlier = saved.decisions?.find(item => item.id === links[session.id]?.note)?.id;
    // What this version leaves open replaces what the one before it did.
    if (earlier || open)
      saved = await store.decide(scope.chosen, session.id, saved.revision, { ...(earlier ? { id: earlier } : {}), scope: 'objective', text: open });
    const note = open ? saved.decisions?.find(item => item.text === open)?.id : undefined;
    await keep<Link>(linksKey, session.id, { workspace: workspace.id, record: record.id, revision: links[session.id]?.revision ?? 0, ...(note ? { note } : {}) });
    const held = new Set((saved.decisions ?? []).map(item => item.text));
    for (const text of body.decisions.map(item => String(item).trim().slice(0, 500)).filter(Boolean)) {
      if (held.has(text) || (saved.decisions?.length ?? 0) >= 32)
        continue;
      saved = await store.decide(scope.chosen, session.id, saved.revision, { scope: 'objective', text });
      held.add(text);
    }
    await keep<Link>(linksKey, session.id, { workspace: workspace.id, record: record.id, revision: record.revision, ...(note ? { note } : {}) });
    return session.id;
  }

  async function sharePlan(request: Extract<SharedRequest, {
    type: 'planShare'
  }>, scope: EngineeringScope): Promise<string> {
    const { workspace, linked } = await ready(scope);
    if (!linked)
      throw new Error(`Add this project to ${workspace.name} first.`);
    if (!request.title.trim() || !request.goal.trim() || !request.steps.length || request.steps.some(step => !step.title.trim()))
      throw new Error('Give the plan a title, a goal and at least one named step.');
    if (sensitive.test(JSON.stringify(request)))
      throw new Error('This text may hold a credential. Remove it before sharing.');
    const answer = await client.plan(workspace.id, {
      project: linked.id, title: request.title.trim(), goal: request.goal.trim(), audience: { everyone: request.everyone, teams: [], members: [] }, key: `plan-${request.key}`,
      steps: request.steps.map((step, position) => ({ name: `step-${position + 1}`, title: step.title.trim(), needs: step.after ? [`step-${position}`] : [], team: step.team ?? null, member: step.member ?? null }))
    });
    return answer.created ? `The plan is shared. Each person sees the steps given to them${request.everyone ? ', and everyone can follow it' : ''}.` : 'That plan was already shared.';
  }

  /** Carries out one action of the section. `session` names an objective to open afterwards. */
  async function handle(request: SharedRequest, scope: EngineeringScope, pullRequest: Parameters<typeof contentOf>[4]): Promise<{
    notice?: string;
    session?: string
  }> {
    const { chosen } = scope;
    switch (request.type) {
      case 'sharedRefresh':
        await current(scope, true);
        return {};
      case 'sharedWorkspace':
        await keep<Binding>(bindingsKey, chosen.identity, { origin: account.site(), workspace: request.workspace });
        draft = undefined;
        opened = undefined;
        forget();
        return {};
      case 'sharePreview':
        await prepare(request, scope, pullRequest);
        return {};
      case 'shareConfirm':
        return { notice: await share(request.draft) };
      case 'shareCancel':
        draft = undefined;
        return {};
      case 'sharedClose':
        opened = undefined;
        return {};
      case 'planShare': {
        const notice = await sharePlan(request, scope);
        forget();
        return { notice };
      }
      case 'sharedSite': {
        const { workspace } = await current(scope);
        const page = { access: '/access', insight: '/insight', machines: '/connections', record: `/work/${request.record ?? ''}`, rules: '/rules', work: '/work' }[request.page];
        await vscode.env.openExternal(vscode.Uri.parse(account.site() + (workspace ? `/organizations/${workspace.id}${page}` : '/organizations')));
        return {};
      }
    }
    const { workspace, linked } = await ready(scope);
    switch (request.type) {
      case 'sharedLink': {
        if (!linked) {
          const { id } = await client.addProject(workspace.id, chosen.name.slice(0, 120), await portable(chosen));
          await keep<Binding>(bindingsKey, chosen.identity, { origin: account.site(), workspace: workspace.id, project: id });
          forget();
        }
        return { notice: `${chosen.name} is now a project of ${workspace.name}. Only its name and a digest were sent.` };
      }
      case 'sharedOpen':
        opened = await client.record(workspace.id, request.record);
        return {};
      case 'sharedContinue': {
        const record = await client.record(workspace.id, request.record);
        if (record.kind !== 'objective')
          throw new Error('Only an objective can be carried on.');
        return { session: await carryOn(scope, record, workspace) };
      }
      case 'sharedReview': {
        await client.create(workspace.id, {
          kind: 'review', project: null, title: 'Review', audience: { everyone: true, teams: [], members: [] }, body: { verdict: request.supported ? 'supported' : 'concerns', note: request.note.trim() },
          reviews: { record: request.record, revision: request.revision }
        });
        opened = await client.record(workspace.id, request.record);
        forget();
        return { notice: `Your review is recorded on version ${request.revision}. A later change makes it out of date.` };
      }
      case 'sharedStatus':
        await client.status(workspace.id, request.record, request.status);
        opened = undefined;
        forget();
        return { notice: { done: 'Marked as done.', open: 'Opened again.', withdrawn: 'Withdrawn. Nobody else can open it now.' }[request.status] };
      case 'stepAct': {
        await client.act(workspace.id, request.step, request.action, { revision: request.revision, ...(request.note?.trim() ? { note: request.note.trim() } : {}), ...(request.action === 'submit' ? { artifacts: request.artifacts ?? [] } : {}) });
        forget();
        return { notice: { take: 'The step is yours.', submit: 'Handed in. Someone else approves it.', approve: 'Approved. Steps that waited for it can start, with the records it handed over.', return: 'Returned with your note.' }[request.action] };
      }
      case 'stepAssign':
        await client.act(workspace.id, request.step, 'assign', { revision: request.revision, member: request.member ?? null, team: request.team ?? null });
        forget();
        return { notice: 'Assigned.' };
      case 'stepStart': {
        const step = (await client.steps(workspace.id)).find(item => item.id === request.step);
        if (!step)
          throw new Error('That step is no longer yours to see.');
        const received = step.needs.flatMap(item => item.artifacts.map(artifact => artifact.title));
        const session = await service.investigate(chosen, undefined, step.title);
        if (received.length)
          await service.engineering().sessions.decide(chosen, session.id, session.revision, { scope: 'objective', text: `Handed over for this step: ${received.join('; ')}`.slice(0, 500) });
        return { session: session.id };
      }
    }
  }

  context.subscriptions.push(changed, account.changed(() => {
    // Another person, plan or site may apply now, so nothing read earlier is kept.
    draft = undefined;
    opened = undefined;
    forget();
    changed.fire();
  }));
  return {
    changed: changed.event, checkNames: namesOf, confirmedGuidance, guidance, handle, model, portable,
    /** The workspace project of a local project, when it was linked. */
    projectIn: (identity: string, workspace: string) => {
      const bound = bindingOf(identity);
      return bound?.workspace === workspace ? bound.project : undefined;
    },
    setCheckName: (identity: string, key: string, name: string) => {
      const { [key]: _earlier, ...others } = namesOf(identity);
      return keep(namesKey, identity, name ? { ...others, [key]: name } : others);
    },
    withoutNotes
  };
}

export type SharedWork = ReturnType<typeof sharedWork>;

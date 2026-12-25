import { projectReference } from '@moesis/alphanso/project-workspace';
import { stat } from 'node:fs/promises';
import * as vscode from 'vscode';
import type { AccountService, FreeProjectView } from './account.js';
import { portableProjectIdentity } from './free-project.js';

/** Why new work cannot start. `unverified` means nobody answered; it never says that another project is active. */
export type WorkReason = 'another-project' | 'outside-project' | 'unregistered' | 'unverified';

const messages: Record<WorkReason, string> = {
  'another-project': 'Your Free project is already active. You can browse this project and read saved work.',
  'outside-project': 'Open the folder containing this file to start work. You can still read and edit this file.',
  unregistered: 'Your Free plan includes one active project. Use this project to start investigations, checks and coding agents here.',
  unverified: 'Reconnect to verify your active project. You can browse and read saved work meanwhile.'
};

// Beside an input. The notice on the same page has the full reason and the next step, so it is not repeated.
const briefs: Record<WorkReason, string> = {
  'another-project': 'Not started. Another project is your active Free project.',
  'outside-project': messages['outside-project'],
  unregistered: 'Not started. Choose this project for your Free plan first.',
  unverified: 'Not started. Your active project could not be confirmed.'
};

/** New work that was refused before it started. Nothing was sent, run or changed. */
export class WorkRefusal extends Error {
  public readonly reason: WorkReason;
  /** Whether the message says more than the notice a page already shows for this reason. */
  public readonly detailed: boolean;

  public constructor(reason: WorkReason, detail?: string) {
    super(detail ?? messages[reason]);
    this.reason = reason;
    this.detailed = detail !== undefined || reason === 'outside-project';
  }
}

/** Why a typed question was not started, for the line beside its input. */
export function refusalText(refusal: WorkRefusal): string {
  return refusal.detailed ? refusal.message : briefs[refusal.reason];
}

/** What a page says about a failed action. The notice beside it already explains why new work was refused. */
export function failureText(failure: unknown, otherwise: string): string {
  if (failure instanceof WorkRefusal && !failure.detailed)
    return 'Nothing was started.';
  return failure instanceof Error ? failure.message : otherwise;
}

/**
 * Shows why a command could not finish. A refusal of new work opens the Moesis sidebar, which says what is possible and
 * offers the next step; anything else keeps its own message.
 */
export async function showFailure(error: unknown): Promise<void> {
  if (error instanceof WorkRefusal && !error.detailed)
    await vscode.commands.executeCommand('moesis.openSidebar');
  else
    await vscode.window.showErrorMessage(error instanceof WorkRefusal ? error.message : String(error));
}

/** A project as this guard needs it: a local folder and the identity of its saved records. */
export type WorkProject = {
  identity: string;
  name: string;
  root: string;
  folder: vscode.Uri
};

/**
 * A local trust decision expires when the workspace or account changes.
 */
export type WorkAdmission = {
  projects: readonly WorkProject[];
  basis: string
};

/** What a page shows about starting new work in a project. The host decides it; a page only draws it. */
export type WorkView = {
  state: 'active' | 'checking' | WorkReason;
  message: string;
  /** Whether new work was refused here since it was last possible, so the page explains it now. */
  asked: boolean;
  /** Whether this computer knows the folder of the active project, confirmed here earlier. */
  canOpenActive: boolean;
  /** The folder name of that project on this computer. */
  activeName?: string;
  /** A deliberate local switch never moves an account registration. */
  local?: boolean;
  /** The registration a move would replace. */
  revision?: number;
  /** A move that waits for an answer, and whether its target is this project. */
  move?: {
    requestedAt: string;
    here: boolean
  }
};

/** Shows what each plan includes, on the website. */
export const openPlans = async (): Promise<void> => void await vscode.env.openExternal(vscode.Uri.parse('https://moesis.dev/pricing'));

/** The choices a page can offer beside that message. */
export const workActions = ['check', 'move', 'open-active', 'plans', 'sign-in', 'use'] as const;
export type WorkAction = typeof workActions[number];
/** A choice made on a page, with the project for which it was drawn. The host compares that with its own project. */
export type WorkRequest = {
  type: 'work';
  action: WorkAction;
  project: string
};

/** Validates a choice from a page. Anything else is ignored. */
export function decodeWorkRequest(message: Record<string, unknown>): WorkRequest | undefined {
  return workActions.includes(message.action as WorkAction) && typeof message.project === 'string' && message.project.length <= 64
    ? { type: 'work', action: message.action as WorkAction, project: message.project } : undefined;
}

/** What this computer last confirmed for one account. It can only withhold automatic work, never admit any. */
type Remembered = {
  account: string;
  active?: {
    identity: string;
    name: string;
    root: string;
    /** The registration it was confirmed under. A later registration is another project's. */
    registration: string
  };
  others: string[]
};

const rememberedKey = 'moesis.projectWork.v1';
/** Local work requires trust. Only explicit hosted registration actions contact the account service. */
export function projectWork(context: vscode.ExtensionContext, account: AccountService) {
  const changed = new vscode.EventEmitter<void>();
  const answers = new Map<string, {
    view: FreeProjectView;
    at: number
  }>();
  const asking = new Map<string, Promise<FreeProjectView>>();
  const references = new Map<string, Promise<WorkProject | undefined>>();
  let generation = 0;
  let person = who();
  let lastStatus = account.current();

  const offline = () => {
    const status = account.current();
    return status.state !== 'entitled' || status.viewAs?.unsure;
  };
  function who(): string {
    let site = '';
    try {
      site = account.site();
    } catch {
      // An invalid setting reaches no service, so nothing is confirmed there.
    }
    return `${site}\n${account.current().email ?? ''}`;
  }

  function remembered(): Remembered {
    const saved = context.globalState.get<Remembered>(rememberedKey);
    return saved?.account === person ? saved : { account: person, others: [] };
  }

  async function remember(project: WorkProject, view: FreeProjectView): Promise<void> {
    if (!account.current().email || view.state !== 'paid' && view.state !== 'registered' && view.state !== 'unregistered')
      return;
    const before = remembered();
    const others = before.others.filter(item => item !== project.identity);
    const elsewhere = view.state === 'registered' && !view.thisProject;
    const next: Remembered = {
      account: person, others: elsewhere ? [...others, project.identity].slice(-200) : others,
      ...(view.state === 'registered' && view.thisProject && view.projectId ? { active: { identity: project.identity, name: project.name, root: project.root, registration: view.projectId } }
        : before.active && view.state !== 'unregistered' ? { active: before.active } : {})
    };
    if (JSON.stringify(next) !== JSON.stringify(before))
      await context.globalState.update(rememberedKey, next);
  }

  /** The account or site changed, so no earlier answer describes it. Work admitted before stops at its next step. */
  function reset(): void {
    generation++;
    answers.clear();
    asking.clear();
  }

  async function ask(project: WorkProject): Promise<FreeProjectView> {
    const { identity } = project;
    const pending = asking.get(identity);
    if (pending)
      return pending;
    const started = generation;
    const request = portableProjectIdentity(context, project.folder, identity).then(portable => account.freeProject(portable))
      .catch((error: unknown): FreeProjectView => ({ state: 'unavailable', message: error instanceof Error ? error.message : messages.unverified }))
      .then(async view => {
        if (started !== generation)
          return { state: 'unavailable', message: messages.unverified } satisfies FreeProjectView;
        const before = JSON.stringify(answers.get(identity)?.view);
        answers.set(identity, { view, at: Date.now() });
        await remember(project, view);
        if (before !== JSON.stringify(view))
          changed.fire();
        return view;
      }).finally(() => {
        if (asking.get(identity) === request)
          asking.delete(identity);
      });
    asking.set(identity, request);
    return request;
  }

  /** The open project that holds a file. Text that was never saved belongs to the window's first project. */
  async function projectOf(uri: vscode.Uri): Promise<WorkProject | undefined> {
    const folder = uri.scheme === 'untitled' ? vscode.workspace.workspaceFolders?.[0] : vscode.workspace.getWorkspaceFolder(uri);
    if (!folder || folder.uri.scheme !== 'file')
      return undefined;
    const key = folder.uri.toString();
    let reference = references.get(key);
    if (!reference) {
      reference = projectReference(folder.uri.fsPath, folder.name).then(found => ({ ...found, folder: folder.uri }), () => undefined);
      references.set(key, reference);
    }
    return reference;
  }

  async function admitted(projects: readonly WorkProject[]): Promise<WorkAdmission> {
    if (!vscode.workspace.isTrusted)
      throw new WorkRefusal('unverified', 'Trust this workspace before starting work.');
    return { projects, basis: 'local:' + generation + ':' + JSON.stringify(projects.map(item => [item.identity, item.root])) };
  }

  /** Confirms new work in these projects. Throws a `WorkRefusal` before anything has started. */
  async function confirm(...projects: readonly WorkProject[]): Promise<WorkAdmission> {
    return admitted(projects);
  }

  /** Confirms new work on these files, each in its own project. Every file is checked before any work is admitted. */
  async function confirmFiles(uris: readonly string[]): Promise<WorkAdmission> {
    const projects: WorkProject[] = [];
    let outside = false;
    for (const uri of new Set(uris)) {
      const project = await projectOf(vscode.Uri.parse(uri));
      if (project)
        projects.push(project);
      else
        outside = true;
    }
    if (outside) {
      // A file outside every open folder belongs to no project that could be the active one.
      if (!await account.paidEarlier())
        throw new WorkRefusal('outside-project');
    }
    return admitted(projects);
  }

  /** Confirms again before a later protected step, on the same basis as the admission. */
  async function still(admission: WorkAdmission): Promise<void> {
    if ((await admitted(admission.projects)).basis !== admission.basis)
      throw new WorkRefusal('unverified', 'The workspace or account changed. Review this action again.');
  }

  function discovery(_project: WorkProject): 'allowed' | 'waiting' | 'withheld' {
    return vscode.workspace.isTrusted ? 'allowed' : 'withheld';
  }

  async function discover(project: WorkProject): Promise<void> {
    await admitted([project]);
  }

  function permitted(_project: WorkProject): boolean {
    return vscode.workspace.isTrusted;
  }

  async function automatic(project: WorkProject): Promise<boolean> {
    return permitted(project);
  }

  /** The active project's folder, when this computer confirmed it under the registration that is current. */
  function activeHere(view: FreeProjectView | undefined): Remembered['active'] {
    const { active } = remembered();
    return active && view?.state === 'registered' && !view.thisProject && view.projectId === active.registration ? active : undefined;
  }

  function view(_project: WorkProject): WorkView {
    return { state: vscode.workspace.isTrusted ? 'active' : 'unverified', local: true, asked: false,
      canOpenActive: false, message: vscode.workspace.isTrusted ? '' : 'Trust this workspace to start work.' };
  }

  const answer = (project: WorkProject): FreeProjectView | undefined => answers.get(project.identity)?.view;

  let unresolved: ((active?: {
    identity: string;
    name: string
  }) => Promise<string | undefined>) | undefined;

  /** Carries out a choice made beside the message. The page names the project it was drawn for. */
  async function act({ action, project: named }: WorkRequest, project: WorkProject | undefined): Promise<string | undefined> {
    if (!project || project.identity !== named)
      throw new Error('The page moved to another project. Try again.');
    if (offline() && ['move', 'open-active', 'check', 'use'].includes(action))
      throw new Error('This account action is unavailable. Local work needs only a trusted workspace.');
    switch (action) {
      case 'sign-in':
        // The sidebar shows the code to confirm and how the sign-in ended.
        await vscode.commands.executeCommand('moesis.openSidebar');
        void account.signIn();
        return undefined;
      case 'plans':
        await openPlans();
        return undefined;
      case 'check':
        answers.delete(project.identity);
        changed.fire();
        await ask(project);
        return undefined;
      case 'use': {
        // Registration is the customer's explicit choice of this project; it is never made on their behalf.
        if (!vscode.workspace.isTrusted)
          throw new Error('Trust this workspace before using it as your Free project.');
        const registered = await account.freeProject(await portableProjectIdentity(context, project.folder, project.identity), true);
        answers.delete(project.identity);
        await ask(project);
        changed.fire();
        if (registered.state !== 'registered')
          throw new Error('message' in registered ? registered.message : messages.unverified);
        return `${project.name} is your active Free project. It stays with your account on every computer on which you sign in.`;
      }
      case 'open-active': {
        const active = activeHere(answers.get(project.identity)?.view);
        if (!active || !await stat(active.root).then(facts => facts.isDirectory(), () => false))
          throw new Error('The folder of your active project is no longer at its last place on this computer.');
        await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(active.root), { forceNewWindow: true });
        return undefined;
      }
      case 'move': {
        const held = await unresolved?.(remembered().active);
        if (held)
          throw new Error(held);
        answers.delete(project.identity);
        const now = await ask(project);
        if (now.state !== 'registered' || now.thisProject || !now.revision)
          throw new Error(now.state === 'registered' && now.thisProject ? 'This project is already your Free project.' : messages.unverified);
        const sent = await account.moveFreeProject(await portableProjectIdentity(context, project.folder, project.identity), now.revision);
        answers.delete(project.identity);
        await ask(project);
        return sent;
      }
    }
  }

  context.subscriptions.push(changed, account.changed(() => {
    const now = who();
    const status = account.current();
    if (now !== person || lastStatus.state !== status.state || lastStatus.plan !== status.plan || lastStatus.viewAs?.viewing !== status.viewAs?.viewing) {
      lastStatus = status;
      person = now;
      reset();
    }
    // A plan, a seat or a sign-in may have changed, so the next question is asked and not answered from here.
    for (const known of answers.values())
      known.at = 0;
    changed.fire();
  }), vscode.workspace.onDidChangeWorkspaceFolders(() => {
    references.clear();
    generation++;
  }));
  return {
    act, answer, automatic, changed: changed.event, confirm, confirmFiles, discover, discovery, permitted, projectOf, still, view,
    /** Names what must end or be reconciled before the Free project may move. Set once that work can be read. */
    beforeMove: (check: NonNullable<typeof unresolved>) => {
      unresolved = check;
    }
  };
}

export type ProjectWork = ReturnType<typeof projectWork>;

import { hostname } from 'node:os';
import * as vscode from 'vscode';
import type { PortableProjectIdentity } from './free-project.js';
import { localFree, pictureDepths } from './project-pictures.js';
import type { Pictures } from './project-pictures.js';
import { ManagedRefusal } from './managed-review.js';
import type { ManagedTransport } from './managed-review.js';

const tokenKey = 'moesis.account.token';
const knownKey = 'moesis.account.lastKnown.v1';
/** How often an editor of someone who can see Moesis as another looks for a choice that was made elsewhere, in front and behind another window. */
const viewMs = 4000;
const viewBehindMs = 15_000;
/** After this long without the window in front, nothing is asked any more until it returns. */
const viewRestMs = 30 * 60_000;
/** How often the plan of an account is read again while the window is in front. */
const planMs = 5 * 60_000;
const recentMs = 60_000;
/** How long a view stays on screen while the service does not answer. Afterwards nothing is shown that it might not allow any more. */
const unconfirmedMs = 60_000;
/** Someone who comes back to the editor may have bought or ended a plan meanwhile. */
const returnMs = 5000;
const productionOrigin = 'https://account.moesis.dev';
const stagingOrigin = 'https://account-staging.moesis.dev';
// The computer's name tells two linked computers apart on the account page. The service accepts up to 80 characters.
const computer = hostname().replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 50);
const clientName = computer ? `Moesis for VS Code · ${computer}` : 'Moesis for VS Code';

/** What the workbench shows about the Moesis account. Local work never depends on it. */
export type AccountView = {
  /** `checking`: nothing has been confirmed in this window yet; the last known email, plan and views are shown meanwhile. */
  state: 'checking' | 'entitled' | 'limit-exhausted' | 'no-account' | 'not-entitled' | 'service-unavailable' | 'signing-in';
  message: string;
  /** Why the last sign-in ended without one, or that it ended. It stays until it is dismissed or signing in starts again. */
  notice?: string;
  email?: string;
  plan?: string;
  features: readonly string[];
  /** What the service sent about the project pictures, as it came. */
  pictures?: unknown;
  /** The account site this editor uses, so a plan of another site is never mistaken for this one. */
  host?: string;
  /** The code the customer confirms in the browser while a sign-in is in progress. */
  userCode?: string;
  /** The service says that the Terms in force wait for an agreement. It only adds a link; the service alone decides what that stops. */
  termsToReview?: true;
  /** What this person may look through: plans for the owner of Moesis, members for who manages a workspace. The service sends it to nobody else. */
  viewAs?: ViewChoices
};

export type ViewRole = 'admin' | 'member' | 'owner';
export type ViewChoices = {
  /** What is looked through, or nothing while their own plan answers. */
  viewing: string | null;
  /** The name of that plan or member. */
  name?: string;
  /** The plan they pay for. */
  plan: string;
  /** Who they are in their own workspace while they look through a plan, when that plan works in one. */
  role?: ViewRole;
  views: {
    id: string;
    name: string;
    /** True for a plan that is only a saved draft. */
    draft: boolean
  }[];
  members: {
    id: string;
    name: string;
    /** Their workspace, and their plan there or that they have no seat. */
    note: string
  }[];
  /** The service did not confirm it lately, so what it allows is not shown until it answers again. */
  unsure?: true
};

/** The Free project allowance for the project open in this window, as the account service reports it. */
export type FreeProjectView =
  | {
    state: 'signed-out' | 'unavailable';
    message: string
  }
  /** The account service in use does not offer project registration yet; nothing is shown. */
  | {
    state: 'not-offered'
  }
  /** A paid plan covers every project; a Free registration, if any, is kept for a later return to Free. */
  | {
    state: 'paid';
    plan: string
  }
  | {
    state: 'unregistered'
  }
  | {
    state: 'registered';
    thisProject: boolean;
    registeredAt: string;
    /** The registration itself and how often it has moved, so work admitted under an earlier one is recognized. */
    projectId?: string;
    revision?: number;
    /** A requested move that waits for an answer. */
    move?: {
      requestedAt: string;
      here: boolean
    }
  }
  | {
    state: 'refused';
    message: string
  };

/**
 * A refusal from the account service, or no answer at all. Without a `code` nothing came back, so a change may or may
 * not have been saved and is never assumed either way.
 */
export class ServiceRefusal extends Error {
  public readonly code?: string;

  public constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }

  /** Whether the service decided about the request itself. Being asked to wait decides nothing. */
  public get decided(): boolean {
    return this.code !== undefined && this.code !== 'rate-limited';
  }
}

/** The addresses shared work, machines and usage counts live at. Nothing else is reachable through `request`. */
const sharedAddress = /^\/v1\/(?:view|managed\/usage|(?:workspaces|machines)(?:\/[a-z0-9-]{1,40}){0,5})(?:\?[\w=&%.:-]{1,600})?$/;

type Known = {
  email: string;
  plan?: string;
  features: string[];
  pictures?: unknown
};

/** Whether a plan is none or Free. The service names a plan by its key or by the name it is shown under. */
const unpaid = (plan: string | undefined): boolean => !plan || plan.toLowerCase() === 'free';
const viewRoles: readonly unknown[] = ['admin', 'member', 'owner'] satisfies ViewRole[];

/** What can be looked through, as the service lists it. Anything unexpected leaves the choice out. */
function decodeViews(value: unknown): ViewChoices | undefined {
  const answer = value as {
    viewing?: unknown;
    plan?: unknown;
    role?: unknown;
    views?: unknown;
    members?: unknown;
    workspace?: unknown
  } | null | undefined;
  if (!answer || typeof answer.plan !== 'string' || !Array.isArray(answer.views))
    return undefined;
  const views = (answer.views.slice(0, 20) as {
    id?: unknown;
    name?: unknown;
    basis?: unknown;
    shared?: unknown
  }[]).flatMap(item => typeof item?.id === 'string' && typeof item.name === 'string'
    ? [{ id: item.id.slice(0, 60), name: item.name.slice(0, 60), draft: item.basis === 'draft', shared: item.shared === true }] : []);
  const people = (Array.isArray(answer.members) ? answer.members.slice(0, 500) : []) as {
    id?: unknown;
    name?: unknown;
    plan?: unknown;
    seat?: unknown;
    workspace?: unknown
  }[];
  const members = people.flatMap(item => typeof item?.id === 'string' && typeof item.name === 'string'
    ? [{ id: item.id.slice(0, 60), name: item.name.slice(0, 80), note: [item.workspace, item.seat === true ? item.plan : 'no seat'].filter((part): part is string => typeof part === 'string').map(part => part.slice(0, 60)).join(' · ') }] : []);
  const viewing = typeof answer.viewing === 'string' ? answer.viewing : null;
  const plan = views.find(item => item.id === viewing);
  return {
    viewing, name: plan?.name ?? members.find(item => item.id === viewing)?.name, plan: answer.plan.slice(0, 60), views: views.map(({ draft, id, name }) => ({ id, name, draft })), members,
    // The role only counts where their own workspace shows the plan.
    ...(plan?.shared && answer.workspace === true && viewRoles.includes(answer.role) ? { role: answer.role as ViewRole } : {})
  };
}

/** Validates a choice of a view from a page. Whether this person may choose it is for the service to decide. */
export function decodeViewChoice({ id, role }: Record<string, unknown>): {
  type: 'accountView';
  id: string | null;
  role?: ViewRole
} | undefined {
  if (id !== null && (typeof id !== 'string' || !id || id.length > 60) || role !== undefined && !viewRoles.includes(role))
    return undefined;
  return { type: 'accountView', id, ...(role ? { role: role as ViewRole } : {}) };
}

/** The account service this client may talk to: the production origin, or a loopback address for development. */
function serviceOrigin(): string {
  const configured = vscode.workspace.getConfiguration('moesis.account').get<string>('serviceOrigin')?.trim();
  if (!configured)
    return productionOrigin;
  const url = new URL(configured);
  const loopback = url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);
  if (url.origin !== productionOrigin && url.origin !== stagingOrigin && !loopback)
    throw new Error('The Moesis account service setting must be empty, the staging address or a loopback development address.');
  return url.origin;
}

/**
 * Moesis account sign-in for this editor. The customer approves the link in their browser; this client only ever
 * holds an opaque token, kept in the editor's secret storage. Requests carry that token and the client's name, and
 * no project content in device authentication. Only a separately approved managed review includes observations.
 * A link to the editor is received here for all of Moesis, and one to the documentation goes to `guide`.
 */
export function accountService(context: vscode.ExtensionContext, guide: (query: string) => Promise<void>) {
  const changed = new vscode.EventEmitter<void>();
  let signing: {
    userCode: string;
    cancelled: boolean
  } | undefined;
  /** True from the click on Sign in until the service answers with a code or fails. */
  let starting = false;
  let cached: {
    view: AccountView;
    at: number
  } | undefined;
  let notice = '';
  let identityGeneration = 0;
  let signingOut = false;
  /** The newest answer in which the service confirmed this account, in this window. The saved one bridges a start only. */
  let lastAnswer: Known | undefined;

  // Sign-out or a replaced token invalidates pending replies as well as the displayed plan.
  function invalidateIdentity(): void {
    identityGeneration++;
    cached = undefined;
    confirmed = undefined;
    lastAnswer = undefined;
    revision = 0;
    refresh();
  }
  /** The newest choice of a view that this window knows. An answer from before it is never shown. */
  let revision = 0;
  /** What was looked through when the service answered last, and when that was. */
  let confirmed: {
    at: number;
    viewAs: ViewChoices
  } | undefined;
  let checking = false;
  let renewing = false;
  /** The account's legal page was opened, so the account is asked again when this window is in front again. */
  let returning = false;

  async function call(path: string, init: {
    body?: unknown;
    token?: string
  } = {}): Promise<Response> {
    return fetch(`${serviceOrigin()}${path}`, {
      method: init.body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { Accept: 'application/json', ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body)
    });
  }

  const managed: ManagedTransport = async (path, body, expected) => {
    const origin = serviceOrigin();
    const token = await context.secrets.get(tokenKey);
    if (!token)
      throw new Error('Sign in from the Moesis sidebar to use managed reviews.');
    if ((origin !== stagingOrigin && origin !== productionOrigin) || (expected && expected !== origin) || !vscode.workspace.isTrusted)
      throw new Error('Reopen this trusted project and review the account service address.');
    const response = await fetch(origin + '/v1/managed/' + path, {
      method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(24000), redirect: 'error',
      // The managed contract this editor speaks: only public fields, and from 3 work that is included without a price.
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'X-Moesis-Managed': '3' },
      body: body ? JSON.stringify(body) : undefined
    }).catch(() => undefined);
    const data = await response?.json().catch(() => undefined) as {
      error?: {
        code?: unknown;
        message?: string
      }
    } | undefined;
    if (!response?.ok || !data) {
      const code = data?.error?.code;
      throw new ManagedRefusal(data?.error?.message?.slice(0, 220) || (body ? 'No answer arrived, so the result is unknown. Check for the answer before sending anything else.' : 'Cannot retrieve available operations.'),
        typeof code === 'string' ? code.slice(0, 60) : undefined);
    }
    return { origin, data };
  };

  /**
   * One signed-in request about shared work, machines or managed usage. The answer is the service's decision at this
   * moment: nothing is kept here that could outlive a seat, a role or a plan.
   */
  async function request(method: 'DELETE' | 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<unknown> {
    if (!sharedAddress.test(path))
      throw new Error('That is not an address for shared work.');
    const token = await context.secrets.get(tokenKey);
    if (!token)
      throw new ServiceRefusal('Sign in from the Moesis sidebar to use shared work.', 'signed-out');
    const text = body === undefined ? undefined : JSON.stringify(body);
    if (text && text.length > 250000)
      throw new Error('That is too large to share.');
    const response = await fetch(serviceOrigin() + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(15000), body: text,
      // A change names its type even without a body: the account site takes one that does not for a form on another site.
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}`, ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) }
    }).catch(() => undefined);
    if (response?.status === 204)
      return null;
    const data = await response?.json().catch(() => undefined) as {
      error?: {
        code?: unknown;
        message?: unknown
      }
    } | undefined;
    if (response?.ok && data)
      return data;
    if (response?.status === 401)
      refresh();
    if (response?.status === 404 && !data)
      throw new ServiceRefusal('This Moesis account service does not offer shared work yet.', 'not-offered');
    const { code, message } = data?.error ?? {};
    if (!response || response.status >= 500 || typeof code !== 'string')
      throw new ServiceRefusal(method === 'GET' ? 'The Moesis account service did not answer. Nothing was changed.' : 'No answer arrived, so this may or may not have been saved. Refresh to see the current state.');
    throw new ServiceRefusal(typeof message === 'string' ? message.slice(0, 300) : 'The Moesis account service refused that.', code.slice(0, 60));
  }

  const known = () => context.globalState.get<Known>(knownKey);
  /**
   * The plan and the views that the service confirmed last for a paying account. They bridge the start of a window and
   * an unreachable service, so that what was paid for does not disappear with the connection. While another plan is
   * looked through, nothing is remembered.
   */
  const remembered = (previous: Known | undefined): Pick<AccountView, 'pictures' | 'plan'> =>
    previous && !unpaid(previous.plan) && !confirmed?.viewAs.viewing ? { plan: previous.plan, pictures: previous.pictures } : {};
  const localWork = 'Free local work is available with your own coding agent or provider.';

  async function read(generation: number): Promise<AccountView> {
    if (signingOut)
      return { state: 'no-account', ...localFree, message: localWork };
    if (signing)
      return { state: 'signing-in', features: [], userCode: signing.userCode, message: `Confirm the code ${signing.userCode} in your browser to finish signing in.` };
    if (starting)
      return { state: 'signing-in', features: [], message: 'Contacting the Moesis account service…' };
    const token = await context.secrets.get(tokenKey);
    if (!token || generation !== identityGeneration)
      return { state: 'no-account', ...localFree, message: notice || localWork, ...(notice ? { notice } : {}) };
    const previous = lastAnswer ?? known();
    /** Keep the known account, its plan and its views. No feature comes along: every hosted action still asks the service. */
    const silent = (message: string): AccountView => ({
      state: 'service-unavailable', ...localFree, ...remembered(previous), email: previous?.email, message,
      ...(confirmed ? { viewAs: { ...confirmed.viewAs, ...(confirmed.viewAs.viewing && Date.now() - confirmed.at > unconfirmedMs ? { unsure: true as const } : {}) } } : {})
    });
    let response: Response;
    try {
      response = await call('/v1/entitlement', { token });
    } catch {
      return silent(`The Moesis account service cannot be reached right now. ${localWork}`);
    }
    if (generation !== identityGeneration)
      return { state: 'checking', ...localFree, message: localWork };
    if (response.status === 401) {
      await context.secrets.delete(tokenKey);
      await context.globalState.update(knownKey, undefined);
      confirmed = undefined;
      lastAnswer = undefined;
      notice = `Your sign-in has ended. Sign in again when you need it. ${localWork}`;
      return { state: 'no-account', ...localFree, message: notice, notice };
    }
    const body = response.ok ? await response.json().catch(() => undefined) as {
      state?: unknown;
      plan?: unknown;
      features?: unknown;
      account?: {
        email?: unknown
      };
      renewToken?: unknown;
      termsToReview?: unknown;
      pictures?: unknown;
      viewRevision?: unknown;
      views?: unknown
    } | undefined : undefined;
    if (!body || typeof body.account?.email !== 'string' || !['entitled', 'limit-exhausted', 'not-entitled'].includes(body.state as string))
      return silent(`The Moesis account service gave an unexpected answer. ${localWork}`);
    if (generation !== identityGeneration)
      return { state: 'checking', ...localFree, message: localWork };
    if (Number.isSafeInteger(body.viewRevision)) {
      // Two answers can cross on the way. The one from before the latest choice is left out, and the next one counts.
      if (Number(body.viewRevision) < revision && cached)
        return cached.view;
      revision = Number(body.viewRevision);
    }
    const features = Array.isArray(body.features) && body.features.length <= 256
      ? body.features.filter((item): item is string => typeof item === 'string' && item.length <= 128) : [];
    const plan = typeof body.plan === 'string' ? body.plan.slice(0, 60) : undefined;
    const email = body.account.email.slice(0, 254);
    const { pictures } = body;
    const answer = { email, plan, features, pictures } satisfies Known;
    if (JSON.stringify(known()) !== JSON.stringify(answer))
      await context.globalState.update(knownKey, answer);
    if (body.renewToken === true)
      await renew(token);
    const state = body.state as 'entitled' | 'limit-exhausted' | 'not-entitled';
    const viewAs = body.views === true ? decodeViews(await request('GET', '/v1/view').catch(() => undefined)) ?? confirmed?.viewAs : undefined;
    if (generation !== identityGeneration)
      return { state: 'checking', ...localFree, message: localWork };
    confirmed = viewAs && { at: Date.now(), viewAs };
    lastAnswer = answer;
    return {
      state, email, plan, features, pictures, ...(viewAs ? { viewAs } : {}), ...(body.termsToReview === true ? { termsToReview: true as const } : {}),
      message: viewAs?.viewing ? `Signed in as ${email}. You see Moesis as ${viewAs.name ?? plan}. Your own plan is ${viewAs.plan}.`
        : state === 'entitled' ? `Signed in as ${email} on the ${plan ?? 'current'} plan.`
          : state === 'limit-exhausted' ? `Signed in as ${email}. This period's limit on the ${plan ?? 'current'} plan is used up. ${localWork}`
            : `Signed in as ${email}. Early access has been requested. ${localWork}`
    };
  }

  /**
   * Replaces a token the service asks this editor to renew. The replaced token keeps working for a few minutes, so an
   * answer lost on the way signs nothing out at once. When another window renewed first, the token it stored is used.
   */
  async function renew(token: string): Promise<void> {
    if (renewing)
      return;
    renewing = true;
    try {
      const response = await call('/v1/device/renew', { token, body: {} });
      const answer = response.ok ? await response.json().catch(() => undefined) as {
        token?: unknown
      } | undefined : undefined;
      if (typeof answer?.token !== 'string' || !/^mct_[A-Za-z0-9_-]{43}$/.test(answer.token))
        return;
      if (await context.secrets.get(tokenKey) === token)
        await context.secrets.store(tokenKey, answer.token);
      else
        // The person signed out or in again meanwhile: the new token is not kept, so it is ended at once.
        await call('/v1/sign-out', { token: answer.token, body: {} }).catch(() => undefined);
    } catch {
      // The current token keeps working, and the next check asks again.
    } finally {
      renewing = false;
    }
  }

  /** The current account state. Answers are reused for a minute so opening views does not call the service each time. */
  async function view(force = false): Promise<AccountView> {
    if (!force && !signing && !starting && cached && Date.now() - cached.at < recentMs)
      return cached.view;
    const generation = identityGeneration;
    const fresh = await read(generation).catch((error: unknown): AccountView => ({ state: 'service-unavailable', ...localFree, message: error instanceof Error ? error.message : 'The Moesis account service is not configured.' }));
    if (generation !== identityGeneration)
      return cached?.view ?? view();
    cached = { view: fresh, at: Date.now() };
    return fresh;
  }

  /**
   * The account state for a view that must not wait: the last answer in this window, or the last known email and plan
   * while the first answer is fetched. `changed` fires when a newer answer differs from the one returned here.
   */
  function current(): AccountView {
    const shown: AccountView = cached?.view ?? { state: 'checking', ...localFree, ...remembered(lastAnswer ?? known()), email: (lastAnswer ?? known())?.email, message: 'Checking your Moesis account…' };
    if (!checking && (!cached || signing || starting || Date.now() - cached.at >= recentMs)) {
      checking = true;
      void view().then(fresh => {
        checking = false;
        if (JSON.stringify(fresh) !== JSON.stringify(shown))
          changed.fire();
      });
    }
    return shown;
  }

  /** Marks the last answer out of date. It stays on screen until the next one arrives, so views do not blink. */
  function refresh(): void {
    if (cached)
      cached.at = 0;
    changed.fire();
  }

  /**
   * Reads the account again without a word and tells every page only when the answer differs. The plan can change away
   * from this editor: bought or ended on the website, or looked at through another view there.
   */
  async function lookAgain(): Promise<void> {
    if (checking || signing || starting || !cached || cached.view.state === 'no-account')
      return;
    checking = true;
    const before = JSON.stringify(cached.view);
    const fresh = await view(true).finally(() => {
      checking = false;
    });
    if (JSON.stringify(fresh) !== before)
      changed.fire();
  }

  /** Reads the account again because the developer asked. The answer is the service's own; nothing here can widen it. */
  async function recheck(): Promise<AccountView> {
    const fresh = await view(true);
    changed.fire();
    return fresh;
  }

  /**
   * Sees Moesis as a plan or a member has it, or as this account has it again. The same choice again reads everything
   * afresh. The service checks for each request who this is and what they may choose; nothing here can widen it.
   */
  async function viewAs(id: string | null, role?: ViewRole): Promise<void> {
    const answer = await request('PUT', '/v1/view', { view: id, ...(role ? { role } : {}) }) as {
      revision?: unknown
    } | null;
    if (Number.isSafeInteger(answer?.revision))
      revision = Math.max(revision, Number(answer!.revision));
    await recheck();
  }

  /** Starts a sign-in the customer finishes in their browser. Resolves when it is approved, denied, cancelled or expires. */
  async function signIn(): Promise<void> {
    if (signing || starting)
      return;
    notice = '';
    starting = true;
    refresh();
    let started: {
      deviceCode?: unknown;
      userCode?: unknown;
      verificationUrl?: unknown;
      intervalSeconds?: unknown;
      expiresInSeconds?: unknown
    } | undefined;
    try {
      const response = await call('/v1/device/start', { body: { clientName } });
      started = response.ok ? await response.json() as typeof started : undefined;
    } catch {
      started = undefined;
    }
    starting = false;
    if (!started || typeof started.deviceCode !== 'string' || typeof started.userCode !== 'string' || typeof started.verificationUrl !== 'string' ||
      new URL(started.verificationUrl).origin !== serviceOrigin()) {
      notice = `Sign-in is not available right now: the Moesis account service did not answer. ${localWork}`;
      return refresh();
    }
    const attempt = { userCode: started.userCode.slice(0, 12), cancelled: false };
    signing = attempt;
    refresh();
    await vscode.env.openExternal(vscode.Uri.parse(started.verificationUrl));
    const interval = Math.min(15, Math.max(2, Number(started.intervalSeconds) || 3)) * 1000;
    const deadline = Date.now() + Math.min(900, Math.max(60, Number(started.expiresInSeconds) || 600)) * 1000;
    let outcome = 'expired';
    while (!attempt.cancelled && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, interval));
      const answer = await call('/v1/device/token', { body: { deviceCode: started.deviceCode } }).then(response => response.json() as Promise<{
        status?: unknown;
        token?: unknown
      }>, () => undefined);
      if (answer?.status === 'approved' && typeof answer.token === 'string') {
        await context.secrets.store(tokenKey, answer.token);
        outcome = 'approved';
        break;
      }
      if (answer?.status === 'denied' || answer?.status === 'expired') {
        outcome = answer.status;
        break;
      }
    }
    if (signing === attempt)
      signing = undefined;
    notice = attempt.cancelled ? '' : outcome === 'denied' ? 'The sign-in was denied in the browser.' : outcome === 'expired' ? 'The sign-in was not confirmed in time. Start again when you are ready.' : '';
    refresh();
  }

  /** Stops a sign-in that waits for the browser, or dismisses what the last one left to say. */
  function cancelSignIn(): void {
    if (!signing && !notice)
      return;
    if (signing)
      signing.cancelled = true;
    signing = undefined;
    notice = '';
    refresh();
  }

  /** Forgets the token on this computer and asks the service to revoke it. */
  async function signOut(): Promise<void> {
    if (signingOut)
      return;
    signingOut = true;
    notice = '';
    invalidateIdentity();
    let token: string | undefined;
    try {
      token = await context.secrets.get(tokenKey);
      await context.secrets.delete(tokenKey);
      await context.globalState.update(knownKey, undefined);
    } finally {
      signingOut = false;
      invalidateIdentity();
    }
    if (token)
      await call('/v1/sign-out', { body: {}, token }).catch(() => undefined);
  }

  /**
   * Reads, or with `claim` registers, the Free project for a project identity. Only the identity's digest is sent. A
   * claim registers the account's one Free project; a different project already registered is refused, never replaced.
   */
  async function freeProject(identity: PortableProjectIdentity, claim = false): Promise<FreeProjectView> {
    const token = await context.secrets.get(tokenKey);
    if (!token)
      return { state: 'signed-out', message: 'Sign in to register this project.' };
    if (!vscode.workspace.isTrusted)
      return { state: 'unavailable', message: 'Trust this workspace to register it.' };
    const response = await call(claim ? '/v1/projects/free/claim' : '/v1/projects/free/status', { token, body: identity }).catch(() => undefined);
    if (response?.status === 404)
      return { state: 'not-offered' };
    if (response?.status === 401) {
      refresh();
      return { state: 'signed-out', message: 'Your sign-in has ended. Free local work is still available.' };
    }
    const body = await response?.json().catch(() => undefined) as {
      plan?: unknown;
      projectId?: unknown;
      revision?: unknown;
      move?: {
        requestedAt?: unknown;
        here?: unknown
      } | null;
      registered?: {
        registeredAt?: unknown;
        projectId?: unknown;
        revision?: unknown
      } | null;
      thisProject?: unknown;
      registeredAt?: unknown;
      error?: {
        message?: unknown
      }
    } | undefined;
    if (!response || !body)
      return { state: 'unavailable', message: 'The Moesis account service cannot be reached right now.' };
    if (response.status === 409 || response.status === 403)
      return { state: 'refused', message: typeof body.error?.message === 'string' ? body.error.message.slice(0, 300) : 'This project cannot be registered.' };
    if (!response.ok)
      return { state: 'unavailable', message: 'The Moesis account service gave an unexpected answer.' };
    if (claim)
      return typeof body.registeredAt === 'string' ? { state: 'registered', thisProject: true, registeredAt: body.registeredAt } : { state: 'unavailable', message: 'The registration could not be confirmed.' };
    if (typeof body.plan !== 'string')
      return { state: 'unavailable', message: 'The Moesis account service gave an unexpected answer.' };
    const previous = known();
    if (previous && unpaid(previous.plan) !== unpaid(body.plan)) {
      // The plan this editor falls back to offline follows the newest answer, so an ended plan is not remembered as paid.
      await context.globalState.update(knownKey, { ...previous, plan: body.plan.slice(0, 60) } satisfies Known);
      refresh();
    }
    if (!unpaid(body.plan))
      return { state: 'paid', plan: body.plan };
    if (!body.registered)
      return { state: 'unregistered' };
    return typeof body.registered.registeredAt === 'string'
      ? {
        state: 'registered', thisProject: body.thisProject === true, registeredAt: body.registered.registeredAt,
        ...(typeof body.registered.projectId === 'string' ? { projectId: body.registered.projectId.slice(0, 36) } : {}),
        ...(Number.isSafeInteger(body.registered.revision) ? { revision: Number(body.registered.revision) } : {}),
        ...(typeof body.move?.requestedAt === 'string' ? { move: { requestedAt: body.move.requestedAt, here: body.move.here === true } } : {})
      }
      : { state: 'unavailable', message: 'The Moesis account service gave an unexpected answer.' };
  }

  /**
   * Asks for the account's Free project to move to this project. Nothing moves now: Slashand answers the request, and
   * the current project stays active until then.
   */
  async function moveFreeProject(identity: PortableProjectIdentity, revision: number): Promise<string> {
    const token = await context.secrets.get(tokenKey);
    if (!token || !vscode.workspace.isTrusted)
      throw new Error('Sign in and trust this workspace before moving your Free project.');
    const response = await call('/v1/projects/free/move', { token, body: { ...identity, revision } }).catch(() => undefined);
    const body = await response?.json().catch(() => undefined) as {
      requestedAt?: unknown;
      error?: {
        code?: unknown;
        message?: unknown
      }
    } | undefined;
    if (response?.status === 404 && (!body?.error || body.error.code === 'not-found'))
      throw new Error('This account service cannot take the request here yet. Ask for the move under Help on your account page.');
    if (response?.ok && typeof body?.requestedAt === 'string')
      return 'Your request was sent. Your current project stays active until it is approved.';
    throw new Error(response && response.status < 500 && typeof body?.error?.message === 'string' ? body.error.message.slice(0, 300)
      : 'No answer arrived, so the request may or may not have been recorded. Check again before asking a second time.');
  }

  /**
   * Opens a legal document, or the account's own legal page, in the browser at the account site this editor uses. The
   * documents need no account. The account is asked again when the person comes back from its page.
   */
  async function openLegal(page: 'account/legal' | 'privacy' | 'terms'): Promise<void> {
    returning = page === 'account/legal';
    await vscode.env.openExternal(vscode.Uri.parse(`${serviceOrigin()}/${page}`));
  }

  /** Only a current verified plan can cover work outside the local project. */
  const paidEarlier = (): boolean => {
    const status = current();
    return status.state === 'entitled' && !status.viewAs?.unsure && !unpaid(status.plan);
  };

  /** The views of a project for the plan that is known now, and how each is drawn. It waits for nothing. */
  const pictures = (): Pictures => {
    const view = current();
    // A window that starts, and one that cannot reach the service, show the views confirmed last. Missing fields stay Free.
    const known = view.state === 'entitled' || view.state === 'checking' || view.state === 'service-unavailable';
    return known && !view.viewAs?.unsure ? pictureDepths(view.pictures) : localFree.pictures;
  };

  /** True only when the service currently confirms the feature for this account. Unknown or unreachable means false. */
  async function has(feature: string): Promise<boolean> {
    if (current().state !== 'entitled')
      return false;
    const status = await view();
    return status.state === 'entitled' && !status.viewAs?.unsure && status.features.includes(feature);
  }

  let front = Date.now();
  const looking = setInterval(() => {
    const { focused } = vscode.window.state;
    if (focused)
      front = Date.now();
    const wait = !cached || Date.now() - front > viewRestMs ? Infinity : cached.view.viewAs ? focused ? 0 : viewBehindMs : focused ? planMs : Infinity;
    if (cached && Date.now() - cached.at >= wait)
      void lookAgain();
  }, viewMs);
  // A sign in the status bar during a view, so nobody wonders what is missing.
  const sign = vscode.window.createStatusBarItem('moesis.view', vscode.StatusBarAlignment.Right, 90);
  sign.name = 'Moesis view';
  sign.command = 'moesis.openSidebar';
  const showSign = () => {
    const viewAs = cached?.view.viewAs;
    if (!viewAs?.viewing)
      return sign.hide();
    sign.text = `$(eye) Moesis as ${viewAs.name ?? 'another plan'}`;
    sign.tooltip = `You see Moesis as ${viewAs.name ?? 'another plan'}. Your own plan is ${viewAs.plan}. Change it in the account menu of the sidebar or on the website.`;
    sign.show();
  };

  context.subscriptions.push(changed, sign, changed.event(showSign), { dispose: () => clearInterval(looking) }, context.secrets.onDidChange(event => {
    // Another window signed in or out, or renewed the token.
    if (event.key === tokenKey)
      invalidateIdentity();
  }), vscode.workspace.onDidChangeConfiguration(event => {
    if (event.affectsConfiguration('moesis.account'))
      invalidateIdentity();
  }), vscode.window.onDidChangeWindowState(state => {
    if (!state.focused)
      return;
    if (returning)
      refresh();
    else if (cached && (cached.view.viewAs || Date.now() - cached.at >= returnMs))
      void lookAgain();
    returning = false;
  }), vscode.commands.registerCommand('moesis.privacy', () => openLegal('privacy')), vscode.commands.registerCommand('moesis.terms', () => openLegal('terms')), vscode.window.registerUriHandler({
    // The account site's "Open VS Code and sign in" link: vscode://slashand.moesis/sign-in?service=<that site's origin>.
    // The link carries no code and no token. It starts the same sign-in the sidebar button starts, which the customer
    // confirms in the browser, at the account site the link came from: when that is another Moesis account site than
    // the one this editor uses, the editor switches to it by itself, after signing out of the other one, because a
    // sign-in belongs to the site that issued it. A link naming any other site is refused and changes nothing.
    async handleUri(uri: vscode.Uri): Promise<void> {
      // "Open in Moesis" of the documentation. It names a page of the guide and changes nothing.
      if (uri.path === '/docs')
        return guide(uri.query);
      if (uri.path !== '/sign-in')
        return;
      void vscode.commands.executeCommand('moesis.openSidebar');
      const from = new URLSearchParams(uri.query).get('service');
      let here: string | undefined;
      try {
        here = serviceOrigin();
      } catch {
        here = undefined;
      }
      if (from && from !== here) {
        const known = from === productionOrigin || from === stagingOrigin || /^http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?$/.test(from);
        if (!known) {
          void vscode.window.showWarningMessage('That link did not come from a Moesis account site, so no sign-in was started.');
          return;
        }
        if (await context.secrets.get(tokenKey))
          await signOut();
        // The setting is where the account site is kept, so the choice is visible and stays for the next start.
        await vscode.workspace.getConfiguration('moesis.account').update('serviceOrigin', from === productionOrigin ? undefined : from, vscode.ConfigurationTarget.Global);
        refresh();
        void vscode.window.showInformationMessage(`Moesis now signs in at ${new URL(from).host}, the account site from where the link came.`);
      } else if (!here) {
        void vscode.window.showErrorMessage('The Moesis account service setting is not valid. Clear it, or use the link from the account site again.');
        return;
      }
      const now = await view();
      if (now.state === 'no-account')
        await signIn();
      else
        void vscode.window.showInformationMessage(now.message);
    }
  }));
  return { cancelSignIn, changed: changed.event, current, freeProject, has, managed, moveFreeProject, openLegal, paidEarlier, pictures, recheck, request, signIn, signOut, site: serviceOrigin, view, viewAs };
}

export type AccountService = ReturnType<typeof accountService>;

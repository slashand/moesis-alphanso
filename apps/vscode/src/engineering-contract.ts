import { profileSources } from '@moesis/moesis/team-catalog';
import type { TeamProfile } from '@moesis/moesis/team-catalog';
import { ownModes } from '@moesis/moesis/own-model';
import type { OwnMode } from '@moesis/moesis/own-model';
import type { AgentSelection } from './agent-plans.js';
import type { ProviderFormat } from './own-providers.js';
import type { SkillsRequest } from './engineering-skills.js';
import { decodeWorkRequest } from './project-work.js';
import type { WorkRequest } from './project-work.js';

/** The sections of the engineering page. */
export const engineeringTabs = ['overview', 'wiki', 'architecture', 'checks', 'agents', 'skills', 'providers', 'shared', 'machines', 'history', 'reports', 'costs'] as const;
export type EngineeringTab = typeof engineeringTabs[number];

/**
 * Features the account service grants for the engineering page. Each is checked by its own name, never by a plan name.
 */
export const engineeringFeatures = [
  'agents.orchestrate', 'agents.supervise', 'analytics.engineering', 'architecture.boundaries', 'architecture.monitor', 'clients.isolate', 'cost.analysis', 'delivery.reports', 'dependencies.crossRepo', 'drift.portfolio',
  'handoff.automated', 'integration.ciPersonal', 'investigation.history', 'machines.personal', 'memory.crossProject', 'policy.personal', 'portfolio.overview', 'pr.summary', 'release.readiness',
  'verification.parallel', 'verification.plan', 'skills.history', 'skills.outdated'
] as const;
export type EngineeringFeature = typeof engineeringFeatures[number];

type Bound = {
  project: string
};
type Named<Type extends string> = Bound & {
  type: Type;
  id: string
};

/** Work shared inside a workspace. `sharePreview` only builds what would be shared; `shareConfirm` shares exactly that. */
export type SharedRequest =
  | Bound & {
    type: 'shareCancel' | 'sharedClose' | 'sharedLink' | 'sharedRefresh'
  }
  | Bound & {
    type: 'shareConfirm';
    draft: string
  }
  | Bound & {
    type: 'sharedWorkspace';
    workspace: string
  }
  | Bound & {
    type: 'sharePreview';
    what: 'architecture' | 'decision' | 'objective' | 'report' | 'result';
    everyone: boolean;
    teams: string[];
    members: string[];
    item?: string;
    name?: string;
    reason?: string;
    replaces?: string;
    wide?: boolean;
    base?: string;
    number?: number;
    owners?: Record<string, string>
  }
  | Bound & {
    type: 'sharedContinue' | 'sharedOpen';
    record: string
  }
  | Bound & {
    type: 'sharedReview';
    record: string;
    revision: number;
    supported: boolean;
    note: string
  }
  | Bound & {
    type: 'sharedStatus';
    record: string;
    status: 'done' | 'open' | 'withdrawn'
  }
  | Bound & {
    type: 'sharedSite';
    page: 'access' | 'insight' | 'machines' | 'record' | 'rules' | 'work';
    record?: string
  }
  | Bound & {
    type: 'planShare';
    key: string;
    title: string;
    goal: string;
    everyone: boolean;
    steps: {
      title: string;
      after: boolean;
      team?: string;
      member?: string
    }[]
  }
  | Bound & {
    type: 'stepAct';
    step: string;
    revision: number;
    action: 'approve' | 'return' | 'submit' | 'take';
    note?: string;
    artifacts?: string[]
  }
  | Bound & {
    type: 'stepAssign';
    step: string;
    revision: number;
    team?: string;
    member?: string
  }
  | Bound & {
    type: 'stepStart';
    step: string
  };

/** Computers that run checks for other editors. */
export type MachineRequest =
  | Bound & {
    type: 'machineAdd';
    name: string;
    workspace?: string
  }
  | Bound & {
    type: 'machineAsk' | 'machineListen';
    on: boolean
  }
  | Bound & {
    type: 'machineJob';
    job: string;
    run: boolean
  }
  | Bound & {
    type: 'machineRefresh'
  }
  | Bound & {
    type: 'machineRemove';
    machine: string
  }
  | Bound & {
    type: 'machineSend';
    machine: string;
    check: string
  }
  | Bound & {
    type: 'nameCheck';
    check: string;
    name: string
  };

/** The developer's coding agents and the profiles that their teams share. */
export type AgentRequest =
  | Bound & {
    type: 'addAgent';
    agent?: string;
    label: string;
    protocol: 'acp' | 'app-server' | 'stream-json';
    command: string;
    args: string[]
  }
  | Bound & {
    type: 'copyHook' | 'copyTools' | 'profilesRefresh'
  }
  | Bound & {
    type: 'commandForget';
    command: string
  }
  | Bound & {
    type: 'offerTools';
    on: boolean
  }
  | Bound & {
    type: 'profilesImport';
    team: string;
    pin: string
  }
  | Bound & {
    type: 'profilesPublish';
    workspace: string;
    team: string;
    profiles: TeamProfile[]
  }
  | Bound & {
    type: 'profilesRemove';
    key: string
  }
  | Bound & {
    type: 'profilesTrust';
    key: string;
    pin: string
  }
  | Bound & {
    type: 'profilesWithdraw';
    workspace: string;
    team: string
  }
  | Bound & {
    type: 'removeAgent';
    agent: string
  };

/**
 * The developer's own providers, models and work profiles. `found` names a key that the host read from a chosen file;
 * `typed` is the name that the developer wrote to confirm a removal.
 */
export type OwnProviderRequest =
  | Bound & {
    type: 'providerFile' | 'providerFileClose'
  }
  | Bound & {
    type: 'providerCopy';
    connection: string
  }
  | Bound & {
    type: 'providerLook';
    /** Names the state of the form, so a late answer for other inputs is left out. */
    request: string;
    connection?: string;
    address: string;
    format?: ProviderFormat;
    key?: string;
    found?: string
  }
  | Bound & {
    type: 'providerSave';
    connection?: string;
    label: string;
    address: string;
    /** Left out when the developer did not choose one and the provider gave no list by which to tell. */
    format?: ProviderFormat;
    key?: string;
    found?: string;
    models: string[]
  }
  | Bound & {
    type: 'providerCheck';
    model: string
  }
  | Bound & {
    type: 'providerKeyRemove' | 'providerRemove';
    connection: string;
    typed: string
  }
  | Bound & {
    type: 'providerStrayKeyRemove';
    key: string;
    typed: string
  }
  | Bound & {
    type: 'modelRemove';
    model: string;
    typed: string
  }
  | Bound & {
    type: 'profileRemove';
    profile: string;
    typed: string
  }
  | Bound & {
    type: 'profileSave';
    profile?: string;
    label: string;
    model: string;
    mode: OwnMode;
    purposes: string[];
    instructions: string;
    /** The skills it receives: Moesis's own and those of the developer's library. */
    skills: string[];
    reasoning?: 'high' | 'low' | 'medium';
    fallback: string[];
    maximumOutputTokens?: number;
    timeoutSeconds?: number;
    disabled: boolean
  };

/** Every message the engineering page may send. Anything else is ignored. Each action names the project it was drawn for. */
export type EngineeringRequest =
  | WorkRequest
  | MachineRequest
  | SharedRequest
  | SkillsRequest
  | {
    type: 'guide'
  }
  | {
    type: 'plans'
  }
  | {
    type: 'ready'
  }
  | {
    type: 'tab';
    tab: EngineeringTab
  }
  | Bound & {
    type: 'query';
    text: string
  }
  | Bound & {
    type: 'days';
    days: number
  }
  | Bound & {
    type: 'source';
    target?: string;
    path: string;
    line?: number
  }
  | Bound & {
    type: 'objective';
    target: string;
    session: string
  }
  | Bound & {
    type: 'openProject';
    target: string
  }
  | Bound & {
    type: 'createSpace';
    name: string
  }
  | Bound & {
    type: 'assignSpace';
    space?: string
  }
  | Bound & {
    type: 'shareDecision';
    session: string;
    decision: string;
    targets: string[]
  }
  | Bound & {
    type: 'saveBaseline';
    name: string
  }
  | Bound & {
    type: 'addBoundary';
    name: string;
    from: string;
    to: string
  }
  | Bound & {
    type: 'exceptBoundary';
    id: string;
    edge: string;
    allow: boolean
  }
  | Bound & {
    type: 'addEnvironment';
    name: string;
    node: string
  }
  | Bound & {
    type: 'runTogether';
    check: string;
    environments: string[]
  }
  | Bound & {
    type: 'verify';
    path: string
  }
  | Bound & {
    type: 'addRule';
    kind: 'baseline' | 'boundaries' | 'check' | 'ci';
    name: string;
    target?: string;
    everywhere: boolean
  }
  | Bound & {
    type: 'importResults' | 'prepareReadiness'
  }
  | Bound & {
    type: 'automaticHandoffs';
    on: boolean
  }
  | Bound & {
    type: 'prepareHandoff';
    session: string
  }
  | Bound & {
    type: 'reviewPush';
    base: string
  }
  | Bound & {
    type: 'savePushReview'
  }
  | Bound & {
    type: 'preparePullRequest';
    base: string
  }
  | Bound & {
    type: 'prepareDelivery';
    days: number
  }
  | Bound & {
    type: 'startAgents';
    steps: AgentSelection[]
  }
  | Bound & {
    type: 'holdAgent' | 'releaseAgent';
    step: string
  }
  | Bound & {
    type: 'stopAgents'
  }
  | AgentRequest
  | OwnProviderRequest
  | Bound & {
    type: 'addOwner';
    folder: string;
    team: string
  }
  | Bound & {
    type: 'removeOwner';
    folder: string
  }
  | Bound & {
    type: 'importVerdict';
    pin: string
  }
  | Bound & {
    type: 'mapSave' | 'openBuilder' | 'openPublicMap' | 'reviewAgain' | 'wikiOpen'
  }
  | Named<'copyReport' | 'exportReport' | 'openReport' | 'removeBaseline' | 'removeBoundary' | 'removeEnvironment' | 'removeReport' | 'removeRule' | 'removeVerdict' | 'unshareDecision'>;

type Field = (value: unknown) => boolean;
const text = (limit: number): Field => value => typeof value === 'string' && value.length <= limit;
const optional = (field: Field): Field => value => value === undefined || field(value);
const identity: Field = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const record: Field = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
const flag: Field = value => typeof value === 'boolean';
const whole = (least: number, most: number): Field => value => Number.isSafeInteger(value) && Number(value) >= least && Number(value) <= most;
const several = (field: Field): Field => value => Array.isArray(value) && value.length <= 50 && value.every(field);
const oneOf = (...values: string[]): Field => value => typeof value === 'string' && values.includes(value);
const agentId: Field = value => typeof value === 'string' && /^[a-z0-9][\w.-]{0,119}$/i.test(value);
const entry: Field = value => typeof value === 'string' && /^[a-zA-Z0-9][\w.-]{0,100}$/.test(value);
const format = oneOf('chat', 'generate', 'messages', 'ollama', 'responses');
const typed = text(400);
/** A skill as the page names it. The host acts only on a skill it found itself under that name. */
const skill: Field = value => typeof value === 'string' && value.length > 0 && value.length <= 1100 && !/[\u0000-\u001f]/.test(value);
const skillTarget: Field = value => typeof value === 'string' && /^[a-z]{2,20}:(?:personal|project)$/.test(value);
const exact = (value: unknown, fields: Record<string, Field>): boolean => Boolean(value) && typeof value === 'object' && Object.keys(value as object).every(name => Object.hasOwn(fields, name)) &&
  Object.entries(fields).every(([name, valid]) => valid((value as Record<string, unknown>)[name]));
const selection: Field = value => exact(value, { id: record, text: text(20_000), agent: agentId, after: several(record) });
const profile: Field = value => exact(value, { id: text(63), name: text(64), runtime: text(63), source: oneOf(...profileSources), alias: text(63) });
const named = { id: record };
const revision = whole(1, 1000000);
const owners: Field = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.keys(value as object).length <= 1000
  && Object.entries(value as object).every(([module, team]) => module.length <= 200 && record(team));
const planStep: Field = value => Boolean(value) && typeof value === 'object' && Object.keys(value as object).every(name => ['title', 'after', 'team', 'member'].includes(name))
  && text(300)((value as Record<string, unknown>).title) && flag((value as Record<string, unknown>).after) && optional(record)((value as Record<string, unknown>).team) && optional(record)((value as Record<string, unknown>).member);

/** The fields of each message beside its type and project. */
const contract: Record<Exclude<EngineeringRequest['type'], 'guide' | 'plans' | 'ready' | 'tab' | 'work'>, Record<string, Field>> = {
  query: { text: text(200) },
  days: { days: whole(1, 365) },
  source: { target: optional(identity), path: text(1024), line: optional(whole(1, 10000000)) },
  objective: { target: identity, session: record },
  openProject: { target: identity },
  createSpace: { name: text(80) },
  assignSpace: { space: optional(record) },
  shareDecision: { session: record, decision: record, targets: several(identity) },
  saveBaseline: { name: text(120) },
  addBoundary: { name: text(200), from: text(1024), to: text(1024) },
  exceptBoundary: { id: record, edge: text(2100), allow: flag },
  addEnvironment: { name: text(60), node: text(1024) },
  runTogether: { check: text(2100), environments: several(record) },
  verify: { path: text(1024) },
  addRule: { kind: oneOf('baseline', 'boundaries', 'check', 'ci'), name: text(120), target: optional(text(2100)), everywhere: flag },
  importResults: {},
  prepareReadiness: {},
  automaticHandoffs: { on: flag },
  prepareHandoff: { session: record },
  reviewPush: { base: text(200) },
  savePushReview: {},
  preparePullRequest: { base: text(200) },
  prepareDelivery: { days: whole(1, 366) },
  startAgents: { steps: several(selection) },
  holdAgent: { step: record },
  releaseAgent: { step: record },
  stopAgents: {},
  addAgent: { agent: optional(agentId), label: text(60), protocol: oneOf('acp', 'app-server', 'stream-json'), command: text(1024), args: several(text(400)) },
  removeAgent: { agent: agentId },
  commandForget: { command: text(20_000) },
  offerTools: { on: flag },
  copyHook: {},
  copyTools: {},
  providerFile: {},
  providerFileClose: {},
  providerCopy: { connection: entry },
  providerLook: { request: text(64), connection: optional(entry), address: text(400), format: optional(format), key: optional(text(4096)), found: optional(record) },
  providerSave: { connection: optional(entry), label: text(200), address: text(400), format: optional(format), key: optional(text(4096)), found: optional(record), models: several(text(200)) },
  providerCheck: { model: entry },
  providerKeyRemove: { connection: entry, typed },
  providerRemove: { connection: entry, typed },
  providerStrayKeyRemove: { key: text(300), typed },
  modelRemove: { model: entry, typed },
  profileRemove: { profile: entry, typed },
  profileSave: {
    profile: optional(entry), label: text(200), model: entry, mode: oneOf(...ownModes.map(item => item.id)), purposes: value => several(text(60))(value) && (value as unknown[]).length <= 16, instructions: text(4000), skills: value => several(skill)(value) && (value as unknown[]).length <= 32, reasoning: optional(oneOf('high', 'low', 'medium')),
    fallback: value => several(entry)(value) && (value as unknown[]).length <= 8, maximumOutputTokens: optional(whole(16, 128000)), timeoutSeconds: optional(whole(5, 600)), disabled: flag
  },
  profilesRefresh: {},
  skillsRefresh: {},
  skillCreate: { name: text(64), description: text(1024), instructions: text(40_000) },
  skillImport: {},
  skillAdopt: { skill }, skillExport: { skill }, skillOpen: { skill }, skillTrust: { skill }, skillDistrust: { skill }, skillRemove: { skill }, skillReplaceCopy: { skill },
  skillSend: { skill, targets: value => several(skillTarget)(value) && (value as unknown[]).length > 0 && (value as unknown[]).length <= 8 },
  skillRestore: { skill, version: value => typeof value === 'string' && /^[a-f0-9]{16}$/.test(value) },
  profilesImport: { team: text(63), pin: text(100) },
  profilesPublish: { workspace: record, team: record, profiles: value => Array.isArray(value) && value.length <= 100 && value.every(profile) },
  profilesRemove: { key: text(400) },
  profilesTrust: { key: text(400), pin: identity },
  profilesWithdraw: { workspace: record, team: record },
  addOwner: { folder: text(1024), team: text(100) },
  removeOwner: { folder: text(1024) },
  importVerdict: { pin: text(100) },
  reviewAgain: {},
  mapSave: {},
  openBuilder: {},
  openPublicMap: {},
  wikiOpen: {},
  shareCancel: {},
  sharedClose: {},
  sharedLink: {},
  sharedRefresh: {},
  shareConfirm: { draft: record },
  sharedWorkspace: { workspace: record },
  sharePreview: {
    what: oneOf('architecture', 'decision', 'objective', 'report', 'result'), everyone: flag, teams: several(record), members: several(record), item: optional(record), name: optional(text(120)), reason: optional(text(4000)),
    replaces: optional(record), wide: optional(flag), base: optional(text(200)), number: optional(whole(1, 100000000)), owners: optional(owners)
  },
  sharedContinue: { record },
  sharedOpen: { record },
  sharedReview: { record, revision, supported: flag, note: text(4000) },
  sharedStatus: { record, status: oneOf('done', 'open', 'withdrawn') },
  sharedSite: { page: oneOf('access', 'insight', 'machines', 'record', 'rules', 'work'), record: optional(record) },
  planShare: { key: record, title: text(200), goal: text(4000), everyone: flag, steps: several(planStep) },
  stepAct: { step: record, revision, action: oneOf('approve', 'return', 'submit', 'take'), note: optional(text(2000)), artifacts: optional(several(record)) },
  stepAssign: { step: record, revision, team: optional(record), member: optional(record) },
  stepStart: { step: record },
  machineAdd: { name: text(80), workspace: optional(record) },
  machineAsk: { on: flag },
  machineJob: { job: record, run: flag },
  machineListen: { on: flag },
  machineRefresh: {},
  machineRemove: { machine: record },
  machineSend: { machine: record, check: text(2100) },
  nameCheck: { check: text(2100), name: text(120) },
  copyReport: named, exportReport: named, openReport: named, removeBaseline: named, removeBoundary: named, removeEnvironment: named, removeReport: named, removeRule: named, removeVerdict: named, unshareDecision: named
};

const sharedTypes: ReadonlySet<string> = new Set(['planShare', 'shareCancel', 'shareConfirm', 'sharePreview', 'sharedClose', 'sharedContinue', 'sharedLink', 'sharedOpen', 'sharedRefresh', 'sharedReview', 'sharedSite', 'sharedStatus', 'sharedWorkspace', 'stepAct', 'stepAssign', 'stepStart']);
const agentTypes: ReadonlySet<string> = new Set(['addAgent', 'commandForget', 'copyHook', 'copyTools', 'offerTools', 'profilesImport', 'profilesPublish', 'profilesRefresh', 'profilesRemove', 'profilesTrust', 'profilesWithdraw', 'removeAgent']);
const providerTypes: ReadonlySet<string> = new Set(['modelRemove', 'profileRemove', 'profileSave', 'providerCheck', 'providerCopy', 'providerFile', 'providerFileClose', 'providerKeyRemove', 'providerLook', 'providerRemove', 'providerSave', 'providerStrayKeyRemove']);
const skillTypes: ReadonlySet<string> = new Set(['skillAdopt', 'skillCreate', 'skillDistrust', 'skillExport', 'skillImport', 'skillOpen', 'skillRemove', 'skillReplaceCopy', 'skillRestore', 'skillSend', 'skillTrust', 'skillsRefresh']);
const machineTypes: ReadonlySet<string> = new Set(['machineAdd', 'machineAsk', 'machineJob', 'machineListen', 'machineRefresh', 'machineRemove', 'machineSend', 'nameCheck']);

/** Requests that read what is saved, remove the developer's own records or stop something. Everything else is new work. */
const readingTypes: ReadonlySet<EngineeringRequest['type']> = new Set<EngineeringRequest['type']>([
  'addAgent', 'addOwner', 'assignSpace', 'commandForget', 'copyHook', 'copyReport', 'copyTools', 'days', 'exportReport', 'holdAgent', 'machineRefresh', 'machineRemove', 'mapSave', 'objective', 'offerTools', 'openBuilder', 'openProject', 'openPublicMap', 'openReport', 'profilesImport', 'profilesPublish', 'profilesRefresh', 'profilesRemove', 'profilesTrust', 'profilesWithdraw', 'query', 'removeAgent', 'removeBaseline', 'removeBoundary', 'removeEnvironment',
  'removeOwner', 'removeReport', 'removeRule', 'removeVerdict', 'reviewAgain', 'shareCancel', 'sharedClose', 'sharedOpen', 'sharedRefresh', 'sharedSite', 'sharedWorkspace', 'source', 'stopAgents', 'unshareDecision', 'wikiOpen'
]);

/** Whether a request starts new work, so the host confirms it for the project first. Turning something off never does. */
export function startsWork(request: EngineeringRequest): boolean {
  if (request.type === 'automaticHandoffs' || request.type === 'machineListen')
    return request.on;
  if (request.type === 'machineAsk')
    return !request.on;
  if (request.type === 'machineJob')
    return request.run;
  return !readingTypes.has(request.type) && !providerTypes.has(request.type) && !skillTypes.has(request.type);
}

export const isAgentRequest = (request: EngineeringRequest): request is AgentRequest => agentTypes.has(request.type);
export const isOwnProviderRequest = (request: EngineeringRequest): request is OwnProviderRequest => providerTypes.has(request.type);
export const isSkillsRequest = (request: EngineeringRequest): request is SkillsRequest => skillTypes.has(request.type);
export const isMachineRequest = (request: EngineeringRequest): request is MachineRequest => machineTypes.has(request.type);
export const isSharedRequest = (request: EngineeringRequest): request is SharedRequest => sharedTypes.has(request.type);

/** Validate one message from the page. Only the fields of its own type are kept. */
export function decodeEngineeringRequest(value: unknown): EngineeringRequest | undefined {
  if (!value || typeof value !== 'object')
    return undefined;
  const message = value as Record<string, unknown>;
  if (message.type === 'guide' || message.type === 'ready' || message.type === 'plans')
    return { type: message.type };
  if (message.type === 'tab')
    return engineeringTabs.includes(message.tab as EngineeringTab) ? { type: 'tab', tab: message.tab as EngineeringTab } : undefined;
  if (message.type === 'work')
    return decodeWorkRequest(message);
  const fields = typeof message.type === 'string' && Object.hasOwn(contract, message.type) ? contract[message.type as keyof typeof contract] : undefined;
  // Providers and skills belong to the developer and not to a project, so they can be set up before a folder is open.
  if (!fields || !identity(message.project) && !providerTypes.has(String(message.type)) && !skillTypes.has(String(message.type)) || !Object.entries(fields).every(([name, valid]) => valid(message[name])))
    return undefined;
  return Object.fromEntries(['type', 'project', ...Object.keys(fields)].filter(name => message[name] !== undefined).map(name => [name, message[name]])) as EngineeringRequest;
}

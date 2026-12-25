import type { AccountService } from './account.js';
import type { PortableProjectIdentity } from './free-project.js';

export type Person = {
  id: string;
  name: string
};

/** Who a record is shared with. Nobody is added by default. */
export type Audience = {
  everyone: boolean;
  teams: readonly string[];
  members: readonly string[]
};

export type SharedKind = 'architecture' | 'decision' | 'evidence' | 'objective' | 'plan' | 'policy' | 'report' | 'review';

/** One shared record without its content. */
export type SharedRecord = {
  id: string;
  kind: SharedKind;
  title: string;
  status: 'done' | 'open' | 'superseded' | 'withdrawn';
  revision: number;
  project: Person | null;
  author: Person | null;
  updatedAt: string;
  body?: Record<string, unknown>
};

/** One shared record as its reader may see it now. */
export type SharedRecordDetail = SharedRecord & {
  shownRevision: number;
  body: Record<string, unknown>;
  mayShare: boolean;
  versions: {
    revision: number;
    at: string;
    author: Person | null
  }[];
  reviews: {
    id: string;
    by: Person | null;
    verdict: string;
    note: string;
    revision: number;
    applies: boolean;
    at: string
  }[]
};

export type Step = {
  id: string;
  plan: {
    id: string;
    title: string
  } | null;
  name: string;
  title: string;
  status: 'approved' | 'submitted' | 'waiting' | 'working';
  ready: boolean;
  needs: {
    name: string;
    title: string | null;
    status: string;
    artifacts: {
      id: string;
      title: string;
      kind: string
    }[]
  }[];
  team: Person | null;
  holder: Person | null;
  note: string | null;
  artifacts: {
    id: string;
    title: string;
    kind: string
  }[];
  revision: number;
  may: StepAction[]
};
export type StepAction = 'approve' | 'assign' | 'return' | 'submit' | 'take';

export type WorkspaceSummary = {
  id: string;
  name: string;
  role: string;
  seated: boolean;
  features: string[]
};

export type Workspace = WorkspaceSummary & {
  manages: boolean;
  me: string;
  members: (Person & {
    seated: boolean
  })[];
  teams: (Person & {
    mine: boolean
  })[];
  projects: (Person & {
    restricted: boolean;
    /** Who is assigned, counted by the service. Absent when this person may not know or the service does not say. */
    coverage?: {
      teams: number;
      people: number;
      ready: number;
      /** Null when this person may not see integrations, which is not the same as none. */
      services: number | null
    } | null
  })[]
};

export type Verdicts = {
  commit: string | null;
  requirements: {
    check: string;
    maximumAgeDays: number | null;
    review: boolean;
    from: {
      title: string;
      revision: number;
      level: string
    }[];
    exception: {
      reason: string;
      until: string
    } | null
  }[];
  verdicts: (Verdicts['requirements'][number] & {
    state: string
  })[] | null;
  accepted: boolean | null
};

export type SharedArchitecture = {
  baseline: {
    revision: number;
    commit: string;
    updatedAt: string;
    modules: {
      name: string;
      files: number;
      team: Person | null
    }[]
  } | null;
  change: {
    from: string;
    affected: {
      module: string;
      team: string | null
    }[];
    [part: string]: unknown
  } | null
};

export type Activity = {
  id: string;
  at: string;
  action: string;
  by: Person | null;
  source: string | null;
  project: Person | null;
  record: {
    id: string;
    title: string | null
  } | null
};

export type Machine = {
  id: string;
  name: string;
  environment: string;
  workspace: string | null;
  mine: boolean;
  lastSeenAt: string | null;
  jobs: {
    id: string;
    check: string;
    commit: string;
    status: string;
    detail: string | null;
    milliseconds: number | null;
    project: string | null;
    createdAt: string
  }[]
};

/** A check another editor asked this computer to run. It names the check and the commit, and never holds a command. */
export type MachineJob = {
  id: string;
  project: PortableProjectIdentity;
  check: string;
  commit: string;
  requestedBy: string
};

/** A team's signed profile directory as the service holds it. The signed part is sent only when it was asked for. */
export type TeamDirectory = {
  team: Person;
  /** This person may publish and withdraw it. */
  manages: boolean;
  directory: {
    revision: number;
    digest: string;
    expiresAt: string;
    publishedAt: string;
    publisher: Person | null;
    signed?: {
      body: string;
      signature: string;
      publicKey: string
    }
  } | null;
  /** The last revision that was ever published, so the next one advances. */
  lastRevision: number
};

export type ManagedUsage = {
  since: string;
  operations: {
    name: string;
    operation: string;
    requests: number;
    completed: number;
    unknown: number;
    milliseconds: number | null
  }[]
};

const query = (values: Record<string, string | undefined>) => {
  const given = Object.entries(values).filter((entry): entry is [string, string] => Boolean(entry[1]));
  return given.length ? '?' + new URLSearchParams(given).toString() : '';
};

/** The account service's shared-work routes, as this editor uses them. The service decides every request again. */
export function workspaceClient(account: Pick<AccountService, 'request'>) {
  const ask = async <Answer>(...values: Parameters<AccountService['request']>) => await account.request(...values) as Answer;
  const at = (workspace: string) => `/v1/workspaces/${workspace}`;
  return {
    act: (workspace: string, step: string, action: StepAction, body: {
      revision: number;
      note?: string;
      artifacts?: readonly string[];
      member?: string | null;
      team?: string | null
    }) => ask<{
      step: Step | null
    }>('POST', `${at(workspace)}/steps/${step}/${action}`, body),
    activity: async (workspace: string, project?: string) => (await ask<{
      activity: Activity[]
    }>('GET', `${at(workspace)}/activity${query({ project, limit: '30' })}`)).activity,
    addMachine: (body: {
      name: string;
      environment: string;
      workspace: string | null
    }) => ask<{
      id: string;
      key: string
    }>('POST', '/v1/machines', body),
    addProject: (workspace: string, name: string, identity: PortableProjectIdentity) => ask<{
      id: string
    }>('POST', `${at(workspace)}/projects`, { name, repository: null, identity }),
    architecture: (workspace: string, project: string) => ask<SharedArchitecture>('GET', `${at(workspace)}/architecture/${project}`),
    change: (workspace: string, record: string, revision: number, title: string, body: Record<string, unknown>) => ask<{
      revision: number;
      changed: boolean
    }>('PUT', `${at(workspace)}/records/${record}`, { revision, title, body }),
    create: (workspace: string, body: {
      kind: SharedKind;
      project: string | null;
      title: string;
      body: Record<string, unknown>;
      audience: Audience;
      key?: string;
      reviews?: {
        record: string;
        revision: number
      };
      replaces?: string
    }) => ask<{
      id: string;
      revision: number;
      created: boolean;
      changed: boolean
    }>('POST', `${at(workspace)}/records`, body),
    guidance: async (workspace: string, project?: string) => (await ask<{
      decisions: (SharedRecord & {
        body: Record<string, unknown>
      })[]
    }>('GET', `${at(workspace)}/guidance${query({ project })}`)).decisions,
    locate: async (workspace: string, identity: PortableProjectIdentity) => (await ask<{
      project: Person | null
    }>('POST', `${at(workspace)}/projects/locate`, identity)).project,
    machines: async (workspace?: string) => (await ask<{
      machines: Machine[]
    }>('GET', workspace ? `${at(workspace)}/machines` : '/v1/machines')).machines,
    confirm: (machine: string, job: string, key: string, claim: string, start: boolean) =>
      ask<null>('POST', `/v1/machines/${machine}/jobs/${job}/confirm`, { key, claim, start }),
    next: async (machine: string, key: string, projects: readonly PortableProjectIdentity[], claim: string) => (await ask<{
      job: MachineJob | null
    }>('POST', `/v1/machines/${machine}/next`, { key, projects, claim })).job,
    plan: (workspace: string, body: {
      project: string | null;
      title: string;
      goal: string;
      audience: Audience;
      steps: readonly {
        name: string;
        title: string;
        needs: readonly string[];
        team: string | null;
        member: string | null
      }[];
      key: string
    }) => ask<{
      id: string;
      created: boolean
    }>('POST', `${at(workspace)}/plans`, body),
    /** The signed directories that this person may read. Those whose digest is known already come without their content. */
    profiles: async (workspace: string, known: readonly string[] = []) => (await ask<{
      teams: TeamDirectory[]
    }>('GET', `${at(workspace)}/profiles${query({ known: known.join('.') })}`)).teams,
    publishProfiles: (workspace: string, team: string, signed: {
      body: string;
      signature: string;
      publicKey: string
    }) => ask<{
      revision: number;
      digest: string
    }>('PUT', `${at(workspace)}/profiles/${team}`, signed),
    withdrawProfiles: (workspace: string, team: string) => ask<null>('DELETE', `${at(workspace)}/profiles/${team}`),
    record: (workspace: string, record: string) => ask<SharedRecordDetail>('GET', `${at(workspace)}/records/${record}`),
    records: async (workspace: string, project?: string) => (await ask<{
      records: SharedRecord[]
    }>('GET', `${at(workspace)}/records${query({ project, state: 'current', limit: '60' })}`)).records,
    removeMachine: (machine: string) => ask<null>('DELETE', `/v1/machines/${machine}`),
    report: (machine: string, job: string, body: {
      key: string;
      outcome: 'declined' | 'error' | 'failed' | 'passed';
      milliseconds: number | null;
      detail: string
    }) => ask<null>('POST', `/v1/machines/${machine}/jobs/${job}/result`, body),
    rules: (workspace: string, project: string, commit?: string) => ask<Verdicts>('GET', `${at(workspace)}/rules${query({ project, commit })}`),
    send: (machine: string, identity: PortableProjectIdentity, check: string, commit: string) => ask<{
      id: string;
      created: boolean
    }>('POST', `/v1/machines/${machine}/jobs`, { identity, check, commit }),
    sendWithin: (workspace: string, machine: string, project: string, check: string, commit: string) => ask<{
      id: string;
      created: boolean
    }>('POST', `${at(workspace)}/machines/${machine}/jobs`, { project, check, commit }),
    status: (workspace: string, record: string, status: 'done' | 'open' | 'withdrawn') => ask<null>('PUT', `${at(workspace)}/records/${record}/status`, { status }),
    steps: async (workspace: string) => (await ask<{
      steps: Step[]
    }>('GET', `${at(workspace)}/steps`)).steps,
    usage: () => ask<ManagedUsage>('GET', '/v1/managed/usage'),
    // The people in this developer's own teams and their projects, with every team by name: a company of tens of
    // thousands is never sent whole to one editor. Anyone else is reached through their team.
    workspace: (workspace: string, project?: string) => ask<Workspace>('GET', `${at(workspace)}${query({ lists: 'mine', teams: 'all', project })}`),
    workspaces: async () => (await ask<{
      workspaces: WorkspaceSummary[]
    }>('GET', '/v1/workspaces')).workspaces
  };
}

export type WorkspaceClient = ReturnType<typeof workspaceClient>;

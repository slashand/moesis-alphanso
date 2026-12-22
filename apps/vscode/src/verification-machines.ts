import { checkKey, checkStandings } from '@moesis/alphanso/project-workspace';
import type { CheckStanding } from '@moesis/alphanso/project-workspace';
import { hostname } from 'node:os';
import * as vscode from 'vscode';
import type { AccountService } from './account.js';
import { ServiceRefusal } from './account.js';
import { checkAgain } from './check-again.js';
import type { MachineRequest } from './engineering-contract.js';
import type { EngineeringScope } from './engineering-views.js';
import type { PortableProjectIdentity } from './free-project.js';
import { WorkRefusal } from './project-work.js';
import type { ProjectWork } from './project-work.js';
import type { ProjectSessionService, WorkspaceProject } from './project-session-service.js';
import { sourceRevision } from './repository-facts.js';
import { platform, wholeCommit } from './shared-records.js';
import type { SharedWork } from './shared-work.js';
import { workspaceClient } from './workspace-client.js';
import type { Machine, MachineJob, WorkspaceSummary } from './workspace-client.js';

const registeredKey = 'moesis.machines.registered.v1';
const listeningKey = 'moesis.machines.listening.v1';
const askingKey = 'moesis.machines.asking.v1';
const unsentKey = 'moesis.machines.unsent.v1';
const secretOf = (id: string) => `moesis.machine.${id}`;
const interval = 20000;
const signedOut = new Set(['signed-out', 'not-signed-in']);

/** This computer, registered for its owner's other editors or for one workspace. The key stays in secret storage. */
type Registered = {
  id: string;
  /** Whose machine it is. Another account signed in here neither uses nor forgets it. */
  account: string;
  name: string;
  origin: string;
  workspace: string | null
};
type Outcome = 'declined' | 'error' | 'failed' | 'passed';
/** A result the service has not confirmed. Reporting it again cannot run the check again. */
type Unsent = {
  machine: string;
  job: string;
  outcome: Outcome;
  milliseconds: number | null;
  detail: string
};
/** A check someone sent here, from the moment it was taken. */
type Local = {
  machine: Registered;
  job: MachineJob;
  project: WorkspaceProject;
  state: 'running' | 'waiting'
};

/**
 * Verification machines. A computer asks for work, so nothing can reach it from outside. It takes a check only after
 * its developer turned that on, only for a project open here at exactly the requested commit, and only when that check
 * has already been approved and run here once. A request never carries a command, and check output never leaves.
 */
export function verificationMachines(context: vscode.ExtensionContext, account: AccountService, service: ProjectSessionService, shared: SharedWork, allowance: ProjectWork, scopeOf: (project: WorkspaceProject) => Promise<EngineeringScope>) {
  const changed = new vscode.EventEmitter<void>();
  const client = workspaceClient(account);
  let local: Local | undefined;
  let polling = false;
  let problem = '';
  let listed: {
    at: number;
    view: {
      machines: (Machine & {
        workspaceName?: string
      })[];
      workspaces: WorkspaceSummary[];
      personal: boolean
    }
  } | undefined;

  const registered = () => (context.globalState.get<Registered[]>(registeredKey) ?? []).filter(item => item.origin === account.site() && item.account === account.current().email);
  const listening = () => context.globalState.get<boolean>(listeningKey) === true;
  /** Asking before each run is the default. Without it, only checks this developer approved here before can run. */
  const asking = () => context.globalState.get<boolean>(askingKey) !== false;
  const unsent = () => context.globalState.get<Unsent[]>(unsentKey) ?? [];
  const usual = () => hostname().replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 60) || 'This computer';

  async function unregister(id: string): Promise<void> {
    await context.globalState.update(registeredKey, (context.globalState.get<Registered[]>(registeredKey) ?? []).filter(item => item.id !== id));
    await context.globalState.update(unsentKey, unsent().filter(item => item.machine !== id));
    await context.secrets.delete(secretOf(id));
  }

  /** Report results the service has not confirmed. The first report of a run stands, so a repeat changes nothing. */
  async function deliver(): Promise<void> {
    for (const item of unsent()) {
      const key = await context.secrets.get(secretOf(item.machine));
      try {
        if (key)
          await client.report(item.machine, item.job, { key, outcome: item.outcome, milliseconds: item.milliseconds, detail: item.detail });
      } catch (failure) {
        // Signing in again can still deliver it.
        if (!(failure instanceof ServiceRefusal) || !failure.decided || signedOut.has(failure.code!))
          return;
        // The machine or its plan ended. The service already records that run as without an outcome.
      }
      await context.globalState.update(unsentKey, unsent().filter(other => other.job !== item.job));
    }
  }

  async function settle(work: Local, outcome: Outcome, detail: string, milliseconds: number | null = null): Promise<void> {
    await context.globalState.update(unsentKey, [...unsent(), { machine: work.machine.id, job: work.job.id, outcome, milliseconds, detail: detail.slice(0, 500) }].slice(-50));
    if (local === work)
      local = undefined;
    listed = undefined;
    await deliver();
    changed.fire();
  }

  /** The saved check a request names: the name the developer gave it, what it runs, or its label. */
  function named(scope: EngineeringScope, check: string): ((item: CheckStanding) => boolean) | undefined {
    const names = shared.checkNames(scope.chosen.identity);
    const standings = checkStandings(scope.runs);
    const found = standings.find(item => names[item.key] === check) ?? standings.find(item => item.key === check) ?? standings.find(item => item.label === check);
    return found && (item => item.key === found.key);
  }

  async function run(work: Local): Promise<void> {
    work.state = 'running';
    changed.fire();
    try {
      const scope = await scopeOf(work.project);
      const { commit, dirty } = scope.revision;
      if (commit !== work.job.commit || dirty)
        return await settle(work, 'declined', dirty ? 'This computer has uncommitted changes, so it cannot check that commit.' : `This computer is at commit ${commit?.slice(0, 10) ?? 'none'}.`);
      const matches = named(scope, work.job.check);
      if (!matches)
        return await settle(work, 'declined', 'This check has not been approved on this computer. Run it there once first.');
      const [result] = await checkAgain(service, scope, matches, [], () => changed.fire());
      const moved = await sourceRevision(work.project.root);
      if (!result || moved.commit !== commit || moved.dirty)
        return await settle(work, 'error', 'The project changed while the check ran, so the result does not describe that commit.', result?.durationMs ?? null);
      await settle(work, result.outcome === 'passed' || result.outcome === 'failed' ? result.outcome : 'error', `${result.check.label} · ${platform}`, result.durationMs ?? null);
    } catch (failure) {
      // A refusal comes before anything ran. The other side learns that, and nothing about this account.
      if (failure instanceof WorkRefusal)
        return await settle(work, 'declined', 'That computer cannot start checks for this project now. Nothing was run.');
      await settle(work, 'error', failure instanceof Error ? failure.message : 'The check could not run.');
    }
  }

  async function poll(): Promise<void> {
    if (polling || local || !listening() || !registered().length || !vscode.workspace.isTrusted)
      return;
    polling = true;
    try {
      await deliver();
      // Work is taken only for projects in which this account may start some.
      const projects = (await service.projects()).filter(project => allowance.discovery(project) !== 'withheld').slice(0, 20);
      if (!projects.length)
        return;
      const identities = new Map<string, WorkspaceProject>();
      const sent: PortableProjectIdentity[] = [];
      for (const project of projects) {
        const identity = await shared.portable(project);
        identities.set(identity.digest, project);
        sent.push(identity);
      }
      if (problem) {
        problem = '';
        changed.fire();
      }
      for (const machine of registered()) {
        const key = await context.secrets.get(secretOf(machine.id));
        const job = key ? await client.next(machine.id, key, sent).catch(async failure => {
          if (!(failure instanceof ServiceRefusal) || failure.code !== 'machine-removed')
            throw failure;
          await unregister(machine.id);
          listed = undefined;
          changed.fire();
          return null;
        }) : null;
        const project = job && identities.get(job.project.digest);
        if (!job || !project)
          continue;
        const work: Local = { machine, job, project, state: 'waiting' };
        local = work;
        changed.fire();
        if (!asking())
          void run(work);
        else
          void vscode.window.showInformationMessage(`${job.requestedBy} asks this computer to run ${job.check} on ${project.name} at ${job.commit.slice(0, 10)}.`, 'Run it', 'Decline').then(answer => {
            if (answer && local === work && work.state === 'waiting')
              void (answer === 'Run it' ? run(work) : settle(work, 'declined', 'Declined on that computer.'));
          });
        return;
      }
    } catch (failure) {
      const next = failure instanceof Error ? failure.message : 'Work could not be read.';
      if (next !== problem) {
        problem = next;
        changed.fire();
      }
    } finally {
      polling = false;
    }
  }

  async function model(scope: EngineeringScope) {
    const here = registered();
    const common = {
      here: here.map(item => item.id), listening: listening(), asking: asking(), problem, name: usual(), unsent: unsent().length,
      local: local && { id: local.job.id, check: local.job.check, commit: local.job.commit, by: local.job.requestedBy, project: local.project.name, state: local.state },
      checks: checkStandings(scope.runs).map(item => ({ key: item.key, label: item.label, name: shared.checkNames(scope.chosen.identity)[item.key] ?? '' })), commit: scope.revision.commit, dirty: scope.revision.dirty
    };
    const status = await account.view();
    if (status.state === 'no-account' || status.state === 'signing-in' || status.state === 'checking')
      return { ...common, message: 'Sign in from the Moesis sidebar to use verification machines.' };
    if (!listed || Date.now() - listed.at > 15000) {
      try {
        const [own, all, personal] = await Promise.all([client.machines(), client.workspaces(), account.has('machines.personal')]);
        const workspaces = all.filter(item => item.seated && item.features.includes('machines.team'));
        const within = await Promise.all(workspaces.map(async item => (await client.machines(item.id)).map(machine => ({ ...machine, workspaceName: item.name }))));
        listed = { at: Date.now(), view: { machines: [...own, ...within.flat()], workspaces, personal } };
      } catch (failure) {
        if (!(failure instanceof ServiceRefusal))
          throw failure;
        return { ...common, message: failure.message };
      }
    }
    return { ...common, ...listed.view };
  }

  async function handle(request: MachineRequest, scope: EngineeringScope): Promise<string | undefined> {
    listed = undefined;
    switch (request.type) {
      case 'machineAdd': {
        const workspace = request.workspace ?? null;
        if (registered().some(item => item.workspace === workspace))
          throw new Error('This computer is already registered there.');
        const { email } = await account.view();
        if (!email)
          throw new Error('Sign in from the Moesis sidebar first.');
        const name = request.name.trim() || usual();
        const { id, key } = await client.addMachine({ name, environment: `${platform} ${process.arch}`, workspace });
        await context.secrets.store(secretOf(id), key);
        await context.globalState.update(registeredKey, [...context.globalState.get<Registered[]>(registeredKey) ?? [], { id, account: email, name, origin: account.site(), workspace }]);
        return `${name} is registered. It takes no work until you turn that on here.`;
      }
      case 'machineRemove':
        await client.removeMachine(request.machine).catch(failure => {
          // Already gone there: what remains here is removed as well.
          if (!(failure instanceof ServiceRefusal) || failure.code !== 'machine-not-found')
            throw failure;
        });
        await unregister(request.machine);
        return 'Removed. Work that waited for it was cancelled.';
      case 'machineListen':
        await context.globalState.update(listeningKey, request.on);
        void poll();
        return undefined;
      case 'machineAsk':
        await context.globalState.update(askingKey, request.on);
        return undefined;
      case 'machineSend': {
        const commit = wholeCommit(scope.revision);
        const found = (await model(scope));
        const machine = 'machines' in found ? found.machines.find(item => item.id === request.machine) : undefined;
        const standing = checkStandings(scope.runs).find(item => item.key === request.check);
        if (!machine || !standing)
          throw new Error('Choose a machine and a check that has run here.');
        let created: boolean;
        if (machine.workspace) {
          const project = shared.projectIn(scope.chosen.identity, machine.workspace);
          if (!project)
            throw new Error('Add this project to that workspace in Shared work first.');
          ({ created } = await client.sendWithin(machine.workspace, machine.id, project, (shared.checkNames(scope.chosen.identity)[standing.key] ?? standing.key).slice(0, 120), commit));
        } else {
          ({ created } = await client.send(machine.id, await shared.portable(scope.chosen), standing.key.slice(0, 120), commit));
        }
        listed = undefined;
        return created ? `Sent to ${machine.name}. Its result appears here when that computer reports it.` : 'That machine already has this check waiting.';
      }
      case 'machineJob': {
        const work = local;
        if (!work || work.job.id !== request.job || work.state !== 'waiting')
          throw new Error('That request is no longer waiting here.');
        if (request.run)
          void run(work);
        else
          await settle(work, 'declined', 'Declined on that computer.');
        return undefined;
      }
      case 'nameCheck':
        if (!scope.runs.some(run => checkKey(run.check) === request.check))
          throw new Error('That check has not run in this project.');
        await shared.setCheckName(scope.chosen.identity, request.check, request.name.trim());
        return 'Saved.';
      case 'machineRefresh':
        void poll();
        return undefined;
    }
  }

  const timer = setInterval(() => void poll(), interval);
  timer.unref?.();
  context.subscriptions.push(changed, { dispose: () => clearInterval(timer) });
  return { changed: changed.event, handle, model, poll };
}

export type VerificationMachines = ReturnType<typeof verificationMachines>;

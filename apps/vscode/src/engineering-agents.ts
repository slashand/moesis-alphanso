import { knownAgents } from '@moesis/moesis/agents';
import * as vscode from 'vscode';
import type { AgentPlans } from './agent-plans.js';
import type { AgentTools } from './agent-tools.js';
import type { ComposerService } from './composer-service.js';
import type { AgentRequest } from './engineering-contract.js';
import type { OwnModels } from './own-models.js';
import type { OwnProviders } from './own-providers.js';
import type { WorkspaceProject } from './project-session-service.js';
import type { TeamProfiles } from './team-profiles.js';
import type { WorkIntelligence } from './work-intelligence.js';

export type EngineeringAgentsAdapter = {
  composer: Pick<ComposerService, 'agents'>;
  intelligence: Pick<WorkIntelligence, 'activity'>;
  own: OwnProviders;
  models: Pick<OwnModels, 'allowed' | 'forgetCommand'>;
  plans(): AgentPlans | undefined;
  team: TeamProfiles;
  tools: AgentTools
};

/**
 * The part of the engineering page about the developer's coding agents: which ones are here, what Moesis offers them, the
 * profiles that a team shares, and plans. It shows and changes no sign-in, key, address or model of an agent.
 */
export function engineeringAgents({ composer, intelligence, models, own: providers, plans, team, tools }: EngineeringAgentsAdapter) {
  const { agents } = composer;
  return {
    async view(chosen: WorkspaceProject, teams: boolean, orchestration: boolean) {
      if (teams)
        void team.refresh().catch(() => undefined);
      const [here, own, toolsOffered, planned, profiles, { edits, overlaps }] = await Promise.all([
        agents.list(), agents.details(), agents.toolsOffered(), orchestration || plans()?.busy(chosen.identity) ? plans()?.view(chosen.identity) : undefined, providers.profiles().catch(() => []), intelligence.activity(chosen)
      ]);
      return {
        here: here.map(item => {
          const definition = own.find(known => known.id === item.id);
          return { ...item, ...(definition ? { protocol: definition.protocol, args: definition.args } : {}) };
        }),
        missing: knownAgents.filter(item => !here.some(known => known.id === item.id)).map(({ command, id, label }) => ({ command, id, label })),
        toolsOffered, allowed: models.allowed(chosen.root), team: teams ? team.view() : undefined, plan: planned?.plan, planAgents: planned?.agents ?? [], profiles: profiles.map(({ available, detail, id, label }) => ({ available, detail, id, label })), edits, overlaps
      };
    },
    /** Carries out a request and says how it ended, when that is not plain from the page. */
    async handle(request: AgentRequest, chosen: WorkspaceProject): Promise<string | undefined> {
      switch (request.type) {
        case 'addAgent': {
          const { agent: id, args, command, label, protocol } = request;
          await agents.add({ id, label, protocol, command, args: args.filter(item => item !== '') });
          return `${label.trim()} can take messages now.`;
        }
        case 'removeAgent':
          await agents.remove(request.agent);
          return 'Moesis does not list that agent any more. The agent itself is unchanged.';
        case 'offerTools':
          await agents.offerTools(request.on);
          tools.refresh();
          return undefined;
        case 'copyTools':
          await vscode.env.clipboard.writeText(await tools.settings(chosen));
          return 'Copied. Paste it into the tool server settings of an agent that runs outside this window.';
        case 'copyHook':
          await vscode.env.clipboard.writeText(await tools.hook(chosen));
          return 'Copied. Paste it into the hook settings of an agent that runs outside this window, and put its name in place of “My agent”.';
        case 'commandForget':
          await models.forgetCommand(chosen.root, request.command);
          return 'Your profiles ask again before they run that command.';
        case 'profilesRefresh':
          await team.refresh(true);
          return undefined;
        case 'profilesImport':
          return team.importFiles(request.team.trim(), request.pin);
        case 'profilesPublish': {
          const pin = await team.publish(request.workspace, request.team, request.profiles);
          return `Published. Tell your team the fingerprint of your key, so they can compare it: ${pin}`;
        }
        case 'profilesRemove':
          await team.remove(request.key);
          return undefined;
        case 'profilesTrust':
          await team.trust(request.key, request.pin);
          return undefined;
        case 'profilesWithdraw':
          await team.withdraw(request.workspace, request.team);
          return 'Withdrawn. Nobody is offered these profiles any more.';
      }
    }
  };
}

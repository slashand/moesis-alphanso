import type { AccountView } from './account.js';

/** Local controls use confirmed action grants. Organization membership and managed spending still require service approval. */
export function editorAccess(status: AccountView) {
  const verified = status.state === 'entitled' && !status.viewAs?.unsure;
  const features = verified ? status.features : [];
  const has = (...names: string[]) => names.some(name => features.includes(name));
  const shared = has('workspace.shared', 'evidence.shared', 'memory.shared', 'agents.collaborate', 'verification.peer',
    'architecture.team', 'policy.team', 'activity.team', 'integration.ciTeam', 'pr.automated', 'agents.crossTeam',
    'memory.organization', 'architecture.organization', 'policy.organization', 'governance.central');
  const machines = has('machines.personal', 'machines.team');
  const costs = has('cost.analysis');
  const teams = has('agents.collaborate', 'agents.crossTeam', 'teams.multiple');
  const managed = verified && Boolean(status.plan && !/^free$/i.test(status.plan));
  const tabs = [
    'overview', 'wiki', ...has('architecture.monitor', 'architecture.boundaries') ? ['architecture'] : [],
    'checks', 'agents', 'skills', 'providers', ...shared ? ['shared'] : [], ...machines ? ['machines'] : [],
    ...has('investigation.history') ? ['history'] : [], 'reports', ...costs ? ['costs'] : []
  ];
  return { costs, has, machines, managed, shared, tabs, teams };
}

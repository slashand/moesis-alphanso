import { indexProject } from '@moesis/alphanso/project-intelligence';
import {
  architectureDrift, architectureSnapshot, boundaryViolations, checkStandings, compareCheckPeriods, crossProjectDependencies, evaluateRules, externalStandings,
  observeProject, packageUses, recallSharedDecisions, searchInvestigations, spaceOf, verificationPlan
} from '@moesis/alphanso/project-workspace';
import type {
  AcceptanceRule, EngineeringStore, ProjectEngineering, ProjectIndex, ProjectObservation, ProjectReference, ProjectSession, RetainedRun, SourceRevision
} from '@moesis/alphanso/project-workspace';
import type { EngineeringFeature } from './engineering-contract.js';
import type { ProjectSessionService, WorkspaceProject } from './project-session-service.js';
import { sourceRevision } from './repository-facts.js';

const day = 24 * 60 * 60 * 1000;

/** Everything one render or one action needs about the project the page is bound to. */
export type EngineeringScope = {
  chosen: WorkspaceProject;
  store: EngineeringStore;
  records: ProjectEngineering;
  revision: SourceRevision;
  index: ProjectIndex;
  /** False when only saved records were read. The index is then empty and nothing may be compared with it. */
  read: boolean;
  sessions: ProjectSession[];
  runs: RetainedRun[];
};

export type Grants = Record<EngineeringFeature, boolean>;

/** Reads the engineering records behind each section. Nothing here runs a check, asks an agent or contacts a service. */
export function engineeringViews(service: ProjectSessionService) {
  /** Retained runs of some objectives, compared with the project's current files when they were read. */
  const runsOf = async (sessions: readonly ProjectSession[], index: ProjectIndex | undefined): Promise<RetainedRun[]> =>
    (await Promise.all(sessions.map(async session => (await service.evidenceViews(session, index)).map(run => ({ ...run, sessionId: session.id, objective: session.objective }))))).flat();

  /** With `saved`, only the saved records: for a project whose index may not be generated now. */
  async function scopeOf(chosen: WorkspaceProject, saved = false): Promise<EngineeringScope> {
    const store = service.engineering();
    const [records, revision, index, listed] = await Promise.all([store.read(chosen), sourceRevision(chosen.root), saved ? undefined : service.index(chosen), service.list(chosen)]);
    return { chosen, store, records, revision, index: index ?? indexProject([], []), read: Boolean(index), sessions: listed.sessions, runs: await runsOf(listed.sessions, index) };
  }

  /** The newest baseline whose file is intact. An older one is used when the newest cannot be read. */
  async function latestBaseline(store: EngineeringStore, project: ProjectReference, records: ProjectEngineering) {
    for (const item of [...records.baselines].reverse()) {
      const snapshot = await store.baseline(project, item);
      if (snapshot)
        return { id: item.id, name: item.name, snapshot };
    }
    return undefined;
  }

  const observed = (item: ProjectObservation | undefined) => item && JSON.stringify({ ...item, observedUtc: '' });

  /** Record what an open project looks like now, so a portfolio can show it later with its time. Nothing is saved when nothing changed. */
  async function observe(scope: EngineeringScope): Promise<ProjectObservation> {
    const baseline = await latestBaseline(scope.store, scope.chosen, scope.records);
    const next = observeProject(scope.index, scope.records, scope.revision, checkStandings(scope.runs), baseline, new Date().toISOString());
    if (observed(next) !== observed(scope.records.observation)) {
      await scope.store.sessions.remember(scope.chosen);
      scope.records = await scope.store.update(scope.chosen, current => ({ ...current, observation: next }));
    }
    return next;
  }

  /** The client space that owns the project, with the portfolio it was read from. */
  async function spaceFor(scope: EngineeringScope) {
    const portfolio = await scope.store.portfolio();
    const id = spaceOf(portfolio, scope.chosen.identity);
    return { portfolio, space: portfolio.spaces.find(item => item.id === id) };
  }

  async function ruleResults(scope: EngineeringScope, observation: ProjectObservation) {
    const { portfolio, space } = await spaceFor(scope);
    const rules: AcceptanceRule[] = portfolio.rules.filter(rule => rule.space === space?.id && (rule.project === undefined || rule.project === scope.chosen.identity));
    return evaluateRules(rules, {
      standings: checkStandings(scope.runs), external: externalStandings(scope.records.external, scope.revision), violations: observation.violations,
      boundaries: scope.records.boundaries.length, drift: observation.drift, partial: scope.index.partial
    });
  }

  async function overview(scope: EngineeringScope, grants: Grants) {
    const { store, chosen } = scope;
    const { portfolio, space } = await spaceFor(scope);
    const visible = await store.visibleProjects(chosen);
    const open = new Set((await service.projects()).map(item => item.identity));
    const entries = await Promise.all(visible.map(async project => ({
      project, observation: (await store.read(project).catch(() => undefined))?.observation, sessions: (await store.sessions.list(project.identity)).sessions
    })));
    const recalled = grants['memory.crossProject'] ? await recallSharedDecisions(portfolio, chosen, visible, (id, session) => store.sessions.read(id, session)) : [];
    const decisions = scope.sessions.flatMap(session => (session.decisions ?? []).map(decision => ({ ...decision, sessionId: session.id, objective: session.objective })));
    return {
      space: space && { id: space.id, name: space.name },
      spaces: portfolio.spaces.map(item => ({ id: item.id, name: item.name })),
      projects: grants['portfolio.overview'] ? entries.map(({ project, observation, sessions }) => ({
        identity: project.identity, name: project.name, root: project.root, open: open.has(project.identity), current: project.identity === chosen.identity,
        objectives: sessions.length, running: sessions.filter(item => item.evidence.some(run => run.outcome === 'running')).length, updatedUtc: sessions[0]?.updatedUtc,
        observation: observation && {
          observedUtc: observation.observedUtc, commit: observation.commit, branch: observation.branch, dirty: observation.dirty,
          drift: grants['drift.portfolio'] ? observation.drift : undefined
        },
        risks: (observation?.risks ?? []).filter(risk => risk.kind !== 'drift' || grants['drift.portfolio'])
          .map(risk => ({ ...risk, objective: sessions.find(item => item.id === risk.sessionId)?.objective }))
      })) : [],
      recalled, decisions,
      shared: portfolio.shared.filter(item => item.project === chosen.identity).map(item => ({
        id: item.id, text: decisions.find(decision => decision.id === item.decisionId)?.text, targets: item.targets.map(target => visible.find(project => project.identity === target)?.name).filter(Boolean)
      })),
      targets: visible.filter(item => item.identity !== chosen.identity).map(item => ({ identity: item.identity, name: item.name })),
      dependencies: grants['dependencies.crossRepo'] ? crossProjectDependencies(entries).slice(0, 100).map(item => ({
        ...item, consumer: item.consumer.name, provider: item.provider.name,
        uses: item.consumer.identity === chosen.identity ? packageUses(scope.index, item.providerPackage, 5) : undefined
      })) : []
    };
  }

  async function architecture(scope: EngineeringScope) {
    const baseline = await latestBaseline(scope.store, scope.chosen, scope.records);
    const snapshot = architectureSnapshot(scope.index);
    const drift = baseline && architectureDrift(baseline.snapshot, snapshot);
    const violations = boundaryViolations(scope.records.boundaries, snapshot, baseline?.snapshot);
    return {
      relationships: scope.index.relationships, partial: scope.index.partial,
      baselines: [...scope.records.baselines].reverse().map(item => ({ ...item, compared: item.id === baseline?.id })),
      drift: drift && { ...drift, added: drift.added.slice(0, 60), removed: drift.removed.slice(0, 60) },
      owners: scope.records.owners ?? [], boundaries: scope.records.boundaries, violations: violations.slice(0, 60), violationsTotal: violations.length
    };
  }

  async function checks(scope: EngineeringScope, observation: ProjectObservation, grants: Grants, days: number) {
    const standings = checkStandings(scope.runs);
    const changes = service.changesFor(scope.chosen) ?? [];
    const now = Date.now();
    const period = (from: number, to: number) => ({ fromUtc: new Date(from).toISOString(), toUtc: new Date(to).toISOString() });
    return {
      standings, changes: changes.length,
      plan: grants['verification.plan'] ? verificationPlan(scope.index, changes, standings) : undefined,
      environments: scope.records.environments,
      runs: scope.runs.filter(run => run.batch).sort((left, right) => right.startedUtc.localeCompare(left.startedUtc)).slice(0, 12).map(run => ({
        id: run.id, batch: run.batch, label: run.check.label, environment: run.environment?.name, outcome: run.outcome, durationMs: run.durationMs, startedUtc: run.startedUtc
      })),
      rules: await ruleResults(scope, observation),
      external: externalStandings(scope.records.external, scope.revision).slice(0, 40),
      // A verdict counts only for the saved project that the verifier named.
      verdicts: [...scope.records.verdicts ?? []].reverse().map(item => ({ ...item, current: !scope.index.partial && item.candidate === scope.index.identity })),
      identity: scope.index.identity,
      days, analytics: grants['analytics.engineering'] ? compareCheckPeriods(scope.runs, period(now - 2 * days * day, now - days * day), period(now - days * day, now + 1000)) : undefined
    };
  }

  /** Earlier investigations of every project in the space. Only an open project's conclusions can be compared with its files. */
  async function history(scope: EngineeringScope, query: string) {
    if (!query.trim())
      return [];
    const open = await service.projects();
    const results = await Promise.all((await scope.store.visibleProjects(scope.chosen)).map(async project => {
      const here = open.find(item => item.identity === project.identity);
      const index = here && await service.index(here).catch(() => undefined);
      return searchInvestigations(index, (await scope.store.sessions.list(project.identity)).sessions, query).map(item => ({
        ...item, findings: item.findings.slice(0, 8), endedDependencies: item.endedDependencies.slice(0, 8), project: project.name, identity: project.identity, open: Boolean(here)
      }));
    }));
    return results.flat().sort((left, right) => right.observedUtc.localeCompare(left.observedUtc)).slice(0, 30);
  }

  async function reports(scope: EngineeringScope, base: string) {
    const { space } = await spaceFor(scope);
    return {
      base, automaticHandoffs: scope.records.automaticHandoffs,
      objectives: scope.sessions.slice(0, 50).map(item => ({ id: item.id, objective: item.investigations.at(-1)?.question ?? item.objective })),
      // A report prepared for another client space is never listed here, even after the project moved.
      reports: [...scope.records.reports].reverse().filter(item => item.space === space?.id).map(({ markdown: _text, ...item }) => ({
        ...item, stale: scope.read && (item.indexIdentity !== scope.index.identity || item.sessionId !== undefined && scope.sessions.find(session => session.id === item.sessionId)?.revision !== item.sessionRevision)
      }))
    };
  }

  return { architecture, checks, history, observe, overview, reports, ruleResults, runsOf, scopeOf, spaceFor };
}

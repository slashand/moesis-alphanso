import { checkStandings } from '@moesis/alphanso/project-workspace';
import type { CheckEnvironment, CheckStanding, ProjectEvidence } from '@moesis/alphanso/project-workspace';
import type { EngineeringScope } from './engineering-views.js';
import type { ProjectSessionService } from './project-session-service.js';

/**
 * Run a check this project already has on record. Its objective is investigated again first when the saved files changed,
 * so the run is always planned against what is there now. The developer's own place in the project does not move.
 */
export async function checkAgain(service: ProjectSessionService, scope: EngineeringScope, matches: (item: CheckStanding) => boolean, environments: readonly CheckEnvironment[], progress: () => void): Promise<ProjectEvidence[]> {
  const standing = checkStandings(scope.runs).find(matches);
  const session = standing && scope.sessions.find(item => item.id === standing.sessionId);
  const latest = session?.investigations.at(-1);
  if (!standing || !session || !latest)
    throw new Error('Run this check once in an objective first.');
  const fresh = latest.indexIdentity === scope.index.identity ? session : await service.investigate(scope.chosen, session.id, latest.question, latest.strategy, { focus: latest.focus, follow: false, renewed: true, whole: true });
  const recipe = fresh.investigations.at(-1)!.checks.recipes.find(item => item.id === standing.id);
  if (!recipe)
    throw new Error('The check is no longer in the objective’s plan. Open the objective and investigate again.');
  return service.run(scope.chosen, fresh.id, recipe.id, progress, environments);
}

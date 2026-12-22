import { providerFingerprint, providerSelection } from './configuration.js';
import { selectRoute } from './engine.js';
import { inspectDispatchHealth } from './dispatch-health.js';
import type { DispatchHealthState } from './dispatch-health.js';
import type { Provider, RouteRequest } from './protocol.js';

export type RouteObservation = {
  fingerprint: string;
  completed: number;
  failed: number;
  meanLatencyMs: number;
  observedUtc: string
};
function currentObservation(provider: Provider, candidate: RouteObservation | undefined, now: number): RouteObservation | undefined {
  return candidate?.fingerprint === providerFingerprint(provider) && Number.isSafeInteger(candidate.completed) && candidate.completed >= 0 &&
    Number.isSafeInteger(candidate.failed) && candidate.failed >= 0 && candidate.completed + candidate.failed > 0 &&
    Number.isFinite(candidate.meanLatencyMs) && candidate.meanLatencyMs >= 0 &&
    now - Date.parse(candidate.observedUtc) >= 0 && now - Date.parse(candidate.observedUtc) <= 86400000 ? candidate : undefined;
}
/** Host-observed transport results only; a failure is not a measured model-quality judgement. */
export function observeRoute(provider: Provider, previous: RouteObservation | undefined, result: {
  outcome: 'completed' | 'failed';
  elapsedMs: number;
  observedUtc?: string
}): RouteObservation {
  const observedUtc = result.observedUtc ?? new Date().toISOString();
  const now = Date.parse(observedUtc);
  if (!Number.isFinite(now) || !Number.isFinite(result.elapsedMs) || result.elapsedMs < 0 || !['completed', 'failed'].includes(result.outcome))
    throw new Error('Invalid transport observation');
  const current = currentObservation(provider, previous, now);
  const completed = current?.completed ?? 0;
  const failed = current?.failed ?? 0;
  if (completed + failed >= 1000000)
    throw new Error('Transport observation session bound reached');
  return {
    fingerprint: providerFingerprint(provider), completed: completed + Number(result.outcome === 'completed'), failed: failed + Number(result.outcome === 'failed'),
    meanLatencyMs: result.outcome === 'completed' ? ((current?.meanLatencyMs ?? 0) * completed + result.elapsedMs) / (completed + 1) : current?.meanLatencyMs ?? 0, observedUtc
  };
}
/** Explicit transport preference after hard eligibility. Absence preserves reliability then latency.
 * Successful measured routes precede unmeasured; all-failure routes follow them in either mode.
 * Latency-first reorders only successful current cohorts, never failed latency zeroes or model quality.
 */
export function rankRoutes(providers: Record<string, Provider>, request: RouteRequest, options: {
  allowedAdapters: readonly Provider['adapter'][];
  observations?: Record<string, RouteObservation>;
  now?: number;
  dispatchHealth?: DispatchHealthState;
}) {
  providerSelection(request);
  const rejected: Record<string, string> = {};
  const ranked: {
    provider: Provider;
    observation?: RouteObservation;
    reason: string
  }[] = [];
  const now = options.now ?? Date.now();
  for (const provider of Object.values(providers)) {
    const match = selectRoute({ [provider.id]: provider }, request);
    const reason = match.rejected[provider.id] ?? (!options.allowedAdapters.includes(provider.adapter) ? 'Adapter is outside this dispatch policy' : undefined);
    if (reason) {
      rejected[provider.id] = reason;
      continue;
    }
    const health = options.dispatchHealth && provider.adapter !== 'simulator' ? inspectDispatchHealth(options.dispatchHealth, providerFingerprint(provider), new Date(now).toISOString()) : undefined;
    if (health && !health.allowed) {
      rejected[provider.id] = `Transport circuit: ${health.reason}`;
      continue;
    }
    const observation = currentObservation(provider, options.observations?.[provider.id], now);
    const legacyReason = observation ? 'Recent matching transport observations: reliability then latency' : 'No current matching measurements; stable identity fallback';
    const rankingReason = request.routingPreference === undefined ? legacyReason : !observation
      ? `${request.routingPreference}: no current matching measurements; stable identity fallback`
      : !observation.completed ? `${request.routingPreference}: no successful return; safe failure ordering retained`
        : `${request.routingPreference}: recent matching successful transport observations; ${request.routingPreference === 'latency-first' ? 'latency then reliability' : 'reliability then latency'}`;
    ranked.push({ provider, observation, reason: rankingReason });
  }
  ranked.sort((left, right) => {
    // Prefer a route with successful current observations; an all-failure route follows unmeasured candidates.
    if (Boolean(left.observation) !== Boolean(right.observation))
      return left.observation ? (left.observation.completed ? -1 : 1) : (right.observation!.completed ? 1 : -1);
    if (left.observation && right.observation) {
      const leftFailure = left.observation.failed / (left.observation.completed + left.observation.failed);
      const rightFailure = right.observation.failed / (right.observation.completed + right.observation.failed);
      if (request.routingPreference === 'latency-first' && left.observation.completed > 0 && right.observation.completed > 0 &&
        left.observation.meanLatencyMs !== right.observation.meanLatencyMs)
        return left.observation.meanLatencyMs - right.observation.meanLatencyMs;
      if (leftFailure !== rightFailure)
        return leftFailure - rightFailure;
      if (left.observation.meanLatencyMs !== right.observation.meanLatencyMs)
        return left.observation.meanLatencyMs - right.observation.meanLatencyMs;
    }
    return left.provider.id.localeCompare(right.provider.id);
  });
  return { selected: ranked[0]?.provider, ranked, rejected };
}

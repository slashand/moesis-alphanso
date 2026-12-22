import { medianOf } from './agent-comparison.js';
import { checkKey } from './engineering-records.js';
import type { RetainedRun } from './engineering-records.js';
import { projectComponents } from './ownership.js';
import { dependents } from './project-context.js';
import { projectTestPath } from './project-intelligence.js';
import type { ProjectIndex } from './project-intelligence.js';

/** Time that recorded runs of one check took, and how much of it repeated a result that was known. */
export type CheckCost = Readonly<{
  key: string;
  label: string;
  runs: number;
  totalMs: number;
  medianMs: number;
  /** Median of the newest five runs against the five before them, when there are that many. */
  trend?: number;
  /** Runs over exactly the same files and command as an earlier run that passed. */
  repeated: number;
  repeatedMs: number
}>;

/** A saved file whose change makes much of the project stale. */
export type WideFile = Readonly<{
  path: string;
  dependents: number;
  components: number;
  tests: number
}>;

/** The longest chain of parts that must be built one after the other. */
export type BuildChain = Readonly<{
  steps: readonly Readonly<{
    component: string;
    /** Measured time of this part, or nothing when no run measured it. */
    durationMs?: number;
    sourceBytes: number
  }>[];
  /** Sum of the measured steps. It is a lower limit while a step has no measurement. */
  measuredMs: number;
  complete: boolean;
  /** Parts that depend on each other in a circle, which cannot be built in order. */
  circular: readonly string[]
}>;

export type ProcessingReview = Readonly<{
  checks: readonly CheckCost[];
  repeatedMs: number;
  wide: readonly WideFile[];
  chain?: BuildChain
}>;

const median = (values: readonly number[]) => medianOf(values) ?? 0;

/** The longest path through parts and what each one needs first, by the weight of every part. */
export function criticalChain(needs: ReadonlyMap<string, ReadonlySet<string>>, weight: (part: string) => number): {
  circular: string[];
  path: string[]
} {
  const done = new Map<string, {
    end: number;
    path: string[]
  }>();
  const visiting = new Set<string>();
  const circular = new Set<string>();
  function walk(part: string): {
    end: number;
    path: string[]
  } {
    const known = done.get(part);
    if (known)
      return known;
    if (visiting.has(part)) {
      circular.add(part);
      return { end: 0, path: [] };
    }
    visiting.add(part);
    let longest: {
      end: number;
      path: string[]
    } = { end: 0, path: [] };
    for (const need of needs.get(part) ?? []) {
      const other = walk(need);
      if (other.end > longest.end)
        longest = other;
    }
    visiting.delete(part);
    const value = { end: longest.end + weight(part), path: [...longest.path, part] };
    done.set(part, value);
    return value;
  }
  const best = [...needs.keys()].map(walk).sort((left, right) => right.end - left.end)[0];
  return { circular: [...circular], path: best?.path ?? [] };
}

/**
 * Where building and checking spends its time, from recorded runs and saved references. It measures nothing by itself: a
 * part without a recorded run has no time, and a size is never shown as one.
 */
export function processingReview(index: ProjectIndex, runs: readonly RetainedRun[]): ProcessingReview {
  const groups = new Map<string, RetainedRun[]>();
  for (const run of [...runs].filter(item => item.durationMs !== undefined && (item.outcome === 'passed' || item.outcome === 'failed')).sort((left, right) => left.startedUtc.localeCompare(right.startedUtc)))
    groups.set(checkKey(run.check), [...groups.get(checkKey(run.check)) ?? [], run]);
  const checks = [...groups].map(([key, group]): CheckCost => {
    const times = group.map(run => run.durationMs!);
    const passed = new Set<string>();
    const repeated = group.filter(run => {
      const same = JSON.stringify([run.inputs.identity, run.check.id, run.command.executableSha256]);
      const known = passed.has(same);
      if (run.outcome === 'passed' && !run.inputsChangedDuringRun)
        passed.add(same);
      return known;
    });
    return {
      key, label: group.at(-1)!.check.label, runs: group.length, totalMs: times.reduce((sum, value) => sum + value, 0), medianMs: median(times), repeated: repeated.length, repeatedMs: repeated.reduce((sum, run) => sum + run.durationMs!, 0),
      ...(times.length >= 10 && median(times.slice(-10, -5)) ? { trend: median(times.slice(-5)) / median(times.slice(-10, -5)) - 1 } : {})
    };
  }).sort((left, right) => right.totalMs - left.totalMs);

  const componentOf = projectComponents(index);
  const wide = [...index.incoming].map(([path, edges]) => ({ path, direct: new Set(edges.map(edge => edge.source)).size })).filter(item => index.sources.has(item.path)).sort((left, right) => right.direct - left.direct).slice(0, 25)
    .map(({ path }): WideFile => {
      const reached = [...dependents(index, [path]).keys()];
      return { path, dependents: reached.length, components: new Set(reached.map(componentOf)).size, tests: reached.filter(projectTestPath).length };
    }).sort((left, right) => right.dependents - left.dependents || left.path.localeCompare(right.path)).slice(0, 10);

  const needs = new Map<string, Set<string>>();
  for (const folder of index.packages.values())
    if (folder !== '.')
      needs.set(folder, new Set());
  for (const edges of index.outgoing.values())
    for (const edge of edges) {
      const from = componentOf(edge.source);
      const to = componentOf(edge.target);
      if (from !== to && needs.has(from) && needs.has(to) && !projectTestPath(edge.source))
        needs.get(from)!.add(to);
    }
  const size = new Map<string, number>();
  for (const source of index.sources.values())
    size.set(componentOf(source.path), (size.get(componentOf(source.path)) ?? 0) + source.bytes);
  const measured = new Map(checks.flatMap(check => {
    const recipe = groups.get(check.key)!.at(-1)!.check;
    return recipe.kind === 'node-script.v1' && recipe.cwd ? [[recipe.cwd, check.medianMs] as const] : [];
  }));
  const timed = measured.size > 1;
  const { circular, path } = criticalChain(needs, part => timed ? measured.get(part) ?? 0 : size.get(part) ?? 0);
  const steps = path.map(component => ({ component, sourceBytes: size.get(component) ?? 0, ...(measured.has(component) ? { durationMs: measured.get(component) } : {}) }));
  return {
    checks, repeatedMs: checks.reduce((sum, check) => sum + check.repeatedMs, 0), wide,
    ...(steps.length > 1 ? { chain: { steps, circular, measuredMs: steps.reduce((sum, step) => sum + (step.durationMs ?? 0), 0), complete: steps.every(step => step.durationMs !== undefined) } } : {})
  };
}

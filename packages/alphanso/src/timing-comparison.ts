import type { ProjectIndex } from './project-intelligence.js';

/** Two sets of measured durations. `noise` means that the difference is no larger than what the measurements vary anyway. */
export type TimingComparison = Readonly<{
  before: number;
  after: number;
  changePercent: number;
  /** How far single measurements usually lie from the middle one. */
  spread: number;
  result: 'faster' | 'noise' | 'slower'
}>;

/** One duration that a profiler or a test runner measured for a declaration in exactly one saved state of a file. */
export type MeasuredDeclaration = Readonly<{
  path: string;
  sha256: string;
  name: string;
  line: number;
  ms: number
}>;

const fewest = 3;
/** Scales the median deviation to the standard deviation of ordinary scatter. */
const ordinaryScatter = 1.4826;
const smallestShare = 0.02;

function middle(values: readonly number[]): number {
  const ordered = [...values].sort((left, right) => left - right);
  return (ordered[Math.floor(ordered.length / 2)] + ordered[Math.floor((ordered.length - 1) / 2)]) / 2;
}

/** Compares the middle of two sets of durations in the same unit. It describes the measurements and decides nothing else. */
export function compareTimings(before: readonly number[], after: readonly number[]): TimingComparison {
  if ([before, after].some(values => !Array.isArray(values) || values.length < fewest || values.some(value => !Number.isFinite(value) || value <= 0)))
    throw new Error(`Give at least ${fewest} positive durations for each side, in the same unit.`);
  const [first, second] = [middle(before), middle(after)];
  const deviation = (values: readonly number[], from: number) => middle(values.map(value => Math.abs(value - from)));
  const spread = Math.max(deviation(before, first), deviation(after, second)) * ordinaryScatter;
  const same = Math.abs(second - first) <= Math.max(2 * spread, first * smallestShare);
  return { before: first, after: second, changePercent: Math.round((second / first - 1) * 10_000) / 100, spread, result: same ? 'noise' : second < first ? 'faster' : 'slower' };
}

/** Puts measured durations beside the declarations they belong to. A measurement of another state of the file is refused. */
export function placeTimings(index: ProjectIndex, measured: readonly MeasuredDeclaration[]): Readonly<{
  placed: readonly (Omit<MeasuredDeclaration, 'sha256'> & {
    share: number
  })[];
  /** Positions in the list that match no declaration of the saved files. */
  refused: readonly number[]
}> {
  if (!Array.isArray(measured))
    throw new Error('Give the measurements as a list.');
  const refused: number[] = [];
  const kept = measured.filter((item, position) => {
    const fits = item && index.sources.get(item.path)?.sha256 === item.sha256 && Number.isFinite(item.ms) && item.ms >= 0 &&
      (index.symbols.get(item.path) ?? []).filter(symbol => symbol.name === item.name && symbol.line === item.line).length === 1;
    if (!fits)
      refused.push(position);
    return fits;
  });
  const total = kept.reduce((sum, { ms }) => sum + ms, 0);
  return { refused, placed: kept.map(({ line, ms, name, path }) => ({ path, name, line, ms, share: total ? Math.round(ms / total * 10_000) / 100 : 0 })).sort((left, right) => right.ms - left.ms) };
}

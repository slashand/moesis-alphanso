import { projectInsight } from './project-insight.js';
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { releaseEvidence } from './release-evidence.js';
import { versionFindings } from './version-comparison.js';
import { projectAliases, projectLineFacts } from './project-relationships.js';
import type { ProjectPackages, ProjectRelationship } from './project-relationships.js';

export { projectRelationshipCoverage } from './project-relationships.js';
export type { ProjectPackages, ProjectRelationship, ProjectRelationshipKind } from './project-relationships.js';

/** Exact saved UTF-8 source observed by an authorized workspace host. */
export type ProjectSource = { path: string; text: string; sha256: string; bytes: number };
export type ProjectLocation = { path: string; line: number };
export type ProjectChange = { path: string; status: string };
export type ProjectCheck = { path: string; relatedTo: string; basis: 'source reference' | 'file name'; outcome: 'not run' };
export type ProjectImpact = { path: string; distance: number; via: string; line: number };
export type ProjectFinding = ProjectLocation & { reason: string; excerpt: string };
export type ProjectIndex = {
  identity: string;
  paths: ReadonlySet<string>;
  sources: ReadonlyMap<string, ProjectSource>;
  incoming: ReadonlyMap<string, readonly ProjectRelationship[]>;
  outgoing: ReadonlyMap<string, readonly ProjectRelationship[]>;
  symbols: ReadonlyMap<string, readonly (ProjectLocation & { name: string })[]>;
  /** Workspace packages declared by saved package.json files. A manifest contributes facts; it never stands for the project. */
  packages: ProjectPackages;
  relationships: number;
  partial: boolean;
};
export type ProjectInvestigation = {
  /** Direct comparison of this snapshot's recorded values, before ranking other files. */
  comparison?: string;
  identity: string;
  question: string;
  findings: readonly ProjectFinding[];
  changes: readonly ProjectChange[];
  impact: readonly ProjectImpact[];
  checks: readonly ProjectCheck[];
  sourcesRead: number;
  relationships: number;
  partial: boolean;
};

const testPattern = /(?:^|\/)(?:__tests__|tests?|specs?|integration-tests)(?:\/|$)|(?:^|\/)test_[^/]+\.[^/.]+$|(?:^|\/)test-[^/]+\.[cm]?[jt]s$|(?:\.(?:test|spec|cy)\.|_test\.|_spec\.)/i;

/** True when a project path follows a recognized test naming or folder convention. */
export function projectTestPath(path: string): boolean {
  return testPattern.test(path);
}
// Words of a question, never of a name. Those in the second list name the kind of request and count only when nothing else is left.
const stopWords = new Set('about affected all an analyze and any are as at be by can change changes code could did do does find for from has have how if impact in into is it its may me might my no not of on or our please project review should show so test tests than that the there this to us was we were what when where which will with would you your'.split(' '));
const requestWords = new Set('check checks declaration declared defined definition depend depends explain file files import imports issue issues locate look problem problems use used uses using'.split(' '));
const metadataPath = /(?:^|\/)(?:package(?:-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|cargo\.lock|go\.sum)$/i;

function wordParts(text: string): string[] {
  const spaced = text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return spaced.match(/[^\x00-\x7f]/) ? spaced.match(/[\p{L}\p{N}_$]+/gu) ?? [] : spaced.match(/[a-z0-9_$]+/g) ?? [];
}

/** True for a word that belongs to the wording of a question and says nothing about the code. */
export function commonQuestionWord(word: string): boolean {
  const lower = word.toLowerCase();
  return stopWords.has(lower) || requestWords.has(lower);
}

/** True for a token written the way code is: `checksFor`, `HTTPClient`, `foo_bar` or `sha256`. */
export function codeName(token: string): boolean {
  return /[a-z\d][A-Z]|[A-Z]{2}[a-z]|[_$]|[A-Za-z]\d/.test(token);
}

/** Text that a question puts in backticks or quotation marks. It is searched exactly as written. */
export function quotedText(question: string): string[] {
  return [...question.matchAll(/(?:^|[\s(])([`"'])([^\n]{1,200}?)\1(?=$|[\s),.;:!?])/g)].map(match => match[2].trim()).filter(Boolean);
}

function termsFor(question: string): string[] {
  const words = [...new Set(wordParts(question).filter(word => word.length >= 2 && !stopWords.has(word)))];
  const content = words.filter(word => !requestWords.has(word));
  return (content.length ? content : words).slice(0, 12);
}

/** Build reverse and forward relationships once for every scanned workspace. */
export function indexProject(paths: readonly string[], sources: readonly ProjectSource[], partial = false): ProjectIndex {
  const files = new Set(paths);
  const byPath = new Map(sources.map(source => [source.path, source]));
  const incoming = new Map<string, ProjectRelationship[]>();
  const outgoing = new Map<string, ProjectRelationship[]>();
  const symbols = new Map<string, (ProjectLocation & { name: string })[]>();
  const packages = new Map<string, string>();
  const seen = new Set<string>();
  for (const source of sources) {
    if (!/(?:^|\/)package\.json$/.test(source.path))
      continue;
    try {
      const name: unknown = JSON.parse(source.text).name;
      if (typeof name === 'string' && /^(?:@[\w.-]+\/)?[\w.-]+$/.test(name) && !packages.has(name))
        packages.set(name, posix.dirname(source.path));
    } catch {
      // An unreadable manifest contributes no package facts.
    }
  }
  const aliases = projectAliases(sources);
  function append(map: Map<string, ProjectRelationship[]>, key: string, value: ProjectRelationship) {
    const list = map.get(key) ?? [];
    list.push(value);
    map.set(key, list);
  }
  for (const source of sources) {
    let line = 0;
    for (const value of source.text.split('\n')) {
      line++;
      if (value.length > 4096)
        continue;
      const facts = projectLineFacts(source.path, value, line, files, packages, aliases);
      if (facts.symbol) {
        const list = symbols.get(source.path) ?? [];
        list.push({ path: source.path, line, name: facts.symbol });
        symbols.set(source.path, list);
      }
      for (const edge of facts.edges) {
        const key = JSON.stringify([edge.source, edge.target, edge.kind]);
        if (seen.has(key))
          continue;
        seen.add(key);
        append(outgoing, edge.source, edge);
        append(incoming, edge.target, edge);
      }
    }
  }
  const identity = createHash('sha256').update(JSON.stringify([
    [...files].sort().map(path => [path, byPath.get(path)?.sha256 ?? null]), partial
  ])).digest('hex');
  return { identity, paths: files, sources: byPath, incoming, outgoing, symbols, packages, relationships: seen.size, partial };
}

function rankedFindings(index: ProjectIndex, question: string, changed: ReadonlySet<string>): ProjectFinding[] {
  const words = termsFor(question);
  // A name written like code is looked for whole, so checksFor never means "checks" and "for".
  const literals = [...quotedText(question), ...(question.match(/[\p{L}\p{N}_$]+/gu) ?? []).filter(codeName)];
  if (!words.length && !literals.length)
    return [];
  const ranked: (ProjectFinding & { score: number })[] = [];
  for (const source of index.sources.values()) {
    if (metadataPath.test(source.path))
      continue;
    const pathWords = new Set(wordParts(source.path));
    const pathScore = words.filter(word => pathWords.has(word)).length * 4;
    const sourceSymbols = new Map((index.symbols.get(source.path) ?? []).map(symbol => [symbol.line, symbol.name]));
    let best: (ProjectFinding & { score: number }) | undefined;
    let line = 0;
    for (const value of source.text.split('\n')) {
      line++;
      if (value.length > 4096)
        continue;
      const wordsHere = new Set(wordParts(value));
      const matches = words.filter(word => wordsHere.has(word)).length;
      const declaration = sourceSymbols.get(line);
      const declarationWords = declaration ? new Set(wordParts(declaration)) : undefined;
      const declarationMatches = declarationWords ? words.filter(word => declarationWords.has(word)).length : 0;
      const exact = literals.some(literal => value.includes(literal));
      const rank = matches * 5 + declarationMatches * 10 + (exact ? 20 : 0) + (declaration && literals.includes(declaration) ? 10 : 0);
      if (rank && (!best || rank > best.score))
        best = { path: source.path, line, excerpt: value.trim().slice(0, 200), reason: declarationMatches || declaration && literals.includes(declaration) ? 'Matching declaration' : exact ? 'Exact text' : 'Matching source text', score: rank };
    }
    if (!best && pathScore)
      best = { path: source.path, line: 1, reason: 'Matching file path', excerpt: '', score: 0 };
    if (best) {
      best.score += pathScore + (changed.has(source.path) ? 3 : 0);
      ranked.push(best);
    }
  }
  return ranked.sort((left, right) => right.score - left.score || left.path.localeCompare(right.path)).slice(0, 12)
    .map(({ score: _score, ...finding }) => finding);
}

function impacts(index: ProjectIndex, starting: readonly string[]): ProjectImpact[] {
  const visited = new Set(starting);
  const queue = starting.map(path => ({ path, distance: 0 }));
  const impact: ProjectImpact[] = [];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const { path, distance } = queue[cursor];
    for (const edge of index.incoming.get(path) ?? []) {
      if (visited.has(edge.source))
        continue;
      visited.add(edge.source);
      queue.push({ path: edge.source, distance: distance + 1 });
      impact.push({ path: edge.source, distance: distance + 1, via: path, line: edge.line });
    }
  }
  return impact;
}

function testStem(path: string): string {
  return posix.basename(path, posix.extname(path)).replace(/^test[_-]|[._](?:test|spec|cy)$/gi, '').toLowerCase();
}

function checksFor(index: ProjectIndex, starting: readonly string[], impact: readonly ProjectImpact[]): ProjectCheck[] {
  const checks = new Map<string, ProjectCheck>();
  const direct = impact.filter(item => item.distance === 1);
  const indirect = impact.filter(item => item.distance !== 1);
  for (const item of direct) {
    if (testPattern.test(item.path))
      checks.set(item.path, { path: item.path, relatedTo: item.via, basis: 'source reference', outcome: 'not run' });
  }
  // Tests named for a starting file precede tests reached through longer dependency chains.
  const stems = new Map(starting.filter(path => !testPattern.test(path) && !metadataPath.test(path)).map(path => [testStem(path), path]));
  for (const path of index.sources.keys()) {
    const source = stems.get(testStem(path));
    if (source && testPattern.test(path) && !checks.has(path))
      checks.set(path, { path, relatedTo: source, basis: 'file name', outcome: 'not run' });
  }
  for (const item of indirect) {
    if (testPattern.test(item.path) && !checks.has(item.path))
      checks.set(item.path, { path: item.path, relatedTo: item.via, basis: 'source reference', outcome: 'not run' });
  }
  return [...checks.values()].slice(0, 12);
}

/** Retrieve evidence across a project and derive affected consumers and candidate checks without making any execution claim. */
export function investigateProject(index: ProjectIndex, question: string, changes: readonly ProjectChange[] = [], focus?: string): ProjectInvestigation {
  const prepared = prepareInvestigation(index, question, changes, focus);
  return prepared.finish(impacts(prepared.graph, prepared.starting));
}

/** Freeze the actual query roots and graph, including deleted paths, for a host-owned traversal.
 * The same deterministic report builder applies to local and process-backed execution.
 */
export function prepareInvestigation(index: ProjectIndex, question: string, changes: readonly ProjectChange[] = [], focus?: string) {
  if (focus && !index.sources.has(focus))
    throw new Error('The chosen file is no longer in the project. Refresh the investigation.');
  const changed = new Set(changes.map(change => change.path));
  const comparison = releaseEvidence(index, question)?.comparison;
  const releases = versionFindings(index, question);
  const leads = releases ? [] : projectInsight(index, question).sources.filter(item =>
    !['Matching path', 'Matching source text', 'Matching declaration'].includes(item.reason));
  const ranked = releases?.slice(0, 12) ?? [
    ...leads.map(item => ({ ...item, excerpt: '' })),
    ...rankedFindings(index, question, changed).filter(item => !leads.some(lead => lead.path === item.path))
  ].slice(0, 12);
  // A chosen file leads the findings, whatever else its question happens to match.
  const findings = focus ? [ranked.find(finding => finding.path === focus) ?? { path: focus, line: 1, reason: 'Chosen file', excerpt: '' },
    ...ranked.filter(finding => finding.path !== focus)].slice(0, 12) : ranked;
  const documentation = /\.(?:md|mdx|rst|txt)$/i;
  const candidates = findings.filter(finding => !testPattern.test(finding.path));
  const ordered = [...candidates.filter(finding => !documentation.test(finding.path)), ...candidates.filter(finding => documentation.test(finding.path))];
  const starting = focus ? [focus] : question.trim() ? ordered.slice(0, 5).map(finding => finding.path) : [...changed];
  const absent = question.trim() ? [] : starting.filter(path => !index.paths.has(path));
  const impactIndex = absent.length ? indexProject([...index.paths, ...absent], [...index.sources.values()], index.partial) : index;
  return { graph: impactIndex, starting, finish(impact: ProjectImpact[]): ProjectInvestigation {
    return {
      identity: index.identity, ...(comparison ? { comparison } : {}), question, findings, changes: changes.slice(0, 30), impact: impact.slice(0, 24),
      checks: checksFor(index, starting, impact), sourcesRead: index.sources.size, relationships: index.relationships, partial: index.partial
    };
  } };
}

/** Choose source files by observed relevance for the host's existing exact-payload approval flow. */
export function projectObjectiveSources(index: ProjectIndex, report: ProjectInvestigation): ProjectSource[] {
  const ordered = [...report.findings.filter(item => !testPattern.test(item.path)), ...report.changes, ...report.findings, ...report.checks, ...report.impact];
  const selected: ProjectSource[] = [];
  const seen = new Set<string>();
  let extraBytes = 0;
  for (const item of ordered) {
    const source = index.sources.get(item.path);
    if (!source || seen.has(source.path) || metadataPath.test(source.path))
      continue;
    if (!selected.length && (source.bytes > 24000 || testPattern.test(source.path)))
      continue;
    if (selected.length && extraBytes + source.bytes > 12000)
      continue;
    selected.push(source);
    seen.add(source.path);
    if (selected.length > 1)
      extraBytes += source.bytes;
    if (selected.length === 4)
      break;
  }
  return selected;
}

/** Assemble a project review plan from the indexed evidence and label every unexecuted check. */
export function projectReviewPlan(report: ProjectInvestigation): string[] {
  const starting = report.findings.slice(0, 4).map(item => `${JSON.stringify(item.path)}:${item.line} (${item.reason})`);
  const changed = report.changes.slice(0, 4).map(item => `${JSON.stringify(item.path)} (${item.status})`);
  const consumers = report.impact.slice(0, 6).map(item => `${JSON.stringify(item.path)}:${item.line} via ${JSON.stringify(item.via)}`);
  const checks = [...report.checks.filter(item => item.basis === 'source reference'), ...report.checks.filter(item => item.basis === 'file name')]
    .slice(0, 6).map(item => `${JSON.stringify(item.path)} (${item.basis}, not run)`);
  const lines = [
    `Read the evidence: ${(starting.length ? starting : changed).join('; ') || 'No matching saved source. Refine the question or inspect a pending change.'}`,
    `Check the impact: ${consumers.join('; ') || 'No consumers resolved. Confirm coverage before ruling out downstream impact.'}`,
    `Propose verification: ${checks.join('; ') || 'No related check was found. Identify the project’s existing test entry point or a gap in coverage.'}`,
    'Report the risk, evidence, and smallest next action. Source edits and test execution require separate approval.'
  ];
  if (report.partial) {
    lines.push('The project index has partial coverage. Resolve missing evidence before relying on an absence of results.');
  }
  return lines;
}

/** Fit the current slice into an interactive canvas while retaining exact file identities. */
export function projectGraphSlice(index: ProjectIndex, report: ProjectInvestigation, limit = 45) {
  const changed = new Set(report.changes.map(change => change.path));
  const hubs = [...index.incoming.entries()].sort(([left, a], [right, b]) => b.length - a.length || left.localeCompare(right)).map(([path]) => path);
  const focus = report.question ? report.findings : [...report.changes, ...report.impact, ...report.checks];
  const anchors = [...new Set(focus.map(item => item.path))].filter(path => index.sources.has(path)).slice(0, limit);
  const neighbors = anchors.flatMap(path => [...(index.outgoing.get(path) ?? []).map(edge => edge.target), ...(index.incoming.get(path) ?? []).map(edge => edge.source)]);
  const paths = [...new Set([...anchors, ...neighbors, ...hubs, ...[...index.sources.keys()].filter(path => !metadataPath.test(path))])].slice(0, limit);
  const visible = new Set(paths);
  const nodes = paths.map(path => ({
    name: path, direct: changed.has(path), via: (index.outgoing.get(path) ?? []).map(edge => edge.target).filter(target => visible.has(target))
  }));
  const edges = paths.flatMap(consumer => (index.outgoing.get(consumer) ?? []).filter(edge => visible.has(edge.target))
    .map(edge => ({ consumer, dependency: edge.target, status: edge.kind })));
  return { nodes, edges };
}

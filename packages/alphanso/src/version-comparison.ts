import type { ProjectFinding, ProjectIndex } from './project-intelligence.js';

/** One reported value from the question. No field is a destination to open. */
type Report = Readonly<{
  label: string;
  version: string
}>;

/** A timestamped observation from a scoped recording. It conveys no access or execution rights. */
export type VersionObservation = Readonly<{
  location: string;
  observedUtc: string;
  /** The index reader assigns local provenance. */
  origin?: {
    line: number;
    path: string
  };
  selectedCatalog?: 'production' | 'staging';
  source: 'listing' | 'page' | 'production' | 'publisher' | 'staging';
  staleResponse?: boolean;
  version: string
}>;

const releaseNumber = /\bv?(\d{1,8}\.\d{1,8}\.\d{1,8}(?:-[\w.-]+)?)\b/gi;
const sourceLabel = /(?<![\w./-])(?:https?:\/\/)?([\w-]+(?:\.[\w-]+)+(?:\/[\w./-]{1,160})?|[\w-]+)\s*=?\s*(?:is\s+)?(?:showing|shows|reports|lists|says|displays)\b\s*:?/gi;
const next = 'Check the page host, final redirect, response, cache and selected catalog for the same product and time.';

function valid(item: VersionObservation): boolean {
  return ['listing', 'page', 'production', 'publisher', 'staging'].includes(item.source) &&
    typeof item.location === 'string' && /^(?:https?:\/\/)?[\w.-]+(?:\/[\w./-]*)?$/.test(item.location) && item.location.length <= 160 &&
    typeof item.version === 'string' && /^\d{1,8}\.\d{1,8}\.\d{1,8}(?:-[\w.-]{1,40})?$/.test(item.version) &&
    typeof item.observedUtc === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(item.observedUtc) && Number.isFinite(Date.parse(item.observedUtc));
}

/** Compare reported and independently recorded values, without fetching, following or executing any input. */
export function compareVersions(question: string, observations: readonly VersionObservation[] = [], includeNext = true): string | undefined {
  const request = versionRequest(question);
  if (!request) {
    return;
  }
  const permitted = observations.slice(0, 640).filter(valid).sort((a, b) => Date.parse(b.observedUtc) - Date.parse(a.observedUtc));
  const fact = (source: VersionObservation['source']) => permitted.find(item => item.source === source);
  const listing = fact('listing');
  const production = fact('production');
  const staging = fact('staging');
  const page = fact('page');
  const publisher = fact('publisher');
  const [reportedListing, reported] = request.reports;
  const lines = ['You reported ' + request.reports.map(item => item.label + ' at ' + item.version).join(' and ') + '.',
  reportedListing.version === reported.version ? 'The reported versions agree.' : 'The versions differ.'];
  if (request.branch) {
    lines.push('A branch update on ' + request.branch.host + ' ' + request.branch.age + ' does not establish publication of a build.');
  }
  for (const item of [listing, production, staging, page, publisher]) {
    if (item) {
      lines.push('Recorded ' + item.source + ' ' + item.version + ' at ' + item.location + ' on ' + item.observedUtc + '.');
    }
  }
  if (listing && listing.version !== reportedListing.version) {
    lines.push('The reported listing differs from the recorded listing.');
  }
  if (page && page.version !== reported.version) {
    lines.push('The reported page differs from the recorded page.');
  }
  if (!listing || !production) {
    lines.push('Independent listing or production catalog evidence is missing.');
  }
  else if (listing.version === production.version) {
    lines.push('Listing and production catalog agree. The reported page ' + (reported.version === production.version ? 'agrees.' : 'differs.'));
  }
  else {
    lines.push('Listing and production catalog differ.');
  }
  if (staging?.version === reported.version) {
    lines.push('Staging matches the reported page. This alone does not identify its feed.');
  }
  const productionPage = page?.location.replace(/^https?:\/\//, '') === reported.label && !/(?:^|[.-])stag(?:e|ing)[.-]/i.test(reported.label);
  if (productionPage && page?.selectedCatalog === 'staging' && page.version === staging?.version && production && production.version !== page.version) {
    lines.push('The recorded production page selected the wrong feed. Verify the catalog selection in the page resolver.');
  }
  else if (productionPage && page?.staleResponse === true && page.selectedCatalog === 'production' && production && page.version !== production.version) {
    lines.push('The recorded page response is stale. Revalidate this response against production.');
  }
  else if (publisher && production && listing && publisher.version === production.version && listing.version !== publisher.version &&
    listing.version.localeCompare(publisher.version, 'en', { numeric: true }) < 0 &&
    Date.parse(listing.observedUtc) >= Date.parse(publisher.observedUtc)) {
    lines.push('The listing lags the recorded publication. Check publisher propagation for the recorded version.');
  }
  else if (includeNext) {
    lines.push(next);
  }
  return lines.join(' ');
}

/** Select only local JSON recordings bound to this page. A repository file cannot attest to a live service. */
export function recordedVersions(question: string, index: ProjectIndex): VersionObservation[] {
  const request = versionRequest(question);
  if (!request) {
    return [];
  }
  const records: VersionObservation[] = [];
  const paths = [...index.sources.keys()].filter(path => /(?:catalog|listing|release|version|download|publication).*\.json$/i.test(path)).sort().slice(0, 80);
  for (const path of paths) {
    const source = index.sources.get(path)!;
    if (source.bytes > 32_768 || !source.text.includes('"observedUtc"')) {
      continue;
    }
    try {
      const data = JSON.parse(source.text);
      if (data?.page !== request.reports[1].label || !Array.isArray(data.observations)) {
        continue;
      }
      for (const entry of data.observations.slice(0, 8)) {
        if (entry && typeof entry === 'object' && valid(entry)) {
          const at = source.text.indexOf(entry.observedUtc);
          records.push({
            source: entry.source, version: entry.version, location: entry.location, observedUtc: entry.observedUtc,
            selectedCatalog: entry.selectedCatalog === 'production' || entry.selectedCatalog === 'staging' ? entry.selectedCatalog : undefined,
            staleResponse: entry.staleResponse === true,
            origin: { path, line: source.text.slice(0, Math.max(0, at)).split('\n').length }
          });
        }
      }
    } catch {
      // A malformed or unrelated JSON file supplies no publication evidence.
    }
  }
  return records;
}


/** Rank bounded static evidence of provenance, including actual edges and script references. */
export function versionFindings(index: ProjectIndex, question: string): ProjectFinding[] | undefined {
  const request = versionRequest(question);
  if (!request) {
    return;
  }
  const labels = request.reports.map(item => item.label.toLowerCase());
  const versions = request.reports.map(item => item.version);
  const ranked = new Map<string, ProjectFinding & {
    score: number
  }>();
  const paths = [...index.sources.keys()].sort().slice(0, 5000);
  const identifiers = /\b(?:publish(?:er|ing)?|release[s]?|deploy|upload|catalog|feed|listing|registry|marketplace|downloads?|version)\b/i;
  for (const path of paths) {
    const explicit = question.includes(path) && (/[/.]/.test(path) || question.includes('@' + path));
    if (!explicit && /(?:^|\/)(?:vendor|dist|out|generated|notices|node_modules|coverage|third_party)\/|(?:license|changelog|\.lock|\.min\.js)(?:\.md)?$/i.test(path)) {
      continue;
    }
    const title = path.toLowerCase().replace(/[_-]/g, ' ');
    const text = index.sources.get(path)!.text.slice(0, 16_384);
    const low = text.toLowerCase();
    const named = labels.some(label => title.includes(label.replace(/[_-]/g, ' ')));
    const matches = labels.some(label => low.includes(label));
    const version = versions.some(value => text.includes(value));
    const workflow = /(?:workflows?\/|\.ya?ml$|pipeline)/.test(title) && /publish|deploy|upload/.test(title + ' ' + low);
    const resolver = /catalog|feed|downloads?|listing|registry|marketplace/.test(title) && /version|release|publish|resolve|fetch/.test(title + ' ' + low);
    const route = labels.some(label => label.includes('/') && low.includes(label.slice(label.indexOf('/'))));
    if (!explicit && !named && !matches && !version && !workflow && !resolver && !route && !identifiers.test(title)) {
      continue;
    }
    const score = 1000 * Number(explicit) + 55 * Number(workflow) + 35 * Number(named) + 30 * Number(resolver) +
      18 * Number(matches) + 18 * Number(version) + 16 * Number(route) + 12 * Number(identifiers.test(title)) +
      10 * Number(/\bversion\b/i.test(text)) + 8 * Number(/publish|release/.test(title));
    const line = text.split('\n').findIndex(value => identifiers.test(value) || labels.some(label => value.toLowerCase().includes(label)));
    const reason = explicit ? 'Named file' : workflow ? 'Publication workflow' : resolver ? 'Version source or resolver'
      : version ? 'Reported version' : route ? 'Reported route' : matches || named ? 'Reported source' : 'Release or version reference';
    ranked.set(path, { path, score, line: Math.max(1, line + 1), reason, excerpt: '' });
  }
  const order = () => [...ranked.values()].sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1));
  for (const file of order().filter(item => item.reason === 'Publication workflow').slice(0, 6)) {
    const text = index.sources.get(file.path)!.text.slice(0, 16_384);
    const targets = new Set((index.outgoing.get(file.path) ?? []).map(edge => edge.target));
    for (const token of text.match(/[\w./-]+\/[\w./-]+\.[\w]+/g)?.slice(0, 80) ?? []) {
      const relative = token.replace(/^\.\//, '');
      const nested = file.path.split(/(?:\.github\/)?workflows?\//)[0] + relative;
      targets.add(index.sources.has(nested) ? nested : relative);
    }
    for (const path of targets) {
      if (!index.sources.has(path) || /(?:^|\/)(?:notices|vendor|generated|dist|node_modules)\//i.test(path)) {
        continue;
      }
      const prior = ranked.get(path);
      ranked.set(path, { path, score: (prior?.score ?? 0) + 24, line: prior?.line ?? 1, reason: 'Referenced by ' + file.path, excerpt: '' });
    }
  }
  return order().slice(0, 20).map(({ score, ...finding }) => finding);
}

/** Read the two reporting clauses separately. Never normalize the message that will be sent. */
export function versionRequest(question: string) {
  const text = question.slice(0, 20_000);
  if (!/\d{1,8}\.\d{1,8}\.\d{1,8}/.test(text)) {
    return;
  }
  const labels = [...text.matchAll(sourceLabel)].slice(0, 12);
  const reports: Report[] = [];
  for (const [i, label] of labels.entries()) {
    const part = text.slice(label.index + label[0].length, labels[i + 1]?.index);
    const version = [...part.matchAll(releaseNumber)].find(match => !/^(?:\d{1,2}\.){2}\d{4}$/.test(match[1]))?.[1];
    if (version && label[1].length <= 160) {
      reports.push({ label: label[1], version });
    }
  }
  if (reports.length !== 2 || reports[0].label === reports[1].label) {
    return;
  }
  const repair = /\b(?:fix(?:ed|ing)?|repair(?:ed)?|correct the (?:problem|version|issue))\b/i.test(text);
  const branch = /(?:https?:\/\/)?([\w.-]+)\/[\w./-]{1,200}\/branches\b[^?\n]{0,60}\bupdated\s+(\d+\s+(?:minutes?|hours?|days?)\s+ago)/i.exec(text);
  const reading = (repair ? 'diagnose and fix' : 'compare') + (reports[0].version === reports[1].version ? ' the reported versions' : ' the reported version mismatch');
  return { branch: branch && { host: branch[1], age: branch[2] }, reading, repair, reports };
}

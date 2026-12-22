import { posix } from 'node:path';
import type { ProjectIndex, ProjectLocation } from './project-intelligence.js';
import { compareVersions, recordedVersions, versionFindings, versionRequest } from './version-comparison.js';

/** An observation or declaration with its provenance. A saved assertion never attests to a live deployment. */
export type ReleaseFact = Readonly<{
  environment?: string;
  kind: 'built' | 'configured' | 'published' | 'reported' | 'served';
  observedUtc?: string;
  origin?: ProjectLocation;
  source: string;
  version?: string
}>;

/** An unambiguous, static page binding. Never evaluated as JavaScript or used to grant a write. */
export type PageBinding = Readonly<{
  file: string;
  manifest: string;
  production: string;
  productionVersion: string;
  rendered: string;
  selected: string;
  selectedVersion: string;
  staging: string
}>;

/** The same saved-project answer for the guide, tool results and both views. */
export type ReleaseEvidence = Readonly<{
  binding?: PageBinding;
  comparison: string;
  facts: readonly ReleaseFact[];
  next: string;
  page: string;
  question: string;
  repair: boolean;
  repairable: boolean;
  siteMissing: boolean
}>;

const cache = new WeakMap<ProjectIndex, Map<string, ReleaseEvidence>>();
const number = /^\d{1,8}\.\d{1,8}\.\d{1,8}(?:-[\w.-]{1,40})?$/;
const versionOf = (value: unknown) => typeof value === 'string' && number.test(value) ? value : undefined;
const location = (path: string, text: string, part: string): ProjectLocation => ({
  path, line: text.slice(0, Math.max(0, text.indexOf(part))).split('\n').length
});

function json(index: ProjectIndex, path: string): Record<string, unknown> | undefined {
  const source = index.sources.get(path);
  if (!source || source.bytes > 65_536) {
    return;
  }
  try {
    const value: unknown = JSON.parse(source.text);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    // Invalid or incomplete files are not evidence.
  }
}

/** Resolve only references to files already in this index, including common src/lib aliases. */
function local(index: ProjectIndex, file: string, reference: string): string | undefined {
  const lib = /^(?:#|\$)lib\//.test(reference);
  if (!lib && !reference.startsWith('./') && !reference.startsWith('../')) {
    return;
  }
  const base = lib ? file.split(/(?:^|\/)src\//)[0] + '/src/lib/' : posix.dirname(file);
  const target = posix.join(base, lib ? reference.slice(5) : reference).replace(/^\//, '');
  if (target.startsWith('../')) {
    return;
  }
  return ['', '.ts', '.js', '.mjs', '.json'].map(suffix => target + suffix).find(path => index.sources.has(path));
}

/** Recognize only a literal default JSON import rendered directly by a single pure template. */
function pageBinding(index: ProjectIndex, file: string, page: string): PageBinding | undefined {
  const source = index.sources.get(file)!;
  if (source.bytes > 16_384 || !page.includes('/') || /(?:^|[.-])stag(?:e|ing)[.-]/i.test(page)) {
    return;
  }
  const match = /^\s*import\s+([a-zA-Z_$][\w$]*)\s+from\s+(['"])(\.\.?\/[\w./-]+\.json)\2\s+with\s*\{\s*type\s*:\s*(['"])json\4\s*\}\s*;\s*export\s+function\s+\w+\s*\(\s*\)\s*\{\s*return\s+\x60\s*<([a-z][a-z0-9-]*)>\s*\$\{\1\.version\}\s*<\/\5>\s*\x60\s*;?\s*\}\s*$/.exec(source.text);
  if (!match || !/^(?:p|span|output|strong|div|h[1-6])$/.test(match[5])) {
    return;
  }
  const selected = local(index, file, match[3]);
  if (!selected || !/\/?(?:staging|production)\.json$/.test(selected)) {
    return;
  }
  const production = posix.join(posix.dirname(selected), 'production.json');
  const staging = posix.join(posix.dirname(selected), 'staging.json');
  if (selected !== staging && selected !== production) {
    return;
  }
  const prod = json(index, production);
  const stage = json(index, staging);
  const productionVersion = versionOf(prod?.version);
  const stagingVersion = versionOf(stage?.version);
  if (!prod || prod.environment !== 'production' || stage?.environment !== 'staging' ||
    !productionVersion || !stagingVersion || typeof prod.product !== 'string' || !prod.product || stage.product !== prod.product) {
    return;
  }
  let folder = posix.dirname(file);
  for (let depth = 0; depth < 10; depth++) {
    const manifest = posix.join(folder, 'package.json');
    const project = json(index, manifest);
    if (project) {
      if (project.homepage !== 'https://' + page.split('/')[0] || project.name !== prod.product) {
        return;
      }
      const selectedVersion = selected === staging ? stagingVersion : productionVersion;
      const rendered = source.text.split('\x60')[1].replace('${' + match[1] + '.version}', selectedVersion);
      return { file, manifest, production, productionVersion, rendered, selected, selectedVersion, staging };
    }
    if (folder === '.') {
      break;
    }
    folder = posix.dirname(folder);
  }
}

/** Collect bounded declarations and references once per immutable index and question. No disk, network or executable input. */
export function releaseEvidence(index: ProjectIndex, question: string): ReleaseEvidence | undefined {
  const request = versionRequest(question);
  if (!request) {
    return;
  }
  const entries = cache.get(index) ?? new Map<string, ReleaseEvidence>();
  const prior = entries.get(question);
  if (prior) {
    return prior;
  }
  const [listing, reported] = request.reports;
  const page = reported.label;
  const records = recordedVersions(question, index);
  const paths = [...index.sources.keys()].sort().slice(0, 5000).filter(path =>
    !/(?:^|\/)(?:fixtures?|tests?|node_modules|notices|dist|vendor|generated)\//i.test(path));
  const facts: ReleaseFact[] = request.reports.map(item => ({ kind: 'reported', source: item.label, version: item.version }));
  const route = page.split('/').slice(1).join('/').replace(/\/$/, '');
  const pages = route ? paths.filter(path =>
    (path.includes('/' + route + '/') || path.startsWith(route + '/') || path.includes('/' + route + '.')) &&
    /(?:^|\/)(?:pages|routes|app)\//.test(path) && /\.(?:svelte|tsx?|jsx?|mjs|vue|astro|html)$/.test(path)) : [];
  const candidates = pages.filter(path => /(?:^|\/)(?:\+?page|index|route)\./.test(path) || path.includes('/' + route + '.'));
  const binding = candidates.length === 1 ? pageBinding(index, candidates[0], page) : undefined;
  for (const path of candidates.slice(0, 2)) {
    const source = index.sources.get(path)!.text.slice(0, 16_384);
    const refs = [...source.matchAll(/\bfrom\s+['"]([^'"\n]{1,240})['"]/g)].slice(0, 32);
    const targets = refs.map(match => local(index, path, match[1])).filter((item): item is string =>
      Boolean(item && /feed|catalog|downloads?|releases?|staging|production/i.test(item)));
    const target = targets.find(item => /downloads?|feed|catalog|\.json$/.test(posix.basename(item))) ?? targets[0];
    facts.push({ source: 'Page source', kind: 'configured', origin: location(path, source, target ? posix.basename(target).split('.')[0] : 'fetch(') });
    if (target) {
      const text = index.sources.get(target)!.text.slice(0, 16_384);
      facts.push({
        source: 'Page data source', kind: 'configured', origin: location(target, text, binding ? '"version"' :
          text.match(/['"][\w./-]*\/(?:downloads?|catalog|releases?)\b/)?.[0] ?? 'fetch('),
        ...(binding ? { environment: binding.selected === binding.staging ? 'staging' : 'production', version: binding.selectedVersion } : {})
      });
    }
  }
  if (binding && binding.selected !== binding.production) {
    facts.push({
      source: 'Production catalog', kind: 'configured', environment: 'production', version: binding.productionVersion,
      origin: location(binding.production, index.sources.get(binding.production)!.text, '"version"')
    });
  }
  const matches = versionFindings(index, question) ?? [];
  const workflow = matches.find(item => /(?:^|\/)workflows\/.*\.ya?ml$/i.test(item.path) &&
    /publish|deploy/i.test(item.path + ' ' + index.sources.get(item.path)!.text.slice(0, 16_384)));
  const script = workflow && index.sources.get(workflow.path)!.text.slice(0, 16_384);
  if (workflow && script) {
    facts.push({ source: 'Publication workflow', kind: 'configured', origin: location(workflow.path, script, script.match(/^.*?\bpublish\s+--.*$/im)?.[0] ?? script.match(/(?:vsce\s+publish|publish |--extension-dir)/)?.[0] ?? 'publish') });
    const gate = matches.find(item => /(?:await|verify|check|gate)/i.test(item.path) && script.includes(item.path));
    if (gate) {
      facts.push({ source: 'Publication check', kind: 'configured', origin: { path: gate.path, line: gate.line } });
    }
  }
  const dir = script?.match(/(?:--extension-dir\s+|extension-dir:\s*)([\w./-]+)/)?.[1];
  const manifest = dir ? posix.join(dir, 'package.json') : binding?.manifest ?? 'package.json';
  const project = json(index, manifest);
  const configured = versionOf(project?.version);
  if (configured) {
    facts.push({
      source: 'Manifest', kind: 'configured', version: configured,
      origin: location(manifest, index.sources.get(manifest)!.text, '"version"')
    });
  }
  const id = project?.publisher && project.name ? project.publisher + '.' + project.name : project?.name;
  for (const path of paths.filter(name => /(?:release|publish|build|catalog).*\.json$/i.test(name)).slice(0, 80)) {
    if (facts.length >= 10) {
      break;
    }
    const data = json(index, path);
    if (!data || typeof id !== 'string' || (data.extension ?? data.product) !== id || !versionOf(data.version)) {
      continue;
    }
    const published = typeof data.publishedAt === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(data.publishedAt) && Number.isFinite(Date.parse(data.publishedAt));
    if (!published && !(typeof data.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(data.sha256) && Number.isSafeInteger(data.bytes) && Number(data.bytes) > 0)) {
      continue;
    }
    facts.push({
      source: 'Saved receipt', kind: published ? 'published' : 'built', version: versionOf(data.version),
      observedUtc: published ? String(data.publishedAt) : undefined, origin: location(path, index.sources.get(path)!.text, '"version"')
    });
  }
  for (const item of records.sort((left, right) => Date.parse(right.observedUtc) - Date.parse(left.observedUtc)).slice(0, 5)) {
    facts.push({
      kind: item.source === 'publisher' ? 'published' : 'served', source: 'Recording of ' + item.source,
      environment: item.source === 'page' ? item.selectedCatalog : item.source, version: item.version, observedUtc: item.observedUtc, origin: item.origin
    });
  }
  const siteMissing = candidates.length === 0;
  const summary = compareVersions(question, records, false)!;
  const wrong = binding && binding.selected === binding.staging && binding.selectedVersion !== binding.productionVersion;
  const repairable = Boolean(wrong && request.repair && binding.selectedVersion === reported.version && binding.productionVersion === listing.version &&
    !records.some(item => item.source === 'page' && (item.staleResponse || item.selectedCatalog === 'production') ||
      item.source === 'production' && item.version !== binding.productionVersion));
  const comparison = summary +
    (binding ? ' The local page imports the ' + (binding.selected === binding.production ? 'production' : 'staging') +
      ' catalog and renders ' + binding.selectedVersion + '. Production declares ' + binding.productionVersion + '.'
      : siteMissing ? ' The website for ' + page + ' was not found in this index.' : '') +
    (!binding && !records.some(item => item.source === 'page' && item.location.replace(/^https?:\/\//, '') === page && item.selectedCatalog) ?
      ' Which release source the page actually used is still unknown.' : '');
  const next = repairable ? 'Switch only the local page import to the production catalog and verify the rendered version.'
    : wrong ? 'Check the local feed selection against the production catalog, then verify the rendered version.'
      : binding ? 'Compare the deployed response with the local render before changing the resolver.'
        : summary.includes('lags the recorded') ? 'Check publication and listing timestamps for ' + listing.label + '.'
          : summary.includes('response is stale') ? 'Revalidate the rendered page and its cache against the production response.'
            : summary.includes('wrong feed') ? 'Inspect the production page resolver before changing its feed.'
              : siteMissing ? 'Request the page source or a production release receipt for ' + page + ' before proposing a change.'
                : 'Check the page host, final redirect, response, cache and selected catalog for ' + page + '.';
  const evidence = {
    comparison, facts, binding, repairable, siteMissing, next, page, repair: request.repair,
    question: 'Which release source supplied ' + page + ' when it showed ' + reported.version + '?'
  };
  if (entries.size >= 8) {
    entries.delete(entries.keys().next().value!);
  }
  entries.set(question, evidence);
  cache.set(index, entries);
  return evidence;
}

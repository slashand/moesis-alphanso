import { packageManifests } from './package-manifests.js';
import { projectTestPath } from './project-intelligence.js';
import type { ProjectIndex } from './project-intelligence.js';

/** One address that a project answers, as its source or its OpenAPI document declares it. */
export type ServiceRoute = Readonly<{
  path: string;
  line?: number;
  verb: string;
  url: string;
  /** Names of the JSON response with status 200, when an OpenAPI document states them in place. */
  fields?: readonly string[]
}>;

export type ServiceCall = Readonly<{
  path: string;
  line: number;
  verb: string;
  url: string
}>;

/** A package by its name in one ecosystem, such as `npm`. */
type PackageName = Readonly<{
  ecosystem: string;
  path: string;
  name: string
}>;

/** What one project offers to others and asks of them, as far as literal names in its saved files show. */
export type ServiceContracts = Readonly<{
  routes: readonly ServiceRoute[];
  calls: readonly ServiceCall[];
  provides: readonly PackageName[];
  requires: readonly PackageName[]
}>;

export type ContractChange = Readonly<{
  kind: 'field-removed' | 'route-removed';
  route: string;
  path: string;
  field?: string
}>;

/** One project relies on another: by the name of a package, or by an address that exactly one other project answers. */
export type ContractLink = Readonly<{
  consumer: string;
  provider: string;
  contract: string;
  kind: 'package' | 'route';
  path: string;
  line?: number
}>;

type Operation = {
  responses?: Record<string, {
    content?: Record<string, {
      schema?: {
        properties?: Record<string, unknown>
      }
    }>
  }>
};

const maximumLinks = 500;
const maximumLine = 5000;
const code = /\.(?:[jt]sx?|[cm][jt]s|svelte|vue|py|rb)$/i;
const openApi = /^(?=[^/]*\.json$)[^/]*(?:openapi|swagger)/i;
const verbs = new Set(['delete', 'get', 'patch', 'post', 'put']);
const answered = /\b(?:api|app|fastify|router|routes|server)\.(get|put|post|patch|delete)\s*(?:<[^(]*>)?\(\s*['"`](\/[^'"`]*)['"`]/gi;
const asked = /\b(?:axios|client|http|ky|request)\.(get|put|post|patch|delete)\s*(?:<[^(]*>)?\(\s*['"`](\/[^'"`]*)['"`]/gi;
const fetched = /\bfetch\s*\(\s*['"`](\/[^'"`]*)['"`]\s*(,\s*\{[^}]*)?/g;

/** `:id`, `{id}`, `[id]` and `${id}` name the same thing: a part of the address that varies. */
function addressOf(url: string): string {
  const path = url.split(/[?#]/)[0].replace(/\$\{[^}]*\}|\{[^}]*\}|\[[^\]]*\]|:[\w-]+/g, '{}');
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
}

function documented(path: string, text: string): ServiceRoute[] {
  try {
    const { paths } = JSON.parse(text) as {
      paths?: Record<string, Record<string, Operation>>
    };
    return Object.entries(paths ?? {}).flatMap(([url, operations]) => Object.entries(operations ?? {}).filter(([verb]) => verbs.has(verb.toLowerCase())).map(([verb, operation]) => {
      const schema = operation?.responses?.['200']?.content?.['application/json']?.schema;
      return { path, verb: verb.toUpperCase(), url: addressOf(url), ...(schema?.properties ? { fields: Object.keys(schema.properties).sort() } : {}) };
    }));
  } catch {
    return [];
  }
}

const nameOf = ({ url, verb }: Pick<ServiceRoute, 'url' | 'verb'>): string => `${verb} ${url}`;

/** Reads the contracts of one project. An address put together at run time, a proxy and generated code do not appear. */
export function serviceContracts(index: ProjectIndex): ServiceContracts {
  const routes: ServiceRoute[] = [];
  const calls: ServiceCall[] = [];
  for (const { path, text } of index.sources.values()) {
    if (openApi.test(path.slice(path.lastIndexOf('/') + 1)))
      routes.push(...documented(path, text));
    if (!code.test(path) || projectTestPath(path))
      continue;
    for (const [position, whole] of text.split('\n').entries()) {
      const line = whole.slice(0, maximumLine);
      const at = { path, line: position + 1 };
      for (const [, verb, url] of line.matchAll(answered))
        routes.push({ ...at, verb: verb.toUpperCase(), url: addressOf(url) });
      for (const [, verb, url] of line.matchAll(asked))
        calls.push({ ...at, verb: verb.toUpperCase(), url: addressOf(url) });
      for (const [, url, options] of line.matchAll(fetched))
        calls.push({ ...at, verb: (/\bmethod:\s*['"`](\w+)['"`]/.exec(options ?? '')?.[1] ?? 'GET').toUpperCase(), url: addressOf(url) });
    }
  }
  const manifests = packageManifests(index);
  return {
    routes, calls, provides: manifests.flatMap(({ ecosystem, name, path }) => name ? [{ ecosystem, name, path }] : []),
    requires: manifests.flatMap(({ dependencies, ecosystem, path }) => Object.keys(dependencies).map(name => ({ ecosystem, name, path })))
  };
}

/** What a later state of a project no longer offers. An address that only moved to another file is not a change. */
export function contractChanges(before: ServiceContracts, after: ServiceContracts): ContractChange[] {
  const gone = new Set<string>();
  return before.routes.flatMap((route): ContractChange[] => {
    const name = nameOf(route);
    const now = after.routes.filter(item => nameOf(item) === name);
    if (!now.length) {
      const repeated = gone.has(name);
      gone.add(name);
      return repeated ? [] : [{ kind: 'route-removed', route: name, path: route.path }];
    }
    const described = now.find(item => item.fields);
    return described ? (route.fields ?? []).filter(field => !described.fields!.includes(field)).map(field => ({ kind: 'field-removed' as const, route: name, path: described.path, field })) : [];
  });
}

/** Which projects rely on which. A name that several projects offer links none of them. */
export function contractLinks(projects: readonly {
  id: string;
  contracts: ServiceContracts
}[]): ContractLink[] {
  const links = new Map<string, ContractLink>();
  for (const { contracts, id } of projects) {
    const others = projects.filter(item => item.id !== id);
    const own = new Set(contracts.routes.map(nameOf));
    const only = (offers: (item: ServiceContracts) => boolean) => {
      const found = others.filter(item => offers(item.contracts));
      return found.length === 1 ? found[0].id : undefined;
    };
    const add = (provider: string | undefined, link: Omit<ContractLink, 'consumer' | 'provider'>) => {
      const key = `${id} ${provider} ${link.contract}`;
      if (provider && !links.has(key) && links.size < maximumLinks)
        links.set(key, { consumer: id, provider, ...link });
    };
    for (const { ecosystem, name, path } of contracts.requires)
      add(only(item => item.provides.some(offer => offer.name === name && offer.ecosystem === ecosystem)), { contract: name, kind: 'package', path });
    for (const call of contracts.calls) {
      const name = nameOf(call);
      // A call that the project answers itself asks nothing of another one.
      if (!own.has(name))
        add(only(item => item.routes.some(route => nameOf(route) === name)), { contract: name, kind: 'route', path: call.path, line: call.line });
    }
  }
  return [...links.values()];
}

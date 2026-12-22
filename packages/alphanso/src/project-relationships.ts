import { posix } from 'node:path';

const script = /\.(?:[cm]?[jt]sx?|svelte|vue|astro|html?)$/i;
const markup = /\.(?:html?|svelte|vue|astro)$/i;
const style = /\.(?:css|scss|sass|less)$/i;
const suffixes = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs', '.svelte', '.vue', '.py', '.rs', '.h', '.hpp', '.sh', '.css', '.scss', '.json'];
const scripts = /\b(?:import|export)\s+(?:[^;'"]+?\s+from\s+)?['"]([^'"]+)['"]|\b(?:require|import)\s*\(\s*['"]([^'"]+)['"]/g;
// The closing line of a multi-line import or export list: `} from './module.js'`. Only module statements have this form.
const scriptContinuation = /^\s*\}\s*from\s*['"]([^'"]+)['"]/;
// A script, style sheet or frame a page loads, a style sheet another one imports, and a file a module addresses beside itself.
const markupAddress = /<(?:script|link|iframe)\b[^>]*?\s(?:src|href)\s*=\s*["']([^"'#?]+)/gi;
const styleAddress = /@(?:import|use|forward)\s+(?:url\(\s*)?["']?([^"')\s;]+)/g;
const moduleAddress = /\bnew\s+URL\s*\(\s*['"]([^'"#?]+)['"]\s*,\s*import\.meta\.url/g;
const cInclude = /^\s*#\s*include\s*"([^"]+)"/;
const shellSource = /^\s*(?:source|\.)\s+["']?([.\w\/-]+)["']?/;
const rustModule = /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;/;
const pythonImport = /^\s*(?:from\s+([.\w]+)\s+import\b|import\s+([\w.]+))/;
const names = /^\s*(?:(?:async|export|pub|public|internal|static|abstract|default|declare|const)\s+)*(?:class|interface|struct|enum|function|def|fn|type|trait|func)\s+([a-zA-Z_$][\w$]*)/;
const exportedValue = /^export\s+(?:declare\s+)?(?:const|let|var)\s+(?!enum\b)([a-zA-Z_$][\w$]*)/;

/** Relationship kinds. `emitted` maps a build-output reference to source by the src to dist/out layout and is inferred, not resolved. */
export type ProjectRelationshipKind = 'emitted' | 'import' | 'include' | 'module' | 'package' | 'reference' | 'source';

export type ProjectRelationship = { source: string; target: string; line: number; kind: ProjectRelationshipKind };

/** Workspace package names declared by package.json files, mapped to their directories. */
export type ProjectPackages = ReadonlyMap<string, string>;

/** How each relationship kind was established, shown with every displayed edge. */
export const projectRelationshipCoverage: Readonly<Record<ProjectRelationshipKind, string>> = {
  emitted: 'Inferred: a reference into dist/ or out/ mapped to the matching src/ file by build layout',
  import: 'Resolved: a static relative import, export or require specifier that names a saved file',
  include: 'Resolved: a quoted C/C++ include that names a saved file',
  module: 'Resolved: a Rust module declaration that names a saved file',
  package: 'Resolved: a workspace package specifier matched to a package.json name and its source entry',
  reference: 'Resolved: an address in a page, style sheet or module that names a saved file',
  source: 'Resolved: a shell source statement that names a saved file'
};

function candidates(base: string): string[] {
  return [base, ...suffixes.map(suffix => base + suffix), ...suffixes.map(suffix => posix.join(base, 'index' + suffix)),
    posix.join(base, '__init__.py'), posix.join(base, 'mod.rs')];
}

function resolveEmitted(base: string, paths: ReadonlySet<string>) {
  const source = base.replace(/(^|\/)(?:dist|out)\//, '$1src/');
  if (source === base)
    return undefined;
  return candidates(source.replace(/\.(?:[mc]?js|jsx|d\.ts)$/, '')).find(path => paths.has(path) && !path.endsWith('.json'));
}

function resolvePackage(specifier: string, paths: ReadonlySet<string>, packages: ProjectPackages) {
  let name = '';
  for (const candidate of packages.keys())
    if ((specifier === candidate || specifier.startsWith(candidate + '/')) && candidate.length > name.length)
      name = candidate;
  if (!name)
    return undefined;
  const directory = packages.get(name)!;
  const subpath = specifier.slice(name.length + 1);
  const entry = subpath ? [posix.join(directory, 'src', subpath), posix.join(directory, subpath)] : [posix.join(directory, 'src', 'index'), posix.join(directory, 'index')];
  const found = entry.flatMap(candidates).find(path => paths.has(path) && !path.endsWith('.json'));
  return found ?? posix.join(directory, 'package.json');
}

function resolveScript(folder: string, specifier: string, paths: ReadonlySet<string>, packages: ProjectPackages): { target?: string; kind: ProjectRelationshipKind } {
  if (!specifier.startsWith('./') && !specifier.startsWith('../'))
    return { target: resolvePackage(specifier, paths, packages), kind: 'package' };
  const base = posix.join(folder, specifier);
  const explicit = /\.(?:[mc]?js|jsx)$/.test(base);
  const translated = explicit ? base.replace(/\.(?:[mc]?js|jsx)$/, '') : base;
  const target = [base, ...candidates(translated)].find(path => paths.has(path));
  return target ? { target, kind: 'import' } : { target: resolveEmitted(base, paths), kind: 'emitted' };
}

/** A file named by its address beside `folder`. An address with a scheme, a host or a site root says nothing about a saved file. */
function resolveAddress(folder: string, address: string, paths: ReadonlySet<string>): { target?: string; kind: ProjectRelationshipKind } {
  if (/^(?:[a-z][\w+.-]*:|\/)/i.test(address))
    return { kind: 'reference' };
  const base = posix.join(folder, address);
  const partial = posix.join(posix.dirname(base), '_' + posix.basename(base));
  const target = [base, ...['.scss', '.sass', '.less', '.css'].flatMap(suffix => [base + suffix, partial + suffix])].find(path => paths.has(path));
  return target ? { target, kind: 'reference' } : { target: resolveEmitted(base, paths), kind: 'emitted' };
}

function resolvePython(folder: string, specifier: string, paths: ReadonlySet<string>) {
  const dots = /^\.+/.exec(specifier)?.[0].length ?? 0;
  const module = specifier.slice(dots).replace(/\./g, '/');
  const base = dots ? posix.join(folder, '../'.repeat(dots - 1), module) : module;
  const found = [...new Set([...candidates(base), ...(!dots ? candidates(posix.join(folder, module)) : [])]
    .filter(path => path.endsWith('.py') && paths.has(path)))];
  return found.length === 1 ? found[0] : undefined;
}

/** Conservative source-line recognizers. Edges identify resolved local references, with editor tooling available for semantic enrichment. */
export function projectLineFacts(path: string, text: string, line: number, paths: ReadonlySet<string>, packages: ProjectPackages = new Map()) {
  const folder = posix.dirname(path);
  const edges: ProjectRelationship[] = [];
  function edge(target: string | undefined, kind: ProjectRelationshipKind) {
    if (target && target !== path && paths.has(target))
      edges.push({ source: path, target, line, kind });
  }
  const commented = /^\s*(?:\/\/|\/\*|\*|<!--)/.test(text);
  const addresses = commented ? [] : [markup.test(path) && markupAddress, style.test(path) && styleAddress];
  for (const pattern of addresses)
    for (const match of pattern ? text.matchAll(pattern) : []) {
      const resolved = resolveAddress(folder, match[1]!, paths);
      edge(resolved.target, resolved.kind);
    }
  if (script.test(path) && !commented) {
    for (const match of text.matchAll(moduleAddress)) {
      const resolved = resolveScript(folder, match[1]!, paths, new Map());
      edge(resolved.target, resolved.kind === 'import' ? 'reference' : resolved.kind);
    }
    for (const match of text.matchAll(scripts)) {
      const resolved = resolveScript(folder, match[1] ?? match[2], paths, packages);
      edge(resolved.target, resolved.kind);
    }
    const continued = scriptContinuation.exec(text)?.[1];
    if (continued) {
      const resolved = resolveScript(folder, continued, paths, packages);
      edge(resolved.target, resolved.kind);
    }
  } else if (/\.py$/i.test(path)) {
    const match = pythonImport.exec(text);
    if (match)
      edge(resolvePython(folder, match[1] ?? match[2], paths), 'import');
  } else if (/\.(?:[ch]|cpp|hpp|cc|hh|cxx|hxx|m|mm)$/i.test(path)) {
    const include = cInclude.exec(text)?.[1];
    if (include)
      edge(posix.join(folder, include), 'include');
  } else if (/\.rs$/i.test(path)) {
    const module = rustModule.exec(text)?.[1];
    if (module) {
      const parent = /(?:^|\/)(?:main|lib|mod)\.rs$/.test(path) ? folder : path.slice(0, -3);
      edge(candidates(posix.join(parent, module)).find(candidate => paths.has(candidate) && candidate.endsWith('.rs')), 'module');
    }
  } else if (/(?:\.sh|\.bash|\.zsh)$/i.test(path)) {
    const source = shellSource.exec(text)?.[1];
    if (source?.startsWith('./'))
      edge(posix.normalize(source), 'source');
  }
  return { edges, symbol: (names.exec(text) ?? exportedValue.exec(text))?.[1] };
}

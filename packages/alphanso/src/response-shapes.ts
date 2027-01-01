import type { ProjectIndex, ProjectSource } from './project-intelligence.js';
import { projectTestPath } from './project-intelligence.js';

/** Where a structure comes from when no type declares it: the result of an exported function or the answer of an endpoint. */
export type ShapeOrigin = 'result' | 'response';

/** A structure that a file declares, such as the response of an endpoint, with its members. */
export type DeclaredShape = Readonly<{
  name: string;
  /** Absent for a declared type. */
  origin?: ShapeOrigin;
  line: number;
  members: ReadonlyMap<string, string>
}>;

/** How a declared structure, or an exported name, differs from the saved project before. */
export type ShapeChange = Readonly<{
  path: string;
  name: string;
  origin?: ShapeOrigin;
  line?: number;
  /** The whole declaration or export is gone. */
  gone?: true;
  removed: readonly string[];
  added: readonly string[];
  /** Members that stayed, which tell a reader of this structure from a reader of another one. */
  kept: readonly string[];
  altered: readonly Readonly<{
    member: string;
    before: string;
    after: string
  }>[]
}>;

/** A saved line that still uses something that a structure no longer has. */
export type StaleUse = Readonly<{
  path: string;
  line: number;
  text: string;
  shape: string;
  origin?: ShapeOrigin;
  member: string;
  /** `import`: the file reaches the changed file. `name`: nothing else in the project declares this member. */
  basis: 'import' | 'name';
  test: boolean
}>;

const maximumChanges = 200;
const maximumUses = 60;
const importSteps = 4;
const scriptFile = /\.(?:[cm]?tsx?|svelte|vue|astro)$/i;
const codeFile = /\.(?:[cm]?[jt]sx?|svelte|vue|astro|html?|rs|go|py|swift|kt|dart|cs|java|graphql|gql)$/i;
/** Member names that many structures share. A match by name alone says nothing about them. */
const commonMembers = new Set('id name type value data items list key label text title code state status error message count index path url size kind result results user users date time version options config default length body headers params query page limit total description content children parent source target start end'.split(' '));

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const lineAt = (text: string, offset: number) => text.slice(0, offset).split('\n').length;

/** Strings and regular expressions come first, so that a quote, a comment mark or a brace inside them opens nothing. */
const literals = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|(?<=[=(,:!&|?{};[\n]\s*|\breturn\s+)\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*|\/\*[\s\S]*?\*\/|\/\/[^\n]*|`(?:\\.|[^`\\])*`/g;
const blanks = new WeakMap<ProjectSource, string>();

/** Text with comments, templates and regular expressions blanked, so braces and names in them are not read. Offsets stay. */
function plain(text: string): string {
  return text.replace(literals, part => /^['"]/.test(part) ? part : part.replace(/[^\n]/g, ' '));
}

function plainSource(source: ProjectSource): string {
  const text = blanks.get(source) ?? plain(source.text);
  blanks.set(source, text);
  return text;
}

/** The end of a block that opens at `start`, or nothing when it does not close. */
function blockEnd(text: string, start: number): number | undefined {
  let depth = 0;
  for (let position = start; position < text.length && position - start < 60_000; position++) {
    if (text[position] === '{')
      depth++;
    else if (text[position] === '}' && --depth === 0)
      return position;
  }
  return undefined;
}

/** The parts of a block at its own depth, split where a member ends. */
function membersOf(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let part = '';
  for (const character of body) {
    if ('{([<'.includes(character))
      depth++;
    else if ('})]'.includes(character) || character === '>' && !part.endsWith('='))
      depth = Math.max(0, depth - 1);
    if (!depth && (character === ';' || character === ',' || character === '\n' && !/(?:[:=|&]|=>)\s*$/.test(part) && part.includes(':'))) {
      parts.push(part);
      part = '';
    } else
      part += character;
  }
  return [...parts, part].map(item => item.trim()).filter(Boolean);
}

const normalized = (text: string) => text.replace(/\s+/g, ' ').replace(/[;,]$/, '').trim().slice(0, 200);

function bracedShapes(text: string, heading: RegExp, member: (part: string) => [string, string] | undefined): DeclaredShape[] {
  const shapes: DeclaredShape[] = [];
  for (const match of text.matchAll(heading)) {
    const open = match.index + match[0].length - 1;
    const end = blockEnd(text, open);
    if (end === undefined)
      continue;
    const entries = membersOf(text.slice(open + 1, end)).flatMap(part => {
      const found = member(part);
      return found ? [found] : [];
    });
    shapes.push({ name: match.slice(1).find(Boolean) ?? '', line: lineAt(text, match.index + (/^\s*/.exec(match[0])?.[0].length ?? 0)), members: new Map(entries) });
  }
  return shapes;
}

const typedMember = (part: string): [string, string] | undefined => {
  const match = /^(?:(?:readonly|pub(?:\([^)]*\))?|public)\s+)*["']?([\w$-]+)["']?(\?)?\s*(:|\()([\s\S]*)$/.exec(part);
  return match ? [match[1], normalized((match[2] ?? '') + (match[3] === '(' ? '(' : '') + match[4])] : undefined;
};
const goMember = (part: string): [string, string] | undefined => {
  const match = /^([A-Z]\w*)\s+(\S+)(?:\s+`[^`]*json:"([^",]+))?/.exec(part);
  return match ? [match[3] ?? match[1], match[2]] : undefined;
};

/** The structures of a file that was read already. A source never changes, so they are read once. */
const known = new WeakMap<ProjectSource, DeclaredShape[]>();

/**
 * The structures that one file declares: interfaces, object types and schemas in TypeScript, structs in Rust and Go, types
 * in GraphQL and annotated classes in Python. It is read from the text, so a computed or inherited member is not seen.
 */
export function declaredShapes(source: ProjectSource): DeclaredShape[] {
  const shapes = known.get(source) ?? readShapes(source);
  known.set(source, shapes);
  return shapes;
}

function readShapes({ path, text }: ProjectSource): DeclaredShape[] {
  if (scriptFile.test(path))
    return bracedShapes(plain(text), /^[ \t]*(?:export\s+)?(?:declare\s+)?(?:interface\s+([\w$]+)[^{};=]*|type\s+([\w$]+)(?:<[^=]*>)?\s*=\s*(?:Readonly<\s*)?|(?:const|let)\s+([\w$]+)[^=\n]*=\s*(?:[\w$]+\.)?(?:strictObject|object)\(\s*)\{/gm, typedMember);
  if (/\.rs$/i.test(path))
    return bracedShapes(plain(text), /^[ \t]*(?:pub(?:\([^)]*\))?\s+)?struct\s+(\w+)(?:<[^>{]*>)?[^{;(]*\{/gm, part => typedMember(part.replace(/#\[[^\]]*\]\s*/g, '')));
  if (/\.go$/i.test(path)) {
    const bare = text.replace(/\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*/g, part => part.replace(/[^\n]/g, ' '));
    return [...bare.matchAll(/^type\s+(\w+)\s+struct\s*\{/gm)].flatMap(match => {
      const end = blockEnd(bare, match.index + match[0].length - 1);
      return end === undefined ? [] : [{
        name: match[1], line: lineAt(bare, match.index), members: new Map(bare.slice(match.index + match[0].length, end).split('\n').flatMap(part => {
          const found = goMember(part.trim());
          return found ? [found] : [];
        }))
      }];
    });
  }
  if (/\.(?:graphql|gql)$/i.test(path))
    return bracedShapes(text.replace(/#[^\n]*/g, part => ' '.repeat(part.length)), /^[ \t]*(?:extend\s+)?(?:type|input|interface)\s+(\w+)[^{}]*\{/gm, typedMember);
  if (/\.py$/i.test(path)) {
    const shapes: DeclaredShape[] = [];
    let current: {
      indent: number;
      members: Map<string, string>
    } | undefined;
    for (const [position, value] of text.split('\n').entries()) {
      const heading = /^(\s*)class\s+(\w+)/.exec(value);
      if (heading) {
        current = { indent: heading[1].length, members: new Map() };
        shapes.push({ name: heading[2], line: position + 1, members: current.members });
        continue;
      }
      const field = /^(\s+)(\w+)\s*:\s*([^=#]+)/.exec(value);
      if (current && field && field[1].length === current.indent + 4)
        current.members.set(field[2], normalized(field[3]));
      else if (value.trim() && current && value.length - value.trimStart().length <= current.indent)
        current = undefined;
    }
    return shapes.filter(shape => shape.members.size);
  }
  return [];
}

const exportedFunction = /^[ \t]*(?:export\s+(?:default\s+)?(?:async\s+)?function\s+([\w$]+)\s*|(?:export\s+(?:const|let)\s+|(?:module\.)?exports\.)([\w$]+)\s*=\s*(?:async\s+)?(?:function\b[^(\n]*)?)(?=\()/gm;
const endpoint = /\.(get|post|put|patch|delete)\s*\(\s*(['"])(\/(?:(?!\2)[^\\\n])*)\2/g;
const literalShapes = new WeakMap<ProjectSource, DeclaredShape[]>();

/** The end of a parenthesis that opens at `start`. */
function argumentsEnd(text: string, start: number): number | undefined {
  let depth = 0;
  for (let position = start; position < text.length && position - start < 20_000; position++) {
    if ('({['.includes(text[position]))
      depth++;
    else if (')}]'.includes(text[position]) && --depth === 0)
      return position;
  }
  return undefined;
}

/** The names that an object literal writes, or nothing when a spread or a computed name hides some of them. */
function literalMembers(text: string, open: number): string[] | undefined {
  const end = blockEnd(text, open);
  if (end === undefined)
    return undefined;
  const parts: string[] = [];
  let depth = 0;
  let part = '';
  for (const character of text.slice(open + 1, end)) {
    if ('{(['.includes(character))
      depth++;
    else if ('})]'.includes(character))
      depth--;
    if (character === ',' && !depth) {
      parts.push(part);
      part = '';
    } else
      part += character;
  }
  const names = [...parts, part].map(item => item.trim()).filter(Boolean).map(item => /^(?:(?:async|get)\s+)?["']?([\w$-]+)["']?\s*(?:[:(]|$)/.exec(item)?.[1]);
  return names.every(name => name !== undefined) ? names as string[] : undefined;
}

/** A function body without the functions inside it, whose results are not its own. */
function ownStatements(body: string): string {
  let text = body;
  for (const match of body.matchAll(/(?:=>\s*|\bfunction\b[^{}]*?)\{/g)) {
    const open = match.index + match[0].length - 1;
    const end = blockEnd(body, open);
    if (end !== undefined)
      text = text.slice(0, open) + body.slice(open, end + 1).replace(/[^\n]/g, ' ') + text.slice(end + 1);
  }
  return text;
}

/**
 * Structures that a script builds without a type: what an exported function returns and what an endpoint answers. Only
 * object literals are read. A function that also returns something else, or copies in other members, is left out.
 */
function literalShapesOf(source: ProjectSource): DeclaredShape[] {
  const read = literalShapes.get(source);
  if (read)
    return read;
  const shapes: DeclaredShape[] = [];
  literalShapes.set(source, shapes);
  if (!/\.[cm]?[jt]sx?$/i.test(source.path))
    return shapes;
  const named = plainSource(source);
  // A text says nothing about a structure, unless it is the name of a member.
  const text = named.replace(/(['"])(?:\\.|(?!\1)[^\\\n])*\1(?!\s*:)/g, part => ' '.repeat(part.length));
  const add = (name: string, origin: ShapeOrigin, offset: number, objects: readonly (string[] | undefined)[]) => {
    if (objects.length && objects.every(Boolean))
      shapes.push({ name, origin, line: lineAt(text, offset), members: new Map(objects.flatMap(item => item ?? []).map(member => [member, ''])) });
  };
  for (const match of text.matchAll(exportedFunction)) {
    const close = argumentsEnd(text, match.index + match[0].length);
    const body = close === undefined ? undefined : /^\s*(=>)?\s*(\(\s*)?\{/.exec(text.slice(close + 1, close + 200));
    if (close === undefined || !body)
      continue;
    const open = close + body[0].length;
    const direct = Boolean(body[1] && body[2]);
    const end = blockEnd(text, open);
    if (end === undefined || body[2] && !direct)
      continue;
    const own = direct ? '' : ownStatements(text.slice(open + 1, end));
    const results = [...own.matchAll(/\breturn\b[ \t]*(\(?\s*\{)?/g)].filter(item => item[1] || !/^(?:null|undefined)?\s*(?:[;}\n]|$)/.test(own.slice(item.index + item[0].length)));
    add(match[1] ?? match[2], 'result', match.index, direct ? [literalMembers(text, open)] : results.map(item => item[1] ? literalMembers(own, item.index + item[0].length - 1) : undefined));
  }
  const endpoints = [...named.matchAll(endpoint)];
  for (const [position, match] of endpoints.entries()) {
    const part = text.slice(match.index, Math.min(endpoints[position + 1]?.index ?? text.length, match.index + 20_000));
    const sent = [...part.matchAll(/\.(?:json|send)\s*\(\s*\{/g)];
    const answers = sent.length ? sent : [...part.matchAll(/(?:\breturn\b[ \t]*|=>\s*\()\s*\{/g)];
    add(`${match[1].toUpperCase()} ${match[3]}`, 'response', match.index, answers.map(item => literalMembers(part, item.index + item[0].length - 1)));
  }
  return shapes;
}

/** The names that a script exports by a declaration of its own. */
function exportedNames({ path, text }: ProjectSource): Map<string, number> {
  const names = new Map<string, number>();
  if (/\.[cm]?[jt]sx?$/i.test(path))
    for (const match of plain(text).matchAll(/^export\s+(?:declare\s+)?(?:default\s+)?(?:async\s+)?(?:abstract\s+)?(?:function\*?|class|const|let|var|enum|interface|type)\s+([\w$]+)/gm))
      names.set(match[1], lineAt(text, match.index));
  return names;
}

/** What changed in the declared structures and exports of the given files between two readings of a project. */
export function shapeChanges(before: ProjectIndex, after: ProjectIndex, paths: Iterable<string>): ShapeChange[] {
  const changes: ShapeChange[] = [];
  for (const path of paths) {
    const earlier = before.sources.get(path);
    const later = after.sources.get(path);
    if (!earlier || !codeFile.test(path) || projectTestPath(path) || changes.length >= maximumChanges)
      continue;
    const now = new Map((later ? declaredShapes(later) : []).map(shape => [shape.name, shape]));
    const compared = new Set<string>();
    // What moved to another file of the project is still there. A file that declared the same name all along took nothing over.
    const moved = (name: string) => [...after.symbols].some(([other, symbols]) => other !== path && symbols.some(symbol => symbol.name === name) && !before.symbols.get(other)?.some(symbol => symbol.name === name));
    for (const shape of declaredShapes(earlier)) {
      compared.add(shape.name);
      const current = now.get(shape.name);
      const removed = [...shape.members.keys()].filter(member => !current?.members.has(member));
      const added = [...current?.members.keys() ?? []].filter(member => !shape.members.has(member));
      const altered = [...shape.members].flatMap(([member, type]) => {
        const next = current?.members.get(member);
        return next === undefined || next === type ? [] : [{ member, before: type, after: next }];
      });
      if ((current || !moved(shape.name)) && (removed.length || added.length || altered.length || !current))
        changes.push({ path, name: shape.name, ...(current ? { line: current.line } : { gone: true as const }), removed: removed.slice(0, 40), added: added.slice(0, 40), kept: [...shape.members.keys()].filter(member => current?.members.has(member)).slice(0, 40), altered: altered.slice(0, 40) });
    }
    const built = new Map((later ? literalShapesOf(later) : []).map(shape => [shape.name, shape]));
    for (const shape of literalShapesOf(earlier)) {
      const current = built.get(shape.name);
      const removed = [...shape.members.keys()].filter(member => !current?.members.has(member));
      const added = [...current?.members.keys() ?? []].filter(member => !shape.members.has(member));
      // Without a structure on both sides there is nothing to compare: the code may have become another kind of code.
      if (current && (removed.length || added.length))
        changes.push({ path, name: shape.name, origin: shape.origin, line: current.line, removed: removed.slice(0, 40), added: added.slice(0, 40), kept: [...shape.members.keys()].filter(member => current.members.has(member)).slice(0, 40), altered: [] });
    }
    const exported = later ? exportedNames(later) : new Map<string, number>();
    for (const name of exportedNames(earlier).keys())
      // It counts as gone only when the file does not declare or list that name in any form.
      if (!compared.has(name) && !exported.has(name) && !moved(name) && !new RegExp(`\\b(?:function\\*?|class|const|let|var|enum|interface|type|as)\\s+${escape(name)}\\b|\\bexport\\s*\\{[^}]*\\b${escape(name)}\\b`).test(later?.text ?? ''))
        changes.push({ path, name, gone: true, removed: [], added: [], kept: [], altered: [] });
  }
  // A declared type that changed in the same way says it already, also for the code that builds it.
  const declared = changes.filter(change => !change.origin);
  return changes.filter(change => !change.origin || !declared.some(item => change.removed.every(member => item.removed.includes(member)) && change.added.every(member => item.added.includes(member)))).slice(0, maximumChanges);
}

/** Files that reach one of the given files in a few steps, through any resolved reference. */
function reaching(index: ProjectIndex, paths: Iterable<string>): Set<string> {
  const found = new Set(paths);
  let current = [...found];
  for (let step = 0; step < importSteps && current.length; step++)
    current = current.flatMap(path => index.incoming.get(path) ?? []).map(edge => edge.source).filter(path => !found.has(path) && found.add(path));
  return found;
}

/** Whether a file gets this name from itself or from another file than `gone`, directly or through one that passes it on. */
function suppliedElsewhere(index: ProjectIndex, path: string, name: string, gone: string): boolean {
  const seen = new Set([gone, path]);
  let current = [path];
  for (let step = 0; step <= 2 && current.length; step++) {
    if (current.some(item => index.symbols.get(item)?.some(symbol => symbol.name === name)))
      return true;
    current = current.flatMap(item => index.outgoing.get(item) ?? []).map(edge => edge.target).filter(target => !seen.has(target) && seen.add(target));
  }
  return false;
}

/**
 * Saved lines that still use what a structure no longer has, where nothing else in the project declares it. A file that
 * does not import the changed one, such as a client that reads a response over the network, counts only by a telling name
 * that no file still writes, beside another member of the same structure. `index` may be another project than the one that changed.
 */
export function staleUses(index: ProjectIndex, changes: readonly ShapeChange[], sameProject = true): StaleUse[] {
  const uses: StaleUse[] = [];
  for (const change of changes) {
    const near = sameProject ? reaching(index, [change.path]) : new Set<string>();
    // A file that used a deleted structure names it. Its members alone may belong to anything.
    const members = change.gone ? [change.name] : change.removed;
    for (const member of members) {
      const whole = member === change.name && change.gone;
      const distinct = member.length > 3 && !commonMembers.has(member.toLowerCase());
      const holding = [...index.sources.values()].filter(source => codeFile.test(source.path) && source.text.includes(member));
      if (!whole && holding.some(source => [...declaredShapes(source), ...(change.origin ? literalShapesOf(source) : [])].some(shape => shape.members.has(member))))
        continue;
      const word = escape(member);
      const written = new RegExp(`(?:^|[{,(\\s])["']?${word}["']?\\s*:(?!:)|[{,]\\s*${word}\\s*[,}]`, 'm');
      const companions = change.kept.length ? new RegExp(`\\.(?:${change.kept.map(escape).join('|')})\\b`) : undefined;
      const produced = !whole && holding.some(source => source.path !== change.path && !projectTestPath(source.path) && written.test(plainSource(source)));
      const use = whole ? new RegExp(`\\b${word}\\b`) : new RegExp(`(?:(?<!\\bthis)\\.|\\?\\.|->)${word}\\b(?!\\s*\\()|\\[\\s*['"]${word}['"]\\s*\\]|^\\s*(?:const|let|var)\\s*\\{[^}]*\\b${word}\\b[^}]*\\}`);
      for (const source of holding) {
        const basis = near.has(source.path) ? 'import' : distinct && !change.gone && !produced && companions?.test(plainSource(source)) ? 'name' : undefined;
        if (!basis || source.path === change.path && sameProject || uses.length >= maximumUses || whole && sameProject && suppliedElsewhere(index, source.path, member, change.path))
          continue;
        const position = plainSource(source).split('\n').findIndex(line => line.length < 4096 && use.test(line.replace(/(?<!\[\s*)(['"])(?:\\.|(?!\1).)*\1/g, '""')));
        if (position >= 0 && !uses.some(item => item.path === source.path && item.line === position + 1 && item.member === member))
          uses.push({ path: source.path, line: position + 1, text: source.text.split('\n')[position].trim().slice(0, 200), shape: change.name, ...(change.origin ? { origin: change.origin } : {}), member, basis, test: projectTestPath(source.path) });
      }
    }
  }
  return uses.sort((left, right) => Number(left.test) - Number(right.test) || left.basis.localeCompare(right.basis) || left.path.localeCompare(right.path));
}

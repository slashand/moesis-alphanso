/**
 * Project paths written after an `@`. Both composers, the list of suggestions and the answers of Alphanso read a mention
 * with this one parser, so `src/menu/`, `src\menu\` and `"src\menu\Daily specials\tea list.txt"` mean the same
 * everywhere. Only names of the project index are understood. A path of the operating system is never resolved, opened
 * or imported from what was typed.
 *
 * The module has no imports: the build also hands it to the pages as it is.
 */

/** A file or folder that can be mentioned. `self` offers the folder that is open as itself. */
export type MentionItem = {
  kind: 'file' | 'folder';
  path: string;
  self?: boolean
};

/** The quote that opened a mention, when it has one. */
export type MentionQuote = '' | '"' | '\'';

/** The mention at the cursor while it is typed. */
export type MentionState = {
  /** Where the `@` stands. */
  start: number;
  end: number;
  /** What was typed so far, as a project path with forward slashes. */
  query: string;
  quote: MentionQuote;
  /** The separator the developer typed last. What is inserted keeps it. */
  separator: '/' | '\\'
};

/** One finished mention of a message. `path` is null when it does not name a place inside the project. */
export type MentionToken = {
  raw: string;
  path: string | null;
  quote: MentionQuote;
  start: number;
  end: number
};

/** What replaces the typed mention when a row is chosen. `open` means that a folder was entered and the list goes on. */
export type MentionCompletion = {
  start: number;
  stop: number;
  replacement: string;
  open: boolean
};

/** Why a message cannot go as it is written. `file` is the name of the file that the mention pointed at, outside the project. */
export class MentionProblem extends Error {
  public constructor(message: string, public readonly file?: string) {
    super(message);
  }
}

const maximumPath = 1024;
const finished = /(^|\s)@(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s"']+))/g;
const typing = /(?:^|\s)@(?:"([^"\r\n]*)|'([^'\r\n]*)|([^\s"']*))$/;
const unclosed = /(?:^|\s)@(?:"([^"\r\n]*)|'([^'\r\n]*))$/m;

/** Whether the text names a place of this computer and no place of the project: a drive, a share, a home or a root. */
function outside(raw: string): boolean {
  return /^[A-Za-z]:|^[\\/]{2}|^~(?:[\\/]|$)/.test(raw);
}

const lastName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/**
 * A typed path as the index names it: forward slashes, no leading `./` and no doubled separators. Returns null for
 * anything that would leave the project, such as a drive, a share, a home folder or `..`.
 */
export function normalize(path: unknown): string | null {
  if (typeof path !== 'string' || path.length > maximumPath || /[\0-\x1f]|^[\\/]{2}|^[~](?:[\\/]|$)|:/.test(path))
    return null;
  const value = path.replaceAll('\\', '/').replace(/^\/|^\.\//, '').replace(/\/+/g, '/');
  if (value.startsWith('/') || value.split('/').includes('..'))
    return null;
  return value.replace(/(^|\/)(?:\.\/)+/g, '$1');
}

/** The mention that ends at the cursor, or nothing when the cursor is not in one or text is selected. */
export function current(text: string, start: number, end: number): MentionState | undefined {
  if (start !== end || !Number.isInteger(end))
    return undefined;
  const match = typing.exec(text.slice(0, end));
  if (!match)
    return undefined;
  const quote: MentionQuote = match[1] !== undefined ? '"' : match[2] !== undefined ? '\'' : '';
  const raw = match[1] ?? match[2] ?? match[3];
  const query = normalize(raw);
  if (query === null)
    return undefined;
  return { start: end - raw.length - 1 - quote.length, end, query, quote, separator: raw.lastIndexOf('\\') > raw.lastIndexOf('/') ? '\\' : '/' };
}

/**
 * What to write for a chosen row. A name with a space is quoted, the separator that was typed is kept, and a folder that
 * is entered stays open for its children.
 */
export function complete(text: string, state: MentionState, item: MentionItem): MentionCompletion | undefined {
  const { end, separator, start } = state;
  const folder = item.kind === 'folder';
  const open = folder && !item.self;
  if (!item.path || normalize(item.path) !== item.path || /["\r\n]/.test(item.path))
    return undefined;
  const name = item.path.replaceAll('/', separator) + (folder ? separator : '');
  const quote = state.quote === '\'' && !name.includes('\'') ? '\'' : state.quote || /[\s']/.test(name) ? '"' : '';
  const stop = end + (state.quote && text[end] === state.quote ? 1 : 0);
  const spaced = !open && !/^[\s,;:!?)\]]/.test(text.slice(stop));
  return { start, stop, replacement: `@${quote}${name}${open ? '' : quote}${spaced ? ' ' : ''}`, open };
}

/** Every finished mention of a text, in order. Ordinary prose and addresses such as `name@example.com` are none. */
export function tokens(text: string): MentionToken[] {
  return [...text.matchAll(finished)].map(match => {
    const raw = match[2] ?? match[3] ?? match[4];
    const start = match.index + match[1].length;
    return { raw, path: normalize(raw), quote: match[2] !== undefined ? '"' : match[3] !== undefined ? '\'' : '', start, end: match.index + match[0].length };
  });
}

/** The text with each mention replaced by what `change` returns. A mention for which it returns nothing stays as typed. */
function replaced(text: string, change: (token: MentionToken) => string | undefined): string {
  let result = '';
  let position = 0;
  for (const token of tokens(text)) {
    result += text.slice(position, token.start) + (change(token) ?? text.slice(token.start, token.end));
    position = token.end;
  }
  return result + text.slice(position);
}

/**
 * The message as it leaves: a mention that began with a separator is written from the project root. Throws a
 * {@link MentionProblem} for a mention that points outside the project or whose quote never closes, so the developer
 * can attach that file another way or send the words as they are.
 */
export function outgoing(text: string): string {
  const open = unclosed.exec(text);
  const begun = (open?.[1] ?? open?.[2])?.replace(/["']+$/, '');
  if (begun !== undefined && outside(begun))
    throw new MentionProblem('@ finds files inside this project only, and that path is outside it.', begun.split(/[\\/]/).at(-1) || begun);
  if (open)
    throw new MentionProblem('The quote after @ never closes. Close it around the project path.');
  return replaced(text, ({ path, quote, raw }) => {
    if (path === null && (/[\\/]/.test(raw) || /^[A-Za-z]:/.test(raw)))
      throw new MentionProblem('@ finds files inside this project only, and that path is outside it.', raw.split(/[\\/]/).at(-1) || raw);
    if (!path && /^[\\/]/.test(raw))
      throw new MentionProblem('@ with only a separator names nothing. Choose a file or folder of this project.');
    return path && /^[\\/]/.test(raw) ? `@${quote}${path}${quote}` : undefined;
  });
}

/**
 * The message as Alphanso searches it: every mention inside the project becomes its plain path with forward slashes.
 * With `keep` the `@` stays in front, for a reader that tells mentions from prose.
 */
export function search(text: string, keep = false): string {
  return replaced(text, ({ path, quote }) => path === null ? undefined : `${keep ? '@' : ''}${quote}${path}${quote}`);
}

/** The first folder that a message mentions, with its closing slash. */
export function folder(text: string): string | undefined {
  return tokens(text).find(token => token.path?.endsWith('/') && token.path.length > 1)?.path ?? undefined;
}

/**
 * The rows for a query, from the paths of the index. An empty query lists the project root, a query with a separator
 * lists what that folder holds, and anything else searches the whole project. A folder that does not exist offers
 * nothing: a sibling whose name differs only in case is never shown in its place.
 */
export function suggest(paths: Iterable<string>, query: string, childrenLimit = 100, searchLimit = 40): MentionItem[] {
  const wanted = normalize(query);
  if (wanted === null)
    return [];
  const folders = new Set<string>();
  const files: string[] = [];
  for (const path of paths) {
    if (normalize(path) !== path || !path || /["\r\n\\]/.test(path))
      continue;
    files.push(path);
    for (let slash = path.indexOf('/'); slash > 0; slash = path.indexOf('/', slash + 1))
      folders.add(path.slice(0, slash));
  }
  const last = (path: string) => lastName(path).toLowerCase();
  const slash = wanted.lastIndexOf('/');
  if (!wanted || slash >= 0) {
    const directory = slash >= 0 ? wanted.slice(0, slash) : '';
    const partial = wanted.slice(slash + 1).toLowerCase();
    if (directory && !folders.has(directory))
      return [];
    const prefix = directory ? `${directory}/` : '';
    const children: MentionItem[] = [];
    for (const [pool, kind] of [[folders, 'folder'], [files, 'file']] as const) {
      for (const path of pool) {
        if (path.startsWith(prefix) && !path.slice(prefix.length).includes('/') && last(path).includes(partial))
          children.push({ path, kind });
      }
    }
    children.sort((left, right) => Number(last(right.path) === partial) - Number(last(left.path) === partial) ||
      Number(last(right.path).startsWith(partial)) - Number(last(left.path).startsWith(partial)) ||
      Number(left.kind === 'file') - Number(right.kind === 'file') || left.path.localeCompare(right.path));
    if (directory && !partial)
      children.unshift({ path: directory, kind: 'folder', self: true });
    return children.slice(0, childrenLimit);
  }
  const needle = wanted.toLowerCase();
  const rank = (path: string): number => {
    const lower = path.toLowerCase();
    return lower === needle ? 0 : last(path).startsWith(needle) ? 1 : lower.startsWith(needle) ? 2 : last(path).includes(needle) ? 3 : lower.includes(needle) ? 4 : -1;
  };
  return [...[...folders].map((path): MentionItem => ({ path, kind: 'folder' })), ...files.map((path): MentionItem => ({ path, kind: 'file' }))]
    .map(item => ({ item, rank: rank(item.path) })).filter(entry => entry.rank >= 0)
    .sort((left, right) => left.rank - right.rank || left.item.path.length - right.item.path.length || left.item.path.localeCompare(right.item.path))
    .slice(0, searchLimit).map(entry => entry.item);
}

/**
 * Finds keys in one file that the developer picked. It reads names and simple values and runs nothing. A name or a place
 * may be shown; a value stays with the host until it is saved.
 */

/** A setting that looks like a key, with what stands beside it in the same file. */
export type KeyCandidate = Readonly<{
  name: string;
  where: string;
  value: string;
  /** An address under the same name, such as QWEN_BASE_URL next to QWEN_API_KEY. */
  address?: string;
  model?: string
}>;

type Setting = {
  name: string;
  scope: string;
  value: string;
  where: string
};

const maximumSource = 512 * 1024;
const maximumCandidates = 80;
const keyName = /^(?:(.*[a-z\d])[._-])?(?:api[._-]?(?:key|token)|(?:access|auth)[._-]?(?:key|token)|token|key|secret|bearer|pat|authorization)$/i;
const camelKey = /^(.*[a-z\d])(?:ApiKey|APIKey|AccessToken|AuthToken|Token|Key|Secret)$/;
const addressName = /^(?:(.*[a-z\d])[._-])?(?:(?:api[._-]?)?base[._-]?(?:url|uri)?|(?:api[._-]?)?(?:url|uri|endpoint|host|address))$|^(?:.*[a-z\d])?(?:BaseUrl|BaseURL|Endpoint|ApiUrl)$/i;
const modelName = /^(?:(.*[a-z\d])[._-])?model(?:[._-]?(?:id|name))?$/i;
const placeholder = /^(?:\$|<|\{\{|%|\*+$|x{4,}$|example|placeholder|change[-_]?me|your[-_]|insert[-_]|todo$|null$|true$|false$|undefined$)/i;

/** One line of a table, with quoted cells. Nothing for a cell that goes on in the next line. */
function cells(line: string, delimiter: string): string[] | undefined {
  const row = [''];
  let quoted = false;
  for (let position = 0; position < line.length; position++) {
    const character = line[position];
    if (character === '"' && quoted && line[position + 1] === '"') {
      row[row.length - 1] += '"';
      position++;
    } else if (character === '"')
      quoted = !quoted;
    else if (character === delimiter && !quoted)
      row.push('');
    else
      row[row.length - 1] += character;
  }
  return quoted ? undefined : row.map(cell => cell.trim());
}

function fromJson(text: string): Setting[] {
  const found: Setting[] = [];
  const walk = (value: unknown, scope: string, depth: number) => {
    if (!value || typeof value !== 'object' || depth > 12 || found.length > 5000)
      return;
    for (const [name, item] of Object.entries(value))
      if (typeof item === 'string')
        found.push({ name, scope, value: item, where: scope || 'top level' });
      else
        walk(item, scope ? `${scope}.${name}` : name, depth + 1);
  };
  walk(JSON.parse(text), '', 0);
  return found;
}

function fromTable(lines: readonly string[], delimiter: string): Setting[] {
  const rows = lines.map((line, position) => ({ position, row: line.trim() ? cells(line, delimiter) : undefined }));
  const headers = rows.find(item => item.row)?.row ?? [];
  return rows.flatMap(({ position, row }, at) => !row ? [] : [
    ...(row.length === 2 ? [{ name: row[0], scope: '', value: row[1], where: `row ${position + 1}` }] : []),
    ...(at ? row.map((value, column) => ({ name: headers[column] ?? '', scope: `row ${position + 1}`, value, where: `row ${position + 1}, column ${column + 1}` })) : [])
  ]);
}

/** Assignments as environment files, shells, YAML, TOML and INI files write them, one on a line. */
function fromLines(lines: readonly string[]): Setting[] {
  const found: Setting[] = [];
  const parents: {
    indent: number;
    name: string
  }[] = [];
  let section = '';
  for (const [position, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line || /^(?:#|;|\/\/)/.test(line))
      continue;
    const heading = /^\[+\s*([^\]]+?)\s*\]+$/.exec(line);
    if (heading) {
      section = heading[1].replaceAll('"', '');
      continue;
    }
    const indent = raw.length - raw.trimStart().length;
    while (parents.length && parents.at(-1)!.indent >= indent)
      parents.pop();
    const parent = /^(?:-\s+)?["']?([\w.-]{1,80})["']?\s*:\s*$/.exec(line);
    if (parent) {
      parents.push({ indent, name: parent[1] });
      continue;
    }
    const match = /^(?:export\s+|setx?\s+|\$env:|-\s+)?["']?([a-z][\w.-]{0,100})["']?\s*(?::=|=>|[:=]|\s)\s*(?:"([^"]*)"|'([^']*)'|`([^`]*)`|(?:Bearer\s+)?([^\s#,;]+))\s*[,;]?\s*(?:(?:#|\/\/).*)?$/i.exec(line);
    if (match)
      found.push({ name: match[1], scope: [section, ...parents.map(item => item.name)].filter(Boolean).join('.'), value: match[2] ?? match[3] ?? match[4] ?? match[5], where: `line ${position + 1}` });
  }
  return found;
}

/** What a name is about, without the words that say what kind of setting it is: QWEN_API_KEY and QWEN_BASE_URL are both about qwen. */
const stem = (name: string, pattern: RegExp) => (pattern.exec(name)?.[1] ?? '').toLowerCase().replace(/(?:(?:^|[._-])(?:access|api|auth|base|secret))*[._-]*$/, '');

/** Says how a file is read, from its name. Any file whose name holds “env” counts as an environment file. */
export function keyFormat(fileName: string): 'image' | 'json' | 'lines' | 'table-comma' | 'table-tab' {
  const ending = /\.([a-z\d]+)$/i.exec(fileName)?.[1].toLowerCase() ?? '';
  return ['bmp', 'jpeg', 'jpg', 'png', 'tif', 'tiff', 'webp'].includes(ending) ? 'image' : ending === 'json' || ending === 'jsonc' ? 'json' : ending === 'csv' ? 'table-comma' : ending === 'tsv' ? 'table-tab' : 'lines';
}

/** The settings of one text that look like keys, in their order. An empty list means that none was recognized. */
export function keyCandidates(source: string, format: Exclude<ReturnType<typeof keyFormat>, 'image'>, loose = false): KeyCandidate[] {
  if (source.length > maximumSource || source.includes('\0'))
    throw new Error('Choose a text file of up to 512 KB.');
  const text = source.replace(/^\uFEFF/, '');
  // Recognition reads the low lines of API_KEY as spaces.
  const joined = (line: string) => line.replace(/^\s*([a-z][\w .-]{0,80}?)(?=\s*[:=])/i, name => name.trim().replace(/\s+/g, '_'));
  const lines = text.split(/\r\n?|\n/).map(line => loose ? joined(line) : line);
  let settings: Setting[];
  try {
    settings = format === 'json' ? fromJson(text) : format === 'lines' ? fromLines(lines) : fromTable(lines, format === 'table-tab' ? '\t' : ',');
  } catch {
    // Settings with comments are no valid JSON, and their lines still read like assignments.
    settings = fromLines(lines);
  }
  const addresses = settings.filter(item => addressName.test(item.name) && /^https?:\/\/\S+$/i.test(item.value.trim()));
  const models = settings.filter(item => modelName.test(item.name) && /^\S{1,200}$/.test(item.value.trim()));
  /** What shares the scope and the beginning of the name, otherwise the only one in the same place. */
  const beside = (key: Setting, others: readonly Setting[], pattern: RegExp) => {
    const near = others.filter(item => item.scope === key.scope);
    const own = stem(key.name, keyName) || (camelKey.exec(key.name)?.[1] ?? '').toLowerCase();
    return (own && near.find(item => stem(item.name, pattern) === own || item.name.toLowerCase().startsWith(own)) || (near.length === 1 && (!own || !stem(near[0].name, pattern)) ? near[0] : undefined))?.value.trim();
  };
  const found = settings.filter(({ name, value: written }) => {
    const value = written.trim();
    return (keyName.test(name) || camelKey.test(name)) && value.length >= 6 && value.length <= 4096 && !/[\s\0]/.test(value.replace(/^Bearer\s+/i, '')) && !placeholder.test(value) && !/^https?:\/\//i.test(value);
  }).slice(0, maximumCandidates).map((item): KeyCandidate => {
    const address = beside(item, addresses, addressName);
    const model = beside(item, models, modelName);
    return { name: item.scope && format !== 'table-comma' && format !== 'table-tab' ? `${item.scope}.${item.name}` : item.name, where: item.where, value: item.value.trim().replace(/^Bearer\s+/i, ''), ...(address ? { address } : {}), ...(model ? { model } : {}) };
  });
  if (found.length || format === 'json')
    return found;
  // A note or a picture may hold nothing but the key itself.
  const words = text.split(/\s+/).filter(Boolean);
  const alone = words.length === 1 ? words : loose ? words.filter(word => word.length >= 20 && /\d/.test(word) && /[a-z]/i.test(word) && /^[\w.-]+$/.test(word)) : [];
  return alone.filter(word => word.length >= 8 && word.length <= 1024 && !placeholder.test(word) && !/^https?:/i.test(word)).slice(0, 10).map(value => ({ name: 'Key', where: words.length === 1 ? 'the whole file' : 'the recognized text', value }));
}

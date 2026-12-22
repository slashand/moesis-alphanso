import { realpath, stat } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { digestOutput, digestText } from '@moesis/alphanso/project-workspace';
import type { ProjectIndex } from '@moesis/alphanso/project-workspace';
import { runProgram } from '@moesis/moesis/agents';
import type { PreparedTool, WorkspaceTool } from '@moesis/moesis/own-model';
import { projectFile, projectPathExcluded } from '@moesis/workspace/project-source';
import * as vscode from 'vscode';

const maximumLines = 400;
const maximumMatches = 60;
const maximumFile = 512 * 1024;
const commandMs = 10 * 60_000;
/** Source that only does something when the project is built or started. Anything else may run or apply by itself. */
const ordinary = /\.(?:[cm]?[jt]sx?|astro|c|cc|cpp|cs|css|dart|ex|go|h|hpp|html|java|kt|lua|md|mdx|php|py|rb|rs|scala|scss|sql|svelte|swift|txt|vue)$/i;
const runsByItself = /(?:^|\/)(?:\.[^/]+|ci|deploy|hooks|migrations?|scripts)\/|(?:^|\/)(?:\.|build|conftest|gulpfile|setup|[^/]*\.config\.)[^/]*$/i;

type Fields = Readonly<Record<string, unknown>>;
type Change = {
  path: string;
  find?: string;
  replace?: string;
  create?: string;
  remove?: boolean
};

const string = { type: 'string' };
const words = (input: Fields, name: string, limit: number): string => {
  const value = input[name];
  if (typeof value !== 'string' || !value.trim() || value.length > limit)
    throw new Error(`Give "${name}" as text of 1 to ${limit} characters.`);
  return value;
};
const line = (input: Fields, name: string, otherwise: number): number => {
  const value = input[name];
  if (value === undefined)
    return otherwise;
  if (!Number.isSafeInteger(value) || Number(value) < 1)
    throw new Error(`Give "${name}" as a line number, starting with 1.`);
  return Number(value);
};
const unix = (value: string) => value.replace(/\r\n?/g, '\n');

/** The part of a text that differs, so an edit touches nothing else and the cursor of the developer stays. */
function difference(before: string, after: string): {
  from: number;
  to: number;
  text: string
} {
  let from = 0;
  while (from < before.length && from < after.length && before[from] === after[from])
    from++;
  let end = 0;
  while (end < before.length - from && end < after.length - from && before[before.length - 1 - end] === after[after.length - 1 - end])
    end++;
  return { from, to: before.length - end, text: after.slice(from, after.length - end) };
}

/** Only compare ordinary single-target body reads. Never cache a command, grant permission or infer shell semantics. */
function observation(program: string, args: readonly string[]): string | undefined {
  const target = args.at(-1);
  if (!target || !/^https?:\/\/[a-z0-9.-]+(?::\d+)?(?:\/[^\s{}[\]#]*)?$/i.test(target)) {
    return;
  }
  const flags = args.slice(0, -1);
  const curl = /^curl(?:\.exe)?$/.test(program) && flags.every(item => /^(?:-sS?|-S|--silent|--show-error)$/.test(item));
  const wget = /^wget(?:\.exe)?$/.test(program) && ['-qO-', '-q -O -', '-O -', '--quiet --output-document=-'].includes(flags.join(' '));
  if (curl || wget) {
    return 'GET ' + target;
  }
}

const marked = (text: string, mark: string) => unix(text).replace(/\n$/, '').split('\n').map(item => `${mark} ${item}`).join('\n');

/**
 * What a model of the developer's own provider can do in one project. It reads saved project files only: never ignored,
 * private or outside ones. Changes go through the editor, so they can be undone and never replace unsaved work.
 */
export function modelTools(root: string, index: () => Promise<ProjectIndex>, edited: (paths: readonly string[]) => void): readonly WorkspaceTool[] {
  const clean = (path: string) => path.replaceAll('\\', '/').replace(/^\.\//, '');

  async function existing(path: string): Promise<string> {
    const file = await projectFile(root, path);
    if (!file || !(await stat(file)).isFile())
      throw new Error(`${path.slice(0, 300)} is not a readable file of this project. Use a path relative to the project.`);
    if ((await stat(file)).size > maximumFile)
      throw new Error(`${path} is larger than 512 KB.`);
    return file;
  }

  /** Where a new file goes: inside the project, through no link that leaves it. */
  async function unused(path: string): Promise<string> {
    if (projectPathExcluded(path) || path.split('/').some(part => !part || part === '.' || part === '..') || /[\p{Cc}:*?"<>|]/u.test(path) || path.length > 500)
      throw new Error(`${path.slice(0, 300)} cannot be used for a new file. Use a path relative to the project.`);
    const target = join(root, path);
    if (await stat(target).then(() => true, () => false))
      throw new Error(`${path} exists already. Give "find" and "replace" to change it.`);
    let parent = dirname(target);
    while (!await stat(parent).then(() => true, () => false))
      parent = dirname(parent);
    const inside = relative(await realpath(root), await realpath(parent));
    if (inside === '..' || inside.startsWith(`..${sep}`) || /^[A-Za-z]:|^\\\\/.test(inside))
      throw new Error(`${path} is outside this project.`);
    return target;
  }

  function changesOf(input: Fields): Change[] {
    const changes = input.changes;
    if (!Array.isArray(changes) || !changes.length || changes.length > 60)
      throw new Error('Give "changes" as a list of 1 to 60 changes.');
    return changes.map((value: unknown): Change => {
      const item = (value && typeof value === 'object' ? value : {}) as Fields;
      const path = clean(words(item, 'path', 500));
      const given = (name: string) => typeof item[name] === 'string' ? unix(item[name]) : undefined;
      const change: Change = { path, find: given('find'), replace: given('replace'), create: given('create'), remove: item.remove === true };
      if (!(change.remove || change.create !== undefined || change.find && change.replace !== undefined))
        throw new Error(`Say for ${path} what to do: "find" with "replace", "create" with the whole text, or "remove": true.`);
      return change;
    });
  }

  /** Applies the changes to the text in the editor and checks that nothing moved in between. */
  async function prepareEdit(input: Fields): Promise<PreparedTool> {
    const changes = changesOf(input);
    const open = new Map<string, {
      document: vscode.TextDocument;
      text: string
    }>();
    const created = new Map<string, string>();
    const removed = new Set<string>();
    for (const change of changes) {
      const { create, find, path, remove, replace } = change;
      if (create !== undefined) {
        created.set(await unused(path), create);
        continue;
      }
      const file = await existing(path);
      if (remove) {
        removed.add(file);
        continue;
      }
      const document = open.get(file)?.document ?? await vscode.workspace.openTextDocument(vscode.Uri.file(file));
      if (document.isDirty)
        throw new Error(`${path} has edits that the developer did not save. Ask them to save it first.`);
      const text = open.get(file)?.text ?? unix(document.getText());
      const at = text.indexOf(find!);
      if (at < 0 || text.indexOf(find!, at + 1) >= 0)
        throw new Error(at < 0 ? `"find" does not occur in ${path} exactly as given. Read the lines again and copy them.` : `"find" occurs more than once in ${path}. Include more lines around it.`);
      open.set(file, { document, text: text.slice(0, at) + replace! + text.slice(at + find!.length) });
    }
    const versions = [...open.values()].map(({ document }) => document.version);
    const paths = [...new Set(changes.map(item => item.path))];
    const sensitive = removed.size > 0 || paths.some(path => !ordinary.test(path) || runsByItself.test(path));
    const small = !created.size && changes.reduce((total, item) => total + (item.find?.length ?? 0) + (item.replace?.length ?? 0), 0) <= 900;
    const single = open.size === 1 && !removed.size && !created.size ? [...open.values()][0] : undefined;
    const verb = removed.size === paths.length ? 'Delete' : created.size === paths.length ? 'Create' : 'Change';
    return {
      replacement: single && { before: unix(single.document.getText()), after: single.text },
      title: `${verb} ${paths.length === 1 ? paths[0] : `${paths.length} files`}`, paths, weight: sensitive ? 'sensitive' : small ? 'small' : undefined,
      detail: changes.map(item => `${item.path}\n${item.remove ? 'The file is deleted.' : item.create !== undefined ? marked(item.create, '+') : `${marked(item.find!, '-')}\n${marked(item.replace!, '+')}`}`).join('\n\n').slice(0, 24_000),
      async run() {
        if ([...open.values()].some(({ document }, position) => document.version !== versions[position] || document.isDirty))
          throw new Error('A file changed while the developer decided. Read it again.');
        const edit = new vscode.WorkspaceEdit();
        for (const { document, text } of open.values()) {
          const before = document.getText();
          const { from, text: changed, to } = difference(before, document.eol === vscode.EndOfLine.CRLF ? text.replaceAll('\n', '\r\n') : text);
          edit.replace(document.uri, new vscode.Range(document.positionAt(from), document.positionAt(to)), changed);
        }
        for (const [file, text] of created) {
          const uri = vscode.Uri.file(file);
          edit.createFile(uri, { overwrite: false, ignoreIfExists: false });
          edit.insert(uri, new vscode.Position(0, 0), text);
        }
        for (const file of removed)
          edit.deleteFile(vscode.Uri.file(file), { recursive: false, ignoreIfNotExists: false });
        if (!await vscode.workspace.applyEdit(edit))
          throw new Error('The editor did not apply the change. Nothing is certain about these files until you read them again.');
        const touched = new Set([...open.keys(), ...created.keys()].map(file => vscode.Uri.file(file).toString()));
        const unsaved: string[] = [];
        for (const document of vscode.workspace.textDocuments.filter(item => touched.has(item.uri.toString())))
          if (document.isDirty && !await document.save())
            unsaved.push(basename(document.fileName));
        edited(paths);
        return `Done: ${paths.join(', ')}.${unsaved.length ? ` Not saved yet: ${unsaved.join(', ')}.` : ' Saved.'}`;
      }
    };
  }

  return [
    {
      name: 'read_file', kind: 'read', right: 'read', description: `Read saved lines of a project file, at most ${maximumLines} at once. Read only the lines you need.`,
      parameters: { type: 'object', properties: { path: string, from: { type: 'integer', description: 'First line, starting with 1' }, to: { type: 'integer', description: 'Last line' } }, required: ['path'], additionalProperties: false },
      async prepare(input) {
        const path = clean(words(input, 'path', 500));
        const file = await existing(path);
        const from = line(input, 'from', 1);
        const to = Math.min(line(input, 'to', from + maximumLines - 1), from + maximumLines - 1);
        return {
          title: 'Read', paths: [path],
          async run() {
            const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(file));
            if (bytes.includes(0))
              throw new Error(`${path} is no text file.`);
            const lines = unix(Buffer.from(bytes).toString('utf8')).split('\n');
            if (from > lines.length)
              throw new Error(`${path} has ${lines.length} lines.`);
            return `${path}, lines ${from} to ${Math.min(to, lines.length)} of ${lines.length}:\n${lines.slice(from - 1, to).join('\n')}`;
          }
        };
      }
    }, {
      name: 'find_text', kind: 'search', right: 'read', description: 'Find an exact piece of text in the saved project files. Returns paths and lines.',
      parameters: { type: 'object', properties: { text: string, folder: { type: 'string', description: 'Only below this folder' } }, required: ['text'], additionalProperties: false },
      async prepare(input) {
        const wanted = words(input, 'text', 400);
        const folder = input.folder === undefined ? '' : `${clean(words(input, 'folder', 500)).replace(/\/$/, '')}/`;
        const saved = await index();
        const low = wanted.toLowerCase();
        return {
          snapshot: saved.identity, equivalent: [folder === './' ? '' : folder, low],
          title: `Find “${wanted.slice(0, 80)}”`, paths: [],
          async run() {
            const found: string[] = [];
            let total = 0;
            for (const [path, { text }] of saved.sources) {
              if (!path.startsWith(folder === './' ? '' : folder) || !text.toLowerCase().includes(low))
                continue;
              for (const [position, content] of text.split('\n').entries())
                if (content.toLowerCase().includes(low) && ++total <= maximumMatches)
                  found.push(`${path}:${position + 1}: ${content.trim().slice(0, 240)}`);
            }
            return total ? `${found.join('\n')}${total > maximumMatches ? `\n[${total - maximumMatches} more places. Narrow the text or the folder.]` : ''}` : 'No saved source file contains this text.';
          }
        };
      }
    }, {
      name: 'list_files', kind: 'search', right: 'read', description: 'List the files and folders directly inside one project folder.',
      parameters: { type: 'object', properties: { folder: { type: 'string', description: 'Relative to the project. Leave it out for the project itself.' } }, required: [], additionalProperties: false },
      async prepare(input) {
        const folder = typeof input.folder === 'string' ? clean(input.folder).replace(/^\/+|\/+$/g, '').replace(/^\.$/, '') : '';
        const saved = await index();
        return {
          snapshot: saved.identity, equivalent: [folder],
          title: `List ${folder || 'the project'}`, paths: folder ? [folder] : [],
          async run() {
            const prefix = folder && `${folder}/`;
            const entries = new Map<string, number>();
            for (const path of saved.paths)
              if (path.startsWith(prefix)) {
                const [name, ...below] = path.slice(prefix.length).split('/');
                entries.set(below.length ? `${name}/` : name, (entries.get(`${name}/`) ?? 0) + 1);
              }
            if (!entries.size)
              throw new Error(`${folder} is no folder of this project.`);
            return [...entries].sort(([left], [right]) => left.localeCompare(right)).slice(0, 400).map(([name, files]) => name.endsWith('/') ? `${name} (${files} files)` : name).join('\n');
          }
        };
      }
    }, {
      name: 'change_files', kind: 'edit', right: 'edit',
      description: 'Change several files in one step. Each change names a path and either "find" with "replace" (the exact text as it is now, occurring once), "create" with the whole text of a new file, or "remove": true. Nothing is changed unless every part fits.',
      parameters: {
        type: 'object', required: ['changes'], additionalProperties: false,
        properties: { changes: { type: 'array', items: { type: 'object', properties: { path: string, find: string, replace: string, create: string, remove: { type: 'boolean' } }, required: ['path'], additionalProperties: false } } }
      },
      prepare: prepareEdit
    }, {
      name: 'run_command', kind: 'execute', right: 'execute', description: 'Run one program in the project folder and read its shortened output. Give the program and its arguments as separate texts; no shell reads them.',
      parameters: { type: 'object', properties: { program: string, arguments: { type: 'array', items: string } }, required: ['program'], additionalProperties: false },
      async prepare(input) {
        const program = words(input, 'program', 400);
        const given = input.arguments ?? [];
        if (!Array.isArray(given) || given.length > 100 || given.some(item => typeof item !== 'string' || item.length > 8000))
          throw new Error('Give "arguments" as a list of texts.');
        const args = given as string[];
        const display = [program, ...args].map(item => /^[\w@%+=:,./\\-]+$/.test(item) ? item : JSON.stringify(item)).join(' ');
        return {
          command: display, observation: observation(program, args),
          title: `Run ${display.slice(0, 160)}`, paths: [], remember: JSON.stringify([program, ...args]),
          detail: `${display}\n\nIt runs in ${root} with your account, and the model reads its output. It can change files and use the network.`,
          async run(signal) {
            const { exit, output, timedOut } = await runProgram(program, args, root, signal, commandMs);
            edited([]);
            if (timedOut)
              throw new Error('Command timed out after 10 minutes. Check its effects before retrying.');
            const summary = digestOutput(output, exit);
            return `${exit === null ? 'Stopped by the developer.' : `Exit code ${exit}.`} ${summary.lines} lines of output.\n${digestText(summary)}`;
          }
        };
      }
    }
  ];
}

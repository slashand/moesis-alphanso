import { createHash } from 'node:crypto';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Where a copy of an added file is kept inside a project, for an agent that opens it by its path: a PDF, or a picture
 * for an agent that takes none inside a message. Git ignores the folder.
 */
export const pastedFolder = '.moesis/attachments';
/** The only shape a pasted file's path can have. Anything else from a page is refused. */
export const pastedPath = /^\.moesis\/attachments\/[A-Za-z0-9][A-Za-z0-9._-]{0,140}$/;
/** The largest file that is saved for an agent. */
export const maximumPastedBytes = 8 * 1024 * 1024;
/** A picture larger than this is refused: the models that read pictures take no more. Text beyond its limit is no attachment. */
export const maximumPictureBytes = 5 * 1024 * 1024;
export const maximumTextBytes = 1024 * 1024;

/** What may be attached is named here. Everything else is refused, whatever the page says it is. */
const pictures: Readonly<Record<string, (content: Buffer) => boolean>> = {
  png: content => content.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  jpg: content => content[0] === 0xff && content[1] === 0xd8 && content[2] === 0xff,
  jpeg: content => content[0] === 0xff && content[1] === 0xd8 && content[2] === 0xff,
  gif: content => ['GIF87a', 'GIF89a'].includes(content.subarray(0, 6).toString('latin1')),
  webp: content => content.subarray(0, 4).toString('latin1') === 'RIFF' && content.subarray(8, 12).toString('latin1') === 'WEBP'
};
const texts = new Set([
  'txt', 'md', 'markdown', 'log', 'csv', 'tsv', 'json', 'jsonc', 'yaml', 'yml', 'toml', 'xml', 'svg', 'html', 'htm', 'css', 'scss', 'less', 'diff', 'patch', 'sql', 'graphql', 'proto',
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx', 'vue', 'svelte', 'py', 'rb', 'php', 'go', 'rs', 'java', 'kt', 'swift', 'cs', 'c', 'h', 'cpp', 'hpp', 'm', 'sh', 'ps1', 'lua', 'r', 'dart'
]);
/** Names under which keys and credentials are kept. They are never attached. */
const secretName = /(?:^|[._-])(?:env|secrets?|credentials?|passwords?|id_(?:rsa|dsa|ecdsa|ed25519))(?:$|[._-])|\.(?:pem|key|pfx|p12|jks|keystore|kdbx)$/i;

/**
 * Decides what a pasted file is from its name and its own bytes, never from what the page claims. A picture must begin
 * as its kind does, a PDF as a PDF, and text must be text. Programs, archives, documents of office suites and anything
 * unknown are refused.
 */
export function pastedKind(name: string, content: Buffer): 'pdf' | 'picture' | 'text' {
  const extension = /\.([A-Za-z0-9]{1,10})$/.exec(name)?.[1].toLowerCase() ?? '';
  if (secretName.test(name.split(/[\\/]/).at(-1) ?? ''))
    throw new Error('This looks like a key or a credentials file, so it was not attached.');
  if (Object.hasOwn(pictures, extension)) {
    if (!pictures[extension](content))
      throw new Error(`The content is not a ${extension.toUpperCase()} picture.`);
    if (content.length > maximumPictureBytes)
      throw new Error('A picture can be 5 MB at most.');
    return 'picture';
  }
  if (extension === 'pdf') {
    if (content.subarray(0, 5).toString('latin1') !== '%PDF-')
      throw new Error('The content is not a PDF.');
    return 'pdf';
  }
  if (texts.has(extension)) {
    if (content.length > maximumTextBytes)
      throw new Error('A text or source file can be 1 MB at most.');
    if (content.includes(0))
      throw new Error('This file is not text.');
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(content);
    } catch {
      throw new Error('This file is not text in UTF-8.');
    }
    return 'text';
  }
  throw new Error('Files of this type cannot be attached. Pictures (PNG, JPEG, GIF, WebP), PDF and text or source files can.');
}

export type PastedFile = { path: string; bytes: number; sha256: string };

/** A file name that is safe on every system, with its extension kept. */
function safeName(name: string): string {
  const base = name.split(/[\\/]/).at(-1) ?? '';
  const cleaned = base.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '').slice(-80);
  return cleaned || 'pasted';
}

/**
 * Saves what the developer pasted into the composer as a file of the project. The folder ignores itself in Git, and a
 * link in its place is refused, so nothing is ever written outside the project.
 */
export async function savePasted(root: string, name: string, base64: string, now = new Date()): Promise<PastedFile> {
  if (typeof base64 !== 'string' || base64.length > Math.ceil(maximumPastedBytes / 3) * 4 + 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64))
    throw new Error('That file is larger than 8 MB or could not be read.');
  const content = Buffer.from(base64, 'base64');
  if (!content.length || content.length > maximumPastedBytes)
    throw new Error('That file is empty or larger than 8 MB.');
  pastedKind(name, content);
  const folder = join(root, ...pastedFolder.split('/'));
  await mkdir(folder, { recursive: true });
  const [inside, outside] = await Promise.all([realpath(folder), realpath(root)]);
  if (inside !== join(outside, ...pastedFolder.split('/')))
    throw new Error('The attachments folder of this project leads somewhere else, so nothing was saved.');
  await writeFile(join(folder, '.gitignore'), '*\n', { flag: 'wx' }).catch(() => undefined);
  const sha256 = createHash('sha256').update(content).digest('hex');
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const file = `${stamp}-${sha256.slice(0, 6)}-${safeName(name)}`;
  await writeFile(join(folder, file), content, { flag: 'wx' });
  return { path: `${pastedFolder}/${file}`, bytes: content.length, sha256 };
}

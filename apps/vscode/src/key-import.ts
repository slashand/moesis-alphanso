import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { findCommand } from '@moesis/moesis/agents';
import { keyCandidates, keyFormat } from '@moesis/moesis/key-candidates';
import type { KeyCandidate } from '@moesis/moesis/key-candidates';
import * as vscode from 'vscode';

const run = promisify(execFile);
const maximumText = 512 * 1024;
const maximumImage = 20 * 1024 * 1024;
const keptMs = 10 * 60_000;

/** A key that was found in the file that the developer picked. The page sees its name and place; the value stays here. */
export type FoundKey = Readonly<{
  id: string;
  name: string;
  where: string;
  length: number;
  address?: string;
  model?: string;
  /** Only for a picture, where a character may be read wrongly and the developer has to compare it. */
  recognized?: string
}>;

/** Reads a picture with what this computer has: the recognition of Windows, or an installed Tesseract. */
async function textOfImage(path: string, extension: string): Promise<string> {
  const options = { timeout: 45_000, maxBuffer: maximumText, windowsHide: true } as const;
  const tesseract = findCommand('tesseract');
  if (process.platform === 'win32') {
    const shell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const read = await run(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(extension, 'media', 'read-text.ps1'), path], options).catch(() => undefined);
    if (read?.stdout.trim())
      return read.stdout;
  }
  if (tesseract)
    return (await run(tesseract, [path, 'stdout', '--psm', '6'], options)).stdout;
  throw new Error(process.platform === 'win32' ? 'No text was recognized in this picture. Paste the key instead.' : 'Reading a picture needs Tesseract on this computer. Install it, or paste the key instead.');
}

/**
 * Keys from one file that the developer picks. Only that file is read, nothing in it is run, and nothing is sent. A found
 * value is kept in memory until it is saved or the page moves on.
 */
export function keyImport(extension: string) {
  let found: {
    at: number;
    file: string;
    image: boolean;
    keys: readonly (KeyCandidate & {
      id: string
    })[]
  } | undefined;
  const current = () => {
    if (found && Date.now() - found.at > keptMs)
      found = undefined;
    return found;
  };
  return {
    /** Lets the developer pick a file and looks for keys in it. False when they picked none. */
    async choose(): Promise<boolean> {
      const [file] = await vscode.window.showOpenDialog({ canSelectMany: false, title: 'File with a key', openLabel: 'Look for keys' }) ?? [];
      if (!file)
        return false;
      if (file.scheme !== 'file')
        throw new Error('Choose a file on this computer.');
      const name = basename(file.fsPath);
      const format = keyFormat(name);
      const limit = format === 'image' ? maximumImage : maximumText;
      const handle = await open(file.fsPath, 'r');
      let text = '';
      try {
        const facts = await handle.stat();
        if (!facts.isFile() || facts.size > limit)
          throw new Error(format === 'image' ? 'Choose a picture of up to 20 MB.' : 'Choose a text file of up to 512 KB.');
        if (format !== 'image')
          text = await handle.readFile('utf8');
      } finally {
        await handle.close();
      }
      const keys = keyCandidates(format === 'image' ? await textOfImage(file.fsPath, extension) : text, format === 'image' ? 'lines' : format, format === 'image');
      if (!keys.length)
        throw new Error(`No key was recognized in ${name}. Paste the key instead.`);
      found = { at: Date.now(), file: name, image: format === 'image', keys: keys.map(key => ({ ...key, id: randomUUID() })) };
      return true;
    },
    forget(): void {
      found = undefined;
    },
    value(id: string): string {
      const key = current()?.keys.find(item => item.id === id);
      if (!key)
        throw new Error('Choose the file again. A key that was found is kept for ten minutes only.');
      return key.value;
    },
    view(): {
      file: string;
      image: boolean;
      keys: readonly FoundKey[]
    } | undefined {
      const now = current();
      return now && { file: now.file, image: now.image, keys: now.keys.map(({ address, id, model, name, value, where }) => ({ id, name, where, length: value.length, address, model, ...(now.image ? { recognized: value } : {}) })) };
    }
  };
}

export type KeyImport = ReturnType<typeof keyImport>;

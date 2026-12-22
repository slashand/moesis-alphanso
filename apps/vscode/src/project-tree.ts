import { lstat, opendir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

const generatedDirectories = new Set(['.cache', '.next', '.svelte-kit', '.turbo', 'coverage', 'dist', 'node_modules', 'out', 'target']);
const privateNames = new Set(['.git', '.local', '.npmrc', '.secrets', 'credentials.json']);

/** A metadata-only inventory of a trusted local project root. */
export type ProjectInventory = {
  readonly complete: boolean;
  readonly files: number;
  readonly folders: number;
  readonly topFolders: readonly { name: string; files: number }[];
};

/** Keep local credentials and private runtime data out of project displays. */
export function isPrivateProjectEntry(name: string): boolean {
  const normalized = name.toLowerCase();
  return privateNames.has(normalized) || normalized === '.env' || normalized.startsWith('.env.');
}

/** Enumerate files and directories without opening file contents or following linked directories. */
export async function inventoryProject(rootPath: string): Promise<ProjectInventory> {
  const root = await realpath(rootPath);
  const pending: { location: string; top?: string }[] = [{ location: root }];
  const topFolders = new Map<string, number>();
  let complete = true;
  let files = 0;
  let folders = 0;
  let seen = 0;
  while (pending.length && seen < 15000) {
    const current = pending.pop()!;
    try {
      const canonical = await realpath(current.location);
      const scope = relative(root, canonical);
      if (isAbsolute(scope) || scope.split(sep).includes('..') || relative(canonical, current.location) || (await lstat(current.location)).isSymbolicLink()) {
        complete = false;
        continue;
      }
      const directory = await opendir(current.location);
      for await (const item of directory) {
        if (++seen >= 15000) {
          complete = false;
          break;
        }
        if (item.isSymbolicLink() || isPrivateProjectEntry(item.name)) {
          continue;
        }
        if (item.isDirectory() && !generatedDirectories.has(item.name.toLowerCase())) {
          const top = current.top ?? item.name;
          if (!current.top) {
            topFolders.set(top, 0);
          }
          folders++;
          pending.push({ location: join(current.location, item.name), top });
        } else if (item.isFile()) {
          files++;
          if (current.top) {
            topFolders.set(current.top, topFolders.get(current.top)! + 1);
          }
        }
      }
    } catch (error) {
      if (current.location === root) {
        throw error;
      }
      complete = false;
    }
  }
  return { complete, files, folders, topFolders: [...topFolders].map(([name, files]) => ({ name, files }))
    .sort((left, right) => right.files - left.files || left.name.localeCompare(right.name)).slice(0, 6) };
}

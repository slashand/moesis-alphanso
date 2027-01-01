import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';

const lockAttempts = 40;
const busyAttempts = 12;
/** An owner writes its name in the same moment, so a file without one after this time was left by a process that ended. */
const unnamedLockMs = 30_000;

/** Identity of this process instance, so a later process with the same number is never mistaken for it. */
export const processInstance = randomUUID();

/** Whether a process with this number is running on this computer. */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Windows refuses to replace, remove or create a file for the moment in which a reader or a virus scanner holds it. */
function brieflyHeld(error: unknown): boolean {
  return process.platform === 'win32' && error instanceof Error && 'code' in error && ['EACCES', 'EBUSY', 'EPERM'].includes(String(error.code));
}

/** Tries again for about two seconds while a file is only held by a reader. Any other error, or a longer hold, is reported. */
async function whenReleased(operation: () => Promise<void>): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= busyAttempts || !brieflyHeld(error))
        throw error;
      await new Promise(done => setTimeout(done, Math.min(250, 25 * 2 ** attempt)));
    }
  }
}

/** Moves a complete file over an older one. The older file stays as it is until that succeeds. */
export async function replaceFile(temporary: string, path: string): Promise<void> {
  await whenReleased(() => rename(temporary, path));
}

/** Replace a JSON file in one rename, so a reader sees the earlier document or the new one and never a part of either. */
export async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  try {
    await replaceFile(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/**
 * Runs one operation while holding `<path>.lock`. A lock is removed only when its owner was a process on this computer
 * that has exited, or never wrote its name; a live owner, or an owner on another computer, is waited for and then reported.
 */
export async function withFileLock<Result>(path: string, operation: () => Promise<Result>): Promise<Result> {
  const lock = path + '.lock';
  for (let attempt = 0; ; attempt++) {
    try {
      await writeFile(lock, JSON.stringify({ pid: process.pid, host: hostname(), instance: processInstance }), { flag: 'wx' });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' && !(brieflyHeld(error) && attempt < lockAttempts))
        throw error;
      const owner = await readFile(lock, 'utf8').then(text => JSON.parse(text) as {
        pid?: number;
        host?: string
      }).catch(() => undefined);
      if (owner?.host === hostname() && typeof owner.pid === 'number' && !processAlive(owner.pid) && attempt >= 2) {
        // The owner process has exited on this machine; its lock protected a single atomic rename.
        await rm(lock, { force: true });
        continue;
      }
      if (!owner && await stat(lock).then(({ mtimeMs, size }) => !size && Date.now() - mtimeMs > unnamedLockMs, () => false)) {
        await rm(lock, { force: true });
        continue;
      }
      if (attempt >= lockAttempts)
        throw new Error(`Another Moesis or Alphanso process is writing this file. Lock: ${lock}`);
      await new Promise(done => setTimeout(done, 50));
    }
  }
  try {
    return await operation();
  } finally {
    await whenReleased(() => rm(lock, { force: true }));
  }
}

import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, open, readFile, readlink, realpath, unlink } from 'node:fs/promises';
import { homedir, hostname, tmpdir } from 'node:os';
import { resolve } from 'node:path';
import type { RecoveryOwnerObservation } from './domains/recovery/index.js';

/** A private process reference in a host-local runtime realm, never an execution grant. */
export type ProcessOwner = Readonly<{
  pid: number;
  realmSha256: string;
  schemaVersion: 1;
}>;

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

async function marker(path: string): Promise<string> {
  const observed = await lstat(path, { bigint: true });
  if (!observed.isFile() || observed.size !== 36n || (process.getuid && (observed.uid !== BigInt(process.getuid()) || (observed.mode & 0o077n) !== 0n))) {
    throw new Error('Runtime realm marker is not a private regular file');
  }
  const handle = await open(path, 'r');
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.dev !== observed.dev || opened.ino !== observed.ino || opened.size !== 36n) {
      throw new Error('Runtime realm marker changed while opening');
    }
    const buffer = Buffer.alloc(37);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const value = buffer.subarray(0, bytesRead).toString('utf8');
    if (bytesRead !== 36 || !uuid.test(value)) {
      throw new Error('Invalid runtime realm marker');
    }
    return value;
  } finally {
    await handle.close();
  }
}

// The marker is deliberately outside task-store copies. This assumes host-local temp storage
// and cooperating same-user processes; a replicated/remote temp realm is not supported.
async function realm(create: boolean): Promise<string> {
  if (process.platform !== 'linux' && process.platform !== 'win32') {
    throw new Error('Process-exit observation is not qualified on this platform');
  }
  const directory = await realpath(tmpdir());
  const info = await lstat(directory, { bigint: true });
  if (!info.isDirectory()) {
    throw new Error('Runtime realm is not a directory');
  }
  const kernel = process.platform === 'linux' ? [
    (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim(), await readlink('/proc/self/ns/pid')
  ] : [];
  const location = digest(['alphanso.local-process-marker.v1', process.platform, hostname(), homedir(), directory]);
  const identity = digest(['alphanso.local-process-realm.v1', location, String(info.dev), String(info.ino), kernel]);
  const path = resolve(directory, `alphanso-owner-realm-${location}.marker`);
  try {
    return digest([identity, await marker(path)]);
  } catch (error) {
    if (!create || !(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') {
      throw error;
    }
  }
  const candidate = resolve(directory, `alphanso-owner-realm-${randomUUID()}.pending`);
  const handle = await open(candidate, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(randomUUID());
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await link(candidate, path);
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') {
        throw error;
      }
    }
  } finally {
    await unlink(candidate);
  }
  return digest([identity, await marker(path)]);
}

/** Capture proof capability only when the host can establish a local realm. Failure never
 * manufactures a recoverable claim; ordinary journal exclusion still applies.
 */
export async function captureProcessOwner(): Promise<ProcessOwner | undefined> {
  try {
    return Object.freeze({ schemaVersion: 1, pid: process.pid, realmSha256: await realm(true) });
  } catch {
    return undefined;
  }
}

/** Validate retained ownership metadata. Its presence alone never establishes exit. */
export function decodeProcessOwner(input: unknown): ProcessOwner {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid process owner');
  }
  const value = input as Record<string, unknown>;
  if (Object.keys(value).length !== 3 || value.schemaVersion !== 1 || typeof value.pid !== 'number' || !Number.isSafeInteger(value.pid) || value.pid <= 0 || value.pid > 0x7fffffff ||
    typeof value.realmSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.realmSha256)) {
    throw new Error('Invalid process owner');
  }
  return Object.freeze({ schemaVersion: 1, pid: value.pid, realmSha256: value.realmSha256 });
}

/** Observe only. Signal zero is an existence query, not a termination signal. PID reuse or
 * access denial is conservative refusal. Missing/foreign realm evidence is unconfirmed.
 */
export async function observeProcessOwner(owner: ProcessOwner | undefined): Promise<RecoveryOwnerObservation> {
  if (!owner) {
    return 'unbound';
  }
  try {
    if (await realm(false) !== owner.realmSha256) {
      return 'unconfirmed';
    }
    try {
      process.kill(owner.pid, 0);
      return 'live-or-reused';
    } catch (error) {
      return error instanceof Error && 'code' in error && error.code === 'ESRCH' ? 'exited' : 'unconfirmed';
    }
  } catch {
    return 'unconfirmed';
  }
}

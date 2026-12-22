import { copyFile, mkdir, open, readFile, unlink, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { applyCommand, initialState } from './engine.js';
import { decodeEnvelope, decodeStore } from './codec.js';
import { replaceFile } from './locked-file.js';
import type { StoreState } from './protocol.js';

const MAXIMUM_STORE_BYTES = 8 * 1024 * 1024;
function missing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

/**
 * Keeps the version 1 file as `state.v1.json` before the first version 2 write, through a temporary copy and a rename,
 * so an interrupted copy never leaves a partial rollback file. An existing rollback file is never replaced.
 */
async function keepVersion1(directory: string): Promise<void> {
  const current = resolve(directory, 'state.json'), rollback = resolve(directory, 'state.v1.json');
  let data: string;
  try {
    data = await readFile(current, 'utf8');
  } catch (error) {
    if (missing(error))
      return;
    throw error;
  }
  if (JSON.parse(data)?.schemaVersion !== 1)
    return;
  try {
    await (await open(rollback, 'r')).close();
    return;
  } catch (error) {
    if (!missing(error))
      throw error;
  }
  const temporary = resolve(directory, `${randomUUID()}.v1.pending`);
  await copyFile(current, temporary);
  try {
    await replaceFile(temporary, rollback);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

/**
 * Returns a store to the version 1 file kept by the first version 2 write. The version 2 file is kept beside it as
 * `state.v2.json`. Run only with no editor or worker using the store; changes made after the upgrade are not carried
 * back, and the version 2 file stays available for review.
 */
export async function restoreVersion1(directory: string): Promise<void> {
  const root = resolve(directory);
  const lock = await open(resolve(root, 'writer.lock'), 'wx', 0o600);
  try {
    const rollback = resolve(root, 'state.v1.json');
    if (JSON.parse(await readFile(rollback, 'utf8'))?.schemaVersion !== 1)
      throw new Error('The rollback file is not a version 1 store');
    await copyFile(resolve(root, 'state.json'), resolve(root, 'state.v2.json'));
    await replaceFile(rollback, resolve(root, 'state.json'));
  } finally {
    await lock.close();
    await unlink(resolve(root, 'writer.lock'));
  }
}

/**
 * The developer's own configuration when every project store of one host shares it: providers, their connections,
 * work profiles, provider checks and learning resets. Tasks, the ledger and command records stay in each project.
 */
type SharedConfiguration = {
  format: 'alphanso.shared-configuration';
  version: 1;
  /** The store revision at which the configuration last changed. A project's revision is never shown below it. */
  revision: number;
  providers: StoreState['providers'];
  providerRevisions: NonNullable<StoreState['providerRevisions']>;
  configuration: StoreState['configuration'];
  /** Project stores whose earlier configuration has been adopted, by a hash of their directory. */
  adopted: string[];
};

/** Where a store shares the developer's configuration with the other project stores of the same host. */
export type FileStoreOptions = {
  sharedConfigurationDirectory?: string
};

/** A store's state with the shared configuration in place of its own copy. The result is validated as a whole. */
function withShared(own: StoreState, shared: SharedConfiguration): StoreState {
  return decodeStore({
    ...own, revision: Math.max(own.revision, shared.revision), providers: shared.providers, providerRevisions: shared.providerRevisions,
    configuration: shared.configuration
  });
}

const configurationOf = (state: StoreState) => JSON.stringify([state.providers, state.providerRevisions ?? {}, state.configuration]);

async function exclusive(path: string, attempts: number): Promise<FileHandle> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await open(path, 'wx', 0o600);
    } catch (error) {
      if (attempt + 1 >= attempts || !(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST')
        throw error;
      await delay(100 * 2 ** attempt);
    }
  }
}

/**
 * Single local authority. Locks fail closed after a crash; no lease stealing. With a shared configuration directory,
 * the developer's providers and work profiles are read from and written to that one place for every project, and each
 * project's own file still holds a complete copy as of its last write, so an earlier version can open it.
 */
export class FileStore {
  readonly directory: string;
  readonly maximumBytes: number;
  readonly sharedDirectory?: string;
  /** This project store's identity in the shared configuration's adoption list. */
  readonly identity: string;
  constructor(directory: string, maximumBytes = MAXIMUM_STORE_BYTES, options: FileStoreOptions = {}) {
    if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 512 || maximumBytes > MAXIMUM_STORE_BYTES)
      throw new Error('Invalid local store bound');
    this.directory = resolve(directory);
    this.maximumBytes = maximumBytes;
    if (options.sharedConfigurationDirectory !== undefined)
      this.sharedDirectory = resolve(options.sharedConfigurationDirectory);
    const path = process.platform === 'win32' ? this.directory.toLowerCase() : this.directory;
    this.identity = createHash('sha256').update(path).digest('hex').slice(0, 32);
  }

  /** The shared configuration, or undefined when none is configured or written yet. A damaged file is an error. */
  private async readShared(): Promise<SharedConfiguration | undefined> {
    if (!this.sharedDirectory)
      return undefined;
    let data: string;
    try {
      data = await readFile(resolve(this.sharedDirectory, 'configuration.json'), 'utf8');
    } catch (error) {
      if (missing(error))
        return undefined;
      throw error;
    }
    if (Buffer.byteLength(data) > this.maximumBytes)
      throw new Error('Shared configuration exceeds bounded storage');
    const value = JSON.parse(data) as Partial<SharedConfiguration>;
    if (value?.format !== 'alphanso.shared-configuration' || value.version !== 1 || !Number.isSafeInteger(value.revision) || value.revision! < 0 ||
      !Array.isArray(value.adopted) || value.adopted.some(item => typeof item !== 'string' || !/^[a-f0-9]{32}$/.test(item)))
      throw new Error('The shared configuration is damaged or from a newer version');
    // Validated as a store of its own: providers, connections and profiles must agree with one another.
    const decoded = decodeStore({ ...initialState(), revision: value.revision, providers: value.providers, providerRevisions: value.providerRevisions ?? {}, configuration: value.configuration });
    return {
      format: value.format, version: 1, revision: value.revision!, providers: decoded.providers, providerRevisions: decoded.providerRevisions ?? {},
      configuration: decoded.configuration, adopted: [...value.adopted]
    };
  }

  private async writeShared(shared: SharedConfiguration): Promise<string> {
    const data = JSON.stringify(shared, null, 2) + '\n';
    if (Buffer.byteLength(data) > this.maximumBytes)
      throw new Error('Shared configuration bound reached');
    const temporary = resolve(this.sharedDirectory!, `${randomUUID()}.pending`);
    const output = await open(temporary, 'wx', 0o600);
    try {
      await output.writeFile(data);
      await output.sync();
    } finally {
      await output.close();
    }
    return temporary;
  }

  /**
   * Brings this project's earlier configuration into the shared one, once per project store. Whatever the shared
   * configuration lacks is added by identity; an entry both hold keeps the shared version, and the project's differing
   * version is written beside it under `conflicts/` for review. The project's own file is never changed here.
   */
  async adoptConfiguration(): Promise<{
    adopted: boolean;
    added: number;
    conflicts: number
  }> {
    if (!this.sharedDirectory)
      return { adopted: false, added: 0, conflicts: 0 };
    await mkdir(this.sharedDirectory, { recursive: true });
    const lockPath = resolve(this.sharedDirectory, 'writer.lock');
    const lock = await exclusive(lockPath, 6);
    let temporary: string | undefined;
    try {
      await lock.writeFile(JSON.stringify({ pid: process.pid, commandId: `adopt-${randomUUID()}` }));
      await lock.sync();
      const current = await this.readShared();
      if (current?.adopted.includes(this.identity))
        return { adopted: false, added: 0, conflicts: 0 };
      const own = await this.readOwn();
      const next: SharedConfiguration = current ? structuredClone(current) : {
        format: 'alphanso.shared-configuration', version: 1, revision: 0, providers: {}, providerRevisions: {},
        configuration: { profiles: {}, providerTests: {}, connections: {}, learningClearedUtc: {} }, adopted: []
      };
      let added = 0;
      const conflicts: {
        kind: string;
        id: string;
        project: unknown
      }[] = [];
      const adopt = <Value>(kind: string, target: Record<string, Value>, source: Record<string, Value>) => {
        for (const [id, value] of Object.entries(source)) {
          if (!Object.hasOwn(target, id)) {
            target[id] = structuredClone(value);
            added++;
          } else if (JSON.stringify(target[id]) !== JSON.stringify(value))
            conflicts.push({ kind, id, project: value });
        }
      };
      adopt('provider', next.providers, own.providers);
      adopt('providerRevision', next.providerRevisions, own.providerRevisions ?? {});
      adopt('connection', next.configuration.connections, own.configuration.connections);
      adopt('profile', next.configuration.profiles, own.configuration.profiles);
      adopt('providerTest', next.configuration.providerTests, own.configuration.providerTests);
      adopt('learningCleared', next.configuration.learningClearedUtc, own.configuration.learningClearedUtc);
      next.revision = Math.max(next.revision, own.revision);
      next.adopted.push(this.identity);
      // Checked as a whole before anything is replaced.
      decodeStore({ ...initialState(), revision: next.revision, providers: next.providers, providerRevisions: next.providerRevisions, configuration: next.configuration });
      if (conflicts.length) {
        await mkdir(resolve(this.sharedDirectory, 'conflicts'), { recursive: true });
        await writeFile(resolve(this.sharedDirectory, 'conflicts', `${this.identity}-${Date.now()}.json`),
          JSON.stringify({ store: this.directory, observedUtc: new Date().toISOString(), kept: 'shared', conflicts }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      }
      temporary = await this.writeShared(next);
      await replaceFile(temporary, resolve(this.sharedDirectory, 'configuration.json'));
      temporary = undefined;
      return { adopted: true, added, conflicts: conflicts.length };
    } finally {
      if (temporary)
        await unlink(temporary).catch(() => undefined);
      await lock.close();
      await unlink(lockPath);
    }
  }

  /** The state, with the shared configuration in place of this project's copy once one exists. */
  async read(): Promise<StoreState> {
    const own = await this.readOwn();
    const shared = await this.readShared();
    return shared ? withShared(own, shared) : own;
  }

  /** This project's own file alone. */
  private async readOwn(): Promise<StoreState> {
    let data: string;
    try {
      const handle = await open(resolve(this.directory, 'state.json'), 'r');
      try {
        if ((await handle.stat()).size > this.maximumBytes)
          throw new Error('Task store exceeds bounded storage');
        data = await handle.readFile('utf8');
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (missing(error))
        return initialState();
      throw error;
    }
    return decodeStore(JSON.parse(data));
  }

  /** Serialize the start of one already authorized external dispatch with durable store writers.
   * The callback starts the effect synchronously; the writer claim is released before its response.
   * Busy or interrupted claims fail closed. This is not a general read lock, lease or grant.
   */
  async dispatchGuard<Result>(start: (state: StoreState) => Promise<Result>): Promise<Result> {
    const lockPath = resolve(this.directory, 'writer.lock');
    const lock = await open(lockPath, 'wx', 0o600);
    let result: Promise<Result>;
    try {
      await lock.writeFile(JSON.stringify({ pid: process.pid, commandId: `dispatch-${randomUUID()}` }));
      await lock.sync();
      const current = await this.read();
      result = start(current);
      // A fast rejection may arrive before the claim is released.
      void result.catch(() => undefined);
    } finally {
      await lock.close();
      await unlink(lockPath);
    }
    return result!;
  }

  /** The optional trusted host guard runs under the writer claim at publication,
   * after revision validation and before the state replacement is dispatched.
   * It is synchronous; never pass a callback supplied by a model or UI request.
   */
  async execute(input: unknown, beforePublish?: (previous: StoreState) => void): Promise<StoreState> {
    const envelope = decodeEnvelope(input);
    await mkdir(this.directory, { recursive: true });
    const lockPath = resolve(this.directory, 'writer.lock');
    // Exclusive creation is the cross-process serialization boundary. Busy is an error.
    const lock = await open(lockPath, 'wx', 0o600);
    const temporary = resolve(this.directory, `${randomUUID()}.pending`);
    let created = false;
    try {
      await lock.writeFile(JSON.stringify({ pid: process.pid, commandId: envelope.id }));
      await lock.sync();
      let previous = await this.read();
      let next = applyCommand(previous, envelope);
      if (next === previous)
        return previous;
      // A change to the developer's configuration is written to the shared file under its own writer claim, applied to
      // the shared configuration as it is now; another project may have changed it since the first read.
      let sharedLock: FileHandle | undefined;
      let sharedTemporary: string | undefined;
      const sharedLockPath = this.sharedDirectory ? resolve(this.sharedDirectory, 'writer.lock') : undefined;
      try {
        if (this.sharedDirectory && configurationOf(next) !== configurationOf(previous)) {
          await mkdir(this.sharedDirectory, { recursive: true });
          sharedLock = await open(sharedLockPath!, 'wx', 0o600);
          await sharedLock.writeFile(JSON.stringify({ pid: process.pid, commandId: envelope.id }));
          await sharedLock.sync();
          const current = await this.readShared();
          const base = current ? withShared(await this.readOwn(), current) : previous;
          if (base.revision !== previous.revision || configurationOf(base) !== configurationOf(previous)) {
            previous = base;
            next = applyCommand(previous, envelope);
          }
          sharedTemporary = await this.writeShared({
            format: 'alphanso.shared-configuration', version: 1, revision: next.revision, providers: next.providers,
            providerRevisions: next.providerRevisions ?? {}, configuration: next.configuration, adopted: current?.adopted ?? [this.identity]
          });
        }
        const data = JSON.stringify(decodeStore(next), null, 2) + '\n';
        if (Buffer.byteLength(data) > this.maximumBytes)
          throw new Error('Task store bound reached; checkpoint required');
        const output = await open(temporary, 'wx', 0o600);
        created = true;
        try {
          await output.writeFile(data);
          await output.sync();
        } finally {
          await output.close();
        }
        beforePublish?.(previous);
        await keepVersion1(this.directory);
        // The shared file goes first: if the project file then fails, the configuration is already current and this
        // project's copy is only behind, never ahead of it.
        if (sharedTemporary) {
          await replaceFile(sharedTemporary, resolve(this.sharedDirectory!, 'configuration.json'));
          sharedTemporary = undefined;
        }
        await replaceFile(temporary, resolve(this.directory, 'state.json'));
        created = false;
        return next;
      } finally {
        if (sharedTemporary)
          await unlink(sharedTemporary).catch(() => undefined);
        if (sharedLock) {
          await sharedLock.close();
          await unlink(sharedLockPath!);
        }
      }
    } finally {
      if (created)
        await unlink(temporary);
      await lock.close();
      await unlink(lockPath);
    }
  }
}

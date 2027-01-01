import { relative, sep } from 'node:path';
import { investigateProject } from '@moesis/alphanso/project-intelligence';
import type { ProjectChange } from '@moesis/alphanso/project-intelligence';
import { projectPathExcluded, scanProject } from '@moesis/workspace/project-source';
import * as vscode from 'vscode';

type GitChange = {
  uri: vscode.Uri;
  originalUri?: vscode.Uri;
  status: number
};
type GitRepository = {
  rootUri: vscode.Uri;
  state: {
    indexChanges: GitChange[];
    workingTreeChanges: GitChange[];
    untrackedChanges?: GitChange[];
    onDidChange: vscode.Event<void>;
  };
};
type GitApi = {
  repositories: GitRepository[];
  onDidOpenRepository?: vscode.Event<GitRepository>
};
type Project = Awaited<ReturnType<typeof scanProject>>;

/** What is known about a project's index right now. Reading it never waits for a scan. */
export type ProjectIndexStatus = {
  /** `none`: nothing read yet. `reading`: the first read is running. `updating`: a read is refreshing `project`. */
  state: 'current' | 'none' | 'reading' | 'updating';
  project?: Project;
  completedUtc?: string;
  milliseconds?: number;
  error?: string
};

type CachedProject = {
  latest?: Project;
  latestStarted: number;
  completedAt: number;
  milliseconds: number;
  /** Saved files or Git state changed after the latest read began. */
  dirty: boolean;
  /** A caller asked for this project since the latest read began. */
  wanted: boolean;
  scans: number;
  running?: Promise<Project>;
  timer?: ReturnType<typeof setTimeout>;
  error?: string;
  failedAt: number
};

const quietMilliseconds = 1500;
const minimumSpacingMilliseconds = 5000;
const staleMilliseconds = 120000;
const retryMilliseconds = 30000;

const samePath = (left: string, right: string) => process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;

export function projectIntelligence(context: vscode.ExtensionContext) {
  const changed = new vscode.EventEmitter<void>();
  const statusChanged = new vscode.EventEmitter<void>();
  const watchedRepositories = new Set<GitRepository>();
  const cached = new Map<string, CachedProject>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let gitApi: GitApi | undefined;

  function invalidate(filesChanged: boolean) {
    // The last completed read stays available; the next request refreshes it in the background.
    if (filesChanged)
      for (const entry of cached.values())
        entry.dirty = true;
    if (timer)
      clearTimeout(timer);
    timer = setTimeout(() => changed.fire(), 350);
  }

  function git() {
    const extension = vscode.extensions.getExtension<{
      getAPI(version: 1): GitApi
    }>('vscode.git');
    if (!gitApi && extension?.isActive) {
      try {
        gitApi = extension.exports.getAPI(1);
        const watch = (repository: GitRepository) => {
          if (watchedRepositories.has(repository))
            return;
          watchedRepositories.add(repository);
          context.subscriptions.push(repository.state.onDidChange(() => invalidate(true)));
        };
        for (const repository of gitApi.repositories)
          watch(repository);
        if (gitApi.onDidOpenRepository)
          context.subscriptions.push(gitApi.onDidOpenRepository(repository => {
            watch(repository);
            invalidate(true);
          }));
      } catch {
        gitApi = undefined;
      }
    }
    return gitApi;
  }

  function changesFor(uri: vscode.Uri) {
    const repository = git()?.repositories.find(item => samePath(item.rootUri.fsPath, uri.fsPath));
    if (!repository)
      return undefined;
    const results = new Map<string, ProjectChange>();
    const groups = [
      { items: repository.state.indexChanges, type: 'Staged' },
      { items: repository.state.workingTreeChanges, type: 'Working tree' },
      { items: repository.state.untrackedChanges ?? [], type: 'Untracked' }
    ];
    for (const { items, type } of groups) {
      for (const file of items) {
        if (file.uri.scheme !== 'file')
          continue;
        const path = relative(uri.fsPath, file.uri.fsPath).split(sep).join('/');
        if (!path || path.startsWith('../') || path === '..' || projectPathExcluded(path))
          continue;
        const original = file.originalUri && relative(uri.fsPath, file.originalUri.fsPath).split(sep).join('/');
        if (original && original !== path && original !== '..' && !original.startsWith('../') && !projectPathExcluded(original))
          results.set(original, { path: original, status: 'Previous name' });
        const previous = results.get(path)?.status;
        results.set(path, { path, status: previous && previous !== type ? previous + ' · ' + type : type });
      }
    }
    return [...results.values()].sort((left, right) => left.path.localeCompare(right.path));
  }

  function entryFor(key: string): CachedProject {
    let entry = cached.get(key);
    if (!entry) {
      // Each entry holds a project's source text, so only a few are kept. Idle entries go first.
      if (cached.size >= 4) {
        const idle = [...cached].find(([, item]) => !item.scans && !item.timer);
        if (idle)
          cached.delete(idle[0]);
      }
      entry = { latestStarted: 0, completedAt: 0, milliseconds: 0, dirty: false, wanted: false, scans: 0, failedAt: 0 };
      cached.set(key, entry);
    }
    return entry;
  }

  async function scan(root: string, entry: CachedProject, reuse: boolean): Promise<Project> {
    startObserving();
    const began = Date.now();
    entry.dirty = false;
    entry.wanted = false;
    entry.scans++;
    const run = scanProject(root, reuse ? entry.latest : undefined);
    entry.running = run;
    statusChanged.fire();
    try {
      const result = await run;
      if (began >= entry.latestStarted) {
        entry.latest = result;
        entry.latestStarted = began;
        entry.completedAt = Date.now();
        entry.milliseconds = entry.completedAt - began;
        entry.error = undefined;
      }
      return result;
    } catch (error) {
      entry.error = error instanceof Error ? error.message : 'The project could not be read.';
      entry.failedAt = Date.now();
      throw error;
    } finally {
      entry.scans--;
      if (entry.running === run)
        entry.running = undefined;
      statusChanged.fire();
    }
  }

  /** Refresh a project after a quiet moment. Refreshes are spaced by how long the project takes to read. */
  function revalidate(root: string, entry: CachedProject, immediately = false): void {
    if (entry.scans || entry.timer && !immediately)
      return;
    if (entry.timer)
      clearTimeout(entry.timer);
    const spacing = Math.max(minimumSpacingMilliseconds, entry.milliseconds * 3);
    const wait = immediately ? 0 : Math.max(quietMilliseconds, entry.completedAt + spacing - Date.now());
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      const before = entry.latest?.index.identity;
      void scan(root, entry, true).then(result => {
        if (result.index.identity !== before)
          invalidate(false);
        if (entry.dirty && entry.wanted)
          revalidate(root, entry);
      }, () => undefined);
    }, wait);
    statusChanged.fire();
  }

  function trustedFolder(uri: vscode.Uri): boolean {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    return vscode.workspace.isTrusted && Boolean(folder) && uri.scheme === 'file' && samePath(folder!.uri.fsPath, uri.fsPath);
  }

  /**
   * The project's index. A completed read is returned at once and refreshed in the background when saved files
   * changed; `fresh` reads every file again and waits, for results that qualify evidence.
   */
  async function load(uri: vscode.Uri, fresh = false): Promise<Project> {
    if (!trustedFolder(uri))
      throw new Error('Open a trusted local project folder.');
    const entry = entryFor(uri.toString());
    if (fresh)
      return scan(uri.fsPath, entry, false);
    entry.wanted = true;
    if (entry.latest) {
      if (entry.dirty || Date.now() - entry.completedAt > staleMilliseconds)
        revalidate(uri.fsPath, entry);
      return entry.latest;
    }
    return entry.running ?? scan(uri.fsPath, entry, false);
  }

  /** Start reading a project without waiting for it. A read that just failed is not repeated until `refresh` or a pause. */
  function warm(uri: vscode.Uri): void {
    const entry = cached.get(uri.toString());
    if (entry && !entry.latest && entry.error && Date.now() - entry.failedAt < retryMilliseconds)
      return;
    void load(uri).catch(() => undefined);
  }

  /** Read a project again now, because the developer asked. Unchanged files are reused. */
  function refresh(uri: vscode.Uri): void {
    if (!trustedFolder(uri))
      return;
    const entry = entryFor(uri.toString());
    entry.error = undefined;
    entry.wanted = true;
    if (entry.latest)
      revalidate(uri.fsPath, entry, true);
    else if (!entry.scans)
      void scan(uri.fsPath, entry, false).catch(() => undefined);
  }

  /** What is known about a project's index now, without starting or waiting for a read. */
  function status(uri: vscode.Uri): ProjectIndexStatus {
    const entry = cached.get(uri.toString());
    if (!entry)
      return { state: 'none' };
    const busy = Boolean(entry.scans || entry.timer);
    if (!entry.latest)
      return { state: busy ? 'reading' : 'none', error: busy ? undefined : entry.error };
    return { state: busy ? 'updating' : 'current', project: entry.latest, completedUtc: new Date(entry.completedAt).toISOString(), milliseconds: entry.milliseconds };
  }

  let observing = false;
  function startObserving() {
    if (observing) return;
    const watcher = vscode.workspace.createFileSystemWatcher('**/*');
    observing = true;
    const onFile = (uri: vscode.Uri) => {
      const folder = vscode.workspace.getWorkspaceFolder(uri);
      if (folder && uri.scheme === 'file') {
        const path = relative(folder.uri.fsPath, uri.fsPath).split(sep).join('/');
        if (!projectPathExcluded(path))
          invalidate(true);
      }
    };
    context.subscriptions.push(watcher, watcher.onDidCreate(onFile), watcher.onDidChange(onFile), watcher.onDidDelete(onFile));
  }

  async function inspect(uri: vscode.Uri, question = '', fresh = false) {
    const project = await load(uri, fresh);
    const changes = changesFor(uri);
    return { project, report: investigateProject(project.index, question, changes), gitAvailable: changes !== undefined, changeCount: changes?.length };
  }

  context.subscriptions.push(changed, statusChanged, {
    dispose() {
      if (timer)
        clearTimeout(timer);
      for (const entry of cached.values())
        if (entry.timer)
          clearTimeout(entry.timer);
    }
  });
  return { changed: changed.event, changesFor, inspect, load, invalidate, refresh, startObserving, status, statusChanged: statusChanged.event, warm };
}

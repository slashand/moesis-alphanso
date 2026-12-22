import { createHash, randomUUID } from 'node:crypto';
import * as vscode from 'vscode';

/**
 * What the account service is told about a project for the Free allowance: the kind of identity and a SHA-256 digest
 * of it. The repository address, folder name and path stay on this computer.
 */
export type PortableProjectIdentity = {
  kind: 'repository' | 'local';
  digest: string
};

type GitApi = {
  readonly state: 'initialized' | 'uninitialized';
  readonly onDidChangeState: vscode.Event<'initialized' | 'uninitialized'>;
  getRepository(uri: vscode.Uri): {
    state: {
      remotes: readonly {
        name: string;
        fetchUrl?: string;
        pushUrl?: string
      }[]
    }
  } | null
};

type GitExtension = {
  readonly enabled: boolean;
  getAPI(version: 1): GitApi
};

const gitWait = 15000;
const localIdentitiesKey = 'moesis.freeProject.localIdentities.v1';

/**
 * The repository address without its scheme, credentials, port or `.git` suffix, in lower case, so the same
 * repository cloned over HTTPS or SSH, or into another folder, names the same project. Undefined when it is not an
 * address this can read.
 */
export function normalizedRemote(address: string): string | undefined {
  const value = address.trim();
  const scp = /^[^@/\s]+@([^:/\s]+):(.+)$/.exec(value);
  let host: string;
  let path: string;
  if (scp && !value.includes('://')) {
    host = scp[1]!;
    path = scp[2]!;
  } else {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return undefined;
    }
    if (!['https:', 'http:', 'ssh:', 'git:'].includes(url.protocol))
      return undefined;
    host = url.hostname;
    path = decodeURIComponent(url.pathname);
  }
  const cleaned = path.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/i, '');
  if (!host || !cleaned || cleaned.split('/').some(part => !part || part === '..'))
    return undefined;
  return `${host}/${cleaned}`.toLowerCase();
}

/** VS Code Git once it has finished looking for repositories. Undefined when Git is turned off or missing. */
async function readyGit(): Promise<GitApi | undefined> {
  const extension = vscode.extensions.getExtension<GitExtension>('vscode.git');
  const git = extension && (extension.isActive ? extension.exports : await extension.activate().then(exports => exports, () => undefined));
  if (!git?.enabled)
    return undefined;
  const api = git.getAPI(1);
  if (api.state !== 'initialized')
    await new Promise<void>((resolve, reject) => {
      const finish = (settle: () => void) => {
        clearTimeout(timer);
        listening.dispose();
        settle();
      };
      const timer = setTimeout(() => finish(() => reject(new Error('VS Code is still looking for the Git repository of this project. Try again in a moment.'))), gitWait);
      const listening = api.onDidChangeState(state => {
        if (state === 'initialized')
          finish(resolve);
      });
    });
  return api;
}

/**
 * The identity of the project in `folder`: its `origin` remote (or its first remote) when VS Code Git knows one, else a
 * random identity this editor generated for the folder and keeps in its own storage. A local identity does not follow
 * the folder to another computer; moving it is a recovery through support. It is never chosen while Git is still looking
 * for repositories, because the project could then be taken for another one.
 */
export async function portableProjectIdentity(context: vscode.ExtensionContext, folder: vscode.Uri, folderIdentity: string): Promise<PortableProjectIdentity> {
  const remotes = (await readyGit())?.getRepository(folder)?.state.remotes ?? [];
  const remote = [...remotes].sort((left, right) => Number(right.name === 'origin') - Number(left.name === 'origin'))
    .map(item => normalizedRemote(item.fetchUrl ?? item.pushUrl ?? '')).find(Boolean);
  if (remote)
    return { kind: 'repository', digest: createHash('sha256').update('repository\n' + remote).digest('hex') };
  const known = context.globalState.get<Record<string, string>>(localIdentitiesKey) ?? {};
  let local = known[folderIdentity];
  if (!local) {
    local = randomUUID();
    await context.globalState.update(localIdentitiesKey, { ...known, [folderIdentity]: local });
  }
  return { kind: 'local', digest: createHash('sha256').update('local\n' + local).digest('hex') };
}

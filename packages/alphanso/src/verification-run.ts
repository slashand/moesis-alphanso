import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { readAssignmentClaimFile } from './assignment-claim-files.js';
import { verificationDirectory, verificationDisjoint, verificationHash, verificationToolchain, verificationTree } from './verification-input.js';
import type { VerificationScope } from './verification-input.js';

/** Supported effect definitions. Test observations require a fresh native runner. */
export type RegisteredVerification = 'typescript-compile.v1' | 'node-test.v1' | 'typescript-solution.v1' | 'node-solution-test.v1';

/** Supported exact operations for pinned plans. */
export const registeredDefinitions: readonly RegisteredVerification[] = ['typescript-compile.v1', 'node-test.v1', 'typescript-solution.v1', 'node-solution-test.v1'];

/** Exact identities and bounded execution context observed by the local verification host. */
export interface VerificationHost {
  readonly repository: string;
  readonly storage: string;
  readonly toolchain: string;
}

const agentPath = join(__dirname, 'verification-compiler-agent.js');
const solutionPath = join(__dirname, 'verification-solution-agent.js');

function run(root: string, args: readonly string[]) {
  const started = performance.now();
  const env = { PATH: '', TZ: 'UTC', LANG: 'C', ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}) };
  const result = spawnSync(process.execPath, ['--permission', `--allow-fs-read=${root}`, `--allow-fs-read=${root}/*`, ...args], {
    cwd: root, env, timeout: 45000, maxBuffer: 5 * 1024 * 1024, windowsHide: true, encoding: 'utf8'
  });
  if (result.error || result.signal || result.status === null) {
    throw new Error('Registered verification did not reach an independently observed terminal result.');
  }
  return { code: result.status, stdout: result.stdout, stderr: result.stderr, milliseconds: Math.round(performance.now() - started) };
}

/** Execute one authorized check over a detached, complete project and fixed toolchain projection. */
export function runRegisteredVerification(host: VerificationHost, scope: VerificationScope, definition: RegisteredVerification,
  observation: ReturnType<typeof verificationObservation>, expectedArtifact?: string) {
  if (!observation.ready || !registeredDefinitions.includes(definition) ||
    scope.layout && (!observation.source.workspace || !['typescript-solution.v1', 'node-solution-test.v1'].includes(definition))) {
    throw new Error('The required Node or registered toolchain is unavailable.');
  }
  const storage = verificationDirectory(host.storage);
  verificationDisjoint(storage, verificationDirectory(host.repository));
  verificationDisjoint(storage, verificationDirectory(host.toolchain));
  const root = mkdtempSync(join(storage, 'verify-'));
  const owner = randomUUID();
  const marker = join(root, 'OWNERSHIP');
  writeFileSync(marker, owner, { flag: 'wx', mode: 0o600 });
  let settled = false;
  try {
    for (const file of [...observation.source.files, ...observation.tools.entries]) {
      const path = join(root, file.path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, file.bytes, { flag: 'wx', mode: 0o600 });
    }
    const workspace = observation.source.workspace;
    if (workspace) {
      for (const item of workspace.packages) {
        const target = join(root, 'project', item.path);
        const link = join(root, 'project', 'node_modules', item.name);
        mkdirSync(dirname(link), { recursive: true });
        symlinkSync(process.platform === 'win32' ? target : relative(dirname(link), target), link, process.platform === 'win32' ? 'junction' : 'dir');
        if (realpathSync.native(link) !== target) {
          throw new Error('A generated workspace link did not resolve within the sealed projection.');
        }
      }
    }
    const agent = join(root, 'compiler.cjs');
    const dist = join(root, 'project', 'dist');
    mkdirSync(dist);
    const solution = definition === 'typescript-solution.v1' || definition === 'node-solution-test.v1';
    writeFileSync(agent, readFileSync(solution ? solutionPath : agentPath), { flag: 'wx', mode: 0o600 });
    const emit = definition === 'node-test.v1' || definition === 'node-solution-test.v1';
    const compiler = run(root, [...solution ? [`--allow-fs-write=${join(root, 'project')}`] : emit ? [`--allow-fs-write=${dist}`] : [], agent, emit ? 'emit' : 'check']);
    if (compiler.code !== 0) {
      throw new Error(`The compiler process did not produce a usable observation. ${compiler.stderr.trim().slice(0, 320)}`);
    }
    const result = JSON.parse(compiler.stdout) as {
      declarationFiles?: readonly {
        bytes: number;
        path: string;
        sha256: string
      }[];
      diagnostics: unknown[];
      links: unknown[];
      passed: boolean;
      reads: string[]
    };
    if (typeof result.passed !== 'boolean' || !Array.isArray(result.diagnostics) || !Array.isArray(result.links) || !Array.isArray(result.reads)) {
      throw new Error('The compiler response could not be verified.');
    }
    const artifactSha256 = solution && result.passed && result.declarationFiles?.length ? verificationHash(result.declarationFiles) : undefined;
    const artifactMatched = expectedArtifact !== undefined ? artifactSha256 === expectedArtifact : undefined;
    if (solution && result.passed && !artifactSha256 || definition === 'node-solution-test.v1' && expectedArtifact === undefined) {
      throw new Error('The solution observation is missing a registered declaration artifact boundary.');
    }
    let tests: {
      diagnostics: string[];
      executed: number;
      failed: number;
      milliseconds: number;
      outputSha256: string;
      skipped: number;
      todo: number
    } | undefined;
    if (emit && result.passed && artifactMatched !== false) {
      const execution = run(root, ['--test', '--test-isolation=none', '--test-reporter=tap', `project/${scope.test}`]);
      const metric = (name: string) => Number(new RegExp(`^# ${name} (\\d+)\\s*$`, 'm').exec(execution.stdout)?.[1]);
      const executed = metric('tests'), failed = metric('fail'), skipped = metric('skipped'), todo = metric('todo');
      if (![executed, failed, skipped, todo].every(Number.isSafeInteger) || executed === 0 || ![0, 1].includes(execution.code)) {
        writeFileSync(join(root, 'unexpected-test.stdout'), execution.stdout, { flag: 'wx' });
        writeFileSync(join(root, 'unexpected-test.stderr'), execution.stderr, { flag: 'wx' });
        throw new Error('The native runner did not return a recognized test result.');
      }
      tests = {
        executed, failed, skipped, todo, milliseconds: execution.milliseconds, outputSha256: verificationHash(execution.stdout),
        diagnostics: execution.stdout.replaceAll(root, '<projection>').split(/\r?\n/).filter(line => /^not ok|^\s+error:/.test(line)).slice(0, 12).map(line => line.slice(0, 320))
      };
    }
    settled = true;
    const passed = result.passed && (!emit || Boolean(tests && !tests.failed && !tests.skipped && !tests.todo));
    return {
      passed, compiler: result, tests, ...(workspace ? { workspace } : {}), ...(artifactSha256 ? { artifactSha256 } : {}),
      ...(artifactMatched === undefined ? {} : { artifactMatched }),
      metrics: {
        processes: tests ? 2 : 1, milliseconds: compiler.milliseconds + (tests?.milliseconds ?? 0),
        sourceBytes: observation.source.bytes, toolchainBytes: observation.tools.bytes
      }
    };
  } finally {
    if (settled && realpathSync.native(root) === root && dirname(root) === storage && existsSync(marker) &&
      readFileSync(marker, 'utf8') === owner) {
      rmSync(root, { recursive: true, maxRetries: 3, retryDelay: 100 });
    }
  }
}

/** Runtime and implementation identity used to establish exact worker placement and reuse eligibility. */
export function verificationEnvironment(): string {
  return verificationHash({
    node: process.version, v8: process.versions.v8, platform: process.platform, architecture: process.arch,
    runtime: verificationHash(readAssignmentClaimFile(process.execPath, 256 * 1024 * 1024)),
    runner: verificationHash(readFileSync(__filename)), compilerAgent: verificationHash(readFileSync(agentPath)),
    solutionAgent: verificationHash(readFileSync(solutionPath)),
    inputAdapter: verificationHash(readFileSync(join(__dirname, 'verification-input.js'))),
    protocol: verificationHash(readFileSync(join(__dirname, 'verification-queue.js'))),
    workspaceAdapter: verificationHash(readFileSync(join(__dirname, 'verification-workspaces.js'))),
    permission: 'node26-no-network-no-child', locale: 'C', timezone: 'UTC'
  });
}

/** Assess the current exact source closure and toolchain prior to any check execution. */
export function verificationObservation(host: Pick<VerificationHost, 'repository' | 'toolchain'>, scope: VerificationScope) {
  const source = verificationTree(host.repository, scope);
  const tools = verificationToolchain(host.toolchain);
  return {
    source, tools, environment: verificationEnvironment(),
    ready: !source.workspaceIssue && tools.sha256 === scope.toolchainSha256 && Number(process.versions.node.split('.')[0]) >= 26
  };
}

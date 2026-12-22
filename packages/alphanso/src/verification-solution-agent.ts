import { createHash } from 'node:crypto';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type * as TypeScript from 'typescript';

type ResolvableProgram = TypeScript.Program & {
  forEachResolvedModule(callback: (resolution: TypeScript.ResolvedModuleWithFailedLookupLocations, name: string, mode: number | undefined, from: string) => void): void;
};

const ts = require('./node_modules/typescript/lib/typescript.js') as typeof TypeScript;
const root = process.cwd();
const project = join(root, 'project');

function contained(base: string, path: string): boolean {
  const name = relative(base, resolve(path));
  return !isAbsolute(name) && name !== '..' && !name.startsWith(`..${sep}`);
}

function display(path: string): string {
  return contained(root, path) ? relative(root, path).split(sep).join('/') : 'outside-projection';
}

function execute() {
  const diagnostics: TypeScript.Diagnostic[] = [];
  const declarations = new Set<string>();
  const projects = new Map<string, string[]>();
  const built: string[] = [];
  const reads = new Set<string>();
  const links: {
    from: string;
    mode: number | undefined;
    specifier: string;
    to: string | null
  }[] = [];
  let linkCount = 0;
  const host: TypeScript.System = {
    ...ts.sys,
    newLine: '\n',
    fileExists: path => contained(root, path) && ts.sys.fileExists(path),
    directoryExists: path => contained(root, path) && ts.sys.directoryExists(path),
    getDirectories: path => contained(root, path) ? ts.sys.getDirectories(path) : [],
    readDirectory: (path, ...args) => contained(root, path) ? ts.sys.readDirectory(path, ...args) : [],
    readFile: path => {
      const bytes = contained(root, path) ? ts.sys.readFile(path) : undefined;
      if (bytes !== undefined) {
        reads.add(display(path));
      }
      return bytes;
    },
    realpath: path => contained(root, path) ? ts.sys.realpath?.(path) ?? path : path,
    writeFile: (path, bytes, bom) => {
      const name = display(path);
      if (!contained(project, path) || !name.split('/').includes('dist') || !/\.(?:[cm]?js|[cm]?ts|tsbuildinfo|map)$/.test(name)) {
        throw new Error('A solution output was outside the registered dist boundary.');
      }
      ts.sys.writeFile(path, bytes, bom);
      if (/\.d\.[cm]?ts$/.test(name)) {
        declarations.add(path);
      }
    }
  };
  const builder = ts.createSolutionBuilderHost(host, undefined, diagnostic => diagnostics.push(diagnostic), () => { });
  builder.getParsedCommandLine = path => {
    if (!contained(project, path) || projects.size >= 32 && !projects.has(display(path))) {
      throw new Error('A referenced project is outside the bounded solution.');
    }
    const options = ts.getParsedCommandLineOfConfigFile(path, {}, {
      ...host, onUnRecoverableConfigFileDiagnostic: diagnostic => diagnostics.push(diagnostic)
    });
    if (options?.fileNames.some(file => !contained(project, file)) || options?.options.plugins !== undefined ||
      options?.options.outFile || options?.options.emitDeclarationOnly || options?.options.noEmit || options?.options.noCheck) {
      throw new Error('The referenced project has unsupported source, plugin or emission settings.');
    }
    const references = options?.projectReferences?.map(reference => ts.resolveProjectReferencePath(reference)) ?? [];
    if (references.some(reference => !contained(project, reference))) {
      throw new Error('A project reference is outside the sealed source projection.');
    }
    if (options && options.options.newLine === undefined) {
      options.options.newLine = ts.NewLineKind.LineFeed;
    }
    projects.set(display(path), references.map(display));
    return options;
  };
  builder.afterProgramEmitAndDiagnostics = state => {
    const program = state.getProgram() as ResolvableProgram;
    const config = program.getCompilerOptions().configFilePath;
    if (typeof config === 'string') {
      built.push(display(config));
    }
    program.forEachResolvedModule(({ resolvedModule }, specifier, mode, from) => {
      if (contained(project, from)) {
        linkCount++;
        if (links.length < 2048) {
          links.push({ from: display(from), specifier, mode, to: resolvedModule ? display(resolvedModule.resolvedFileName) : null });
        }
      }
    });
  };
  const compiler = ts.createSolutionBuilder(builder, [join(project, 'tsconfig.json')], { force: true, stopBuildOnErrors: true });
  const result = compiler.build();
  const passed = result === ts.ExitStatus.Success && diagnostics.every(item => item.category !== ts.DiagnosticCategory.Error);
  const declarationFiles = [...declarations].map(path => {
    const bytes = require('node:fs').readFileSync(path) as Buffer;
    return { path: display(path), bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if (passed && (!built.length || !declarationFiles.length)) {
    throw new Error('A supported solution must build and emit declarations.');
  }
  return {
    compiler: ts.version, passed, built, projects: [...projects].map(([config, references]) => ({ config, references })),
    declarationFiles, links, linkCount, reads: [...reads].sort(), diagnostics: diagnostics.slice(0, 24).map(item => ({
      path: item.file ? display(item.file.fileName) : 'tsconfig.json', code: item.code,
      line: item.file && item.start !== undefined ? item.file.getLineAndCharacterOfPosition(item.start).line + 1 : null,
      message: ts.flattenDiagnosticMessageText(item.messageText, ' ').split(root).join('<projection>').slice(0, 480)
    }))
  };
}

try {
  process.stdout.write(JSON.stringify(execute()));
} catch (error) {
  process.stderr.write(error instanceof Error ? error.message.split(root).join('<projection>').slice(0, 480) : 'Solution builder interrupted.');
  process.exitCode = 1;
}

import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type * as TypeScript from 'typescript';

interface ModuleObservation {
  readonly from: string;
  readonly mode: number | undefined;
  readonly specifier: string;
  readonly to: string | null;
}

const ts = require('./node_modules/typescript/lib/typescript.js') as typeof TypeScript;
const root = process.cwd();
const project = join(root, 'project');
const destination = join(project, 'dist');
const resolvedFiles = new Set<string>();

function compile() {
  const setup: TypeScript.Diagnostic[] = [];
  const host: TypeScript.ParseConfigFileHost = {
    ...ts.sys,
    fileExists: path => contained(root, path) && ts.sys.fileExists(path),
    readFile: path => contained(root, path) ? ts.sys.readFile(path) : undefined,
    readDirectory: (path, ...args) => contained(root, path) ? ts.sys.readDirectory(path, ...args) : [],
    onUnRecoverableConfigFileDiagnostic: diagnostic => setup.push(diagnostic)
  };
  const config = ts.getParsedCommandLineOfConfigFile(join(project, 'tsconfig.json'), {}, host);
  const diagnostics = [...setup, ...config?.errors ?? []];
  const links: ModuleObservation[] = [];
  const symbols: {
    from: string;
    name: string;
    target: string
  }[] = [];
  if (config && !diagnostics.length && !config.projectReferences?.length && !Array.isArray(config.options.plugins) &&
    config.fileNames.length && config.fileNames.every(path => contained(project, path))) {
    const emit = process.argv[2] === 'emit';
    const options = {
      ...config.options, outDir: destination, declarationDir: config.options.declaration ? destination : undefined, incremental: false, composite: false,
      tsBuildInfoFile: undefined, noEmit: !emit, noEmitOnError: true
    };
    const compiler = ts.createCompilerHost(options);
    const read = compiler.readFile.bind(compiler);
    const exists = compiler.fileExists.bind(compiler);
    compiler.readFile = path => {
      const value = contained(root, path) ? read(path) : undefined;
      if (value !== undefined) {
        resolvedFiles.add(display(path));
      }
      return value;
    };
    compiler.fileExists = path => contained(root, path) && exists(path);
    compiler.directoryExists = path => contained(root, path) && ts.sys.directoryExists(path);
    compiler.getDirectories = path => contained(root, path) ? ts.sys.getDirectories(path) : [];
    compiler.realpath = path => contained(root, path) ? ts.sys.realpath?.(path) ?? path : path;
    compiler.writeFile = (path, bytes, bom) => {
      if (!contained(destination, path) || dirname(path) === path) {
        throw new Error('TypeScript requested an output outside the registered destination.');
      }
      ts.sys.writeFile(path, bytes, bom);
    };
    const program = ts.createProgram(config.fileNames, options, compiler) as TypeScript.Program & {
      forEachResolvedModule(callback: (resolution: TypeScript.ResolvedModuleWithFailedLookupLocations, name: string, mode: number | undefined, from: string) => void): void;
    };
    diagnostics.push(...ts.getPreEmitDiagnostics(program));
    program.forEachResolvedModule(({ resolvedModule }, specifier, mode, from) => {
      if (contained(project, from)) {
        links.push({ from: display(from), specifier, mode, to: resolvedModule ? display(resolvedModule.resolvedFileName) : null });
      }
    });
    const checker = program.getTypeChecker();
    for (const source of program.getSourceFiles().filter(file => contained(project, file.fileName))) {
      for (const statement of source.statements) {
        if (!ts.isImportDeclaration(statement) || symbols.length >= 768) {
          continue;
        }
        const clause = statement.importClause;
        const named = clause?.namedBindings;
        const identifiers = [clause?.name, ...(named && ts.isNamedImports(named) ? named.elements.map(item => item.name) : [])];
        for (const identifier of identifiers) {
          const alias = identifier && checker.getSymbolAtLocation(identifier);
          if (identifier && alias && alias.flags & ts.SymbolFlags.Alias) {
            const declaration = checker.getAliasedSymbol(alias).declarations?.[0];
            if (declaration && symbols.length < 768) {
              symbols.push({ from: display(source.fileName), name: identifier.text, target: display(declaration.getSourceFile().fileName) });
            }
          }
        }
      }
    }
    if (emit && !diagnostics.some(item => item.category === ts.DiagnosticCategory.Error)) {
      const output = program.emit();
      diagnostics.push(...output.diagnostics);
      if (output.emitSkipped) {
        throw new Error('The registered compiler could not materialize test inputs.');
      }
    }
  } else if (!diagnostics.length) {
    throw new Error('The registered compiler requires a bounded single project without plugins or references.');
  }
  const errors = diagnostics.filter(item => item.category === ts.DiagnosticCategory.Error);
  const conditions = config ? {
    module: config.options.module ?? null, moduleResolution: config.options.moduleResolution ?? null,
    customConditions: config.options.customConditions ?? [], types: config.options.types ?? []
  } : null;
  return {
    compiler: ts.version, passed: errors.length === 0, conditions, linkCount: links.length,
    links: links.slice(0, 2048), symbols, reads: [...resolvedFiles].sort(), diagnostics: errors.slice(0, 24).map(item => ({
      path: item.file ? display(item.file.fileName) : 'tsconfig.json', code: item.code,
      line: item.file && item.start !== undefined ? item.file.getLineAndCharacterOfPosition(item.start).line + 1 : null,
      message: text(item.messageText)
    }))
  };
}

function contained(base: string, path: string): boolean {
  const name = relative(base, resolve(path));
  return !isAbsolute(name) && name !== '..' && !name.startsWith(`..${sep}`);
}

function display(path: string): string {
  return contained(root, path) ? relative(root, path).split(sep).join('/') : 'outside-projection';
}

function text(message: string | TypeScript.DiagnosticMessageChain): string {
  return ts.flattenDiagnosticMessageText(message, ' ').split(root).join('<projection>').replace(/[\r\n]/g, ' ').slice(0, 480);
}
try {
  process.stdout.write(JSON.stringify(compile()));
} catch (error) {
  process.stderr.write(error instanceof Error ? text(error.message) : 'Compiler adapter interrupted.');
  process.exitCode = 1;
}

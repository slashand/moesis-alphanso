import { posix } from 'node:path';
import type { ProjectIndex } from '@moesis/alphanso/project-intelligence';
import * as ts from 'typescript';

/** One place that calls a declaration of the same project, as the TypeScript compiler resolves it. */
export type ProjectCall = Readonly<{
  from: string;
  line: number;
  to: string;
  /** The line that declares what is called. */
  declared: number;
  name: string
}>;

export type ProjectCalls = Readonly<{
  identity: string;
  files: number;
  /** Files with a syntax error, whose calls can be incomplete. */
  broken: number;
  /** Calls whose declaration is outside the saved files or is not known, such as those of a library. */
  unresolved: number;
  calls: readonly ProjectCall[];
  scope: string
}>;

const lineOf = (source: ts.SourceFile, node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
const scripts = /\.[cm]?[jt]sx?$/i;
const scope = 'TypeScript and JavaScript only. Calls of libraries, calls by a computed name and what happens at run time do not appear.';

/**
 * Finds who calls what with the TypeScript compiler, from the indexed text alone. It reads no file, loads no plugin or
 * configuration of the project, and runs none of its code. The first use on a large project takes a moment.
 */
export function projectCalls(index: ProjectIndex): ProjectCalls {
  const texts = new Map<string, string>();
  const folders = new Set(['/']);
  for (const { path, text } of index.sources.values()) {
    if (!scripts.test(path))
      continue;
    texts.set(`/${path}`, text);
    for (let folder = posix.dirname(`/${path}`); folder !== '/'; folder = posix.dirname(folder))
      folders.add(folder);
  }
  const options: ts.CompilerOptions = {
    allowJs: true, checkJs: true, jsx: ts.JsxEmit.Preserve, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, noEmit: true, noLib: true, target: ts.ScriptTarget.ESNext, types: []
  };
  const parsed = new Map<string, ts.SourceFile>();
  const host: ts.CompilerHost = {
    directoryExists: folder => folders.has(folder), fileExists: file => texts.has(file), getCanonicalFileName: file => file, getCurrentDirectory: () => '/', getDefaultLibFileName: () => '/no-library.d.ts', getNewLine: () => '\n',
    readFile: file => texts.get(file), useCaseSensitiveFileNames: () => true, writeFile: () => undefined,
    getSourceFile(file, version) {
      const text = texts.get(file);
      if (text === undefined)
        return undefined;
      const known = parsed.get(file) ?? ts.createSourceFile(file, text, version, true);
      parsed.set(file, known);
      return known;
    },
    resolveModuleNameLiterals(literals, containing, _redirected, settings) {
      const references = index.outgoing.get(containing.slice(1)) ?? [];
      return literals.map(literal => {
        const found = ts.resolveModuleName(literal.text, containing, settings, host).resolvedModule;
        if (found)
          return { resolvedModule: found };
        // Packages of the same workspace have no installed copy here. The index already knows which file the line names. It
        // keeps one line for each pair of files, so every line with the same name counts.
        const lines = new Set(literals.filter(item => item.text === literal.text).map(item => lineOf(item.getSourceFile(), item)));
        const here = [...new Set(references.filter(item => lines.has(item.line) && scripts.test(item.target)).map(item => item.target))];
        return { resolvedModule: here.length === 1 ? { extension: posix.extname(here[0]) as ts.Extension, isExternalLibraryImport: false, resolvedFileName: `/${here[0]}` } : undefined };
      });
    }
  };
  const program = ts.createProgram([...texts.keys()], options, host);
  const checker = program.getTypeChecker();
  const calls = new Map<string, ProjectCall>();
  let broken = 0;
  let unresolved = 0;

  function note(source: ts.SourceFile, node: ts.CallExpression | ts.NewExpression): void {
    const declaration = checker.getResolvedSignature(node)?.declaration;
    const target = declaration?.getSourceFile();
    if (!declaration || !target || target.isDeclarationFile) {
      unresolved++;
      return;
    }
    // A function kept in a constant is known by the name of the constant.
    const holder = ts.isArrowFunction(declaration) || ts.isFunctionExpression(declaration) ? declaration.parent : declaration;
    const { name } = holder as {
      name?: ts.Node
    };
    const call = {
      from: source.fileName.slice(1), line: lineOf(source, node), to: target.fileName.slice(1), declared: lineOf(target, declaration),
      name: name && ts.isIdentifier(name) ? name.text : ts.isConstructorDeclaration(declaration) ? declaration.parent.name?.text ?? 'constructor' : '(unnamed)'
    };
    calls.set(JSON.stringify(Object.values(call)), call);
  }

  for (const source of program.getSourceFiles()) {
    if (source.isDeclarationFile)
      continue;
    if (program.getSyntacticDiagnostics(source).length)
      broken++;
    const pending: ts.Node[] = [source];
    while (pending.length) {
      const node = pending.pop()!;
      if (ts.isCallExpression(node) || ts.isNewExpression(node))
        note(source, node);
      ts.forEachChild(node, child => {
        pending.push(child);
      });
    }
  }
  return { identity: index.identity, files: texts.size, broken, unresolved, scope, calls: [...calls.values()].sort((left, right) => left.from.localeCompare(right.from) || left.line - right.line) };
}

/** The calls from or to one file, or of everything that has one name. */
export const callsOf = ({ calls }: ProjectCalls, target: string): ProjectCall[] => calls.filter(item => item.name === target || item.to === target || item.from === target);

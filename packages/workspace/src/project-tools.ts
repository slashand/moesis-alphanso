#!/usr/bin/env node
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import {
  AgentActivityStore, AgentTurnStore, EngineeringStore, FailureHistory, checkStandings, criterionStandings, crossProjectDependencies, decideSignedVerdict, dependencyReview, editOverlaps, observeProject, processingReview, projectContext,
  projectEvidenceState, projectImpact, projectKnowledge, projectReference, releaseEvidence, resolveProjectHome, reviewPriorities, sameSpace, searchInvestigations, verdictRubric, workLessons
} from '@moesis/alphanso/project-workspace';
import type { ProjectKnowledge, ProjectReference, RetainedRun, VerdictPlan } from '@moesis/alphanso/project-workspace';
import type { ProjectCalls } from './project-calls.js';
import { projectHistory } from './project-history.js';
import { inspection, inspections } from './project-inspection.js';
import { scanProject } from './project-source.js';
import type { ProjectScan } from './project-source.js';
import { reviewPush } from './push-state.js';
import { WorkFactsReader } from './work-facts.js';

type Arguments = Readonly<Record<string, unknown>>;

type Tool = {
  name: string;
  description: string;
  properties: Record<string, object>;
  required: string[];
  run(input: Arguments): Promise<unknown>
};

const protocols = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const maximumLine = 64 * 1024;
const maximumResult = 24 * 1024;
const maximumHook = 1024 * 1024;
const maximumDocument = 1024 * 1024;
/** Tools of an agent that write one file, as its hook reports them. */
const writing = new Set(['Edit', 'MultiEdit', 'NotebookEdit', 'Write', 'apply_patch', 'edit', 'replace_in_file', 'write_file', 'write_to_file']);

/**
 * Read-only knowledge about one saved project for any coding agent. It reads the saved files and the records that Alphanso
 * keeps on this computer. It runs nothing, changes nothing, makes no request, and returns names and lines instead of source.
 */
function projectTools(root: string, home: string): readonly Tool[] {
  const store = new EngineeringStore(home);
  const history = new FailureHistory();
  const facts = new WorkFactsReader();
  let scan: ProjectScan | undefined;
  let reading: Promise<ProjectScan> | undefined;
  let project: Promise<ProjectReference> | undefined;
  let known: ProjectKnowledge | undefined;
  let calls: ProjectCalls | undefined;

  /** The project as it is saved now. Files with the same size and times are not read again. */
  async function load() {
    reading ??= scanProject(root, scan).finally(() => {
      reading = undefined;
    });
    scan = await reading;
    project ??= projectReference(root);
    return { index: scan.index, project: await project };
  }

  /** Briefs and cards of the current state. A question that was answered before for the same state costs a few bytes. */
  async function knowledge(): Promise<ProjectKnowledge> {
    const { index } = await load();
    if (known?.version !== index.identity.slice(0, 16))
      known = projectKnowledge(index);
    return known;
  }

  const inside = (path: string) => (isAbsolute(path) ? relative(root, path) : path).split(sep).join('/').replace(/^\.\//, '');

  async function records() {
    const { index, project: reference } = await load();
    const { sessions } = await store.sessions.list(reference.identity);
    const runs: RetainedRun[] = (await Promise.all(sessions.map(session => Promise.all(session.evidence.map(async evidence => ({
      ...evidence, applicability: await projectEvidenceState(evidence, index), objective: session.objective, sessionId: session.id
    })))))).flat();
    return { index, project: reference, runs, sessions };
  }

  const text = (input: Arguments, name: string) => {
    const value = input[name];
    if (typeof value !== 'string' || !value.trim() || value.length > 1000)
      throw new Error(`Give "${name}" as text of 1 to 1000 characters.`);
    return value.trim();
  };

  return [
    {
      name: 'project_brief', description: 'Start here. The files to open for a question, with lines, callers, owners and a test, within a number of bytes. Give the tag of an earlier answer as "known" to learn that nothing changed.', required: ['query'],
      properties: {
        query: { type: 'string', maxLength: 1000 }, budget: { type: 'integer', minimum: 480, maximum: 8192 }, limit: { type: 'integer', minimum: 1, maximum: 20 }, known: { type: 'string', maxLength: 64 }, expand: { type: 'boolean', description: 'Also look for words that often mean the same.' }
      },
      async run(input) {
        const number = (name: string) => typeof input[name] === 'number' ? { [name]: input[name] } : {};
        return (await knowledge()).brief(text(input, 'query'), { ...number('budget'), ...number('limit'), ...(typeof input.known === 'string' ? { known: input.known } : {}), expand: input.expand === true });
      }
    }, {
      name: 'project_release', description: 'Compare a reported release discrepancy with the current saved sources, including provenance and the next unresolved check. No live requests.', required: ['query'],
      properties: { query: { type: 'string', maxLength: 20000 } },
      async run(input) {
        return releaseEvidence((await load()).index, text(input, 'query')) ?? { note: 'Give both sources and reported versions.' };
      }
    }, {
      name: 'project_card', description: 'One file of project_brief in detail: what it declares, what it uses, how many files reach it and the references from a test to it.', required: ['path'], properties: { path: { type: 'string', maxLength: 500 } },
      async run(input) {
        return (await knowledge()).card(inside(text(input, 'path')));
      }
    }, {
      name: 'project_wiki', description: 'Project areas or direct indexed children. Start at folder ".", follow folder paths, then use project_card for a file. Continue with next as offset and the same version.',
      required: [], properties: {
        area: { type: 'string', maxLength: 500 }, folder: { type: 'string', maxLength: 500 },
        offset: { type: 'integer', minimum: 0 }, version: { type: 'string', maxLength: 16 }
      },
      async run(input) {
        if (input.folder !== undefined && (typeof input.folder !== 'string' || input.area !== undefined) ||
          input.offset !== undefined && typeof input.offset !== 'number' || input.version !== undefined && typeof input.version !== 'string')
          throw new Error('Choose one area or folder. Use a numeric offset and the returned version to continue.');
        const facts = await knowledge();
        const area = typeof input.area === 'string' ? input.area.trim() || undefined : undefined;
        const areas = input.folder === undefined ? facts.areas(area) : [];
        // Keep logical areas intact. Older clients also pass a physical folder as the area selector.
        const folder = typeof input.folder === 'string' ? input.folder : !areas.length ? area : undefined;
        if (folder === undefined)
          return { version: facts.version, areas };
        const listing = facts.folder(folder, input.offset, input.version);
        return { areas, ...listing };
      }
    }, {
      name: 'project_health', description: 'Source files in the order in which a review gains most, and files to which nothing refers. Structural reasons only, never the chance of a defect.', required: [], properties: {},
      async run() {
        const { index } = await load();
        const ranked = reviewPriorities(index, (await projectHistory(root, index).catch(() => undefined))?.changes);
        return {
          review: ranked.slice(0, 12).map(({ area: _area, unreferenced: _unreferenced, ...item }) => item), unreferenced: ranked.filter(item => item.unreferenced).slice(0, 25).map(item => item.path),
          note: 'Loading by name and by configuration does not appear. Check before you remove a file.'
        };
      }
    }, {
      name: 'project_push_review', description: 'Before a push: the local work against origin as it was fetched last. Finds conflicts, removed names that are still used, new cycles, credentials and leftovers, measures the whole project before and after, and gives the order in which to read the changed files. Runs nothing and does not judge the logic.', required: [],
      properties: { base: { type: 'string', maxLength: 200, description: 'A branch of origin. The default branch when absent.' } },
      async run(input) {
        const { index } = await load();
        return reviewPush(root, index, input.base === undefined ? undefined : text(input, 'base'));
      }
    }, {
      name: 'project_calls', description: 'Who calls a function, class or file, as the TypeScript compiler resolves it. TypeScript and JavaScript only. The first use reads the whole project.', required: ['target'], properties: { target: { type: 'string', maxLength: 500 } },
      async run(input) {
        const target = inside(text(input, 'target'));
        const { index } = await load();
        const { callsOf, projectCalls } = await import('./project-calls.js');
        if (calls?.identity !== index.identity)
          calls = projectCalls(index);
        const found = callsOf(calls, target);
        return { total: found.length, calls: found.slice(0, 60), unresolvedInProject: calls.unresolved, scope: calls.scope };
      }
    }, {
      name: 'project_context', description: 'The longer form of project_brief: more declarations, consumers and uses for each file. Returns paths and lines, not source.', required: ['query'],
      properties: { query: { type: 'string', maxLength: 1000 }, limit: { type: 'integer', minimum: 1, maximum: 20 } },
      async run(input) {
        const { index } = await load();
        return projectContext(index, text(input, 'query'), typeof input.limit === 'number' ? input.limit : 8);
      }
    }, {
      name: 'project_impact', description: 'Show what depends on one saved file: parts, owners, tests that reach it, and the steps between.', required: ['path'], properties: { path: { type: 'string', maxLength: 500 } },
      async run(input) {
        const { index } = await load();
        return projectImpact(index, inside(text(input, 'path')));
      }
    }, {
      name: 'project_evidence', description: 'List the checks that ran for this project with their standing against the current files, what invalidated a result, and the requirements of recent objectives.', required: [], properties: {},
      async run() {
        const { index, runs, sessions } = await records();
        const standings = checkStandings(runs);
        return {
          checks: standings.slice(0, 40).map(({ changed, label, observedUtc, state }) => ({ label, state, observedUtc, ...(changed.length ? { changed: changed.slice(0, 8) } : {}) })),
          objectives: sessions.slice(0, 10).map(session => ({ objective: session.objective, requirements: criterionStandings(session.criteria ?? [], standings, index).map(({ reason, state, text: words }) => ({ text: words, state, reason })) })),
          note: 'Only "passed" and "failed" are results for the current files. A stale result says nothing about them. No entry means that Alphanso has not checked it.'
        };
      }
    }, {
      name: 'project_report', description: 'Show what the last finished message to a coding agent changed and affected, which earlier results it invalidated, what is verified now and which teams own the rest.', required: [], properties: {},
      async run() {
        const { project: reference } = await load();
        const { turns } = await new AgentTurnStore(home).list(reference.identity);
        const turn = [...turns].sort((left, right) => right.sentUtc.localeCompare(left.sentUtc)).find(item => item.finishedUtc && item.changed?.length);
        const report = turn && await facts.report({ kind: 'report', home, root, others: [], session: turn.session, turn: turn.id });
        return report ? { agent: turn.agent.label, finishedUtc: turn.finishedUtc, ...report } : { note: 'No message to an agent in Moesis has changed a file of this project yet.' };
      }
    }, {
      name: 'project_history', description: 'Search earlier objectives, decisions, failures and how they were resolved in this project.', required: ['query'], properties: { query: { type: 'string', maxLength: 1000 } },
      async run(input) {
        const { index, project: reference, runs, sessions } = await records();
        const query = text(input, 'query');
        const { turns } = await new AgentTurnStore(home).list(reference.identity);
        const episodes = await history.episodes(runs);
        const words = query.toLowerCase().split(/\s+/);
        const matches = (value: string) => words.some(word => word.length > 2 && value.toLowerCase().includes(word));
        return {
          objectives: searchInvestigations(index, sessions, query, 8).map(({ findings, invalidated, objective, observedUtc, question }) => ({ objective, question, observedUtc, invalidated, findings: findings.slice(0, 6).map(({ line, path, standing }) => ({ path, line, standing })) })),
          decisions: sessions.flatMap(session => (session.decisions ?? []).filter(note => note.scope === 'project' || matches(note.text)).map(note => ({ at: note.at, scope: note.scope, text: note.text, objective: session.objective }))).slice(0, 20),
          failures: episodes.filter(item => matches(`${item.label} ${item.message ?? ''} ${item.introduced?.join(' ') ?? ''} ${item.objective}`)).slice(0, 8)
            .map(({ failedUtc, introduced, label, message, resolved }) => ({ label, failedUtc, message, introducedWith: introduced?.slice(0, 8), resolved: resolved && { utc: resolved.utc, changed: resolved.changed.slice(0, 8) } })),
          lessons: workLessons(turns, episodes).slice(0, 8).map(({ text: lesson }) => lesson)
        };
      }
    }, {
      name: 'project_dependencies', description: 'Review the outside packages of this project: where each is used, what is unused or overlapping, and what the platform offers instead. Also shows where checks spend time.', required: [], properties: {},
      async run() {
        const { index, runs } = await records();
        const { overlapping, packages, total, unused, limits } = dependencyReview(index);
        const { chain, checks, repeatedMs, wide } = processingReview(index, runs);
        return { packages: packages.slice(0, 25), total, unused, overlapping, checks: checks.slice(0, 10), repeatedMs, widelyUsedFiles: wide, buildChain: chain, limits };
      }
    }, {
      name: 'project_consumers', description: 'Show which other projects on this computer depend on packages of this one, and which agents edited the same files in the last half hour.', required: [], properties: {},
      async run() {
        const { index, project: reference } = await load();
        const [portfolio, known] = await Promise.all([store.portfolio(), store.projects()]);
        const near = known.filter(item => item.identity !== reference.identity && sameSpace(portfolio, item.identity, reference.identity));
        const own = observeProject(index, await store.read(reference), {}, [], undefined, new Date().toISOString());
        const observed = await Promise.all(near.map(async item => ({ project: item, observation: (await store.read(item).catch(() => undefined))?.observation })));
        const consumers = crossProjectDependencies([{ project: reference, observation: own }, ...observed]).filter(item => item.provider.identity === reference.identity || item.consumer.identity === reference.identity);
        const activity = await new AgentActivityStore(home).list(reference.identity);
        return {
          links: consumers.slice(0, 40).map(({ agreement, consumer, consumerManifest, consumerObservedUtc, provider, providerPackage, providerVersion, requirement }) => ({ consumer: consumer.name, consumerManifest, consumerObservedUtc, provider: provider.name, package: providerPackage, version: providerVersion, requirement, agreement })),
          editedByAgents: activity.map(({ agent, files }) => ({ agent, files: Object.entries(files).slice(-10).map(([path, at]) => ({ path, at })) })), overlappingEdits: editOverlaps(activity),
          note: 'Other projects appear as they were when Moesis last saw them open.'
        };
      }
    }
  ];
}

const schemaOf = ({ description, name, properties, required }: Tool) => ({
  name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
});

/** Long lists lose their ends until the result fits, and the result says so. */
function bounded(value: unknown): string {
  let limit = 40;
  let result = JSON.stringify(value);
  while (Buffer.byteLength(result) > maximumResult && limit > 1) {
    limit = Math.floor(limit / 2);
    result = JSON.stringify({ ...JSON.parse(JSON.stringify(value, (_, item: unknown) => Array.isArray(item) ? item.slice(0, limit) : item)), shortened: true });
  }
  return Buffer.byteLength(result) <= maximumResult ? result : JSON.stringify({ shortened: true, note: 'The answer is too large. Ask project_brief for a narrower question.' });
}

/** Answers one message of the Model Context Protocol, or nothing for a notification. */
async function respond(tools: readonly Tool[], version: string, message: Record<string, unknown>): Promise<object | undefined> {
  const { id, method } = message;
  const params = (message.params ?? {}) as Record<string, unknown>;
  if (message.jsonrpc !== '2.0' || typeof method !== 'string')
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } };
  if (id === undefined)
    return undefined;
  const answer = (result: object) => ({ jsonrpc: '2.0', id, result });
  switch (method) {
    case 'initialize':
      return answer({
        protocolVersion: protocols.find(item => item === params.protocolVersion) ?? protocols[1], capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'alphanso-project', version },
        instructions: 'Ask project_brief first, then project_card or project_calls for one file, and open only the lines you need. Read-only facts about the saved project: where things are, what depends on them, which checks apply to the current files, and what went wrong before.'
      });
    case 'ping':
      return answer({});
    case 'tools/list':
      return answer({ tools: tools.map(schemaOf) });
    case 'tools/call': {
      const tool = tools.find(item => item.name === params.name);
      const input = params.arguments ?? {};
      if (!tool || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !Object.hasOwn(tool.properties, key)))
        return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown tool or argument' } };
      try {
        return answer({ content: [{ type: 'text', text: bounded(await tool.run(input as Arguments)) }] });
      } catch (error) {
        return answer({ isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : 'The project could not be read.' }] });
      }
    }
    default:
      return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
  }
}

/** Serves the tools over standard input and output until the agent closes them. */
async function serve(root: string, home: string): Promise<void> {
  const version = await readFile(join(__dirname, '..', 'package.json'), 'utf8').then(content => String(JSON.parse(content).version), () => '0');
  const tools = projectTools(root, home);
  const write = (value: object) => process.stdout.write(JSON.stringify(value) + '\n');
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    if (!line.trim())
      continue;
    let message: unknown;
    try {
      message = Buffer.byteLength(line) <= maximumLine ? JSON.parse(line) : undefined;
    } catch {
      message = undefined;
    }
    if (!message || typeof message !== 'object' || Array.isArray(message))
      write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    else
      void respond(tools, version, message as Record<string, unknown>).then(result => result && write(result));
  }
}

/**
 * Records that an agent edited a file, from what its own hook reports after the edit. It reads the file name and nothing
 * else, answers nothing, and ends without an error whatever happens, so it can never hold the agent up.
 */
async function observe(agent: string, root: string, home: string): Promise<void> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of process.stdin as AsyncIterable<Buffer>)
    if ((size += part.length) <= maximumHook)
      parts.push(part);
  const event = JSON.parse(Buffer.concat(parts).toString('utf8')) as Record<string, unknown>;
  const input = (event.tool_input ?? event.toolInput ?? {}) as Record<string, unknown>;
  const path = input.file_path ?? input.absolute_path ?? input.path ?? input.notebook_path;
  const session = event.session_id ?? event.sessionId ?? event.taskId;
  if (size > maximumHook || !writing.has(String(event.tool_name ?? event.toolName)) || typeof path !== 'string' || typeof session !== 'string' || !session)
    return;
  const local = relative(root, resolve(root, path)).split(sep).join('/');
  if (local && !local.startsWith('..') && !isAbsolute(local))
    await new AgentActivityStore(home).note((await projectReference(root)).identity, { agent, session, source: 'outside' }, [local]);
}

async function document(path: string | undefined, name: string): Promise<Buffer> {
  if (!path)
    throw new Error(`Give --${name} <file>.`);
  if ((await stat(path)).size > maximumDocument)
    throw new Error(`The file for --${name} is larger than 1 MB.`);
  return readFile(path);
}

/**
 * What an independent verifier and the person who trusts it need: the identity of the saved project, the identity of the
 * criteria, and the verdict of a signed report. Nothing of the project or of the report is run.
 */
async function verification(command: string, folder: string, option: (name: string) => string | undefined): Promise<unknown> {
  if (command === 'rubric') {
    const plan = JSON.parse((await document(folder, 'plan')).toString('utf8')) as VerdictPlan;
    if (!Array.isArray(plan?.criteria) || !plan.criteria.length)
      throw new Error('The plan has no criteria.');
    return { rubric: verdictRubric(plan), criteria: plan.criteria.length };
  }
  const { index } = await scanProject(resolve(folder));
  if (command === 'inventory')
    return { candidate: index.identity, files: index.paths.size, read: index.sources.size, partial: index.partial };
  const [plan, body, signature, publicKey] = await Promise.all(['plan', 'report', 'signature', 'key'].map(name => document(option(name), name)));
  const pin = option('pin');
  if (!pin)
    throw new Error('Give --pin with the fingerprint that the operator of the verifier gave you, not one from the same folder.');
  return decideSignedVerdict(JSON.parse(plan.toString('utf8')), index, { body, signature, publicKey: publicKey.toString('utf8'), pin });
}

const usage = `Read-only project knowledge for coding agents.
  project-tools mcp <project>                     Serve the tools over the Model Context Protocol
  project-tools <tool> <project> [--query|--path|--target|--area|--folder|--base text]  Print the result of one tool
  project-tools wiki <project> [--out file]       The project as a Markdown document
  project-tools contracts <project> <other> ...   Which of these projects relies on which
  project-tools guard <before> <after>            Ends with 1 when a route or a documented field was removed
  project-tools timings <project> <file.json>     Put measured durations beside their declarations
  project-tools compare <before.json> <after.json>  Compare two lists of durations
  project-tools digest <log> --exit <code>        Shorten the output of a program to what explains its end
  project-tools recover <log> <digest.json> <from> <to>  Read lines that a digest left out
  project-tools facts <project> --commit <id>     Print owners, tests and imports of one commit, for a review service
  project-tools observe <project> --agent <name>  Record a file that an agent's hook reports on standard input
  project-tools inventory <project>               Print the identity of the saved project, for an independent verifier
  project-tools rubric <plan.json>                Print the identity of the criteria of a plan
  project-tools verify <project> --plan <file> --report <file> --signature <file> --key <file> --pin <fingerprint>
                                                  Decide what a signed report establishes. Ends with 0 only for PASS
Options: --home <folder>  The Alphanso home, when it is not the default one`;

async function main(): Promise<void> {
  const values = process.argv.slice(2);
  const option = (name: string) => {
    const position = values.indexOf(`--${name}`);
    return position < 0 ? undefined : values.splice(position, 2)[1];
  };
  const named = { commit: option('commit'), exit: option('exit'), out: option('out') };
  const agent = option('agent') ?? 'Agent';
  const home = resolveProjectHome('.alphanso', option('home')).path;
  const input = { base: option('base'), query: option('query'), path: option('path'), target: option('target'), area: option('area'), folder: option('folder'), version: option('version'), offset: option('offset') === undefined ? undefined : Number(option('offset')) };
  const [command, folder] = values;
  if (!command || !folder) {
    console.log(usage);
    process.exitCode = command === 'help' || command === '--help' ? 0 : 2;
    return;
  }
  const root = resolve(folder);
  if (command === 'observe')
    return observe(agent, root, home).catch(() => undefined);
  if (command === 'mcp')
    return serve(root, home);
  if (inspections.has(command)) {
    const { exitCode, text: result } = await inspection(command, [root, ...values.slice(2)], named);
    if (result)
      console.log(result);
    process.exitCode = exitCode;
    return;
  }
  if (['inventory', 'rubric', 'verify'].includes(command)) {
    const result = await verification(command, root, option) as {
      result?: string
    };
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = command === 'verify' && result.result !== 'PASS' ? 1 : 0;
    return;
  }
  const tool = projectTools(root, home).find(item => item.name === command || item.name === `project_${command}`);
  if (!tool)
    throw new Error(usage);
  console.log(JSON.stringify(await tool.run(Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined))), null, 2));
}

if (require.main === module)
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'The project could not be read.');
    process.exitCode = 1;
  });

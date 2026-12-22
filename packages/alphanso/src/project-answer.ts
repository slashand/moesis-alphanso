import { projectInsight } from './project-insight.js';
import { folder as mentionedFolder, search as searchMentions } from './project-mentions.js';
import { releaseEvidence } from './release-evidence.js';
import { codeName, commonQuestionWord, quotedText } from './project-intelligence.js';
import type { ProjectIndex, ProjectRelationship, ProjectRelationshipKind } from './project-intelligence.js';
import type { projectReview } from './project-review.js';
import type { ProjectSessionInvestigation, ProjectSession } from './project-sessions.js';

/** One exact location behind an answer. `detail` says what was observed there. */
export type ProjectAnswerPlace = {
  path: string;
  line?: number;
  detail?: string
};

/**
 * What the saved evidence says about the latest question. It is worked out from the index and the recorded checks each
 * time it is shown: no model, no search outside the index and no effect. A gap in the evidence is stated as a gap.
 */
export type ProjectAnswer = {
  title: string;
  body: string;
  places: readonly ProjectAnswerPlace[];
  /** Locations beyond the ones listed. */
  more: number;
  /** Why the answer is limited: edits that are not saved, an older snapshot or a partial index. */
  note?: string;
  next?: string;
  /** The saved project moved on, so the investigation has to be refreshed before it can answer. */
  outdated: boolean
};

type Antecedent = Pick<ProjectSessionInvestigation, 'focus' | 'indexIdentity' | 'question'>;
type Review = Pick<ReturnType<typeof projectReview>, 'checks' | 'comparison' | 'current'>;

const maximumPlaces = 5;
const maximumQuestion = 2000;
const keyboardRows = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const keyboardStarts = new Set(['asdf', 'qwer', 'zxcv']);
const securityQuestion = /\b(?:security|insecure|secure|vulnerabilit(?:y|ies)|vulnerable|cves?|exploits?|pen(?:etration )?tests?|pentest|malware|backdoors?)\b/i;
const relationQuestion = /\b(?:uses?|used|using|imports?|imported|depends?|dependents?|dependenc(?:y|ies)|consumers?|callers?|calls?|references?|referenced|impact|affect(?:s|ed)?|breaks?)\b/i;
const outgoingQuestion = /\b(?:what|which)\b.*\b(?:does|do)\b.*\b(?:imports?|depend|use|call|reference)\b|\b(?:dependencies|imports) of\b|\bdepends? on what\b/i;
const locatingQuestion = /\b(?:where|declared|defined|definition|declaration)\b/i;
const backReference = /\b(?:it|its|(?:this|that) (?:file|one))\b|\b(?:this|that)\s*[?.!]*$/i;

const relationshipDetail: Record<ProjectRelationshipKind, string> = {
  emitted: 'inferred from the build layout', import: 'import', include: 'include', module: 'module', package: 'package', reference: 'reference', source: 'source'
};

const count = (value: number, one: string, many = `${one}s`): string => `${value.toLocaleString('en-US')} ${value === 1 ? one : many}`;
const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const unique = <T>(values: Iterable<T>): T[] => [...new Set(values)];

function keyboardRun(word: string): boolean {
  if (keyboardStarts.has(word) || /^([a-z])\1{3,}$/.test(word) || /^([a-z]{2,4})\1{2,}$/.test(word))
    return true;
  if (!/^[a-z]{6,}$/.test(word))
    return false;
  let neighbours = 0;
  for (let position = 1; position < word.length; position++) {
    const row = keyboardRows.find(keys => keys.includes(word[position]))!;
    const earlier = row.indexOf(word[position - 1]);
    if (earlier >= 0 && Math.abs(earlier - row.indexOf(word[position])) === 1)
      neighbours++;
  }
  return neighbours / (word.length - 1) >= .75;
}

/**
 * Why a text cannot be investigated, or nothing when it can. Only an empty text, bare punctuation and runs along the
 * keyboard are turned back. A name nobody recognizes is searched like any other, and quotes admit every literal.
 */
export function objectiveIssue(text: string): string | undefined {
  const value = text.replace(/\p{Cf}/gu, '').trim();
  if (!value)
    return 'Enter a question, a symbol or @file.';
  if (text.length > maximumQuestion)
    return 'Use up to 2,000 characters.';
  if (value === '@')
    return 'Choose a file or folder after @.';
  if (quotedText(value).length)
    return undefined;
  if (!/[\p{L}\p{N}]/u.test(value))
    return 'What should Alphanso look for? Name a file or a symbol, or put an operator in backticks.';
  const words = value.toLowerCase().split(/\s+/);
  return words.length < 6 && words.every(keyboardRun)
    ? 'What should Alphanso look for? Ask a question or name a file. Put an exact name in backticks.' : undefined;
}

/** Indexed files that a text names: full paths first, and otherwise base names with an extension. */
function namedFiles(index: ProjectIndex, text: string): string[] {
  const found: string[] = [];
  for (const path of index.sources.keys()) {
    if (!/[./]/.test(path))
      continue;
    for (let start = text.indexOf(path); start >= 0; start = text.indexOf(path, start + 1)) {
      if (/(?:^|[\s"'`(@])$/.test(text.slice(0, start)) && /^(?:$|[\s"'`),;:!?]|\.(?:$|\s))/.test(text.slice(start + path.length))) {
        found.push(path);
        break;
      }
    }
  }
  const full = found.filter(path => !found.some(other => other !== path && other.includes(path)));
  if (full.length)
    return full;
  const names = new Set((text.match(/(?<![\p{L}\p{N}_$.-])[\p{L}\p{N}_$.-]+\.[\p{L}\p{N}]+/gu) ?? []));
  return names.size ? [...index.sources.keys()].filter(path => names.has(baseName(path))) : [];
}

/**
 * Declarations that a text names exactly. An ordinary word counts only when it is quoted, stands alone or is the object
 * of a question about a declaration or its use, so "check my project" never finds a function called `check`.
 */
function namedSymbols(index: ProjectIndex, text: string): {
  path: string;
  line: number;
  name: string
}[] {
  const quoted = new Set(quotedText(text));
  const asksForName = locatingQuestion.test(text) || relationQuestion.test(text);
  const names = new Set(quoted);
  for (const token of text.match(/[\p{L}\p{N}_$]+/gu) ?? []) {
    if (codeName(token) || token === text.trim() || asksForName && token.length > 2 && !commonQuestionWord(token))
      names.add(token);
  }
  return [...index.symbols.values()].flat().filter(symbol => names.has(symbol.name));
}

/**
 * The one file a question is about: the file it names, or the file of the previous question when this one only says
 * "it". An earlier question counts only on the same saved project, and two possible files are never narrowed to one.
 */
export function questionFocus(index: ProjectIndex, question: string, previous?: Antecedent): string | undefined {
  const files = namedFiles(index, question);
  if (files.length)
    return files.length === 1 ? files[0] : undefined;
  if (!previous || previous.indexIdentity !== index.identity || !backReference.test(question) ||
    !relationQuestion.test(question) && !locatingQuestion.test(question) || namedSymbols(index, question).length)
    return undefined;
  if (previous.focus)
    return index.sources.has(previous.focus) ? previous.focus : undefined;
  const declared = unique(namedSymbols(index, previous.question).map(symbol => symbol.path));
  return declared.length === 1 ? declared[0] : undefined;
}

function mentionedAt(index: ProjectIndex, path: string, name: string): number | undefined {
  const lines = index.sources.get(path)?.text.split('\n') ?? [];
  const word = new RegExp(`(?<![\\p{L}\\p{N}_$])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_$])`, 'u');
  // A use after the import says more than the import itself.
  const uses = lines.flatMap((line, position) => word.test(line) ? [{ line: position + 1, imported: /^\s*(?:import\b|export\s*[*{]|from\b|use\b|using\b|#include)|\brequire\(/.test(line) }] : []);
  return (uses.find(item => !item.imported) ?? uses[0])?.line;
}

/** One location for each file at the other end of a relationship, in the order in which they were recorded. */
function related(edges: readonly ProjectRelationship[], direction: 'source' | 'target'): ProjectAnswerPlace[] {
  return unique(edges.map(edge => edge[direction])).map(path => {
    const edge = edges.find(item => item[direction] === path)!;
    return direction === 'source' ? { path, line: edge.line, detail: relationshipDetail[edge.kind] } : { path, detail: `${relationshipDetail[edge.kind]}, line ${edge.line} of ${edge.source}` };
  });
}

/**
 * Answers the latest question of an objective from the current index and its recorded checks. Returns nothing without an
 * investigation. `dirty` means that an editor holds changes that are not saved.
 */
export function projectAnswer(session: ProjectSession, index: ProjectIndex | undefined, review: Review, dirty: boolean): ProjectAnswer | undefined {
  const latest = session.investigations.at(-1);
  if (!latest)
    return undefined;
  const { report } = latest;
  // A mention reads the same with either separator, with or without quotes.
  const question = searchMentions(latest.question.trim(), true);
  const current = Boolean(index) && !dirty && review.current && index!.identity === latest.indexIdentity;
  const outdated = Boolean(index) && !dirty && !current;
  const limits = [
    dirty ? 'Some edits are not saved. Alphanso reads saved files only.' : !index ? 'The project index is not available now.'
      : outdated ? 'The saved project changed after this investigation.' : '',
    report.partial || index?.partial ? 'Some files are outside the index.' : ''
  ].filter(Boolean).join(' ');

  function answer(title: string, body: string, places: readonly ProjectAnswerPlace[] = [], next?: string): ProjectAnswer {
    return { title, body, places: places.slice(0, maximumPlaces), more: Math.max(0, places.length - maximumPlaces), note: limits || undefined, next, outdated };
  }

  if (review.comparison && index && !dirty) {
    const release = releaseEvidence(index, latest.question);
    const places = release?.facts.flatMap(item => item.origin ? [{ ...item.origin, detail: item.source }] : []) ?? [];
    return answer('Version comparison', review.comparison, places.length ? places : report.findings.map(item => ({ path: item.path, line: item.line, detail: item.reason })), release?.next);
  }
  const files = index ? namedFiles(index, question) : [];
  const symbols = index ? namedSymbols(index, question) : [];
  const relation = relationQuestion.test(question);
  const navigation = (relation || locatingQuestion.test(question)) && Boolean(files.length || symbols.length);
  if (securityQuestion.test(question) && !navigation)
    return answer('No security assessment was made',
      `Alphanso only searched the names and text of ${count(report.sourcesRead, 'saved source')}. Matches, or none, cannot show whether this project is secure, and no security check ran.`,
      current && index ? projectInsight(index, question).sources.map(({ path, line, reason }) => ({ path, line, detail: reason })) : [],
      'Review these entry points and the checks that cover them.');
  if (!current || !index)
    return answer(dirty ? 'Save your edits to get an answer' : 'This answer needs the current project', 'The findings below are the ones recorded earlier.');

  if (/\b(?:checks?|tests?)\b/i.test(question) && /\b(?:pass(?:ed|ing|es)?|fail(?:ed|ing|s)?|results?|ran|status)\b/i.test(question)) {
    const labels: Record<string, string> = { missing: 'not run', unsaved: 'not compared', unavailable: 'not compared', unknown: 'with an unknown outcome' };
    const states = unique(review.checks.map(check => check.state));
    return answer('Checks of this objective', states.length
      ? `${states.map(state => `${review.checks.filter(check => check.state === state).length} ${labels[state] ?? state}`).join(', ')}.`
      : 'No check was planned for it.', [], 'A question never starts a check. Review and approve one under Checks.');
  }
  if (/\b(?:what(?:'s| is| has)? changed|changed files|uncommitted|pending changes|git changes)\b/i.test(question))
    return report.changes.length
      ? answer('Pending changes', `Git reported ${report.changes.length >= 30 ? 'at least ' : ''}${count(report.changes.length, 'changed file')} when this was investigated.`, report.changes.map(change => ({ path: change.path, detail: change.status })))
      : answer('No recorded changes', 'This investigation holds no list of changes. That does not prove that the working tree is clean.');
  if (!files.length && /\b(?:overview|summari[sz]e|structure|how many (?:files|sources|relationships)|what is in)\b/i.test(question) && /\b(?:project|repository|repo|codebase|files|sources|relationships)\b/i.test(question)) {
    const hubs = [...index.incoming].map(([path, edges]) => ({ path, used: new Set(edges.map(edge => edge.source)).size }))
      .sort((left, right) => right.used - left.used || left.path.localeCompare(right.path));
    return answer('Project overview', `${count(report.sourcesRead, 'source')} with ${count(report.relationships, 'relationship')} and ${count(index.packages.size, 'package')}.${hubs.length ? ' The most used files:' : ''}`,
      hubs.slice(0, maximumPlaces).map(hub => ({ path: hub.path, detail: `used by ${count(hub.used, 'file')}` })));
  }

  const distinct = files.length === 2 && (baseName(files[0]) !== baseName(files[1]) || files.every(path => question.includes(path)));
  if (distinct && relation) {
    const [first, second] = files;
    const between = [...index.outgoing.get(first) ?? [], ...index.outgoing.get(second) ?? []].filter(edge => files.includes(edge.target));
    return between.length
      ? answer('These files are connected', between.map(edge => `${edge.source} references ${edge.target}.`).join(' '), between.map(edge => ({ path: edge.source, line: edge.line, detail: relationshipDetail[edge.kind] })))
      : answer('No direct reference found', `Neither ${first} nor ${second} references the other directly in the index. They can still meet at run time.`);
  }
  const focus = latest.focus && index.sources.has(latest.focus) ? latest.focus : undefined;
  if (!focus && files.length > 1)
    return answer('Which file do you mean?', 'More than one file has that name.', files.map(path => ({ path })), 'Type @ and choose the file.');
  const declaredIn = unique(symbols.map(symbol => symbol.path));
  const target = focus ?? (declaredIn.length === 1 ? declaredIn[0] : undefined);
  if (relation && !target && declaredIn.length > 1)
    return answer('Which declaration do you mean?', 'More than one file declares that name.', symbols.map(symbol => ({ path: symbol.path, line: symbol.line, detail: symbol.name })), 'Type @ and choose the file.');
  if (relation && !target && backReference.test(question))
    return answer('Which file do you mean?', 'The previous question does not point to one file of the current project.', [], 'Type @ and choose the file.');
  if (relation && target) {
    if (outgoingQuestion.test(question)) {
      const places = related(index.outgoing.get(target) ?? [], 'target');
      return answer(`What ${target} uses`, places.length ? `It references ${count(places.length, 'indexed file')} directly.` : 'No direct reference to an indexed file was found. External packages are not listed.', places);
    }
    const named = symbols.find(symbol => symbol.path === target);
    if (symbols.length && !named) {
      const line = mentionedAt(index, target, symbols[0].name);
      return answer(`${symbols[0].name} in ${target}`, line ? 'The file mentions this name.' : 'The saved file does not mention this name.', [{ path: target, line }]);
    }
    const consumers = related(index.incoming.get(target) ?? [], 'source');
    const name = named?.name;
    if (name) {
      const uses = consumers.flatMap(place => {
        const line = mentionedAt(index, place.path, name);
        return line ? [{ path: place.path, line, detail: `mentions ${name}` }] : [];
      });
      return answer(`Where ${name} is used`, uses.length ? `Of ${count(consumers.length, 'file')} that use ${target}, ${uses.length} ${uses.length === 1 ? 'mentions' : 'mention'} ${name}.`
        : consumers.length ? `${count(consumers.length, 'file uses', 'files use')} ${target}, and none mentions ${name}.` : `No indexed file uses ${target}, where ${name} is declared. It can still be used at run time.`, uses.length ? uses : consumers);
    }
    return answer(`What uses ${target}`, consumers.length ? `${count(consumers.length, 'indexed file references', 'indexed files reference')} it directly.` : 'No indexed file references it directly. It can still be used at run time.', consumers);
  }
  const quoted = quotedText(question);
  const literal = quoted.length && !symbols.some(symbol => quoted.includes(symbol.name)) ? report.findings.filter(finding => quoted.some(text => finding.excerpt.includes(text))) : [];
  if (literal.length)
    return answer('Exact text found', `In ${count(literal.length, 'saved source')}.`, literal.map(finding => ({ path: finding.path, line: finding.line, detail: finding.excerpt })));
  if (symbols.length && !files.length)
    return answer(symbols.length === 1 ? `${symbols[0].name} is declared here` : 'Matching declarations', symbols.length === 1 ? `In ${symbols[0].path}, line ${symbols[0].line}.` : `${count(symbols.length, 'declaration')} with that name.`,
      symbols.map(symbol => ({ path: symbol.path, line: symbol.line, detail: symbol.name })));
  const folder = mentionedFolder(question) ?? question.split(/\s+/).map(word => word.replace(/^@/, '')).find(word => word.endsWith('/') && word.length > 1);
  const inside = folder ? [...index.sources.keys()].filter(path => path.startsWith(folder)) : [];
  if (folder && inside.length)
    return answer(folder, `It holds ${count(inside.length, 'indexed source')}.`, inside.map(path => ({ path })));
  if (focus) {
    const declarations = index.symbols.get(focus) ?? [];
    const used = new Set((index.incoming.get(focus) ?? []).map(edge => edge.source)).size;
    return answer(focus, `It declares ${count(declarations.length, 'symbol')}, and ${count(used, 'indexed file references', 'indexed files reference')} it directly.`,
      declarations.length ? declarations.map(symbol => ({ path: focus, line: symbol.line, detail: symbol.name })) : [{ path: focus, line: 1 }], 'Ask what uses it, or what it uses.');
  }
  if (!report.findings.length)
    return answer('Nothing in the project matches', 'No saved source holds these words.', [], 'Try the name of a function or a file. Type @ to choose one.');
  return answer('Closest matches', `${report.findings.length >= 12 ? 'At least ' : ''}${count(report.findings.length, 'saved source')} ${report.findings.length === 1 ? 'matches' : 'match'} these words. Matching text does not explain how the code behaves.`,
    report.findings.map(finding => ({ path: finding.path, line: finding.line, detail: finding.reason })));
}

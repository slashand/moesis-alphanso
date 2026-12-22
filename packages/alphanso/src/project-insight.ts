import type { ProjectIndex } from './project-intelligence.js';

/** A bounded location and the literal kind of evidence present there. No code excerpts or tool authority. */
export type SourceLead = Readonly<{
  line: number;
  path: string;
  reason: string
}>;

/** A saved-source answer, or a lead that deliberately leaves the question open. */
export type ProjectInsight = Readonly<{
  hint?: string;
  local?: string;
  scope: string;
  sources: readonly SourceLead[];
}>;

const saved = new WeakMap<ProjectIndex, Map<string, ProjectInsight>>();
const serviceTopic = /\b(?:back[ -]?end|api|server|listener)\b/i;
const serviceStatus = /\b(?:connect(?:ing|ion|ed)?|down|failed|failing|loading|offline|online|reach(?:able)?|respond(?:s|ing)?|running|started|starting|unavailable|unreachable|working)\b/i;
const serviceLookup = /^(?:where (?:is|are)|is there|do we have|does (?:this|the|our) (?:app|project|repo) have)\s+(?:(?:a|an|the|our|any)\s+)?(?:back[ -]?end|api server|server|listener)(?: (?:code|defined|implemented|in this project))?[?.!]*$/i;
const listener = /^[ \t]*(?:(?:await|return|void) +)?(?:[\w$.]+\.listen|(?:[\w$.]+\.)?(?:ListenAndServe|serve_forever|listen_and_serve|serve))\s*\(/m;
const serverCode = /\b(?:createServer|express|fastify|ListenAndServe|serve_forever|listen_and_serve|HTTPServer|HttpServer|Bun\.serve|Deno\.serve)\s*\(/;
const clientRequest = /^[ \t]*(?:(?:(?:const|let|var) +)?[\w$.]+ *=[ \t]*|return +)?(?:await +)?(?:fetch|axios\.(?:get|post|request))\s*\(\s*["'`]\/(?!\/)/m;
const examples = /(?:^|\/)(?:__tests__|examples?|samples?|fixtures?|mocks?)\//i;
const security = /\b(?:security|authentication|authorization|unauthenticated|access control|trust boundar(?:y|ies)|secure|privacy|credentials?)\b/i;
const signals: readonly [RegExp, string][] = [
  [/\b(?:listen|createServer|serve|bind)\s*\(/, 'Network listener'],
  [/content-security-policy|headers?\.origin|\b(?:cors|csrf|authenticate|authorize|requireAuth)\b/i, 'Request or browser policy'],
  [/\b(?:DatabaseSync|sqlite3|createConnection|createPool|sessionStorage|localStorage)\b/, 'Data storage'],
  [/\b(?:innerHTML|insertAdjacentHTML|dangerouslySetInnerHTML|textContent)\b/, 'Browser rendering'],
  [/\b(?:process\.env|os\.environ|getenv)\b/, 'Environment configuration']
];
const glossary = new Set('the what which why when where how does did these this that those with from have has was are for can will and explain fix verify only please code file files our project repo tests test review should would could about tell implementation called changes change'.split(' '));

/** Keep clearly independent conversation out of automatic project sharing. An attachment is handled separately. */
export function independentMessage(text: string): boolean {
  const query = text.trim();
  if (/\b(?:this|here|our|my|project|repo|codebase|above|previous|these)\b|[/\\]|\n/i.test(query))
    return false;
  return /^(?:hi|hello|hey|thanks|thank you|good morning|how are you)[.?! ]*$/i.test(query) ||
    /^(?:what (?:is|are)|explain|define)\s+(?:an? |the )?[\w -]{2,64}[?.!]*$/i.test(query) && !/[a-z][A-Z]|_|[.]\w/.test(query);
}

/** Rank saved evidence using declarations, references, diagnostics and the question's vocabulary. */
export function projectInsight(index: ProjectIndex, text: string, previous = ''): ProjectInsight {
  const query = text.trim();
  const partial = index.partial || index.sources.size > 5000;
  const scope = partial ? 'Partial saved index' : 'Saved project files';
  if (!query || independentMessage(query))
    return { sources: [], scope };
  const key = JSON.stringify([text, previous]);
  const cache = saved.get(index) ?? new Map<string, ProjectInsight>();
  if (cache.has(key))
    return cache.get(key)!;
  const follow = /^(?:and |what about |how about |which tests|what tests|test (?:it|that)|does (?:it|that)|where else|why\??$)/i.test(query);
  const target = (follow ? previous.slice(0, 600) + '\n' : '') + query.slice(0, 2400);
  const prose = target.split('\n').filter(line => !/^\s*(?:>|at\s+|File "|https?:|#|\x60\x60\x60)/.test(line)).join(' ');
  const tokens = [...new Set((prose.match(/[\p{L}\p{N}_-]{3,}/gu) ?? []).map(word => word.toLowerCase()).filter(word => !glossary.has(word)))].slice(0, 24);
  const askingTests = /\b(?:test[s]?|assert(?:ion)?|traceback|failing)\b/i.test(query);
  const policy = /\blicen[cs](?:e|ing)|copyright\b/i.test(query);
  const reviewing = security.test(prose);
  const service = serviceLookup.test(query) || serviceTopic.test(query) && serviceStatus.test(query);
  const listeners: SourceLead[] = [];
  let multipleListeners = false;
  const clients: SourceLead[] = [];
  const style = /\b(?:layout|css|styles?|button|overflow|spacing|alignment|colou?r|font|mobile|scroll)\b/i.test(prose);
  const located = target.replaceAll('\\', '/').toLowerCase();
  const leads: (SourceLead & {
    score: number
  })[] = [];
  const lookup = /^(?:where (?:is|are|can i find)|(?:find|locate|where is) the (?:definition|declaration) of) [\x60'"]?([a-z_$][\w$]*)[\x60'"]?(?: (?:defined|declared|implemented|located))?[?.!]*$/i.exec(query)?.[1];
  const file = /^(?:where (?:is|can i find)|find|locate) (?:the file )?[\x60'"]?([\w./-]+\.[\w-]+)[\x60'"]?[?.!]*$/i.exec(query)?.[1];
  const files: SourceLead[] = [];
  const matches: SourceLead[] = [];
  let examined = 0;
  for (const [path, source] of index.sources) {
    if (++examined > 5000)
      break;
    if (/(?:^|\/)(?:node_modules|vendor|dist|out|coverage|generated|notices)\//i.test(path))
      continue;
    const lower = path.toLowerCase();
    const sample = source.text.slice(0, 32768);
    if (file && (path === file || path.endsWith('/' + file)))
      files.push({ path, line: 1, reason: 'Matching file name' });
    const words = sample.toLowerCase();
    const test = /(?:^|[./_-])(?:tests?|specs?)(?:[./_-]|$)/i.test(path);
    const declaration = index.symbols.get(path) ?? [];
    let score = 0, line = 1, reason = 'Text match';
    let best = 0;
    const add = (weight: number, detail: string, location: number) => {
      score += weight;
      if (weight > best) {
        best = weight;
        reason = detail;
        line = location;
      }
    };
    const at = (offset: number) => {
      let line = 1;
      for (let i = sample.indexOf('\n'); i >= 0 && i < offset; i = sample.indexOf('\n', i + 1))
        line++;
      return line;
    };
    if (service && !test && !examples.test(path) && !/\.(?:mdx?|txt|rst|json|html?|css|log|lock|ya?ml|csv)$/i.test(path)) {
      for (const [pattern, reason, matches] of [
        [listener, 'Network listener', listeners],
        [clientRequest, 'Client request', clients]
      ] as const) {
        const match = pattern.exec(sample);
        if (!match || (pattern === listener && !serverCode.test(sample)))
          continue;
        const before = sample.slice(0, match.index);
        if (before.lastIndexOf('/*') > before.lastIndexOf('*/') || before.split('`').length % 2 === 0)
          continue;
        const number = at(match.index + match[0].length - 1);
        if (pattern === listener && (listener.test(sample.slice(match.index + match[0].length)) || sample.length < source.text.length))
          multipleListeners = true;
        matches.push({ path, line: number, reason });
        add(48, reason, number);
      }
    }
    const position = located.indexOf(lower);
    if (position >= 0) {
      const reference = /^(?::|["'], line )(\d+)/.exec(target.slice(position + path.length));
      const number = Number(reference?.[1]);
      add(80, 'Named in request', number > 0 && number <= source.text.split('\n').length ? number : 1);
    }
    if (lookup)
      for (const symbol of declaration.filter(item => item.name === lookup))
        matches.push({ path, line: symbol.line, reason: 'Declaration' });
    for (const token of tokens) {
      const symbol = declaration.find(item => item.name.toLowerCase() === token);
      const offset = words.indexOf(token);
      if (symbol)
        add(22, 'Matching declaration', symbol.line);
      else if (offset >= 0)
        add(token.length > 5 ? 5 : 2, 'Matching source text', at(offset));
      if (lower.includes(token))
        add(7, 'Matching path', offset >= 0 ? at(offset) : 1);
    }
    if (policy && /(?:^|\/)(?:licen[cs]e|copying)(?:\.|$)/i.test(path))
      add(60, 'License text', 1);
    if (reviewing && !test && !/\.(?:md|txt)$/i.test(path))
      for (const [pattern, detail] of signals) {
        const offset = sample.search(pattern);
        if (offset >= 0)
          add(18, detail, at(offset));
      }
    if (style && score && /\.(?:s?css|less|vue|tsx|jsx|svelte)$/i.test(path))
      score += 9;
    if (test && askingTests && score)
      score += 12;
    if (score && /(?:^|\/)(?:examples?|samples?|fixtures?)\//i.test(path) && !/examples?|samples?|fixtures?/i.test(query))
      score *= 0.12;
    if (score)
      leads.push({ path, line, reason, score });
  }
  leads.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  const sources = leads.slice(0, 5).map(({ path, line, reason }) => ({ path, line, reason }));
  const single = matches.length === 1 && !partial ? matches[0] : undefined;
  let insight: ProjectInsight = { scope, sources };
  if (files.length === 1 && !partial) {
    insight = { scope, sources: files, local: 'The saved file is at ' + files[0].path + '.' };
  } else if (single && (!serviceTopic.test(query) || / (?:declared|defined|implemented)[?.!]*$/i.test(query))) {
    insight = { scope, sources: [single], local: 'The indexed declaration of ' + lookup + ' is at ' + single.path + ':' + single.line + '.' };
  } else if (service && listeners.length && !partial) {
    const location = (lead: SourceLead) => lead.path + ':' + lead.line;
    const evidence = [...listeners.slice(0, 2), ...clients.slice(0, 1)];
    const code = 'Server listener at ' + listeners.slice(0, 2).map(location).join(' and ') + '.' +
      (clients.length ? '\nClient request at ' + location(clients[0]) + ' uses a relative URL.' : '');
    if (serviceLookup.test(query) && listeners.length === 1 && !multipleListeners)
      insight = { scope, sources: evidence, local: code };
    else if (serviceLookup.test(query))
      insight = { scope, sources: evidence, hint: code + '\nI could not narrow the search to one listener.' };
    else
      insight = { scope, sources: evidence, hint: code + '\nSaved files cannot show whether the server is running. Check ' +
        (clients.length ? 'the request in the browser’s Network tab and ' : '') + 'the server log.' };
  }
  if (cache.size >= 16)
    cache.delete(cache.keys().next().value!);
  cache.set(key, insight);
  saved.set(index, cache);
  return insight;
}

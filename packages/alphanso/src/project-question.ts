import { versionRequest } from './version-comparison.js';
import { commonQuestionWord } from './project-intelligence.js';
import type { ProjectIndex } from './project-intelligence.js';

/** What a question asks for. It decides how the answer is laid out, and never what may be done. */
export type QuestionAim = 'assessment' | 'change' | 'explain' | 'status' | 'strategy';

/** What to correct in an answer. `request` is the instruction that a new attempt receives for it. */
export type AnswerNote = Readonly<{
  text: string;
  request: string
}>;
export type AnswerReview = Readonly<{
  matched: number;
  total: number;
  notes: readonly AnswerNote[]
}>;
const maximumComponents = 3;

const statusQuestion = /\b(?:progress|status|state of|read(?:y|iness)|complet(?:e|ed|ion)|finished|left to do|done|remain(?:s|ing)?|working|works|implemented|missing)\b/i;
const changeRequest = /^\s*(?:(?:please|could you|can you|will you|would you|i want you to|i need you to|let's)\s+)*(?:add|patch|replace|implement|build|edit|fix|update|write|change|refactor|remove|rename|create|delete|move)\b/i;
// Writing something for the reader, such as "write me a summary of the project", changes no file.
const writtenAnswer = /^\s*(?:(?:please|could you|can you|will you|would you|i want you to|i need you to|let's)\s+)*(?:write|create|make)\s+(?:(?:me|us|a|an|the|short|brief|quick|detailed|full)\s+)*(?:summary|overview|explanation|description|comparison|report|list)\s*(?:$|[.?!,]|(?:of|about|on|for|that|comparing)\b)/i;
const assessmentQuestion = /\b(?:security|secure|insecure|vulnerab\w*|cves?|exploits?|pen(?:etration )?tests?|pentest|malware|backdoors?)\b/i;
// "This" and "that" refer back only on their own or before a word for a part: "check that login works" starts a subject.
const backReference = /\b(?:it|its|those|them|they|these|the rest|the same|(?:what|anything|something) else|tell me more|in there)\b|\b(?:this|that)(?=\s*(?:$|[?.!,;])|\s+(?:one|file|part|component|area|module|folder|feature)\b)/i;
// A question about what to build for customers. Its ordinary words, such as "context" or "tool", name no part of the project.
const productQuestion = /\b(?:product (?:strategy|ideas?|roadmap)|market fit|competitive edge|willing to pay|customer (?:adoption|demand)|stand out|marketable|selling points?|appeal(?:ing)? to (?:developers|devs)|(?:devs|developers|customers|users|people|teams)\b.{0,40}\b(?:buy|pay|adopt|upgrade)|more appealing|moneti[sz]e)\b/i;
// "Check whether" and "ready to launch" say what is wanted of the project, and not which part of it.
const asked = /^\s*(?:(?:please|can you|could you)\s+)*(?:check|see|find out|tell me|verify)\s+(?:if|whether|that)\b|\bread(?:y|iness)\s+(?:to|for)\s+(?:(?:the|a|be|go|our|my)\s+)*(?:launch(?:ed|ing)?|releas(?:e|ed|ing)|ship(?:ped|ping)?|publish(?:ed|ing)?|deploy(?:ed|ment)?|production|prod|live|customers|users|market(?:place)?|sale)\b|\b(?:launch|market|production|release)[- ]read(?:y|iness)\b/gi;
const wholeProject = /\b(?:project|repo|repository|codebase|workspace)\b/i;
const statusWords = new Set('app application applications area component feature features module part project progress status ready readiness complete completed completion finished done left remain remains remaining work working works implemented missing state tell me give know like look overview about right now currently current still also just get got make made next'.split(' '));
const words = (text: string): string[] => text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
const stem = (word: string): string => word.length > 4 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word;

/** What a question asks for, from its words alone. */
export function questionAim(text: string): QuestionAim {
  const request = versionRequest(text);
  if (request)
    return request.repair ? 'change' : 'explain';
  if (/\bworks with\b/i.test(text) && !changeRequest.test(text) && !statusQuestion.test(text.replace(/\bworks with\b/gi, '')))
    return 'explain';
  return assessmentQuestion.test(text) ? 'assessment' : changeRequest.test(text) && !writtenAnswer.test(text) ? 'change' : productQuestion.test(text) ? 'strategy' : statusQuestion.test(text) ? 'status' : 'explain';
}

/** Words of a question that can name something in the project. The project's own name says nothing about a part of it. */
function subjects(text: string, projectName: string): string[] {
  const own = new Set(words(projectName));
  // A mentioned path stands for its file or folder. The folders above it are not what the question is about.
  const plain = text.replace(asked, ' ').replace(writtenAnswer, ' ').replace(/(^|\s)@(\S+)/g, (whole, space: string, path: string) => space + (path.split('/').filter(Boolean).at(-1) ?? '').replace(/\.[^.]*$/, ''));
  return [...new Set(words(plain).filter(word => word.length > 1 && !commonQuestionWord(word) && !statusWords.has(word) && !own.has(word)).map(stem))].slice(0, 12);
}

/** Whether a question has no subject of its own and points at the one before it, such as "what remains?". */
function refersBack(text: string, projectName: string, paths: readonly string[]): boolean {
  const own = subjects(text, projectName);
  if (questionAim(text) === 'assessment' || own.length > 2 || /(?:^|\s)@\S/.test(text) || namedFolders(paths, own).length)
    return false;
  const names = new Set(words(text));
  return own.length ? backReference.test(text) : !wholeProject.test(text) && !words(projectName).some(word => names.has(word));
}

/** Whether a question continues the one before it in the same objective. Anything else starts its own subject. */
export function continuesQuestion(index: ProjectIndex, text: string, projectName: string): boolean {
  return refersBack(text, projectName, [...index.sources.keys()]);
}

/** Tells whether a path belongs to what a question names. Undefined when the question names nothing. */
export function questionPaths(text: string, projectName: string, previous?: string): ((path: string) => boolean) | undefined {
  const own = subjects(text, projectName);
  const terms = own.length || !previous ? own : subjects(previous, projectName);
  return terms.length ? path => words(path).some(word => terms.includes(stem(word))) : undefined;
}

/** The folders that a subject names exactly, the fullest one for each subject. */
function namedFolders(paths: readonly string[], terms: readonly string[]): string[] {
  const totals = new Map<string, number>();
  for (const path of paths) {
    const parts = path.split('/').slice(0, -1);
    parts.forEach((part, position) => {
      if (words(part).some(word => terms.includes(stem(word)))) {
        const folder = parts.slice(0, position + 1).join('/');
        totals.set(folder, (totals.get(folder) ?? 0) + 1);
      }
    });
  }
  const chosen: string[] = [];
  for (const term of terms) {
    const exact = [...totals].filter(([folder]) => words(folder.slice(folder.lastIndexOf('/') + 1)).map(stem).includes(term))
      .sort((left, right) => right[1] - left[1] || left[0].length - right[0].length || left[0].localeCompare(right[0]))[0]?.[0];
    if (exact && !chosen.some(folder => exact === folder || exact.startsWith(folder + '/')))
      chosen.push(exact);
  }
  return chosen.slice(0, maximumComponents);
}

/**
 * A reply to words that ask nothing about the project, such as a greeting or a microphone test. They need no search and no
 * model. Anything else has none.
 */
export function smallTalk(text: string): string | undefined {
  const phrase = text.toLowerCase().replace(/[,.?!…]/g, ' ').trim().replace(/\s+/g, ' ');
  if (/^(?:(?:ok|okay|so|hey|hi|hello|alphanso|moesis) )*(?:(?:can|could|do|did) you hear (?:me|my voice)(?: (?:speak|speaking|talk|talking))?(?: (?:right now|now|clearly|okay|ok))?|is (?:the |my )?(?:mic|microphone|dictation|voice input) (?:on|working)|(?:mic|microphone|dictation|voice input) (?:test|check)(?: one two(?: three)?)?)$/.test(phrase))
    return 'Your words arrived as text. Alphanso reads the transcript and does not hear the sound itself.';
  if (/^(?:hello|hi|hey)(?: (?:alphanso|moesis|there))?$/.test(phrase))
    return 'Hello. Ask about a file, follow a dependency, or say what you want to change.';
  return undefined;
}

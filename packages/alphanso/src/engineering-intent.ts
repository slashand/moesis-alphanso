import { createHash } from 'node:crypto';
import type { EvidenceKind, TaskPolicy } from './protocol.js';

/** Version-one classification vocabulary, never actions or permission tokens. */
export const engineeringObjectives = Object.freeze(['investigate', 'design', 'plan', 'implement', 'repair', 'refactor', 'review', 'optimize', 'migrate', 'document', 'release'] as const);
export const engineeringDeliverables = Object.freeze(['explanation', 'design', 'prototype', 'source', 'tests', 'build', 'deployment-proposal'] as const);
export const engineeringImpacts = Object.freeze(['ui', 'data', 'authentication', 'api', 'compiler', 'native-code', 'performance', 'permissions', 'infrastructure', 'accessibility', 'localization'] as const);
export type EngineeringObjective = typeof engineeringObjectives[number];
export type EngineeringDeliverable = typeof engineeringDeliverables[number];
export type EngineeringImpact = typeof engineeringImpacts[number];
export type EngineeringIntentCorrection = Readonly<{
  schemaVersion: 1;
  objectives: readonly EngineeringObjective[];
  deliverables: readonly EngineeringDeliverable[];
  impacts: readonly EngineeringImpact[]
}>;
export type EngineeringIntentAssessment = Readonly<{
  schemaVersion: 1;
  status: 'provisional';
  requestSha256: string;
  source: 'automatic' | 'developer-correction';
  objectives: readonly EngineeringObjective[];
  deliverables: readonly EngineeringDeliverable[];
  impacts: readonly EngineeringImpact[];
  strategySteps: readonly string[];
  suggestedEvidence: readonly EvidenceKind[];
  unknowns: readonly string[];
  limits: readonly string[]
}>;

const maximumObjectiveBytes = 16 * 1024;
const maximumCorrectionBytes = 4 * 1024;
const policies: readonly TaskPolicy[] = ['inspect', 'plan', 'implement', 'review'];
const evidenceOrder: readonly EvidenceKind[] = ['plan', 'compiler', 'tests', 'visual', 'review'];

function ownRecord(input: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input) || ![Object.prototype, null].includes(Object.getPrototypeOf(input)))
    throw new Error('Expected a plain engineering intent object');
  const keys = Reflect.ownKeys(input);
  if (keys.length > required.length + optional.length || required.some(key => !Object.hasOwn(input, key)) ||
    keys.some(key => typeof key !== 'string' || ![...required, ...optional].includes(key)))
    throw new Error('Unknown or missing engineering intent fields');
  const record: Record<string, unknown> = {};
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key)!;
    if (!Object.hasOwn(descriptor, 'value'))
      throw new Error('Engineering intent fields must be own data');
    record[key as string] = descriptor.value;
  }
  return record;
}

function utf8Text(input: unknown, maximumBytes: number): string {
  if (typeof input !== 'string' || input.length > maximumBytes || !input.trim() || input.includes('\0') ||
    Buffer.byteLength(input, 'utf8') > maximumBytes || Buffer.from(input, 'utf8').toString('utf8') !== input)
    throw new Error('Engineering intent text must be nonempty bounded UTF8');
  return input;
}

function choices<Choice extends string>(input: unknown, vocabulary: readonly Choice[], nonempty: boolean): readonly Choice[] {
  if (!Array.isArray(input) || Object.getPrototypeOf(input) !== Array.prototype)
    throw new Error('Engineering intent choices require an ordinary dense array');
  // Read descriptors before values or serialization. Sparse/extended/accessor arrays and
  // recursive values fail without invoking a nested getter or following a cycle.
  const length = Object.getOwnPropertyDescriptor(input, 'length')!.value as number;
  if (!Number.isSafeInteger(length) || length > vocabulary.length || nonempty && length === 0 || Reflect.ownKeys(input).length !== length + 1)
    throw new Error('Engineering intent choices exceed their list bound');
  const selected = new Set<Choice>();
  for (let index = 0; index < length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, 'value'))
      throw new Error('Engineering intent choices require own data entries');
    const value = utf8Text(descriptor.value, 64);
    if (!vocabulary.includes(value as Choice) || selected.has(value as Choice))
      throw new Error('Engineering intent choice is unsupported or duplicated');
    selected.add(value as Choice);
  }
  return Object.freeze(vocabulary.filter(choice => selected.has(choice)));
}

/** Detached canonical developer classification. No executable fields, paths, free-form
 * strategy text or evidence can enter this correction. Only validated primitives are
 * serialized for its bound, so cyclic/accessor input cannot execute during measurement.
 */
export function decodeEngineeringIntentCorrection(input: unknown): EngineeringIntentCorrection {
  const record = ownRecord(input, ['schemaVersion', 'objectives', 'deliverables', 'impacts']);
  if (record.schemaVersion !== 1)
    throw new Error('Unsupported engineering intent correction schema');
  const correction: EngineeringIntentCorrection = {
    schemaVersion: 1,
    objectives: choices(record.objectives, engineeringObjectives, true), deliverables: choices(record.deliverables, engineeringDeliverables, true),
    impacts: choices(record.impacts, engineeringImpacts, false)
  };
  if (Buffer.byteLength(JSON.stringify(correction), 'utf8') > maximumCorrectionBytes)
    throw new Error('Engineering intent correction exceeds 4 KiB');
  return Object.freeze(correction);
}

type Lexicon<Choice extends string> = readonly Readonly<{
  choice: Choice;
  pattern: RegExp
}>[];
const objectiveLexicon: Lexicon<EngineeringObjective> = [
  { choice: 'investigate', pattern: /\b(?:investigat(?:e|ion|ing)|research|explor(?:e|ation|ing)|analy[sz](?:e|ing|is)|diagnos(?:e|is|ing)|debug|reproduce)\b/i },
  { choice: 'design', pattern: /\b(?:design|redesign|architecture|architectural)\b/i },
  { choice: 'plan', pattern: /\b(?:plan|planning|roadmap|dependency order)\b/i },
  { choice: 'implement', pattern: /\b(?:implement(?:ation|ing|ed)?|coding|develop(?:ment|ing)?)\b/i },
  { choice: 'repair', pattern: /\b(?:fix|fixing|repair|bug|defect|broken|failing|crash)\b/i },
  { choice: 'refactor', pattern: /\b(?:refactor(?:ing)?|restructure|reorganize)\b/i },
  { choice: 'review', pattern: /\b(?:review|audit|security assurance|assess)\b/i },
  { choice: 'optimize', pattern: /\b(?:optimi[sz](?:e|ation|ing|ed)|speed up|reduce latency)\b/i },
  { choice: 'migrate', pattern: /\b(?:migrat(?:e|ion|ing)|upgrade schema)\b/i },
  { choice: 'document', pattern: /\b(?:document(?:ation|ing)?|write (?:a |the )?(?:guide|manual)|source-associated docs)\b/i },
  { choice: 'release', pattern: /\b(?:release|deploy(?:ment)?|publish|rollout)\b/i },
];
const deliverableLexicon: Lexicon<EngineeringDeliverable> = [
  { choice: 'explanation', pattern: /\b(?:explain|explanation|understand|why|research|investigate)\b/i },
  { choice: 'design', pattern: /\b(?:design|redesign|architecture|specification)\b/i },
  { choice: 'prototype', pattern: /\b(?:prototype|mockup|wireframe)\b/i },
  { choice: 'source', pattern: /\b(?:source(?: code| changes)?|implementation|implement|fix|repair|refactor)\b/i },
  { choice: 'tests', pattern: /\b(?:tests?|testing|test evidence|coverage)\b/i },
  { choice: 'build', pattern: /\b(?:build|compile|binary|compiled artifact)\b/i },
  { choice: 'deployment-proposal', pattern: /\b(?:deployment|deploy|rollout|release proposal)\b/i },
];
const impactLexicon: Lexicon<EngineeringImpact> = [
  { choice: 'ui', pattern: /\b(?:ui|ux|settings|page|screen|layout|button|form|dialog|frontend|front-end|interface)\b/i },
  { choice: 'data', pattern: /\b(?:data|database|schema|storage|persist(?:ence|ent)?|migration)\b/i },
  { choice: 'authentication', pattern: /\b(?:authentication|authenticate|login|log in|sign in|session|token renewal|auth)\b/i },
  { choice: 'api', pattern: /\b(?:api|endpoint|public contract|protocol|client contract)\b/i },
  { choice: 'compiler', pattern: /\b(?:compiler|parser|type checker|language service|intellisense|lowering)\b/i },
  { choice: 'native-code', pattern: /\b(?:assembly|native code|generated native|abi|machine code|linker)\b/i },
  { choice: 'performance', pattern: /\b(?:performance|latency|throughput|benchmark|memory use|footprint|optimi[sz](?:e|ation|ing|ed))\b/i },
  { choice: 'permissions', pattern: /\b(?:permission|permissions|authorization|access control|privilege|privileges|role policy)\b/i },
  { choice: 'infrastructure', pattern: /\b(?:infrastructure|deployment|deploy|server|container|pipeline|ci|cloud)\b/i },
  { choice: 'accessibility', pattern: /\b(?:accessibility|accessible|keyboard|screen reader|aria|contrast|reflow)\b/i },
  { choice: 'localization', pattern: /\b(?:localization|localisation|translation|locale|internationalization|internationalisation)\b/i },
];
const strategy: Readonly<Record<EngineeringObjective, string>> = Object.freeze({
  investigate: 'Inspect authoritative project facts and existing observations; establish a bounded reproducer or probe when separately authorized.',
  design: 'Inspect design constraints, compare alternatives and prepare the requested design artifact or prototype with assumptions identified.',
  plan: 'Map known dependencies, decisions and acceptance requirements into an ordered strategy without treating the plan as permission to edit.',
  implement: 'Inspect existing contracts and reusable components; propose scoped implementation, integration and repair steps within separately established grants.',
  repair: 'Reproduce the defect when feasible, trace its cause, identify failing coverage and compare the proposed repair against the original behavior.',
  refactor: 'Establish existing behavior and public contracts, map dependencies and compare the proposed structural change for behavioral equivalence.',
  review: 'Inspect actual changes and dependencies; link independent findings to qualified evidence and actionable corrections.',
  optimize: 'Establish a measured baseline and correctness criteria; compare candidates under equivalent qualified conditions before claiming improvement.',
  migrate: 'Inventory consumers, data and compatibility constraints; prepare rollback, mixed-version and recovery checks before any separately authorized migration.',
  document: 'Match documentation and source-associated contracts to actual behavior, examples and discoverability; distinguish implemented facts from proposals.',
  release: 'Inspect artifact identity, qualification gates, operational prerequisites and rollback; publication and deployment require separate authority.',
});

function recognize<Choice extends string>(text: string, lexicon: Lexicon<Choice>): readonly Choice[] {
  return Object.freeze(lexicon.filter(entry => entry.pattern.test(text)).map(entry => entry.choice));
}

/** Bounded deterministic lexical assistance for Alphanso design section 3. It reads only
 * this request and optional developer tags. Every result remains provisional: neither a
 * keyword nor a correction resolves semantic impact, changes policy, starts a tool or
 * creates acceptance evidence. Literal request identity is retained independently of tags.
 */
export function assessEngineeringIntent(input: Readonly<{
  objective: string;
  policy: TaskPolicy;
  correction?: EngineeringIntentCorrection
}>): EngineeringIntentAssessment {
  const record = ownRecord(input, ['objective', 'policy'], ['correction']);
  const objective = utf8Text(record.objective, maximumObjectiveBytes);
  if (!policies.includes(record.policy as TaskPolicy))
    throw new Error('Unsupported engineering intent task policy');
  const policy = record.policy as TaskPolicy;
  const correction = Object.hasOwn(record, 'correction') ? decodeEngineeringIntentCorrection(record.correction) : undefined;
  const objectives = correction?.objectives ?? recognize(objective, objectiveLexicon);
  const deliverables = correction?.deliverables ?? recognize(objective, deliverableLexicon);
  const impacts = correction?.impacts ?? recognize(objective, impactLexicon);
  const strategySteps = ['Ground the provisional interpretation in current project facts, requested artifacts and prior owner decisions.'];
  for (const selected of objectives)
    strategySteps.push(strategy[selected]);
  const suggested = new Set<EvidenceKind>(['review']);
  const unknowns = ['Project dependencies, indirect impact and current implementation behavior were not inspected.',
    'Available tools, qualified hosts and separately granted effects or budgets are unknown to this assessment.'];
  if (!objectives.length)
    unknowns.push('No supported objective keyword was recognized; the intended engineering outcome remains unresolved.');
  if (!deliverables.length)
    unknowns.push('No supported deliverable keyword was recognized; the intended artifact remains unresolved.');
  if (!impacts.length)
    unknowns.push(correction ? 'No impact tags were selected; absence of tags is not evidence of no impact.' :
      'No supported impact keyword was recognized; absence of tags is not evidence of no impact.');
  if (correction)
    unknowns.push('Developer tags replace lexical candidates; their semantic completeness and actual project impact have not been verified.');
  if (/\b(?:no|not|never|without|only|instead|unless|if|rather than)\b|\b(?:don't|do not)\b/i.test(objective))
    unknowns.push('Constraint, contrast or conditional wording is present; this baseline does not resolve negation, quotation or conditional scope.');
  if (/\b(?:screenshot|image|visual asset|audio|video|animation|spreadsheet|presentation)\b/i.test(objective))
    unknowns.push('The text names an artifact outside this assessment vocabulary; its requested format, editability and specialized tools remain unresolved.');
  const changeIntent = objectives.some(selected => ['implement', 'repair', 'refactor', 'optimize', 'migrate'].includes(selected));
  if (changeIntent && policy !== 'implement')
    unknowns.push(`Change-oriented keywords coexist with the saved ${policy} policy; reconcile the requested outcome with separately established grants before considering effects.`);
  if (!changeIntent && policy === 'implement')
    unknowns.push('An implementation policy does not establish that this particular request asks for source changes.');
  if (objectives.some(selected => ['design', 'plan', 'implement', 'migrate', 'release'].includes(selected)) || deliverables.includes('design') || deliverables.includes('prototype'))
    suggested.add('plan');
  if (changeIntent || deliverables.includes('source') || deliverables.includes('build')) {
    suggested.add('compiler');
    suggested.add('tests');
  }
  if (deliverables.includes('tests'))
    suggested.add('tests');
  if (impacts.includes('ui') || impacts.includes('accessibility') || impacts.includes('localization')) {
    strategySteps.push('When a qualified host is available and separately authorized, inspect the actual rendered interface and exercise relevant interaction, responsive, accessibility and recovery states.');
    suggested.add('visual');
    suggested.add('tests');
  }
  if (impacts.some(selected => ['data', 'authentication', 'api', 'compiler', 'native-code', 'permissions', 'infrastructure'].includes(selected)) || /\b(?:logic|state|session|routes?)\b/i.test(objective)) {
    strategySteps.push('Trace actual consumers and dependent user journeys; add rendered interaction checks when project facts establish interface impact, even if no UI file changes.');
    unknowns.push('Dependent UI and user journeys cannot be resolved from request text; actual project graphs or observations are required.');
    suggested.add('tests');
  }
  if (impacts.includes('performance'))
    strategySteps.push('Keep measured runtime, compiler, memory and footprint results separate; request text supplies no performance evidence.');
  const requestSha256 = createHash('sha256').update(JSON.stringify({ schemaVersion: 1, objective, policy, correction: correction ?? null }), 'utf8').digest('hex');
  return Object.freeze({
    schemaVersion: 1, status: 'provisional', requestSha256, source: correction ? 'developer-correction' : 'automatic',
    objectives, deliverables, impacts, strategySteps: Object.freeze(strategySteps), suggestedEvidence: Object.freeze(evidenceOrder.filter(kind => suggested.has(kind))),
    unknowns: Object.freeze(unknowns), limits: Object.freeze([
      'Deterministic English lexical baseline only; no semantic parser or general negation, quotation, conditional or multilingual understanding is claimed.',
      'No project files, compiler graph, runtime observations, tool availability or prior owner decisions were inspected.',
      'Tags, strategy and suggested evidence are advisory. They grant no action, path, command, network, execution, budget or publication authority and create no evidence.',
    ])
  });
}

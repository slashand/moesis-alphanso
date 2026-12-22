import { createHash } from 'node:crypto';

/** An identified engineering entity. A kind does not determine the properties it can supply. */
export interface EngineeringEntity {
  readonly id: string;
  readonly kind: 'configuration' | 'dependency' | 'deployment' | 'executable' | 'objective' | 'process' | 'repository' | 'resource' | 'service';
  readonly label: string;
}

/** A property on an entity in the same snapshot. */
export interface EngineeringFact {
  readonly entity: string;
  readonly property: string;
}

/** A host-supplied observation. Omission of value records explicit uncertainty. */
export interface EngineeringObservation extends EngineeringFact {
  readonly source: string;
  readonly sourceSha256?: string;
  readonly value?: EngineeringValue;
}

/** An objective step. Each prerequisite group requires any one member to be satisfied. */
export interface EngineeringObjective {
  readonly dependsOn: readonly string[];
  readonly id: string;
  readonly label: string;
  readonly prerequisites: readonly (readonly string[])[];
}

/** A read-only evaluation inputs snapshot. Hosts enforce the authority for observations and effects. */
export interface EngineeringPlanInput {
  readonly entities: readonly EngineeringEntity[];
  readonly objectives: readonly EngineeringObjective[];
  readonly observations: readonly EngineeringObservation[];
  readonly requirements: readonly EngineeringRequirement[];
  readonly scope: string;
}

/** A comparison across two observed properties, or between an observation and explicit intent. */
export interface EngineeringRequirement {
  readonly actual: EngineeringFact;
  readonly expected: {
    readonly fact: EngineeringFact
  } | {
    readonly value: EngineeringValue
  };
  readonly id: string;
  readonly label: string;
  readonly operator: 'equals' | 'minimum' | 'maximum';
}

/** A bounded scalar used as observed data or declared intent. */
export type EngineeringValue = string | number | boolean;

type State = 'met' | 'blocked' | 'unknown';

interface Comparison {
  readonly actual: Reading;
  readonly actualFact: EngineeringFact;
  readonly expected: Reading;
  readonly expectedFact?: EngineeringFact;
  readonly id: string;
  readonly label: string;
  readonly operator: EngineeringRequirement['operator'];
  readonly reason: 'disagrees' | 'matches' | 'unavailable' | 'conflicting' | 'incompatible';
  readonly state: State;
}

interface Reading {
  readonly evidence: readonly EngineeringObservation[];
  readonly state: 'conflicting' | 'observed' | 'unavailable';
  readonly value?: EngineeringValue;
}

function array<T>(value: readonly T[], maximum: number): readonly T[] {
  if (!Array.isArray(value) || value.length > maximum || Object.keys(value).length !== value.length || Array.from({ length: value.length }, (_, index) => index).some(index => !Object.hasOwn(value, index))) {
    throw new Error('Engineering plan collection is unavailable or exceeds its limit.');
  }
  return value;
}

function compare(requirement: EngineeringRequirement, actual: Reading, expected: Reading): Comparison {
  const { id, label, operator } = requirement;
  const reason = actual.state === 'conflicting' || expected.state === 'conflicting' ? 'conflicting' :
    actual.state !== 'observed' || expected.state !== 'observed' ? 'unavailable' :
      typeof actual.value !== typeof expected.value || operator !== 'equals' && typeof actual.value !== 'number' ? 'incompatible' :
        (operator === 'equals' ? actual.value === expected.value : operator === 'minimum' ? Number(actual.value) >= Number(expected.value) : Number(actual.value) <= Number(expected.value)) ? 'matches' : 'disagrees';
  return {
    id, label, operator, actual, actualFact: requirement.actual, expected,
    ...('fact' in requirement.expected ? { expectedFact: requirement.expected.fact } : {}),
    reason, state: reason === 'matches' ? 'met' : reason === 'disagrees' ? 'blocked' : 'unknown'
  };
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function identifier(value: string): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$(?![\s\S])/.test(value)) {
    throw new Error('Invalid engineering identifier.');
  }
  return value;
}

function index<T extends {
  readonly id: string;
  readonly label: string
}>(values: readonly T[], maximum: number): Map<string, T> {
  const result = new Map<string, T>();
  for (const entry of array(values, maximum)) {
    if (result.has(identifier(entry.id))) {
      throw new Error('Duplicate engineering identifier.');
    }
    label(entry.label);
    result.set(entry.id, entry);
  }
  return result;
}

function label(value: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 512 || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(value)) {
    throw new Error('Invalid engineering label or source.');
  }
  return value;
}

function reading(evidence: readonly EngineeringObservation[]): Reading {
  const sorted = [...evidence].sort((left, right) => left.source < right.source ? -1 : left.source > right.source ? 1 : 0);
  const values = new Set(sorted.map(entry => entry.value).filter(value => value !== undefined));
  if (values.size > 1) {
    return { state: 'conflicting', evidence: sorted };
  }
  if (values.size === 0 || sorted.some(entry => entry.value === undefined)) {
    return { state: 'unavailable', evidence: sorted };
  }
  return { state: 'observed', value: sorted[0].value, evidence: sorted };
}

function scalar(value: EngineeringValue): EngineeringValue {
  if (typeof value === 'boolean' || Number.isSafeInteger(value)) {
    return value;
  }
  if (typeof value === 'string') {
    return label(value);
  }
  throw new Error('Engineering values must be bounded strings, booleans or safe integers.');
}

function state(states: readonly State[], any: boolean): State {
  if (states.includes(any ? 'met' : 'blocked')) {
    return any ? 'met' : 'blocked';
  }
  if (states.includes('unknown')) {
    return 'unknown';
  }
  return any ? 'blocked' : 'met';
}

/** Evaluate fresh observations and propagate prerequisite outcomes through a bounded objective DAG. */
export function assessEngineeringPlan(input: EngineeringPlanInput) {
  const scope = identifier(input.scope);
  const entities = index(input.entities, 128);
  for (const entry of entities.values()) {
    if (!['configuration', 'dependency', 'deployment', 'executable', 'objective', 'process', 'repository', 'resource', 'service'].includes(entry.kind)) {
      throw new Error('Invalid engineering entity kind.');
    }
  }
  const objectives = index(input.objectives, 64);
  const requirements = index(input.requirements, 128);
  const factKey = (fact: EngineeringFact) => {
    if (!entities.has(identifier(fact.entity))) {
      throw new Error('Observation or requirement references an unknown entity.');
    }
    return `${fact.entity}\0${identifier(fact.property)}`;
  };
  const evidence = new Map<string, EngineeringObservation[]>();
  for (const entry of array(input.observations, 384)) {
    const key = factKey(entry);
    const source = label(entry.source);
    if (entry.sourceSha256 !== undefined && !/^[a-f0-9]{64}$/.test(entry.sourceSha256)) {
      throw new Error('Invalid engineering evidence digest.');
    }
    const values = evidence.get(key) ?? [];
    if (values.some(value => value.source === source)) {
      throw new Error('Duplicate observation of the same engineering fact by one source.');
    }
    values.push({
      entity: entry.entity, property: entry.property, source,
      ...(entry.sourceSha256 === undefined ? {} : { sourceSha256: entry.sourceSha256 }),
      ...(entry.value === undefined ? {} : { value: scalar(entry.value) })
    });
    evidence.set(key, values);
  }

  const comparisons = new Map<string, Comparison>();
  for (const requirement of requirements.values()) {
    const actual = reading(evidence.get(factKey(requirement.actual)) ?? []);
    if (!['equals', 'minimum', 'maximum'].includes(requirement.operator) || Number(Object.hasOwn(requirement.expected, 'fact')) + Number(Object.hasOwn(requirement.expected, 'value')) !== 1) {
      throw new Error('Invalid engineering comparison.');
    }
    const expected: Reading = 'fact' in requirement.expected ? reading(evidence.get(factKey(requirement.expected.fact)) ?? []) :
      { state: 'observed', value: scalar(requirement.expected.value), evidence: [] };
    comparisons.set(requirement.id, compare(requirement, actual, expected));
  }

  const results = new Map<string, {
    dependsOn: readonly string[];
    evidenceSha256: string;
    id: string;
    label: string;
    prerequisites: readonly (readonly string[])[];
    state: State
  }>();
  const visiting = new Set<string>();
  const resolve = (id: string): NonNullable<ReturnType<typeof results.get>> => {
    const cached = results.get(id);
    if (cached) {
      return cached;
    }
    const objective = objectives.get(id);
    if (!objective || visiting.has(id)) {
      throw new Error('Objective dependency is unknown or cyclic.');
    }
    visiting.add(id);
    const dependsOn = array(objective.dependsOn, 32);
    if (new Set(dependsOn).size !== dependsOn.length) {
      throw new Error('Duplicate objective dependency.');
    }
    const dependencies = dependsOn.map(resolve);
    const prerequisites = array(objective.prerequisites, 32);
    if (!dependsOn.length && !prerequisites.length) {
      throw new Error('An objective needs an observable prerequisite or a dependency.');
    }
    const groups = prerequisites.map(group => {
      if (!array(group, 16).length || new Set(group).size !== group.length) {
        throw new Error('Objective prerequisite alternatives must be nonempty and distinct.');
      }
      return group.map(requirement => {
        const result = comparisons.get(requirement);
        if (!result) {
          throw new Error('Objective references an unknown engineering requirement.');
        }
        return result;
      });
    });
    const outcome = state([...dependencies.map(dependency => dependency.state), ...groups.map(group => state(group.map(entry => entry.state), true))], false);
    const result = {
      id, label: objective.label, state: outcome, dependsOn, prerequisites,
      evidenceSha256: digest({ scope, id, prerequisites: groups, dependencies: dependencies.map(entry => entry.evidenceSha256) })
    };
    visiting.delete(id);
    results.set(id, result);
    return result;
  };

  return {
    schemaVersion: 1 as const, scope,
    planSha256: digest({ scope, entities: [...entities.values()], objectives: [...objectives.values()], requirements: [...requirements.values()] }),
    entities: [...entities.values()],
    comparisons: [...comparisons.values()],
    objectives: [...objectives.keys()].map(resolve)
  };
}

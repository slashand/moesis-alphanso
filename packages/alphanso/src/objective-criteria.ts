import type { CheckStanding } from './engineering-records.js';
import type { ProjectIndex } from './project-intelligence.js';

/** Something that must hold for an objective to be reached, in the developer's words. */
export type ObjectiveCriterion = Readonly<{
  id: string;
  at: string;
  text: string;
  /** The check that proves it, by its key. Without one the developer judges it. */
  check?: string;
  /** What the developer judged, for exactly the project that was saved then. */
  judged?: Readonly<{
    at: string;
    index: string;
    met: boolean
  }>
}>;

/** A requirement with what the evidence says now. `changed` had a result before the project changed. */
export type CriterionStanding = Readonly<{
  id: string;
  text: string;
  check?: string;
  state: 'changed' | 'met' | 'not-met' | 'open';
  reason: string;
  sessionId?: string;
  evidenceId?: string
}>;

/** One change of the requirements. An entry with an identity and no text removes that requirement. */
export type CriterionInput = Readonly<{
  id?: string;
  text?: string;
  check?: string;
  met?: boolean
}>;

export const maximumCriteria = 20;

/** Applies one change to the requirements of an objective. A judgment is tied to the project as it is saved now. */
export function changeCriteria(criteria: readonly ObjectiveCriterion[], input: CriterionInput, index: string, at: string, id: string): ObjectiveCriterion[] {
  const { check, met } = input;
  const text = input.text?.trim();
  const current = criteria.find(item => item.id === input.id);
  if (input.id && !current)
    throw new Error('That requirement is no longer there.');
  if (current && met !== undefined) {
    if (current.check)
      throw new Error('A check decides this requirement. Run it to see whether it is met.');
    return criteria.map(item => item === current ? { ...item, judged: { at, index, met } } : item);
  }
  if (current && !text)
    return criteria.filter(item => item !== current);
  if (!text || text.length > 300)
    throw new Error('Write a requirement of 1 to 300 characters.');
  if (criteria.some(item => item !== current && item.text === text))
    throw new Error('That requirement is already there.');
  if (!current && criteria.length >= maximumCriteria)
    throw new Error(`An objective holds ${maximumCriteria} requirements. Update an existing one.`);
  const next = { id: current?.id ?? id, at, text, ...(check ? { check } : {}) };
  return current ? criteria.map(item => item === current ? next : item) : [...criteria, next];
}

/** What the evidence says about every requirement now. Without applicable evidence a requirement stays open. */
export function criterionStandings(criteria: readonly ObjectiveCriterion[], standings: readonly CheckStanding[], index: ProjectIndex | undefined): CriterionStanding[] {
  return criteria.map(({ check, id, judged, text }): CriterionStanding => {
    if (check) {
      const standing = standings.find(item => item.key === check);
      const state = standing?.state === 'passed' ? 'met' : standing?.state === 'failed' ? 'not-met' : standing?.state === 'stale' ? 'changed' : 'open';
      const reason = { changed: 'Its check ran before the files changed.', met: 'Its check passed on the current files.', 'not-met': 'Its check failed on the current files.', open: 'Its check has no result for the current files.' }[state];
      return { id, text, check, state, reason, ...(standing ? { sessionId: standing.sessionId, evidenceId: standing.evidenceId } : {}) };
    }
    if (!judged)
      return { id, text, state: 'open', reason: 'Not judged yet.' };
    if (index?.identity !== judged.index)
      return { id, text, state: 'changed', reason: 'You judged it before the project changed.' };
    return { id, text, state: judged.met ? 'met' : 'not-met', reason: 'You judged it for exactly these files.' };
  });
}

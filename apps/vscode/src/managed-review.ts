import { createHash, randomUUID } from 'node:crypto';
import type { ProjectSession, projectReview } from '@moesis/alphanso/project-workspace';

type Review = ReturnType<typeof projectReview>;
type Fact = {
  kind: string;
  text: string
};
/**
 * A managed feature as the developer may see it: what it does and which account or workspace it belongs to, with its
 * credit price when the service meters it. During Early Access there is no `price`: nothing is charged, and nothing here
 * may be read as a charge. The managed profile, model and connection behind it stay in the private API
 * (docs/contracts/intelligence-ownership.md).
 */
type Choice = {
  operation: string;
  name: string;
  role: string;
  version: string;
  workspace: string;
  scope: string;
  price?: {
    available: number;
    cost: number
  }
};
const line = (value: unknown, limit: number) => typeof value === 'string' && value.trim() ? value.slice(0, limit) : undefined;
const whole = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** The parts an assessment may be divided into, in the order they are shown, with the name of each. */
const partNames = new Map([
  ['revised', 'Revised objective'], ['fact', 'Established'], ['conflict', 'Conflicting'], ['missing', 'Missing evidence'],
  ['observed', 'Observed dependency'], ['predicted', 'Predicted effect'], ['check', 'Likely check'],
  ['unmet', 'Not met'], ['unknown', 'Unknown'], ['met', 'Met'],
  ['confirmed', 'Confirmed effect'], ['uncertain', 'Uncertain effect'], ['next', 'Inspect next']
]);
function publicParts(value: unknown): Part[] {
  const numbers = (items: unknown) => Array.isArray(items) ? items.filter((item): item is number => Number.isInteger(item)).slice(0, 6) : [];
  const parts = (Array.isArray(value) ? value.slice(0, 10) : []).flatMap((item: Record<string, unknown> | null) => {
    const name = partNames.get(String(item?.kind)), text = line(item?.text, 2000);
    return name && text ? [{ kind: String(item!.kind), name, text, citations: numbers(item!.citations) }] : [];
  });
  const order = [...partNames.keys()];
  return parts.sort((left, right) => order.indexOf(left.kind) - order.indexOf(right.kind));
}

/** Keeps only the assessment and how it was paid for, with their expected types, even if a service sends more. */
function publicResult(value: unknown): Result | undefined {
  const data = value as {
    assessment?: Record<string, unknown>;
    receipt?: Record<string, unknown>
  } | undefined;
  const assessment = data?.assessment, receipt = data?.receipt;
  const text = (item: unknown) => typeof item === 'string' ? item.slice(0, 600) : undefined;
  const finding = text(assessment?.finding), uncertainty = text(assessment?.uncertainty), next = text(assessment?.next);
  const citations = Array.isArray(assessment?.citations) ? assessment.citations.filter((item): item is number => Number.isInteger(item)).slice(0, 6) : [];
  const charged = receipt?.included === true ? null : receipt?.charged;
  if (!finding || !uncertainty || !next || typeof receipt?.id !== 'string' || charged !== null && !whole(charged))
    return undefined;
  return { assessment: { finding, uncertainty, next, citations, parts: publicParts(assessment?.items) }, receipt: { id: receipt.id.slice(0, 100), charged } };
}

/**
 * Keeps only the public fields of an offered option, even if a service sends more. An option without a whole price is
 * dropped unless the service said its work is included: a missing number is never treated as free or as a charge.
 */
function publicChoice(item: Record<string, unknown> | null, included: boolean): Choice[] {
  const operation = line(item?.operation, 80), name = line(item?.name, 120), role = line(item?.role, 120), version = line(item?.version, 64);
  const workspace = line(item?.workspace, 320), scope = line(item?.scope, 64);
  if (!operation || !name || !role || !version || !workspace || !scope)
    return [];
  const choice = { operation, name, role, version, workspace, scope };
  if (included)
    return [choice];
  const { available, cost } = item!;
  return whole(available) && whole(cost) && cost > 0 ? [{ ...choice, price: { available, cost } }] : [];
}
type Part = {
  kind: string;
  name: string;
  text: string;
  citations: number[]
};
type Result = {
  assessment: {
    finding: string;
    uncertainty: string;
    next: string;
    citations: number[];
    parts: Part[]
  };
  receipt: {
    /** The credits charged, or null when the review was included. */
    charged: number | null;
    id: string
  }
};

/** A refusal from the managed service. `code` is absent when no answer arrived, so the outcome is unknown. */
export class ManagedRefusal extends Error {
  public readonly code?: string;

  public constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}
/** The request may have been carried out: asking again with the same id can only return its answer. */
const unsettled = (failure: unknown) => failure instanceof ManagedRefusal && (!failure.code || ['internal', 'review-pending', 'unreachable'].includes(failure.code));
/** The request was turned away before anything was sent, and the same preview may be used again. */
const deferred = (failure: unknown) => failure instanceof ManagedRefusal && ['managed-busy', 'rate-limited'].includes(failure.code ?? '');

/** The signed-in host owns transport and credentials. */
export type ManagedTransport = (path: 'options' | 'review', body?: unknown, origin?: string) =>
  Promise<{
    origin: string;
    data: unknown
  }>;

/** Text that looks like a credential. It keeps a preview on this computer. */
export const sensitive = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-|ghp_|mct_|mss_|AKIA)[a-z0-9_-]{12,}|\b(?:password|api[_ -]?key|secret|token|authorization)\s*[:=]\s*\S|:\/\/[^\s/]+:[^\s/]+@/i;

/** Only the text in this list may be disclosed. No excerpts, absolute roots, check output or credentials. */
export function observations(session: ProjectSession, review: Review): Fact[] {
  const first = session.investigations[0];
  const last = session.investigations.at(-1);
  if (!first || !last || !review.current)
    throw new Error('Refresh the investigation against saved inputs before preparing a managed review.');
  const facts: Fact[] = [{ kind: 'objective', text: first.question }];
  if (first.question !== last.question)
    facts.push({ kind: 'follow-up', text: last.question });
  const shared = review.guidance.slice(0, 3);
  for (const note of review.decisions.slice(0, 8 - shared.length))
    facts.push({ kind: 'decision', text: note.text });
  for (const note of shared)
    facts.push({ kind: 'decision', text: note.text + ' (shared by ' + note.source + ', version ' + note.revision + ')' });
  if (shared.length && (review.decisions.length > 8 - shared.length || review.guidance.length > shared.length))
    facts.push({ kind: 'limit', text: 'Only the latest decisions are included.' });
  if (review.focus)
    facts.push({ kind: 'focus', text: review.focus });
  else
    for (const path of review.candidates)
      facts.push({ kind: 'candidate', text: path });
  for (const item of review.checks) {
    facts.push({ kind: 'check', text: item.label + ' — ' + item.state });
  }
  if (['failed', 'recheck', 'interrupted'].includes(review.state))
    facts.push({ kind: 'problem', text: review.action });
  for (const item of review.recurring.slice(0, 3))
    facts.push({ kind: 'limit', text: 'Earlier failures in this project for ' + item.label + ' × ' + item.failed + '. Historical only.' });
  for (const text of review.warnings)
    facts.push({ kind: 'limit', text });
  for (const edge of last.report.impact.slice(0, 6))
    facts.push({ kind: 'dependency', text: edge.path + ':' + edge.line + ' → ' + edge.via });
  if (last.report.impact.length > 6)
    facts.push({ kind: 'limit', text: 'Only six dependency observations supplied.' });
  if (facts.length > 32 || JSON.stringify(facts).length > 12000 || facts.some(item => item.text.length > 2000))
    throw new Error('This preview is too large. Select one file or shorten the objective.');
  if (facts.some(item => sensitive.test(item.text)))
    throw new Error('A possible credential is present. Keep this review local.');
  return facts;
}

function allowed(choice: Choice, facts: Fact[]) {
  const evidence = (kind: string) => facts.some(fact => fact.kind === kind);
  switch (choice.operation) {
    case 'moesis.prompt-improvement':
    case 'moesis.context-synthesis': return true;
    case 'moesis.impact-analysis': return evidence('dependency');
    case 'alphanso.verification': return evidence('check');
    case 'alphanso.recovery': return evidence('problem');
    default: return false;
  }
}

/** Identifies the evidence a preview or an answer rests on. Shared decisions are named apart, because they can change elsewhere. */
function fingerprint(session: ProjectSession, review: Review) {
  return createHash('sha256').update(JSON.stringify([session.project.identity, session.id, session.revision,
  session.investigations.at(-1)?.indexIdentity, review.current, review.state, review.decisions, review.checks])).digest('hex');
}

/** One-use preview retained only in this editor panel. The webview can choose an offered version, never supply the facts. */
export function managedReview(send: ManagedTransport) {
  type Preview = {
    id: string;
    included: boolean;
    options: Choice[];
    facts: Fact[];
    origin: string;
    expires: number;
    basis: string;
    /** The shared decisions it contains, each with its version. */
    guidance: string
  };
  let pending: Preview | undefined;
  // A request whose outcome is not known yet. It keeps its id and exact evidence, so it can be asked about, not repeated.
  let waiting: {
    choice: Choice;
    preview: Preview
  } | undefined;
  let answer: {
    basis: string;
    choice: Choice;
    result: Result;
    facts: Fact[]
  } | undefined;
  let busy = false;
  function view(session: ProjectSession, review: Review) {
    const basis = fingerprint(session, review);
    if (pending && (pending.basis !== basis || pending.guidance !== JSON.stringify(review.guidance) || pending.expires <= Date.now()))
      pending = undefined;
    // An answer keeps the versions that informed it, and a request without an answer stays known, even when a shared
    // decision is amended or cannot be confirmed meanwhile.
    if (answer && answer.basis !== basis)
      answer = undefined;
    if (waiting && waiting.preview.basis !== basis)
      waiting = undefined;
    return { pending, answer, busy, waiting: waiting && { name: waiting.choice.name } };
  }

  async function prepare(session: ProjectSession, review: Review) {
    if (busy)
      return;
    busy = true;
    pending = undefined;
    answer = undefined;
    waiting = undefined;
    try {
      const facts = observations(session, review);
      const { origin, data } = await send('options');
      const answered = data as {
        access?: unknown;
        notice?: {
          message?: unknown
        } | null;
        options?: unknown
      };
      const included = answered.access === 'early-access';
      const offered = (Array.isArray(answered.options) ? answered.options.slice(0, 100) : []).flatMap(item => publicChoice(item as Record<string, unknown> | null, included));
      const options = offered.filter(item => allowed(item, facts));
      if (!options.length)
        throw new Error(offered.length ? 'The managed operations you can use need different evidence, such as a run check or a resolved dependency. The local review is available.'
          : line(answered.notice?.message, 220) ?? 'No managed operation is available for this account. The local review is available.');
      pending = { id: randomUUID(), included, options, facts, origin, expires: Date.now() + 180000, basis: fingerprint(session, review), guidance: JSON.stringify(review.guidance) };
    } finally {
      busy = false;
    }
  }

  /** Sends exactly what was approved. Asking again about a waiting request sends the same id, which the service answers from its record. */
  async function ask(preview: Preview, choice: Choice) {
    busy = true;
    waiting = { preview, choice };
    try {
      const { data } = await send('review', { id: preview.id, version: choice.version, facts: preview.facts }, preview.origin);
      const result = publicResult(data);
      if (!result || result.receipt.charged !== (choice.price?.cost ?? null))
        throw new ManagedRefusal(choice.price ? 'No confirmed answer. Check your credits before another attempt.' : 'The answer could not be read. Nothing was changed.', 'unreadable');
      answer = { basis: preview.basis, choice, result, facts: preview.facts };
      waiting = undefined;
    } catch (failure) {
      if (!unsettled(failure))
        waiting = undefined;
      if (deferred(failure))
        pending = preview;
      throw failure;
    } finally {
      busy = false;
    }
  }

  async function dispatch(session: ProjectSession, review: Review, id: string, version: string) {
    const preview = view(session, review).pending;
    const choice = preview?.options.find(item => item.version === version);
    if (busy || !preview || preview.id !== id || !choice || (choice.price && choice.price.available < choice.price.cost) || !review.current ||
      JSON.stringify(preview.facts) !== JSON.stringify(observations(session, review)))
      throw new Error('The evidence or offer changed. Review the options again before sending.');
    pending = undefined;
    await ask(preview, choice);
  }

  /** Asks for the answer to a request that may already have run. It is never sent a second time. */
  async function recheck(session: ProjectSession, review: Review) {
    view(session, review);
    if (busy || !waiting)
      throw new Error('There is no managed review waiting for an answer.');
    await ask(waiting.preview, waiting.choice);
  }
  return {
    dispatch, prepare, recheck, view, clear: () => {
      pending = undefined;
      answer = undefined;
      waiting = undefined;
    }
  };
}

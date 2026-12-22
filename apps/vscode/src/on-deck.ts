import { createHash, randomUUID } from 'node:crypto';
import type { Memento } from 'vscode';

/** A transport window belongs to one connection and one request in one objective. */
export type Destination = {
  agent: string;
  conversation: string;
  generation: string;
  mode?: string;
  model?: string;
  permission: string;
  profile: string;
  project: string;
  scope: string;
  session: string;
  turn: string;
  window?: 'pull' | 'direct';
};
type Scope = Pick<Destination, 'scope' | 'project' | 'session'>;
type Item = {
  advice?: string;
  id: string;
  note?: string;
  revision: number;
  state: 'held' | 'waiting' | 'after' | 'unknown' | 'local' | 'confirmed' | 'executing' | 'completed' | 'rejected';
  claim?: string;
  target: Destination;
  text: string;
};
const actions = ['stage', 'hold', 'remove', 'up', 'down', 'edit', 'local', 'inject', 'after', 'assist'] as const;

/** A revision is mandatory for every change to an existing draft. */
export type DeckRequest = {
  action: typeof actions[number];
  automatic?: boolean;
  id: string;
  project: string;
  revision: number;
  session: string;
  text?: string;
  turn: string;
  type: 'deck';
};

/** Reject incomplete or unbounded actions from the page before accessing local drafts. */
export function decodeDeck(value: Record<string, unknown>): DeckRequest | undefined {
  if (!actions.some(action => action === value.action) ||
    value.action === 'assist' && typeof value.automatic !== 'boolean' ||
    ![value.project, value.session, value.turn, value.id].every(entry => typeof entry === 'string' && entry.length <= 256) ||
    !Number.isSafeInteger(value.revision) ||
    (value.action === 'stage' || value.action === 'edit') && (typeof value.text !== 'string' || !value.text.trim() || value.text.length > 20_000))
    return;
  return value as DeckRequest;
}

const key = ({ scope, project, session }: Scope) => 'moesis.deck.1.' + createHash('sha256').update(JSON.stringify([scope, project, session])).digest('hex');
const same = (a: Destination, b?: Destination) => b && a.generation === b.generation && a.turn === b.turn &&
  a.model === b.model && a.agent === b.agent && a.mode === b.mode && a.window === b.window && a.conversation === b.conversation &&
  a.profile === b.profile && a.permission === b.permission && key(a) === key(b);
const armed = (item: Item) => item.state === 'waiting' || item.state === 'after';

/** Workspace-private, ordered drafts. Arming expires on restart. Persist uncertainty before any release to a transport. */
export class OnDeck {
  private readonly assisted = new WeakSet<Destination>();
  private pending = Promise.resolve();
  private readonly handed = new Set<string>();
  public readonly generation = randomUUID();

  public constructor(private readonly storage: Pick<Memento, 'get' | 'update'>) { }

  private entries(scope: Scope): Item[] {
    return this.storage.get<Item[]>(key(scope), []).map(stored => ({ ...stored })).map(item => item.state === 'executing' && item.target.generation !== this.generation
      ? { ...item, state: 'unknown', note: 'The session ended without a matching result.' } : armed(item) && item.target.generation !== this.generation
      ? { ...item, state: 'held', note: 'Restarted. Review before sending.' } : item);
  }

  /** The page gets no account identifier, transport ticket or credential. */
  public view(scope: Scope, current?: Destination) {
    return this.entries(scope).map(({ id, text, revision, state, note, target, advice }) => ({
      id, text, revision, note, advice, agent: target.agent, model: target.model,
      state: state === 'unknown' && this.handed.has(key(target) + id) ? 'handed' : (state === 'waiting' || state === 'after') && !same(target, current) ? 'held' : state,
      active: Boolean(same(target, current))
    }));
  }

  private async update<T>(scope: Scope, change: (items: Item[]) => T) {
    const result = this.pending.then(async () => {
      const items = this.entries(scope);
      const reply = change(items);
      await this.storage.update(key(scope), items.length ? items : undefined);
      return reply;
    });
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }

  /** Local assistance is shared by both composers for this live destination only. */
  public assisting(target?: Destination) {
    return Boolean(target && this.assisted.has(target));
  }

  /** Apply only to the exact revisions read by the host. A claimed delivery always wins a race. */
  public async review(scope: Scope, current: Destination | undefined, results: readonly {
    answer?: string;
    advice?: string;
    id: string;
    revision: number;
    text: string;
  }[], automatic: boolean, valid: () => boolean) {
    return this.update(scope, items => {
      if (!valid() || automatic && !this.assisting(current))
        return false;
      let changed = false;
      for (const result of results) {
        const item = items.find(entry => entry.id === result.id && entry.revision === result.revision);
        if (!item || item.text !== result.text || !(item.state === 'held' || automatic && item.state === 'waiting') ||
          (current ? !same(item.target, current) : item.state !== 'held'))
          continue;
        if (result.answer) {
          item.state = 'local';
          item.note = result.answer;
          item.advice = undefined;
        } else
          item.advice = result.advice;
        item.revision++;
        changed = true;
      }
      return changed;
    });
  }

  /** Edits always revoke authorization. Assistance grants no permission to send. */
  public async change(scope: Scope, request: DeckRequest, current?: Destination) {
    if (request.action === 'assist') {
      if (!current || current.generation !== this.generation || current.turn !== request.turn || key(scope) !== key(current))
        return false;
      if (request.automatic === true)
        this.assisted.add(current);
      else
        this.assisted.delete(current);
      return true;
    }
    return this.update(scope, items => {
      const { action, text, revision, id } = request;
      if (action === 'stage' && items.some(item => item.id === id))
        return false;
      const at = items.findIndex(item => item.id === id && item.revision === revision);
      const valid = current && key(current) === key(scope) && current.turn === request.turn;
      const item: Item = action === 'stage' && valid && items.length < 12
        ? { id, revision: 0, target: current, text: text!, state: 'held' } : items[at];
      if (!item || action === 'stage' && item.revision)
        return false;
      if (item.state === 'unknown' || item.state === 'executing')
        return false;
      if (action === 'local') {
        if (!valid || !same(item.target, current) || item.state !== 'waiting')
          return false;
        item.state = 'held';
        item.note = 'Injection withdrawn.';
        item.revision++;
        return true;
      }
      if (action === 'remove') {
        items.splice(at, 1);
        return true;
      }
      if (action === 'stage')
        items.push(item);
      if (action === 'up' || action === 'down') {
        items.splice(at, 1);
        items.splice(Math.max(0, at + (action === 'up' ? -1 : 1)), 0, item);
      } else {
        if (['unknown', 'confirmed', 'completed', 'local'].includes(item.state))
          return false;
        if (action === 'edit') {
          item.text = text!;
          item.advice = undefined;
        }
        item.note = undefined;
        item.state = 'held';
        if (valid && same(item.target, current)) {
          if (action === 'inject' && current.window)
            item.state = 'waiting';
          if (action === 'after' && !items.some(other => other.state === 'after'))
            item.state = 'after';
        }
      }
      item.revision++;
      return true;
    });
  }

  /** Release at most one prompt per real window. No retries, even if the transport dies before acknowledgement. */
  public async take(target: Destination, route: 'waiting' | 'after', active: () => boolean) {
    if (target.generation !== this.generation || !active() || !this.entries(target).some(item => item.state === route && same(item.target, target)))
      return;
    const next = await this.update(target, items => {
      const item = items.find(candidate => candidate.state === route && same(candidate.target, target));
      if (!item || !active())
        return;
      item.state = 'unknown';
      item.claim = randomUUID();
      item.revision++;
      return { id: item.id, text: item.text };
    });
    if (next && active()) {
      this.handed.add(key(target) + next.id);
      return next;
    }
    if (next)
      await this.receipt(target, next.id, 'rejected');
  }

  /** Only the host may acknowledge a correlated delivery or a proven refusal before dispatch. */
  public async receipt(target: Destination, id: string, state: 'confirmed' | 'executing' | 'completed' | 'rejected') {
    await this.update(target, items => {
      const item = items.find(entry => entry.id === id && same(entry.target, target) && (entry.state === 'unknown' || state === 'completed' && entry.state === 'executing'));
      if (item) {
        item.state = state;
        item.revision++;
      }
    });
    this.handed.delete(key(target) + id);
  }

  /** Close unconsumed windows without turning injections into follow-ups. */
  public async close(target: Destination) {
    this.assisted.delete(target);
    if (!this.entries(target).some(item => armed(item) && same(item.target, target)))
      return;
    await this.update(target, items => {
      for (const item of items.filter(item => armed(item) && same(item.target, target))) {
        item.state = 'held';
        item.note = 'The turn ended before pickup. Review to send as a follow-up.';
        item.revision++;
      }
    });
  }
}

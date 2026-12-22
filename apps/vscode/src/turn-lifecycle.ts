import type { AgentTurnStep, TurnActivity, TurnPhase } from '@moesis/alphanso/project-workspace';
import type { AgentEvent } from '@moesis/moesis/agents';

type Phase = TurnPhase['phase'];
const maximumPhases = 240;

/** Translate only observed operations. Command names and previous prose cannot identify network waits. */
export function phaseText(phase: Phase, agent: string): string {
  const labels: Record<Phase, string> = {
    approval: 'Moesis is waiting for your decision',
    awaiting: agent + ' is awaiting a response',
    dispatch: 'Moesis is preparing the request',
    execute: 'Tool is running a command',
    fetch: 'Tool is waiting on a network operation',
    finishing: 'Moesis is recording the result',
    other: 'Tool is working',
    preparing: 'Alphanso is preparing local evidence',
    read: 'Tool is reading',
    search: 'Tool is searching',
    streaming: agent + ' is streaming text',
    thinking: agent + ' · Model activity',
    working: agent + ' is working'
  };
  return labels[phase];
}

/** A bounded timeline for one attempt. Tool, exchange and transport identifiers have separate lifetimes. */
export class TurnLifecycle {
  private attempts?: number;
  private exchanges?: number;
  private offered?: readonly string[];
  private readonly phases: TurnPhase[] = [{ phase: 'preparing', ms: 0 }];
  private truncated = false;

  private readonly start = performance.now();

  public constructor(_began: number) { }

  /** Record the host's current phase, folding adjacent fragments. */
  public enter(phase: Phase): void {
    if (this.phases.at(-1)?.phase === phase) {
      return;
    }
    this.phases.push({ ms: Math.max(0, Math.floor(performance.now() - this.start)), phase });
    if (this.phases.length > maximumPhases) {
      this.phases.shift();
      this.truncated = true;
    }
  }

  /** Keep a running tool visible across overlapping events until all such tools finish. */
  public follow(event: AgentEvent, steps: Iterable<AgentTurnStep>, asking: boolean): void {
    if (event.type === 'exchange') {
      if (event.phase === 'start') {
        this.exchanges = (this.exchanges ?? 0) + 1;
        this.attempts ??= 0;
        this.offered = event.offered?.filter(name => /^project_[a-z_]+$/.test(name)).slice(0, 100);
      } else if (event.phase === 'attempt') {
        this.attempts = (this.attempts ?? 0) + 1;
      }
    }
    const active = [...steps].reverse().find(item => item.state === 'running' || item.state === 'pending');
    if (asking) {
      this.enter('approval');
    }
    else if (active) {
      const kind = active.kind;
      this.enter(kind === 'fetch' || kind === 'execute' || kind === 'read' || kind === 'search' ? kind : 'other');
    } else if (event.type === 'exchange') {
      this.enter('awaiting');
    }
    else if (event.type === 'text') {
      this.enter('streaming');
    }
    else if (event.type === 'thought') {
      this.enter('thinking');
    }
    else if (event.type === 'tool' && !event.quiet) {
      this.enter('working');
    }
  }

  /** Current phase for both views. */
  public now(agent: string): string {
    return phaseText(this.phases.at(-1)!.phase, agent);
  }

  /** No prompts, arguments, returned text or credential material. */
  public receipt(): TurnActivity {
    return { attempts: this.attempts, exchanges: this.exchanges, offered: this.offered, phases: [...this.phases], ...(this.truncated ? { truncated: true } : {}) };
  }

  /** An older tool step fell outside the replay budget. */
  public trim(): void {
    this.truncated = true;
  }
}

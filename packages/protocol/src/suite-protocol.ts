import { decodeEnvelope } from '@moesis/alphanso';
import type { EngineeringIntentCorrection, EvidenceKind, TaskPolicy } from '@moesis/alphanso';

export type SuiteRequest = {
  protocolVersion: 1;
  id: string;
  expectedRevision: number
} & (
    | {
      action: 'agents' | 'model-history' | 'ready' | 'refresh' | 'tool-problems' | 'tool-project'
    }
    | {
      action: 'workers';
      enabled: boolean;
      concurrency: number
    }
    | {
      action: 'objective';
      objective: string;
      policy: TaskPolicy;
      requiredEvidence: EvidenceKind[];
      sourceIdentity: string;
      prerequisites?: string[]
    }
    | {
      action: 'plan' | 'note';
      taskId: string;
      text: string
    }
    | {
      action: 'task-intent';
      taskId: string;
      correction: EngineeringIntentCorrection | null;
      expectedCorrection: string | null
    }
    | {
      /** `agent` opens the objective's text in the composer of the project page. Nothing sends it. */
      action: 'acceptance-report' | 'agent' | 'cancel' | 'check' | 'facts' | 'impact' | 'inspect' | 'pause' | 'propose' | 'read-context' | 'resume' | 'review' | 'source' | 'worker-retry';
      taskId: string
    }
    | {
      action: 'apply' | 'diff';
      proposalId: string
    }
    | {
      action: 'work-package-template' | 'work-package-review'
    }
  );
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
    throw new Error('Expected a Suite request');
  const result: Record<string, unknown> = {};
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    if (typeof key !== 'string' || !Object.hasOwn(descriptor, 'value'))
      throw new Error('Suite request fields require own data');
    Object.defineProperty(result, key, { value: descriptor.value, enumerable: true });
  }
  return result;
}

function boundedText(value: unknown, maximum = 32000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum)
    throw new Error('Expected bounded nonempty text');
  return value;
}

function choice<Kind extends string>(value: unknown, choices: readonly Kind[]): Kind {
  if (typeof value !== 'string' || !choices.includes(value as Kind))
    throw new Error('Unsupported Suite choice');
  return value as Kind;
}
/** Requests express user intent. Paths, grants, snapshots and tool evidence are host-owned. */
export function decodeSuiteRequest(value: unknown): SuiteRequest {
  const entry = record(value);
  const action = boundedText(entry.action, 40);
  const allowed: Record<string, string[]> = {
    ready: [], refresh: [], agents: [], 'work-package-template': [], 'work-package-review': [], 'tool-problems': [], 'tool-project': [], 'model-history': [],
    workers: ['enabled', 'concurrency'], objective: ['objective', 'policy', 'requiredEvidence', 'sourceIdentity', 'prerequisites'], plan: ['taskId', 'text'], note: ['taskId', 'text'], 'task-intent': ['taskId', 'correction', 'expectedCorrection'],
    check: ['taskId'], 'worker-retry': ['taskId'], 'acceptance-report': ['taskId'], agent: ['taskId'], pause: ['taskId'], resume: ['taskId'], cancel: ['taskId'], source: ['taskId'], inspect: ['taskId'],
    propose: ['taskId'], review: ['taskId'], apply: ['proposalId'], diff: ['proposalId'], facts: ['taskId'], impact: ['taskId'], 'read-context': ['taskId'],
  };
  if (!Object.hasOwn(allowed, action) || Object.keys(entry).some(key => !['protocolVersion', 'id', 'expectedRevision', 'action', ...allowed[action]].includes(key)) ||
    entry.protocolVersion !== 1 || !Number.isSafeInteger(entry.expectedRevision) || typeof entry.expectedRevision !== 'number' || entry.expectedRevision < 0)
    throw new Error('Unsupported Suite request contract');
  const id = boundedText(entry.id, 101);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id))
    throw new Error('Invalid request identity');
  const common = { protocolVersion: 1 as const, id, expectedRevision: entry.expectedRevision };
  if (action === 'task-intent') {
    const command = decodeEnvelope({
      id, expectedRevision: entry.expectedRevision, command: {
        type: 'set-task-intent', taskId: entry.taskId,
        correction: entry.correction, expectedCorrection: entry.expectedCorrection
      }
    }).command;
    if (command.type !== 'set-task-intent')
      throw new Error('Invalid task interpretation');
    return { ...common, action, taskId: command.taskId, correction: command.correction, expectedCorrection: command.expectedCorrection };
  }
  if (JSON.stringify(entry).length > 70000)
    throw new Error('Suite request exceeds its bound');
  if (action === 'work-package-template' || action === 'work-package-review')
    return { ...common, action };
  if (action === 'agents' || action === 'model-history' || action === 'ready' || action === 'refresh' || action === 'tool-problems' || action === 'tool-project')
    return { ...common, action };
  if (action === 'workers') {
    if (typeof entry.enabled !== 'boolean' || typeof entry.concurrency !== 'number' || !Number.isSafeInteger(entry.concurrency) || entry.concurrency < 1 || entry.concurrency > 4)
      throw new Error('Choose one to four verification workers');
    return { ...common, action, enabled: entry.enabled, concurrency: entry.concurrency };
  }
  if (action === 'objective') {
    // None is allowed: every objective requires a source review, or an accepted plan, whatever else is chosen.
    if (!Array.isArray(entry.requiredEvidence) || entry.requiredEvidence.length > 5)
      throw new Error('Choose the evidence this objective requires');
    if (entry.prerequisites !== undefined && (!Array.isArray(entry.prerequisites) || entry.prerequisites.length > 64))
      throw new Error('Expected bounded task prerequisites');
    return {
      ...common, action, objective: boundedText(entry.objective, 4000), policy: choice(entry.policy, ['inspect', 'plan', 'implement', 'review']), sourceIdentity: boundedText(entry.sourceIdentity, 64),
      ...(Array.isArray(entry.prerequisites) ? { prerequisites: entry.prerequisites.map(value => boundedText(value, 101)) } : {}),
      requiredEvidence: entry.requiredEvidence.map(value => choice(value, ['compiler', 'tests', 'visual', 'review', 'plan']))
    };
  }
  if (action === 'apply' || action === 'diff')
    return { ...common, action, proposalId: boundedText(entry.proposalId, 101) };
  const taskId = boundedText(entry.taskId, 101);
  if (action === 'plan' || action === 'note')
    return { ...common, action, taskId, text: boundedText(entry.text) };
  return { ...common, action: choice(action, ['acceptance-report', 'agent', 'cancel', 'check', 'facts', 'impact', 'inspect', 'pause', 'propose', 'read-context', 'resume', 'review', 'source', 'worker-retry']), taskId };
}

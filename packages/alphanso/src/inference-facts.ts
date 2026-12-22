import type { ModelInferenceFacts } from './model-work.js';

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Malformed provider response');
  return value as Record<string, unknown>;
}

const boundedModel = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && Buffer.byteLength(value) <= 200 &&
  !/[\u0000-\u001f\u007f]/u.test(value) && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value);

/** Strict reference decoder. It does not authenticate the provider, wire bytes, journal binding or an immutable model revision. */
export function decodeInferenceFacts(input: unknown): ModelInferenceFacts {
  if (typeof input === 'string') {
    if (Buffer.byteLength(input) > 2048)
      throw new Error('Inference facts exceed byte bound');
    input = JSON.parse(input);
  }
  const facts = record(input);
  const required = ['schemaVersion', 'providerFingerprint', 'requestedModel', 'providerReportedModel', 'effectInputSha256',
    'requestSha256', 'responseSha256', 'resultArtifactSha256', 'elapsedMs', 'observedUtc'];
  if (![Object.prototype, null].includes(Object.getPrototypeOf(facts)) || Reflect.ownKeys(facts).some(key =>
    !Object.hasOwn(Object.getOwnPropertyDescriptor(facts, key)!, 'value')))
    throw new Error('Invalid inference facts object');
  if (required.some(key => !Object.hasOwn(facts, key)) || Reflect.ownKeys(facts).some(key => typeof key !== 'string' || ![...required, 'usage'].includes(key)) ||
    facts.schemaVersion !== 1 || ![facts.providerFingerprint, facts.effectInputSha256, facts.requestSha256, facts.responseSha256, facts.resultArtifactSha256]
      .every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)) ||
    !boundedModel(facts.requestedModel) || !boundedModel(facts.providerReportedModel) || typeof facts.elapsedMs !== 'number' ||
    !Number.isSafeInteger(facts.elapsedMs) || facts.elapsedMs < 0 || facts.elapsedMs > 600000 || typeof facts.observedUtc !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(facts.observedUtc) || !Number.isFinite(Date.parse(facts.observedUtc)) ||
    new Date(facts.observedUtc).toISOString() !== facts.observedUtc)
    throw new Error('Invalid measured inference facts');
  let usage: ModelInferenceFacts['usage'];
  if (Object.hasOwn(facts, 'usage')) {
    const observed = record(facts.usage);
    if (Reflect.ownKeys(observed).length !== 2 || Object.keys(observed).sort().join(',') !== 'inputTokens,outputTokens' ||
      typeof observed.inputTokens !== 'number' || !Number.isSafeInteger(observed.inputTokens) || observed.inputTokens < 0 || observed.inputTokens > 1000000 ||
      typeof observed.outputTokens !== 'number' || !Number.isSafeInteger(observed.outputTokens) || observed.outputTokens < 0 || observed.outputTokens > 8192)
      throw new Error('Invalid measured inference usage');
    usage = Object.freeze({ inputTokens: observed.inputTokens, outputTokens: observed.outputTokens });
  }
  // Hash guards above validate each unknown value; reconstruct rather than expose supplied mutable fields.
  const hash = (value: unknown): string => {
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value))
      throw new Error('Invalid inference hash');
    return value;
  };
  const result: ModelInferenceFacts = {
    schemaVersion: 1, providerFingerprint: hash(facts.providerFingerprint), requestedModel: facts.requestedModel,
    providerReportedModel: facts.providerReportedModel, effectInputSha256: hash(facts.effectInputSha256), requestSha256: hash(facts.requestSha256),
    responseSha256: hash(facts.responseSha256), resultArtifactSha256: hash(facts.resultArtifactSha256), elapsedMs: facts.elapsedMs,
    observedUtc: facts.observedUtc, ...(usage ? { usage } : {})
  };
  if (Buffer.byteLength(JSON.stringify(result)) > 2048)
    throw new Error('Inference facts exceed byte bound');
  return Object.freeze(result);
}

import { createPrivateKey, createPublicKey } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { publishAssignmentClaimRecord, readAssignmentClaimFile } from './assignment-claim-files.js';
import { FileAssignmentClaimStore } from './assignment-claim-store.js';
import type { AssignmentClaimStoreSnapshot, AssignmentDispatchClaim } from './assignment-claim-store.js';
import { planParallelAssignments } from './domains/scheduling/index.js';
import type { ParallelAssignmentInput } from './domains/scheduling/index.js';
import { signClaimRequest, verifyClaimRequest } from './domains/scheduling/coordinated-signature.js';
import { executionKeyIdentity, executionRequestIdentity, signExecutionReceipt, verifyExecutionReceipt, verifyExecutionRequest } from './domains/scheduling/signed-execution.js';
import type { SignedExecutionRecord } from './domains/scheduling/signed-execution.js';
import { verificationCandidate, verificationDirectory, verificationDisjoint, verificationHash, verificationJson, verificationToolchain, verificationTree } from './verification-input.js';
import type { VerificationScope } from './verification-input.js';
import { registeredDefinitions, runRegisteredVerification, verificationEnvironment, verificationObservation } from './verification-run.js';
import type { RegisteredVerification, VerificationHost } from './verification-run.js';

interface Job {
  readonly definition: RegisteredVerification;
  readonly dependsOn: readonly string[];
  readonly id: string;
  readonly scope: VerificationScope;
  readonly sourceSha256: string;
  readonly worker: string;
}

interface DeclarationInput {
  readonly artifactSha256: string;
  readonly assignment: string;
  readonly evidenceSha256: string;
  readonly sourceSha256: string;
}

interface Plan {
  readonly candidate: ReturnType<typeof verificationCandidate> | null;
  readonly controller: KeyObject;
  readonly correction: {
    assignment: string;
    evidenceSha256: string;
    previousCommit: string
  } | null;
  readonly inventory: ParallelAssignmentInput;
  readonly jobs: ReadonlyMap<string, Job>;
  readonly objective: string;
  readonly sha256: string;
  readonly workers: ReadonlyMap<string, {
    environment: string;
    key: KeyObject
  }>;
}

const capability = 'registered-verification.v1';
const commitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$(?![\s\S])/;
const digest = /^[a-f0-9]{64}$(?![\s\S])/;
const id = /^[a-z0-9][a-z0-9_-]{0,47}$(?![\s\S])/;
const limit = 4 * 1024 * 1024;

function acceptance(data: Record<string, unknown>, state: ReturnType<typeof assessment>, plan: Plan) {
  if (!plan.candidate) {
    return null;
  }
  const repository = data.repository;
  const selected = plan.candidate;
  let effective: typeof selected | null = null;
  let reason = 'Select the current full head and base commit IDs to evaluate acceptance.';
  if (typeof repository === 'string' && typeof data.currentHead === 'string' && typeof data.currentBase === 'string') {
    try {
      effective = verificationCandidate(repository, data.currentHead, data.currentBase);
      reason = effective.head !== selected.head || effective.base !== selected.base || effective.tree !== selected.tree ?
        'The selected head, base or proposed tree changed.' : 'The selected integration tree matches the retained plan.';
    } catch {
      reason = 'The requested integration tree could not be reproduced from clean local Git inputs.';
    }
  }
  const approval = data.currentPlanSha256 === undefined || data.currentPlanSha256 === plan.sha256;
  if (!approval) {
    reason = 'The approved policy or worker inventory changed.';
  }
  const applicable = Boolean(effective && effective.head === selected.head && effective.base === selected.base && effective.tree === selected.tree && approval);
  const obligations = state.jobs.map(item => {
    const job = plan.jobs.get(item.id)!;
    let matchingInputs: boolean | null = null;
    let changedInputs: string[] = [];
    let inputIssue: string | undefined;
    const evidence = item.evidence as {
      observation?: {
        workspace?: object
      };
      outcome?: string;
      reusedFrom?: string
    } | null;
    if (effective && typeof repository === 'string') {
      try {
        const revised = verificationTree(repository, { ...job.scope, commit: effective.head, base: effective.base, tree: effective.tree });
        const previous = applicable ? revised : verificationTree(repository, job.scope);
        matchingInputs = revised.sha256 === job.sourceSha256 && previous.sha256 === job.sourceSha256;
        inputIssue = revised.workspaceIssue;
        if (applicable && revised.workspace && evidence?.outcome === 'passed' &&
          (!evidence.observation?.workspace || verificationHash(evidence.observation.workspace) !== verificationHash(revised.workspace))) {
          inputIssue = 'The signed package links do not match the selected committed workspace.';
        }
        const before = new Map(previous.manifest.map(file => [file.path, file.sha256]));
        const after = new Map(revised.manifest.map(file => [file.path, file.sha256]));
        changedInputs = [...new Set([...before.keys(), ...after.keys()])].filter(name => before.get(name) !== after.get(name)).slice(0, 64);
      } catch {
        matchingInputs = null;
      }
    }
    const classification = !effective ? 'unverified' : !applicable ? 'stale' : item.evidenceUnavailable || inputIssue || matchingInputs !== true ? 'unverified' :
      item.state === 'completed' ? evidence?.reusedFrom ? 'satisfied-through-reuse' : 'satisfied-through-execution' :
        item.state === 'failed' ? 'failed' : item.dependsOn.some(dependency => !stateOf(dependency)) ? 'blocked' : 'unverified';
    return {
      assignment: item.id, state: classification, matchingInputs, changedInputs, ...(inputIssue ? { inputIssue } : {}), compilerReuseEligible:
        matchingInputs === true && !inputIssue && approval && item.definition === 'typescript-solution.v1' && item.state === 'completed' && !item.evidenceUnavailable
    };
  });
  const inputsAvailable = obligations.every(item => item.matchingInputs === true && !item.inputIssue);
  if (applicable && !inputsAvailable) {
    reason = obligations.find(item => item.inputIssue)?.inputIssue ?? 'One or more registered projections are unavailable or do not match the pinned source digest.';
  }
  return {
    status: !effective ? 'unverified' : !applicable ? 'stale' : !inputsAvailable ? 'unverified' : state.satisfied ? 'accepted' : 'blocked',
    approvedCandidate: selected, currentCandidate: effective, reason, obligations
  };

  function stateOf(dependency: string): boolean {
    return state.jobs.some(job => job.id === dependency && job.state === 'completed' && !job.evidenceUnavailable);
  }
}

function anchor(path: string, store: FileAssignmentClaimStore, plan: Plan) {
  return { path, storeId: store.inspect().storeId, planSha256: plan.sha256, realm: plan.inventory.realm };
}

function assessment(root: string, store: FileAssignmentClaimStore, plan: Plan) {
  const retained = store.inspect();
  const jobs = [...plan.jobs.values()].map(job => {
    const state = retained.states[job.id];
    const active = retained.dispatches.find(item => item.assignmentId === job.id);
    let evidence: unknown = null;
    let usable = false;
    if (active?.evidenceSha256) {
      try {
        const { request, result } = paths(root, job.id);
        const bytes = readAssignmentClaimFile(result, limit);
        const verified = validateResult(request, bytes, plan, claim(retained, job.id));
        usable = verificationHash(bytes) === active.evidenceSha256 && (active.outcome === 'completed') === (verified.outcome === 'passed');
        if (usable) {
          evidence = verified;
        }
      } catch {
        usable = false;
      }
    }
    return {
      id: job.id, definition: job.definition, state, worker: job.worker, dependsOn: job.dependsOn,
      sourceSha256: job.sourceSha256, commit: job.scope.commit, project: job.scope.project, evidence,
      evidenceSha256: usable ? active?.evidenceSha256 : null, evidenceUnavailable: Boolean(active?.evidenceSha256 && !usable)
    };
  });
  const unavailable = jobs.some(job => {
    if (job.evidenceUnavailable) {
      return true;
    }
    if (job.definition !== 'node-solution-test.v1' || job.state !== 'completed') {
      return false;
    }
    const expected = declarationsFor(plan.jobs.get(job.id)!, jobs, plan);
    try {
      return !expected || verificationHash(expected) !== verificationHash(readDispatch(paths(root, job.id).request).declarations!);
    } catch {
      return true;
    }
  });
  const failed = jobs.filter(job => job.state === 'failed').map(job => job.id);
  return {
    objective: plan.objective, head: retained.head, jobs, retained: retained.retained, declaredCorrection: plan.correction, candidate: plan.candidate,
    next: unavailable ? [] : retained.plan.selected, satisfied: !unavailable && jobs.every(job => job.state === 'completed'),
    evidenceUnavailable: unavailable, corrective: failed.map(assignment => ({
      assignment,
      next: 'Inspect the retained diagnostics and affected source. Return a newly approved commit and verification plan.'
    }))
  };
}

function claim(state: AssignmentClaimStoreSnapshot, assignment: string): AssignmentDispatchClaim {
  const active = state.dispatches.find(item => item.assignmentId === assignment);
  if (!active) {
    throw new Error('No durable claim belongs to this assignment.');
  }
  return {
    assignmentId: assignment, claimSha256: active.claimSha256, dispatchId: active.dispatchId, planSha256: active.planSha256,
    realm: state.realm, sequence: active.claimSequence, storeId: state.storeId, workerId: active.workerId
  };
}

function closed(value: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== fields.length ||
    !fields.every(key => Object.hasOwn(value, key))) {
    throw new Error('The registered verification record has unsupported fields.');
  }
  return value as Record<string, unknown>;
}

function declarationInput(value: unknown): DeclarationInput {
  const data = closed(value, ['artifactSha256', 'assignment', 'evidenceSha256', 'sourceSha256']);
  return {
    artifactSha256: string(data.artifactSha256, 64, digest), assignment: string(data.assignment, 48, id),
    evidenceSha256: string(data.evidenceSha256, 64, digest), sourceSha256: string(data.sourceSha256, 64, digest)
  };
}

function declarationsFor(job: Job, jobs: readonly {
  definition: RegisteredVerification;
  evidence: unknown;
  evidenceSha256?: string | null;
  id: string;
  sourceSha256: string
}[], plan: Plan) {
  if (job.definition !== 'node-solution-test.v1') {
    return undefined;
  }
  const scopeSha256 = verificationHash(job.scope);
  const producer = jobs.find(item => job.dependsOn.includes(item.id) && item.definition === 'typescript-solution.v1' &&
    item.sourceSha256 === job.sourceSha256 && verificationHash(plan.jobs.get(item.id)!.scope) === scopeSha256);
  const evidence = producer?.evidence as {
    observation?: {
      artifactSha256?: string
    };
    outcome?: string
  } | null;
  if (producer?.evidenceSha256 && evidence?.outcome === 'passed' && evidence.observation?.artifactSha256) {
    return declarationInput({
      assignment: producer.id, evidenceSha256: producer.evidenceSha256, sourceSha256: producer.sourceSha256,
      artifactSha256: evidence.observation.artifactSha256
    });
  }
  return undefined;
}

function key(value: unknown): KeyObject {
  if (typeof value !== 'string' || value.length > 512 || !/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\s*$/.test(value)) {
    throw new Error('Use a standalone Ed25519 public key.');
  }
  return createPublicKey(value);
}

function list(value: unknown, maximum: number): unknown[] {
  if (!Array.isArray(value) || !value.length || value.length > maximum) {
    throw new Error('The registered verification plan exceeds its inventory bound.');
  }
  return value;
}

function operation(plan: Plan, job: Job, declarations?: DeclarationInput) {
  return { capability, inputSha256: verificationHash({ plan: plan.sha256, job, ...(declarations ? { declarations } : {}) }) };
}

function paths(root: string, assignment: string) {
  const location = verificationDirectory(join(root, 'packets'));
  return { location, request: join(location, `job-${assignment}.request.json`), result: join(location, `job-${assignment}.result.json`) };
}

function planAt(path: string, expected: string): Plan {
  const bytes = readAssignmentClaimFile(path, 128 * 1024);
  if (verificationHash(bytes) !== expected) {
    throw new Error('The plan does not match its independently retained digest.');
  }
  const value = JSON.parse(bytes.toString('utf8'));
  const fields = ['schemaVersion', 'realm', 'objective', 'controller', 'workers', 'jobs'];
  const raw = closed(value, value && Object.hasOwn(value, 'correction') ? [...fields, 'correction'] : fields);
  const realm = string(raw.realm, 48, id);
  const objective = string(raw.objective, 200);
  if (raw.schemaVersion !== 1) {
    throw new Error('Unsupported registered plan version.');
  }
  const controller = key(raw.controller);
  const workers: Map<string, {
    environment: string;
    key: KeyObject
  }> = new Map();
  for (const entry of list(raw.workers, 8)) {
    const worker = closed(entry, ['key', 'environment']);
    const publicKey = key(worker.key);
    const identity = executionKeyIdentity(publicKey);
    if (workers.has(identity) || identity === executionKeyIdentity(controller)) {
      throw new Error('Use distinct worker and controller identities.');
    }
    workers.set(identity, { key: publicKey, environment: string(worker.environment, 64, digest) });
  }
  const jobs = new Map<string, Job>();
  for (const value of list(raw.jobs, 12)) {
    const entry = closed(value, ['id', 'definition', 'dependsOn', 'worker', 'scope', 'sourceSha256']);
    const name = string(entry.id, 48, id);
    const worker = string(entry.worker, 64, digest);
    const solution = entry.definition === 'typescript-solution.v1' || entry.definition === 'node-solution-test.v1';
    const scope = closed(entry.scope, ['commit', 'project', 'test', 'toolchainSha256', ...solution ? ['base', 'tree'] : [],
      ...(solution && Object.hasOwn(Object(entry.scope), 'layout') ? ['layout'] : [])]);
    if (jobs.has(name) || !workers.has(worker) || !registeredDefinitions.includes(entry.definition as RegisteredVerification) ||
      !Array.isArray(entry.dependsOn) || entry.dependsOn.length > 12 || scope.layout !== undefined && scope.layout !== 'npm-workspaces.v1') {
      throw new Error('A job has a duplicate ID, unregistered definition, or ineligible worker.');
    }
    jobs.set(name, {
      id: name, worker, definition: entry.definition as RegisteredVerification, dependsOn: entry.dependsOn.map(value => string(value, 48, id)),
      sourceSha256: string(entry.sourceSha256, 64, digest), scope: {
        commit: string(scope.commit, 64, commitId), project: string(scope.project, 280),
        test: string(scope.test, 280), toolchainSha256: string(scope.toolchainSha256, 64, digest),
        ...(solution ? { base: string(scope.base, 64, commitId), tree: string(scope.tree, 64, commitId) } : {}),
        ...(scope.layout === 'npm-workspaces.v1' ? { layout: scope.layout } : {})
      }
    });
  }
  for (const job of jobs.values()) {
    if (job.definition === 'node-test.v1' && !job.dependsOn.some(name => {
      const prerequisite = jobs.get(name);
      return prerequisite?.definition === 'typescript-compile.v1' && prerequisite.sourceSha256 === job.sourceSha256 &&
        verificationHash(prerequisite.scope) === verificationHash(job.scope);
    })) {
      throw new Error('A test job requires a compiler prerequisite for exactly the same committed source, registration and toolchain.');
    }
    if (job.definition === 'node-solution-test.v1' && job.dependsOn.filter(name => {
      const prerequisite = jobs.get(name);
      return prerequisite?.definition === 'typescript-solution.v1' && prerequisite.sourceSha256 === job.sourceSha256 &&
        verificationHash(prerequisite.scope) === verificationHash(job.scope);
    }).length !== 1) {
      throw new Error('A solution test needs one exact build that declares the artifacts it consumes.');
    }
  }
  const selected = [...jobs.values()].find(job => job.scope.tree)?.scope;
  const candidate = selected ? { head: selected.commit, base: selected.base!, tree: selected.tree! } : null;
  if (candidate && [...jobs.values()].some(job => job.scope.commit !== candidate.head || job.scope.base !== candidate.base || job.scope.tree !== candidate.tree)) {
    throw new Error('All requirements must target the same proposed integration tree.');
  }
  const inventory: ParallelAssignmentInput = {
    schemaVersion: 1, realm, observationSha256: expected,
    capacity: Object.fromEntries([...workers.keys()].map(worker => [worker, 1])),
    assignments: [...jobs.values()].map(job => ({
      id: job.id, state: 'pending', dependsOn: job.dependsOn, scopeComplete: true, claims: [],
      priority: 1, resources: { [job.worker]: 1 }
    }))
  };
  planParallelAssignments(inventory);
  const predecessor = raw.correction === undefined ? null : closed(raw.correction, ['assignment', 'evidenceSha256', 'previousCommit']);
  const correction = predecessor ? {
    assignment: string(predecessor.assignment, 48, id), evidenceSha256: string(predecessor.evidenceSha256, 64, digest),
    previousCommit: string(predecessor.previousCommit, 64, /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
  } : null;
  return { candidate, controller, correction, inventory, objective, jobs, sha256: expected, workers };
}

function publish(path: string, value: string): void {
  const parent = verificationDirectory(dirname(resolve(path)));
  const name = basename(path);
  if (!publishAssignmentClaimRecord(parent, name, value)) {
    const original = readAssignmentClaimFile(path, limit);
    if (original.toString('utf8') !== value) {
      throw new Error('Different retained evidence already occupies this location.');
    }
  }
}

function readDispatch(file: string) {
  const data = verificationJson(file, 8192) as Record<string, unknown>;
  if (data && Object.hasOwn(data, 'declarations')) {
    const envelope = closed(data, ['request', 'declarations']);
    return { request: envelope.request as SignedExecutionRecord, declarations: declarationInput(envelope.declarations) };
  }
  return { request: data as unknown as SignedExecutionRecord, declarations: undefined };
}

function requestForCache(equivalence: string): SignedExecutionRecord {
  return { body: `Alphanso registered compiler observation/v1:${equivalence}`, signature: '' };
}

function string(value: unknown, maximum: number, pattern?: RegExp): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum || /[\u0000-\u001f]/.test(value) ||
    pattern && !pattern.test(value)) {
    throw new Error('Invalid registered verification text or identity.');
  }
  return value;
}

function validateResult(requestFile: string, bytes: Buffer, plan: Plan, active: AssignmentDispatchClaim) {
  const { request, declarations } = readDispatch(requestFile);
  const job = plan.jobs.get(active.assignmentId)!;
  const approved = verifyClaimRequest(request, active, operation(plan, job, declarations), plan.controller);
  const worker = plan.workers.get(job.worker)!;
  const packet = closed(JSON.parse(bytes.toString('utf8')), ['output', 'receipt']);
  const output = string(packet.output, limit);
  const receipt = verifyExecutionReceipt(packet.receipt as SignedExecutionRecord, worker.key, request, job.worker);
  const value = closed(JSON.parse(output), ['assignment', 'environment', 'sourceSha256', 'definition', 'outcome', 'observation', 'reusedFrom']);
  if (receipt.outputSha256 !== verificationHash(output) || receipt.completedAt < approved.issuedAt || receipt.completedAt > approved.expiresAt + 120000 ||
    value.assignment !== job.id || value.environment !== worker.environment || value.sourceSha256 !== job.sourceSha256 || value.definition !== job.definition ||
    !['passed', 'failed', 'refused'].includes(String(value.outcome)) || (receipt.status === 'observed') !== (value.outcome === 'passed')) {
    throw new Error('The worker observation is not applicable to the exact claimed obligation.');
  }
  const observation = value.observation as {
    artifactMatched?: boolean;
    artifactSha256?: string;
    compiler?: {
      declarationFiles?: object
    };
    workspace?: object
  } | null;
  if (value.outcome === 'passed' && job.scope.tree &&
    (!observation?.artifactSha256 || !observation.compiler?.declarationFiles || verificationHash(observation.compiler.declarationFiles) !== observation.artifactSha256 ||
      Boolean(job.scope.layout) !== Boolean(observation.workspace) ||
      (job.definition === 'node-solution-test.v1' && (!declarations || observation.artifactMatched !== true || observation.artifactSha256 !== declarations.artifactSha256)))) {
    throw new Error('The passed result does not bind the produced or consumed declaration artifact.');
  }
  return value;
}

function worker(input: Record<string, unknown>, plan: Plan) {
  const { request, declarations } = readDispatch(string(input.request, 4096));
  const approved = verifyExecutionRequest(request, plan.controller);
  const workerKey = createPrivateKey(readAssignmentClaimFile(string(input.workerKey, 4096), 4096));
  const identity = executionKeyIdentity(workerKey);
  const job = [...plan.jobs.values()].find(item => operation(plan, item, declarations).inputSha256 === approved.inputSha256);
  const environment = verificationEnvironment();
  const placement = plan.workers.get(identity);
  if (!job || !approved.claimSha256 || approved.realm !== plan.inventory.realm || approved.capability !== capability ||
    job.worker !== identity || approved.worker !== identity || placement?.environment !== environment ||
    (job.definition === 'node-solution-test.v1') !== Boolean(declarations) ||
    declarations && (declarations.sourceSha256 !== job.sourceSha256 || !job.dependsOn.includes(declarations.assignment))) {
    throw new Error('The signed claim is outside this workerâ€™s pinned placement or definition.');
  }
  const host: VerificationHost = { repository: string(input.repository, 4096), toolchain: string(input.toolchain, 4096), storage: string(input.storage, 4096) };
  const storage = verificationDirectory(host.storage);
  const journal = verificationDirectory(join(storage, 'journal'));
  const scratch = verificationDirectory(join(storage, 'scratch'));
  const cache = verificationDirectory(join(storage, 'cache'));
  verificationDisjoint(storage, verificationDirectory(host.repository));
  verificationDisjoint(storage, verificationDirectory(host.toolchain));
  const requestIdentity = executionRequestIdentity(request);
  const intent = join(journal, `${approved.id}.intent.json`);
  const outcomeFile = join(journal, `${approved.id}.result.json`);
  const destination = string(input.result, 4096);
  if (input.action === 'recover') {
    if (verificationJson(intent, 1024) !== requestIdentity) {
      throw new Error('Recovery does not match the original signed request.');
    }
    const result = readAssignmentClaimFile(outcomeFile, limit).toString('utf8');
    const packet = closed(JSON.parse(result), ['receipt', 'output']);
    const receipt = verifyExecutionReceipt(packet.receipt as SignedExecutionRecord, placement.key, request, identity);
    if (receipt.outputSha256 !== verificationHash(string(packet.output, limit))) {
      throw new Error('The retained worker result changed.');
    }
    publish(destination, result);
    return { operation: job.id, recovered: true, resultSha256: verificationHash(result) };
  }
  if (Date.now() < approved.issuedAt || Date.now() >= approved.expiresAt || readdirSync(journal).length >= 1024 ||
    !publishAssignmentClaimRecord(journal, `${approved.id}.intent.json`, JSON.stringify(requestIdentity))) {
    throw new Error('The request expired or already has retained intent. Preserve the state and recover without replay.');
  }
  let observation: unknown = null;
  let outcome = 'refused';
  let reusedFrom: string | null = null;
  let current: ReturnType<typeof verificationObservation> | undefined;
  try {
    current = verificationObservation(host, job.scope);
  } catch {
    current = undefined;
  }
  if (current?.ready && current.source.sha256 === job.sourceSha256) {
    const equivalence = verificationHash({
      environment, source: job.sourceSha256, toolchain: job.scope.toolchainSha256,
      project: job.scope.project, test: job.scope.test, definition: job.definition,
      ...(job.scope.layout ? { layout: job.scope.layout } : {})
    });
    const cachePath = join(cache, `${equivalence}.json`);
    const reusable = job.definition === 'typescript-compile.v1' || job.definition === 'typescript-solution.v1';
    if (reusable && existsSync(cachePath)) {
      const previous = closed(verificationJson(cachePath, limit), ['record', 'signature']);
      const record = string(previous.record, limit);
      const retained = JSON.parse(record);
      // The worker signs cache records separately from transport. A historical receipt never authorizes a new dispatch.
      const authenticity = previous.signature as SignedExecutionRecord;
      const receipt = verifyExecutionReceipt(authenticity, placement.key, requestForCache(equivalence), identity);
      if (receipt.outputSha256 !== verificationHash(record) || receipt.status !== 'observed' || retained.equivalence !== equivalence ||
        retained.observation?.passed !== true || retained.observation?.metrics?.processes !== 1) {
        throw new Error('Retained compiler evidence cannot be reused.');
      }
      reusedFrom = verificationHash(readAssignmentClaimFile(cachePath, limit));
      observation = { ...retained.observation, metrics: { processes: 0, milliseconds: 0, sourceBytes: 0, toolchainBytes: 0 } };
      outcome = 'passed';
    } else {
      const executed = runRegisteredVerification({ ...host, storage: scratch }, job.scope, job.definition, current, declarations?.artifactSha256);
      observation = executed;
      outcome = executed.passed ? 'passed' : executed.compiler.passed && executed.artifactMatched === false ? 'refused' : 'failed';
      if (reusable && executed.passed) {
        const record = JSON.stringify({ equivalence, observation });
        const signature = signExecutionReceipt({
          schemaVersion: 1, status: 'observed', worker: identity, completedAt: Date.now(),
          requestSha256: executionRequestIdentity(requestForCache(equivalence)), outputSha256: verificationHash(record)
        }, workerKey);
        publish(cachePath, JSON.stringify({ record, signature }));
      }
    }
  }
  const output = JSON.stringify({ assignment: job.id, environment, sourceSha256: job.sourceSha256, definition: job.definition, outcome, observation, reusedFrom });
  const receipt = signExecutionReceipt({
    schemaVersion: 1, status: outcome === 'passed' ? 'observed' : 'failed', worker: identity,
    completedAt: Date.now(), requestSha256: requestIdentity, outputSha256: verificationHash(output)
  }, workerKey);
  const result = JSON.stringify({ output, receipt });
  publish(outcomeFile, result);
  publish(destination, result);
  return { operation: job.id, resultSha256: verificationHash(result), outcome };
}

/** Independent local entry point for typed verification, durable claims and detached custody. */
export function registeredVerificationCommand(value: unknown) {
  const data = value as Record<string, unknown>;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Supply a registered verification request object.');
  }
  const action = data.action;
  if (action === 'candidate') {
    return verificationCandidate(string(data.repository, 4096), string(data.head, 64, commitId), string(data.base, 64, commitId));
  }
  if (action === 'describe') {
    const tools = verificationToolchain(string(data.toolchain, 4096));
    const environment = verificationEnvironment();
    if (!data.scope) {
      return { toolchainSha256: tools.sha256, toolchainBytes: tools.bytes, environment };
    }
    const provided = data.scope as VerificationScope;
    const repository = string(data.repository, 4096);
    const candidate = provided.base && !provided.tree ? verificationCandidate(repository, provided.commit, provided.base) : null;
    const scope = { ...provided, ...(candidate ? { tree: candidate.tree } : {}), toolchainSha256: tools.sha256 };
    const result = verificationObservation({ repository, toolchain: string(data.toolchain, 4096) }, scope);
    return {
      scope, environment, sourceSha256: result.source.sha256, source: result.source.manifest, sourceBytes: result.source.bytes, ready: result.ready,
      ...(result.source.workspace ? { workspace: result.source.workspace } : {}), ...(result.source.workspaceIssue ? { workspaceIssue: result.source.workspaceIssue } : {})
    };
  }
  if (action === 'worker' || action === 'recover') {
    const submitted = closed(data, ['action', 'profile', 'request', 'result']);
    const profile = closed(verificationJson(string(submitted.profile, 4096), 8192),
      ['schemaVersion', 'plan', 'planSha256', 'repository', 'toolchain', 'storage', 'workerKey']);
    if (profile.schemaVersion !== 1) {
      throw new Error('Unsupported worker profile version.');
    }
    const plan = planAt(string(profile.plan, 4096), string(profile.planSha256, 64, digest));
    return worker({ ...profile, ...submitted }, plan);
  }
  const plan = planAt(string(data.plan, 4096), string(data.planSha256, 64, digest));
  const view = (state: ReturnType<typeof assessment>, evaluation = acceptance(data, state, plan)) => ({
    ...state, acceptance: evaluation, satisfied: evaluation ? evaluation.status === 'accepted' : state.satisfied,
    next: evaluation?.status === 'stale' || evaluation?.status === 'unverified' ? [] : state.next
  });
  const root = verificationDirectory(string(data.storage, 4096));
  const anchorFile = string(data.anchor, 4096);
  verificationDisjoint(root, verificationDirectory(dirname(resolve(anchorFile))));
  if (action === 'init') {
    if (existsSync(anchorFile) || readdirSync(root).length) {
      throw new Error('Use empty controller storage and a fresh anchor.');
    }
    mkdirSync(join(root, 'claims'));
    mkdirSync(join(root, 'packets'));
    const store = FileAssignmentClaimStore.create(join(root, 'claims'), { inventory: plan.inventory });
    publish(anchorFile, JSON.stringify(anchor(anchorFile, store, plan)));
    return view(assessment(root, store, plan));
  }
  const approved = closed(verificationJson(anchorFile, 8192), ['path', 'storeId', 'planSha256', 'realm']);
  if (approved.planSha256 !== plan.sha256 || approved.realm !== plan.inventory.realm) {
    throw new Error('The controller anchor belongs to another objective.');
  }
  const storeId = string(approved.storeId, 64, digest);
  const store = FileAssignmentClaimStore.open(join(root, 'claims'), { realm: plan.inventory.realm, storeId, trusted: { sequence: 0, sha256: storeId } });
  const state = store.inspect();
  if (state.inventorySha256 !== planParallelAssignments(plan.inventory).inputSha256) {
    throw new Error('The retained claim inventory differs from the approved plan.');
  }
  const current = assessment(root, store, plan);
  const evaluation = acceptance(data, current, plan);
  if (action === 'receipt' || action === 'verify-receipt') {
    if (!evaluation || evaluation.status !== 'accepted') {
      throw new Error('Only a fully evidenced current integration candidate can produce an acceptance receipt.');
    }
    const statement = {
      schemaVersion: 1, planSha256: plan.sha256, candidate: plan.candidate, checkpoint: current.head,
      obligations: current.jobs.map(job => ({
        id: job.id, definition: job.definition, worker: job.worker, sourceSha256: job.sourceSha256,
        evidenceSha256: job.evidenceSha256
      }))
    };
    const receipt = { statement, sha256: verificationHash(statement) };
    if (action === 'verify-receipt' && verificationHash(verificationJson(string(data.receipt, 4096), 65536) as object) !== verificationHash(receipt)) {
      throw new Error('The portable receipt does not match the current acceptance and its revalidated signed history.');
    }
    return action === 'verify-receipt' ? { verified: true, receipt } : receipt;
  }
  if (action === 'status' || current.evidenceUnavailable) {
    return view(current, evaluation);
  }
  if (action === 'claim') {
    if (plan.candidate && (evaluation?.status === 'stale' || evaluation?.status === 'unverified')) {
      throw new Error('Revalidate the currently approved integration candidate before claiming work.');
    }
    if (data.head !== state.head.sha256) {
      throw new Error('Observe the current head before authorizing another claim.');
    }
    const job = plan.jobs.get(current.next[0]);
    if (!job) {
      return view(current, evaluation);
    }
    const signer = createPrivateKey(readAssignmentClaimFile(string(data.controllerKey, 4096), 4096));
    if (executionKeyIdentity(signer) !== executionKeyIdentity(plan.controller)) {
      throw new Error('The controller key does not match the approved objective.');
    }
    const declarations = declarationsFor(job, current.jobs, plan);
    if (job.definition === 'node-solution-test.v1' && !declarations) {
      throw new Error('The next solution test needs a revalidated declaration receipt.');
    }
    const admitted = store.claimNext({ expectedHead: state.head, workerId: job.worker });
    if (admitted.status !== 'claimed' || admitted.claim.assignmentId !== job.id) {
      throw new Error('The durable host selected a different assignment.');
    }
    const request = signClaimRequest(admitted.claim, operation(plan, job, declarations), Date.now(), signer);
    const output = paths(root, job.id).request;
    publish(output, JSON.stringify(declarations ? { request, declarations } : request));
    return { ...view(assessment(root, store, plan)), request: output, assignment: job.id };
  }
  if (action === 'adopt') {
    const assignment = string(data.assignment, 48, id);
    const active = claim(state, assignment);
    const { request, result } = paths(root, assignment);
    if (plan.jobs.get(assignment)?.definition === 'node-solution-test.v1') {
      const expected = declarationsFor(plan.jobs.get(assignment)!, current.jobs, plan);
      if (!expected || verificationHash(expected) !== verificationHash(readDispatch(request).declarations!)) {
        throw new Error('The returned obligation no longer has its exact signed prerequisite.');
      }
    }
    const bytes = readAssignmentClaimFile(string(data.result, 4096), limit);
    const evidence = validateResult(request, bytes, plan, active);
    publish(result, bytes.toString('utf8'));
    store.recordOutcome({ claim: active, report: { outcome: evidence.outcome === 'passed' ? 'completed' : 'failed', evidenceSha256: verificationHash(bytes) } });
    return view(assessment(root, store, plan));
  }
  throw new Error('Choose candidate, describe, init, status, claim, worker, recover, adopt, receipt or verify-receipt.');
}

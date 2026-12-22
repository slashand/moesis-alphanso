import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { processAlive, processInstance, withFileLock, writeJsonAtomic } from './locked-file.js';

/** How a request to a model ended. `open` was recorded before sending and has no end yet. */
export type AnswerOutcome = 'answered' | 'not-sent' | 'open' | 'refused' | 'stopped' | 'unknown';

/**
 * What is kept about one question sent to a model: which question and route it was, its size, and how it ended. It holds
 * no question, prompt, answer, file name, key or profile text, so it can stay on disk without holding project content.
 */
export type AnswerReceipt = Readonly<{
  format: 'alphanso.answer-receipt';
  version: 1;
  id: string;
  project: string;
  session: string;
  investigation: string;
  approvedUtc: string;
  routing: 'automatic' | 'chosen';
  profileId: string;
  providerFingerprint: string;
  origin: string;
  promptSha256: string;
  promptBytes: number;
  maximumOutputTokens: number;
  timeoutMs: number;
  outcome: AnswerOutcome;
  finishedUtc?: string;
  elapsedMs?: number;
  usage?: Readonly<{
    inputTokens?: number;
    outputTokens?: number
  }>;
  citations?: Readonly<{
    matched: number;
    total: number
  }>;
  notes?: number;
  owner: Readonly<{
    pid: number;
    host: string;
    instance: string
  }>
}>;

export type AnswerAttempt = Omit<AnswerReceipt, 'format' | 'id' | 'outcome' | 'owner' | 'version'>;
export type AnswerEnd = Pick<AnswerReceipt, 'citations' | 'elapsedMs' | 'notes' | 'usage'> & {
  outcome: Exclude<AnswerOutcome, 'open'>
};

const maximumReceipts = 200;
/** Tells computers apart without keeping the name of one. */
const hostMark = () => createHash('sha256').update(hostname()).digest('hex').slice(0, 16);
const identityForm = /^[a-f0-9]{64}$/;
const idForm = /^[a-f0-9-]{36}$/;

/**
 * Receipts under `<home>/projects/<identity>/answers/`. One is written before a request leaves, so a window that closes
 * in between leaves an open receipt. It is then read as an unknown outcome: the request may have arrived and may be
 * billed, and nothing here sends it again.
 */
export class AnswerReceiptStore {
  public constructor(private readonly home: string) { }

  private directory(project: string): string {
    if (!identityForm.test(project))
      throw new Error('A canonical project identity is required.');
    return join(this.home, 'projects', project, 'answers');
  }

  /** Records an approved request before it is sent. Nothing may be sent when this fails. */
  public async open(attempt: AnswerAttempt): Promise<AnswerReceipt> {
    const directory = this.directory(attempt.project);
    const receipt: AnswerReceipt = {
      format: 'alphanso.answer-receipt', version: 1, ...attempt, id: randomUUID(), outcome: 'open',
      owner: { pid: process.pid, host: hostMark(), instance: processInstance }
    };
    await mkdir(directory, { recursive: true });
    await writeJsonAtomic(join(directory, receipt.id + '.json'), receipt);
    await this.trim(attempt.project);
    return receipt;
  }

  /** Records how an open request ended. An ended receipt is never changed. */
  public async close(receipt: AnswerReceipt, end: AnswerEnd): Promise<AnswerReceipt> {
    const path = join(this.directory(receipt.project), receipt.id + '.json');
    return withFileLock(path, async () => {
      const current = await this.read(path, receipt.project);
      if (current?.outcome !== 'open')
        return current ?? receipt;
      const next: AnswerReceipt = { ...current, ...end, finishedUtc: new Date().toISOString() };
      await writeJsonAtomic(path, next);
      return next;
    });
  }

  /** Receipts of one project, oldest first. An open one whose process has gone is shown as an unknown outcome. */
  public async list(project: string): Promise<{
    receipts: AnswerReceipt[];
    unreadable: number
  }> {
    const directory = this.directory(project);
    const names = (await readdir(directory).catch(() => [] as string[])).filter(name => idForm.test(name.replace(/\.json$/, '')) && name.endsWith('.json'));
    const read = await Promise.all(names.map(name => this.read(join(directory, name), project)));
    const receipts = read.filter((item): item is AnswerReceipt => Boolean(item)).map(item => this.settled(item))
      .sort((left, right) => left.approvedUtc.localeCompare(right.approvedUtc) || left.id.localeCompare(right.id));
    return { receipts, unreadable: read.length - receipts.length };
  }

  private settled(receipt: AnswerReceipt): AnswerReceipt {
    const { host, instance, pid } = receipt.owner;
    const running = host !== hostMark() || instance === processInstance || processAlive(pid);
    return receipt.outcome === 'open' && !running ? { ...receipt, outcome: 'unknown' } : receipt;
  }

  private async read(path: string, project: string): Promise<AnswerReceipt | undefined> {
    try {
      const value = JSON.parse(await readFile(path, 'utf8')) as AnswerReceipt;
      return value.format === 'alphanso.answer-receipt' && value.version === 1 && value.project === project && idForm.test(value.id) &&
        typeof value.outcome === 'string' && typeof value.approvedUtc === 'string' && typeof value.owner?.pid === 'number' ? value : undefined;
    } catch {
      return undefined;
    }
  }

  /** Keeps the newest receipts. An open or unknown one stays, because it is the only sign of a request that may have been billed. */
  private async trim(project: string): Promise<void> {
    const { receipts } = await this.list(project);
    const settled = receipts.filter(item => item.outcome !== 'open' && item.outcome !== 'unknown');
    for (const receipt of settled.slice(0, Math.max(0, receipts.length - maximumReceipts)))
      await rm(join(this.directory(project), receipt.id + '.json'), { force: true });
  }
}

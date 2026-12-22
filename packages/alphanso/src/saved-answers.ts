import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { writeJsonAtomic } from './locked-file.js';

/**
 * An answer that a developer chose to keep, with the question and what the answer had no support for. Answers are not
 * stored otherwise, so this is the only place in which the text of a model stays after its window closed.
 */
export type SavedAnswer = Readonly<{
  format: 'alphanso.saved-answer';
  version: 1;
  id: string;
  project: string;
  session: string;
  investigation: string;
  question: string;
  text: string;
  model: string;
  profile: string;
  observedUtc: string;
  savedUtc: string;
  citations: Readonly<{
    matched: number;
    total: number
  }>;
  /** What the review found when the answer arrived. It stays with the text, so a doubt is not lost. */
  notes: readonly string[]
}>;

export type HeldAnswer = Omit<SavedAnswer, 'format' | 'project' | 'savedUtc' | 'session' | 'version'>;

export type SavedAnswerList = Readonly<{
  answers: readonly SavedAnswer[];
  unreadable: number
}>;

const maximumSaved = 500;
const projectForm = /^[a-f0-9]{64}$/;
const idForm = /^[a-f0-9]{32}$/;

/** The identity of one answer, the same each time it is computed, so saving twice keeps one. */
export function answerId(investigation: string, observedUtc: string, text: string): string {
  return createHash('sha256').update(JSON.stringify([investigation, observedUtc, text])).digest('hex').slice(0, 32);
}

/** Saved answers under `<home>/projects/<identity>/saved/`, one file each. Nothing is evicted; the developer removes them. */
export class SavedAnswerStore {
  /** What was read last, by project, with the time at which the folder changed. Each change replaces a file in it. */
  private readonly known = new Map<string, {
    changed: number;
    list: SavedAnswerList
  }>();

  public constructor(public readonly home: string) { }

  private directory(project: string): string {
    if (!projectForm.test(project))
      throw new Error('A canonical project identity is required.');
    return join(this.home, 'projects', project, 'saved');
  }

  private path(project: string, id: string): string {
    if (!idForm.test(id))
      throw new Error('A saved answer identity is required.');
    return join(this.directory(project), `${id}.json`);
  }

  public async save(project: string, session: string, answer: HeldAnswer): Promise<SavedAnswer> {
    const path = this.path(project, answer.id);
    const { answers } = await this.list(project);
    const known = answers.find(item => item.id === answer.id);
    if (known)
      return known;
    if (answers.length >= maximumSaved)
      throw new Error(`This project holds ${maximumSaved} saved answers. Remove one first.`);
    const saved: SavedAnswer = { format: 'alphanso.saved-answer', version: 1, ...answer, project, session, savedUtc: new Date().toISOString() };
    await mkdir(this.directory(project), { recursive: true });
    await writeJsonAtomic(path, saved);
    return saved;
  }

  public async remove(project: string, id: string): Promise<void> {
    await rm(this.path(project, id), { force: true });
  }

  /** Saved answers of one project, newest first. A damaged or newer file is counted and left in place. */
  public async list(project: string): Promise<SavedAnswerList> {
    const directory = this.directory(project);
    const changed = (await stat(directory).catch(() => undefined))?.mtimeMs ?? 0;
    const known = this.known.get(project);
    // A folder that changed a moment ago may change again within the same tick of the clock, so it is read again.
    if (known?.changed === changed && Date.now() - changed > 2000)
      return known.list;
    const names = (await readdir(directory).catch(() => [] as string[])).filter(name => name.endsWith('.json') && idForm.test(name.slice(0, -5)));
    const read = await Promise.all(names.map(name => this.read(join(directory, name), project)));
    const answers = read.filter((item): item is SavedAnswer => Boolean(item)).sort((left, right) => right.savedUtc.localeCompare(left.savedUtc) || left.id.localeCompare(right.id));
    const list = { answers, unreadable: read.length - answers.length };
    this.known.set(project, { changed, list });
    return list;
  }

  private async read(path: string, project: string): Promise<SavedAnswer | undefined> {
    try {
      const value = JSON.parse(await readFile(path, 'utf8')) as SavedAnswer;
      const words = [value.id, value.session, value.investigation, value.question, value.text, value.model, value.profile, value.observedUtc, value.savedUtc];
      return value.format === 'alphanso.saved-answer' && value.version === 1 && value.project === project && words.every(item => typeof item === 'string') &&
        Array.isArray(value.notes) && value.notes.every(item => typeof item === 'string') && Number.isSafeInteger(value.citations?.matched) && Number.isSafeInteger(value.citations.total) ? value : undefined;
    } catch {
      return undefined;
    }
  }
}

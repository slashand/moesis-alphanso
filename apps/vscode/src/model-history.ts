import { openWorkspaceModelJournal } from '@moesis/alphanso';
import type { ModelRunRecord } from '@moesis/alphanso';
import * as vscode from 'vscode';

const scheme = 'moesis-model-work';

/** One run of an earlier version in words. Its state is told as it was recorded, and nothing here continues it. */
function describe({ entries, outcome, runId, startedUtc, state, updatedUtc }: ModelRunRecord, objective: string | undefined): string {
  const steps = entries.flatMap(entry => entry.type === 'observed' && entry.effect ? [`- ${entry.effect.kind}: ${entry.outcome}`] : []);
  return [`## ${objective ?? 'Objective that is not kept any more'}`, '', `- Run: ${runId}`, `- Started: ${startedUtc}`, `- Last record: ${updatedUtc}`, `- State: ${outcome ?? state}${state === 'resolved' ? '' : '. Its end was not recorded. It is never sent again.'}`, ...steps, ''].join('\n');
}

/**
 * The model runs that an earlier version carried out by itself. They stay readable as history. Moesis starts none now and
 * never repeats one whose end is unknown.
 */
export function registerModelHistory(context: vscode.ExtensionContext, directory: string, objectives: () => Promise<Readonly<Record<string, string>>>) {
  const journal = openWorkspaceModelJournal(directory);
  let reading: ReturnType<typeof journal.inspect> | undefined;
  const read = () => reading ??= journal.inspect().finally(() => {
    reading = undefined;
  });
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(scheme, {
      async provideTextDocumentContent() {
        const [{ records }, names] = await Promise.all([read(), objectives()]);
        const sorted = [...records].sort((left, right) => right.startedUtc.localeCompare(left.startedUtc));
        return ['# Model runs of earlier versions', '', 'Moesis sends no message to a model by itself. Your coding agent does that now. These records are kept to read.', '',
          ...(sorted.length ? sorted.map(record => describe(record, names[record.taskId])) : ['No run was recorded in this project.'])].join('\n');
      }
    }),
    vscode.commands.registerCommand('moesis.modelHistory', () => vscode.commands.executeCommand('markdown.showPreview', vscode.Uri.from({ scheme, path: `/Model runs ${Date.now()}.md` }))));
  return {
    /** How many runs are kept for each objective. */
    async counts(): Promise<Record<string, number>> {
      const { records } = await read();
      const counted: Record<string, number> = {};
      for (const { taskId } of records)
        counted[taskId] = (counted[taskId] ?? 0) + 1;
      return counted;
    }
  };
}

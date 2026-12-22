import * as vscode from 'vscode';

/** Cached virtual TextDocuments can outlive their tabs. Retain visible, inactive, custom,
 * notebook and both diff inputs while reclaiming only documents without an open editor reference.
 */
export function openDocumentIdentities(): Set<string> {
  const identities = new Set(vscode.window.visibleTextEditors.map(editor => editor.document.uri.toString()));
  for (const group of vscode.window.tabGroups.all)
    for (const tab of group.tabs) {
      const input = tab.input;
      if (input instanceof vscode.TabInputText || input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputNotebook)
        identities.add(input.uri.toString());
      else if (input instanceof vscode.TabInputTextDiff || input instanceof vscode.TabInputNotebookDiff) {
        identities.add(input.original.toString());
        identities.add(input.modified.toString());
      }
    }
  return identities;
}

import * as vscode from 'vscode';

/** The theme of VS Code, or the blue of Moesis. */
export type PageColors = 'editor' | 'moesis';

/** The setting below `moesis.`, which the page and the VS Code settings change alike. */
export const colorsSetting = 'appearance.colors';

/** What the project page and the maps are drawn in. Everything except an explicit choice follows VS Code. */
export const pageColors = (): PageColors => vscode.workspace.getConfiguration('moesis').get(colorsSetting) === 'moesis' ? 'moesis' : 'editor';

import type * as vscode from 'vscode';
import { registerHost } from './host.js';
import { registerMoesis } from './moesis.js';

let stopMoesis: (() => Promise<void>) | undefined;
/** Independent entry point: no compiler, language client, other extension or model is started. */
export async function activate(context: vscode.ExtensionContext): Promise<void> {
  stopMoesis = await registerMoesis(context, registerHost(context));
}

export async function deactivate(): Promise<void> {
  await stopMoesis?.();
  stopMoesis = undefined;
}

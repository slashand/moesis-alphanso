/** Stable persisted identities predate the approved product names. Never rename data in place. */
export const persistedIdentity = {
  taskDirectory: 'noesis',
  proposalDirectory: 'noesis-proposals',
  proposalKey: 'noesis.proposals',
  taskScheme: 'moesis-task',
  proposalScheme: 'moesis-proposal',
  taskView: 'moesis.tasks',
} as const;

/** Existing keybindings and integrations continue to invoke the current implementation. */
export const legacyCommands: Record<string, string> = Object.fromEntries([
  ...['newTask', 'inspect', 'check', 'pause', 'resume', 'cancel', 'taskState'].map(action => [`moesis.legacy.noesis.${action}`, `moesis.${action}`]),
]);

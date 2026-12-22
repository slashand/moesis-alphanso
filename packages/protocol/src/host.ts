/** Versioned, language-neutral host context. No IDE, compiler or process authority. */
export const hostProtocolVersion = 1 as const;
export type HostDocument = Readonly<{
  uri: string;
  languageId: string;
  version: number;
  sourceSha256: string
}>;
export type HostConnection = Readonly<{
  state: 'Ready' | 'Partial';
  serverSha256: string;
  analysisTarget: string;
  capabilities: unknown;
  workspaceFolders: unknown;
  adapterId: string;
  adapterVersion: string
}>;
/** A full diagnostic receipt must come from an authoritative adapter, not an empty editor diagnostic list. */
export type HostDiagnosticResponse = Readonly<{
  kind: 'full';
  resultId: string;
  items: readonly unknown[]
}>;
export interface LanguageAdapter {
  readonly id: string;
  readonly version: string;
  supports(languageId: string): boolean;
  connection(): Promise<HostConnection | undefined>;
  projectContext(uri: unknown): Promise<unknown>;
  captureDiagnostics(uri: unknown): Promise<unknown>;
}

import { createHash } from 'node:crypto';
/** Bind language-neutral source context without asserting semantic analysis. */
export function sourceContextIdentity(context: unknown): string {
  return createHash('sha256').update(JSON.stringify(context)).digest('hex');
}

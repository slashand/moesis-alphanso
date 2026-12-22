import type { ReadContextReference } from './protocol.js';

export const MAXIMUM_READ_CONTEXT_FILES = 3;
export const MAXIMUM_READ_CONTEXT_BYTES = 16 * 1024;

/** References describe host-captured source, never file access, egress, edit authority or evidence.
 * The host must independently read bounded bytes, resolve canonical aliases, revalidate freshness
 * and obtain outgoing-context admission. This portable decoder performs no filesystem operations.
 */
export function decodeReadContextReferences(input: unknown): readonly ReadContextReference[] {
  if (!Array.isArray(input) || input.length > MAXIMUM_READ_CONTEXT_FILES ||
    Object.keys(input).length !== input.length || Array.from({ length: input.length }, (unused, index) => index).some(index => !Object.hasOwn(input, index))) {
    throw new Error('Read context must be a dense list of at most three references');
  }
  let totalBytes = 0;
  const identities = new Set<string>();
  const references = input.map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== 3 || !['uri', 'sourceSha256', 'byteLength'].every(key => Object.hasOwn(value, key))) {
      throw new Error('Read context reference has unknown or missing fields');
    }
    const entry = value as Record<string, unknown>;
    if (typeof entry.uri !== 'string' || !entry.uri.startsWith('file:///') || Buffer.byteLength(entry.uri) > 8192 ||
      Buffer.from(entry.uri, 'utf8').toString('utf8') !== entry.uri || /[\u0000-\u0020\u007f\\?#]/u.test(entry.uri))
      throw new Error('Invalid bounded local read context URI');
    let parsed: URL;
    try {
      parsed = new URL(entry.uri);
      const pathname = decodeURIComponent(parsed.pathname);
      if (parsed.protocol !== 'file:' || parsed.hostname || parsed.username || parsed.password || parsed.search || parsed.hash ||
        !pathname.startsWith('/') || pathname.startsWith('//') || /[\u0000-\u001f\u007f\\]/u.test(pathname) || /%(?:2f|5c)/i.test(parsed.pathname))
        throw new Error('Invalid local file identity');
    } catch {
      throw new Error('Read context requires an absolute local file URI without credentials, query or fragment');
    }
    if (identities.has(parsed.href))
      throw new Error('Duplicate read context URI');
    identities.add(parsed.href);
    if (typeof entry.sourceSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sourceSha256))
      throw new Error('Invalid read context source hash');
    if (typeof entry.byteLength !== 'number' || !Number.isSafeInteger(entry.byteLength) || entry.byteLength < 0 || Object.is(entry.byteLength, -0) ||
      entry.byteLength > MAXIMUM_READ_CONTEXT_BYTES)
      throw new Error('Invalid read context source byte length');
    totalBytes += entry.byteLength;
    if (totalBytes > MAXIMUM_READ_CONTEXT_BYTES)
      throw new Error('Read context exceeds the 16 KiB aggregate source bound');
    return Object.freeze({ uri: entry.uri, sourceSha256: entry.sourceSha256, byteLength: entry.byteLength });
  });
  return Object.freeze(references);
}

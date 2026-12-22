import { createHash } from 'node:crypto';

/** Lines that usually explain why a program failed, in the words of common compilers and test runners. */
const telling = /(?:\b(?:fail(?:ed|ure|s)?|errors?|exception|panic|fatal|traceback|assertion)\b|error\[|^not ok\b|^\s*[×✕✖]\s)/i;

/** The lines of a program's output that matter, with the ranges that were left out, so nothing looks complete that is not. */
export type OutputDigest = Readonly<{
  exit: number | null;
  lines: number;
  /** Identifies the whole output, so an omitted range can be read from exactly the same text later. */
  sha256: string;
  shown: readonly (readonly [line: number, text: string])[];
  omitted: readonly (readonly [from: number, to: number])[]
}>;

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

/**
 * Shortens the output of a program to the lines that name a failure, what stands around them, and the end. Nothing is
 * reworded: every line shown is a line that the program wrote.
 */
export function digestOutput(raw: string, exit: number | null, maximumLines = 60): OutputDigest {
  const lines = raw.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');
  const kept = new Set<number>();
  for (let position = 0; position < lines.length && kept.size < maximumLines * 0.7; position++)
    if (telling.test(lines[position]))
      for (let near = Math.max(0, position - 1); near <= Math.min(position + 2, lines.length - 1); near++)
        kept.add(near);
  for (let position = lines.length - 1; position >= 0 && kept.size < maximumLines; position--)
    kept.add(position);
  const omitted: [number, number][] = [];
  for (let position = 0; position < lines.length; position++)
    if (!kept.has(position)) {
      const from = position + 1;
      while (position + 1 < lines.length && !kept.has(position + 1))
        position++;
      omitted.push([from, position + 1]);
    }
  return { exit, lines: lines.length, sha256: digest(raw), omitted, shown: [...kept].sort((left, right) => left - right).map(position => [position + 1, lines[position].slice(0, 600)] as const) };
}

/** The digest as text, with a mark wherever lines are missing. */
export function digestText({ omitted, shown }: OutputDigest): string {
  const missing = new Map(omitted.map(([from, to]) => [to + 1, `[lines ${from} to ${to} left out]`]));
  const last = omitted.at(-1);
  const end = last && (!shown.length || last[1] > shown.at(-1)![0]) ? [`[lines ${last[0]} to ${last[1]} left out]`] : [];
  return [...shown.flatMap(([line, text]) => missing.has(line) ? [missing.get(line)!, text] : [text]), ...end].join('\n');
}

/** Lines that a digest left out, only from the same output. */
export function omittedOutput(raw: string, summary: OutputDigest, from: number, to: number): string {
  if (digest(raw) !== summary.sha256 || !summary.omitted.some(([first, last]) => from >= first && to <= last && from <= to))
    throw new Error('These lines do not belong to what was left out of this output.');
  return raw.replace(/\r\n?/g, '\n').split('\n').slice(from - 1, to).join('\n');
}

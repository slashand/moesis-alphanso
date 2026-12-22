import { fileSections } from '@moesis/alphanso/project-workspace';
import type { ContextPart } from '@moesis/alphanso/project-workspace';
import { createHash } from 'node:crypto';

/** A snapshot of a saved, manually attached source. Never construct one for an imported excerpt. */
export type HistoricalFile = Readonly<{ path: string; version: string }>;

/** Bind the exact file snapshot without retaining a second copy. */
export const revisionOf = (text: string) => createHash('sha256').update(text).digest('hex');

/**
 * The native reader knows only flat, independent numeric records with a unique primary column.
 * Unknown schemas, identifiers with leading zeros, instructions, cross-references and quoted records
 * are left intact. Whole contiguous row groups avoid thousands of pointers in the prepared body.
 */
export function tableSections(name: string, text: string): readonly ContextPart[] | undefined {
  if (!/\.(csv|tsv)$/i.test(name) || text.length >= 120_000 || text.length < 256 || /\r(?!\n)/.test(text))
    return undefined;
  const delimiter = /\.csv$/i.test(name) ? ',' : '\t';
  const lines: string[] = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  if (lines.length < 4 || lines.length > 8000) return undefined;
  const columns = lines[0].trimEnd().split(delimiter);
  if (columns.length < 2 || !/^(id|order|order_id|ticket|invoice|record)$/i.test(columns[0]) ||
      columns.slice(1).some(label => !/^(subtotal|amount|tax|total|quantity|price|cents|discount|tip|count|value|fee|units|cost|rate|balance|paid|sales|revenue)$/i.test(label)))
    return undefined;
  const ids = new Set<string>();
  let end = lines[0].length;
  const ranges = [{ id: 'header', end, optional: false }];
  for (const [at, line] of lines.slice(1).entries()) {
    const cells = line.trimEnd().split(delimiter);
    if (cells.length !== columns.length || !/^(0|[1-9]\d*)$/.test(cells[0]) || ids.has(cells[0]) ||
        cells.slice(1).some(value => !/^-?\d+(?:\.\d+)?$/.test(value))) return undefined;
    ids.add(cells[0]);
    end += line.length;
    if ((at + 1) % 16 === 0 || end === text.length) ranges.push({ id: String(at), end, optional: true });
  }
  return fileSections(name, revisionOf(text), text, ranges);
}

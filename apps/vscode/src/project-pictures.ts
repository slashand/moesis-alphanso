/** How a view of a project is drawn: in 3D with the flat one a click away, only flat, or not at all in this plan. */
export type PictureDepth = 'flat' | 'off' | 'space';
export type Pictures = Readonly<Record<string, PictureDepth>>;

/** The views of a project, in the order of their tabs. */
const names = ['live', 'team', 'map', 'list', 'bubbles', 'heatmap', 'city', 'network', 'impact', 'wheel', 'matrix', 'pairs', 'history', 'files'] as const;
/** Versioned editor fallback from the account service's published plan defaults (pictures.ts, e4842ca). */
export const localFree = {
  version: 1,
  plan: 'Free',
  features: [] as readonly string[],
  pictures: {
    live: 'off', team: 'off', map: 'space', list: 'flat', bubbles: 'space', heatmap: 'off', city: 'space',
    network: 'off', impact: 'off', wheel: 'off', matrix: 'off', pairs: 'off', history: 'off', files: 'space'
  } satisfies Pictures
} as const;
const depths: ReadonlySet<unknown> = new Set(['flat', 'off', 'space']);

/** Whether a response includes a view assignment. */
export const picturesSent = (sent: unknown): boolean => Boolean(sent && typeof sent === 'object' && depths.has((sent as Record<string, unknown>).live));

/** Missing or malformed fields never unlock an additional representation. */
export function pictureDepths(sent: unknown): Pictures {
  const answer = sent && typeof sent === 'object' ? sent as Record<string, unknown> : {};
  return Object.fromEntries(names.map(name => [name, depths.has(answer[name]) ? answer[name] as PictureDepth : localFree.pictures[name]]));
}

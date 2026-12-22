/** How a view of a project is drawn: in 3D with the flat one a click away, only flat, or not at all in this plan. */
export type PictureDepth = 'flat' | 'off' | 'space';
export type Pictures = Readonly<Record<string, PictureDepth>>;

/** The views of a project, in the order of their tabs. */
const names = ['live', 'team', 'map', 'list', 'bubbles', 'heatmap', 'city', 'network', 'impact', 'wheel', 'matrix', 'pairs', 'history', 'files'] as const;
const first: ReadonlySet<string> = new Set(['map', 'bubbles', 'city', 'files']);
const depths: ReadonlySet<unknown> = new Set(['flat', 'off', 'space']);

/** No view at all, for the time in which nothing is known about what may be shown. */
export const noPictures: Pictures = Object.fromEntries(names.map(name => [name, 'off']));

/** Whether the account service says which views a plan has. Without it every view stays, because an editor never guesses that. */
export const picturesSent = (sent: unknown): boolean => Boolean(sent && typeof sent === 'object' && depths.has((sent as Record<string, unknown>).live));

/**
 * The views of a project for the account in use. An administrator assigns them to plans, and the account service sends
 * what applies. A service that does not send a view yet, and an editor without an account, keep it: in 3D for an account
 * with published features, and otherwise in 3D for the first four.
 */
export function pictureDepths(sent: unknown, features: readonly string[]): Pictures {
  const answer = sent && typeof sent === 'object' ? sent as Record<string, unknown> : {};
  return Object.fromEntries(names.map(name => [name, depths.has(answer[name]) ? answer[name] as PictureDepth : features.length || first.has(name) ? 'space' : 'flat']));
}

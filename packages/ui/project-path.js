// Where the developer is in the map and its pictures, and the way there and back. Every view shares one path, so a step
// from the map into a picture can be taken back as well.
window.moesisPath = function(page) {
  'use strict';
  const { escape } = page;
  const maximum = 100;
  const whole = 'Whole project';
  const past = [];
  const future = [];
  let here;
  let wanted;
  let watched;
  const key = place => JSON.stringify(place);
  /** Whether it shows a search that someone typed. A folder of the path ends with a slash. */
  const typed = ({ query }) => Boolean(query) && !query.endsWith('/');
  const last = path => path.split('/').filter(Boolean).at(-1) ?? whole;

  /** What a place is called, for the step that leads there. */
  function name({ file, node, query, scope, view }) {
    const where = file ?? node ?? (query || scope);
    return `${where ? last(where) : whole}, ${page.title(view)}`;
  }

  /** The folders that lead to a path, each with the address of its step. */
  const folders = path => path.split('/').filter(Boolean).map((label, at, parts) => ({ label, path: parts.slice(0, at + 1).join('/') }));

  /** The steps of the path that is shown. The last one is where the developer is. */
  function steps() {
    const start = { label: whole, path: '' };
    if (!here)
      return [start];
    const { area, file, node, query, scope, view } = here;
    if (view === 'map' || view === 'list') {
      const scopes = page.scopes();
      return node && node !== scope ? [...scopes, { label: page.label(node), path: node }] : scopes;
    }
    if (file)
      return [start, ...folders(file)];
    if (query?.endsWith('/'))
      return [start, ...folders(query)];
    return [start, ...area ? folders(area) : [], ...query ? [{ label: `Search: ${query}`, path: '' }] : []];
  }

  /** Steps into a view that the plan does not have now are passed over. They stay in the path for a plan that has it. */
  const reachable = places => places.findLastIndex(({ view }) => page.open(view));

  const arrow = (by, places, label, points) => {
    const next = places[reachable(places)];
    const title = `${label}${next ? ` to ${name(next)}` : ''} (${page.keys(by)})`;
    return `<button type="button" id="${by < 0 ? 'path-back' : 'path-forward'}" data-action="travel" data-by="${by}" aria-label="${label}" title="${escape(title)}"${next ? '' : ' disabled'}><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="${points}"/></svg></button>`;
  };

  /**
   * Keeps the path on one line. When it is too long, its middle folders turn into …, the ones nearest the project
   * first, and at most two … stand for them: the first folder and the last one without a name. Both stay steps to
   * open. The project and the name at the end stay readable.
   */
  function fit() {
    const list = watched?.querySelector('ol');
    if (!list?.clientWidth)
      return;
    const all = [...list.children];
    const middle = all.slice(1, -1);
    for (const item of middle)
      item.classList.remove('short', 'gone');
    const end = all.at(-1).firstElementChild;
    const long = () => list.scrollWidth > list.clientWidth || end.scrollWidth > end.clientWidth;
    for (let at = 0; at < middle.length && long(); at++) {
      middle[at].classList.add('short');
      if (at > 1)
        middle[at - 1].classList.add('gone');
    }
    if (middle.length > 1 && long())
      middle[0].classList.add('gone');
  }
  const watch = new ResizeObserver(fit);

  function draw() {
    const focused = document.activeElement?.closest?.('#crumbs')?.id && document.activeElement.id;
    const list = steps();
    page.place().innerHTML = `<span class="way">${arrow(-1, past, 'Back', 'M9.750 3.250 5 8l4.750 4.750')}${arrow(1, future, 'Forward', 'M6.250 3.250 11 8l-4.750 4.750')}</span><ol>${list.map(({ label, path }, at) => at === list.length - 1
      ? `<li><span aria-current="location" title="${escape(path || label)}">${escape(label)}</span></li>` : `<li><button type="button" data-action="crumb" data-path="${escape(path)}" aria-label="${escape(label)}" title="${escape(path || label)}"><span>${escape(label)}</span></button><span class="slash" aria-hidden="true">/</span></li>`).join('')}</ol>`;
    if (watched !== page.place()) {
      watch.disconnect();
      watched = page.place();
      watch.observe(watched);
    }
    fit();
    if (focused) {
      const again = document.getElementById(focused);
      (again?.disabled ? document.querySelector('#crumbs .way button:not(:disabled)') : again)?.focus({ preventScroll: true });
    }
  }

  return {
    draw,
    /**
     * Takes note of where the page is now. A place that a running tour or a half-typed search passes through replaces
     * the one before it, so Back leads to where the developer chose to be.
     */
    observe(passing = false) {
      const now = page.current();
      if (!now)
        return;
      if (wanted) {
        // A folder of the map arrives from the host. Until then nothing is a new step.
        if (now.view !== wanted.view || now.scope !== wanted.scope)
          return;
        const target = wanted;
        wanted = undefined;
        here = target;
        page.enter(target);
        draw();
        return;
      }
      if (here && key(now) === key(here))
        return;
      if (here && !passing && !(typed(here) && typed(now) && here.view === now.view && here.file === now.file)) {
        past.push(here);
        past.splice(0, past.length - maximum);
        future.length = 0;
      }
      here = now;
      draw();
    },
    /** Goes one step back or forward. False when there is none. */
    travel(by) {
      const [from, to] = by < 0 ? [past, future] : [future, past];
      const at = reachable(from);
      if (at < 0)
        return false;
      to.push(here, ...from.splice(at + 1).reverse());
      const next = from.pop();
      wanted = next;
      page.go(next);
      draw();
      return true;
    },
    reset() {
      past.length = future.length = 0;
      here = wanted = undefined;
    }
  };
};

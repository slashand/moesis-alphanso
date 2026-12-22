// The Live and Team views beside the conversation. Those who work stand on the left, the areas of the project on the right,
// and hairlines lead from each to the files where the work is. Live shows agents, from their own reports. Team shows
// people, open branches and other working copies, read with Git. Nothing here is guessed, and nothing is sent anywhere.
window.moesisLive = function(page) {
  'use strict';
  const { duration, escape, plural, post, shade, work } = page;
  const icons = window.moesisIcons;
  const maximumAreas = 24;
  const maximumRows = 7;
  const replayMs = 420;
  const kinds = { delete: 'deletes', edit: 'edits', execute: 'runs', read: 'reads', search: 'searches' };
  const ends = { completed: 'Finished', failed: 'Failed', limit: 'Reached a limit', refused: 'Declined', stopped: 'Stopped', unknown: 'End unknown' };
  const states = { asking: 'Waits for you', starting: 'Starting', working: 'At work' };
  const svgNamespace = 'http://www.w3.org/2000/svg';
  let asked = { at: 0, identity: '' };
  let chosen;
  let container;
  /** Whether one of these views is the open one. */
  let active = false;
  let drawn = '';
  let facts;
  let places = new Map();
  let project;
  let replay;
  let shown;
  let following;
  let watching;

  const fileName = path => path.slice(path.lastIndexOf('/') + 1);
  const folder = path => path.slice(0, Math.max(0, path.lastIndexOf('/')));
  const ago = utc => {
    const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(utc)) / 60_000));
    const [amount, word] = minutes < 60 ? [minutes, 'min'] : minutes < 48 * 60 ? [Math.floor(minutes / 60), 'h'] : [Math.floor(minutes / 1440), 'days'];
    return minutes < 1 ? 'now' : `${amount} ${word} ago`;
  };
  const editing = kind => kind === 'edit' || kind === 'delete';
  const list = names => names.join(', ').replace(/, ([^,]+)$/, ' and $1');

  /** The area of a file. One that the index does not hold yet belongs to the area whose folder it is in. */
  function areaOf(path) {
    const known = places.get(path);
    if (known)
      return known.area;
    const inside = facts.areas.filter(({ name }) => path.startsWith(`${name}/`)).sort((left, right) => right.name.length - left.name.length)[0];
    return inside?.name ?? (folder(path) || '(root files)');
  }

  // ---------- Those who work ----------
  /** A conversation with its places up to the step that the replay shows. */
  const countOf = run => run.timeline?.length || run.places.length;
  function runActor(run) {
    const playing = replay?.id === run.id;
    const point = playing && run.timeline?.[replay.at];
    const visited = point ? run.places.filter(place => Date.parse(place.at) <= Date.parse(run.began) + point.ms)
      : playing ? run.places.slice(0, replay.at + 1) : run.places;
    return { id: run.id, going: !run.ended, marks: visited.map((item, at) => ({ ...item, now: at === visited.length - 1 && (playing || !run.ended) })), playing, run, shade: shade(run.id) };
  }

  /** Agents that edited here lately without a conversation on this page, such as one in a terminal of its own. */
  function outsideActors({ edits, runs }) {
    const own = new Set(runs.flatMap(run => run.places.map(({ path }) => `${run.agent} ${path}`)));
    const groups = new Map();
    for (const { agent, at, path } of edits)
      if (!own.has(`${agent} ${path}`))
        groups.set(agent, [...groups.get(agent) ?? [], { at, kind: 'edit', path }]);
    return [...groups].map(([agent, marks]) => {
      const going = Date.now() - Date.parse(marks[0].at) < 120_000;
      return { agent, going, id: `outside ${agent}`, marks: marks.map((mark, at) => ({ ...mark, now: !at && going })).reverse(), shade: shade(`outside ${agent}`) };
    });
  }

  const personActor = ({ commits, files, last, name }) => ({ commits, id: `person ${name}`, last, marks: files.slice(0, 60).map(path => ({ kind: 'edit', path })), name, shade: shade(`person ${name}`) });
  const workActor = item => ({ id: `${item.kind} ${item.name}`, marks: item.files.map(path => ({ kind: 'edit', path })), shade: shade(`${item.kind} ${item.name}`), work: item });

  function actors() {
    const runs = shown.runs.map(runActor);
    const agents = [...runs, ...outsideActors(shown)];
    if (shown.mode === 'live')
      return [...agents.filter(item => item.going), ...agents.filter(item => !item.going)];
    const { parallel = [], people = [] } = facts.people ?? {};
    return [...agents.filter(item => item.going), ...parallel.map(workActor), ...people.map(personActor)];
  }

  /** Whose way is drawn: the chosen one, otherwise everyone at work, otherwise the one that worked last. In a team, all. */
  function leading(all) {
    const only = all.find(item => item.id === (replay?.id ?? chosen));
    if (only)
      return [only];
    const going = all.filter(item => item.going);
    return shown.mode === 'team' ? all : going.length ? going : all.filter(item => item.marks.length).slice(0, 1);
  }

  function planPart({ plan }) {
    if (!plan.length)
      return '';
    const done = plan.filter(step => step.state === 'completed').length;
    const current = Math.max(0, plan.findIndex(step => step.state !== 'completed'));
    const from = Math.max(0, Math.min(current - 1, plan.length - 4));
    return `<div class="live-plan"><span class="muted">Plan, ${done} of ${plan.length} done</span><ol>${plan.slice(from, from + 4).map(step => `<li class="${escape(step.state)}">${step.state === 'completed' ? icons.svg('check', 12) : '<i></i>'}<span>${escape(step.text)}</span></li>`).join('')}</ol></div>`;
  }

  function runPart({ going, marks, playing, run }) {
    const last = marks.at(-1);
    const where = last ? `${kinds[last.kind] ?? 'works in'} ${fileName(last.path)}` : '';
    const point = playing && run.timeline?.[replay.at];
    const now = point ? duration(point.ms) + ' · ' + point.text : playing ? `Step ${replay.at + 1} of ${countOf(run)}: ${where}`
      : going ? run.now ?? (where || 'Reads your message') : ends[run.state] ?? 'Ended';
    const counters = run.activity?.exchanges === undefined ? '' : ' · ' + run.activity.exchanges + ' exchanges · ' + run.activity.attempts + ' HTTP attempts';
    return `<p class="live-task" title="${escape(run.objective)}">${escape(run.objective)}</p><p class="live-step">${escape(now + counters)}${run.activity?.truncated ? ' · Earlier activity omitted' : ''}</p>${planPart(run)}${work(run.work) ? `<p class="muted">${escape(work(run.work))}</p>` : ''}
      <div class="actions">${going && !playing ? `<button type="button" class="link" data-action="follow" data-id="${escape(run.id)}" aria-pressed="${following === run.id}" title="The view moves along with this agent">${following === run.id ? 'Following' : 'Follow'}</button>` : ''}
      ${countOf(run) > 1 ? `<button type="button" class="link" data-live="replay" data-id="${escape(run.id)}">${playing ? 'End the replay' : 'Replay'}</button>` : ''}<button type="button" class="link" data-action="session" data-id="${escape(run.id)}">Open the conversation</button></div>`;
  }

  /** What stands at the end of the first line: the time of a conversation, the commits of a person, the age of other work. */
  function sidePart({ commits, marks, name, run, work: other }) {
    if (run)
      return run.ended ? ago(run.ended) : `<time data-began="${escape(run.began)}"></time>`;
    if (name)
      return plural(commits, 'commit');
    return other ? other.utc ? ago(other.utc) : 'not committed' : ago(marks.at(-1).at);
  }

  function card(actor) {
    const { agent, going, id, last, marks, name, run, work: other } = actor;
    const title = run?.agent ?? agent ?? name ?? other.name;
    const words = run ? runPart(actor) : name
      ? `<p class="live-task" title="${escape(last.title)}"><code>${escape(last.id.slice(0, 7))}</code> ${escape(last.title)}</p><p class="muted">${ago(last.utc)}${marks.length ? ` · ${escape(list([...new Set(marks.map(mark => areaOf(mark.path)))].slice(0, 3)))}` : ''}</p>`
      : other ? `<p class="live-task">${escape(other.title ?? 'Changes in another working copy')}</p><p class="muted">${other.person ? `${escape(other.person)} · ` : ''}${plural(other.files.length, 'file')} that this branch does not have</p>`
        : `<p class="live-step">Works outside this page. ${plural(marks.length, 'file')} edited in the last half hour.</p>`;
    const sign = name ? `<span class="live-face" aria-hidden="true">${escape(name.split(/\s+/).map(word => word[0]).slice(0, 2).join('').toUpperCase())}</span>` : other ? icons.svg(other.kind === 'copy' ? 'folder' : 'branch', 14) : '<i class="live-dot" aria-hidden="true"></i>';
    return `<article class="live-card${going ? ' going' : ''}${id === chosen ? ' chosen' : ''}" data-actor="${escape(id)}" data-shade="${escape(actor.shade)}"><header>${sign}<button type="button" class="live-name" data-live="choose" data-id="${escape(id)}" aria-pressed="${id === chosen}" title="Show only this one">${escape(title)}</button>
      ${run && going ? `<span class="live-state">${states[run.state] ?? 'At work'}</span>` : ''}<span class="muted">${sidePart(actor)}</span></header>${words}</article>`;
  }

  // ---------- Where they work ----------
  /** Who touched each file, with the places that are current, and where two of them meet. */
  function touches(all, leaders) {
    const files = new Map();
    const at = path => {
      if (!files.has(path))
        files.set(path, { by: new Map(), clash: new Set() });
      return files.get(path);
    };
    for (const actor of leaders)
      for (const mark of shown.mode === 'team' && actor.name && leaders.length > 1 ? actor.marks.slice(0, 12) : actor.marks) {
        const known = at(mark.path).by.get(actor.id);
        at(mark.path).by.set(actor.id, { actor, edits: known?.edits || editing(mark.kind), kind: mark.kind, now: Boolean(mark.now) });
      }
    for (const { edits, path } of shown.overlaps)
      at(path).clash.add(`Edited by ${list([...new Set(edits.map(item => item.agent))])} within half an hour`);
    // A file that is changed here and in work that is not merged here will have to be brought together.
    const here = new Set([...facts.changed, ...all.filter(item => item.run || item.agent).flatMap(item => item.marks.filter(mark => editing(mark.kind)).map(mark => mark.path))]);
    for (const { files: theirs, kind, name } of facts.people?.parallel ?? [])
      for (const path of theirs)
        if (here.has(path) && (shown.mode === 'team' || files.has(path)))
          at(path).clash.add(`Also changed ${kind === 'copy' ? 'in the working copy' : 'on the branch'} ${name}`);
    return files;
  }

  function row([path, { by, clash }], _at, shownRows) {
    const users = places.get(path)?.users;
    const who = [...by.values()];
    const now = who.some(item => item.now);
    const words = [...who.map(({ actor, edits, kind, now: here }) => `${actor.run?.agent ?? actor.agent ?? actor.name ?? actor.work.name} ${here ? `${kinds[kind] ?? 'is here'} now` : edits ? 'edited it' : 'read it'}`), ...clash, users ? `${plural(users, 'file')} use it` : ''].filter(Boolean).join('\n');
    return `<li class="${[now && 'now', clash.size && 'clash'].filter(Boolean).join(' ')}"><button type="button" data-action="source" data-path="${escape(path)}" title="${escape(`${path}\n${words}`)}"><span class="live-marks">${who.slice(0, 4).map(({ actor, edits }) => `<i class="${edits ? 'edits' : 'reads'}" data-shade="${escape(actor.shade)}"></i>`).join('') || '<i class="changed"></i>'}</span>
      <span class="live-file">${shownRows.filter(([other]) => fileName(other) === fileName(path)).length > 1 ? `<span class="muted">${escape(fileName(folder(path)) || '.')}/</span>` : ''}${escape(fileName(path))}</span>${clash.size ? `<span class="live-clash">${shown.mode === 'team' ? 'two changes' : 'shared'}</span>` : ''}${users ? `<span class="muted">${users}</span>` : ''}</button></li>`;
  }

  function areaCards(files) {
    const areas = new Map(facts.areas.map(area => [area.name, { ...area, rows: [] }]));
    for (const entry of files) {
      const name = areaOf(entry[0]);
      if (!areas.has(name))
        areas.set(name, { files: 0, name, rows: [] });
      areas.get(name).rows.push(entry);
    }
    const changed = new Map();
    for (const path of facts.changed)
      changed.set(areaOf(path), [...changed.get(areaOf(path)) ?? [], path]);
    const order = [...areas.values()].sort((left, right) => Number(Boolean(right.rows.length)) - Number(Boolean(left.rows.length)) || (changed.get(right.name)?.length ?? 0) - (changed.get(left.name)?.length ?? 0) || right.files - left.files || left.name.localeCompare(right.name));
    // The newest place stays in sight, then what two share, then what is edited.
    const weight = ([, { by, clash }]) => [...by.values()].some(item => item.now) ? 3 : clash.size ? 2 : [...by.values()].some(item => item.edits) ? 1 : 0;
    const cards = order.slice(0, maximumAreas).map(({ application, files: count, name, rows }) => {
      const pending = (changed.get(name) ?? []).filter(path => !files.has(path));
      const all = [...[...rows].reverse().sort((left, right) => weight(right) - weight(left)), ...pending.map(path => [path, { by: new Map(), clash: new Set() }])];
      return `<section class="live-area${rows.length ? ' touched' : ''}" data-area="${escape(name)}"><header><button type="button" data-live="area" data-id="${escape(name)}" title="Show ${escape(name)} on the map">${escape(name)}</button><span class="muted">${application ? 'app, ' : ''}${plural(count, 'file')}</span></header>
        ${all.length ? `<ul>${all.slice(0, maximumRows).map(row).join('')}</ul>${all.length > maximumRows ? `<p class="muted">and ${all.length - maximumRows} more</p>` : ''}` : ''}</section>`;
    });
    return { cards: cards.join(''), hidden: Math.max(0, order.length - maximumAreas) };
  }

  // ---------- The page ----------
  function head(all, files) {
    const going = all.filter(item => item.going && !item.name);
    const clashes = [...files.values()].filter(item => item.clash.size).length;
    const touched = new Set(going.flatMap(item => item.marks.map(mark => mark.path)));
    const { branch, parallel = [], people = [] } = facts.people ?? {};
    const summary = shown.mode === 'live'
      ? going.length ? `<strong><i class="live-dot" aria-hidden="true"></i>${plural(going.length, 'agent')} at work</strong><span class="muted">${plural(touched.size, 'file')} in ${plural(new Set([...touched].map(areaOf)).size, 'area')}</span>` : '<strong>No agent is at work</strong>'
      : `<strong>${facts.people ? `${people.length === 1 ? '1 person' : `${people.length} people`} in the last 60 days` : 'No Git repository'}</strong>${branch ? `<span class="muted">You are on ${escape(branch)}. ${parallel.length ? `${parallel.length === 1 ? '1 branch or copy holds' : `${parallel.length} branches or copies hold`} work that is not merged here.` : 'No other branch is open.'}</span>` : ''}`;
    return `<div class="live-head">${summary}${clashes ? `<span class="live-clash">${plural(clashes, 'file')} ${shown.mode === 'team' ? 'changed on two sides' : 'shared by two'}</span>` : ''}<span class="spacer"></span>
      ${shown.mode === 'live' ? '<span class="live-key muted"><i class="edits"></i>edited<i class="reads"></i>read<i class="changed"></i>changed, not committed</span>' : ''}</div>`;
  }

  function emptyPart(all) {
    if (all.length)
      return '';
    if (shown.mode === 'team')
      return `<p class="live-empty">${facts.people ? 'Nobody committed here in the last 60 days.' : 'This folder has no Git repository, so there are no people to show.'}</p>`;
    return `<div class="live-empty"><p><strong>Send a message, and watch your agent here.</strong></p><p>Each file that it reads or edits lights up in its area as it happens, with a line from the agent to the place. An agent in a terminal shows its edits too, once it reports them.</p>
      ${facts.changed.length ? `<p class="muted">Until then you see the ${plural(facts.changed.length, 'file')} changed since the last commit.</p>` : ''}</div>`;
  }

  function timePart(all) {
    const run = replay && all.find(item => item.id === replay.id)?.run;
    if (!run)
      return '';
    return `<button type="button" class="secondary" data-live="play">${replay.timer ? 'Pause' : 'Play'}</button><input type="range" id="live-step" min="0" max="${countOf(run) - 1}" value="${replay.at}" aria-label="Step of the replay"><span class="muted">${replay.at + 1} of ${countOf(run)}, in observed order</span><button type="button" class="link" data-live="replay" data-id="${escape(run.id)}">Close</button>`;
  }

  /** Puts new contents on the page and leaves the place and the control in use where they were. */
  function place(html, leaders) {
    const active = container.contains(document.activeElement) ? document.activeElement : undefined;
    const { action, id, live, path } = active?.dataset ?? {};
    const scroll = container.querySelector('.live-scroll')?.scrollTop ?? 0;
    drawn = html;
    container.innerHTML = `<div class="live-view">${html}</div>`;
    for (const item of container.querySelectorAll('[data-shade]'))
      item.style.setProperty('--run', item.dataset.shade);
    container.querySelector('.live-scroll').scrollTop = scroll;
    watching?.disconnect();
    watching = new ResizeObserver(() => lines(leaders));
    watching.observe(container.querySelector('.live-board'));
    const again = active?.id ? document.getElementById(active.id) : active && [...container.querySelectorAll('button')].find(item => item.dataset.action === action && item.dataset.live === live && item.dataset.id === id && item.dataset.path === path);
    again?.focus({ preventScroll: true });
    container.querySelector('#live-step')?.addEventListener('input', event => {
      pause();
      replay.at = Number(event.target.value);
      draw();
    });
    page.tick();
  }

  function draw() {
    if (!active || !container?.isConnected || !shown)
      return;
    if (!facts) {
      container.innerHTML = '<p class="live-wait" role="status">Reading the project…</p>';
      drawn = '';
      return;
    }
    const all = actors();
    if (chosen && !all.some(item => item.id === chosen))
      chosen = undefined;
    if (replay && !all.some(item => item.id === replay.id))
      stop();
    const leaders = leading(all);
    const files = touches(all, leaders);
    const { cards, hidden } = areaCards(files);
    const html = `${head(all, files)}<div class="live-scroll" tabindex="-1"><div class="live-board"><svg class="live-lines" aria-hidden="true"></svg>
      <div class="live-actors" role="group" aria-label="${shown.mode === 'team' ? 'People and open work' : 'Agents'}">${emptyPart(all)}${all.map(card).join('')}</div>
      <div class="live-areas" role="group" aria-label="Areas of the project">${cards}${hidden ? `<p class="muted">${plural(hidden, 'smaller area')} without work now. The List shows them.</p>` : ''}</div></div></div><div class="live-time">${timePart(all)}</div>`;
    if (html !== drawn)
      place(html, leaders);
    lines(leaders);
    const goal = replay?.id ?? following;
    const here = goal && all.find(item => item.id === goal)?.marks.at(-1);
    if (here)
      container.querySelector(`[data-area="${CSS.escape(areaOf(here.path))}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  /** Hairlines from each card to the areas of its work: solid where it is now, dashed where it was, doubled for edits. */
  function lines(leaders) {
    const board = container?.querySelector('.live-board');
    const layer = board?.querySelector('.live-lines');
    if (!layer)
      return;
    const origin = board.getBoundingClientRect();
    const right = board.querySelector('.live-areas').getBoundingClientRect().left - origin.left;
    const left = board.querySelector('.live-actors').getBoundingClientRect().right - origin.left;
    layer.setAttribute('viewBox', `0 0 ${origin.width} ${origin.height}`);
    layer.replaceChildren();
    // Where the areas stand below the cards there is no room between them, and the colours on the files say the same.
    if (right < left)
      return;
    const bend = Math.max(26, (right - left) * .7);
    for (const actor of leaders) {
      const start = board.querySelector(`[data-actor="${CSS.escape(actor.id)}"]`)?.getBoundingClientRect();
      const ways = new Map();
      for (const mark of actor.marks) {
        const area = areaOf(mark.path);
        const known = ways.get(area);
        ways.set(area, { count: (known?.count ?? 0) + 1, edits: known?.edits || editing(mark.kind), now: Boolean(mark.now) });
      }
      const kept = [...ways].sort((one, other) => Number(other[1].now) - Number(one[1].now) || other[1].count - one[1].count).slice(0, actor.name && leaders.length > 1 ? 3 : 14);
      for (const [area, { edits, now }] of kept) {
        const end = board.querySelector(`[data-area="${CSS.escape(area)}"]`)?.getBoundingClientRect();
        if (!start || !end)
          continue;
        const [fromX, fromY, toX, toY] = [start.right - origin.left, start.top - origin.top + 17, end.left - origin.left, end.top - origin.top];
        for (const off of edits && !actor.name ? [-1.2, 1.2] : [0]) {
          const line = document.createElementNS(svgNamespace, 'path');
          // Beyond the first column the line runs in the gap above the area, so it crosses no words.
          const height = toX > right + 2 ? toY - 5 + off : toY + 15 + off;
          line.setAttribute('d', `M${fromX} ${fromY + off}C${fromX + bend} ${fromY + off} ${right - bend} ${height} ${right} ${height}${toX > right + 2 ? `L${toX + 12} ${height}V${toY}` : ''}`);
          line.setAttribute('class', now ? 'now' : 'before');
          line.style.setProperty('--run', actor.shade);
          layer.append(line);
        }
      }
    }
  }

  // ---------- Replay ----------
  function pause() {
    clearInterval(replay?.timer);
    if (replay)
      replay.timer = undefined;
  }

  function stop() {
    pause();
    replay = undefined;
  }

  function play() {
    const total = () => {
      const run = shown.runs.find(item => item.id === replay?.id);
      return run ? countOf(run) : 0;
    };
    if (replay.at >= total() - 1)
      replay.at = 0;
    replay.timer = setInterval(() => {
      if (!container?.isConnected || replay.at >= total() - 1)
        pause();
      else
        replay.at++;
      draw();
    }, replayMs);
  }

  function act(event) {
    const { id, live } = event.target.closest('[data-live]')?.dataset ?? {};
    if (live === 'choose') {
      stop();
      chosen = chosen === id ? undefined : id;
    } else if (live === 'replay') {
      const same = replay?.id === id;
      stop();
      if (!same) {
        replay = { at: 0, id };
        play();
      }
    } else if (live === 'play') {
      if (replay.timer)
        pause();
      else
        play();
    } else if (live === 'area')
      return page.area(id);
    else
      return;
    draw();
  }

  function ask() {
    asked = { at: Date.now(), identity: shown.identity };
    post({ type: 'live', project });
  }

  return {
    titles: { live: 'Live', team: 'Team' },
    receive(message) {
      if (message.project !== project || !message.facts)
        return;
      facts = message.facts;
      places = new Map(facts.files.map(([path, area, users]) => [path, { area: facts.areas[area].name, users }]));
      draw();
    },
    /** Draws a view for the newest state. The facts are asked again when the project was saved or the team view is older. */
    show(next, state) {
      const fresh = container !== next || !next.querySelector('.live-view, .live-wait');
      if (container !== next) {
        container = next;
        next.addEventListener('click', act);
      }
      if (project !== state.project) {
        stop();
        [chosen, facts, project] = [undefined, undefined, state.project];
        asked = { at: 0, identity: '' };
      }
      if (shown && shown.mode !== state.mode) {
        stop();
        chosen = undefined;
      }
      active = true;
      shown = state;
      following = state.followed;
      if (fresh)
        drawn = '';
      if (asked.identity !== state.identity || Date.now() - asked.at > (state.mode === 'team' ? 30_000 : 120_000))
        ask();
      draw();
    },
    /** Leaves nothing of these views on the page, for a plan that has neither. */
    forget() {
      stop();
      [chosen, facts, project, shown] = [undefined, undefined, undefined, undefined];
      places = new Map();
    },
    /** Stops drawing. Facts that arrive afterwards wait for the next time one of these views is open. */
    hide() {
      active = false;
      pause();
      watching?.disconnect();
      drawn = '';
    }
  };
};

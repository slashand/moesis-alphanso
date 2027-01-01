// The project pictures beside the conversation: ten views of the same files, with a filter, a comparison, the history and
// an inspector that leads to the source. The host supplies the facts once for each state of the project.
window.moesisAtlas = function(page) {
  'use strict';
  const { escape, keep, light, post, saved } = page;
  const analysis = window.moesisAtlasAnalysis();
  const plots = window.moesisAtlasPlots;
  const { metrics, number, titles } = plots;
  const choices = Object.assign({ color: 'area', compare: '', limit: '80', metric: 'links' }, saved());
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const views = {
    bubbles: 'Click a file to inspect it. Scroll to zoom.', city: 'The base follows the lines, the height the chosen figure. Drag to turn.', files: 'Choose a file to inspect it.', heatmap: 'The size of a tile follows the chosen figure.',
    history: 'Commits that touched files of today. The links are those of today.', impact: 'Who reaches the file in the middle, step by step.', matrix: 'From the row to the column.', network: 'Arrows point to dependencies. Gold goes out, mint comes in.',
    pairs: 'Files that changed in the same commits and have no direct link.', wheel: 'From the wide end to the arrow.'
  };
  const spatialViews = {
    bubbles: 'The radius and the height follow the chosen figure.', city: 'The base follows the lines, the height the chosen figure.', files: 'The height follows the chosen figure. Rows opens the list.', heatmap: 'Height and color follow the chosen figure.',
    history: 'Commits from the oldest at the bottom to the newest at the top. Choose one to see its files.', impact: 'Each ring is one step further from the chosen file.', matrix: 'From the row to the column. The height follows the links.', network: 'Files stand with their area. Arrows point to dependencies.',
    pairs: 'Files that changed in the same commits and have no direct link.', wheel: 'In the direction of the arrow. The height follows the links.'
  };
  const asRows = ['files', 'history'];
  /** Where the viewer stands before each picture, so a picture keeps its angle until the project changes. */
  const cameras = new Map();
  const start = () => ({ angle: .56, scale: 1, tilt: .85, x: 0, y: 0 });
  /** A picture stands in space until the developer chooses otherwise. The files open as rows, which the keyboard can reach. */
  const spatial = picture => opened(picture) && (choices.space?.[picture] ?? picture !== 'files');
  /** The plan says how each picture is drawn: `space`, `flat` or `off`. A picture in 3D can always be drawn flat too. */
  const depth = picture => shown.pictures?.[picture] ?? 'flat';
  const opened = picture => depth(picture) === 'space';
  const available = picture => typeof picture === 'string' && Object.hasOwn(titles, picture) && depth(picture) !== 'off';
  /** The picture that was asked for, or one that shows the same files when the plan does not have it. */
  const nearest = picture => available(picture) ? picture : ['files', 'bubbles', 'city', ...Object.keys(titles)].find(available) ?? 'files';
  /** Pictures that show the whole project when they are flat. */
  const whole = picture => ['history', 'impact', 'matrix', 'pairs', 'wheel'].includes(picture) && !spatial(picture);
  let active;
  let chosenPair;
  let container;
  let difference;
  let drawn = 0;
  let frame = -1;
  let graph;
  let identity;
  let other;
  let pinned = new Set();
  let problem = '';
  let project;
  let shown = { activity: [], edited: [] };
  /** Conversations with agents and the places where each has been, and the pictures that show them now. */
  let runs = [];
  let overlays = [];
  let missed = 0;
  let stories = [];
  let story = -1;
  let ticking;
  let view = 'bubbles';
  let worker;
  const filters = { area: '', query: '', scope: 'all' };

  const plural = (value, word) => `${number(value)} ${word}${value === 1 ? '' : 's'}`;
  const day = seconds => new Date(seconds * 1000).toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' });
  const part = name => container.querySelector(`[data-part="${name}"]`);
  const action = (name, label, { css = 'link', value } = {}) => `<button type="button" class="${css}" data-atlas="${name}"${value === undefined ? '' : ` data-value="${escape(value)}"`}>${label}</button>`;
  const options = (entries, chosen) => entries.map(([value, label]) => `<option value="${escape(value)}"${String(value) === String(chosen) ? ' selected' : ''}>${escape(label)}</option>`).join('');

  // ---------- Facts ----------
  /** Runs the analysis beside the page. Where a worker is not available the same code runs here. */
  function analyse(atlas, done) {
    worker?.terminate();
    worker = undefined;
    const here = () => done(analysis.analyse(atlas));
    let address;
    try {
      address = URL.createObjectURL(new Blob([`const run = (${window.moesisAtlasAnalysis})(); onmessage = ({ data }) => postMessage(run.analyse(data));`], { type: 'text/javascript' }));
      const started = worker = new Worker(address);
      const end = () => {
        started.terminate();
        URL.revokeObjectURL(address);
        if (worker === started)
          worker = undefined;
      };
      started.onmessage = ({ data }) => {
        end();
        done(data);
      };
      started.onerror = event => {
        event.preventDefault();
        end();
        here();
      };
      started.postMessage(atlas);
    } catch {
      if (address)
        URL.revokeObjectURL(address);
      here();
    }
  }

  function receive(message) {
    if (message.project !== project)
      return;
    if (!message.atlas?.files.length) {
      problem = message.atlas ? 'No readable file was found in this project.' : 'The project could not be read for the pictures.';
      return draw();
    }
    const wanted = project;
    analyse(message.atlas, next => {
      if (project !== wanted)
        return;
      const before = graph;
      const paths = { active: before?.nodes[active]?.path, pinned: [...pinned].map(id => before?.nodes[id]?.path) };
      const find = path => next.nodes.find(node => node.path === path)?.id;
      problem = '';
      difference = before && before.identity !== next.identity ? analysis.difference(before, next) : difference;
      graph = next;
      stories = analysis.findings(next);
      active = paths.active === undefined ? undefined : find(paths.active);
      pinned = new Set(paths.pinned.map(find).filter(id => id !== undefined));
      [chosenPair, frame, other, story] = [undefined, -1, undefined, -1];
      if (!next.history && plots.historyMetrics.includes(choices.metric))
        choices.metric = 'links';
      if (filters.area && !next.areas.includes(filters.area))
        filters.area = '';
      if (pendingPath)
        reveal(pendingPath);
      draw();
    });
  }

  // ---------- Choices ----------
  let pendingPath;
  const node = id => graph.nodes[id];
  const forget = () => [chosenPair, other, story] = [undefined, undefined, -1];

  function clearFilters() {
    Object.assign(filters, { area: '', query: '', scope: 'all' });
    frame = -1;
  }

  function stop() {
    clearInterval(ticking?.timer);
    ticking = undefined;
  }

  function choose(id, partner) {
    forget();
    [active, other] = [id, partner];
    if (view === 'impact')
      filters.scope = 'all';
  }

  function open(wanted) {
    const next = view = nearest(wanted);
    [chosenPair, story] = [undefined, -1];
    if (next === 'impact' && active === undefined)
      active = filtered()[0]?.id ?? graph?.nodes[0]?.id;
    if (next === 'network' && active !== undefined && filters.scope === 'all')
      filters.scope = 'near';
    page.viewed(next);
  }

  /** Shows a file that the conversation or the report named. */
  function reveal(path) {
    pendingPath = undefined;
    const found = graph?.nodes.find(item => item.path === path) ?? graph?.nodes.find(item => item.area === path || item.path.startsWith(`${path}/`));
    if (!found) {
      pendingPath = graph ? undefined : path;
      return;
    }
    clearFilters();
    choose(found.id);
  }

  function tell(at) {
    if (!stories.length)
      return;
    clearFilters();
    story = (at + stories.length) % stories.length;
    const { filter, id, metric, other: partner, view: wanted } = stories[story];
    const next = nearest(wanted);
    [active, other, view] = [id, partner, next];
    chosenPair = next === 'matrix' ? [node(id).area, node(partner).area] : undefined;
    filters.scope = filter;
    Object.assign(choices, { color: filter.startsWith('cycle') ? 'finding' : 'area', metric });
    page.viewed(next);
  }

  function filtered(commit = frame) {
    if (!graph)
      return [];
    const near = active === undefined ? undefined : new Set([active, ...graph.ins[active], ...graph.outs[active]]);
    const touched = commit >= 0 ? new Set(graph.commits[commit].files) : undefined;
    const tests = {
      all: () => true, changed: item => difference?.touched.has(item.path), cycles: item => item.cycle >= 0, edited: item => shown.edited.includes(item.path), hidden: item => item.hidden > 0, isolated: item => !item.links, near: item => !near || near.has(item.id),
      pinned: item => pinned.has(item.id), tests: item => item.test
    };
    const test = tests[filters.scope] ?? (item => item.cycle === Number(filters.scope.slice(5)));
    const words = filters.query.trim().toLowerCase();
    return graph.nodes.filter(item => (!filters.area || item.area === filters.area) && (!words || item.path.toLowerCase().includes(words)) && test(item) && (!touched || touched.has(item.id)))
      .sort((left, right) => right[choices.metric] - left[choices.metric] || left.path.localeCompare(right.path));
  }

  // ---------- Controls ----------
  function shell() {
    container.innerHTML = `<div class="atlas"><div class="atlas-bar">
      <input type="search" data-part="query" maxlength="200" placeholder="Search files" aria-label="Search files and folders">
      <select data-part="area" aria-label="Area"></select><select data-part="scope" aria-label="Which files"></select>
      <label>Size <select data-part="metric"></select></label><label>Colour <select data-part="color">${options([['area', 'Area'], ['finding', 'Findings'], ['role', 'Role']], choices.color)}</select></label>
      <label>Show <select data-part="limit">${options([[32, '32'], [80, '80'], [160, '160']], choices.limit)}</select></label>
      <label>Beside <select data-part="compare"></select></label>${action('reset', 'Reset')}</div>
      <div class="atlas-body"><div class="atlas-main"><div class="atlas-stage" data-part="stage"></div><div class="atlas-legend" data-part="legend"></div><div class="atlas-time" data-part="time"></div></div>
      <aside class="atlas-side" aria-label="Inspector"><section data-part="story"></section><section data-part="inspect"></section><section data-part="watch"></section>
      <details><summary>How to read this</summary><p data-part="coverage"></p>
      <p>A link is a reference that the index resolved in the saved source. Reach counts every file that leads to this one through links. It shows where to look and proves neither use at run time nor a failure.</p>
      <p>Files changed together when they share commits. A past rate is no probability of a future defect. Centrality is PageRank with damping 0.85, and 1 is the average. Tests are recognised by their names; no check runs here.</p></details></aside></div>
      <div class="atlas-tip" data-part="tip" role="tooltip" hidden></div></div>`;
    for (const name of ['area', 'color', 'compare', 'limit', 'metric', 'query', 'scope'])
      part(name).addEventListener(name === 'query' ? 'input' : 'change', ({ target }) => {
        stop();
        [chosenPair, story] = [undefined, -1];
        if (name in filters) {
          filters[name] = target.value;
          // A picture that always shows the whole project leads to the list that the filter narrows.
          if (whole(view) || name === 'query' && target.value && !spatial(view))
            open('files');
        } else {
          choices[name] = target.value;
          keep(choices);
        }
        draw();
      });
    container.firstElementChild.addEventListener('click', act);
  }

  function act(event) {
    const target = event.target.closest('[data-atlas]');
    if (!target || !graph)
      return;
    const { atlas: name, value } = target.dataset;
    const id = Number(value);
    const validNode = raw => /^(?:0|[1-9]\d*)$/.test(raw) && Number.isSafeInteger(Number(raw)) && Boolean(node(Number(raw)));
    if ((name === 'file' || name === 'partner') && (!validNode(value) || target.dataset.partner !== undefined && !validNode(target.dataset.partner)))
      return;
    const running = ticking?.kind;
    stop();
    switch (name) {
      case 'all-time':
        frame = -1;
        break;
      case 'area':
        clearFilters();
        filters.area = value;
        open('heatmap');
        break;
      case 'changed':
      case 'pinned':
        clearFilters();
        filters.scope = name;
        open('files');
        break;
      case 'clear':
        active = undefined;
        forget();
        if (view === 'impact')
          open('bubbles');
        break;
      case 'copy':
        post({ type: 'copy', text: stories.map(({ action: next, note, title }) => `${title}\n${note}\n${next}`).join('\n\n').slice(0, 40_000) });
        target.textContent = 'Copied';
        return;
      case 'cycle':
        clearFilters();
        filters.scope = `cycle${id}`;
        open('network');
        break;
      case 'file':
        choose(id, target.dataset.partner === undefined ? undefined : Number(target.dataset.partner));
        break;
      case 'frame':
        clearFilters();
        frame = id;
        open('files');
        break;
      case 'near':
        clearFilters();
        filters.scope = 'near';
        choices.color = 'role';
        open('network');
        break;
      case 'next':
        tell(story + 1);
        break;
      case 'partner':
        other = id;
        break;
      case 'pin':
        if (!pinned.delete(active))
          pinned.add(active);
        break;
      case 'play':
        if (running !== 'play')
          play();
        break;
      case 'previous':
        tell(story - 1);
        break;
      case 'reset':
        stop();
        clearFilters();
        forget();
        active = undefined;
        Object.assign(choices, { color: 'area', compare: '', metric: 'links' });
        keep(choices);
        break;
      case 'single':
        other = undefined;
        break;
      case 'story':
        tell(id);
        break;
      case 'swap':
        [active, other] = [other, active];
        break;
      case 'tour':
        if (running !== 'tour')
          tour();
        break;
      case 'uncell':
        chosenPair = undefined;
        break;
      case 'view':
        open(value);
        break;
    }
    draw();
  }

  function tour() {
    tell(Math.max(0, story));
    ticking = {
      kind: 'tour', timer: setInterval(() => {
        if (story >= stories.length - 1)
          stop();
        else
          tell(story + 1);
        draw();
      }, 6500)
    };
  }

  function play() {
    [chosenPair, story] = [undefined, -1];
    if (['impact', 'matrix', 'pairs', 'wheel'].includes(view) || whole(view))
      open('heatmap');
    const step = () => {
      frame = (frame + 1) % graph.commits.length;
      if (frame === graph.commits.length - 1)
        stop();
      draw();
    };
    ticking = { kind: 'play', timer: setInterval(step, 1200) };
    frame = (frame + 1) % graph.commits.length;
  }

  // ---------- Inspector ----------
  const sourceButton = (path, line, label) => `<button type="button" class="link" data-action="source" data-path="${escape(path)}"${line ? ` data-line="${line}"` : ''}>${label}</button>`;
  const fileRow = (id, words = '', partner) => `<button type="button" class="atlas-row" data-atlas="file" data-value="${escape(id)}"${partner === undefined ? '' : ` data-partner="${escape(partner)}"`}><span><b>${escape(node(id).name)}</b> ${escape(words)}</span><small>${escape(node(id).path)}</small></button>`;
  const linkRow = ({ a, b, kind, line }, away) => `<div class="atlas-link">${fileRow(away ? b : a, '', away ? a : b)}${sourceButton(node(a).path, line, `${escape(kind)} · line ${line}`)}</div>`;

  function rows(items) {
    return items.slice(0, 10).join('') + (items.length > 10 ? `<details><summary>${number(items.length - 10)} more</summary>${items.slice(10, 400).join('')}</details>` : '');
  }

  const group = (label, items) => items.length ? `<details ${items.length <= 6 ? 'open' : ''}><summary>${label} (${number(items.length)})</summary>${rows(items)}</details>` : '';
  const route = ids => ids.slice(1).flatMap((to, at) => graph.edges.filter(({ a, b }) => a === ids[at] && b === to).slice(0, 1)).map(link => linkRow(link, true)).join('');

  function storyPart() {
    if (!stories.length)
      return '';
    const told = stories[Math.max(0, story)];
    const changes = difference ? `<p class="atlas-note">Since the last reading: ${plural(difference.added, 'new file')}, ${number(difference.removed)} gone, ${plural(difference.gained, 'new link')}, ${number(difference.lost)} gone. ${difference.touched.size ? action('changed', `Show ${plural(difference.touched.size, 'file')}`) : ''}</p>` : '';
    return `${changes}<div class="atlas-head"><span class="atlas-by">Alphanso</span><span class="muted">${story < 0 ? plural(stories.length, 'finding') : `${story + 1} of ${stories.length}`}</span></div>
      <h3>${escape(told.title)}</h3><p>${escape(told.note)}</p>${story < 0 ? '' : `<p>${escape(told.action)}</p>`}
      <div class="actions">${story < 0 ? action('story', 'Show me', { css: 'secondary', value: 0 }) : `${action('previous', 'Back', { css: 'secondary' })}${action('next', 'Next', { css: 'secondary' })}`}${action('tour', ticking?.kind === 'tour' ? 'Stop the tour' : 'Play all')}</div>
      <details><summary>All findings</summary>${stories.map((item, at) => `<button type="button" class="atlas-row" data-atlas="story" data-value="${at}"><span>${escape(item.title)}</span><small>${escape(node(item.id).path)}</small></button>`).join('')}${action('copy', 'Copy them')}</details>`;
  }

  function comparison(file) {
    if (other === undefined || other === file.id)
      return '';
    const partner = node(other);
    const common = graph.outs[file.id].filter(id => graph.outs[other].includes(id)).length;
    const forth = analysis.travel(file.id, graph.outs).path(other);
    const back = analysis.travel(other, graph.outs).path(file.id);
    const shortest = !forth.length ? back : !back.length || forth.length <= back.length ? forth : back;
    const pair = graph.pairs.find(({ a, b }) => a === file.id && b === other || a === other && b === file.id);
    const share = (item, count) => `${Math.round(count / Math.max(1, item.commits) * 100)}% of the commits of ${escape(item.name)}`;
    return `<h4>Beside ${escape(partner.name)}</h4><p>${number(common)} shared ${common === 1 ? 'dependency' : 'dependencies'}. ${pair ? `${pair.count} shared commits: ${share(file, pair.count)} and ${share(partner, pair.count)}.` : graph.history ? 'They did not change together often enough to count.' : ''}</p>
      ${shortest.length ? `<p class="muted">Shortest way between them</p>${route(shortest)}` : '<p>No link leads from one to the other.</p>'}<div class="actions">${action('swap', 'Swap')}${action('single', 'End the comparison')}</div>`;
  }

  function inspectPart(files) {
    if (chosenPair) {
      const links = graph.edges.filter(({ a, b }) => node(a).area === chosenPair[0] && node(b).area === chosenPair[1]);
      return `<h3>${chosenPair.map(escape).join(' → ')}</h3><p>${plural(links.length, 'link')}. The line is in the file on the left.</p>${action('uncell', 'Clear')}${rows(links.map(link => linkRow(link, false)))}`;
    }
    if (active === undefined)
      return `<h3>${escape(metrics[choices.metric])}</h3><p>${plural(files.length, 'file')}. Choose one to follow its links, and a second one with Shift to compare them.</p>${files.slice(0, 7).map(item => fileRow(item.id, number(item[choices.metric]))).join('')}${action('view', 'All of them', { value: 'files' })}`;
    const file = node(active);
    const up = analysis.travel(active, graph.ins);
    const uses = graph.edges.filter(({ a }) => a === active);
    const users = graph.edges.filter(({ b }) => b === active);
    const tests = up.order.slice(1).filter(id => node(id).test);
    const partners = graph.hidden.filter(({ a, b }) => a === active || b === active);
    const loop = file.cycle < 0 ? undefined : graph.outs[active].map(next => analysis.travel(next, graph.outs).path(active)).filter(steps => steps.length).sort((left, right) => left.length - right.length)[0];
    const figures = [['Used by', file.users], ['Uses', file.uses], ['Reached by', file.reach], ['Lines', file.lines], ...graph.history ? [['Commits', file.commits]] : [], ['Centrality', file.rank]];
    return `<div class="atlas-head"><h3>${escape(file.name)}</h3><span>${action('clear', 'Clear')}</span></div>${sourceButton(file.path, undefined, escape(file.path))}
      ${files.some(item => item.id === active) ? '' : '<p class="muted">The filter hides this file.</p>'}<dl class="atlas-figures">${figures.map(([label, value]) => `<div><dt>${label}</dt><dd>${number(value)}</dd></div>`).join('')}</dl>
      ${file.last ? `<p class="muted">Last changed ${day(file.last)}</p>` : ''}<div class="actions">${available('impact') ? action('view', 'Impact', { css: 'secondary', value: 'impact' }) : ''}${action('near', 'Neighbours', { css: 'secondary' })}${action('pin', pinned.has(active) ? 'Stop watching' : 'Watch', { css: 'secondary' })}</div>
      ${comparison(file)}${loop ? `<details open><summary>One loop in a group of ${graph.cycles[file.cycle].length}</summary>${route([active, ...loop])}${action('cycle', 'Show the group', { value: file.cycle })}</details>` : ''}
      ${group('Tests that reach it', tests.map(id => fileRow(id, up.distance.get(id) === 1 ? 'directly' : `in ${up.distance.get(id)} steps`, active)))}
      ${group('Changed together without a link', partners.map(({ a, b, count }) => `<button type="button" class="atlas-row" data-atlas="partner" data-value="${escape(a === active ? b : a)}"><span><b>${escape(node(a === active ? b : a).name)}</b> ${plural(count, 'commit')}</span></button>`))}
      ${group('Uses', uses.map(link => linkRow(link, true)))}${group('Used by', users.map(link => linkRow(link, false)))}`;
  }

  // ---------- Pictures ----------
  function tip(event, hit) {
    const box = part('tip');
    box.hidden = !hit;
    if (!hit)
      return;
    const file = hit.id === undefined ? undefined : node(hit.id);
    const agents = file ? [...new Set(shown.activity.filter(item => item.path === file.path).map(item => item.agent))] : [];
    box.textContent = hit.tip ?? `${file.path}\n${plural(file.users, 'user')} · ${number(file.uses)} used · ${number(file.reach)} reach it\n${plural(file.lines, 'line')}${graph.history ? ` · ${plural(file.commits, 'commit')}` : ''}${agents.length ? `\nEdited a moment ago by ${agents.join(' and ')}` : ''}`;
    box.style.left = `${Math.max(4, Math.min(innerWidth - box.offsetWidth - 8, event.clientX + 12))}px`;
    box.style.top = `${Math.max(4, Math.min(innerHeight - box.offsetHeight - 8, event.clientY + 16))}px`;
  }

  const runShades = ['#ffd166', '#4cd5fc', '#ff8fb1', '#8ce99a', '#c9a6ff', '#ffa76b'];
  const shades = new Map();
  /** The colour of a conversation, the same on every picture and card for as long as the page is open. */
  const runShade = id => {
    if (!shades.has(id))
      shades.set(id, runShades[shades.size % runShades.length]);
    return shades.get(id);
  };

  /** Draws where each agent has been and where it is now, over a picture that is already painted. */
  function drawRuns(context, places, now, hair) {
    const byPath = new Map(graph.nodes.map(item => [item.path, item.id]));
    for (const run of [...runs].reverse()) {
      const going = !run.ended;
      const trail = run.places.map(({ kind, path }) => ({ at: places.get(byPath.get(path)), kind, path })).filter(item => item.at).slice(-14);
      if (!trail.length)
        continue;
      const shade = runShade(run.id);
      context.save();
      context.strokeStyle = context.fillStyle = shade;
      context.lineWidth = .9 * hair;
      trail.forEach(({ at }, step) => {
        context.globalAlpha = (going ? .85 : .3) * (step + 2) / (trail.length + 1);
        context.beginPath();
        context.arc(at.x, at.y, 2.2 * hair, 0, Math.PI * 2);
        context.fill();
        const before = trail[step - 1]?.at;
        if (!before || before === at)
          return;
        context.beginPath();
        context.moveTo(before.x, before.y);
        context.quadraticCurveTo((before.x + at.x) / 2, (before.y + at.y) / 2 - Math.min(60, Math.hypot(at.x - before.x, at.y - before.y) * .2), at.x, at.y);
        context.stroke();
      });
      const { at, kind, path } = trail.at(-1);
      context.globalAlpha = going ? 1 : .45;
      context.lineWidth = 1.2 * hair;
      context.setLineDash(going ? [] : [3, 3]);
      context.beginPath();
      context.arc(at.x, at.y, Math.max(7, Math.min(at.r, 40)) + 4 + (going && !still.matches ? 2 * Math.sin(now / 260) : 0), 0, Math.PI * 2);
      context.stroke();
      if (going) {
        const words = `${run.agent} ${kindWords[kind] ?? 'works in'} ${path.slice(path.lastIndexOf('/') + 1)}`;
        context.font = `600 11px ${getComputedStyle(document.body).fontFamily}`;
        const wide = context.measureText(words).width + 12;
        const left = Math.max(2, at.x - wide / 2);
        const top = Math.max(2, at.y - Math.max(7, Math.min(at.r, 40)) - 28);
        context.fillRect(left, top, wide, 18);
        context.fillStyle = '#0b1524';
        context.textAlign = 'left';
        context.textBaseline = 'middle';
        context.fillText(words, left + 6, top + 9.5);
      }
      context.restore();
    }
  }
  const kindWords = { delete: 'deletes', edit: 'edits', execute: 'runs', read: 'reads', search: 'searches' };

  function pressed(event, hit, picture) {
    stop();
    story = -1;
    if (hit.frame !== undefined) {
      frame = hit.frame === frame ? -1 : hit.frame;
    } else if (hit.area) {
      clearFilters();
      filters.area = hit.area;
      open('heatmap');
    } else if (hit.pair) {
      [active, chosenPair, other] = [undefined, hit.pair, undefined];
    } else if (event.shiftKey && active !== undefined || picture === 'impact' && active !== undefined && hit.id !== active) {
      other = hit.id;
    } else
      choose(hit.id, hit.other);
    draw();
  }

  /** Puts one picture on the page with its zoom, its movement and what the pointer finds in it. */
  function mount(panel, picture, files, seq) {
    const space = spatial(picture);
    const limit = { bubbles: Number(choices.limit), city: 1200, files: space ? 800 : Infinity, heatmap: 1200, network: 80 }[picture] ?? Infinity;
    // A file where an agent is now is always among those that are drawn.
    const visited = files.length > limit ? runs.filter(run => !run.ended).flatMap(run => run.places.slice(-6)).map(({ path }) => graph.nodes.find(item => item.path === path)?.id) : [];
    const list = files.length > limit ? [...new Set([active, other, ...visited].filter(id => id !== undefined).map(node).filter(item => files.includes(item)).concat(files))].slice(0, limit) : files;
    panel.innerHTML = `<div class="atlas-caption"><b>${titles[picture]}</b><span class="muted" title="${space ? spatialViews[picture] : views[picture]}">${list.length < files.length ? `${number(list.length)} of ${plural(files.length, 'file')}. ` : ''}${space ? `${spatialViews[picture]} Drag to turn, Shift and drag to move.` : views[picture]}</span><span class="spacer"></span>
      ${opened(picture) ? `<div class="atlas-switch" role="group" aria-label="How to draw it">${[[true, '3D'], [false, asRows.includes(picture) ? 'Rows' : 'Flat']].map(([value, label]) =>
      `<button type="button" data-space="${value}" aria-pressed="${value === space}" title="${value ? 'Stands in space. Drag to turn it.' : asRows.includes(picture) ? 'One row for each' : 'Drawn flat'}">${label}</button>`).join('')}</div>` : ''}
      <button type="button" class="glyph" data-camera="out" aria-label="Zoom out" title="Zoom out">&minus;</button><button type="button" class="glyph wide" data-camera="fit">Fit</button><button type="button" class="glyph" data-camera="in" aria-label="Zoom in" title="Zoom in">+</button></div><div class="atlas-view"></div>`;
    const box = panel.lastElementChild;
    for (const button of panel.querySelectorAll('[data-space]'))
      button.addEventListener('click', () => {
        choices.space = { ...choices.space, [picture]: button.dataset.space === 'true' };
        keep(choices);
        draw();
        container.querySelector(`[data-space="${button.dataset.space}"]`)?.focus();
      });
    if (!graph.history && ['history', 'pairs'].includes(picture)) {
      box.innerHTML = '<p class="muted">This folder has no Git history, so this picture is empty.</p>';
      return;
    }
    if (!space && asRows.includes(picture)) {
      for (const camera of panel.querySelectorAll('[data-camera]'))
        camera.remove();
      box.innerHTML = picture === 'files' ? fileTable(files) : historyList();
      return;
    }
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    const ratio = Math.min(devicePixelRatio || 1, 2);
    const width = Math.max(230, box.clientWidth);
    const height = Math.max(160, box.clientHeight);
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `${titles[picture]}: ${space ? `${spatialViews[picture]} Arrow keys turn it, plus and minus zoom, Home starts again.` : views[picture]} The rows of the Files view hold the same files for the keyboard.`);
    if (space)
      canvas.tabIndex = 0;
    box.append(canvas);
    const layer = document.createElement('canvas');
    layer.width = canvas.width;
    layer.height = canvas.height;
    const pen = layer.getContext('2d');
    const edited = new Set(graph.nodes.filter(item => shown.edited.includes(item.path)).map(item => item.id));
    const layout = picture === 'bubbles' && list.length ? analysis.bubbles(list.map(item => ({ id: item.id, value: item[choices.metric] })), width, height) : [];
    const key = `${picture} ${space}`;
    const camera = cameras.get(key) ?? start();
    cameras.set(key, camera);
    const turns = space || picture === 'city';
    const tilted = tilt => Math.max(space ? .06 : .23, Math.min(1.52, tilt));
    let turning;
    const traces = [];
    let find;
    let press;
    let painted = { ...camera };
    let sharpen;

    function show() {
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);
      const grown = camera.scale / painted.scale;
      context.drawImage(layer, camera.x - painted.x * grown, camera.y - painted.y * grown, width * grown, height * grown);
      if (runs.length && find?.places.size) {
        context.save();
        context.translate(camera.x, camera.y);
        context.scale(camera.scale, camera.scale);
        drawRuns(context, find.places, performance.now(), 1 / camera.scale);
        context.restore();
      }
      // The picture moves at once and is drawn again in full detail when the movement ends.
      if (grown !== 1 || camera.x !== painted.x || camera.y !== painted.y) {
        sharpen ??= setTimeout(() => canvas.isConnected && paint(), 140);
      }
    }

    function paint() {
      traces.length = 0;
      clearTimeout(sharpen);
      sharpen = undefined;
      painted = { ...camera };
      pen.setTransform(1, 0, 0, 1, 0, 0);
      pen.clearRect(0, 0, layer.width, layer.height);
      pen.setTransform(ratio * camera.scale, 0, 0, ratio * camera.scale, ratio * camera.x, ratio * camera.y);
      find = plots.paint(pen, width, height, {
        active, activity: shown.activity, angle: camera.angle, chosenPair, colorBy: choices.color, edited, font: getComputedStyle(document.body).fontFamily, frame, graph, layout, light: light(), tones: page.tones?.(), list, metric: choices.metric, other, spatial: space, tilt: camera.tilt, view: picture, zoom: camera.scale,
        trace(from, to, color, bend) {
          if (traces.length < 90)
            traces.push({ bend, color, from, to });
        }
      });
      show();
    }

    function zoom(factor, x = width / 2, y = height / 2) {
      const scale = Math.max(1, Math.min(8, camera.scale * factor));
      Object.assign(camera, scale === 1 ? { scale, x: 0, y: 0 } : { scale, x: x - (x - camera.x) * scale / camera.scale, y: y - (y - camera.y) * scale / camera.scale });
      show();
    }
    /** Small dots run along the links of the chosen file, in the direction of the dependency. */
    function animate(now) {
      if (seq !== drawn || still.matches || !canvas.isConnected || !traces.length && !runs.some(run => !run.ended)) {
        animate.going = false;
        return;
      }
      if (!press && !document.hidden && now - (animate.last ?? 0) > 45) {
        animate.last = now;
        show();
        context.save();
        context.translate(camera.x, camera.y);
        context.scale(camera.scale, camera.scale);
        traces.forEach(({ bend, color, from, to }, at) => {
          const along = (now / 2300 + at * .178) % 1;
          const left = 1 - along;
          const point = axis => bend ? left * left * from[axis] + 2 * along * left * bend[axis] + along * along * to[axis] : from[axis] * left + to[axis] * along;
          context.globalAlpha = Math.sin(Math.PI * along);
          context.fillStyle = color;
          context.beginPath();
          context.arc(point(0), point(1), 1.6 / camera.scale, 0, 2 * Math.PI);
          context.fill();
        });
        context.restore();
      }
      requestAnimationFrame(animate);
    }
    const under = event => find((event.offsetX - camera.x) / camera.scale, (event.offsetY - camera.y) / camera.scale);

    paint();
    animate.going = true;
    requestAnimationFrame(animate);
    // An agent went on: the picture stays and only what is drawn over it changes.
    overlays.push({
      drawn: path => find.places.has(graph.nodes.find(item => item.path === path)?.id), listed: path => files.some(item => item.path === path), show(goal) {
        const at = goal && !press && find.places.get(graph.nodes.find(item => item.path === goal)?.id);
        if (at && camera.scale > 1)
          Object.assign(camera, { x: width / 2 - at.x * camera.scale, y: height / 2 - at.y * camera.scale });
        show();
        if (!animate.going) {
          animate.going = true;
          requestAnimationFrame(animate);
        }
      }
    });
    for (const button of panel.querySelectorAll('[data-camera]'))
      button.addEventListener('click', () => {
        if (button.dataset.camera !== 'fit')
          return zoom(button.dataset.camera === 'in' ? 1.33 : .75);
        Object.assign(camera, start());
        paint();
      });
    /** Turning draws the whole picture again, so it happens at most once for each frame of the screen. */
    function rotate(angle, tilt) {
      Object.assign(camera, { angle, tilt: tilted(tilt) });
      turning ??= requestAnimationFrame(() => {
        turning = undefined;
        if (canvas.isConnected)
          paint();
      });
    }
    if (space)
      canvas.addEventListener('keydown', event => {
        const moves = {
          '+': () => zoom(1.2), '-': () => zoom(.8), ArrowDown: () => rotate(camera.angle, camera.tilt - .12), ArrowLeft: () => rotate(camera.angle - .15, camera.tilt), ArrowRight: () => rotate(camera.angle + .15, camera.tilt),
          ArrowUp: () => rotate(camera.angle, camera.tilt + .12), Home: () => {
            Object.assign(camera, start());
            paint();
          }
        };
        if (event.altKey || event.ctrlKey || event.metaKey || !Object.hasOwn(moves, event.key))
          return;
        event.preventDefault();
        event.stopPropagation();
        moves[event.key]();
      });
    canvas.addEventListener('wheel', event => {
      event.preventDefault();
      zoom(event.deltaY > 0 ? .88 : 1.14, event.offsetX, event.offsetY);
    }, { passive: false });
    canvas.addEventListener('pointerdown', event => {
      press = { ...camera, left: event.clientX, moved: false, top: event.clientY };
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', event => {
      if (!press) {
        const hit = under(event);
        canvas.style.cursor = hit ? 'pointer' : 'grab';
        return tip(event, hit);
      }
      tip(event);
      const across = event.clientX - press.left;
      const down = event.clientY - press.top;
      press.moved ||= Math.abs(across) + Math.abs(down) > 4;
      if (!press.moved)
        return;
      if (turns && !event.shiftKey)
        return rotate(press.angle + across * .008, press.tilt + down * .005);
      Object.assign(camera, { x: press.x + across, y: press.y + down });
      show();
    });
    canvas.addEventListener('pointercancel', () => {
      press = undefined;
    });
    canvas.addEventListener('pointerleave', event => tip(event));
    canvas.addEventListener('pointerup', event => {
      const moved = press?.moved;
      press = undefined;
      const hit = moved ? undefined : under(event);
      if (hit)
        pressed(event, hit, picture);
    });
    canvas.addEventListener('dblclick', event => {
      const hit = under(event);
      if (hit?.id !== undefined)
        post({ type: 'source', path: node(hit.id).path });
    });
  }

  function fileTable(files) {
    const columns = [['users', 'Users'], ['uses', 'Uses'], ['reach', 'Reach'], ['lines', 'Lines'], ...graph.history ? [['commits', 'Commits']] : []];
    return `<table class="atlas-files"><thead><tr><th scope="col">File</th>${columns.map(([, label]) => `<th scope="col">${label}</th>`).join('')}</tr></thead><tbody>${files.slice(0, 1500).map(item =>
      `<tr${item.id === active ? ' class="chosen"' : ''}><td><button type="button" class="link" data-atlas="file" data-value="${escape(item.id)}">${escape(item.name)}</button><small>${escape(item.path)}</small></td>${columns.map(([key]) => `<td>${number(item[key])}</td>`).join('')}</tr>`).join('')}</tbody></table>
      ${files.length > 1500 ? `<p class="muted">${number(files.length - 1500)} more files. Search to narrow the list.</p>` : files.length ? '' : '<p class="muted">No file matches.</p>'}`;
  }

  const historyList = () => `<div class="atlas-commits">${graph.commits.map((commit, at) => ({ at, commit })).reverse().slice(0, 500).map(({ at, commit }) =>
    `<button type="button" class="atlas-row${at === frame ? ' chosen' : ''}" data-atlas="frame" data-value="${at}"><span>${day(commit.at)} · ${plural(commit.files.length, 'file')}</span><small>${commit.files.slice(0, 5).map(id => escape(node(id).name)).join(' · ')}</small></button>`).join('')}</div>`;

  function timePart() {
    const { commits } = graph;
    if (!commits.length || !available('history'))
      return '';
    const now = commits[frame];
    return `${action('play', ticking?.kind === 'play' ? 'Pause' : 'Play the history', { css: 'secondary' })}<input type="range" data-part="frame" min="-1" max="${commits.length - 1}" value="${frame}" aria-label="Commit">
      <span class="muted">${now ? `${day(now.at)} · ${plural(now.files.length, 'file')}` : plural(commits.length, 'commit')}</span>${frame < 0 ? '' : action('all-time', 'All')}`;
  }

  function legendPart() {
    if (choices.color === 'finding')
      return 'Rose: in a cycle. Gold: changes together with another file. Mint: linked. Grey: no link.';
    if (choices.color === 'role')
      return 'Gold: chosen. Mint: uses it. Blue: used by it.';
    const light = plots.palette;
    return graph.areas.slice(0, 8).map((area, at) => `<button type="button" class="atlas-area" data-atlas="area" data-value="${escape(area)}"><i class="area-${at}" data-color="${light[at]}"></i>${escape(area)}</button>`).join('') + (graph.areas.length > 8 ? `<span class="muted">and ${graph.areas.length - 8} more</span>` : '');
  }

  /** Another view took this place. An answer that arrives late is kept for the next time and never drawn over it. */
  let away = false;

  function draw() {
    if (away || !container?.isConnected)
      return;
    if (!container.querySelector('.atlas'))
      shell();
    const seq = ++drawn;
    const stage = part('stage');
    part('tip').hidden = true;
    if (!graph) {
      stage.innerHTML = `<p class="atlas-wait" role="status">${escape(problem || 'Reading the project for its pictures…')}</p>`;
      return;
    }
    const scopes = [['all', 'All files'], ['edited', 'Edited by agents now'], ...difference ? [['changed', 'Changed since the last reading']] : [], ['near', 'Neighbours'], ['tests', 'Tests'], ['cycles', 'In a cycle'], ...graph.history ? [['hidden', 'Changed together']] : [], ['isolated', 'Without a link'], ['pinned', 'Watched'],
    ...graph.cycles.slice(0, 20).map((group, at) => [`cycle${at}`, `Cycle ${at + 1}, ${group.length} files`])];
    part('area').innerHTML = options([['', 'All areas'], ...graph.areas.map(area => [area, area])], filters.area);
    part('scope').innerHTML = options(scopes, filters.scope);
    part('metric').innerHTML = options(Object.entries(metrics).filter(([key]) => graph.history || !plots.historyMetrics.includes(key)), choices.metric);
    part('color').value = choices.color;
    part('compare').innerHTML = options([['', 'Nothing'], ...Object.entries(titles).filter(([picture]) => available(picture))], beside());
    if (part('query').value !== filters.query)
      part('query').value = filters.query;
    const files = filtered();
    part('story').innerHTML = storyPart();
    part('inspect').innerHTML = inspectPart(files);
    part('watch').innerHTML = pinned.size ? `<h4>Watched</h4>${[...pinned].map(id => fileRow(id, `${number(node(id).reach)} reach it`)).join('')}${action('pinned', 'Show them')}` : '';
    part('coverage').textContent = `${plural(graph.nodes.length, 'file')} and ${plural(graph.edges.length, 'link')}.${graph.omitted ? ` ${number(graph.omitted)} files with the fewest links are left out.` : ''}${graph.partial ? ' Part of the project could not be read.' : ''} ${graph.history ? `${plural(graph.commits.length, 'commit')} read.` : 'No Git history.'}`;
    part('legend').innerHTML = legendPart();
    for (const mark of part('legend').querySelectorAll('i[data-color]'))
      mark.style.background = mark.dataset.color;
    part('time').innerHTML = timePart();
    part('frame')?.addEventListener('input', ({ target }) => {
      stop();
      frame = Number(target.value);
      story = -1;
      drawPictures(stage, filtered(), ++drawn);
      target.nextElementSibling.textContent = frame < 0 ? plural(graph.commits.length, 'commit') : `${day(graph.commits[frame].at)} · ${plural(graph.commits[frame].files.length, 'file')}`;
    });
    drawPictures(stage, files, seq);
    page.moved(Boolean(ticking));
  }

  /** The picture to compare. One that the plan does not have waits for a plan that does. */
  const beside = () => choices.compare && available(choices.compare) ? choices.compare : '';

  function drawPictures(stage, files, seq) {
    const pictures = [view, ...beside() && beside() !== view ? [beside()] : []];
    stage.classList.toggle('split', pictures.length > 1);
    overlays = [];
    stage.replaceChildren(...pictures.map(() => Object.assign(document.createElement('div'), { className: 'atlas-panel' })));
    pictures.forEach((picture, at) => {
      try {
        // The history keeps every commit in sight and marks the chosen one.
        mount(stage.children[at], picture, picture === 'history' ? filtered(-1) : files, seq);
      } catch {
        stage.children[at].innerHTML = '<p class="atlas-wait">This picture could not be drawn. The Files view shows the same facts.</p>';
      }
    });
  }

  let sizing;
  window.addEventListener('resize', () => {
    clearTimeout(sizing);
    sizing = setTimeout(draw, 120);
  });

  return {
    receive, runShade, titles,
    /**
     * Shows where the agents are now. A file that the picture left out is drawn again, at most once a second. The
     * picture moves along with the conversation that the developer follows.
     */
    follow(next, followed) {
      runs = next;
      if (!graph || !container?.querySelector('.atlas'))
        return;
      const goal = runs.find(run => run.id === followed && !run.ended)?.places.at(-1)?.path;
      if (goal && graph.nodes.some(item => item.path === goal) && (filters.area || filters.query || filters.scope !== 'all') && !filtered().some(item => item.path === goal)) {
        clearFilters();
        return draw();
      }
      const latest = runs.filter(run => !run.ended).map(run => run.places.at(-1)?.path).filter(Boolean);
      if (latest.some(path => overlays.some(item => item.listed(path) && !item.drawn(path))) && Date.now() - missed > 1000) {
        missed = Date.now();
        return draw();
      }
      for (const item of overlays)
        item.show(goal);
    },
    /** Draws a view for the project as it is indexed now, and asks for its facts when they are missing or older. */
    show(place, next) {
      const moved = container !== place || view !== next.view || !place.querySelector('.atlas');
      const before = JSON.stringify(shown);
      container = place;
      away = false;
      if (project !== next.project) {
        stop();
        [active, difference, graph, identity, problem, project, stories] = [undefined, undefined, undefined, undefined, '', next.project, []];
        pinned = new Set();
        cameras.clear();
        clearFilters();
        forget();
      }
      const other = view !== next.view;
      shown = { activity: next.activity, edited: next.activity.map(item => item.path), pictures: next.pictures, light: light() };
      if (moved && other)
        open(next.view);
      if (identity !== next.identity) {
        identity = next.identity;
        post({ type: 'atlas', project });
      }
      if (moved || before !== JSON.stringify(shown))
        draw();
    },
    reveal(path) {
      reveal(path);
      draw();
    },
    /** What this view shows, as a step that can be taken back. */
    place(at) {
      return graph && container && at === view ? { view, file: node(active)?.path, other: node(other)?.path, area: filters.area, query: filters.query, scope: filters.scope, pair: chosenPair } : undefined;
    },
    enter(next) {
      const find = path => path === undefined ? undefined : graph?.nodes.find(item => item.path === path)?.id;
      stop();
      [frame, story] = [-1, -1];
      [active, chosenPair, other, view] = [find(next.file), next.pair, find(next.other), next.view];
      Object.assign(filters, { area: next.area, query: next.query, scope: next.scope });
      if (container?.querySelector('.atlas'))
        draw();
    },
    /** Shows the files of a folder, or every file again. */
    folder(path) {
      stop();
      clearFilters();
      forget();
      active = undefined;
      if (path) {
        filters.query = `${path}/`;
        if (whole(view))
          open('files');
      } else if (view === 'impact')
        open('bubbles');
      draw();
    },
    hide() {
      away = true;
      stop();
    },
    redraw: draw
  };
};

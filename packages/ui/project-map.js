// The project pictures on a page of their own: the map of a public repository in the editor, and a map saved as a file.
// A saved map carries its facts with it, reaches no network and holds no source text.
(() => {
  'use strict';
  const data = document.getElementById('map-data');
  const vscode = data ? undefined : acquireVsCodeApi();
  const post = message => vscode?.postMessage(message);
  const escape = value => String(value).replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
  const part = id => document.getElementById(id);
  const app = part('map-app');
  let snapshot = data ? JSON.parse(data.textContent) : undefined;
  let choices = {};
  let view = 'city';
  let state = { name: '', reading: false };

  app.innerHTML = `<header class="map-bar">${data ? '<h1 id="map-name"></h1>' : `<h1>Map of a public repository</h1>
      <form id="map-form"><label for="map-repository">GitHub repository</label><input id="map-repository" type="text" maxlength="200" placeholder="owner/name" autocomplete="off" spellcheck="false">
      <button type="submit" id="map-read" class="primary">Show its map</button><button type="button" id="map-stop" hidden>Stop</button></form>`}
      <span class="muted" id="map-stamp"></span><span class="spacer"></span><button type="button" id="map-about" hidden>Wiki</button><button type="button" id="map-save" hidden>Save as a file…</button></header>
    <p id="map-message" role="status" aria-live="polite" hidden></p>
    <div id="map-place" hidden><nav class="crumbs" id="crumbs" aria-label="Where you are in the project"></nav><nav class="map-views" id="map-views" aria-label="Pictures"></nav></div>
    <main id="map-canvas"></main>
    <dialog id="map-dialog" aria-labelledby="map-dialog-title"><h2 id="map-dialog-title"></h2><pre id="map-text" tabindex="0"></pre><div class="map-actions"><button type="button" id="map-copy">Copy</button><button type="button" id="map-close" class="primary">Close</button></div></dialog>`;

  const copy = text => vscode ? post({ type: 'copy', text }) : void navigator.clipboard?.writeText(text).catch(() => undefined);

  function show(title, text) {
    part('map-dialog-title').textContent = title;
    part('map-text').textContent = text;
    part('map-dialog').showModal();
  }

  /** A file opens where it is published. A map of files that are nowhere else names the path instead. */
  function source({ line, path }) {
    if (!snapshot.home)
      return show('File', line ? `${path}:${line}` : path);
    if (vscode)
      return post({ type: 'source', line, path });
    if (typeof snapshot.home !== 'string' || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/blob\/[a-f0-9]{40}$/i.test(snapshot.home))
      return show('File', path);
    window.open(`${snapshot.home}/${path.split('/').map(encodeURIComponent).join('/')}${line ? `#L${line}` : ''}`, '_blank', 'noopener');
  }

  const atlas = window.moesisAtlas({
    escape, keep(next) {
      choices = { ...next };
    },
    light: () => document.body.classList.contains('vscode-light') || document.body.classList.contains('vscode-high-contrast-light') || Boolean(data) && matchMedia('(prefers-color-scheme: light)').matches,
    tones() {
      if (document.body.dataset.colors !== 'editor')
        return undefined;
      const style = getComputedStyle(document.body);
      const [ground, ink, muted] = ['--surface', '--text', '--muted'].map(name => style.getPropertyValue(name).trim());
      return { ground, ink, muted };
    },
    moved: passing => path.observe(passing), saved: () => choices,
    post(message) {
      if (message.type === 'atlas')
        queueMicrotask(() => atlas.receive({ atlas: snapshot.atlas, project: snapshot.name }));
      else if (message.type === 'source')
        source(message);
      else if (message.type === 'copy')
        copy(message.text);
    },
    viewed(next) {
      view = next;
      drawViews();
    }
  });
  const path = window.moesisPath({
    current: () => atlas.place(view), enter: place => atlas.enter(place), escape, go(place) {
      view = place.view;
      drawViews();
      atlas.enter(place);
    },
    keys: by => by < 0 ? 'Alt+Left' : 'Alt+Right', label: node => node, place: () => part('crumbs'), scopes: () => [{ label: 'Whole project', path: '' }], title: name => atlas.titles[name] ?? '', open: name => open(name)
  });

  /** Whether the plan for which the map was read has a picture. */
  const open = name => snapshot?.pictures?.[name] !== 'off';

  function drawViews() {
    const focused = document.activeElement?.closest('#map-views') && document.activeElement.dataset.view;
    part('map-views').innerHTML = Object.entries(atlas.titles).filter(([name]) => open(name)).map(([name, title]) => `<button type="button" data-view="${name}" aria-pressed="${name === view}">${escape(title)}</button>`).join('');
    if (focused)
      part('map-views').querySelector(`[data-view="${focused}"]`)?.focus();
  }

  function draw() {
    const message = state.error || (state.reading ? `Reading ${state.name} from GitHub…` : state.notice || (snapshot || data ? '' : 'Type the name of a public repository. It is read without an account, and nothing of it is kept or run.'));
    part('map-message').textContent = message;
    part('map-message').hidden = !message;
    part('map-message').classList.toggle('bad', Boolean(state.error));
    if (!data) {
      part('map-stop').hidden = !state.reading;
      part('map-read').disabled = state.reading || !part('map-repository').value.trim();
      part('map-save').hidden = !snapshot || state.reading;
    }
    part('map-place').hidden = part('map-canvas').hidden = !snapshot;
    part('map-about').hidden = !snapshot?.about;
    part('map-stamp').textContent = snapshot?.stamp ?? '';
    if (!snapshot)
      return;
    if (data) {
      document.title = `${snapshot.name} · Moesis`;
      part('map-name').textContent = snapshot.name;
    }
    if (!open(view))
      view = ['city', 'files', ...Object.keys(atlas.titles)].find(open) ?? view;
    part('map-place').hidden = part('map-canvas').hidden = !open(view);
    if (!open(view))
      return;
    drawViews();
    atlas.show(part('map-canvas'), { activity: [], pictures: snapshot.pictures, identity: snapshot.atlas.identity, project: snapshot.name, view });
  }

  part('map-views').addEventListener('click', ({ target }) => {
    const next = target.closest('[data-view]')?.dataset.view;
    if (!next || next === view)
      return;
    view = next;
    draw();
  });
  part('crumbs').addEventListener('click', ({ target }) => {
    const { action, by, path: folder } = target.closest('[data-action]')?.dataset ?? {};
    if (action === 'travel')
      path.travel(Number(by));
    else if (action === 'crumb')
      atlas.folder(folder);
  });
  window.addEventListener('keydown', event => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!event.altKey || !by || !snapshot || event.target.matches?.('input, textarea'))
      return;
    event.preventDefault();
    path.travel(by);
  });
  part('map-about').addEventListener('click', () => show(`Wiki of ${snapshot.name}`, snapshot.about));
  part('map-close').addEventListener('click', () => part('map-dialog').close());
  part('map-copy').addEventListener('click', () => copy(part('map-text').textContent));
  if (!data) {
    part('map-repository').addEventListener('input', draw);
    part('map-form').addEventListener('submit', event => {
      event.preventDefault();
      const name = part('map-repository').value.trim();
      if (!state.reading && name)
        post({ type: 'read', name });
    });
    part('map-stop').addEventListener('click', () => post({ type: 'stop' }));
    part('map-save').addEventListener('click', () => post({ type: 'save' }));
    window.addEventListener('message', ({ data: message }) => {
      if (message?.type !== 'map')
        return;
      state = message.state;
      if (message.snapshot && !Object.keys(atlas.titles).some(name => message.snapshot.pictures?.[name] !== 'off'))
        state = { ...state, error: 'Your plan has no picture of a project, or the account service did not confirm which it has.' };
      if (message.snapshot) {
        if (snapshot?.name !== message.snapshot.name)
          path.reset();
        snapshot = message.snapshot;
      }
      draw();
    });
    post({ type: 'ready' });
  }
  draw();
})();

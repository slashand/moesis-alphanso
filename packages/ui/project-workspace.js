// Moesis project page. The conversation with the developer's own agent stands on the left with its composer, the project
// map on the right. It draws what the host supplies; every effect is a typed message that the host validates.
(() => {
  'use strict';
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const logo = app.dataset.logo;
  // The same page draws the map alone when it is detached into a second tab.
  const mapOnly = app.dataset.pane === 'map';
  document.body.classList.toggle('map-only', mapOnly);
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const icons = window.moesisIcons;
  const narrow = matchMedia('(max-width: 860px)');
  let saved = Object.assign({ drafts: {}, part: 'conversation', view: 'map' }, vscode.getState() || {});
  let model;
  let selection;
  let approving;
  let forgetting;
  let transform;
  let layoutKey = '';
  let positions = new Map();
  let shellBuilt = false;
  /** A request for the composer that arrived before a new page had one. */
  let entering;
  let clearing;
  let voiceShown = 'idle';
  let voiceTimer;
  let voiceHeard = false;
  let voiceDraft;
  let composing = false;
  let resizing;
  let shownDraft;
  /** The last request of the host to bring an answer or a file into view, so each is followed once. */
  let revealed;
  let targeted;
  let announced = '';
  /** The conversation that the map follows, and when the map last moved along with it. */
  let followed;
  let moved = { at: 0, path: '' };
  let pressing = false;
  /** What was typed for a requirement and not added yet. */
  let criterion = { check: '', text: '' };
  /** Whether the menu of the plan is open, and the choice that is on its way to the service. */
  let planOpen = false;
  let switching;
  /** The handoff that the developer took off a message, by objective and agent. */
  let withoutHandoff = '';
  /** Whether the composer explains what Alphanso sends along. */
  let agentsOpen = false;
  let contextOpen = false;
  /** Sections the developer opened or closed, by objective. Others follow what the page suggests. */
  const toggled = new Map();

  let optimistic;
  const post = message => {
    if (message.type === 'submit') {
      const panel = document.getElementById('messages');
      const item = document.createElement('section');
      item.className = 'message';
      item.dataset.k = 'pending-' + message.requestId;
      item.innerHTML = '<div class="asked"><div class="run-head"><strong>You</strong></div><p></p></div>';
      item.querySelector('p').textContent = message.text;
      optimistic = { item, request: message, before: model.session?.investigations.at(-1)?.id };
      following(() => panel.append(item));
    }
    vscode.postMessage(message);
  };
  const persist = () => vscode.setState(saved);
  // Hash after typing settles. A late hash cannot replace the fingerprint of a newer draft.
  let draftTimer, draftRevision = 0, lastActivity = -Infinity;
  function checkpoint(project, session, text) {
    clearTimeout(draftTimer);
    const revision = ++draftRevision;
    if (!project || !globalThis.crypto?.subtle) return;
    // A continuous edit can postpone the debounced checkpoint indefinitely.
    if (performance.now() - lastActivity >= 1000) {
      lastActivity = performance.now();
      post({ type: 'draftActivity', project, session });
    }
    draftTimer = setTimeout(async () => {
      try {
        const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        if (revision === draftRevision && model?.project?.identity === project &&
            (session === undefined || model.session?.id === session))
          post({ type: 'draftCheckpoint', project, session,
            ref: Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('') });
      } catch { /* VS Code still owns the saved draft. */ }
    }, 500);
  }
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const plural = (value, word) => `${Number(value).toLocaleString('en-US')} ${word}${value === 1 ? '' : 's'}`;
  const time = utc => {
    const date = new Date(utc);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });
  };
  const short = hash => escape(String(hash || '').slice(0, 12));
  function element(tag, attributes = {}, parent) {
    const node = document.createElementNS(svgNamespace, tag);
    for (const [key, value] of Object.entries(attributes))
      node.setAttribute(key, String(value));
    if (parent)
      parent.appendChild(node);
    return node;
  }

  const source = (path, line, label, project) => `<button type="button" class="link" data-action="source" data-path="${escape(path)}"${line ? ` data-line="${Number(line)}"` : ''}${project ? ` data-project="${escape(project)}"` : ''}>${escape(label ?? (line ? `${path}:${line}` : path))}</button>`;
  const turn = window.moesisTurn({ escape, plural, source, time });
  const results = window.moesisResults({ approving: () => approving, elsewhere: () => elsewhere(), escape, model: () => model, plural, short, source, time, toolbar: turn.toolbar });
  const path = window.moesisPath({
    current: whereabouts, escape, go: travelTo, label: id => model.view?.nodes.find(node => node.id === id)?.label ?? id.split('/').at(-1),
    keys: by => document.body.dataset.platform === 'mac' ? by < 0 ? '⌃-' : '⌃⇧-' : `Alt+${by < 0 ? 'Left' : 'Right'}`,
    place: () => document.getElementById('crumbs'), scopes: () => (model.view?.breadcrumbs ?? [{ label: 'Whole project', scope: '' }]).map(({ label, scope }) => ({ label, path: scope })), title: view => titles[view] ?? 'Map', open: view => has(view),
    enter({ node, view }) {
      if (view !== 'map' && view !== 'list')
        return;
      const id = node && model.view.nodes.some(item => item.id === node) ? node : undefined;
      if (id === (selection?.type === 'node' ? selection.id : undefined))
        return;
      selection = id && { type: 'node', id };
      renderCanvas();
    }
  });
  const atlas = window.moesisAtlas({
    moved: passing => path.observe(passing),
    escape, light: () => lightTheme(), tones: () => tones(), post, saved: () => saved.atlas,
    keep(choices) {
      saved.atlas = { ...choices };
      persist();
    },
    viewed(view) {
      if (saved.view === view)
        return;
      saved.view = view;
      persist();
      renderViews();
    }
  });

  const watch = window.moesisLive({
    area(name) {
      leaveWatch();
      focusPath(name);
    },
    duration: turn.duration, escape, plural, post, shade: id => atlas.runShade(id), tick: () => tick(), work: turn.work
  });
  const watched = view => view in watch.titles;
  /** Views that the atlas draws. The others are drawn here or by the Live view. */
  const pictured = view => view !== 'map' && view !== 'list' && !watched(view);

  /** Where the page is now, as a step of the path. Nothing while its view is still being read. */
  function whereabouts() {
    const { view } = saved;
    if (pictured(view))
      return atlas.place(view);
    if (watched(view))
      return { view };
    return model?.view && { view, scope: model.view.scope, ...(selection?.type === 'node' && selection.id !== model.view.scope ? { node: selection.id } : {}) };
  }

  /** Brings an earlier or later step back. A folder of the map is asked from the host, which answers with its view. */
  function travelTo(place) {
    saved.view = place.view;
    persist();
    if (pictured(place.view))
      atlas.enter(place);
    else if (!watched(place.view) && model.view?.scope !== place.scope) {
      selection = undefined;
      post({ type: 'scope', scope: place.scope });
    }
    renderViews();
    renderCanvas();
  }

  /** Opens a step of the path that is shown: a folder of the map, or the files of a folder in the pictures. */
  /** A folder or file that is asked for from the Live view is shown on the map, which is where it can be seen. */
  function leaveWatch() {
    if (!watched(saved.view))
      return;
    saved.view = views().map(([view]) => view).find(view => !watched(view)) ?? saved.view;
    persist();
    renderViews();
  }

  function openCrumb(folder) {
    leaveWatch();
    if (pictured(saved.view))
      return atlas.folder(folder);
    selection = undefined;
    if (model.view?.scope === folder)
      renderCanvas();
    else
      post({ type: 'scope', scope: folder });
  }
  // Drawn in the manner of the VS Code icons, at their size, so a panel action needs no words.
  const glyphs = {
    dock: 'M8 2.5H3.500a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V8M13.500 2.500 7.500 8.500M7.500 4.500v4h4',
    popOut: 'M6.500 2.500h-3a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-3M9.500 2.500h4v4M13.500 2.500 7.500 8.500'
  };
  const paneButton = detached => {
    const label = detached ? 'Open the map in its own tab' : 'Bring the map back to the conversation';
    return `<button type="button" class="glyph" data-action="pane" data-detached="${detached}" aria-label="${label}" title="${label}"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="${glyphs[detached ? 'popOut' : 'dock']}"/></svg></button>`;
  };
  const ask = window.moesisComposer({
    attached: () => document.getElementById('attached-file'),
    changed: saveDraft,
    control: kind => ask.open(document.getElementById(`${kind}-chip`), kind),
    costs: () => model?.costs,
    // Who gets what is sent now. The host compares it with its own choice before anything leaves.
    destination: () => model?.project && {
      project: model.project.identity, session: model.session?.id ?? '', profile: model.composer?.profileId, agent: model.composer?.agentId,
      label: model.composer?.profileLabel, local: Boolean(model.composer?.local)
    },
    extras: () => [['brief-chip', 'Automatic context and project tools'], ['agents-chip', 'Active agents']].flatMap(([id, label]) => {
      const button = document.getElementById(id);
      return button && !button.hidden ? [{ group: 'Agent', label, run: () => button.click() }] : [];
    }),
    field: () => document.getElementById('objective'),
    places: () => ({ chips: document.getElementById('composer-files'), issues: document.getElementById('composer-issues') }),
    post,
    project: () => model?.project?.identity,
    terminal: () => post({ type: 'agentTerminal' }),
    update: renderFeedback
  });

  // ---------- Shell ----------
  function buildShell() {
    // Only the status line below is read out. The answer arrives in pieces, and reading each aloud would drown it.
    app.removeAttribute('aria-live');
    app.innerHTML = `<div class="top-progress" id="top-progress" role="progressbar" aria-label="Loading" hidden></div><div class="workspace">
      <header class="bar"><div class="titles">${logo ? `<img src="${escape(logo)}" alt="">` : ''}<h1 id="title">Moesis</h1></div><div class="tools" id="tools"></div></header>
      <div class="work-place" id="work-place"></div>
      <div class="stage" id="stage">
        <section class="talk" id="talk" aria-label="Conversation">
          <div class="talk-head"><button type="button" class="go-home" id="go-home" data-action="home" title="Back to your objectives in this project" hidden>${icons.svg('chevron', 14)}Objectives</button><h2 id="objective-title"><button type="button" class="rung" data-action="banner-top"></button><span class="rung-count muted" aria-hidden="true"></span></h2><div id="handoff"></div>
            <div class="tabs" id="tabs" role="tablist" aria-label="Objective">
              <button type="button" role="tab" id="tab-conversation" data-action="tab" data-tab="conversation" aria-controls="conversation">Conversation</button>
              <button type="button" role="tab" id="tab-evidence" data-action="tab" data-tab="evidence" aria-controls="evidence">Evidence<span class="count" id="open-points" hidden></span></button></div></div>
          <div class="notices" id="notices"></div>
          <div class="scroller" id="conversation" role="tabpanel" aria-labelledby="tab-conversation" tabindex="0"><div class="latest-anchor"><button id="jump-latest" class="secondary" type="button" data-action="jump-latest" hidden>Latest ↓</button></div><div id="messages"></div><div id="live"></div></div>
          <div class="scroller" id="evidence" role="tabpanel" aria-labelledby="tab-evidence" tabindex="0" hidden></div>
          <div id="context-meter"></div>
          <p class="hidden-status" id="announce" role="status"></p>
          <footer class="composer"><div id="request"></div><details id="on-deck" hidden><summary>On deck</summary><div id="deck-list"></div></details><p id="deck-notice" role="status" hidden></p><form id="composer" aria-label="Message to your agent">
            <div class="composer-issues" id="composer-issues" hidden></div>
            <div class="composer-extras"><div class="composer-attached" id="handoff-chip" hidden></div><div class="composer-attached" id="attached-file" hidden></div><div class="composer-files" id="composer-files" hidden></div></div>
            <div class="composer-input"><textarea id="objective" rows="1" maxlength="20000" aria-label="Message" aria-describedby="feedback"></textarea>
              <button id="follow-up" type="button" hidden></button>
              <div class="voice"><span class="meter" id="meter" aria-hidden="true" hidden><i></i><i></i><i></i></span>
              <button type="button" class="icon mic" id="mic" data-action="voice" aria-pressed="false" aria-label="Voice input"><svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M12 15a3.5 3.5 0 0 0 3.5-3.5v-5a3.5 3.5 0 0 0-7 0v5A3.5 3.5 0 0 0 12 15zm6-3.5a6 6 0 0 1-12 0H4.5a7.5 7.5 0 0 0 6.75 7.46V21.5h1.5v-2.54A7.5 7.5 0 0 0 19.500 11.5z"/></svg></button></div></div>
            <div class="voice-hint" id="voice-hint" role="status" hidden></div>
            <div class="composer-bar">
              <button type="button" class="icon" id="context-button" data-action="menu" data-kind="actions" aria-label="Attach or mention a file" title="Attach or mention a file" aria-haspopup="menu" aria-expanded="false">+</button>
              <button type="button" class="icon slash" id="commands-button" data-action="menu" data-kind="commands" aria-label="All commands" title="All commands" aria-haspopup="dialog" aria-expanded="false">/</button>
              <button type="button" class="chip" id="profile-chip" data-action="menu" data-kind="profile" aria-haspopup="dialog" aria-expanded="false"></button>
              <button type="button" class="chip" id="permission-chip" data-action="menu" data-kind="permission" aria-haspopup="dialog" aria-expanded="false"></button>
              <button type="button" class="icon context-chip" id="brief-chip" data-action="context" aria-haspopup="dialog" aria-expanded="false" aria-controls="context-info" hidden>
                <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
                  <path d="m2 6 8-4 8 4-8 4zM2 10l8 4 8-4M2 14l8 4 8-4"/>
                  <path class="context-off" d="M2 2l16 16"/>
                </svg>
              </button>
              <section class="context-info" id="context-info" role="dialog" aria-labelledby="context-title" hidden>
                <div class="head"><strong id="context-title"></strong><button type="button" class="glyph" data-action="context" aria-label="Close project context" title="Close">${icons.svg('close', 14)}</button></div>
                <p id="context-preview" hidden></p>
                <p>When you send a message, Alphanso can include relevant files and line numbers, recent changes and suggested checks for your agent. It prepares the summary locally. This setting applies across projects.</p>
                <p>It can also list dependencies, related tests, files that change together and past check times. The limit is 5,000 bytes. You can see the summary in the conversation.</p>
                <p>Off omits the automatic brief. Your agent can still request project tools such as project_brief when its permissions allow them. Manual attachments and handoffs are separate.</p>
                <button type="button" class="primary" data-action="brief" aria-describedby="context-help"></button>
                <p class="muted" id="context-help">Changing this setting won’t send your message.</p>
                <button type="button" class="secondary" data-action="palette" data-id="contextGuide">Context in requests</button>
              </section>
              <button type="button" class="icon agents-chip" id="agents-chip" data-action="agents" aria-label="Agents" title="Agents" aria-haspopup="dialog" aria-expanded="false" aria-controls="agent-info" hidden>
                <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><circle cx="6" cy="6" r="3"/><path d="M1 16a5 5 0 0 1 10 0M12 3a3 3 0 0 1 0 6m1 2a5 5 0 0 1 5 5"/></svg><span>Agents</span>
              </button>
              <section class="context-info" id="agent-info" role="dialog" aria-labelledby="agents-title" hidden>
                <div class="head"><strong id="agents-title">Agents</strong><button type="button" class="glyph" data-action="agents" aria-label="Close agents">${icons.svg('close', 14)}</button></div>
                <div id="run-list"></div>
              </section>
              <span class="spacer"></span>
              <button class="primary" type="submit" id="send" aria-label="Send message" title="Send message (Enter)" aria-busy="false"><svg class="up" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 16V4M4.5 9.5 10 4l5.5 5.5"/></svg><svg class="wheel" viewBox="0 0 20 20" aria-hidden="true"><path d="M17 10a7 7 0 1 1-7-7"/></svg></button>
            </div>
            <div class="feedback" id="feedback" role="status" hidden></div>
          </form></footer>
        </section>
        <div class="divider" id="divider" role="separator" tabindex="0" aria-orientation="vertical" aria-controls="map" aria-label="Width of the map"></div>
        <section class="map" id="map" aria-label="Project map"><div class="map-head"><nav class="crumbs" id="crumbs" aria-label="Where you are in the project"></nav><div class="map-tools" id="map-tools"></div></div>
          <div class="views" id="views" role="group" aria-label="View of the project"></div><div class="activity" id="activity"></div><div class="canvas" id="canvas"></div></section>
      </div>
      <section class="storage-page" id="storage" aria-label="Storage and activity" hidden></section></div>`;
    const field = document.getElementById('objective');
    if (typeof measureUsable === 'function' && field && !field.dataset.measured) {
      field.dataset.measured = 'true';
      measureUsable(event => performance.mark(event.view, { detail: event }), 'composer.project', 'first',
        () => field.isConnected, () => !field.disabled && !field.readOnly && field.getClientRects().length > 0);
    }
    document.getElementById('follow-up').addEventListener('click', acceptSuggestion);
    field.addEventListener('compositionstart', () => {
      composing = true;
      dismissSuggestion();
    });
    field.addEventListener('compositionend', () => {
      composing = false;
      grow();
    });
    field.addEventListener('input', () => {
      if (field.value)
        dismissSuggestion();
      saveDraft();
      ask.typed();
    });
    field.addEventListener('keydown', event => {
      if (event.key === 'Enter' && event.repeat)
        return event.preventDefault();
      if (event.isComposing || composing || event.keyCode === 229 || ask.key(event))
        return;
      if (!event.defaultPrevented && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey &&
        !ask.menuOpen && !contextOpen && !agentsOpen && suggestion() &&
        (event.key === 'Escape' || (event.key === 'Tab' && tabAccepts()))) {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Escape')
          dismissSuggestion();
        else
          acceptSuggestion();
        return;
      }
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        document.getElementById('composer').requestSubmit();
      }
    });
    app.addEventListener('submit', event => {
      event.preventDefault();
      if (event.target.dataset.form === 'criterion')
        return addCriterion();
      if (ask.busy || composing || staging)
        return;
      if (working()) {
        // What waits on deck is kept on this computer. Files go along only with a message that is sent now.
        if (ask.files)
          return ask.error('Files cannot wait with a staged message. Send them when your agent is free, or remove them.');
        return stageDraft();
      }
      if (!model?.project || !model.trusted || model.busy || elsewhere() || !document.getElementById('objective').value.trim())
        return;
      ask.close();
      ask.send({ session: model.session?.id, revision: model.session?.revision, handoff: Boolean(handoffFrom()) });
    });
    const stage = document.getElementById('stage');
    new ResizeObserver(([entry]) => {
      stage.classList.toggle('compact-stage', entry.contentRect.width < narrowestTalk + narrowestMap + 1);
      drawDivider();
    }).observe(stage);
    const conversation = document.getElementById('conversation');
    let atBottom = true;
    let bannerFrame;
    conversation.addEventListener('scroll', () => {
      if (conversation.clientHeight) {
        atBottom = conversation.scrollHeight - conversation.clientHeight - conversation.scrollTop < 3;
        document.getElementById('jump-latest').hidden = atBottom;
      }
      bannerFrame ??= requestAnimationFrame(() => {
        bannerFrame = undefined;
        drawBanner();
      });
    }, { passive: true });
    new ResizeObserver(() => {
      if (atBottom && conversation.clientHeight)
        conversation.scrollTop = conversation.scrollHeight;
      foldable();
    }).observe(conversation);
    // An answer can grow while the page is on its way to the end. The way goes on until the reader takes over.
    conversation.addEventListener('scrollend', () => {
      if (returning && !atBottom)
        toLatest();
      else
        returning = false;
    });
    for (const kind of ['wheel', 'pointerdown', 'keydown'])
      conversation.addEventListener(kind, () => {
        returning = false;
      }, { passive: true });
    let fieldWidth;
    new ResizeObserver(([entry]) => {
      if (entry.contentRect.width !== fieldWidth) {
        fieldWidth = entry.contentRect.width;
        grow();
      }
      placeContext();
    }).observe(field);
    const outsideContext = event => {
      if (agentsOpen && !event.target.closest('#agents-chip, #agent-info'))
        showAgents(false, false);
      if (contextOpen && !event.target.closest('#context-state, #brief-chip, #context-info'))
        showContext(false, false);
    };
    document.addEventListener('focusin', outsideContext);
    document.addEventListener('pointerdown', outsideContext, true);
    document.addEventListener('keydown', event => {
      if ((contextOpen || agentsOpen) && event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (agentsOpen) showAgents(false);
        else showContext(false);
      }
    }, true);
    // Moving the map sash changes the line breaks without resizing the webview.
    let previousWidth;
    new ResizeObserver(([entry]) => {
      if (entry.contentRect.width !== previousWidth) {
        previousWidth = entry.contentRect.width;
        grow();
        ask.place();
      }
      placeContext();
    }).observe(document.getElementById('composer'));
    document.addEventListener('pointerdown', event => {
      if (planOpen && !event.target.closest('.plan-place'))
        openPlan(false);
      if (colorsOpen && !event.target.closest('.plan-place'))
        openColors(false);
    });
    document.getElementById('tools').addEventListener('keydown', event => {
      const menu = event.target.closest('.plan-place')?.querySelector('.plan-menu');
      if (!menu || !['ArrowDown', 'ArrowUp', 'Escape'].includes(event.key))
        return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape')
        return menu.id === 'colors-menu' ? openColors(false, true) : openPlan(false, true);
      const items = [...menu.querySelectorAll('button:not([hidden]), input')];
      items[(items.indexOf(document.activeElement) + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    });
    app.addEventListener('input', event => {
      const question = event.target.closest('[data-question]');
      if (question) {
        const form = question.closest('.request');
        const send = form.querySelector('[data-answers]');
        if (!send)
          return;
        if (event.target.matches('.reply-text')) {
          if (event.target.value.trim())
            question.querySelectorAll('input:checked').forEach(option => { option.checked = false; });
        } else {
          const other = question.querySelector('.reply-text');
          if (other)
            other.value = '';
        }
        send.disabled = !replyFrom(send, form);
        questionPage(form, Number(form.dataset.page));
        return;
      }
      if (event.target.id === 'plan-find')
        return findMember();
      if (event.target.id !== 'criterion-text')
        return;
      criterion.text = event.target.value;
      event.target.form.querySelector('[type="submit"]').disabled = !criterion.text.trim();
    });
    app.addEventListener('click', onClick);
    app.addEventListener('click', event => {
      const section = event.target.closest('summary')?.parentElement;
      if (section?.dataset.key && model.session)
        toggled.set(`${model.session.id} ${section.dataset.key}`, !section.open);
    });
    document.getElementById('tabs').addEventListener('keydown', event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')
        return;
      event.preventDefault();
      chooseTab(saved.part === 'evidence' ? 'conversation' : 'evidence');
      document.getElementById(`tab-${saved.part}`).focus();
    });
    document.addEventListener('selectionchange', () => {
      // The answer that is on its way waits while some of it is being selected.
      if (model?.session && !selecting())
        renderLive();
    });
    // The side buttons of a mouse go back and forward here too.
    app.addEventListener('mouseup', event => {
      if ((event.button === 3 || event.button === 4) && mapHere() && event.target.closest('#map')) {
        event.preventDefault();
        path.travel(event.button === 3 ? -1 : 1);
      }
    });
    bindDivider();
    app.addEventListener('change', event => {
      if (event.target.id === 'project-select')
        post({ type: 'project', identity: event.target.value });
      else if (event.target.id === 'criterion-check')
        criterion.check = event.target.value;
    });
    setInterval(() => {
      tick();
    }, 1000);
    // A press that began in the running answer ends on the same button, so nothing is drawn under it meanwhile.
    const live = document.getElementById('live');
    live.addEventListener('pointerdown', () => {
      pressing = true;
    });
    for (const name of ['pointerup', 'pointercancel', 'blur'])
      window.addEventListener(name, () => {
        if (pressing)
          setTimeout(() => {
            pressing = false;
            if (model?.session)
              renderLive();
          });
      });
    shellBuilt = true;
  }

  function addCriterion() {
    const text = criterion.text.trim();
    if (!text)
      return;
    post({ type: 'criterion', project: model.project.identity, session: model.session.id, text, check: criterion.check || undefined });
    criterion = { check: '', text: '' };
  }

  /** Places text in the composer for the developer to edit and send. A draft that is already there stays above it. */
  function suggest(text) {
    const field = document.getElementById('objective');
    const draft = field.value.trim();
    field.value = draft && draft !== text ? `${draft}\n\n${text}` : text;
    saveDraft();
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }

  /** Moves to the composer, with a draft to finish or the list of agents when the request names one. */
  function enterComposer({ choose, draft }) {
    if (draft)
      suggest(draft);
    document.getElementById('objective')?.focus();
    if (choose)
      ask.open(document.getElementById('profile-chip'), 'profile');
  }

  /** The developer's reply to a question of the agent, from the choice pressed or from the fields. */
  // Page the existing controls so selected options, custom answers and focus survive navigation.
  let staging;
  const deckStates = { held: 'Staged · local', local: 'Answered locally by Alphanso', waiting: 'Waiting for an input window', after: 'After successful completion · may use credits', handed: 'Injecting · acceptance unconfirmed', confirmed: 'Acknowledged', executing: 'Executing', completed: 'Completed', rejected: 'Rejected before dispatch', unknown: 'Delivery unknown · check before retrying' };
  function deckNotice(text) {
    const node = document.getElementById('deck-notice');
    node.hidden = !text;
    node.textContent = text;
  }

  function changeDraft(action, id, revision, text, automatic) {
    const turn = model.session.turn.live?.recordId ?? '';
    post({ type: 'deck', session: model.session.id, project: model.project.identity, turn, action, id, revision, text, automatic });
  }

  function stageDraft() {
    const field = document.getElementById('objective');
    if (!field.value.trim() || !model.session?.turn.live?.recordId || staging || !model.trusted || elsewhere())
      return;
    if (!document.getElementById('attached-file').hidden || ask.files)
      return deckNotice('Only text can be staged. Remove the attachment first.');
    staging = { id: crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'), revision: ask.revision, text: field.value, session: model.session.id };
    changeDraft('stage', staging.id, 0, field.value);
    renderFeedback();
  }

  function drawDeck(live) {
    const deck = document.getElementById('on-deck');
    const items = model.session?.turn?.deck ?? [];
    const current = live?.recordId;
    deck.hidden = !items.length;
    const assisting = current && live.assisting;
    deck.querySelector('summary').textContent = 'On deck · ' + items.length + (current ? assisting ? ' · Alphanso checks locally' : ' · Stage keeps text here' : '');
    const list = document.getElementById('deck-list');
    const waiting = document.querySelector('#request [data-question]:not([hidden]) input.reply-text[type=text]');
    const signature = JSON.stringify([items, current, Boolean(waiting), live?.inputWindow, live?.agent, assisting]);
    if (signature === list.signature)
      return;
    list.signature = signature;
    const route = live?.inputWindow === 'pull' ? live.agent + ' must request input between tools. If it doesn’t, the message stays here.' : live?.inputWindow === 'direct' ? 'Inject before the next request to ' + live.agent + '.' : 'Mid-turn input unavailable. Text stays here.';
    const checkboxFocused = document.activeElement?.matches('#deck-list [data-action=automatic]');
    const evidence = (text, label) => {
      const lines = text.split('\n');
      const revision = /^(?:Partial saved index|Saved project files) · [\da-f]{10}$/.test(lines.at(-1)) ? lines.pop() : '';
      return `<p class="deck-advice" role="status">${label ? '<strong>Alphanso</strong> · ' : ''}${escape(lines.join('\n'))}${revision ? '<small>' + escape(revision) + '</small>' : ''}</p>`;
    };
    // One card for each staged message: what it is, its text, and under it what can be done with it now.
    const action = (name, label, title, primary) => `<button type="button" class="${primary ? 'primary' : 'secondary'}" data-action="deck" data-task="${name}"${title ? ` title="${escape(title)}"` : ''}>${label}</button>`;
    list.innerHTML = items.map((item, at) => {
      const editable = ['held','waiting','after','rejected'].includes(item.state);
      const lane = { held: 0, waiting: 0, after: 0, rejected: 0, handed: 1, unknown: 1, confirmed: 2, executing: 3, completed: 4 }[item.state];
      const track = lane === undefined ? '' : `<ol class="deck-lanes${item.state === 'unknown' ? ' unsure' : ''}" aria-label="Delivery of this message">${['Staged', 'Injecting', 'Acknowledged', 'Executing', 'Completed'].map((name, step) =>
        `<li class="${step < lane ? 'done' : step === lane ? 'now' : ''}"${step === lane ? ' aria-current="step"' : ''}>${name}</li>`).join('')}</ol>`;
      return `<div class="deck-item" data-item="${escape(item.id)}" data-revision="${item.revision}" data-state="${escape(item.state)}">
        <div class="deck-head"><span class="deck-mark" aria-hidden="true">${icons.svg('context', 14)}</span><strong>On deck</strong><span class="deck-state">${escape(deckStates[item.state])}</span><span class="spacer"></span>
          ${at ? action('up', 'Move up') : ''}${at < items.length - 1 ? action('down', 'Move down') : ''}${editable ? action('edit', 'Edit') : ''}${['unknown', 'handed', 'executing'].includes(item.state) ? '' : action('remove', 'Remove')}</div>
        ${track}<p class="deck-text">${escape(item.text)}</p>
        ${item.advice ? evidence(item.advice, true) : ''}
        ${item.state === 'local' && item.note ? evidence(item.note, false) : item.note ? `<p class="deck-note" role="status">${escape(item.note)}</p>` : ''}<div class="actions">
        ${editable && item.active && live?.inputWindow && item.state !== 'waiting' ? action('inject', 'Inject', route, true) : ''}
        ${(item.active || !current) && ['held', 'waiting'].includes(item.state) ? action('local', item.advice ? 'Check again' : 'Answer locally', item.state === 'waiting' ? 'Withdraw the pending injection and check the saved files with Alphanso.' : 'Check saved files with Alphanso. Nothing is sent.') : ''}
        ${editable && item.active && item.state !== 'after' ? action('after', 'After turn', 'Sends it as a new message when this run has ended. This may use credits of your agent.') : ''}
        ${editable && waiting ? action('use', 'Use as answer') : ''}
        ${['waiting','after'].includes(item.state) ? action('hold', 'Hold', 'Keeps the text here and sends nothing.') : ''}
        ${editable && !current ? action('restore', 'Review follow-up') : ''}</div></div>`;
    }).join('') + (current ? `<p class="deck-route">${escape(route)}</p><label class="deck-assist"><input type="checkbox" data-action="automatic"${assisting ? ' checked' : ''}><span>Let Alphanso check current and new drafts this turn. A complete local answer cancels a pending injection.</span></label>` : '');
    if (checkboxFocused)
      list.querySelector('[data-action=automatic]')?.focus({ preventScroll: true });
  }

  function deckAction(target) {
    const row = target.closest('[data-item]');
    const item = model.session.turn.deck.find(item => item.id === row.dataset.item && item.revision === Number(row.dataset.revision));
    if (!item)
      return;
    const task = target.dataset.task;
    if (task === 'use' || task === 'restore') {
      const field = task === 'use' ? document.querySelector('#request [data-question]:not([hidden]) input.reply-text[type=text]') : document.getElementById('objective');
      if (!field || field.value || item.text.length > field.maxLength || (task === 'use' && /[\r\n]/.test(item.text)))
        return deckNotice('Keep your current draft. Clear the field first and check the answer length.');
      field.value = item.text;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.focus();
      if (item.state !== 'held')
        changeDraft('hold', item.id, item.revision);
      return;
    }
    if (task === 'edit') {
      if (item.state === 'waiting' || item.state === 'after') {
        changeDraft('hold', item.id, item.revision);
        return deckNotice('Delivery withdrawn. Choose Edit to revise the held text.');
      }
      const input = document.createElement('textarea');
      input.maxLength = 20000;
      input.value = item.text;
      row.querySelector('.deck-text').replaceWith(input);
      target.dataset.task = 'save';
      target.textContent = 'Save and hold';
      input.focus();
      return;
    }
    changeDraft(task === 'save' ? 'edit' : task, item.id, item.revision, row.querySelector('textarea')?.value);
  }

  function questionPage(form, page = 0) {
    const fields = [...form.querySelectorAll('[data-question]')];
    if (!fields.length || !form.querySelector('[data-position]'))
      return;
    const index = Math.max(0, Math.min(fields.length - 1, page));
    form.dataset.page = String(index);
    fields.forEach((field, at) => { field.hidden = at !== index; });
    form.querySelector('[data-position]').textContent = 'Question ' + (index + 1) + ' of ' + fields.length;
    const back = form.querySelector('[data-action="prev-question"]');
    const next = form.querySelector('[data-action="next-question"]');
    if (next) {
      next.hidden = index === fields.length - 1;
      next.disabled = !fields[index].querySelector('input:checked') && !fields[index].querySelector('.reply-text')?.value.trim();
      back.hidden = !index;
    }
    form.querySelector('[data-answers]').hidden = index !== fields.length - 1;
  }

  function replyFrom(target, form) {
    const { answers, choice } = target.dataset;
    if (!answers && choice !== 'accept')
      return choice === undefined ? undefined : { choice };
    const fields = [...form.querySelectorAll('[data-question]')].map(item => {
      const typed = item.querySelector('.reply-text')?.value.trim();
      const selected = [...item.querySelectorAll('input:checked')].map(option => option.value);
      return [item.dataset.question, typed ? [typed] : selected];
    });
    if (answers && (!fields.length || fields.some(([, values]) => !values.length)))
      return undefined;
    return { ...(choice === undefined ? {} : { choice }), ...(fields.length ? { answers: Object.fromEntries(fields) } : {}) };
  }

  function openEvidence(session, id) {
    if (session !== model.session?.id)
      return post({ type: 'session', id: session, fresh: true });
    chooseTab('evidence');
    const card = document.querySelector(`[data-evidence="${CSS.escape(id)}"]`);
    for (let section = card?.closest('details'); section; section = section.parentElement.closest('details'))
      section.open = true;
    card?.scrollIntoView({ block: 'center' });
    card?.focus({ preventScroll: true });
  }

  function chooseTab(tab) {
    saved.part = tab;
    persist();
    renderTalk();
  }

  function onClick(event) {
    const target = event.target.closest('[data-action]');
    if (!target)
      return;
    const { action } = target.dataset;
    if (action === 'deck')
      return deckAction(target);
    if (action === 'automatic') {
      changeDraft('assist', '', 0, undefined, target.checked);
      return;
    }
    if (['options', 'sendReview', 'recheckReview', 'closeReview'].includes(action)) {
      target.disabled = true;
      post({
        type: action, session: model.session.id, project: model.project.identity, revision: model.session.revision,
        ticket: target.dataset.ticket || '', version: target.dataset.version || ''
      });
    } else if (action === 'use-revision') {
      // Placed for editing, never submitted: the developer decides whether the revision replaces the original.
      const revised = model.session?.assessment?.answer?.result.assessment.parts.find(part => part.kind === 'revised');
      if (revised)
        suggest(revised.text);
    } else if (action === 'correct') {
      const run = model.session.turn.messages.flatMap(message => message.runs).find(item => item.id === target.dataset.id);
      if (run?.review?.notes.length)
        suggest(`Please check these points in your last answer:\n${run.review.notes.map(note => `- ${note.request || note.text}`).join('\n')}`);
    } else if (action === 'jump-latest') {
      toLatest();
    } else if (action === 'unfold') {
      const { id } = target.dataset;
      if (!unfolded.delete(id))
        unfolded.add(id);
      renderTalk();
    } else if (action === 'home') {
      post({ type: 'home' });
    } else if (action === 'room') {
      post({ type: 'room', choice: target.dataset.choice, project: model.project?.identity, session: model.session?.id });
    } else if (action === 'colors-menu') {
      openColors(!colorsOpen, colorsOpen);
    } else if (action === 'colors') {
      openColors(false, true);
      post({ type: 'colors', value: target.dataset.value });
    } else if (action === 'prior-result') {
      const row = [...document.querySelectorAll('#live [data-operation]')].find(node => node.dataset.operation === target.dataset.id);
      if (row) {
        row.open = true;
        row.scrollIntoView({ block: 'center' });
        row.querySelector('summary').focus({ preventScroll: true });
      }
    } else if (action === 'banner-top') {
      // The start of the message that the banner names, from wherever the reader is.
      const row = [...document.querySelectorAll('#messages > .message[data-message]')].find(item => item.dataset.message === target.dataset.message);
      const scroller = document.getElementById('conversation');
      if (row)
        scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 14;
    } else if (action === 'run-top') {
      // The start of the run that is going. The Latest button leads back to its end.
      document.querySelector('#live > .run')?.scrollIntoView({ block: 'start' });
    } else if (action === 'dismiss-advice') {
      dismissedAdvice = target.dataset.id;
      renderLive();
    } else if (action === 'jump-question') {
      document.querySelector('#request .request')?.focus();
    } else if (action === 'focus-question') {
      const form = target.closest('.request');
      target.textContent = form.classList.toggle('focus-question') ? 'Return' : 'Focus';
    } else if (action === 'next-question' || action === 'prev-question') {
      const form = target.closest('.request');
      questionPage(form, Number(form.dataset.page) + (action === 'next-question' ? 1 : -1));
      form.querySelector('.question-fields').scrollTop = 0;
      form.focus({ preventScroll: true });
    } else if (action === 'reply') {
      const form = target.closest('.request');
      const reply = replyFrom(target, form);
      if (target.dataset.answers && !reply)
        return;
      for (const control of form.querySelectorAll('button, input'))
        control.disabled = true;
      document.getElementById('objective').focus({ preventScroll: true });
      post({ type: 'question', action: 'reply', project: model.project.identity, session: model.session.id, ticket: form.dataset.ticket, reply });
    } else if (action === 'criterion') {
      const { id, met, remove } = target.dataset;
      target.disabled = true;
      post({ type: 'criterion', project: model.project.identity, session: model.session.id, id, ...remove ? {} : { met: met === 'true' } });
    } else if (action === 'open-evidence') {
      openEvidence(target.dataset.session, target.dataset.id);
    } else if (action === 'next-ask') {
      suggest(`${target.dataset.about} Please look at it and correct it: ${target.dataset.value}`);
    } else if (action === 'next-check') {
      approving = target.dataset.value;
      chooseTab('evidence');
      const approval = document.querySelector('#evidence .approval');
      for (let section = approval?.closest('details'); section; section = section.parentElement.closest('details'))
        section.open = true;
      approval?.scrollIntoView({ block: 'center' });
      approval?.querySelector('button')?.focus({ preventScroll: true });
    } else if (action === 'next-requirement') {
      chooseTab('evidence');
      const field = document.getElementById('criterion-text');
      field?.scrollIntoView({ block: 'center' });
      field?.focus({ preventScroll: true });
    } else if (action === 'tab') {
      chooseTab(target.dataset.tab);
    } else if (action === 'agent-terminal') {
      post({ type: 'agentTerminal' });
    } else if (action === 'forget-ask' || action === 'forget-cancel') {
      forgetting = action === 'forget-ask' ? target.dataset.id : undefined;
      renderTalk();
      if (forgetting)
        document.querySelector(`[data-run="${CSS.escape(forgetting)}"] [data-step="forget"]`)?.focus();
    } else if (action === 'without-handoff') {
      withoutHandoff = handoffKey();
      renderComposer();
      document.getElementById('objective').focus();
    } else if (action === 'investigateFile' || action === 'decision') {
      const form = target.closest('[data-decision]');
      const value = action === 'investigateFile' ? target.dataset.path :
        target.dataset.remove ? '' : form.querySelector('textarea').value.trim();
      if (action === 'decision' && !target.dataset.remove && !value)
        return form.querySelector('textarea').focus();
      post({
        type: action, session: model.session.id, project: model.project.identity, revision: model.session.revision,
        watch: target.dataset.remove ? undefined : form?.querySelector('input[name="watch"]')?.value,
        note: form?.dataset.decision || undefined, value, scope: form?.querySelector('input[name="decision-scope"]:checked')?.value || form?.dataset.scope || 'objective'
      });
    } else if (action === 'stop-run') {
      target.disabled = true;
      post({ type: 'question', action: 'stop', project: model.project.identity, session: target.dataset.id, ticket: target.dataset.ticket });
    } else if (action === 'question') {
      // One press, one request. The host draws the next state, which brings its own buttons.
      target.disabled = true;
      post({ type: 'question', action: target.dataset.step, project: model.project.identity, session: model.session.id, ticket: target.dataset.ticket });
    } else if (action === 'handoff') {
      target.disabled = true;
      post({ type: 'handoff', step: target.dataset.step, id: target.dataset.id, project: model.project.identity, revision: model.session.revision, session: model.session.id });
    } else if (action === 'copy-answer') {
      const id = target.dataset.id;
      const { savedAnswers, turn: shown } = model.session;
      const text = id ? [...shown.messages.flatMap(message => message.runs).map(run => run.answer), ...savedAnswers].find(item => item?.id === id)?.text
        : target.closest('[data-copy]')?.querySelector('[data-text]')?.innerText;
      if (!text)
        return;
      post({ type: 'copy', text });
      turn.copied(target);
    } else if (action === 'copy-part') {
      const text = target.dataset.live ? model.session?.turn?.live?.answer : target.closest('[data-part]')?.querySelector('[data-copied]')?.textContent;
      if (!text)
        return;
      post({ type: 'copy', text });
      turn.copied(target);
    } else if (action === 'agents') {
      showAgents(!agentsOpen);
    } else if (action === 'run-detail') {
      showAgents(false);
      chooseTab('conversation');
      const detail = target.dataset.id ? document.querySelector(`[data-run="${CSS.escape(target.dataset.id)}"]`) : document.getElementById('live');
      if (detail) {
        detail.tabIndex = -1;
        detail.focus();
        detail.scrollIntoView({ block: 'nearest' });
      }
    } else if (action === 'context') {
      showContext(!contextOpen);
    } else if (action === 'brief' && contextOpen) {
      model.brief = !model.brief;
      showContext(false);
      post({ type: 'brief', on: model.brief });
    } else if (action === 'skill') {
      target.disabled = true;
      post({ type: 'skill', create: target.dataset.create === 'true', id: target.dataset.id, project: model.project.identity });
    } else if (action === 'plans') {
      openPlan(false, true);
      post({ type: 'work', action: 'plans', project: model.project?.identity ?? '' });
    } else if (action === 'plan-menu') {
      openPlan(!planOpen);
    } else if (action === 'see-as') {
      seeAs(target.dataset.id ?? null);
    } else if (action === 'see-role') {
      seeAs(model.plan.choices.viewing, target.dataset.role);
    } else if (action === 'see-again') {
      seeAs(model.plan.choices.viewing);
    } else if (action === 'follow') {
      followed = followed === target.dataset.id ? undefined : target.dataset.id;
      showRuns();
    } else if (action === 'save-answer') {
      target.disabled = true;
      post({ type: 'saveAnswer', id: target.dataset.id, keep: target.getAttribute('aria-pressed') !== 'true', project: model.project.identity, session: model.session.id });
    } else if (action === 'palette') {
      post({ type: 'palette', id: target.dataset.id, project: model.project.identity });
    } else if (action === 'choose') {
      ask.open(document.getElementById('profile-chip'), 'profile');
    } else if (action === 'menu') {
      ask.open(target, target.dataset.kind);
    } else if (action === 'pane') {
      post({ type: 'pane', detached: target.dataset.detached === 'true' });
    } else if (action === 'crumb') {
      openCrumb(target.dataset.path);
    } else if (action === 'travel') {
      path.travel(Number(target.dataset.by));
    } else if (action === 'addWebsite') {
      post({ type: 'addWebsite' });
    } else if (action === 'source') {
      post({ type: 'source', path: target.dataset.path, line: target.dataset.line ? Number(target.dataset.line) : undefined, project: target.dataset.project });
    } else if (action === 'focus') {
      if (mapHere())
        focusPath(target.dataset.path);
      else
        post({ type: 'mapTarget', path: target.dataset.path });
    } else if (action === 'session') {
      post({ type: 'session', id: target.dataset.id, fresh: event.ctrlKey || event.metaKey });
    } else if (action === 'new') {
      post({ type: 'newObjective' });
    } else if (action === 'fit') {
      fit();
    } else if (action === 'dimension') {
      saved.flat = !saved.flat;
      persist();
      render();
    } else if (action === 'view') {
      if (!has(target.dataset.view))
        return;
      saved.view = target.dataset.view;
      persist();
      renderViews();
      renderCanvas();
    } else if (action === 'storage') {
      post({ type: 'storage', open: target.dataset.open === 'true' });
    } else if (action === 'review') {
      approving = approving === target.dataset.id ? undefined : target.dataset.id;
      renderTalk();
    } else if (action === 'approve') {
      if (!approving || approving !== target.dataset.id || !model.session?.checks.some(check => check.id === approving))
        return;
      approving = undefined;
      post({ type: 'approve', checkId: target.dataset.id });
    } else if (action === 'evidence') {
      post({ type: 'evidence', path: target.dataset.path });
    } else if (action === 'reveal') {
      post({ type: 'reveal', path: target.dataset.path });
    } else if (action === 'clear-ask') {
      clearing = target.dataset.id;
      renderStorage();
    } else if (action === 'clear-cancel') {
      clearing = undefined;
      renderStorage();
    } else if (action === 'clear-confirm') {
      clearing = undefined;
      post({ type: 'clearStorage', id: target.dataset.id });
    } else if (action === 'voice-install') {
      post({ type: 'voiceInstall' });
    } else if (action === 'voice') {
      const voice = model.composer?.voice;
      if (!voice || voice.state === 'installing' || voice.state === 'finishing')
        return;
      dismissSuggestion();
      if (!voice.installed)
        voiceInstallPrompt();
      else
        post({ type: 'voice', listen: voice.state === 'idle' });
    } else if (action === 'drill') {
      selection = undefined;
      post({ type: 'scope', scope: target.dataset.scope });
    }
  }

  // ---------- Header and composer ----------
  /** Whether new work belongs to another project. Controls that would start some are off, and the notice says why. */
  const elsewhere = () => model.work?.state === 'another-project';
  /** Whether the map stands on this page, where a file can be brought into view. */
  const mapHere = () => mapOnly || model.pane === 'split' && !narrow.matches && !document.getElementById('stage')?.classList.contains('compact-stage') && !model.storageOpen;
  const working = () => ['asking', 'starting', 'working'].includes(model?.session?.turn?.live?.state);
  const handoffKey = () => `${model.session?.id} ${model.composer?.agentId}`;
  const handoffFrom = () => withoutHandoff === handoffKey() ? undefined : model.composer?.handoffFrom;
  const draftKey = () => model.project && `${model.project.identity}/${model.session?.id ?? 'new'}`;

  function renderFeedback() {
    const place = document.getElementById('feedback');
    if (!place)
      return;
    place.textContent = model?.project ? !model.trusted ? 'Trust this workspace to send messages.' : ask.message : 'Open a local project folder to start.';
    place.hidden = !place.textContent;
    place.classList.toggle('warn', ask.warning);
    const send = document.getElementById('send');
    const live = model?.session?.turn?.live;
    const stage = working() && Boolean(live.recordId);
    send.setAttribute('aria-busy', String(ask.busy));
    send.setAttribute('aria-label', stage ? 'Stage follow-up locally' : 'Send message');
    send.setAttribute('aria-disabled', String(ask.busy || Boolean(staging)));
    send.disabled = !ask.busy && !staging && (!model?.project || !model.trusted || (!stage && (Boolean(model.busy) || working())) || elsewhere() || !document.getElementById('objective').value.trim());
    send.title = stage ? 'Stage a separate follow-up locally (Enter). This does not answer a question.' : 'Send message (Enter)';
    drawDeck(live);
  }

  function renderWork() {
    window.moesisWork.place(document.getElementById('work-place'), model.work, model.project, (action, project) => post({ type: 'work', action, project }));
    if (!elsewhere())
      return;
    for (const control of document.querySelectorAll('[data-action="approve"], [data-action="question"][data-step="again"], [data-action="handoff"][data-step="create"], [data-action="options"], [data-action="sendReview"], [data-kind="actions"], [data-action="investigateFile"], [data-action="decision"]:not([data-remove])')) {
      control.disabled = true;
      control.title = 'New work belongs to your active Free project.';
    }
  }

  function renderHeader() {
    document.getElementById('title').textContent = model.project ? model.project.name : 'Moesis';
    const { plan } = model;
    const sign = (action, icon, label, more = '') => `<button type="button" class="tool sign" data-action="${action}" aria-label="${label}" title="${label}"${more}>${icons.svg(icon)}</button>`;
    const projects = model.projects.length > 1 ? `<select id="project-select" title="Project" aria-label="Project">${model.projects.map(item =>
      `<option value="${escape(item.identity)}"${item.identity === model.project?.identity ? ' selected' : ''}>${escape(item.name)}</option>`).join('')}</select>` : '';
    planOpen &&= Boolean(plan);
    const typed = document.getElementById('plan-find')?.value;
    redraw(document.getElementById('tools'), mapOnly ? '' : `${projects}
      ${plan ? `<div class="plan-place"><button type="button" class="tool plan-chip${plan.viewing ? ' viewing' : ''}" id="plan-chip" data-action="plan-menu" aria-haspopup="dialog" aria-expanded="${planOpen}" aria-busy="${Boolean(switching)}" title="${escape(plan.viewing ? `You see Moesis as ${plan.name}. Your own plan is ${plan.choices.plan}.` : `Your plan is ${plan.name}`)}">${plan.viewing ? icons.svg('eye', 14) : ''}<span>${switching ? 'Switching…' : escape(plan.name)}</span>${icons.svg('chevron', 12)}</button>${planOpen ? planMenu(plan) : ''}</div>` : ''}
      ${sign('new', 'plus', 'New objective in another tab')}<div class="plan-place">${sign('colors-menu', 'colors', 'Colors of this page', ` id="colors-button" aria-haspopup="dialog" aria-expanded="${colorsOpen}"`)}${colorsOpen ? colorsMenu() : ''}</div>${sign('storage', 'storage', 'Storage and activity', ` data-open="${!model.storageOpen}" aria-pressed="${Boolean(model.storageOpen)}"`)}
      ${sign('pane', 'map', 'Open the map in its own tab', ' data-detached="true"').replace('tool sign', 'tool sign open-map')}${model.pane === 'conversation' ? paneButton(false) : ''}`);
    const find = document.getElementById('plan-find');
    if (find && typed)
      find.value = typed;
    findMember();
  }

  let colorsOpen = false;
  const editorColors = () => document.body.dataset.colors === 'editor';

  function colorsMenu() {
    const row = (value, label, note) => `<button type="button" class="plan-choice" data-action="colors" data-value="${value}" aria-pressed="${editorColors() === (value === 'editor')}"><span>${label}</span><span class="muted">${note}</span></button>`;
    return `<div class="plan-menu" id="colors-menu" role="dialog" aria-label="Colors of this page"><div class="plan-menu-head"><span class="muted">Colors of this page</span></div>
      ${row('editor', 'VS Code theme', 'Default')}${row('moesis', 'Moesis blue', 'Dark or light')}</div>`;
  }

  function openColors(open, refocus) {
    colorsOpen = open;
    planOpen &&= !open;
    renderHeader();
    if (open)
      document.querySelector('#colors-menu [aria-pressed="true"]')?.focus();
    else if (refocus)
      document.getElementById('colors-button')?.focus();
  }

  /** Narrows the members in the plan menu to the ones that were typed. */
  function findMember() {
    const words = document.getElementById('plan-find')?.value.trim().toLowerCase() ?? '';
    for (const row of document.querySelectorAll('#plan-menu [data-find]'))
      row.hidden = !row.dataset.find.includes(words);
  }

  /**
   * What this person may see Moesis as, under the plan in the header. The service decides who may choose what, and it
   * checks that again for each choice. Everyone else finds their plan here and the way to compare it.
   */
  function planMenu({ assigned, choices, name, viewing }) {
    const row = (id, label, note, more = '') => `<button type="button" class="plan-choice" data-action="see-as"${id === null ? '' : ` data-id="${escape(id)}"`} aria-pressed="${choices.viewing === id}"${more}><span>${escape(label)}</span>${note ? `<span class="muted">${escape(note)}</span>` : ''}</button>`;
    const { members = [], role, views: plans = [] } = choices ?? {};
    const roles = [['member', 'Member'], ['admin', 'Administrator'], ['owner', 'Owner']];
    return `<div class="plan-menu" id="plan-menu" role="dialog" aria-label="Plan">${!choices ? `<p>Your plan is <strong>${escape(name)}</strong>.</p>` : `<div class="plan-menu-head"><span class="muted">See Moesis as</span>${viewing ? '<button type="button" class="link" id="see-again" data-action="see-again" title="Reads the plan, its features and its views again">Refresh</button>' : ''}</div>
      ${row(null, viewing ? 'Back to my plan' : 'My plan', choices.plan)}${plans.map(item => row(item.id, item.name, item.draft ? 'Coming soon' : '')).join('')}
      ${role ? `<div class="plan-roles" role="group" aria-label="Role in the workspace">${roles.map(([id, label]) => `<button type="button" id="role-${id}" data-action="see-role" data-role="${id}" aria-pressed="${role === id}">${label}</button>`).join('')}</div>` : ''}
      ${members.length ? `<p class="muted plan-members-head">A member of your workspace</p>${members.length > 8 ? '<input type="search" id="plan-find" placeholder="Find a member" aria-label="Find a member">' : ''}<div class="plan-members">${members.map(item => row(item.id, item.name, item.note, ` data-find="${escape(item.name.toLowerCase())}"`)).join('')}</div>` : ''}
      ${viewing && !assigned ? '<p class="muted">This account service does not say yet which views a plan has, so the Free views are shown.</p>' : ''}`}
      <div class="plan-menu-end"><button type="button" class="link" id="compare-plans" data-action="plans" title="Opens the pricing page in your browser">Compare plans on the website</button></div></div>`;
  }

  function openPlan(open, refocus = false) {
    planOpen = open;
    colorsOpen &&= !open;
    if (open && model.plan?.choices)
      post({ type: 'accountChoices' });
    renderHeader();
    if (open)
      document.querySelector('#plan-menu [aria-pressed="true"], #plan-menu button')?.focus();
    else if (refocus)
      document.getElementById('plan-chip')?.focus();
  }

  /** Switches at once. The page follows with the next state of the host, and a refusal is shown as any other. */
  function seeAs(id, role) {
    switching = { id };
    clearTimeout(switching.timer);
    switching.timer = setTimeout(() => {
      switching = undefined;
      renderHeader();
    }, 15_000);
    openPlan(false, true);
    post({ type: 'accountView', id, ...role ? { role } : {} });
  }

  // ---------- Which views there are ----------
  /** Whether the plan in use has a view. One that it does not have is nowhere on this page. */
  const has = view => depth(view) !== 'off';

  /**
   * Keeps the open view when the plan has it, and otherwise opens the map, the list or the first one there is. The view
   * from before a look through another plan comes back when that ends.
   */
  function settleView() {
    const open = views().map(([view]) => view);
    const before = saved.view;
    const { plan } = model;
    if (plan?.viewing)
      saved.original ??= saved.view;
    else if (saved.original && (!plan || plan.settled)) {
      saved.view = saved.original;
      delete saved.original;
    }
    // The Live view is where the work shows, so each project page opens with it once and then keeps the choice.
    if (!saved.liveSeen && open.includes('live')) {
      saved.liveSeen = true;
      saved.view = 'live';
    }
    if (open.length && !open.includes(saved.view))
      saved.view = ['map', 'list'].find(view => open.includes(view)) ?? open[0];
    if (!has('live') && !has('team'))
      watch.forget();
    // The map moved along with an agent that this plan does not show, so it returns to the whole project.
    if (followed && !has('live')) {
      followed = undefined;
      setTimeout(() => saved.view === 'map' && model.view && fit(), 0);
    }
    if (saved.view !== before)
      selection = undefined;
    persist();
  }

  /** What stands in the place of the map when the plan has no view of the project, or nobody confirmed which it has. */
  function nothingOpen() {
    const { plan } = model;
    const { unsure, viewing } = plan?.choices ?? {};
    return `<div class="storage"><p role="status">${unsure ? `The account service did not answer, so nothing of ${escape(plan.name)} is shown until it does. Your conversation is not affected.` : `${escape(plan?.name ?? 'This plan')} has no view of the project.`}</p>
      <div class="actions">${viewing ? `${turn.button('Try again', 'see-again', { primary: true })}${turn.button('Back to my plan', 'see-as')}` : turn.button('Compare plans', 'plans')}</div></div>`;
  }

  function renderMapHead() {
    path.draw();
    const onMap = saved.view === 'map' && has('map');
    document.getElementById('map-tools').innerHTML = `${onMap ? `<button type="button" class="tool" data-action="fit">Fit</button>${sceneReady() && depth('map') === 'space' ? `<button type="button" class="tool" data-action="dimension" aria-pressed="${!saved.flat}">3D</button>` : ''}` : ''}${paneButton(!mapOnly)}`;
    const now = Date.now();
    const edits = [...new Map((model.activity?.edits ?? []).map(item => [`${item.agent} ${item.path}`, item])).values()].slice(0, 5);
    const ago = at => {
      const minutes = Math.floor((now - Date.parse(at)) / 60_000);
      return minutes < 1 ? 'now' : `${minutes} min ago`;
    };
    const runs = agentRuns();
    const known = new Set(runs.flatMap(run => run.places.map(({ path: name }) => `${run.agent} ${name}`)));
    redraw(document.getElementById('activity'), watched(saved.view) ? '' : runs.map(runCard).join('') + edits.filter(item => !known.has(`${item.agent} ${item.path}`)).map(item => `<button type="button" class="${now - Date.parse(item.at) < 120_000 ? 'now' : ''}" data-action="focus" data-path="${escape(item.path)}" title="${escape(`${item.agent} edited ${item.path}`)}"><strong>${escape(item.agent)}</strong> ${escape(item.path.slice(item.path.lastIndexOf('/') + 1))} <span class="muted">${ago(item.at)}</span></button>`).join(''));
    for (const card of document.querySelectorAll('#activity [data-shade]'))
      card.style.setProperty('--run', card.dataset.shade);
    tick();
  }

  // ---------- Where the agents are ----------
  /** Conversations of this window. The Live view also shows earlier ones from the records. */
  const agentRuns = earlier => (model.activity?.runs ?? []).filter(run => earlier || !run.recalled);
  const fileName = name => name.slice(name.lastIndexOf('/') + 1);
  const kinds = { delete: 'deletes', edit: 'edits', read: 'reads', search: 'searches' };

  /** One conversation on the map: who works, on what, where now, and the files before that. */
  function runCard({ agent, began, ended, id, now, objective, places, stopTicket }) {
    const stop = stopTicket && id !== model.session?.id ? `<button type="button" class="stop-run" data-action="stop-run" data-id="${escape(id)}" data-ticket="${escape(stopTicket)}" aria-label="Stop ${escape(agent)} run">${turn.live.stopMark}Stop</button>` : '';
    const last = places.at(-1);
    const words = ended ? `ended${last ? ` in ${fileName(last.path)}` : ''}` : now ?? (last ? `${kinds[last.kind] ?? 'works in'} ${fileName(last.path)}` : 'at work');
    const before = [...new Set(places.map(item => item.path).reverse())].slice(0, 3);
    return `<div class="run-card${ended ? ' ended' : ''}" data-shade="${atlas.runShade(id)}"><div class="run-who"><i aria-hidden="true"></i><strong>${escape(agent)}</strong><span class="run-now" title="${escape(words)}">${escape(words)}</span>
      ${ended ? `<span class="muted">${turn.duration(Date.parse(ended) - Date.parse(began))}</span>` : `<time class="muted" data-began="${escape(began)}"></time><button type="button" class="link" data-action="follow" data-id="${escape(id)}" aria-pressed="${followed === id}" title="The map moves along with this agent">${followed === id ? 'Following' : 'Follow'}</button>${stop}`}</div>
      <div class="run-where"><span class="muted" title="${escape(objective)}">${escape(objective)}</span>${before.map((name, at) => `<button type="button" class="${at || ended ? '' : 'here'}" data-action="focus" data-path="${escape(name)}" title="${escape(name)}">${escape(fileName(name))}</button>`).join('')}</div></div>`;
  }

  function tick() {
    for (const clock of document.querySelectorAll('time[data-began]'))
      clock.textContent = turn.duration(Date.now() - Date.parse(clock.dataset.began));
  }

  /** The agents on the map of areas: the area where each is now and the way it took. */
  const areaMarks = () => agentRuns().filter(run => run.places.length).map(run => {
    const places = run.places.map(item => locate(item.path)).filter((id, at, all) => id && id !== all[at - 1]).slice(-8);
    const last = run.places.at(-1);
    return { going: !run.ended, here: locate(last.path), places, shade: atlas.runShade(run.id), words: `${run.agent}${run.ended ? '' : `: ${fileName(last.path)}`}` };
  }).filter(mark => mark.places.length);

  /** Marks the flat map. Its areas and lines stay as they are drawn. */
  function markAreas() {
    const viewport = document.getElementById('viewport');
    if (!viewport)
      return;
    viewport.querySelector('.agent-layer')?.remove();
    const layer = element('g', { class: 'agent-layer', 'aria-hidden': 'true' }, viewport);
    const lines = new Map();
    for (const { going, places, shade, words } of areaMarks()) {
      const stops = places.map(id => positions.get(id)).filter(Boolean);
      const group = element('g', { class: going ? 'agent-mark going' : 'agent-mark' }, layer);
      group.style.setProperty('--run', shade);
      stops.slice(1).forEach((to, at) => {
        const from = stops[at];
        element('path', { class: 'agent-trail', d: `M${from.x} ${from.y}Q${(from.x + to.x) / 2} ${(from.y + to.y) / 2 - 46} ${to.x} ${to.y}`, 'stroke-opacity': (at + 2) / (stops.length + 1) }, group);
      });
      const here = stops.at(-1);
      if (!here)
        continue;
      const line = lines.get(here) ?? 0;
      lines.set(here, line + 1);
      const { bottom, halfWidth } = here.size;
      element('ellipse', { class: 'agent-ring', cx: here.x, cy: here.y, rx: halfWidth * 1.06, ry: halfWidth * .56 }, group);
      const wide = words.length * 6.4 + 16;
      element('rect', { class: 'agent-plate', x: here.x - wide / 2, y: here.y + bottom + 4 + line * 22, width: wide, height: 19, rx: 3 }, group);
      element('text', { class: 'agent-name', x: here.x, y: here.y + bottom + 18 + line * 22, 'text-anchor': 'middle' }, group).textContent = words;
    }
  }

  /** Shows the agents on the picture that is open. It moves along only with the one that the developer follows. */
  function showRuns() {
    if (!model?.project || !shellBuilt || !mapHere() || !views().length)
      return;
    const runs = agentRuns();
    if (followed && !runs.some(run => run.id === followed && !run.ended))
      followed = undefined;
    renderMapHead();
    if (watched(saved.view))
      return renderWatch();
    if (pictured(saved.view))
      return atlas.follow(runs, followed);
    atlas.follow(runs);
    if (!model.view)
      return;
    const goal = runs.find(run => run.id === followed)?.places.at(-1)?.path;
    const fresh = goal && goal !== moved.path && Date.now() - moved.at > 900;
    // Quick steps wait for each other, and the last one is always shown.
    if (goal && goal !== moved.path && !fresh)
      setTimeout(showRuns, 1000);
    if (fresh) {
      moved = { at: Date.now(), path: goal };
      if (!locate(goal) && model.view.scope)
        return post({ type: 'scope', scope: '' });
    }
    if (saved.view !== 'map')
      return;
    if (!spatial())
      return markAreas();
    window.moesisScene.mark(areaMarks());
    if (fresh)
      window.moesisScene.look(locate(goal));
  }

  /** Draws the Live or the Team view from the newest reports. */
  function renderWatch() {
    const { edits = [], overlaps = [] } = model.activity ?? {};
    if (model.index)
      watch.show(document.getElementById('canvas'), { edits, followed, identity: model.index.identity, mode: saved.view, overlaps, project: model.project.identity, runs: agentRuns(true) });
  }

  const titles = { ...watch.titles, map: 'Map', list: 'List', ...atlas.titles };
  /** The views that the plan in use has, in the order of their tabs. */
  const views = () => Object.entries(titles).filter(([view]) => has(view));

  function renderViews() {
    renderMapHead();
    const place = document.getElementById('views');
    const focused = document.activeElement?.dataset?.view;
    place.innerHTML = views().map(([view, label]) => `<button type="button" data-action="view" data-view="${view}" aria-pressed="${view === saved.view}">${label}</button>`).join('');
    if (focused)
      place.querySelector(`[data-view="${saved.view}"]`)?.focus();
    place.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  /** Render only confirmed records in this objective. A workflow step is a prerequisite, never a child agent. */
  function renderAgents() {
    const button = document.getElementById('agents-chip');
    const panel = document.getElementById('agent-info');
    button.hidden = !model.runsAvailable || !model.trusted;
    if (button.hidden)
      agentsOpen = false;
    panel.hidden = !agentsOpen;
    button.setAttribute('aria-expanded', String(agentsOpen));
    if (!agentsOpen)
      return;
    const session = model.session;
    const history = session?.turn?.activity;
    const live = session?.turn?.live;
    const runs = history?.runs ?? [];
    const active = live && ['starting', 'working', 'asking'].includes(live.state) && !runs.some(run => run.id === live.recordId);
    const unknown = session && (!history || history.incomplete || history.open.some(id => id !== live?.recordId));
    const count = runs.length + Number(Boolean(active && live.recordId && live.state !== 'starting'));
    const more = (id, label) => `<button type="button" class="link" data-action="run-detail" data-id="${escape(id)}">${label}</button>`;
    const row = (agent, state, elapsed, task, evidence, details) => `<li>
      <strong>${escape(agent || 'Agent pending')}</strong> · ${escape(state)} · ${elapsed}
      <p>${escape(task)}</p>${evidence ? `<p class="muted">${escape(evidence)}</p>` : ''}
      <div class="actions">${details}</div></li>`;
    const cards = [];
    if (active) {
      cards.push(row(live.agent, turn.nowText(live), `<time data-began="${escape(live.began)}"></time>`,
        session.objective, [plural(live.steps.length, 'step'), turn.work(live.work)].filter(Boolean).join(' · '), more('', 'View details')));
    }
    const tasks = new Map(session?.turn?.messages.flatMap(message => message.runs.map(run => [run.id, message.question])));
    for (const run of [...runs].reverse()) {
      const facts = [run.steps != null && plural(run.steps, 'step'), run.changes != null && plural(run.changes, 'change')].filter(Boolean);
      cards.push(row(run.agent, run.state, run.elapsed == null ? 'time unknown' : turn.duration(run.elapsed),
        tasks.get(run.id) ?? 'Task unavailable', facts.join(' · '), tasks.has(run.id) ? more(run.id, 'View details') : ''));
    }
    const plan = model.workflow;
    const workflow = plan ? `<h3>Workflow · ${escape(plan.state)}</h3><ol data-plan="${escape(plan.id)}">${plan.steps.map((step, index) => {
      const prerequisites = step.after.map(id => {
        const at = plan.steps.findIndex(other => other.id === id);
        return at === -1 ? 'unknown' : String(at + 1);
      });
      const link = step.session && step.session !== session.id
        ? `<button type="button" class="link" data-action="session" data-id="${escape(step.session)}">Open conversation</button>` : '';
      return `<li data-step-id="${escape(step.id)}"><strong>${index + 1}. ${escape(step.agent)}</strong> · ${escape(step.state)}
        <p>${escape(step.text)}</p><p class="muted">Prerequisites · ${prerequisites.join(', ') || 'None'}</p>${link}</li>`;
    }).join('')}</ol>` : '';
    const list = document.getElementById('run-list');
    const summary = unknown ? (count ? `${count} known · incomplete history` : 'History unavailable') : String(count);
    const html = `<h3>Runs · ${summary}</h3><ol>${cards.join('')}</ol>${workflow}`;
    if (list.rendered !== html) {
      const selected = list.contains(document.activeElement) && JSON.stringify(document.activeElement.dataset);
      const scroll = panel.scrollTop;
      list.innerHTML = html;
      list.rendered = html;
      if (selected) {
        const same = [...list.querySelectorAll('button')].find(item => JSON.stringify(item.dataset) === selected);
        (same ?? panel.querySelector('button')).focus({ preventScroll: true });
      }
      panel.scrollTop = scroll;
    }
    placeContext();
    tick();
  }

  function showAgents(open, focus = true) {
    agentsOpen = open;
    renderAgents();
    if (focus)
      document.querySelector(agentsOpen ? '#agent-info button' : '#agents-chip').focus({ preventScroll: true });
  }

  /** Keep the disclosure in the conversation pane, including while the map divider moves. */
  function placeContext() {
    if (!contextOpen && !agentsOpen)
      return;
    const info = document.getElementById(agentsOpen ? 'agent-info' : 'context-info');
    const chip = document.getElementById(agentsOpen ? 'agents-chip' : 'brief-chip');
    const button = (chip.getClientRects().length ? chip : document.getElementById('commands-button')).getBoundingClientRect();
    const pane = document.getElementById('talk').getBoundingClientRect();
    const width = Math.min(400, pane.width - 16);
    const bottom = Math.min(innerHeight - 8, button.top - 6);
    info.style.width = `${width}px`;
    info.style.left = `${Math.max(pane.left + 8, Math.min(button.right - width / 2, pane.right - width - 8))}px`;
    info.style.bottom = `${innerHeight - bottom}px`;
    info.style.maxHeight = `${Math.max(0, bottom - Math.max(0, pane.top) - 8)}px`;
  }

  /** Keep the control and its details in sync without replacing a focused button or touching the draft. */
  function renderContext() {
    const trigger = document.getElementById('brief-chip');
    trigger.hidden = !model.composer?.agentId || model.composer.local;
    if (trigger.hidden)
      contextOpen = false;
    const name = `Alphanso project context · ${model.brief ? 'On' : 'Off'}`;
    trigger.classList.toggle('off', !model.brief);
    trigger.title = model.brief
      ? `${name}. Relevant saved project details accompany your next eligible message unless this conversation already received the same context.`
      : `${name}. Your next message omits the automatic brief. ${model.composer?.profileLabel ?? 'Your agent'} can still request permitted project tools.`;
    trigger.setAttribute('aria-label', trigger.title);
    trigger.setAttribute('aria-expanded', String(contextOpen));
    const info = document.getElementById('context-info');
    info.hidden = !contextOpen;
    if (contextOpen) {
      document.getElementById('context-title').textContent = name;
      info.querySelector('[data-action="brief"]').textContent = model.brief ? 'Turn off project context' : 'Turn on project context';
      placeContext();
    }
  }

  function showContext(open, focus = true) {
    contextOpen = open;
    renderContext();
    if (focus)
      document.querySelector(contextOpen ? '#context-info button' : '#brief-chip').focus({ preventScroll: true });
  }

  function renderComposer() {
    const field = document.getElementById('objective');
    const { composer } = model;
    const key = draftKey();
    if (key !== shownDraft) {
      agentsOpen = contextOpen = false;
      const before = shownDraft;
      shownDraft = key;
      // A message that is on its way moves along with its new objective, and is cleared there when it is accepted.
      if (ask.busy && before?.endsWith('/new') && key?.startsWith(before.slice(0, -3)))
        delete saved.drafts[before];
      else
        field.value = saved.drafts[key] ?? '';
    }
    field.disabled = !model.project || !model.trusted;
    const profileChip = document.getElementById('profile-chip');
    drawChip(profileChip, 'Who answers', composer?.profileLabel ?? 'Choose who answers', '<circle cx="8" cy="5" r="3"/><path d="M2 15a6 6 0 0 1 12 0"/>', composer?.model);
    profileChip.classList.toggle('missing', composer?.profileAvailable === false);
    profileChip.disabled = !composer;
    const permissionChip = document.getElementById('permission-chip');
    const managed = composer?.agentId && !composer.local && composer.mode == null && composer.permissionLabel === `Set by ${composer.profileLabel}`;
    drawChip(permissionChip, 'Permissions', composer?.permissionLabel ?? '', '<path d="M4.500 7V5a3.500 3.500 0 0 1 7 0v2M2.500 7h11v7h-11zM8 10v1.500"/>', undefined, managed ? 'Agent managed' : undefined);
    permissionChip.disabled = !composer;
    renderContext();
    renderAgents();
    const from = handoffFrom();
    const chip = document.getElementById('handoff-chip');
    chip.hidden = !from;
    chip.innerHTML = from ? `<span title="What was done so far goes along with your next message, so this agent knows it.">Handoff from ${escape(from)}</span><button type="button" class="composer-remove" data-action="without-handoff" aria-label="Send without the handoff" title="Send without the handoff">&times;</button>` : '';
    const mic = document.getElementById('mic');
    const voice = composer?.voice;
    mic.disabled = !voice?.available || !model.trusted || voice.state === 'installing' || voice.state === 'finishing';
    mic.title = voice ? (voice.state === 'listening' ? 'Listening. Select to stop.' : voice.state === 'starting' ? 'Starting voice input' : voice.state === 'installing' ? 'Downloading the voice model' : voice.state === 'finishing' ? 'Finishing the last phrase' : voice.reason) : 'Voice input';
    mic.setAttribute('aria-pressed', String(Boolean(voice && (voice.state === 'listening' || voice.state === 'starting'))));
    mic.classList.toggle('listening', voice?.state === 'listening');
    mic.classList.toggle('starting', voice?.state === 'starting' || voice?.state === 'installing' || voice?.state === 'finishing');
    voiceState(voice?.state ?? 'idle');
    for (const id of ['context-button', 'commands-button'])
      document.getElementById(id).disabled = !model.project || !model.trusted;
    grow();
    renderFeedback();
  }

  /** A chip with its value, and with a sign alone where the input is narrow. Its name is complete in both. */
  function drawChip(chip, kind, value, drawing, detail, label = value) {
    chip.title = `${kind}: ${value}${detail ? ` · ${detail}` : ''}`;
    chip.setAttribute('aria-label', chip.title);
    chip.innerHTML = `<svg class="chip-sign" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">${drawing}</svg><span class="chip-value">${escape(label)}</span>`;
  }

  const tabAccepts = () => !model.tabMovesFocus && !document.body.classList.contains('vscode-using-screen-reader');

  function suggestion() {
    const item = model?.session?.turn?.suggestion;
    if (item && model.trusted && !model.busy && !working() && !elsewhere() && !ask.busy && !composing &&
      !document.getElementById('objective').value && !saved.dismissedSuggestions?.includes(item.id) &&
      (!model.composer?.voice || model.composer.voice.state === 'idle'))
      return item;
  }

  function dismissSuggestion() {
    const id = model?.session?.turn?.suggestion?.id;
    if (id && !saved.dismissedSuggestions?.includes(id)) {
      saved.dismissedSuggestions = [...(saved.dismissedSuggestions ?? []).slice(-39), id];
      persist();
      grow();
    }
  }

  function acceptSuggestion() {
    const item = suggestion();
    if (!item)
      return;
    const field = document.getElementById('objective');
    field.focus();
    field.setRangeText(item.text, 0, 0, 'end');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  /** One line until there is more to show, then as tall as its text, up to a third of the window. */
  function grow() {
    const field = document.getElementById('objective');
    const composer = model?.composer;
    const hint = '@ for files, / for commands.';
    const prompt = !composer ? '' : composer.local ? 'Ask Alphanso locally.' : composer.agentId ? `Message ${composer.profileLabel}.` : 'Choose who answers.';
    const item = suggestion();
    const accept = document.getElementById('follow-up');
    accept.hidden = !item;
    field.classList.toggle('suggested', Boolean(item));
    if (item) {
      accept.textContent = tabAccepts() ? 'Tab' : 'Insert';
      accept.title = `Insert suggestion: ${item.text}`;
      accept.setAttribute('aria-label', accept.title);
    }
    field.placeholder = item?.text ?? (field.clientWidth < 330 || prompt.length > 40 ? hint : `${prompt} ${hint}`);
    const scroll = field.scrollTop;
    field.style.height = 'auto';
    if (field.value || item) {
      field.style.height = `${Math.min(field.scrollHeight, Math.max(80, Math.round(innerHeight / 3)))}px`;
      field.scrollTop = scroll;
    }
  }

  function saveDraft() {
    grow();
    renderFeedback();
    const key = model && draftKey();
    if (!key)
      return;
    const { value } = document.getElementById('objective');
    const { [key]: _, ...others } = saved.drafts;
    saved.drafts = { ...Object.fromEntries(Object.entries(others).slice(-40)), ...value ? { [key]: value } : {} };
    persist();
    checkpoint(model.project.identity, model.session?.id, value);
  }

  // ---------- Voice input ----------
  function voiceHint(text, warn) {
    const hint = document.getElementById('voice-hint');
    hint.hidden = !text;
    hint.textContent = text;
    hint.classList.toggle('warn', Boolean(warn));
  }

  function voiceState(state) {
    if (state === voiceShown)
      return;
    const previous = voiceShown;
    voiceShown = state;
    clearTimeout(voiceTimer);
    voiceHeard = false;
    const meter = document.getElementById('meter');
    meter.hidden = state !== 'listening';
    meter.style.setProperty('--level', '0');
    if (state === 'installing') {
      voiceHint('Downloading the voice model\u2026');
    } else if (state === 'starting') {
      voiceHint('Starting the microphone\u2026');
    } else if (state === 'listening') {
      voiceHint('Listening. Speak normally; your words appear in the box. Select the microphone to stop.');
      voiceTimer = setTimeout(() => {
        if (!voiceHeard && voiceShown === 'listening')
          voiceHint('No sound is reaching Moesis from your default recording device. Check Windows Settings > System > Sound > Input.', true);
      }, 6000);
    } else if (state === 'finishing') {
      voiceHint('Finishing the last phrase\u2026');
    } else {
      voiceDraft = undefined;
      voiceHint(previous === 'installing' && model.composer?.voice.installed ? 'The voice model is ready. Select the microphone to dictate.' : '');
    }
  }

  // The speech model is a one-time download, so the developer is told what it is and starts it explicitly.
  function voiceInstallPrompt() {
    const voice = model.composer.voice;
    const hint = document.getElementById('voice-hint');
    hint.hidden = false;
    hint.classList.remove('warn');
    hint.innerHTML = `Voice input transcribes on this computer with the open-source Whisper speech model; nothing you say is sent anywhere. It needs a one-time download of about ${Number(voice.downloadMegabytes)} MB from github.com and huggingface.co.
      <button type="button" class="link" data-action="voice-install">Download the voice model</button>`;
  }

  function voiceEvent(message) {
    if (message.kind === 'level') {
      document.getElementById('meter').style.setProperty('--level', String(message.level));
      if (message.level > 4 && !voiceHeard) {
        voiceHeard = true;
        voiceHint('Listening\u2026');
      }
    } else if (message.kind === 'partial') {
      voiceHeard = true;
      voiceHint('Listening\u2026');
      writeDictation(message.text, false);
    } else if (message.kind === 'text') {
      voiceHeard = true;
      if (voiceShown === 'listening')
        voiceHint('Listening\u2026');
      writeDictation(message.text, true);
    } else if (message.kind === 'install') {
      voiceHint(`Downloading the voice model: ${Math.round(message.received / 1e6)} of ${Math.round(message.total / 1e6)} MB`);
    }
  }

  // Words still being heard are written into the text box where the caret was and replaced in place as the phrase is
  // revised. The final phrase replaces them once. Typing while dictating keeps what is there and starts afresh.
  function writeDictation(text, final) {
    dismissSuggestion();
    const textarea = document.getElementById('objective');
    if (!voiceDraft || textarea.value.slice(voiceDraft.start, voiceDraft.start + voiceDraft.text.length) !== voiceDraft.text) {
      const caret = document.activeElement === textarea ? textarea.selectionStart : textarea.value.length;
      voiceDraft = { start: caret, text: '' };
    }
    const before = textarea.value.slice(0, voiceDraft.start);
    const lead = before && !/\s$/.test(before) ? ' ' : '';
    const room = Math.max(0, 20_000 - (textarea.value.length - voiceDraft.text.length));
    const next = text ? (lead + text + (final ? ' ' : '')).slice(0, room) : '';
    textarea.setRangeText(next, voiceDraft.start, voiceDraft.start + voiceDraft.text.length, 'end');
    voiceDraft = final ? undefined : { start: voiceDraft.start, text: next };
    textarea.scrollTop = textarea.scrollHeight;
    saveDraft();
  }

  // ---------- Map geometry ----------
  // Each node is an isometric platform whose local origin is the centre of its top face. Platform width grows with
  // file count, the tower's layer count with files (or symbols for a file) on a log scale, and small cubes mark tests.
  const slabDepth = 7;
  const slabStep = 10;
  const rowGap = 46;

  function nodeSize(node) {
    const file = node.kind === 'file';
    const symbols = node.symbols?.length ?? 0;
    const magnitude = file ? symbols : node.files;
    const halfWidth = file ? 48 : Math.min(96, 52 + Math.log2(magnitude + 1) * 6);
    const layers = Math.max(1, Math.min(file ? 4 : 6, Math.round(Math.log2(magnitude + 1))));
    // Two-line label: the last path segment, then its parent folder with the counts.
    const separator = node.label.lastIndexOf('/');
    const name = separator > 0 ? node.label.slice(separator + 1) : node.label;
    const parent = separator > 0 ? node.label.slice(0, separator) : '';
    const label = name.length > 24 ? name.slice(0, 23) + '\u2026' : name;
    const extension = /\.([a-z0-9]+)$/i.exec(node.label)?.[1]?.toUpperCase();
    const counts = file ? (symbols || !extension ? plural(symbols, 'symbol') : `${extension} file`) : `${plural(node.files, 'file')}${node.tests ? ' \u00b7 ' + plural(node.tests, 'test') : ''}`;
    const prefix = parent.length > 18 ? '\u2026' + parent.slice(-17) : parent;
    const detail = prefix ? `${prefix} \u00b7 ${counts}` : counts;
    const pillWidth = Math.max(label.length * 8.6, detail.length * 6.4) + 26;
    const pillHeight = 40;
    const towerHalf = halfWidth * .34;
    const pillBottom = -(slabDepth + (layers - 1) * slabStep) - towerHalf * .5 - 10;
    const top = pillBottom - pillHeight;
    const bottom = halfWidth * .5 + 12;
    const half = Math.max(halfWidth, pillWidth / 2);
    const tests = node.tests ? Math.min(6, 1 + Math.floor(Math.log2(node.tests))) : 0;
    return { halfWidth, layers, label, detail, pillWidth, pillHeight, pillBottom, towerHalf, tests, top, bottom, width: half * 2, height: bottom - top, centerOffset: (top + bottom) / 2 };
  }

  function nodeFamily(id) {
    if (/^apps(\/|$)/.test(id))
      return 'app';
    if (/^(packages|libs|modules|crates|services|integrations)(\/|$)/.test(id))
      return 'package';
    return 'other';
  }

  // ---------- Map layout ----------

  function layout(view) {
    const key = view.scope + '\n' + view.nodes.map(node => node.id).join('\n');
    if (key === layoutKey)
      return;
    layoutKey = key;
    transform = undefined;
    const nodes = view.nodes.map((node, position) => {
      const angle = (position / Math.max(1, view.nodes.length)) * Math.PI * 2;
      const radius = 90 + view.nodes.length * 9;
      return { id: node.id, x: Math.cos(angle) * radius, y: Math.sin(angle) * radius * .72, dx: 0, dy: 0, size: nodeSize(node) };
    });
    const byId = new Map(nodes.map(node => [node.id, node]));
    if (view.scopeKind === 'file' && nodes.length) {
      nodes[0].x = 0;
      nodes[0].y = 0;
    }
    const links = view.edges.map(edge => ({ source: byId.get(edge.source), target: byId.get(edge.target), weight: Math.log2(edge.count + 1) }))
      .filter(link => link.source && link.target);
    const ideal = 230;
    for (let iteration = 0; iteration < 360; iteration++) {
      const cooling = 1 - iteration / 360;
      for (const node of nodes) {
        node.dx = -node.x * .045;
        node.dy = -node.y * .06;
      }
      for (let left = 0; left < nodes.length; left++) {
        for (let right = left + 1; right < nodes.length; right++) {
          const a = nodes[left];
          const b = nodes[right];
          let dx = a.x - b.x;
          let dy = a.y - b.y;
          const distance = Math.max(1, Math.hypot(dx, dy));
          const force = (ideal * ideal) / distance / distance;
          dx /= distance;
          dy /= distance;
          a.dx += dx * force * 1.3;
          a.dy += dy * force * 1.3;
          b.dx -= dx * force * 1.3;
          b.dy -= dy * force * 1.3;
        }
      }
      for (const link of links) {
        const dx = link.target.x - link.source.x;
        const dy = link.target.y - link.source.y;
        const distance = Math.max(1, Math.hypot(dx, dy));
        const force = (distance - ideal) / distance * .05 * link.weight;
        link.source.dx += dx * force;
        link.source.dy += dy * force;
        link.target.dx -= dx * force;
        link.target.dy -= dy * force;
      }
      for (const node of nodes) {
        if (view.scopeKind === 'file' && node === nodes[0])
          continue;
        const step = Math.min(28 * cooling + 2, Math.hypot(node.dx, node.dy));
        const length = Math.max(.001, Math.hypot(node.dx, node.dy));
        node.x += node.dx / length * step;
        node.y += node.dy / length * step;
      }
    }
    // Pack folder and area views into rows, keeping the force layout's relative order. Each row is packed by the nodes'
    // own widths, and the column count is the one whose packed result fits the canvas at the largest scale.
    const canvas = document.getElementById('canvas');
    const canvasWidth = Math.max(200, (canvas?.clientWidth || 1200) - 60);
    const canvasHeight = Math.max(200, (canvas?.clientHeight || 700) - 90);
    if (view.scopeKind !== 'file' && nodes.length > 3) {
      const columnGap = 34;
      const stagger = 22;
      const byHeight = nodes.slice().sort((left, right) => left.y - right.y || left.id.localeCompare(right.id));
      let best;
      for (let columns = 2; columns <= Math.min(nodes.length, 12); columns++) {
        const rows = [];
        for (let start = 0; start < byHeight.length; start += columns)
          rows.push(byHeight.slice(start, start + columns).sort((left, right) => left.x - right.x || left.id.localeCompare(right.id)));
        const widths = rows.map(row => row.reduce((sum, node) => sum + node.size.width, 0) + (row.length - 1) * columnGap);
        const above = rows.map(row => Math.max(...row.map(node => -node.size.top)));
        const below = rows.map(row => Math.max(...row.map(node => node.size.bottom)));
        const height = above.reduce((sum, value, index) => sum + value + below[index], 0) + (rows.length - 1) * rowGap;
        const scale = Math.min(canvasWidth / (Math.max(...widths) + stagger * 2), canvasHeight / height);
        if (!best || scale > best.scale + 1e-6)
          best = { scale, rows, widths, above, below, height };
      }
      let rowTop = -best.height / 2;
      best.rows.forEach((row, rowIndex) => {
        let left = -best.widths[rowIndex] / 2 + (rowIndex % 2 ? stagger : -stagger);
        const ground = rowTop + best.above[rowIndex];
        for (const node of row) {
          node.x = left + node.size.width / 2;
          node.y = ground;
          node.rowBottom = ground + best.below[rowIndex];
          left += node.size.width + columnGap;
        }
        rowTop = ground + best.below[rowIndex] + rowGap;
      });
    }
    // Resolve remaining card overlaps deterministically.
    for (let pass = 0; pass < 40; pass++) {
      let moved = false;
      for (let left = 0; left < nodes.length; left++) {
        for (let right = left + 1; right < nodes.length; right++) {
          const a = nodes[left];
          const b = nodes[right];
          const overlapX = (a.size.width + b.size.width) / 2 + 24 - Math.abs(a.x - b.x);
          const overlapY = (a.size.height + b.size.height) / 2 + 22 - Math.abs(a.y + a.size.centerOffset - b.y - b.size.centerOffset);
          if (overlapX > 0 && overlapY > 0) {
            moved = true;
            if (overlapX < overlapY) {
              const shift = overlapX / 2 * (a.x <= b.x ? -1 : 1);
              a.x += shift;
              b.x -= shift;
            } else {
              const shift = overlapY / 2 * (a.y + a.size.centerOffset <= b.y + b.size.centerOffset ? -1 : 1);
              a.y += shift;
              b.y -= shift;
            }
          }
        }
      }
      if (!moved)
        break;
    }
    positions = new Map(nodes.map(node => [node.id, node]));
  }

  function bounds() {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const node of positions.values()) {
      minX = Math.min(minX, node.x - node.size.width / 2);
      maxX = Math.max(maxX, node.x + node.size.width / 2);
      minY = Math.min(minY, node.y + node.size.top);
      maxY = Math.max(maxY, node.y + node.size.bottom);
    }
    return positions.size ? { minX, minY, maxX, maxY } : { minX: -100, minY: -100, maxX: 100, maxY: 100 };
  }

  function fitTransform() {
    const canvas = document.getElementById('canvas');
    const width = Math.max(200, canvas.clientWidth);
    const height = Math.max(200, canvas.clientHeight);
    const box = bounds();
    const scale = Math.min(1.2, Math.min((width - 60) / (box.maxX - box.minX + 1), (height - 90) / (box.maxY - box.minY + 1)));
    return { k: scale, x: width / 2 - (box.minX + box.maxX) / 2 * scale, y: (height - 40) / 2 - (box.minY + box.maxY) / 2 * scale };
  }

  function fit() {
    if (spatial())
      return window.moesisScene.fit();
    transform = fitTransform();
    applyTransform();
  }

  function applyTransform() {
    const group = document.getElementById('viewport');
    if (group && transform)
      group.setAttribute('transform', `translate(${transform.x} ${transform.y}) scale(${transform.k})`);
  }

  // ---------- Map rendering ----------
  function nodeClasses(node, highlight) {
    const classes = ['node'];
    if (node.external)
      classes.push('external');
    if (highlight?.findings.includes(node.id))
      classes.push('finding');
    else if (highlight?.impact.includes(node.id))
      classes.push('impact');
    if (highlight?.active.includes(node.id))
      classes.push('live');
    if (selection?.type === 'node' && selection.id === node.id)
      classes.push('selected');
    return classes.join(' ');
  }

  function badge(node, highlight) {
    for (const state of ['failed', 'stale', 'pending', 'verified'])
      if (highlight?.[state].includes(node.id))
        return state;
    return undefined;
  }

  function describeNode(node) {
    return `${node.label}, ${node.kind}, ${plural(node.files, 'file')}${node.tests ? ', ' + plural(node.tests, 'test') : ''}`;
  }

  function isoBox(parent, x, y, halfWidth, depth, className) {
    const halfHeight = halfWidth * .5;
    const group = element('g', { class: className }, parent);
    element('polygon', { class: 'side-left', points: `${x - halfWidth},${y} ${x},${y + halfHeight} ${x},${y + halfHeight + depth} ${x - halfWidth},${y + depth}` }, group);
    element('polygon', { class: 'side-right', points: `${x + halfWidth},${y} ${x},${y + halfHeight} ${x},${y + halfHeight + depth} ${x + halfWidth},${y + depth}` }, group);
    element('polygon', { class: 'face', points: `${x},${y - halfHeight} ${x + halfWidth},${y} ${x},${y + halfHeight} ${x - halfWidth},${y}` }, group);
    return group;
  }

  // Orthogonal route between two top-face centres. Rows connect through the gap below the upper node; nodes in the same
  // row connect directly when adjacent and otherwise pass below the row. `lane` separates parallel routes.
  function edgeRoute(source, target, lane) {
    const sameRow = Math.abs(source.y - target.y) < 24;
    if (sameRow) {
      const between = [...positions.values()].some(other => other !== source && other !== target && Math.abs(other.y - source.y) < 24
        && other.x > Math.min(source.x, target.x) && other.x < Math.max(source.x, target.x));
      if (!between)
        return [{ x: source.x, y: source.y + lane * .4 }, { x: target.x, y: target.y + lane * .4 }];
      const below = Math.max(source.rowBottom ?? source.y + source.size.bottom, target.rowBottom ?? target.y + target.size.bottom) + rowGap / 2 + lane;
      return [{ x: source.x, y: source.y }, { x: source.x, y: below }, { x: target.x, y: below }, { x: target.x, y: target.y }];
    }
    const upper = source.y < target.y ? source : target;
    const laneY = (upper.rowBottom ?? upper.y + upper.size.bottom) + rowGap / 2 + lane;
    return [{ x: source.x, y: source.y }, { x: source.x, y: laneY }, { x: target.x, y: laneY }, { x: target.x, y: target.y }];
  }

  function roundedPath(points, radius) {
    let path = `M ${points[0].x} ${points[0].y}`;
    for (let index = 1; index < points.length - 1; index++) {
      const previous = points[index - 1];
      const corner = points[index];
      const next = points[index + 1];
      const before = Math.min(radius, Math.hypot(corner.x - previous.x, corner.y - previous.y) / 2);
      const after = Math.min(radius, Math.hypot(next.x - corner.x, next.y - corner.y) / 2);
      const into = Math.max(1, Math.hypot(corner.x - previous.x, corner.y - previous.y));
      const out = Math.max(1, Math.hypot(next.x - corner.x, next.y - corner.y));
      path += ` L ${corner.x - (corner.x - previous.x) / into * before} ${corner.y - (corner.y - previous.y) / into * before}`;
      path += ` Q ${corner.x} ${corner.y} ${corner.x + (next.x - corner.x) / out * after} ${corner.y + (next.y - corner.y) / out * after}`;
    }
    const last = points.at(-1);
    return path + ` L ${last.x} ${last.y}`;
  }

  // Where a route first becomes visible: the platform's edge when leaving downward or sideways, the label when entering from above.
  function routeExit(place, toward) {
    const { halfWidth, top } = place.size;
    if (Math.abs(toward.y - place.y) < 1)
      return { x: place.x + Math.sign(toward.x - place.x) * halfWidth, y: place.y };
    return toward.y > place.y ? { x: place.x, y: place.y + halfWidth * .5 + 10 } : { x: place.x, y: place.y + top };
  }

  // ---------- 3D scene ----------
  let sceneRequested = false;
  function sceneReady() {
    // The flat map works without WebGL. Load the packaged 3D renderer only for
    // a visible, authorized map, never just to open the conversation.
    if (!model?.view || !model.trusted || saved.view !== 'map' || !mapHere() || depth('map') !== 'space')
      return false;
    if (!window.moesisScene && !sceneRequested) {
      sceneRequested = true;
      void import('./project-scene.js').catch(() => { /* Three.js is optional; keep the flat map. */ });
    }
    return Boolean(window.moesisScene?.available());
  }

  /** How the plan draws a picture: `space`, `flat` or `off`. */
  const depth = picture => model.pictures?.[picture] ?? 'off';

  function spatial() {
    return !saved.flat && sceneReady() && depth('map') === 'space';
  }

  const mapChrome = () => `<div class="legend" aria-hidden="true"><span><i class="swatch dep"></i>Dependency</span><span><i class="swatch impact"></i>Selected impact</span><span><i class="swatch pending"></i>Pending check</span><span><i class="swatch verified"></i>Verified current</span><span><i class="swatch live"></i>Agent at work</span></div>
      <p class="coverage-note">${plural(model.index.sources, 'source')} read &middot; ${plural(model.index.relationships, 'relationship')}${model.index.partial ? ' &middot; partial coverage' : ''}</p>
      <div class="inspector" id="inspector" hidden></div>`;

  function renderScene(canvas) {
    const view = model.view;
    const highlight = model.highlight;
    const impactPairs = new Set((highlight?.impactEdges ?? []).flatMap(([a, b]) => [a + '\n' + b, b + '\n' + a]));
    if (!canvas.querySelector(':scope > .scene')) {
      canvas.innerHTML = mapChrome() + '<p class="scene-hint" aria-hidden="true">Drag to orbit &middot; Shift-drag to move &middot; Scroll to zoom &middot; Double-click to open</p>';
    } else {
      canvas.querySelector('.coverage-note').innerHTML = `${plural(model.index.sources, 'source')} read &middot; ${plural(model.index.relationships, 'relationship')}${model.index.partial ? ' &middot; partial coverage' : ''}`;
    }
    window.moesisScene.show(canvas, {
      key: (model.project?.identity ?? '') + '\n' + view.scope,
      light: lightTheme(),
      ground: tones()?.ground,
      reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
      selected: selection?.type === 'node' ? selection.id : undefined,
      nodes: view.nodes.map(node => {
        const size = nodeSize(node);
        return {
          id: node.id, label: size.label, detail: size.detail, description: describeNode(node), external: Boolean(node.external), radius: size.halfWidth / 40, layers: size.layers + (node.kind === 'file' ? 0 : 1), tests: size.tests,
          impact: Boolean(highlight?.findings.includes(node.id) || highlight?.impact.includes(node.id)), state: badge(node, highlight), live: Boolean(highlight?.active.includes(node.id))
        };
      }),
      edges: view.edges.map(edge => ({ source: edge.source, target: edge.target, count: edge.count, impact: impactPairs.has(edge.source + '\n' + edge.target), edge }))
    }, {
      select(id) {
        selection = id ? { type: 'node', id } : undefined;
        renderScene(canvas);
      },
      drill(id) {
        const node = view.nodes.find(item => item.id === id);
        if (node && (node.kind !== 'file' || view.scope !== id)) {
          selection = undefined;
          post({ type: 'scope', scope: id });
        }
      },
      edge(edge) {
        selection = { type: 'edge', edge };
        renderInspector();
      }
    });
    renderInspector();
  }

  function renderMap(canvas) {
    if (spatial())
      return renderScene(canvas);
    const view = model.view;
    layout(view);
    canvas.innerHTML = '';
    const svg = element('svg', { role: 'group', 'aria-label': `Map of ${view.breadcrumbs.at(-1).label}. Use Tab to move between nodes, Enter to open, Space to select.` }, canvas);
    // Dense maps keep impact routes bright and quiet the remaining dependency lines.
    if (view.edges.length > 60)
      svg.classList.add('dense');
    const defs = element('defs', {}, svg);
    const glow = element('filter', { id: 'glow', x: '-50%', y: '-50%', width: '200%', height: '200%' }, defs);
    element('feGaussianBlur', { in: 'SourceGraphic', stdDeviation: 3.2, result: 'blur' }, glow);
    const merge = element('feMerge', {}, glow);
    element('feMergeNode', { in: 'blur' }, merge);
    element('feMergeNode', { in: 'SourceGraphic' }, merge);
    const viewport = element('g', { id: 'viewport' }, svg);
    const highlight = model.highlight;
    const impactPairs = new Set((highlight?.impactEdges ?? []).flatMap(([a, b]) => [a + '\n' + b, b + '\n' + a]));
    const edges = element('g', { class: 'edges' }, viewport);
    const impactLayer = element('g', { class: 'edges impact-layer' }, viewport);
    const maxCount = Math.max(1, ...view.edges.map(edge => edge.count));
    const dimmed = Boolean(highlight?.impact.length);
    view.edges.forEach((edge, position) => {
      const source = positions.get(edge.source);
      const target = positions.get(edge.target);
      if (!source || !target)
        return;
      const impact = impactPairs.has(edge.source + '\n' + edge.target);
      const lane = ((position % 5) - 2) * 4;
      const points = edgeRoute(source, target, lane);
      const path = roundedPath(points, 12);
      const strong = impact || edge.count / maxCount > .4;
      const layer = impact ? impactLayer : edges;
      for (const transform of strong ? ['translate(-1.3 -1.3)', 'translate(1.3 1.3)'] : ['translate(0 0)'])
        element('path', { d: path, class: `edge${impact ? ' impact' : ''}${dimmed && !impact ? ' dim' : ''}`, transform }, layer);
      if (impact)
        element('path', { d: path, class: 'edge-flow' }, layer);
      const dots = [routeExit(source, points[1]), routeExit(target, points.at(-2)), ...points.slice(1, -1)];
      for (const dot of dots)
        element('circle', { class: `edge-dot${impact ? ' impact' : ''}${dimmed && !impact ? ' dim' : ''}`, cx: dot.x, cy: dot.y, r: impact ? 2 : 1.5 }, layer);
      const hit = element('path', { d: path, class: 'edge-hit', tabindex: -1 }, layer);
      const title = element('title', {}, hit);
      title.textContent = `${edge.source} depends on ${edge.target}: ${escape(edge.count)} ${edge.kinds.join(', ')} relationship(s)`;
      hit.addEventListener('click', event => {
        event.stopPropagation();
        selection = { type: 'edge', edge };
        renderInspector();
      });
    });
    const nodes = element('g', {}, viewport);
    for (const node of view.nodes) {
      const place = positions.get(node.id);
      if (!place)
        continue;
      const geometry = place.size;
      const { halfWidth, towerHalf, pillWidth, pillHeight, pillBottom } = geometry;
      const group = element('g', { class: `${nodeClasses(node, highlight)} ${nodeFamily(node.id)}`, transform: `translate(${place.x} ${place.y})`, tabindex: 0, role: 'button', 'aria-label': describeNode(node), 'data-id': node.id }, nodes);
      const tip = element('title', {}, group);
      tip.textContent = `${node.id}\n${geometry.detail}`;
      isoBox(group, 0, 0, halfWidth, 10, 'platform');
      element('polygon', { class: 'rim', points: `0,${-halfWidth * .43} ${halfWidth * .86},0 0,${halfWidth * .43} ${-halfWidth * .86},0` }, group);
      for (let cube = 0; cube < geometry.tests; cube++)
        isoBox(group, halfWidth * .46 + (cube % 3) * 11 - 8, (Math.floor(cube / 3) * 8) - 2 + (cube % 3) * 2, 5, 5, 'cube');
      for (let layer = 0; layer < geometry.layers; layer++) {
        const crown = layer === geometry.layers - 1;
        const slab = isoBox(group, 0, -slabDepth - layer * slabStep, towerHalf, slabDepth, `slab${crown ? ' crown' : ''}`);
        if (crown && (highlight?.findings.includes(node.id) || highlight?.impact.includes(node.id)))
          slab.setAttribute('filter', 'url(#glow)');
      }
      element('rect', { class: 'pill', x: -pillWidth / 2, y: pillBottom - pillHeight, width: pillWidth, height: pillHeight, rx: 3 }, group);
      const label = element('text', { class: 'label', x: 0, y: pillBottom - pillHeight + 17, 'text-anchor': 'middle' }, group);
      label.textContent = geometry.label;
      const sub = element('text', { class: 'sub', x: 0, y: pillBottom - pillHeight + 32, 'text-anchor': 'middle' }, group);
      sub.textContent = geometry.detail;
      const state = badge(node, highlight);
      if (state)
        element('circle', { class: `badge ${state}`, cx: pillWidth / 2 - 2, cy: pillBottom - pillHeight + 2, r: 6 }, group);
      const select = () => {
        selection = { type: 'node', id: node.id };
        for (const other of nodes.querySelectorAll('.node.selected'))
          other.classList.remove('selected');
        group.classList.add('selected');
        renderInspector();
      };
      const drill = () => {
        if (node.kind !== 'file' || model.view.scope !== node.id) {
          selection = undefined;
          post({ type: 'scope', scope: node.id });
        }
      };
      group.addEventListener('click', event => {
        event.stopPropagation();
        select();
      });
      group.addEventListener('dblclick', event => {
        event.stopPropagation();
        drill();
      });
      group.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          drill();
        } else if (event.key === ' ') {
          event.preventDefault();
          select();
        }
      });
    }
    if (!transform)
      transform = fitTransform();
    applyTransform();
    let drag;
    svg.addEventListener('pointerdown', event => {
      if (event.target.closest('.node') || event.target.classList.contains('edge-hit'))
        return;
      drag = { x: event.clientX, y: event.clientY, start: { ...transform } };
      svg.setPointerCapture(event.pointerId);
      svg.classList.add('panning');
    });
    svg.addEventListener('pointermove', event => {
      if (!drag)
        return;
      transform = { ...drag.start, x: drag.start.x + event.clientX - drag.x, y: drag.start.y + event.clientY - drag.y };
      applyTransform();
    });
    svg.addEventListener('pointerup', () => {
      drag = undefined;
      svg.classList.remove('panning');
    });
    svg.addEventListener('wheel', event => {
      event.preventDefault();
      const rect = svg.getBoundingClientRect();
      const factor = Math.exp(-event.deltaY * .0015);
      const k = Math.min(4, Math.max(.15, transform.k * factor));
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      transform = { k, x: px - (px - transform.x) * (k / transform.k), y: py - (py - transform.y) * (k / transform.k) };
      applyTransform();
    }, { passive: false });
    svg.addEventListener('click', () => {
      selection = undefined;
      for (const other of svg.querySelectorAll('.node.selected'))
        other.classList.remove('selected');
      renderInspector();
    });
    canvas.insertAdjacentHTML('beforeend', `<div class="legend" aria-hidden="true"><span><i class="swatch dep"></i>Dependency</span><span><i class="swatch impact"></i>Selected impact</span><span><i class="swatch pending"></i>Pending check</span><span><i class="swatch verified"></i>Verified current</span><span><i class="swatch live"></i>Agent at work</span></div>
      <p class="coverage-note">${plural(model.index.sources, 'source')} read &middot; ${plural(model.index.relationships, 'relationship')}${model.index.partial ? ' &middot; partial coverage' : ''}</p>
      <div class="inspector" id="inspector" hidden></div>`);
    renderInspector();
  }

  function relationshipCounts(id) {
    const edges = model.view.edges;
    return { out: edges.filter(edge => edge.source === id).reduce((sum, edge) => sum + edge.count, 0), in: edges.filter(edge => edge.target === id).reduce((sum, edge) => sum + edge.count, 0) };
  }

  function renderInspector() {
    path.observe();
    const panel = document.getElementById('inspector');
    if (!panel)
      return;
    if (!selection) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    if (selection.type === 'edge') {
      const edge = selection.edge;
      panel.innerHTML = `<h3>${escape(edge.source)} &rarr; ${escape(edge.target)}</h3>
        <p>${plural(edge.count, 'relationship')} &middot; ${edge.kinds.map(escape).join(', ')}</p>
        ${edge.coverage.map(line => `<p class="muted">${escape(line)}</p>`).join('')}
        <p>Example: <button type="button" class="link" data-action="source" data-path="${escape(edge.example.path)}" data-line="${escape(edge.example.line)}">${escape(edge.example.path)}:${escape(edge.example.line)}</button> &rarr; ${escape(edge.example.target)}</p>`;
      return;
    }
    const node = model.view.nodes.find(item => item.id === selection.id);
    if (!node) {
      panel.hidden = true;
      return;
    }
    const counts = relationshipCounts(node.id);
    panel.innerHTML = `<h3>${escape(node.id)}</h3>
      <p class="muted">${escape(node.kind)} &middot; ${plural(node.files, 'file')} &middot; ${plural(node.tests, 'test')} &middot; depends on ${escape(counts.out)} &middot; used by ${escape(counts.in)} in this view</p>
      <div class="row">${node.kind === 'file' ? `<button type="button" class="secondary" data-action="source" data-path="${escape(node.id)}">Open source</button>` : ''}
      ${model.view.scope !== node.id ? `<button type="button" class="secondary" data-action="drill" data-scope="${escape(node.id)}">${node.kind === 'file' ? 'Show relationships' : 'Open'}</button>` : ''}</div>
      ${node.symbols.length ? `<div class="symbols" aria-label="Symbols">${node.symbols.map(symbol =>
      `<button type="button" class="link" data-action="source" data-path="${escape(node.id)}" data-line="${escape(symbol.line)}">${escape(symbol.name)} <span class="muted">:${escape(symbol.line)}</span></button>`).join('')}</div>` : ''}`;
  }

  function locate(path) {
    const { view } = model;
    return view?.nodes.find(node => node.id === path || path.startsWith(node.id + '/') || (view.scope === '(root files)' && node.id === path))?.id;
  }

  function focusPath(path) {
    leaveWatch();
    if (pictured(saved.view))
      return atlas.reveal(path);
    const id = locate(path);
    if (!id) {
      post({ type: 'scope', scope: '' });
      return;
    }
    selection = { type: 'node', id };
    if (saved.view === 'list')
      return renderCanvas();
    if (spatial()) {
      renderCanvas();
      window.moesisScene.focus(id);
      return;
    }
    const place = positions.get(id);
    const canvas = document.getElementById('canvas');
    if (place && transform) {
      transform = { ...transform, x: canvas.clientWidth / 2 - place.x * transform.k, y: canvas.clientHeight / 2 - place.y * transform.k };
    }
    renderCanvas();
    document.querySelector(`.node[data-id="${CSS.escape(id)}"]`)?.focus();
  }

  function renderList(canvas) {
    const view = model.view;
    const highlight = model.highlight;
    const row = node => {
      const counts = relationshipCounts(node.id);
      const state = badge(node, highlight);
      const impact = highlight?.findings.includes(node.id) || highlight?.impact.includes(node.id);
      return `<tr class="${impact ? 'impact' : ''}"><td><button type="button" class="link" data-action="drill" data-scope="${escape(node.id)}">${escape(node.id)}</button></td>
        <td>${escape(node.kind)}</td><td>${escape(node.files)}</td><td>${escape(node.tests)}</td><td>${escape(counts.out)}</td><td>${escape(counts.in)}</td>
        <td>${impact ? 'Affected' : ''}${state ? (impact ? ', ' : '') + escape(state) + ' check' : ''}</td></tr>`;
    };
    canvas.innerHTML = `<div class="list"><table><caption>${escape(view.breadcrumbs.at(-1).label)}: ${plural(view.nodes.length, 'node')}</caption>
      <thead><tr><th scope="col">Node</th><th scope="col">Kind</th><th scope="col">Files</th><th scope="col">Tests</th><th scope="col">Depends on</th><th scope="col">Used by</th><th scope="col">Objective</th></tr></thead>
      <tbody>${view.nodes.map(row).join('')}</tbody></table>
      <table><caption>Relationships</caption><thead><tr><th scope="col">From</th><th scope="col">To</th><th scope="col">Count</th><th scope="col">Type</th><th scope="col">Example</th><th scope="col">Coverage</th></tr></thead>
      <tbody>${view.edges.slice(0, 400).map(edge => `<tr><td>${escape(edge.source)}</td><td>${escape(edge.target)}</td><td>${escape(edge.count)}</td><td>${edge.kinds.map(escape).join(', ')}</td>
        <td><button type="button" class="link" data-action="source" data-path="${escape(edge.example.path)}" data-line="${escape(edge.example.line)}">${escape(edge.example.path)}:${escape(edge.example.line)}</button></td>
        <td>${edge.coverage.map(escape).join('<br>')}</td></tr>`).join('')}</tbody></table>
      <p class="muted">${escape(view.unresolved)}</p></div>`;
    if (selection?.type === 'node')
      canvas.querySelector(`button[data-scope="${CSS.escape(selection.id)}"]`)?.focus();
  }

  function renderStorage() {
    const page = document.getElementById('storage');
    page.hidden = !model.storageOpen;
    document.getElementById('stage').hidden = Boolean(model.storageOpen);
    if (!model.storageOpen)
      return;
    const { storage } = model;
    if (!storage) {
      page.innerHTML = '<div class="storage"><p class="muted">Reading storage locations&hellip;</p></div>';
      return;
    }
    const location = (title, path, owner, exists, extra = '') => `<div class="card"><div class="head"><span class="label">${title}</span>
      <span class="status ${exists ? 'passed' : 'not-run'}">${exists ? 'Present' : 'Not created yet'}</span></div>
      <code>${escape(path)}</code><p class="muted">${escape(owner)}</p>${extra}
      ${exists ? `<div class="actions"><button type="button" class="secondary" data-action="reveal" data-path="${escape(path)}">Open location</button></div>` : ''}</div>`;
    const sources = { default: 'default location', environment: 'environment override', setting: 'setting override' };
    const size = bytes => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} KB`;
    page.innerHTML = `<div class="storage"><div class="head"><h2 class="panel-title">Storage &amp; activity</h2>
      <button type="button" class="secondary" data-action="storage" data-open="false">Back to the conversation</button></div>
      ${location('Moesis home', storage.moesisHome.path, `Moesis preferences, client state and project references (${sources[storage.moesisHome.source]}). Client state: ${storage.moesisHome.client}`, storage.moesisHome.exists)}
      ${location('Alphanso home', storage.alphansoHome.path, `Independently owned Alphanso state (${sources[storage.alphansoHome.source]})`, storage.alphansoHome.exists)}
      ${storage.projectStore ? location(`Alphanso store for ${escape(model.project.name)}`, storage.projectStore.path, `Sessions, execution journal and evidence for project ${model.project.identity.slice(0, 12)}`, storage.projectStore.exists,
      `<p>${plural(storage.projectStore.sessions, 'session')} &middot; ${(storage.projectStore.bytes / 1024).toFixed(1)} KiB retained${storage.projectStore.unreadable ? ` &middot; ${escape(storage.projectStore.unreadable)} unreadable (left unchanged)` : ''}</p>`) : ''}
      ${location('Earlier extension objectives', storage.legacyStore.path, storage.legacyStore.owner, storage.legacyStore.exists,
        storage.legacyStore.objectives === undefined ? '<p class="muted">Objective count unavailable.</p>' : `<p>${plural(storage.legacyStore.objectives, 'objective')} retained &middot; ${escape(storage.legacyStore.inThisProject ?? 0)} in this project</p>`)}
      <div class="card"><span class="label">Comparison references</span><p>${plural(storage.comparisonReferences.count, 'saved comparison')} in ${escape(storage.comparisonReferences.mechanism)} (${escape(storage.comparisonReferences.owner)})</p></div>
      ${location('Moesis desktop data', storage.desktop.path, storage.desktop.owner, storage.desktop.exists)}
      <h3>What is kept</h3>
      ${(storage.areas ?? []).map(area => `<div class="card"><div class="head"><span class="label">${escape(area.label)}</span>
        <span class="status ${area.kind === 'durable' ? 'historical' : 'not-run'}">${area.kind === 'durable' ? 'Durable' : 'Disposable'}</span></div>
        <code>${escape(area.path)}</code><p class="muted">${escape(area.note)}</p>
        <p>${area.exists ? `${size(area.bytes)}${area.partial ? ' or more' : ''} &middot; ${plural(area.files, 'file')}` : 'Not created yet'}</p>
        ${area.kind === 'disposable' && area.exists ? (clearing === area.id
            ? `<div class="approval" role="group" aria-label="Clear ${escape(area.label)}"><span>Delete ${size(area.bytes)} from this folder? Nothing else is touched.</span>
            <div class="actions"><button type="button" class="primary" data-action="clear-confirm" data-id="${escape(area.id)}">Delete</button><button type="button" class="secondary" data-action="clear-cancel">Cancel</button></div></div>`
            : `<div class="actions"><button type="button" class="secondary" data-action="clear-ask" data-id="${escape(area.id)}">Clear&hellip;</button></div>`) : ''}</div>`).join('')}
      <div class="card"><span class="label">Credentials</span><p>${escape(storage.credentials)}</p></div>
      <div class="banner warn">${escape(storage.migration)}</div>
      <h3>Activity in this project</h3>
      ${model.sessions.length ? `<div class="timeline">${model.sessions.map(item => `<div class="card"><div class="head"><button type="button" class="link" data-action="session" data-id="${escape(item.id)}">${escape(item.objective)}</button>
        <span class="muted">${escape(time(item.updatedUtc))}</span></div>${item.running ? '<span class="status running">Check running</span>' : ''}</div>`).join('')}</div>` : '<p class="muted">No sessions retained for this project.</p>'}
      ${model.session ? `<div class="actions"><button type="button" class="secondary" data-action="evidence" data-path="${escape(model.session.file)}">Inspect retained evidence for this objective</button></div>` : ''}
    </div>`;
  }

  function renderCanvas() {
    const canvas = document.getElementById('canvas');
    if (!views().length) {
      atlas.hide();
      watch.hide();
      canvas.innerHTML = nothingOpen();
      return;
    }
    const pictures = pictured(saved.view);
    if (!pictures)
      atlas.hide();
    if (!watched(saved.view))
      watch.hide();
    const empty = text => {
      canvas.innerHTML = `<div class="storage"><p class="muted">${text}</p></div>`;
    };
    if (!model.project)
      return empty('Open a local folder in VS Code to see its project map.');
    if (!model.trusted)
      return empty('Trust this workspace to let Alphanso read the project. Nothing is indexed until then.');
    if (!model.view)
      return empty(model.indexError ? escape(model.indexError) : 'Indexing the project&hellip;');
    if (watched(saved.view)) {
      renderWatch();
      return path.observe();
    }
    if (pictures)
      atlas.show(canvas, { activity: (model.activity?.edits ?? []).filter(item => Date.now() - Date.parse(item.at) < 120_000).map(({ agent, path }) => ({ agent, path })), identity: model.index.identity, pictures: model.pictures, project: model.project.identity, view: saved.view });
    else if (saved.view === 'list')
      renderList(canvas);
    else
      renderMap(canvas);
    showRuns();
    path.observe();
  }

  // ---------- Width of the map ----------
  const narrowestMap = 250;
  const narrowestTalk = 380;

  const stageWidth = () => document.getElementById('stage').clientWidth;
  const widestMap = () => Math.max(narrowestMap, stageWidth() - narrowestTalk - 1);
  const boundedMap = width => Math.round(Math.min(widestMap(), Math.max(narrowestMap, width)));
  const usualMap = () => Math.round(stageWidth() * .46);

  /** Applies the chosen width within the space there is now. The choice itself stays, so a wider window brings it back. */
  function drawDivider(width = resizing?.width ?? model?.mapWidth ?? usualMap()) {
    const stage = document.getElementById('stage');
    const divider = document.getElementById('divider');
    const shown = boundedMap(width);
    stage.style.setProperty('--map', `${shown}px`);
    divider.classList.toggle('mac', navigator.platform.startsWith('Mac'));
    divider.classList.toggle('narrowest', shown <= narrowestMap);
    divider.classList.toggle('widest', shown >= widestMap());
    const { delay, size } = model?.sash ?? {};
    if (size) {
      divider.style.setProperty('--sash-size', `${size}px`);
      divider.style.setProperty('--sash-line', `${Math.min(8, size)}px`);
      divider.style.setProperty('--sash-delay', `${delay}ms`);
    }
    for (const [name, value] of [['aria-valuemin', narrowestMap], ['aria-valuemax', widestMap()], ['aria-valuenow', shown], ['aria-valuetext', `${shown} pixels`]])
      divider.setAttribute(name, String(value));
    return shown;
  }

  function keepWidth(width) {
    model.mapWidth = width;
    drawDivider();
    post({ type: 'mapWidth', width });
    if (model.view && saved.view === 'map' && !spatial())
      fit();
    else if (pictured(saved.view))
      atlas.redraw();
  }

  function bindDivider() {
    const divider = document.getElementById('divider');
    divider.addEventListener('pointerdown', event => {
      if (event.button)
        return;
      const start = document.getElementById('map').getBoundingClientRect().width;
      resizing = { moved: false, start, width: start, x: event.clientX };
      divider.setPointerCapture(event.pointerId);
      divider.classList.add('dragging');
    });
    divider.addEventListener('pointermove', event => {
      if (!resizing)
        return;
      const distance = resizing.x - event.clientX;
      resizing.moved ||= Math.abs(distance) > 2;
      if (resizing.moved)
        resizing.width = drawDivider(resizing.start + distance);
    });
    const finish = () => {
      const { moved, width } = resizing ?? {};
      resizing = undefined;
      divider.classList.remove('dragging');
      if (moved)
        keepWidth(width);
    };
    divider.addEventListener('pointerup', finish);
    divider.addEventListener('lostpointercapture', finish);
    divider.addEventListener('dblclick', () => keepWidth(undefined));
    divider.addEventListener('keydown', event => {
      const now = document.getElementById('map').getBoundingClientRect().width;
      const step = event.shiftKey ? 64 : 16;
      const moves = { ArrowLeft: now + step, ArrowRight: now - step, End: narrowestMap, Enter: undefined, Home: widestMap() };
      if (!Object.hasOwn(moves, event.key))
        return;
      event.preventDefault();
      keepWidth(moves[event.key] === undefined ? undefined : boundedMap(moves[event.key]));
    });
  }

  // ---------- Conversation and evidence ----------
  const agentName = () => model.composer?.agentId ? model.composer.profileLabel : undefined;

  /** What is known about the project while nothing was written yet. */
  /** Work that the developer asked for again and again, as a skill. The exact file shows first, and one press creates it. */
  function skillCard(offer) {
    const { commands, id, path: file, reason, text, title } = offer;
    return `<section class="skill-card" aria-label="Proposed skill">${icons.svg('skill', 18)}<div><strong>Make a skill of this: ${escape(title)}</strong><p>${escape(reason)} A skill keeps ${commands.length ? `your words and the ${plural(commands.length, 'command')} that ended well here` : 'your words'}, so your agent knows what to do the next time.</p>
      <details data-key="skill-${escape(id)}"><summary>Read the exact file</summary><p class="muted"><code>${escape(file)}</code></p><pre class="step-output" tabindex="0"><code>${escape(text)}</code></pre></details>
      <div class="actions"><button type="button" class="primary" data-action="skill" data-create="true" data-id="${escape(id)}">Create this file</button><button type="button" class="link" data-action="skill" data-create="false" data-id="${escape(id)}">Not this one</button></div></div></section>`;
  }

  /** The objectives whose whole text is shown in the list. */
  const unfolded = new Set();

  function objectiveRow({ id, objective, updatedUtc }) {
    const full = unfolded.has(id);
    return `<li class="${full ? 'full' : ''}" data-k="objective-${escape(id)}"><button type="button" class="unfold" data-action="unfold" data-id="${escape(id)}" aria-expanded="${full}" aria-label="${full ? 'Show less' : 'Show the whole text'}" title="${full ? 'Show less' : 'Show the whole text'}">${icons.svg('chevron', 14)}</button><span class="words">${escape(objective)}</span><button type="button" class="secondary open" data-action="session" data-id="${escape(id)}" aria-label="Open ${escape(objective.slice(0, 80))}">Open</button><time class="date" datetime="${escape(updatedUtc)}">${escape(time(updatedUtc))}</time></li>`;
  }

  /** The arrow is there only for a text that does not fit on its line. */
  function foldable() {
    for (const row of document.querySelectorAll('.objectives li')) {
      const words = row.querySelector('.words');
      row.querySelector('.unfold').hidden = !row.classList.contains('full') && words.clientWidth > 0 && words.scrollWidth <= words.clientWidth;
    }
  }

  function welcome() {
    if (!model.project)
      return '<div class="welcome"><p class="muted">Open a local folder in VS Code. Moesis works on its saved files.</p></div>';
    const { composer, index, sessions } = model;
    const changes = !index ? '' : !index.gitAvailable ? '<p class="muted">Git status is unavailable for this folder.</p>' : !index.changes.length ? '<p class="muted">No pending change.</p>'
      : `<ul class="plain">${index.changes.slice(0, 12).map(change => `<li><button type="button" class="link" data-action="focus" data-path="${escape(change.path)}">${escape(change.path)}</button><span class="muted">${escape(change.status)}</span></li>`).join('')}</ul>`;
    const missing = composer && !composer.agentCount;
    return `<div class="welcome">${missing ? `<div class="banner warn"><p>No coding agent was found on this computer. Install the one that you want to use, name the command that starts it, or connect a provider with your own key.</p><div class="actions">${turn.button('Create provider', 'palette', { primary: true, data: { id: 'providers' } })}${turn.button('Open Coding agents', 'palette', { data: { id: 'agents' } })}</div></div>` : ''}
      <h2>What would you like to work on?</h2>
      ${missing ? '' : `<p><strong class="answers-next" data-k="answers-${escape(agentName() ?? '')}">${escape(agentName() || 'Your selected provider')}</strong> does the work with the account, tools and permissions that it has. Afterwards Alphanso shows what changed, what depends on it and what is still unverified.</p>`}
      ${index ? `<p class="muted">${plural(index.files, 'file')} and ${plural(index.relationships, 'relationship')} read${index.partial ? ', with partial coverage' : ''}.</p>` : ''}
      ${index ? `<h3>Pending changes</h3>${changes}` : ''}
      ${model.skills?.length ? `<h3>Work that repeats</h3>${model.skills.map(skillCard).join('')}` : ''}
      ${sessions?.length ? `<h3>Continue an earlier objective</h3><p class="muted">Each one keeps its conversation, changes and checks. Inside it, Objectives at the top brings you back here.</p><ul class="objectives">${sessions.slice(0, 8).map(objectiveRow).join('')}</ul>` : ''}</div>`;
  }

  /** Replaces the contents of a panel only when they differ, with the open sections, the control in use and typed text kept. */
  // Reconcile only locally rendered, escaped fragments. Operations own their disclosure state.
  function patchChildren(parent,desired){
    const key = node=>node.nodeType===1 ? node.getAttribute('data-k') || node.getAttribute('id') : null
    const before=Array.from(parent.childNodes)
    const index=new Map(before.filter(key).map(n=>[key(n),n]))
    let cursor=parent.firstChild
    for(const src of Array.from(desired.childNodes)){
      const k=key(src)
      let dst=k?index.get(k):cursor
      if(!dst || key(dst)!==k || dst.nodeType!==src.nodeType || dst.nodeName!==src.nodeName){
        dst=document.importNode(src, true)
        parent.insertBefore(dst,cursor)
      }else{
        if(dst!==cursor) {
          if (parent.moveBefore && dst.isConnected)
            parent.moveBefore(dst,cursor)
          else
            parent.insertBefore(dst,cursor)
        }
        if(dst.nodeType===3){
          const value=src.nodeValue
          if(value!==dst.nodeValue) {
            if(value.startsWith(dst.nodeValue))dst.appendData(value.slice(dst.nodeValue.length))
            else dst.nodeValue=value
          }
        }else if(dst.nodeType===1){
          // Local disclosures belong to the person reading this operation.
          const keep=a=>dst.nodeName==='DETAILS' && a==='open'
          for(const name of dst.getAttributeNames())if(!keep(name)&&!src.hasAttribute(name))dst.removeAttribute(name)
          for(const name of src.getAttributeNames())if(!keep(name)&&dst.getAttribute(name)!==src.getAttribute(name))
            dst.setAttribute(name,src.getAttribute(name))
          patchChildren(dst,src)
        }
      }
      cursor=dst.nextSibling
    }
    while(cursor){const next=cursor.nextSibling;parent.removeChild(cursor);cursor=next}
  }

  function redraw(panel, html) {
    const scope = JSON.stringify([model.project?.identity, model.session?.id]);
    const same = panel.dataset.scope === scope && panel.dataset.objective === (model.session?.id ?? '');
    if (same && panel.drawn === html)
      return false;
    panel.dataset.scope = scope;
    const place = same ? readingPlace(panel) : undefined;
    const typed = same ? unsavedDecisions(panel) : undefined;
    panel.drawn = html;
    panel.dataset.objective = model.session?.id ?? '';
    if (panel.id === 'messages' || panel.id === 'live') {
      const incoming = document.createElement('template');
      incoming.innerHTML = html;
      if (panel.id === 'messages') {
        const pending = optimistic;
        const last = incoming.content.querySelector('.message:last-child');
        if (pending && pending.request.project === model.project.identity &&
            last && last.dataset.message !== pending.before && last.querySelector('.asked p')?.textContent === pending.request.text.trim()) {
          pending.item.dataset.k = last.dataset.k;
          optimistic = undefined;
        } else if (pending && pending.request.project === model.project.identity && pending.request.session === model.session?.id)
          incoming.content.append(pending.item.cloneNode(true));
        else
          optimistic = undefined;
        const active = document.querySelector('#live > [data-k]');
        const target = active && [...incoming.content.querySelectorAll('.run[data-k]')].find(row => row.dataset.k === active.dataset.k);
        if (same && target) {
          const message = [...panel.children].find(row => row.dataset.k === target.parentElement.dataset.k);
          if (message && message.moveBefore)
            message.moveBefore(active, null);
          else if (message)
            message.append(active);
        }
      }
      if (!same && ![...panel.children].some(item => item.dataset.k?.startsWith('message-') && item === optimistic?.item) && !panel.querySelector('.message:not([data-message])'))
        panel.replaceChildren();
      patchChildren(panel, incoming.content);
    } else
      panel.innerHTML = html;
    for (const section of panel.querySelectorAll('details[data-key]'))
      section.open = toggled.get(`${model.session?.id} ${section.dataset.key}`) ?? section.open;
    restorePlace(panel, place);
    if (typed)
      restoreDecisions(panel, typed, model.session?.review?.decisions ?? []);
    return true;
  }

  function selecting() {
    const chosen = document.getSelection();
    return pressing || Boolean(chosen && !chosen.isCollapsed && document.getElementById('live')?.contains(chosen.anchorNode));
  }

  /** Whether the page is on its way to the end, because the reader asked for it. */
  let returning = false;

  function toLatest() {
    const conversation = document.getElementById('conversation');
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    returning = !still;
    // The button goes away at the end, so the keyboard stays with the conversation.
    conversation.focus({ preventScroll: true });
    conversation.scrollTo({ top: conversation.scrollHeight, behavior: still ? 'instant' : 'smooth' });
  }

  /** Runs a change of the conversation and keeps its end in view when the reader was at the end. */
  function following(change, always = false) {
    const scroller = document.getElementById('conversation');
    // Only follow an actual end position. A resize can put a reader partway through the last message.
    const atEnd = always || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 3;
    change();
    if (atEnd)
      scroller.scrollTop = scroller.scrollHeight;
  }

  /** The message that is on its way. It is drawn again many times a second, apart from everything else. */
  let pendingFrame;
  /** The notice of Alphanso that the developer put away in this run. */
  let dismissedAdvice;
  /** The switch is visible as soon as somebody else is chosen, before a message leaves. */
  let chosenFirst;
  function nextAnswerer() {
    if (!model.session) {
      // A new objective has nothing to pass on. The line only confirms who was chosen since the page opened.
      const now = agentName();
      if (now && chosenFirst?.project !== model.project?.identity)
        chosenFirst = { project: model.project?.identity, agent: now };
      return now && chosenFirst.agent !== now ? turn.live.next({ empty: true, from: chosenFirst.agent, to: now }) : '';
    }
    chosenFirst = undefined;
    const from = model.session.turn?.messages.length ? model.composer?.handoffFrom : undefined;
    return from ? turn.live.next({ from, to: model.composer.profileLabel, without: !handoffFrom() }) : '';
  }

  function renderLive() {
    const { session } = model;
    const live = session?.turn?.live;
    const panel = document.getElementById('live');
    if (!selecting())
      following(() => redraw(panel, live ? turn.live(live, { answer: live.state === 'local' && !session.turn.messages.at(-1)?.release ? results.answer(session) : '', dismissed: dismissedAdvice }) : nextAnswerer()));
    redraw(document.getElementById('context-meter'), turn.live.meter(session?.turn?.meter, live, session?.room));
    for (const clock of panel.querySelectorAll('time[data-began]'))
      clock.textContent = turn.duration(Date.now() - Date.parse(clock.dataset.began));
    const request = document.getElementById('request');
    const asked = live?.state === 'asking' ? live.ticket : '';
    if ((request.dataset.ticket ?? '') !== asked) {
      request.dataset.ticket = asked;
      request.innerHTML = turn.request(live);
      if (asked) {
        const form = request.querySelector('.request');
        if (form)
          questionPage(form);
      }
      if (asked && document.activeElement === document.body)
        request.querySelector('.request')?.focus();
    }
    const status = !session || !live ? announced && session?.turn?.messages.at(-1)?.runs.length ? (session.turn.messages.at(-1).runs.at(-1).agent || 'Agent') + ' finished.' : '' : `${live.ticket}${live.state}`;
    if (status !== announced) {
      announced = live ? status : '';
      document.getElementById('announce').textContent = live ? turn.nowText(live) : status;
    }
    renderFeedback();
  }

  function renderNotices() {
    const overlaps = (model.activity?.overlaps ?? []).slice(0, 3).map(({ edits, path }) =>
      `<div class="banner warn" role="status">${escape([...new Set(edits.map(item => item.agent))].join(' and '))} edited the same file within half an hour: <button type="button" class="link" data-action="focus" data-path="${escape(path)}">${escape(path)}</button>${new Set(edits.map(item => item.agent)).size === 1 ? ' in two objectives' : ''}. Look at it before you go on.</div>`);
    document.getElementById('notices').innerHTML = [model.busy && !ask.busy && `<div class="banner">${escape(model.busy)}</div>`, model.error && `<div class="banner error" role="alert">${escape(model.error)}</div>`,
    model.notice && `<div class="banner" role="status">${escape(model.notice)}</div>`, ...overlaps].filter(Boolean).join('');
  }

  /** The message whose turn is at the top of the conversation: the last one that has scrolled out above it. */
  function readingMessage() {
    const rows = [...document.querySelectorAll('#messages > .message[data-message]')];
    const edge = document.getElementById('conversation').getBoundingClientRect().top + 4;
    let at = 0;
    for (const [position, row] of rows.entries()) {
      const asked = row.querySelector(':scope > .asked');
      if (asked && asked.getBoundingClientRect().bottom <= edge)
        at = position;
    }
    return { at, row: rows[at], total: rows.length };
  }

  /** The banner is a ladder. It names the first message until that scrolls away, then the one that took its place. */
  function drawBanner() {
    const rung = document.querySelector('#objective-title .rung');
    if (!rung)
      return;
    const { session } = model ?? {};
    const reading = session && saved.part !== 'evidence' ? readingMessage() : undefined;
    const text = !session ? model?.project ? 'New objective' : 'No project'
      : reading?.row && reading.at ? reading.row.querySelector(':scope > .asked p')?.textContent ?? session.title : session.title;
    if (rung.textContent !== text)
      rung.textContent = text;
    rung.dataset.message = reading?.row?.dataset.message ?? '';
    rung.disabled = !reading?.row;
    rung.title = reading?.row ? text + '\nGo to the start of this message' : '';
    const count = reading && reading.total > 1 ? (reading.at + 1) + ' / ' + reading.total : '';
    const counter = rung.nextElementSibling;
    if (counter.textContent !== count)
      counter.textContent = count;
  }

  function renderTalk() {
    const { session } = model;
    const tab = session ? saved.part : 'conversation';
    drawBanner();
    document.getElementById('handoff').innerHTML = session ? turn.handoff(session.handoff) : '';
    document.getElementById('tabs').hidden = !session;
    document.getElementById('go-home').hidden = !session;
    for (const name of ['conversation', 'evidence']) {
      const button = document.getElementById(`tab-${name}`);
      button.setAttribute('aria-selected', String(tab === name));
      button.tabIndex = tab === name ? 0 : -1;
      document.getElementById(name).hidden = tab !== name;
    }
    renderNotices();
    const points = session ? results.openPoints(session) : 0;
    const count = document.getElementById('open-points');
    count.hidden = !points;
    count.textContent = points;
    count.title = `${plural(points, 'requirement')} or checks still open`;
    const messages = document.getElementById('messages');
    const latest = session?.investigations.at(-1)?.id ?? '';
    following(() => {
      redraw(messages, session?.turn ? turn.messages({
        forgetting, live: session.turn.live, messages: session.turn.messages, result: results.card(session.turn.report, session.turn.reporting), savedAnswers: session.savedAnswers, to: agentName()
      }) : session ? '<p class="muted">This objective holds no message.</p>' : welcome());
    }, messages.dataset.objective !== session?.id && Boolean(session));
    foldable();
    const showFinding = messages.dataset.latest !== latest && session?.turn?.messages.at(-1)?.release;
    messages.dataset.latest = latest;
    renderLive();
    drawBanner();
    if (showFinding)
      messages.lastElementChild?.querySelector('.release-result')?.scrollIntoView({ block: 'start' });
    if (session?.investigations.length && tab === 'evidence')
      redraw(document.getElementById('evidence'), results.evidence(session, { draft: criterion, savedSection: turn.saved(session), context: turn.contextReceipt }));
    showSaved();
  }

  /** Brings the answer that was chosen in the sidebar into view, once for each choice. */
  function showSaved() {
    const { reveal, session } = model;
    if (!reveal || !session || revealed === reveal.ticket)
      return;
    revealed = reveal.ticket;
    const here = session.turn?.messages.some(message => message.runs.some(run => run.answer?.id === reveal.id));
    if (saved.part !== (here ? 'conversation' : 'evidence'))
      chooseTab(here ? 'conversation' : 'evidence');
    const answer = document.querySelector(`.scroller:not([hidden]) [data-answer="${CSS.escape(reveal.id)}"]`);
    for (let section = answer?.closest('details'); section; section = section.parentElement.closest('details'))
      section.open = true;
    answer?.scrollIntoView({ block: 'start' });
    answer?.focus({ preventScroll: true });
  }

  /** The control in use, so drawing the page again does not lose the reader. */
  function readingPlace(panel) {
    const active = panel.contains(document.activeElement) ? document.activeElement : undefined;
    if (!active)
      return undefined;
    const { action, id, path, step } = active.dataset;
    return { control: action && { action, id, path, step }, field: active.id, start: active.selectionStart, end: active.selectionEnd };
  }

  function restorePlace(panel, place) {
    if (!place)
      return;
    const field = place.field && panel.querySelector(`#${CSS.escape(place.field)}`);
    const same = field || place.control && [...panel.querySelectorAll('[data-action]')].find(item => !item.disabled && Object.entries(place.control).every(([key, value]) => item.dataset[key] === value));
    same?.focus({ preventScroll: true });
    if (field && place.start !== undefined && place.start !== null)
      field.setSelectionRange(place.start, place.end);
  }

  /** What the developer has typed in the decision forms and not saved, and where the cursor is. */
  function unsavedDecisions(panel) {
    const section = panel.querySelector('.operator-decisions');
    if (!section)
      return undefined;
    const forms = [...section.querySelectorAll('[data-decision]')].map(form => {
      const note = form.querySelector('textarea'), watch = form.querySelector('input[name="watch"]');
      const field = [note, watch].find(item => item === document.activeElement);
      return {
        id: form.dataset.decision, text: note.value, watch: watch.value, scope: form.querySelector('input[name="decision-scope"]:checked')?.value,
        changed: note.value !== note.defaultValue || watch.value !== watch.defaultValue,
        cursor: field && { watch: field === watch, start: field.selectionStart, end: field.selectionEnd }
      };
    });
    return { open: section.open, forms };
  }

  /** Puts unsaved decisions back after the panel is redrawn. A new decision that is now on the list was saved, so its form stays empty. */
  function restoreDecisions(panel, unsaved, decisions) {
    const section = panel.querySelector('.operator-decisions');
    if (!section)
      return;
    section.open = unsaved.open;
    for (const form of section.querySelectorAll('[data-decision]')) {
      const earlier = unsaved.forms.find(item => item.id === form.dataset.decision);
      if (!earlier)
        continue;
      const note = form.querySelector('textarea'), watch = form.querySelector('input[name="watch"]');
      const recorded = !earlier.id && decisions.some(item => item.text === earlier.text.trim() &&
        item.scope === earlier.scope && (item.watch ?? '') === earlier.watch.trim());
      if (!recorded) {
        if (earlier.changed) {
          note.value = earlier.text;
          watch.value = earlier.watch;
        }
        for (const choice of form.querySelectorAll('input[name="decision-scope"]'))
          choice.checked = choice.value === earlier.scope;
      }
      if (earlier.cursor) {
        const field = earlier.cursor.watch ? watch : note;
        field.focus({ preventScroll: true });
        field.setSelectionRange(earlier.cursor.start, earlier.cursor.end);
      }
    }
  }

  function render() {
    if (!model)
      return;
    if (!shellBuilt)
      buildShell();
    document.body.classList.toggle('map-away', model.pane === 'conversation');
    settleView();
    renderHeader();
    if (!mapOnly) {
      renderComposer();
      renderTalk();
      renderStorage();
      if (!resizing)
        drawDivider();
    }
    if (mapHere()) {
      renderViews();
      try {
        renderCanvas();
      } catch {
        document.getElementById('canvas').innerHTML = '<div class="storage"><p class="muted">The map could not be drawn. The conversation and its evidence are still here.</p></div>';
      }
      if (model.target && targeted !== model.target.ticket && model.view && views().length) {
        targeted = model.target.ticket;
        focusPath(model.target.path);
      }
    }
    renderWork();
    renderLoading();
  }

  // The top line shows while an investigation runs or the project map is still being read.
  function renderLoading() {
    const reading = Boolean(model.project && model.trusted && !model.view && !model.indexError);
    const line = document.getElementById('top-progress');
    line.hidden = !model.busy && !reading;
    line.setAttribute('aria-label', model.busy || 'Reading the project');
  }

  window.addEventListener('message', event => {
    const message = event.data;
    if (message?.type === 'deck') {
      if (message.id === staging?.id) {
        const field = document.getElementById('objective');
        if (message.accepted && model.session?.id === staging.session && ask.revision === staging.revision && field.value === staging.text) {
          field.value = '';
          field.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('on-deck').open = true;
        }
        staging = undefined;
      }
      deckNotice(message.accepted ? '' : 'Change declined. Check the current turn and the 12-item limit.');
      renderFeedback();
      return;
    }
    if (message?.type === 'contextPreview')
      return ask.displayPreview(message);
    if (message?.type === 'submitted' && optimistic?.request.requestId === message.requestId && !message.accepted) {
      optimistic.item.remove();
      optimistic = undefined;
    }
    if (message?.type === 'model') {
      const previousProject = model?.project?.identity;
      const previousSession = model?.session?.id;
      model = message.model;
      if (model.colors)
        document.body.dataset.colors = model.colors;
      if (model.project?.identity !== previousProject) {
        layoutKey = '';
        selection = undefined;
        path.reset();
      }
      if (model.session?.id !== previousSession) {
        criterion = { check: '', text: '' };
        approving = forgetting = undefined;
      }
      if (forgetting && !model.session?.turn?.messages.some(item => item.runs.some(run => run.id === forgetting && run.answer)))
        forgetting = undefined;
      saved = Object.assign(saved, message.state ?? {});
      if (switching && (model.error || (model.plan?.choices?.viewing ?? null) === switching.id)) {
        clearTimeout(switching.timer);
        switching = undefined;
      }
      persist();
      render();
      ask.sync();
      if (entering && shellBuilt) {
        enterComposer(entering);
        entering = undefined;
      }
    } else if (message?.type === 'turn') {
      const { session } = model ?? {};
      if (shellBuilt && !mapOnly && session?.turn && session.id === message.session && model.project.identity === message.project) {
        session.turn.live = message.live;
        pendingFrame ??= requestAnimationFrame(() => {
          pendingFrame = undefined;
          renderLive();
          renderAgents();
          if (saved.part === 'evidence' && model.session?.investigations.length)
            redraw(document.getElementById('evidence'), results.evidence(model.session, { draft: criterion, savedSection: turn.saved(model.session), context: turn.contextReceipt }));
        });
        if (message.runs && model.activity) {
          model.activity.runs = message.runs;
          showRuns();
        }
      }
    } else if (message?.type === 'workflow') {
      if (model?.runsAvailable && !mapOnly && model.project?.identity === message.project && model.session?.id === message.session) {
        model.workflow = message.workflow;
        renderAgents();
      }
    } else if (message?.type === 'travel') {
      if (shellBuilt && mapHere())
        path.travel(message.by);
    } else if (message?.type === 'agents') {
      if (model?.activity && model.project?.identity === message.project) {
        model.activity.runs = message.runs;
        showRuns();
      }
    } else if (message?.type === 'live') {
      watch.receive(message);
    } else if (message?.type === 'atlas') {
      atlas.receive(message);
    } else if (message?.type === 'focusComposer') {
      if (shellBuilt)
        enterComposer(message);
      else
        entering = message;
    } else if (message?.type === 'voice') {
      voiceEvent(message);
    }
  });
  // VS Code changes the theme class in place; the map has its own lights and is drawn again for them.
  const lightTheme = () => document.body.classList.contains('vscode-light') || document.body.classList.contains('vscode-high-contrast-light');
  /** What the pictures are drawn on. Undefined leaves them the colours of Moesis. */
  const tones = () => {
    if (!editorColors())
      return undefined;
    const style = getComputedStyle(document.body);
    const [ground, ink, muted] = ['--surface', '--text', '--muted'].map(name => style.getPropertyValue(name).trim());
    return { ground, ink, muted };
  };
  const themeKey = () => JSON.stringify([lightTheme(), tones()]);
  let shownTheme = themeKey();
  new MutationObserver(() => {
    if (shellBuilt && !mapOnly)
      grow();
    if (shownTheme === themeKey())
      return;
    shownTheme = themeKey();
    if (!model || !shellBuilt || !mapHere())
      return;
    if (pictured(saved.view))
      atlas.redraw();
    else if (saved.view === 'map' && spatial())
      renderCanvas();
  }).observe(document.body, { attributeFilter: ['class', 'data-colors', 'data-vscode-theme-id'], attributes: true });
  window.addEventListener('resize', () => {
    if (!model || !shellBuilt)
      return;
    if (!mapOnly) {
      drawDivider();
      grow();
      placeContext();
    }
    if (model.view && saved.view === 'map' && mapHere() && !spatial())
      fit();
  });
  // The map gives way to the conversation in a narrow window and returns with the room for it.
  narrow.addEventListener('change', render);
  window.addEventListener('moesis-scene-ready', () => {
    if (!shellBuilt || !sceneReady())
      return;
    renderMapHead();
    if (!saved.flat)
      renderCanvas();
  });
  post({ type: 'ready' });
})();

// Moesis sidebar. Draws host-supplied facts in place; every effect is a typed message the host validates.
//
// Layout: a header with the page's tools and the account, the project, two tabs (Objectives and Alphanso) whose panel
// is the only part that scrolls, and the composer fixed at the bottom, where a longer draft grows upward.
(() => {
  'use strict';
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const assets = { moesis: app.dataset.moesis, alphanso: app.dataset.alphanso };
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const saved = Object.assign({ collapsed: { earlier: true, savedAnswers: true }, draft: '', filter: '', tab: 'objectives' }, vscode.getState() || {});
  // The model saved by the last visit is drawn first, so the view is never empty while the host answers.
  let model = saved.model;
  let live = false;
  let early = false;
  let failed = false;
  let switcherOpen = false;
  let accountOpen = false;
  const panelScroll = { objectives: 0, alphanso: 0 };

  const post = message => vscode.postMessage(message);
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
  const number = value => Number(value).toLocaleString('en-US');
  const plural = (value, word) => `${number(value)} ${word}${value === 1 ? '' : 's'}`;

  const icons = window.moesisIcons.paths;

  function icon(name, size = 16, css = '') {
    const svg = document.createElementNS(svgNamespace, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', `icon ${css}`.trim());
    const path = document.createElementNS(svgNamespace, 'path');
    path.setAttribute('d', icons[name]);
    svg.appendChild(path);
    return svg;
  }

  /** Build an element. Text always goes through text nodes, so host values are never parsed as markup. */
  function h(tag, attributes, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attributes || {})) {
      if (value === undefined || value === null || value === false)
        continue;
      if (key === 'class')
        node.className = value;
      else if (key === 'text')
        node.textContent = value;
      else if (key.startsWith('on'))
        node.addEventListener(key.slice(2), value);
      else
        node.setAttribute(key, value === true ? '' : String(value));
    }
    for (const child of children.flat()) {
      if (child === undefined || child === null || child === false)
        continue;
      node.append(child.nodeType ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  function ago(utc) {
    const then = new Date(utc).getTime();
    if (Number.isNaN(then))
      return '';
    const seconds = Math.max(0, (Date.now() - then) / 1000);
    if (seconds < 45)
      return 'now';
    if (seconds < 3600)
      return `${Math.max(1, Math.round(seconds / 60))}m`;
    if (seconds < 86400)
      return `${Math.round(seconds / 3600)}h`;
    if (seconds < 86400 * 14)
      return `${Math.round(seconds / 86400)}d`;
    return new Date(then).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  function exact(utc) {
    const date = new Date(utc);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  function agoLong(utc) {
    const short = ago(utc);
    if (short === 'now')
      return 'just now';
    const unit = { m: 'min', h: 'h', d: 'd' }[short.at(-1)];
    return unit && /^\d+[mhd]$/.test(short) ? `${short.slice(0, -1)} ${unit} ago` : `on ${short}`;
  }

  /** A time that keeps itself current: its text is refreshed on a timer without redrawing the view. */
  function when(utc, css, long = false) {
    return h('time', { class: css, datetime: utc, title: exact(utc), 'data-long': long ? '1' : undefined, text: long ? agoLong(utc) : ago(utc) });
  }

  function shortPath(path) {
    const parts = String(path).split(/[\\/]/).filter(Boolean);
    return parts.length > 3 ? `…/${parts.slice(-2).join('/')}` : parts.join('/');
  }

  // ---------- Inputs that keep their text and caret across redraws ----------
  const draft = h('textarea', { id: 'draft', rows: 1, maxlength: 20000, 'aria-label': 'Message', 'aria-describedby': 'draft-hint', placeholder: 'Tell your agent what to do. @ for files, / for commands.' });
  const ordinaryHint = draft.placeholder;
  const followUp = h('button', { type: 'button', class: 'button quiet small', id: 'follow-up', hidden: true, onclick: insertFollowUp });
  const send = h('button', { type: 'button', id: 'send', class: 'send', 'aria-label': 'Send message', title: 'Send message (Enter)', 'aria-busy': 'false', onclick: () => submit() }, icon('send', 15));
  const mic = h('button', { type: 'button', id: 'mic', class: 'mic', 'aria-label': 'Voice input', 'aria-pressed': 'false', onclick: () => dictate() }, icon('mic', 15));
  const filter = h('input', { id: 'filter', type: 'search', class: 'filter', 'aria-label': 'Filter objectives', placeholder: 'Filter objectives', autocomplete: 'off', spellcheck: 'false' });
  draft.value = saved.draft || '';
    if (typeof measureUsable === 'function' && draft && !draft.dataset.measured) {
      draft.dataset.measured = 'true';
      measureUsable(event => performance.mark(event.view, { detail: event }), 'composer.sidebar', 'first',
        () => draft.isConnected, () => !draft.disabled && !draft.readOnly && draft.getClientRects().length > 0);
    }
  filter.value = saved.filter || '';

  const attached = h('div', { id: 'attached-file', class: 'composer-attached', hidden: true });
  const issues = h('div', { id: 'composer-issues', class: 'composer-issues', hidden: true });
  const files = h('div', { id: 'composer-files', class: 'composer-files', hidden: true });
  const ask = window.moesisComposer({
    attached: () => attached,
    // Who gets what is sent now: the agent of the objective that this box continues. The host compares before anything leaves.
    destination: () => model?.project && {
      project: model.project.identity, session: model.engine?.session ?? '', profile: model.engine?.profileId, agent: model.engine?.agentId,
      label: model.engine?.profile, local: Boolean(model.engine?.local)
    },
    places: () => ({ chips: files, issues }),
    changed: keepDraft,
    control: kind => ask.open(kind === 'profile' ? profileButton : permissionButton, kind),
    costs: () => model?.account?.state === 'entitled' && model.account.features?.includes('cost.analysis'),
    field: () => draft,
    post,
    project: () => model?.project?.identity,
    update() {
      grow();
      const hint = document.getElementById('draft-hint');
      if (hint)
        drawHint(hint);
    }
  });
  const contextButton = contextTool('actions', 'plus', 'menu');
  const commandsButton = contextTool('commands', 'slash', 'dialog');
  const profileButton = contextTool('profile', 'user', 'dialog');
  const permissionButton = contextTool('permission', 'lock', 'dialog');

  function contextTool(kind, name, popup) {
    const button = h('button', { type: 'button', id: `composer-${kind}`, class: 'context-tool', 'aria-haspopup': popup, 'aria-expanded': 'false', onclick: () => ask.open(button, kind) }, icon(name, 15));
    return button;
  }

  function drawTools() {
    const ready = live && model.trusted;
    const labels = [[contextButton, 'Attach or mention a file'], [commandsButton, 'All commands'], [profileButton, `Who answers: ${model.engine?.profile ?? 'not chosen'}`], [permissionButton, `Permissions: ${model.engine?.permission ?? 'set by the agent'}`]];
    for (const [button, label] of labels) {
      button.title = label;
      button.setAttribute('aria-label', label);
      button.disabled = !ready || button === contextButton && elsewhere();
    }
    profileButton.classList.toggle('missing', model.engine?.available === false);
  }

  function keepDraft() {
    saved.draft = draft.value;
    persist();
    checkpoint(model?.project?.identity, undefined, draft.value);
    grow();
  }

  const tabAccepts = () => !model?.tabMovesFocus && !document.body.classList.contains('vscode-using-screen-reader');

  function suggestion() {
    const item = model?.suggestion;
    if (live && item && model.trusted && !model.staging && !elsewhere() && !ask.busy && !draft.value &&
      (!model.voice || model.voice.state === 'idle') && !saved.dismissedSuggestions?.includes(item.id))
      return item;
  }

  function dismissFollowUp() {
    const id = model?.suggestion?.id;
    if (id && !saved.dismissedSuggestions?.includes(id)) {
      saved.dismissedSuggestions = [...(saved.dismissedSuggestions ?? []).slice(-39), id];
      persist();
      grow();
    }
  }

  function insertFollowUp() {
    const item = suggestion();
    if (!item)
      return;
    draft.focus();
    draft.setRangeText(item.text, 0, 0, 'end');
    draft.dispatchEvent(new Event('input', { bubbles: true }));
  }

  // The draft starts two lines tall with the microphone beside it and the tools below it. It grows upward from the
  // bottom edge, to at most a third of the view, then scrolls inside itself.
  const nativeSizing = globalThis.CSS?.supports?.('field-sizing', 'content');
  function grow() {
    const item = suggestion();
    draft.placeholder = item?.text ?? ordinaryHint;
    draft.classList.toggle('suggested', Boolean(item));
    followUp.hidden = !item;
    if (item) {
      followUp.textContent = tabAccepts() ? 'Tab' : 'Insert';
      followUp.title = 'Insert suggestion: ' + item.text;
      followUp.setAttribute('aria-label', followUp.title);
    }
    // Avoid forcing layout twice on every keystroke and inventory refresh.
    if (!nativeSizing) {
      const scroll = draft.scrollTop;
      draft.style.height = 'auto';
      const limit = Math.max(72, Math.min(220, Math.round(window.innerHeight / 3)));
      draft.style.height = `${Math.min(limit, Math.max(44, draft.scrollHeight))}px`;
      draft.scrollTop = scroll;
    }
    send.setAttribute('aria-busy', String(ask.busy && !ask.staging));
    send.setAttribute('aria-label', model?.staging ? 'Stage follow-up locally' : 'Send message');
    send.title = model?.staging ? 'Stage a separate follow-up locally (Enter)' : 'Send message (Enter)';
    send.setAttribute('aria-disabled', String(ask.busy));
    send.disabled = !ask.busy && (!live || !draft.value.trim() || draft.disabled || Boolean(model && elsewhere()));
  }

  function submit() {
    if (!live) {
      // The saved view is shown while this window starts; a message sent now would reach nobody.
      early = true;
      drawHint(document.getElementById('draft-hint'));
      return;
    }
    if (draft.disabled || elsewhere())
      return;
    voiceDraft = undefined;
    ask.close();
    ask.send(model?.staging ? { stage: model.staging, session: model.currentId } : undefined);
  }

  draft.addEventListener('compositionstart', () => { dismissFollowUp(); ask.composition(true); });
  draft.addEventListener('compositionend', () => ask.composition(false));
  draft.addEventListener('input', () => {
    if (draft.value)
      dismissFollowUp();
    keepDraft();
    ask.typed();
  });
  draft.addEventListener('keydown', event => {
    if (event.key === 'Enter' && event.repeat)
      return event.preventDefault();
    if (event.isComposing || event.keyCode === 229 || ask.key(event))
      return;
    if (!event.defaultPrevented && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey &&
      !ask.menuOpen && suggestion() && (event.key === 'Escape' || (event.key === 'Tab' && tabAccepts()))) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape')
        dismissFollowUp();
      else
        insertFollowUp();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      submit();
    }
  });
  filter.addEventListener('input', () => {
    saved.filter = filter.value;
    persist();
    render();
  });
  window.addEventListener('resize', () => grow());

  // ---------- Voice input ----------
  // Audio is captured and transcribed on this computer by the extension; the page only shows the words as they come.
  let voiceShown = 'idle';
  let voiceHint = '';
  let voiceWarn = false;
  let voiceHeard = false;
  let voiceTimer;
  let voiceDraft;
  let offerVoiceDownload = false;

  function setVoiceHint(text, warn = false) {
    voiceHint = text;
    voiceWarn = warn;
    const hint = document.getElementById('draft-hint');
    if (hint)
      drawHint(hint);
  }

  function dictate() {
    const voice = model?.voice;
    if (!voice || mic.disabled)
      return;
    if (!voice.installed) {
      offerVoiceDownload = !offerVoiceDownload;
      render();
      return;
    }
    post({ type: 'voice', listen: voice.state === 'idle' });
  }

  function voiceState(voice) {
    const state = voice?.here ? voice.state : 'idle';
    if (state === voiceShown)
      return;
    const previous = voiceShown;
    voiceShown = state;
    clearTimeout(voiceTimer);
    voiceHeard = false;
    if (state === 'installing')
      setVoiceHint('Downloading the voice model…');
    else if (state === 'starting')
      setVoiceHint('Starting the microphone…');
    else if (state === 'listening') {
      setVoiceHint('Listening. Your words appear in the box. Select the microphone to stop.');
      voiceTimer = setTimeout(() => {
        if (!voiceHeard && voiceShown === 'listening')
          setVoiceHint('No sound is reaching Moesis from your default recording device. Check Windows Settings > System > Sound > Input.', true);
      }, 6000);
    } else if (state === 'finishing')
      setVoiceHint('Finishing the last phrase…');
    else {
      voiceDraft = undefined;
      setVoiceHint(previous === 'installing' && voice?.installed ? 'The voice model is ready. Select the microphone to dictate.' : '');
    }
  }

  function voiceEvent(message) {
    if (message.kind === 'level') {
      if (message.level > 4 && !voiceHeard) {
        voiceHeard = true;
        setVoiceHint('Listening…');
      }
    } else if (message.kind === 'partial' || message.kind === 'text') {
      voiceHeard = true;
      if (voiceShown === 'listening')
        setVoiceHint('Listening…');
      writeDictation(String(message.text || ''), message.kind === 'text');
    } else if (message.kind === 'install') {
      setVoiceHint(`Downloading the voice model: ${Math.round(message.received / 1e6)} of ${Math.round(message.total / 1e6)} MB`);
    }
  }

  // Words still being heard are written where the caret was and revised in place; the final phrase replaces them once.
  function writeDictation(text, final) {
    if (!voiceDraft || draft.value.slice(voiceDraft.start, voiceDraft.start + voiceDraft.text.length) !== voiceDraft.text) {
      const caret = document.activeElement === draft ? draft.selectionStart : draft.value.length;
      voiceDraft = { start: caret, text: '' };
    }
    const before = draft.value.slice(0, voiceDraft.start);
    const lead = before && !/\s$/.test(before) ? ' ' : '';
    const room = Math.max(0, 20_000 - (draft.value.length - voiceDraft.text.length));
    const next = text ? (lead + text + (final ? ' ' : '')).slice(0, room) : '';
    draft.setRangeText(next, voiceDraft.start, voiceDraft.start + voiceDraft.text.length, 'end');
    voiceDraft = final ? undefined : { start: voiceDraft.start, text: next };
    draft.scrollTop = draft.scrollHeight;
    keepDraft();
  }

  function drawMic() {
    const voice = model.voice;
    const elsewhere = voice && voice.state !== 'idle' && !voice.here;
    mic.hidden = !voice;
    if (!voice)
      return;
    mic.disabled = !voice.available || !model.trusted || elsewhere || voice.state === 'installing' || voice.state === 'finishing';
    mic.title = !voice.available ? voice.reason : !model.trusted ? 'Trust this workspace to use voice input.' : elsewhere ? 'Voice input is in use in the project page.'
      : voice.state === 'listening' ? 'Listening. Select to stop.' : voice.state === 'starting' ? 'Starting voice input' : !voice.installed ? 'Voice input: download the voice model first' : 'Voice input';
    mic.setAttribute('aria-pressed', String(Boolean(voice.here && (voice.state === 'listening' || voice.state === 'starting'))));
    mic.classList.toggle('listening', Boolean(voice.here && voice.state === 'listening'));
    mic.classList.toggle('starting', Boolean(voice.here && ['starting', 'installing', 'finishing'].includes(voice.state)));
  }

  // ---------- Parts ----------
  function iconButton(id, name, label, action) {
    return h('button', { type: 'button', id, class: 'icon-button', 'aria-label': label, title: label, onclick: action }, icon(name));
  }

  /** What this person sees Moesis as, when it is not their own plan. */
  const seenAs = view => view?.viewAs?.viewing ? { name: view.viewAs.name ?? view.plan } : undefined;

  const accountLines = view => {
    if (view.termsToReview)
      return 'The Terms of Use need your agreement';
    const plan = seenAs(view) ? `Seen as ${seenAs(view).name} · your own plan is ${view.viewAs.plan}` : view.plan ? `${view.plan} plan` : 'Current plan';
    return {
      entitled: plan,
      'not-entitled': 'Early access requested',
      'limit-exhausted': `${plan} · limit reached for this period`,
      'service-unavailable': 'The account service cannot be reached',
      checking: 'Checking your account…',
      'no-account': view.message,
      'signing-in': view.userCode ? 'Confirm this code in your browser' : view.message
    }[view.state] || view.message;
  };

  function accountButton() {
    const view = model.account;
    const attention = view.termsToReview || ['limit-exhausted', 'service-unavailable', 'not-entitled'].includes(view.state) || model.freeProject?.state === 'unregistered';
    const label = view.email ? `Account: ${view.email} · ${accountLines(view)}` : `Account: ${accountLines(view)}`;
    return h('button', {
      type: 'button', id: 'account-button', class: `avatar-button${attention ? ' attention' : ''}`, 'aria-label': label, title: label,
      'aria-haspopup': 'dialog', 'aria-expanded': String(accountOpen), 'aria-controls': accountOpen ? 'account-menu' : undefined,
      onclick: () => {
        accountOpen = !accountOpen;
        if (accountOpen && view.viewAs)
          post({ type: 'accountChoices' });
        switcherOpen = false;
        render();
        if (accountOpen)
          (document.querySelector('#account-menu .view-choice[aria-pressed="true"]') ?? document.querySelector('#account-menu button'))?.focus();
      }
    }, h('span', { class: 'avatar', 'aria-hidden': 'true' }, view.email ? view.email[0].toUpperCase() : icon('user', 14)));
  }

  /** The Free project allowance for the open project. Paid plans cover every project, so nothing is shown for them. */
  function freeProject() {
    const free = model.freeProject;
    if (!free || ['not-offered', 'paid', 'signed-out'].includes(free.state))
      return undefined;
    const day = value => new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    if (free.state === 'registered')
      return h('p', {
        class: 'menu-note free-project', role: 'status', text: free.thisProject
          ? `Your Free project · registered ${day(free.registeredAt)}`
          : `Your Free project is another one, registered ${day(free.registeredAt)}. A paid plan covers every project.`
      });
    if (free.state === 'unregistered')
      return h('div', { class: 'free-project' },
        h('p', { class: 'menu-note', text: 'Your Free plan includes one project, kept with your account on every computer on which you sign in.' }),
        h('button', { type: 'button', id: 'free-project-claim', class: 'button small', text: 'Use this project', onclick: () => post({ type: 'work', action: 'use', project: model.project.identity }) }));
    return h('p', { class: 'menu-note free-project', role: 'status', text: free.message });
  }

  /** The plans and members this person can see Moesis as. The service decides who may, and sends them to nobody else. */
  function viewAs() {
    const offer = model.account.viewAs;
    if (!offer)
      return undefined;
    const see = (id, role) => {
      closeAccount(true);
      post({ type: 'accountView', id, ...role ? { role } : {} });
    };
    const row = (id, name, note) => h('button', {
      type: 'button', id: `view-${id ?? 'own'}`, class: 'menu-item view-choice', 'aria-pressed': String(offer.viewing === id), onclick: () => see(id)
    }, h('span', { text: name }), note && h('span', { class: 'menu-line', text: note }));
    const role = (id, label) => h('button', { type: 'button', id: `role-${id}`, 'aria-pressed': String(offer.role === id), text: label, onclick: () => see(offer.viewing, id) });
    return h('div', { class: 'menu-actions views', role: 'group', 'aria-label': 'See Moesis as' },
      h('div', { class: 'view-head' }, h('p', { class: 'menu-note', text: 'See Moesis as' }), offer.viewing && h('button', { type: 'button', id: 'view-refresh', class: 'link', title: 'Reads the plan, its features and its views again', text: 'Refresh', onclick: () => see(offer.viewing) })),
      row(null, offer.viewing ? 'Back to my plan' : 'My plan', offer.plan), offer.views.map(item => row(item.id, item.name, item.draft ? 'Coming soon' : '')),
      offer.role && h('div', { class: 'view-roles', role: 'group', 'aria-label': 'Role in the workspace' }, role('member', 'Member'), role('admin', 'Administrator'), role('owner', 'Owner')),
      offer.members.length ? h('p', { class: 'menu-note', text: 'A member of your workspace' }) : undefined,
      offer.members.length ? h('div', { class: 'view-members' }, offer.members.map(item => row(item.id, item.name, item.note))) : undefined);
  }

  /** What else the account menu says about this account and this workspace. */
  function accountDetails() {
    return [freeProject(), viewAs()];
  }

  function accountMenu() {
    if (!accountOpen)
      return undefined;
    const view = model.account;
    const action = view.state === 'signing-in' ? h('button', { type: 'button', id: 'account-cancel', class: 'menu-item', onclick: () => post({ type: 'accountCancel' }) }, icon('close', 14), 'Cancel sign-in')
      : view.email ? h('button', {
        type: 'button', id: 'account-sign-out', class: 'menu-item', onclick: () => {
          accountOpen = false;
          post({ type: 'accountSignOut' });
        }
      }, icon('signOut', 14), 'Sign out')
        : h('button', { type: 'button', id: 'account-sign-in', class: 'menu-item', text: 'Sign in', onclick: () => post({ type: 'accountSignIn' }) });
    return h('div', { id: 'account-menu', class: 'menu', role: 'dialog', 'aria-label': 'Account', onkeydown: menuKeys },
      h('div', { class: 'menu-identity', title: view.message },
        h('span', { class: 'avatar large', 'aria-hidden': 'true' }, view.email ? view.email[0].toUpperCase() : icon('user', 16)),
        h('span', { class: 'menu-text' },
          h('span', { class: 'menu-name', text: view.email || 'Moesis account' }),
          h('span', { class: 'menu-line', role: 'status', text: accountLines(view) }),
          view.host && h('span', { class: 'menu-line', text: view.host }))),
      accountDetails(),
      model.project && h('button', { type: 'button', class: 'menu-item', text: 'Plans', onclick: () => post({ type: 'work', action: 'plans', project: model.project.identity }) }),
      (view.email || action) && h('div', { class: 'menu-actions' },
        view.email && h('button', {
          type: 'button', id: 'account-refresh', class: 'menu-item', title: 'Read your plan and features again', onclick: () => post({ type: 'accountRefresh' })
        }, icon('refresh', 14), 'Refresh access'),
        view.email && h('button', {
          type: 'button', id: 'account-legal', class: 'menu-item', onclick: () => {
            closeAccount();
            post({ type: 'accountLegal' });
          }
        }, icon('records', 14), view.termsToReview ? 'Review the Terms' : 'Legal and privacy'),
        action));
  }

  function closeAccount(refocus) {
    if (!accountOpen)
      return;
    accountOpen = false;
    render();
    if (refocus)
      document.getElementById('account-button')?.focus();
  }

  function menuKeys(event) {
    const items = [...document.querySelectorAll('#account-menu button')];
    const position = items.indexOf(document.activeElement);
    const move = { ArrowDown: position + 1, ArrowUp: position - 1, Home: 0, End: items.length - 1 }[event.key];
    if (move !== undefined) {
      event.preventDefault();
      items[(move + items.length) % items.length]?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeAccount(true);
    }
  }

  function header() {
    const project = model && model.project;
    return h('header', { class: 'top' },
      assets.moesis && h('img', { src: assets.moesis, alt: '', width: 22, height: 22 }),
      h('h1', { text: 'Moesis' }),
      seenAs(model?.account) && h('button', { type: 'button', id: 'view-ends', class: 'view-tag', title: `You see Moesis as ${seenAs(model.account).name}. Select to go back to your own plan.`, onclick: () => post({ type: 'accountView', id: null }) }, h('span', { text: seenAs(model.account).name }), icon('close', 10)),
      model && h('div', { class: 'tools' },
        project && iconButton('open-map', 'map', 'Open project map', () => post({ type: 'openProject' })),
        project && engineeringButton(),
        model.account.state === 'entitled' && model.account.features?.includes('cost.analysis') && iconButton('usage', 'chart', 'Usage and cost', () => post({ type: 'usage' })),
        iconButton('storage', 'storage', 'Storage & activity', () => post({ type: 'storage' })),
        h('div', { class: 'account-wrap' }, accountButton(), accountMenu())));
  }

  /** Opens the engineering page. A mark shows that the architecture changed against its baseline or a boundary. */
  function engineeringButton() {
    const alerts = model.engineeringAlerts || 0;
    const control = iconButton('engineering', 'records', alerts ? `Engineering records: ${plural(alerts, 'architecture change')} to review` : 'Engineering records', () => post({ type: 'engineering' }));
    control.classList.toggle('attention', alerts > 0);
    return control;
  }

  /** The top edge shows the Alphanso line while the page shows what was saved and waits for the host. */
  function loadingLine() {
    return !live && !failed && h('div', { class: 'top-progress', role: 'progressbar', 'aria-label': 'Showing what was saved. Updating.' });
  }

  function banner() {
    const text = failed ? 'Moesis could not read this workspace.' : model && model.error;
    if (!text)
      return model?.notice && h('div', { class: 'notice', role: 'status' }, h('span', { class: 'notice-text', text: model.notice }), iconButton('dismiss', 'close', 'Dismiss', () => post({ type: 'dismissError' })));
    return h('div', { class: 'banner', role: 'alert' }, icon('info', 14), h('span', { text }),
      failed ? h('button', { type: 'button', id: 'retry', class: 'button', text: 'Retry', onclick: () => post({ type: 'ready' }) })
        : iconButton('dismiss', 'close', 'Dismiss', () => post({ type: 'dismissError' })));
  }

  /** Sign-in needs the code in view, so it is shown in the page rather than inside the account menu. So is how it ended. */
  function signingIn() {
    const view = model.account;
    if (view.state === 'no-account' && view.notice)
      return h('div', { class: 'notice', role: 'status' }, h('span', { class: 'notice-text', text: view.notice }), iconButton('notice-dismiss', 'close', 'Dismiss', () => post({ type: 'accountCancel' })));
    if (view.state !== 'signing-in')
      return undefined;
    return h('div', { class: 'notice', role: 'status' },
      h('span', { class: 'notice-text' }, h('span', { text: view.userCode ? 'Confirm this code in your browser' : view.message }), view.userCode && h('strong', { class: 'code', text: view.userCode })),
      h('button', { type: 'button', id: 'notice-cancel', class: 'button quiet', text: 'Cancel', onclick: () => post({ type: 'accountCancel' }) }));
  }

  /** Whether new work belongs to another project, so this one is here to browse and read. */
  const elsewhere = () => model.work?.state === 'another-project';

  /** What may start here. A saved page never shows it, because only the host knows it now. */
  const workNotice = () => live && window.moesisWork.notice(model.work, model.project, (action, project) => post({ type: 'work', action, project }));

  function closeSwitcher(refocus) {
    if (!switcherOpen)
      return;
    switcherOpen = false;
    render();
    if (refocus)
      document.getElementById('project-button')?.focus();
  }

  function switcherKeys(event) {
    const options = [...document.querySelectorAll('#switcher button')];
    const position = options.indexOf(document.activeElement);
    const move = { ArrowDown: position + 1, ArrowUp: position - 1, Home: 0, End: options.length - 1 }[event.key];
    if (move !== undefined) {
      event.preventDefault();
      options[(move + options.length) % options.length]?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeSwitcher(true);
    }
  }

  function projectSwitcher() {
    const project = model.project;
    const expandable = model.projects.length > 1 || model.recent.length > 0;
    const content = [
      h('span', { class: 'glyph' }, icon('folder', 17)),
      h('span', { class: 'project-text' }, h('span', { class: 'project-name', text: project.name }), h('span', { class: 'project-path', text: shortPath(project.root) })),
      expandable && icon('chevron', 14, 'chevron')
    ];
    if (!expandable)
      return h('div', { class: 'project', title: project.root }, content);
    const button = h('button', {
      type: 'button', id: 'project-button', class: 'project', title: project.root, 'aria-haspopup': 'listbox', 'aria-expanded': String(switcherOpen), 'aria-label': `Project: ${project.name}. Switch project`,
      onclick: () => {
        switcherOpen = !switcherOpen;
        accountOpen = false;
        render();
        if (switcherOpen)
          (document.querySelector('#switcher [aria-selected="true"]') || document.querySelector('#switcher button'))?.focus();
      }
    }, content);
    const list = switcherOpen && h('div', { id: 'switcher', class: 'switcher', role: 'listbox', 'aria-label': 'Projects', onkeydown: switcherKeys },
      h('div', { class: 'group', text: 'In this window' }),
      model.projects.map(item => h('button', {
        type: 'button', id: `project-${item.identity}`, class: 'option', role: 'option', 'aria-selected': String(item.identity === project.identity), title: item.root,
        onclick: () => {
          if (item.identity !== project.identity)
            post({ type: 'project', id: item.identity });
          closeSwitcher(true);
        }
      }, h('span', { class: 'option-text' }, h('span', { class: 'option-name', text: item.name }), h('span', { class: 'option-path', text: shortPath(item.root) })),
        item.identity === project.identity && icon('check', 14, 'selected'))),
      model.recent.length > 0 && h('div', { class: 'group', text: 'Recent, not open here' }),
      model.recent.map(item => h('button', {
        type: 'button', id: `recent-${item.identity}`, class: 'option', role: 'option', 'aria-selected': 'false',
        title: `${item.root}\nAdds this folder to the window. VS Code may reload the window.`,
        onclick: () => {
          switcherOpen = false;
          post({ type: 'addProject', id: item.identity });
          render();
        }
      }, h('span', { class: 'option-text' }, h('span', { class: 'option-name', text: item.name }), h('span', { class: 'option-path', text: shortPath(item.root) })),
        h('span', { class: 'pill', text: 'Add' }))));
    return h('div', { class: 'project-wrap' }, button, list);
  }

  function drawHint(hint) {
    // Nothing is said while there is nothing to say, so the space belongs to the objectives.
    const profile = model.engine;
    const help = !model.trusted ? 'Trust this workspace to let Alphanso read the project.'
      : profile && !profile.agents ? 'No agent or provider is ready. Choose a profile or use Local only.'
        : profile && !profile.available ? 'The selected profile is unavailable. Choose who answers.' : '';
    const text = voiceHint || ask.message || (early && !live ? 'Moesis is still starting. Your text is kept.' : '') || help;
    hint.hidden = !text;
    hint.textContent = text;
    hint.classList.toggle('warn', voiceHint ? voiceWarn : ask.warning);
  }

  let mountedComposer;
  function composer() {
    draft.disabled = !model.trusted;
    drawMic();
    drawTools();
    const hint = h('p', { id: 'draft-hint', class: 'hint', role: 'status' });
    drawHint(hint);
    const voice = model.voice;
    const offer = offerVoiceDownload && voice && !voice.installed && h('div', { class: 'voice-offer' },
      h('p', { text: `Voice input transcribes on this computer; nothing you say is sent anywhere. It needs a one-time download of about ${number(voice.downloadMegabytes)} MB.` }),
      h('div', { class: 'voice-offer-actions' },
        h('button', {
          type: 'button', id: 'voice-download', class: 'button primary small', text: 'Download the voice model', onclick: () => {
            offerVoiceDownload = false;
            post({ type: 'voiceInstall' });
            render();
          }
        }),
        h('button', {
          type: 'button', id: 'voice-later', class: 'button quiet small', text: 'Not now', onclick: () => {
            offerVoiceDownload = false;
            render();
            mic.focus();
          }
        })));
    // Reparenting the focused textarea interrupts composition even when the
    // same element is refocused afterwards. Update the surrounding UI in place.
    const previous = mountedComposer;
    if (previous?.block.parentNode === app && previous.project === model.project.identity &&
        previous.trusted === model.trusted) {
      previous.block.querySelector('.voice-offer')?.remove();
      if (offer)
        previous.block.prepend(offer);
      previous.block.querySelector('#draft-hint').replaceWith(hint);
      return previous.block;
    }
    const block = h('div', { class: 'compose-block' }, offer,
      h('div', { class: `compose${draft.disabled ? ' disabled' : ''}` }, h('div', { id: 'verification-questions', hidden: true, 'aria-label': 'Local questions' }), issues, attached, files, draft, mic, followUp,
        h('div', { class: 'compose-actions' }, contextButton, commandsButton, profileButton, permissionButton, send)),
      hint);
    mountedComposer = { block, project: model.project.identity, trusted: model.trusted };
    return block;
  }

  const statusLabel = { running: 'A check is running', failed: 'The last run of a check failed', passed: 'The last run of every check passed', open: 'No check results yet' };

  // Ephemeral only. Saved sidebar state must never become an entitlement or evidence cache.
  let handoff;
  let ticket = 0;
  function handoffPanel(item) {
    if (!live || !model.trusted || !model.project || model.account?.state !== 'entitled' ||
      !model.account.features.includes('context.reconstruct'))
      return null;
    const open = handoff?.id === item.id && handoff.project === model.project.identity;
    const detail = open && handoff.detail;
    function inspect() {
      handoff = { type: 'handoff', project: model.project.identity, id: item.id, ticket: ++ticket };
      post(handoff);
      render();
    }
    return h('div', { class: 'resume-wrap' },
      h('button', {
        type: 'button', class: 'resume-toggle', id: 'handoff-' + item.id,
        'aria-expanded': String(open), onclick: () => {
          if (!open)
            return inspect();
          handoff = undefined;
          render();
        }
      }, open ? 'Close handoff' : 'Review handoff'),
      open && h('div', { class: 'resume-card', role: 'status' },
        !detail ? 'Checking saved evidence…' : typeof detail === 'string' ? detail : [
          h('strong', { text: detail.basis }),
          detail.question && h('p', { text: 'Last question · ' + detail.question }),
          h('p', { text: detail.count > 12 ? '12 of ' + detail.count + ' checks' : detail.count + (detail.count === 1 ? ' check' : ' distinct checks') }),
          ...detail.checks.map(row => h('p', { class: 'resume-check', text: row.label + ' · ' + row.outcome + ' · ' + row.state })),
          h('p', { text: detail.next }),
          h('textarea', { 'aria-label': 'Edit handoff', rows: 7, class: 'handoff-draft', maxlength: 20000,
            text: handoff.draft ?? [detail.question, detail.basis + ' · ' + detail.revision,
              ...detail.checks.map(row => [row.label, row.outcome, row.state, ...(row.changed ?? [])].join(' · ')), detail.next].filter(Boolean).join('\n'),
            oninput: event => { handoff.draft = event.target.value; } }),
          h('button', { type: 'button', class: 'resume-toggle', onclick: event => {
            const content = event.target.parentElement.querySelector('textarea').value;
            if (!content.trim() || draft.value.length + content.length + 2 > draft.maxLength)
              return;
            draft.value = [draft.value, content].filter(Boolean).join('\n\n');
            draft.dispatchEvent(new Event('input', { bubbles: true }));
            draft.focus();
          } }, 'Add to draft for review')
        ],
        detail && h('button', { type: 'button', class: 'resume-toggle', onclick: inspect }, 'Refresh snapshot')));
  }

  function objectiveRow(item) {
    const current = item.id === model.currentId;
    const waiting = Boolean(item.waiting);
    const label = item.asks ? 'Your agent waits for you' : waiting ? 'Your agent is working' : statusLabel[item.status];
    return h('li', {}, h('button', {
      type: 'button', id: `objective-${item.id}`, class: `row${current ? ' current' : ''}`, 'aria-current': current ? 'true' : undefined,
      title: `${item.objective}\n${label} · updated ${exact(item.updatedUtc)}\nCtrl or Cmd and click opens it in another tab`,
      onclick: event => post({ type: 'session', id: item.id, fresh: event.ctrlKey || event.metaKey })
    },
      h('span', { class: `dot ${item.asks ? 'asks' : waiting ? 'running' : item.status}`, role: 'img', 'aria-label': label }),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title', text: item.objective }),
        item.status === 'running' ? h('span', { class: 'row-meta', text: 'Check running' })
          : (item.progress || item.summary) && h('span', { class: 'row-meta', text: item.progress || item.summary })),
      when(item.updatedUtc, 'row-time')), current && handoffPanel(item));
  }

  /** A tab that was opened for a new objective and has no message yet. */
  function blankRow(item) {
    return h('li', {}, h('button', {
      type: 'button', id: `tab-row-${item.tab}`, class: `row${item.active ? ' current' : ''}`, 'aria-current': item.active ? 'true' : undefined, onclick: () => post({ type: 'tab', id: item.tab })
    },
      h('span', { class: 'dot draft', 'aria-hidden': 'true' }),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title', text: 'New objective' }), h('span', { class: 'row-meta', text: `No message yet · ${item.profile}` }))));
  }

  /** Answers the developer saved, above the objectives, so the place to which they go is always in view. */
  function savedAnswers() {
    const all = model.savedAnswers ?? [];
    const closed = Boolean(saved.collapsed.savedAnswers ?? true);
    return all.length > 0 && h('div', { class: 'kept' },
      h('button', {
        type: 'button', id: 'saved-toggle', class: 'sub-toggle', 'aria-expanded': String(!closed),
        onclick: () => {
          saved.collapsed.savedAnswers = !closed;
          persist();
          render();
        }
      }, icon('chevron', 11, closed ? 'chevron closed' : 'chevron'), `Saved answers (${number(all.length)})`),
      !closed && h('ul', { class: 'list' }, all.map(item => h('li', {}, h('button', {
        type: 'button', id: `saved-${item.id}`, class: 'row', title: `${item.question}\n${item.model} · saved ${exact(item.savedUtc)}`, onclick: () => post({ type: 'savedAnswer', id: item.id })
      }, icon('bookmark', 14), h('span', { class: 'row-main' }, h('span', { class: 'row-title', text: item.question }), h('span', { class: 'row-meta', text: item.profile })),
        when(item.savedUtc, 'row-time'))))));
  }

  function objectives() {
    const all = model.objectives;
    const query = filter.value.trim().toLowerCase();
    const filterable = all.length >= 8;
    const shown = filterable && query ? all.filter(item => item.objective.toLowerCase().includes(query)) : all;
    const earlierCollapsed = Boolean(saved.collapsed.earlier);
    return [
      savedAnswers(),
      filterable && filter,
      model.blanks?.length > 0 && h('ul', { class: 'list' }, model.blanks.map(blankRow)),
      shown.length ? h('ul', { class: 'list' }, shown.map(objectiveRow))
        : h('p', {
          class: 'empty-note', text: !model.objectivesAvailable ? 'Saved objectives could not be read.' : all.length ? 'No objective matches that filter.'
            : 'What would you like to work on?'
        }),
      model.earlier.length > 0 && h('div', { class: 'earlier' },
        h('button', {
          type: 'button', id: 'earlier-toggle', class: 'sub-toggle', 'aria-expanded': String(!earlierCollapsed),
          onclick: () => {
            saved.collapsed.earlier = !earlierCollapsed;
            persist();
            render();
          }
        }, icon('chevron', 11, earlierCollapsed ? 'chevron closed' : 'chevron'), `Workbench tasks (${number(model.earlier.length)})`),
        !earlierCollapsed && h('ul', { class: 'list' }, model.earlier.map(item => h('li', {}, h('button', {
          type: 'button', id: `legacy-${item.id}`, class: 'row', title: item.title, onclick: () => post({ type: 'legacy', id: item.id })
        }, h('span', { class: 'dot open', 'aria-hidden': 'true' }), h('span', { class: 'row-main' }, h('span', { class: 'row-title', text: item.title }), h('span', { class: 'row-meta', text: item.state })))))))
    ];
  }

  function partialReasons(coverage) {
    if (!coverage)
      return 'Partial coverage.';
    const reasons = [];
    if (coverage.entryLimit)
      reasons.push('the folder listing stopped at its entry limit');
    if (coverage.readLimit)
      reasons.push('the text budget was used up');
    if (coverage.tooLarge)
      reasons.push(`${plural(coverage.tooLarge, 'file')} over the size limit`);
    if (coverage.unreadable)
      reasons.push(`${plural(coverage.unreadable, 'item')} could not be read`);
    return reasons.length ? `Partial coverage: ${reasons.join('; ')}.` : 'Partial coverage.';
  }

  function stat(label, value) {
    return h('div', { class: 'stat', title: label }, h('dt', { text: label }), h('dd', value === undefined ? { class: 'skeleton', 'aria-label': 'Not known yet' } : { text: number(value) }));
  }

  const indexChips = { current: ['ok', 'Up to date'], updating: ['busy', 'Updating'], reading: ['busy', 'Reading'], untrusted: ['off', 'Not trusted'], failed: ['bad', 'Not read'], withheld: ['off', 'Read-only'] };
  const indexOf = () => model.index || { state: 'reading', remembered: false };
  const indexBusy = () => ['reading', 'updating'].includes(indexOf().state);

  function engine() {
    const index = indexOf();
    const facts = index.facts;
    const [tone, label] = indexChips[index.state] || indexChips.reading;
    const seconds = facts && facts.milliseconds ? ` in ${(facts.milliseconds / 1000).toFixed(facts.milliseconds < 10000 ? 1 : 0)} s` : '';
    const notes = [];
    if (index.state === 'untrusted')
      notes.push(h('p', { class: 'note', text: 'Trust this workspace to let Alphanso read the project.' }));
    else if (index.state === 'withheld')
      notes.push(h('p', { class: 'note', text: facts ? 'Alphanso reads your active Free project. These counts are from when it last read this one.' : 'Alphanso reads your active Free project. Saved objectives of this one stay here to read.' }));
    else if (index.state === 'failed')
      notes.push(h('p', { class: 'note bad', text: index.error || 'The project could not be read.' }));
    else if (!facts)
      notes.push(h('p', { class: 'note', text: 'Reading the project for the first time. Everything else here already works.' }));
    if (facts) {
      notes.push(h('p', { class: `note${facts.partial ? ' partial' : ''}` }, facts.partial ? partialReasons(facts.coverage) : 'The whole project was read.'));
      notes.push(h('p', { class: 'note' }, 'Read ', when(facts.completedUtc, '', true), seconds, index.remembered ? ', in an earlier window' : '',
        model.changes !== undefined ? ` · ${plural(model.changes, 'pending change')}` : ''));
    }
    const rows = [];
    if (model.engine) {
      rows.push(h('dt', { text: 'Selected profile' }), h('dd', { text: model.engine.profile, title: `${model.engine.profile}\nEach objective keeps its own agent.` }));
      rows.push(h('dt', { text: 'Permissions' }), h('dd', { text: model.engine.permission, title: model.engine.permission }));
    }
    if (model.managed.state !== 'unavailable')
      rows.push(h('dt', { text: 'Managed review' }), h('dd', { text: 'Check in objective', title: model.managed.message || '' }));
    return h('div', { class: 'engine' },
      h('div', { class: 'engine-head' },
        h('span', { class: `chip ${tone}`, role: 'status', text: label }),
        !['untrusted', 'withheld'].includes(index.state) && iconButton('refresh-index', 'refresh', 'Read the project again', () => post({ type: 'refreshIndex' }))),
      index.state !== 'untrusted' && h('dl', { class: 'stats' }, stat('Files', facts && facts.files), stat('Text read', facts && facts.sources), stat('Relationships', facts && facts.relationships)),
      notes,
      h('dl', { class: 'facts' }, rows),
      model.engine && agentsUsed(model.engine),
      h('div', { class: 'engine-actions' }, h('button', { type: 'button', id: 'engine-agents', onclick: () => post({ type: 'palette', id: 'agents', project: model.project.identity }) }, icon('user', 14), 'Agents and providers'), h('button', { type: 'button', id: 'engine-open-map', onclick: () => post({ type: 'openProject' }) }, icon('map', 14), 'Open project map')));
  }

  const tokensShort = value => value >= 1e6 ? `${(value / 1e6).toFixed(value < 1e7 ? 1 : 0)}M` : value >= 1000 ? `${Math.round(value / 1000)}k` : number(value);

  /** The agents whose figures the developer opened. A new state draws the list again and keeps them open. */
  const openAgents = new Set();
  const reported = item => item.inputTokens === undefined && item.outputTokens === undefined ? undefined : (item.inputTokens ?? 0) + (item.outputTokens ?? 0);

  /** The figures of one model as rows, so they fit the narrowest sidebar. */
  function agentTable(item) {
    const row = (name, value, words = number) => h('tr', {}, h('th', { scope: 'row', text: name }), h('td', { text: value === undefined ? 'unknown' : words(value) }));
    return h('table', {}, item.models.map(each => h('tbody', {},
      h('tr', {}, h('th', { scope: 'row', text: 'Model' }), h('td', { text: String(each.model ?? '').replace(/^\s*\[[^\]]*\]\s*/, '') || 'unknown' })),
      row('Messages', each.messages), row('Tokens read', each.inputTokens), row('From cache', each.cachedTokens), row('Tokens written', each.outputTokens),
      row('Cost', each.costUsd, value => `$${value.toFixed(4)}`))));
  }

  /** Who worked in this project, the latest first. The bar compares tokens, and only where every figure was reported. */
  function agentsUsed({ agentId, agents, used = [] }) {
    const most = Math.max(...used.map(item => reported(item) ?? 0), 0);
    return h('div', { class: 'agents-used' },
      h('h3', { text: 'Agents in this project' }),
      used.length ? used.map(item => {
        const tokens = reported(item);
        const figures = [plural(item.messages, 'message'), tokens === undefined ? 'usage not reported' : `${tokensShort(tokens)} tokens`, item.costUsd !== undefined && `$${item.costUsd.toFixed(2)}`].filter(Boolean).join(' · ');
        return h('details', { class: 'agent-used', open: openAgents.has(item.id), ontoggle: event => openAgents[event.target.open ? 'add' : 'delete'](item.id) },
          h('summary', { id: `agent-used-${item.id}`, title: `Last used ${exact(item.lastUtc)}\nShow the figures of ${item.label}` },
            h('span', { class: 'agent-name' }, h('strong', { text: item.label }), item.id === agentId && h('span', { class: 'chip ok', text: 'Answers next' })), when(item.lastUtc, 'row-time'),
            h('span', { class: 'row-meta', text: figures }), icon('chevron', 12), tokens !== undefined && most > 0 && h('progress', { max: String(most), value: String(tokens), 'aria-label': `Tokens of ${item.label} beside the others` })),
          agentTable(item));
      }) : h('p', { class: 'note', text: 'Nobody worked here yet. Your first message starts this list.' }),
      h('p', { class: 'note', text: agents ? `${plural(agents, 'agent')} and your own profiles can answer here.` : 'No coding agent was found on this computer.' }));
  }

  // ---------- Tabs ----------
  const tabNames = ['objectives', 'alphanso'];

  function chooseTab(name, focus) {
    if (saved.tab !== name) {
      panelScroll[saved.tab] = document.getElementById('panel')?.scrollTop ?? 0;
      saved.tab = name;
      persist();
      render();
      const panel = document.getElementById('panel');
      if (panel)
        panel.scrollTop = panelScroll[name] || 0;
    }
    if (focus)
      document.getElementById(`tab-${name}`)?.focus();
  }

  function tabKeys(event) {
    const position = tabNames.indexOf(saved.tab);
    const move = { ArrowRight: position + 1, ArrowLeft: position - 1, Home: 0, End: tabNames.length - 1 }[event.key];
    if (move === undefined)
      return;
    event.preventDefault();
    chooseTab(tabNames[(move + tabNames.length) % tabNames.length], true);
  }

  function tabs() {
    const index = indexOf();
    const [tone, label] = indexChips[index.state] || indexChips.reading;
    const tab = (name, content, extra = {}) => h('button', {
      type: 'button', id: `tab-${name}`, class: 'tab', role: 'tab', 'aria-selected': String(saved.tab === name), 'aria-controls': 'panel', tabindex: saved.tab === name ? '0' : '-1',
      onclick: () => chooseTab(name, false), ...extra
    }, content);
    return h('div', { class: 'tab-bar' },
      h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Sidebar', onkeydown: tabKeys },
        tab('objectives', [h('span', { text: 'Objectives' }), model.objectives.length > 0 && h('span', { class: 'count', text: number(model.objectives.length) })]),
        tab('alphanso', [assets.alphanso && h('img', { class: 'mark', src: assets.alphanso, alt: '', width: 14, height: 14 }), h('span', { text: 'Alphanso' }),
        h('span', { class: `status-dot ${tone}`, role: 'img', 'aria-label': label })], { title: `Alphanso · ${label}` })),
      saved.tab === 'objectives' && iconButton('new-objective', 'plus', 'New objective in its own tab', () => post({ type: 'newObjective' })),
      indexBusy() && h('div', { class: 'progress', role: 'progressbar', 'aria-label': index.state === 'reading' ? 'Reading the project' : 'Updating the project index' }));
  }

  function panel() {
    return h('div', { id: 'panel', class: 'panel', role: 'tabpanel', 'aria-labelledby': `tab-${saved.tab}` }, saved.tab === 'alphanso' ? engine() : objectives());
  }

  function emptyWindow() {
    return h('div', { id: 'panel', class: 'panel' }, h('div', { class: 'empty-window' },
      h('h2', { text: 'Open a project folder' }),
      h('p', { text: 'Moesis works on a local folder. Open one in this window, or add a project you used before.' }),
      model.recent.length > 0 && h('ul', { class: 'list' }, model.recent.map(item => h('li', {}, h('button', {
        type: 'button', id: `recent-${item.identity}`, class: 'row', title: `${item.root}\nAdds this folder to the window. VS Code may reload the window.`, onclick: () => post({ type: 'addProject', id: item.identity })
      }, icon('folder', 14), h('span', { class: 'row-main' }, h('span', { class: 'row-title', text: item.name }), h('span', { class: 'row-meta', text: shortPath(item.root) })), h('span', { class: 'pill', text: 'Add' })))))));
  }

  // ---------- Drawing ----------
  function render() {
    if (!model && !failed)
      return;
    if (!tabNames.includes(saved.tab))
      saved.tab = 'objectives';
    const focused = document.activeElement && document.activeElement.id;
    const scroll = document.getElementById('panel')?.scrollTop ?? 0;
    if (model)
      voiceState(model.voice);
    const parts = [loadingLine(), header(), banner()];
    if (model)
      parts.push(model.project ? [projectSwitcher(), signingIn(), workNotice(), tabs(), panel(), composer()] : [signingIn(), emptyWindow()]);
    const children = parts.flat().filter(Boolean);
    const block = mountedComposer?.block;
    if (block && block.parentNode === app && children.at(-1) === block) {
      for (const child of [...app.children])
        if (child !== block) child.remove();
      block.before(...children.slice(0, -1));
    } else {
      app.replaceChildren(...children);
      if (!model?.project) mountedComposer = undefined;
    }
    grow();
    if (focused && document.activeElement?.id !== focused)
      document.getElementById(focused)?.focus({ preventScroll: true });
    const panelNode = document.getElementById('panel');
    if (panelNode)
      panelNode.scrollTop = scroll;
  }

  window.addEventListener('message', event => {
    const message = event.data;
    if (message?.type === 'contextPreview')
      return ask.displayPreview(message);
    if (message?.type === 'voice') {
      voiceEvent(message);
      return;
    }
    if (message?.type === 'handoff' && handoff && message.ticket === handoff.ticket &&
      message.id === handoff.id && message.project === model?.project?.identity) {
      handoff.detail = message.detail;
      render();
      return;
    }
    if (message && message.type === 'model' && message.model) {
      if (handoff && (handoff.project !== message.model.project?.identity || !message.model.trusted ||
        message.model.account?.state !== 'entitled' || !message.model.account.features.includes('context.reconstruct') ||
        message.model.account.email !== model?.account?.email ||
        message.model.objectives.find(row => row.id === handoff.id)?.updatedUtc !==
        model?.objectives.find(row => row.id === handoff.id)?.updatedUtc))
        handoff = undefined;
      const before = model?.project?.identity;
      const next = message.model.project?.identity;
      if (before !== next) {
        // Each project keeps its own unfinished message. One written before any project was known goes to the first.
        saved.drafts = { ...saved.drafts, ...before && { [before]: draft.value } };
        draft.value = saved.draft = next ? saved.drafts[next] ?? (before ? '' : draft.value) : '';
        voiceDraft = undefined;
      }
      live = true;
      failed = false;
      model = message.model;
      saved.model = model;
      persist();
      render();
      ask.sync();
    } else if (message && message.type === 'failed') {
      failed = true;
      render();
    }
  });
  document.addEventListener('mousedown', event => {
    if (switcherOpen && !event.target.closest('.project-wrap'))
      closeSwitcher(false);
    if (accountOpen && !event.target.closest('.account-wrap'))
      closeAccount(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape')
      return;
    if (switcherOpen)
      closeSwitcher(true);
    if (accountOpen)
      closeAccount(true);
  });
  setInterval(() => {
    for (const node of document.querySelectorAll('time[datetime]'))
      node.textContent = node.dataset.long ? agoLong(node.getAttribute('datetime')) : ago(node.getAttribute('datetime'));
  }, 30000);

  render();
  post({ type: 'ready' });
})();

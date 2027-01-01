// The two project inputs, in the sidebar and on the project page, share this: one message at a time, the + menu, @
// mentions, / commands and the menus of coding agents and permissions. The host checks every request again; this only asks
// and shows.
window.moesisComposer = function(page) {
  'use strict';
  const { attached, changed, control, destination, field, places, post, project, update } = page;
  const mentions = window.moesisProjectMentions;
  const maximumText = 20_000;
  const answerWait = 60000;
  const listWait = 15000;
  /** An agent may have to start before it can name its permissions. */
  const agentWait = 60000;
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const glyphs = {
    attach: 'M12.5 7.2 7 12.7a3 3 0 0 1-4.3-4.3l5.9-5.9a2 2 0 0 1 2.9 2.9l-5.7 5.6a1 1 0 0 1-1.4-1.4L9.2 4.8',
    check: 'M3.5 8.5l3 3 6-7',
    copy: 'M5.5 5.5h8v8h-8zM3 10.500V2.500h8',
    close: 'M4.5 4.5l7 7M11.5 4.5l-7 7',
    gear: 'M8 6.3a1.7 1.7 0 1 0 0 3.4 1.7 1.7 0 0 0 0-3.4zM8 3.8a4.2 4.2 0 1 0 0 8.4 4.2 4.2 0 0 0 0-8.4zM8 1.9v1.9M8 12.2v1.9M1.9 8h1.9M12.2 8h1.9M3.7 3.7l1.3 1.3M11 11l1.3 1.3M3.7 12.3 5 11M11 5l1.3-1.3',
    file: 'M3.5 1.8h5.2l3.8 3.8v8.6h-9zM8.7 1.8v3.8h3.8',
    folder: 'M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z',
    picture: 'M2.5 3.5h11v9h-11zM2.5 10.500l3-3 2.500 2.500 2-2 3.500 3.500M10.500 6.200a.7.7 0 1 0 0-.01',
    mention: 'M10.6 8a2.6 2.6 0 1 1-5.2 0 2.6 2.6 0 0 1 5.2 0zM10.6 5.4v3.4c0 2.2 3 1.8 3-.8A5.6 5.6 0 1 0 11.2 12.6'
  };
  /** The text for which a mention outside the project was pointed out. Sent again unchanged, it goes as it is written. */
  let asWritten;
  /** The unconfirmed message about which the developer was warned before sending files again. */
  let warnedAbout;
  let attachment;
  let attaching;
  let dismissed;
  let menu;
  const menuContext = () => {
    const target = destination?.();
    return JSON.stringify([project(), target?.session, target?.agent, target?.profile]);
  };

  function filterProfiles() {
    const needle = menu.query.trim().toLowerCase();
    listed(!needle ? menu.items : (menu.items ?? []).filter(item => item.label.toLowerCase().includes(needle) ||
      item.group === 'Your providers' && item.detail.toLowerCase().includes(needle)));
  }
  let message = '';
  let question;
  let scope;
  let sequence = 0;
  let unanswered;
  let revision = 0;
  let warning = false;

  /** Files, documents and pictures of this computer that go along, and the bar that says what could not be added. */
  const refs = window.moesisReferences({
    // A page that shows no chips and names no recipient can still send words.
    destination: destination ?? (() => undefined), places: places ?? (() => ({})), field, glyph, locked: () => Boolean(question),
    resized: () => {
      place();
      update();
    }
  });

  // ---------- One message at a time ----------
  function say(text = '', warn = false) {
    message = text;
    warning = warn;
    update();
  }

  /** Sends the message and keeps it in the field until the host accepts exactly this one. It is never sent again by itself. */
  function send(details) {
    if (question || attaching)
      return;
    const text = field().value;
    if (slash())
      return;
    if (!text.trim())
      return say('Write a message first.', true);
    if (unanswered && unanswered.project === project() && unanswered.text === text)
      return say('Delivery uncertain. Check this objective before sending another message.', true);
    if (unanswered && refs.count && warnedAbout !== unanswered.requestId) {
      // Said once. The files of an unconfirmed message may have arrived, and only the developer can tell.
      warnedAbout = unanswered.requestId;
      return refs.error('The message before this one was not confirmed, so it may have arrived with its files. Look at its objective first. Press Enter again to send these files now.');
    }
    if (details?.stage && refs.count)
      return refs.error('Files cannot wait with a staged message. Send them when your agent is free, or remove them.');
    if (refs.count && refs.reviewPictures())
      return;
    let outgoing = text;
    let reviewed;
    try {
      if (asWritten !== text)
        outgoing = mentions.outgoing(text);
      reviewed = refs.payload();
    } catch (problem) {
      if (!(problem instanceof mentions.MentionProblem))
        return refs.error(problem.message);
      // Said once. Words that only look like a path, such as a string in code, go with the next Enter.
      asWritten = text;
      return refs.error(problem.file ? `Couldn’t attach ${problem.file}. ${problem.message} Paste the file here, drop it with Shift held, or choose + and then Import a reference. Press Enter again to send the words as they are.`
        : `${problem.message} Press Enter again to send the words as they are.`);
    }
    const sent = { requestId: globalThis.crypto?.randomUUID?.() ?? `question-${Date.now()}-${++sequence}`, project: project(), text, revision, attachment, local: Boolean(details?.stage), files: reviewed && refs.held() };
    question = sent;
    unanswered = undefined;
    sent.timer = setTimeout(() => {
      if (question !== sent)
        return;
      question = undefined;
      unanswered = sent;
      say(sent.local ? 'Staging is unconfirmed. Check the conversation before trying again.' : 'No answer yet. Look at the saved objectives before you send this again.', true);
    }, answerWait);
    say();
    post({
      type: 'submit', ...details, project: sent.project, requestId: sent.requestId, text: outgoing,
      attachment: attachment && { path: attachment.path, project: attachment.project, sha256: attachment.sha256 }, ...reviewed ? { reviewed } : {}
    });
  }

  function submitted(reply) {
    const late = unanswered && reply.requestId === unanswered.requestId;
    const sent = late ? unanswered : question;
    if (!sent || reply.requestId !== sent.requestId)
      return;
    clearTimeout(sent.timer);
    if (late)
      unanswered = undefined;
    else
      question = undefined;
    if (reply.accepted && project() === sent.project && revision === sent.revision &&
        field().value === sent.text && attachment === sent.attachment) {
      field().value = '';
      attachment = undefined;
      drawAttachment();
      predict();
      changed();
    }
    if (reply.accepted) {
      asWritten = undefined;
      // What went along is never sent a second time. Files added since stay.
      if (sent.files)
        refs.clear(sent.files);
    } else if (sent.files && reply.message) {
      refs.error(reply.message);
      return say();
    }
    say(late && reply.accepted ? 'The earlier message arrived. Open its objective to read the answer.' : reply.message, !reply.accepted);
  }

  // ---------- Parts ----------
  function glyph(name) {
    const svg = document.createElementNS(svgNamespace, 'svg');
    const path = document.createElementNS(svgNamespace, 'path');
    for (const [key, value] of Object.entries({ viewBox: '0 0 16 16', width: 15, height: 15, class: 'composer-glyph', 'aria-hidden': 'true' }))
      svg.setAttribute(key, String(value));
    path.setAttribute('d', glyphs[name]);
    svg.append(path);
    return svg;
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined)
      node.textContent = text;
    return node;
  }

  function row({ detail, disabled, icon, label, role, run, selected }) {
    const button = element('button', 'composer-row');
    const words = element('span', 'composer-words');
    button.type = 'button';
    button.id = `composer-row-${++sequence}`;
    button.disabled = Boolean(disabled);
    button.setAttribute('role', role);
    button.tabIndex = -1;
    if (role === 'option')
      button.setAttribute('aria-selected', String(Boolean(selected)));
    words.append(element('span', 'composer-name', label));
    if (detail)
      words.append(element('span', 'composer-detail', detail));
    button.append(...icon ? [glyph(icon)] : [], words, ...selected ? [glyph('check')] : []);
    button.addEventListener('click', run);
    return button;
  }

  function drawAttachment() {
    const place = attached();
    if (!place)
      return;
    place.hidden = !attachment;
    place.replaceChildren();
    if (!attachment)
      return;
    const remove = element('button', 'composer-remove');
    remove.type = 'button';
    remove.title = 'Remove';
    remove.setAttribute('aria-label', `Remove the attached file ${attachment.path}`);
    remove.append(glyph('close'));
    remove.addEventListener('click', () => {
      attachment = undefined;
      drawAttachment();
      field().focus();
    });
    const name = element('span', 'composer-name', attachment.path);
    name.title = attachment.path;
    place.append(glyph('file'), name, remove);
  }

  // ---------- Menus ----------
  /** Menus that open while the cursor stays in the text. */
  const typedMenu = kind => kind === 'file' || kind === 'slash';

  // Each menu stands above what opened it: its button, or the text in which @ was typed.
  function place() {
    if (!menu)
      return;
    const bounds = menu.anchor.getBoundingClientRect();
    const anchor = bounds.width || bounds.height ? bounds : field().getBoundingClientRect();
    const width = Math.min(menu.kind === 'actions' ? 300 : 420, window.innerWidth - 16);
    menu.panel.style.width = `${width}px`;
    menu.panel.style.left = `${Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8))}px`;
    menu.panel.style.bottom = `${Math.max(8, window.innerHeight - anchor.top + 6)}px`;
    menu.panel.style.maxHeight = `${Math.max(80, Math.min(400, anchor.top - 14))}px`;
  }

  function close(refocus = false) {
    if (!menu)
      return;
    const { anchor, delay, kind, panel, timer } = menu;
    clearTimeout(delay);
    if (menu.frame !== undefined) cancelAnimationFrame(menu.frame);
    clearTimeout(timer);
    menu = undefined;
    panel.remove();
    if (typedMenu(kind)) {
      for (const name of ['aria-activedescendant', 'aria-controls'])
        anchor.removeAttribute(name);
    } else {
      anchor.setAttribute('aria-expanded', 'false');
      if (refocus)
        anchor.focus({ preventScroll: true });
    }
  }

  function build(kind, anchor, label) {
    close();
    const panel = element('div', `composer-menu ${kind}`);
    const list = element('div', 'composer-rows');
    const status = element('p', 'composer-status');
    status.setAttribute('role', 'status');
    list.id = 'composer-list';
    list.setAttribute('role', kind === 'actions' ? 'menu' : 'listbox');
    list.setAttribute('aria-label', label);
    menu = { active: 0, anchor, kind, list, loading: false, options: [], panel, context: menuContext(), project: project(), query: '', status };
    if (kind === 'commands' || kind === 'profile') {
      const search = element('input', 'composer-search');
      search.type = 'search';
      search.autocomplete = 'off';
      search.spellcheck = false;
      search.placeholder = kind === 'commands' ? 'Search commands' : 'Search agents and providers';
      search.setAttribute('aria-label', search.placeholder);
      search.maxLength = 200;
      search.addEventListener('input', () => {
        menu.query = search.value;
        if (kind === 'commands')
          drawCommands();
        else
          filterProfiles();
      });
      menu.search = search;
      panel.append(search);
    }
    panel.append(status, list);
    panel.addEventListener('keydown', key);
    // Read the anchor before changing its expanded state or mounting any rows.
    if (kind === 'profile' || kind === 'permission')
      place();
    if (typedMenu(kind))
      anchor.setAttribute('aria-controls', list.id);
    else
      anchor.setAttribute('aria-expanded', 'true');
    // The local choices are synchronous. Mount them together, not as an empty
    // dialog followed by a focused search field and a second layout for rows.
    if (kind !== 'profile' && kind !== 'permission') {
      document.body.append(panel);
      place();
    }
  }

  /** Asks the host for this menu's rows, or to keep a choice. Only the newest request may change the menu. */
  function ask(choice) {
    const asked = menu;
    if (asked.context !== menuContext() && ['profile', 'permission'].includes(asked.kind))
      return close(true);
    asked.ticket = ++sequence;
    asked.loading = true;
    // Rows of an older query stay in view and cannot be chosen until the new ones arrive.
    asked.list.classList.toggle('stale', asked.kind === 'file');
    if (choice === 'connect')
      asked.status.textContent = 'Connecting to the agent…';
    else if (!asked.list.childElementCount)
      asked.status.textContent = 'Loading…';
    clearTimeout(asked.timer);
    asked.timer = setTimeout(() => {
      asked.entered = false;
      asked.ticket = undefined;
      asked.loading = false;
      asked.status.textContent = 'No reply. Close this list and open it again.';
    }, asked.kind === 'permission' ? agentWait : listWait);
    clearTimeout(asked.delay);
    if (asked.frame !== undefined) cancelAnimationFrame(asked.frame);
    const deliver = () => {
      asked.frame = undefined;
      asked.delay = setTimeout(() => {
        if (asked !== menu || asked.ticket === undefined) return;
        if (['permission', 'profile'].includes(asked.kind) && asked.context !== menuContext())
          return close(true);
        post({ type: 'composerMenu', kind: asked.kind, project: asked.project, query: asked.kind === 'profile' ? '' : asked.query, ticket: asked.ticket, choice, revision: choice ? asked.revision : undefined });
      }, asked.kind === 'file' ? 80 : 0);
    };
    // Both local controls are already usable. Do not race their first frame
    // with an inventory response. Explicit choices always go straight to the host.
    if (!choice && asked.kind === 'permission')
      asked.frame = requestAnimationFrame(deliver);
    else
      deliver();
  }

  function activate(position) {
    menu.active = position;
    menu.options.forEach((option, index) => option.classList.toggle('active', index === position));
    const option = menu.options[position];
    if (!option)
      return menu.anchor.removeAttribute('aria-activedescendant');
    menu.options.forEach(item => item.setAttribute('aria-selected', String(item === option)));
    menu.anchor.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({ block: 'nearest' });
  }

  /** One row of a list from the host: a file or folder to mention, or a choice. */
  function listedRow(item) {
    if (item.path === undefined) {
      const button = row({ role: 'option', label: item.label, detail: item.detail, disabled: !item.available, selected: item.selected, run: () => ask(item.id) });
      button.dataset.choice = item.id;
      return button;
    }
    const name = item.path.slice(item.path.lastIndexOf('/') + 1);
    // The list shows the separator that the developer types.
    const separator = menu.separator ?? '/';
    const option = row({
      role: 'option', icon: item.kind, label: item.self ? `Use ${name}${separator}` : item.kind === 'folder' ? `${name}${separator}` : name,
      detail: item.path.includes('/') && !item.self ? item.path.slice(0, item.path.lastIndexOf('/')).replaceAll('/', separator) : undefined, run: () => mention(item)
    });
    if (item.kind !== 'folder')
      option.dataset.path = item.path;
    // The text keeps the cursor while a row is pressed.
    option.addEventListener('mousedown', event => event.preventDefault());
    return option;
  }

  /** Rows under the name of their group, in the order in which the groups first appear. */
  function grouped(items, draw) {
    const groups = new Map();
    for (const item of items) {
      if (!groups.has(item.group))
        groups.set(item.group, []);
      groups.get(item.group).push(draw(item));
    }
    return [...groups].map(([name, rows]) => {
      if (!name)
        return rows;
      const group = element('div', 'composer-group');
      const heading = element('div', 'composer-heading', name);
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', name);
      heading.setAttribute('aria-hidden', 'true');
      // The page on which the rows of this group are set up is one press away.
      const page = { 'Coding agents': 'agents', 'Your providers': 'providers' }[name];
      if (page) {
        const settings = element('button', 'composer-gear');
        settings.type = 'button';
        settings.title = name === 'Coding agents' ? 'Set up coding agents' : 'Set up providers, models and reasoning';
        settings.setAttribute('aria-label', settings.title);
        settings.append(glyph('gear'));
        settings.addEventListener('click', () => palette(page));
        const line = element('div', 'composer-heading-line');
        line.append(heading, settings);
        group.append(line, ...rows);
        return group;
      }
      group.append(heading, ...rows);
      return group;
    }).flat();
  }

  function listed(items, opening = false) {
    const { kind, list } = menu;
    const choice = kind === 'profile' || kind === 'permission';
    if (choice) {
      // The host still owns revision and authorization. Reuse only this open
      // menu's unchanged buttons; never keep an old label, grant or handler.
      const previous = menu.drawn;
      // Permission discovery prepends the current agent's modes to the two
      // local checks. Keep those exact live nodes, their focus and scroll state.
      const extra = items.length - (previous?.length ?? 0);
      const prepend = kind === 'permission' && extra > 0 && previous?.length === menu.local.length &&
        items.slice(0, extra).every(item => item.group === 'Agent permissions');
      const same = previous && menu.drawnQuery === menu.query && (extra === 0 || prepend) &&
        previous.every((old, index) => {
          const item = items[index + extra];
          return old.id === item.id && old.label === item.label && old.detail === item.detail &&
            old.available === item.available && old.group === item.group;
        });
      menu.drawn = items;
      menu.drawnQuery = menu.query;
      if (same) {
        if (prepend) {
          const enabled = [];
          const modes = grouped(items.slice(0, extra), item => {
            const button = listedRow(item);
            menu.buttons.set(item.id, button);
            if (!button.disabled) enabled.push(button);
            return button;
          });
          list.prepend(...modes);
          menu.options.unshift(...enabled);
        }
        for (let i = extra; i < items.length; i++) {
          const selected = Boolean(items[i].selected);
          if (selected === Boolean(previous[i - extra].selected)) continue;
          const button = menu.buttons.get(items[i].id);
          button.setAttribute('aria-selected', String(selected));
          if (selected) button.append(glyph('check'));
          else button.lastElementChild.remove();
        }
        menu.status.textContent = !items.length && menu.query.trim() ? 'Nothing matches.' : '';
        return;
      }
      menu.buttons = new Map();
    }
    const focused = !opening && list.contains(document.activeElement) ? document.activeElement : undefined;
    const scroll = opening ? 0 : list.scrollTop;
    const rows = grouped(items, item => {
      const button = listedRow(item);
      if (choice) menu.buttons.set(item.id, button);
      return button;
    });
    // After an @, Alphanso can be named like a file. Such a message stays on this computer.
    if (kind === 'file' && ['alphanso', 'moesis'].some(name => name.startsWith(menu.query.trim().toLowerCase()))) {
      const direct = row({ role: 'option', label: '@alphanso', detail: 'Alphanso answers on this computer. No agent gets this message.', run: () => mention({ kind: 'file', path: 'alphanso' }) });
      direct.addEventListener('mousedown', event => event.preventDefault());
      rows.unshift(direct);
    }
    if (kind === 'profile' && !menu.query.trim()) {
      if (!opening && !menu.loading && !items.some(item => item.group === 'Coding agents' || item.group === 'Your providers'))
        menu.status.textContent = 'No agent or provider is set up on this computer.';
      rows.push(...grouped([{ group: 'More', label: 'Add a coding agent', detail: 'Name the command that starts it.' }], item => row({ role: 'option', ...item, run: () => palette('agents') })), row({ role: 'option', label: 'Your providers', detail: 'Use a model with your own key, or a server on this computer.', run: () => palette('providers') }));
    }
    list.replaceChildren(...rows);
    if (opening && kind === 'permission') {
      // The two built-in rows are already ordered and enabled. No second DOM walk.
      menu.options = [...menu.buttons.values()];
    } else {
      list.classList.remove('stale');
      menu.options = [...list.querySelectorAll('[role="option"]')].filter(option => !option.disabled);
    }
    if (!opening) {
      if (items.length)
        menu.status.textContent = '';
      else if (kind === 'file' || menu.query.trim())
        menu.status.textContent = kind === 'file' ? 'No file or folder matches.' : 'Nothing matches.';
    }
    if (focused) {
      const match = menu.options.find(item => focused.dataset.choice ? item.dataset.choice === focused.dataset.choice : item.textContent === focused.textContent);
      (match ?? menu.search ?? menu.anchor).focus({ preventScroll: true });
    }
    if (opening) {
      document.body.append(menu.panel);
      menu.search?.focus({ preventScroll: true });
    } else {
      list.scrollTop = scroll;
    }
    if (kind === 'file')
      activate(0);
    else if (opening && kind === 'permission')
      menu.options[0]?.focus({ preventScroll: true });
    else if (!menu.search && document.activeElement === menu.anchor)
      (menu.options.find(option => option.getAttribute('aria-selected') === 'true') ?? menu.options[0])?.focus({ preventScroll: true });
    if (!opening && !choice)
      place();
  }

  function replied(reply) {
    if (reply.ticket === attaching?.ticket) {
      const asked = attaching;
      attaching = undefined;
      if (asked.project !== project())
        return;
      if (reply.file) {
        attachment = { ...reply.file, project: asked.project };
        drawAttachment();
      }
      // A file from outside the project cannot be attached by its path. It is read like one that was pasted.
      if (reply.outside)
        void refs.add([new File([Uint8Array.from(atob(reply.outside.data), character => character.charCodeAt(0))], reply.outside.name)]);
      refs.error(reply.error);
      say();
      field().focus({ preventScroll: true });
      return;
    }
    if (!menu || reply.ticket !== menu.ticket || menu.project !== project())
      return;
    if (['profile', 'permission'].includes(menu.kind) && menu.context !== menuContext())
      return close();
    menu.revision = reply.revision;
    if (!reply.partial) {
      clearTimeout(menu.timer);
      menu.loading = false;
    }
    if (reply.saved)
      return close(true);
    if (!reply.error) {
      if (menu.kind === 'profile') {
        menu.items = reply.items ?? [];
        filterProfiles();
      } else
        listed(reply.items ?? []);
      return menu.entered && enterAgain();
    }
    if (['profile', 'permission'].includes(menu.kind)) {
      menu.items = menu.local;
      if (menu.kind === 'profile')
        filterProfiles();
      else
        listed(menu.items);
      menu.revision = undefined;
    } else {
      menu.options = [];
      menu.list.replaceChildren();
    }
    menu.status.textContent = reply.error;
  }

  /** Handles the Enter that was pressed while the list of files was still on its way, unless the text changed since. */
  function enterAgain() {
    const { anchor, entered, text } = menu;
    menu.entered = false;
    if (anchor.value === text && document.activeElement === anchor)
      anchor.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: entered === 'Tab' ? 'Tab' : 'Enter' }));
  }

  // ---------- Commands ----------
  function palette(id) {
    close();
    post({ type: 'palette', id, project: project() });
  }

  const commands = [
    { group: 'Message', label: 'Import a reference', detail: 'A document, picture or file from this computer.', run: importReference },
    { group: 'Message', label: 'Attach project file', detail: 'A saved file of this project.', run: attach },
    { group: 'Message', label: 'Mention a file', run: startMention },
    { group: 'Message', label: 'New objective', detail: 'Opens its own tab with its own conversation.', run: () => palette('objective') },
    { group: 'Agent', label: 'Choose who answers', run: () => control('profile') },
    { group: 'Agent', label: 'Permissions', detail: 'The modes of your agent, and what Alphanso may run.', run: () => control('permission') },
    ...page.terminal ? [{ group: 'Agent', label: 'Open the agent in a terminal', detail: 'Sign in or use it there. Moesis sends nothing.', run: page.terminal }] : [],
    { group: 'Agent', label: 'Coding agents', run: () => palette('agents') },
    { group: 'Agent', label: 'Your providers, models and work profiles', run: () => palette('providers') },
    { group: 'Project', label: 'Project map', run: () => palette('project') },
    { group: 'Project', label: 'Project builder', detail: 'Plan steps for agents and tasks across your projects.', run: () => palette('builder') },
    { group: 'Project', label: 'Wiki', detail: 'Areas, owners and what to review first, from your saved files.', run: () => palette('wiki') },
    { group: 'Project', label: 'Map of a public repository', run: () => palette('publicMap') },
    { group: 'Project', label: 'Engineering', run: () => palette('engineering') },
    { group: 'Project', label: 'Workbench', run: () => palette('workbench') },
    { group: 'Activity', label: 'Usage and cost', run: () => palette('usage') },
    { group: 'Activity', label: 'Earlier model runs', run: () => palette('history') },
    { group: 'Activity', label: 'Storage and activity', run: () => palette('storage') }
  ];

  function drawCommands() {
    const { kind, list, query, text } = menu;
    const needle = query.trim().toLowerCase();
    const shown = [...commands.filter(item => item.label !== 'Usage and cost' || page.costs?.()), ...page.extras?.() ?? []].filter(item => `${item.group} ${item.label}`.toLowerCase().includes(needle));
    menu.options = [];
    list.replaceChildren(...grouped(shown, item => {
      const option = row({
        role: 'option', label: item.label, detail: item.detail, run: () => {
          close();
          if (kind === 'slash') {
            // The command takes the place of what was typed, unless the text changed meanwhile.
            if (field().value !== text)
              return;
            field().value = '';
            changed();
          }
          item.run();
        }
      });
      if (kind === 'slash')
        option.addEventListener('mousedown', event => event.preventDefault());
      menu.options.push(option);
      return option;
    }));
    menu.status.textContent = shown.length ? '' : kind === 'slash' ? 'No command matches. To write about a path, put it in backticks.' : 'No command matches.';
    list.scrollTop = 0;
    if (kind === 'slash')
      activate(0);
    place();
  }

  /** Follows a / at the start of the text. Returns true while the text is a command, so it is never sent as a message. */
  function slash() {
    const input = field();
    const match = /^\/([\p{L}\p{N} -]{0,60})$/u.exec(input.value);
    if (!match || !project()) {
      if (menu?.kind === 'slash')
        close();
      return false;
    }
    if (menu?.kind !== 'slash')
      build('slash', input, 'All commands');
    Object.assign(menu, { query: match[1], text: input.value });
    drawCommands();
    return true;
  }

  function open(button, kind) {
    const same = menu?.anchor === button;
    close();
    if (same || !project())
      return;
    if (kind === 'commands') {
      build(kind, button, 'All commands');
      menu.search.focus({ preventScroll: true });
      drawCommands();
      return;
    }
    if (kind !== 'actions') {
      build(kind, button, kind === 'profile' ? 'Who answers' : 'Permissions');
      // These local choices need no discovery. Only the host can apply them.
      menu.items = kind === 'profile' ? [
        { id: 'local', label: 'Local only', detail: 'No agent gets the message. You see what Alphanso finds on this computer.', group: 'On this computer only', available: true, selected: destination?.()?.local }
      ] : [
        { id: 'ask', label: 'Ask before a check runs', detail: 'Alphanso runs a check only after you approve its exact command.', group: 'Checks by Alphanso', available: true },
        { id: 'read-only', label: 'Run no checks', detail: 'Alphanso reads the project and runs nothing.', group: 'Checks by Alphanso', available: true }
      ];
      menu.local = menu.items;
      listed(menu.items, true);
      ask();
      return;
    }
    build('actions', button, 'Add to the message');
    menu.options = [
      row({ role: 'menuitem', icon: 'attach', label: 'Import a reference', detail: 'A document, picture or file from this computer', run: importReference }),
      row({ role: 'menuitem', icon: 'file', label: attachment ? 'Replace project file' : 'Attach project file', detail: 'A saved file of this project', run: attach }),
      row({ role: 'menuitem', icon: 'mention', label: 'Mention file', run: startMention }),
      row({ role: 'menuitem', icon: 'file', label: 'Guide · Import a reference', run: () => palette('referenceGuide') }),
      row({ role: 'menuitem', icon: 'picture', label: 'Guide · Adapt a screenshot', run: () => palette('visualGuide') })
    ];
    menu.list.append(...menu.options);
    place();
    menu.options[0].focus({ preventScroll: true });
  }

  function importReference() {
    close();
    refs.choose();
  }

  function attach() {
    close();
    attaching = { project: project(), ticket: ++sequence };
    post({ type: 'composerMenu', kind: 'attach', project: attaching.project, query: '', ticket: attaching.ticket });
  }

  // ---------- Mentions ----------
  function startMention() {
    close();
    const input = field();
    const start = input.selectionStart;
    const lead = start && !/\s/.test(input.value[start - 1]) ? ' @' : '@';
    if (input.value.length - (input.selectionEnd - start) + lead.length > maximumText)
      return say('Shorten the message before you add a file.', true);
    input.setRangeText(lead, start, input.selectionEnd, 'end');
    input.focus();
    dismissed = undefined;
    typed();
    changed();
  }

  /** Follows what is typed: an @ opens the list of files above the text, and everything after it narrows the list. */
  let serial = 0, previewTimer, pendingDraft, previewResult;
  let composing = false, disabled = false, previewScope;
  const hiddenQuestions = new Set();
  function composition(active) {
    composing = active;
    predict();
  }
  function predict() {
    const ticket = ++serial;
    const identity = project();
    clearTimeout(previewTimer);
    const nextScope = JSON.stringify([identity, destination()?.session]);
    if (nextScope !== previewScope || !field()?.value) hiddenQuestions.clear();
    previewScope = nextScope;
    pendingDraft = field()?.value ?? '';
    displayPreview();
    if (identity && !composing && pendingDraft.trim())
      previewTimer = setTimeout(() => post({ type: 'contextPreview', serial: ticket, project: identity, text: pendingDraft }), 320);
  }

  function displayPreview(message) {
    if (message && (serial !== message.serial || project() !== message.project || field()?.value !== pendingDraft))
      return;
    previewResult = message;
    const list = document.getElementById('verification-questions');
    if (list && list.rendered !== message) {
      list.rendered = message;
      list.replaceChildren();
      const live = () => !disabled && !composing && list.isConnected && message && message.serial === serial &&
        field()?.value === pendingDraft && previewScope === JSON.stringify([project(), destination()?.session]);
      const button = (label, action) => {
        const el = document.createElement('button');
        el.type = 'button';
        el.className = 'link';
        el.textContent = label;
        el.onclick = () => { if (live()) action(); };
        return el;
      };
      if (live()) for (const item of (message.suggestions ?? []).slice(0, 3)) {
        if (hiddenQuestions.has(item.id)) continue;
        const row = document.createElement('div');
        const reason = document.createElement('p');
        reason.hidden = true;
        reason.textContent = item.reason;
        const review = button('Review', () => {
          reason.hidden = !reason.hidden;
          review.setAttribute('aria-expanded', String(!reason.hidden));
        });
        review.setAttribute('aria-expanded', 'false');
        row.append(item.question + ' ', review, ' ', button('Dismiss', () => {
          hiddenQuestions.add(item.id);
          row.remove();
          if (list.childElementCount === 1) list.hidden = true;
        }), reason);
        list.append(row);
      }
      list.hidden = !list.childElementCount;
      if (!list.hidden) list.append(button('Disable for this view', () => { disabled = true; list.hidden = true; }));
    }
    const target = document.getElementById('context-preview');
    if (!target)
      return;
    const rows = message?.sources ?? [];
    // Most input events have no sources. Leave an already empty preview alone:
    // changing its title and live-region text invalidates both composer views.
    if (!rows.length && target.hidden && !target.textContent && !target.title && !target.getAttribute('aria-label'))
      return;
    target.hidden = !rows.length;
    const details = rows.map(item => item.path + ':' + item.line + ' · ' + item.reason);
    target.textContent = rows.length ? (message.local ? 'Can answer locally' : message.scope) + ' · ' + rows[0].path + ':' + rows[0].line + (rows.length > 1 ? ' +' + (rows.length - 1) : '') : '';
    target.title = details.join('\n');
    if (rows.length)
      target.setAttribute('aria-label', target.textContent + ' ' + target.title);
    else
      target.removeAttribute('aria-label');
  }

  function typed() {
    revision++;
    predict();
    if (!question && message && !warning)
      say();
    if (slash())
      return;
    const input = field();
    const end = input.selectionEnd;
    const match = mentions.current(input.value, input.selectionStart, end);
    if (!match || !project()) {
      dismissed = undefined;
      if (menu?.kind === 'file')
        close();
      return;
    }
    if (dismissed === match.start)
      return;
    if (menu?.kind !== 'file')
      build('file', input, 'Project files and folders');
    Object.assign(menu, { ...match, entered: false, text: input.value });
    place();
    ask();
  }

  // A folder opens to what it holds; a file, or "Use" for the folder itself, completes the mention.
  function mention(item) {
    const input = field();
    const { text } = menu;
    // A row of an older list is not the answer to what is typed now.
    if (menu.loading)
      return;
    if (input.value !== text || input.selectionStart !== menu.end || input.selectionEnd !== menu.end)
      return close();
    const picked = mentions.complete(text, menu, item);
    if (!picked)
      return close();
    const { open: opens, replacement: next, start, stop: end } = picked;
    if (text.length - (end - start) + next.length > maximumText) {
      menu.status.textContent = 'Shorten the message before you add this file.';
      return;
    }
    input.setRangeText(next, start, end, 'end');
    input.focus({ preventScroll: true });
    if (opens)
      typed();
    else
      close();
    changed();
  }

  /** Handles a key for an open menu. Returns true when the key must not reach the text. */
  function key(event) {
    if (!menu || event.isComposing)
      return false;
    const { kind, options, search } = menu;
    const inText = typedMenu(kind);
    if (kind === 'commands' && event.key === 'Enter' && event.target === search) {
      event.preventDefault();
      options[0]?.click();
      return true;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (inText)
        dismissed = menu.start;
      close(true);
      return true;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      if (inText) {
        if (options.length)
          activate((menu.active + step + options.length) % options.length);
        return true;
      }
      const stops = [...search ? [search] : [], ...options];
      stops[(stops.indexOf(document.activeElement) + step + stops.length) % stops.length]?.focus();
      return true;
    }
    if (event.key === 'Tab' && !inText) {
      close(true);
      event.preventDefault();
      return true;
    }
    // The cursor left the mention: the list no longer belongs to what is typed, so the key chooses nothing.
    if (kind === 'file' && !event.shiftKey && (event.key === 'Enter' || event.key === 'Tab') &&
        (menu.anchor.selectionStart !== menu.end || menu.anchor.selectionEnd !== menu.end || menu.anchor.value !== menu.text)) {
      event.preventDefault();
      close();
      return true;
    }
    if (!inText || event.shiftKey || event.key !== 'Enter' && event.key !== 'Tab')
      return false;
    if (kind === 'slash' && !options.length) {
      event.preventDefault();
      return true;
    }
    if (!menu.loading && !options.length) {
      // A path that was begun and matches nothing is not sent by accident.
      if (kind === 'file' && (menu.query.includes('/') || menu.quote)) {
        event.preventDefault();
        menu.status.textContent = 'No file or folder of this project matches. Change the path, or press Escape to leave it as text.';
        return true;
      }
      close();
      return false;
    }
    // A file that is already written in full has nothing left to choose: Enter sends the message.
    if (!menu.loading && !menu.quote && event.key === 'Enter' && options[menu.active].dataset.path === menu.query) {
      close();
      return false;
    }
    // While a newer list is on its way nothing is chosen. Enter takes effect when that list arrives.
    event.preventDefault();
    if (menu.loading)
      menu.entered = event.key;
    else
      options[menu.active].click();
    return true;
  }

  /** Call after every new model: what belonged to another project is put away. */
  function sync() {
    refs.sync();
    if (menu && ['profile', 'permission'].includes(menu.kind) && menu.context !== menuContext())
      close();
    if (project() === scope && pendingDraft === field()?.value &&
        previewScope === JSON.stringify([project(), destination()?.session])) {
      if (previewResult)
        displayPreview(previewResult);
      place();
      return;
    }
    predict();
    const next = project();
    if (next === scope) return;
    // The first model has already drawn the input and its controls. Only
    // tear down and redraw if there was a previous scope or a pending action.
    const initial = scope === undefined && !attachment && !attaching && !question && !menu &&
      !message && !warning && !unanswered && !asWritten && dismissed === undefined && !warnedAbout;
    scope = next;
    if (initial) return;
    clearTimeout(question?.timer);
    asWritten = attachment = attaching = dismissed = question = unanswered = warnedAbout = undefined;
    message = '';
    warning = false;
    close();
    drawAttachment();
    update();
  }

  const outside = event => {
    if (menu && !menu.panel.contains(event.target) && !menu.anchor.contains(event.target))
      close();
  };
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('focusin', outside);
  // Revocation can leave no enabled option and return focus to the anchor.
  // Keep Escape available there, without taking keys from the editor.
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && menu && event.target === menu.anchor && !typedMenu(menu.kind))
      key(event);
  });
  window.addEventListener('resize', place);
  window.addEventListener('message', ({ data }) => {
    if (data?.type === 'composerMenu')
      replied(data);
    else if (data?.type === 'submitted')
      submitted(data);
  });

  return {
    get menuOpen() {
      return Boolean(menu);
    },
    get staging() {
      return Boolean(question?.local);
    },
    get revision() {
      return revision;
    },
    get pending() {
      return question?.text;
    },
    get busy() {
      return Boolean(question);
    },
    get message() {
      return message;
    },
    get warning() {
      return warning;
    },
    /** How many files go along with the next message. */
    get files() {
      return refs.count;
    },
    attach, close, composition, displayPreview, error: refs.error, key, open, place, predict, send, sync, typed
  };
};

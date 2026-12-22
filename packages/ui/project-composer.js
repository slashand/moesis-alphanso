// The two project inputs, in the sidebar and on the project page, share this: one message at a time, the + menu, @
// mentions, / commands and the menus of coding agents and permissions. The host checks every request again; this only asks
// and shows.
window.moesisComposer = function(page) {
  'use strict';
  const { attached, changed, control, field, post, project, update } = page;
  const maximumText = 20_000;
  const answerWait = 60000;
  const listWait = 15000;
  /** An agent may have to start before it can name its permissions. */
  const agentWait = 60000;
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const glyphs = {
    attach: 'M12.5 7.2 7 12.7a3 3 0 0 1-4.3-4.3l5.9-5.9a2 2 0 0 1 2.9 2.9l-5.7 5.6a1 1 0 0 1-1.4-1.4L9.2 4.8',
    check: 'M3.5 8.5l3 3 6-7',
    close: 'M4.5 4.5l7 7M11.5 4.5l-7 7',
    file: 'M3.5 1.8h5.2l3.8 3.8v8.6h-9zM8.7 1.8v3.8h3.8',
    folder: 'M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z',
    mention: 'M10.6 8a2.6 2.6 0 1 1-5.2 0 2.6 2.6 0 0 1 5.2 0zM10.6 5.4v3.4c0 2.2 3 1.8 3-.8A5.6 5.6 0 1 0 11.2 12.6'
  };
  let attachment;
  let attaching;
  let dismissed;
  let menu;
  let message = '';
  let question;
  let scope;
  let sequence = 0;
  let unanswered;
  let warning = false;

  // ---------- One message at a time ----------
  function say(text = '', warn = false) {
    message = text;
    warning = warn;
    update();
  }

  /** Sends the message and keeps it in the field until the host accepts exactly this one. It is never sent again by itself. */
  function send(details) {
    if (question)
      return;
    const text = field().value;
    if (slash())
      return;
    if (!text.trim())
      return say('Write a message first.', true);
    const sent = { requestId: `question-${Date.now()}-${++sequence}`, project: project(), text };
    question = sent;
    unanswered = undefined;
    sent.timer = setTimeout(() => {
      if (question !== sent)
        return;
      question = undefined;
      unanswered = sent;
      say('No answer yet. Look at the saved objectives before you send this again.', true);
    }, answerWait);
    say('Sending…');
    post({
      type: 'submit', ...details, project: sent.project, requestId: sent.requestId, text,
      attachment: attachment && { path: attachment.path, project: attachment.project, sha256: attachment.sha256 }
    });
  }

  function submitted(reply) {
    if (unanswered && reply.requestId === unanswered.requestId) {
      // The answer came after all. What is in the field may be newer, so it stays.
      unanswered = undefined;
      return say(reply.accepted ? 'The earlier message arrived. Open its objective to read the answer.' : reply.message, !reply.accepted);
    }
    if (!question || reply.requestId !== question.requestId)
      return;
    const sent = question;
    clearTimeout(sent.timer);
    question = undefined;
    if (reply.accepted) {
      if (field().value === sent.text && project() === sent.project) {
        field().value = '';
        changed();
      }
      attachment = undefined;
      drawAttachment();
    }
    say(reply.message, !reply.accepted);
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
    const anchor = menu.anchor.getBoundingClientRect();
    const width = Math.min(menu.kind === 'actions' ? 190 : 420, window.innerWidth - 16);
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
    menu = { active: 0, anchor, kind, list, loading: false, options: [], panel, project: project(), query: '', status };
    if (kind === 'commands' || kind === 'profile') {
      const search = element('input', 'composer-search');
      search.type = 'search';
      search.placeholder = kind === 'commands' ? 'Search commands' : 'Search agents and providers';
      search.setAttribute('aria-label', search.placeholder);
      search.maxLength = 200;
      search.addEventListener('input', () => {
        menu.query = search.value;
        if (kind === 'commands')
          drawCommands();
        else
          ask();
      });
      menu.search = search;
      panel.append(search);
    }
    panel.append(status, list);
    panel.addEventListener('keydown', key);
    if (typedMenu(kind))
      anchor.setAttribute('aria-controls', list.id);
    else
      anchor.setAttribute('aria-expanded', 'true');
    document.body.append(panel);
    place();
  }

  /** Asks the host for this menu's rows, or to keep a choice. Only the newest request may change the menu. */
  function ask(choice) {
    const asked = menu;
    asked.ticket = ++sequence;
    asked.loading = true;
    if (!asked.list.childElementCount)
      asked.status.textContent = asked.kind === 'permission' ? 'Asking your agent…' : 'Loading…';
    clearTimeout(asked.timer);
    asked.timer = setTimeout(() => {
      asked.loading = false;
      asked.status.textContent = 'No reply. Close this list and open it again.';
    }, asked.kind === 'permission' ? agentWait : listWait);
    clearTimeout(asked.delay);
    asked.delay = setTimeout(() => post({ type: 'composerMenu', kind: asked.kind, project: asked.project, query: asked.query, ticket: asked.ticket, choice }), asked.kind === 'file' ? 80 : 0);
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
    if (item.path === undefined)
      return row({ role: 'option', label: item.label, detail: item.detail, disabled: !item.available, selected: item.selected, run: () => ask(item.id) });
    const name = item.path.slice(item.path.lastIndexOf('/') + 1);
    const option = row({
      role: 'option', icon: item.kind, label: item.self ? `Use ${name}/` : item.kind === 'folder' ? `${name}/` : name,
      detail: item.path.includes('/') && !item.self ? item.path.slice(0, item.path.lastIndexOf('/')) : undefined, run: () => mention(item)
    });
    if (item.kind !== 'folder')
      option.dataset.path = item.path;
    // The text keeps the cursor while a row is pressed.
    option.addEventListener('mousedown', event => event.preventDefault());
    return option;
  }

  /** Rows under the name of their group, in the order in which the groups first appear. */
  function grouped(items, draw) {
    return [...new Set(items.map(item => item.group))].map(name => {
      const rows = items.filter(item => item.group === name).map(draw);
      if (!name)
        return rows;
      const group = element('div', 'composer-group');
      const heading = element('div', 'composer-heading', name);
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', name);
      heading.setAttribute('aria-hidden', 'true');
      group.append(heading, ...rows);
      return group;
    }).flat();
  }

  function listed(items) {
    const { kind, list } = menu;
    const rows = grouped(items, listedRow);
    if (kind === 'profile' && !menu.query.trim()) {
      if (!items.some(item => item.group === 'Coding agents' || item.group === 'Your providers'))
        menu.status.textContent = 'No agent or provider is set up on this computer.';
      rows.push(...grouped([{ group: 'More', label: 'Add a coding agent', detail: 'Name the command that starts it, or import a team profile.' }], item => row({ role: 'option', ...item, run: () => palette('agents') })), row({ role: 'option', label: 'Your providers', detail: 'Use a model with your own key, or a server on this computer.', run: () => palette('providers') }));
    }
    list.replaceChildren(...rows);
    menu.options = [...list.querySelectorAll('[role="option"]')].filter(option => !option.disabled);
    if (items.length)
      menu.status.textContent = '';
    else if (kind === 'file' || menu.query.trim())
      menu.status.textContent = kind === 'file' ? 'No file or folder matches.' : 'Nothing matches.';
    if (kind === 'file')
      activate(0);
    else if (!menu.search && document.activeElement === menu.anchor)
      (menu.options.find(option => option.getAttribute('aria-selected') === 'true') ?? menu.options[0])?.focus({ preventScroll: true });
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
      say(reply.error, Boolean(reply.error));
      field().focus({ preventScroll: true });
      return;
    }
    if (!menu || reply.ticket !== menu.ticket || menu.project !== project())
      return;
    clearTimeout(menu.timer);
    menu.loading = false;
    if (reply.saved)
      return close(true);
    if (!reply.error) {
      listed(reply.items ?? []);
      return menu.entered && enterAgain();
    }
    menu.options = [];
    menu.list.replaceChildren();
    menu.status.textContent = reply.error;
  }

  /** Handles the Enter that was pressed while the list of files was still on its way, unless the text changed since. */
  function enterAgain() {
    const { anchor, text } = menu;
    menu.entered = false;
    if (anchor.value === text && document.activeElement === anchor)
      anchor.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }));
  }

  // ---------- Commands ----------
  function palette(id) {
    close();
    post({ type: 'palette', id, project: project() });
  }

  const commands = [
    { group: 'Message', label: 'Attach a file', run: attach },
    { group: 'Message', label: 'Mention a file', run: startMention },
    { group: 'Message', label: 'New objective', detail: 'Opens its own tab with its own conversation.', run: () => palette('objective') },
    { group: 'Agent', label: 'Choose who answers', run: () => control('profile') },
    { group: 'Agent', label: 'Permissions', detail: 'The modes of your agent, and what Alphanso may run.', run: () => control('permission') },
    ...page.terminal ? [{ group: 'Agent', label: 'Open the agent in a terminal', detail: 'Sign in or use it there. Moesis sends nothing.', run: page.terminal }] : [],
    { group: 'Agent', label: 'Coding agents and team profiles', run: () => palette('agents') },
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
    const shown = commands.filter(item => `${item.group} ${item.label}`.toLowerCase().includes(needle));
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
      menu.search?.focus({ preventScroll: true });
      ask();
      return;
    }
    build('actions', button, 'Add to the message');
    menu.options = [
      row({ role: 'menuitem', icon: 'attach', label: attachment ? 'Attach another file' : 'Attach file', run: attach }),
      row({ role: 'menuitem', icon: 'mention', label: 'Mention file', run: startMention })
    ];
    menu.list.append(...menu.options);
    place();
    menu.options[0].focus({ preventScroll: true });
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
  function typed() {
    if (!question && message)
      say();
    if (slash())
      return;
    const input = field();
    const end = input.selectionEnd;
    const match = input.selectionStart === end && /(?:^|\s)@([^\s@]{0,200})$/.exec(input.value.slice(0, end));
    if (!match || !project()) {
      dismissed = undefined;
      if (menu?.kind === 'file')
        close();
      return;
    }
    const start = end - match[1].length - 1;
    if (dismissed === start)
      return;
    if (menu?.kind !== 'file')
      build('file', input, 'Project files and folders');
    Object.assign(menu, { end, entered: false, query: match[1], start, text: input.value });
    place();
    ask();
  }

  // A folder opens to what it holds; a file, or "Use" for the folder itself, completes the mention.
  function mention(item) {
    const input = field();
    const { end, start, text } = menu;
    if (input.value !== text)
      return close();
    const opens = item.kind === 'folder' && !item.self;
    const next = `@${item.path}${item.kind === 'folder' ? '/' : ''}${opens ? '' : ' '}`;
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
    if (!inText || event.shiftKey || event.key !== 'Enter' && event.key !== 'Tab')
      return false;
    if (kind === 'slash' && !options.length) {
      event.preventDefault();
      return true;
    }
    if (!menu.loading && !options.length) {
      close();
      return false;
    }
    // A file that is already written in full has nothing left to choose: Enter sends the message.
    if (!menu.loading && event.key === 'Enter' && options[menu.active].dataset.path === menu.query) {
      close();
      return false;
    }
    // While a newer list is on its way nothing is chosen. Enter takes effect when that list arrives.
    event.preventDefault();
    if (menu.loading)
      menu.entered = event.key === 'Enter';
    else
      options[menu.active].click();
    return true;
  }

  /** Call after every new model: what belonged to another project is put away. */
  function sync() {
    if (project() === scope) {
      place();
      return;
    }
    scope = project();
    clearTimeout(question?.timer);
    attachment = attaching = dismissed = question = unanswered = undefined;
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
    get busy() {
      return Boolean(question);
    },
    get message() {
      return message;
    },
    get warning() {
      return warning;
    },
    attach, close, key, open, place, send, sync, typed
  };
};

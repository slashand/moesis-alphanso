// What the developer adds to a message besides words: pictures, documents and files from this computer. Each becomes a
// chip above the text and goes along once, with the message that is sent next. Whatever cannot be added is said in a bar
// on top of the message box, in words that can be selected and copied. Both project inputs share this.
window.moesisReferences = function(page) {
  'use strict';
  const { destination, field, glyph, locked, places, resized } = page;
  const readers = window.moesisReferenceReaders(window.sax);
  const visual = window.moesisVisual;
  const maximumItems = 8;
  const maximumIssues = 4;
  /** Pictures of one message together, as base64 characters, and the same for PDF files. */
  const maximumPictureCharacters = 2_800_000;
  const maximumPdfCharacters = 11_200_000;
  const intents = ['Use the layout as inspiration', 'Match the colors', 'Study spacing and typography', 'Investigate a visual defect', 'Compare against the implementation'];
  const accepted = '.png,.jpg,.jpeg,.gif,.webp,.pdf,.docx,.xlsx,.pptx,.txt,.md,.csv,.tsv,.json,.yaml,.yml,.log,.xml,.html,.css,.js,.ts,.py,.sql';
  /** What is added and not sent yet. `state` is `reading` until its content is known. */
  let items = [];
  /** What could not be done, newest last. Each keeps its row, so a selection in it survives other changes. */
  let issues = [];
  let epoch = 0;
  let overlay;
  let scope;
  let recipient;
  let serial = 0;

  // ---------- Parts ----------
  function element(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined)
      node.textContent = text;
    return node;
  }

  function button(className, label, run, icon) {
    const node = element('button', className, icon ? undefined : label);
    node.type = 'button';
    if (icon) {
      node.title = label;
      node.setAttribute('aria-label', label);
      node.append(glyph(icon));
    }
    node.addEventListener('click', run);
    return node;
  }

  const sizeText = bytes => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const shownName = name => String(name || 'That file').slice(0, 140).replace(/[\r\n\u202a-\u202e\u2066-\u2069]/g, ' ');
  const ready = () => items.filter(item => item.state === 'ready');
  const used = (key, except) => ready().reduce((sum, item) => sum + (item === except ? 0 : item[key]?.length ?? 0), 0);

  // ---------- What could not be done ----------
  function drawIssues() {
    const place = places().issues;
    if (!place)
      return;
    place.hidden = !issues.length;
    if (place.childElementCount !== issues.length || issues.some((issue, position) => place.children[position] !== issue.row))
      place.replaceChildren(...issues.map(issue => issue.row));
    resized?.();
  }

  /** Says what could not be done on top of the message box. The words can be selected, copied and dismissed. */
  function error(text) {
    if (!text)
      return;
    issues = issues.filter(issue => issue.text !== text);
    const row = element('div', 'composer-issue');
    const words = element('span', 'composer-issue-text', text);
    words.tabIndex = 0;
    words.setAttribute('role', 'alert');
    const copy = button('composer-issue-action', 'Copy this message', async () => {
      let done = false;
      try {
        await navigator.clipboard.writeText(text);
        done = true;
      } catch {
        // The clipboard was refused. The words are selected, so the usual keys copy them.
        const range = document.createRange();
        range.selectNodeContents(words);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      }
      copy.replaceChildren(glyph(done ? 'check' : 'copy'));
      copy.title = done ? 'Copied' : 'Selected. Press Ctrl+C or Cmd+C to copy.';
      copy.setAttribute('aria-label', copy.title);
      clearTimeout(copy.timer);
      copy.timer = setTimeout(() => {
        copy.replaceChildren(glyph('copy'));
        copy.title = 'Copy this message';
        copy.setAttribute('aria-label', copy.title);
      }, 2000);
    }, 'copy');
    const issue = { text, row };
    const dismiss = button('composer-issue-action', 'Dismiss this message', () => {
      issues = issues.filter(other => other !== issue);
      drawIssues();
      field()?.focus({ preventScroll: true });
    }, 'close');
    row.append(words, copy, dismiss);
    issues = [...issues, issue].slice(-maximumIssues);
    drawIssues();
  }

  /** Says why one file was not added, by its name. */
  function fail(name, reason) {
    error(`Couldn’t attach ${shownName(name)}. ${reason}`);
  }

  // ---------- Chips ----------
  function detailOf(item) {
    if (item.state === 'reading')
      return 'Reading…';
    if (item.kind === 'picture')
      return !item.reviewed ? 'Review sharing' : item.png ? 'Picture + brief' : 'Brief only · no picture';
    if (item.kind === 'pdf')
      return sizeText(item.bytes);
    const section = item.info.sections.length > 1 ? item.section < 0 ? `${item.info.sections.length} ${item.info.unit}s · ` : `${item.info.sections[item.section].title} · ` : '';
    return `${section}${item.text.length.toLocaleString('en-US')} characters`;
  }

  function drawItems() {
    const place = places().chips;
    if (!place)
      return;
    place.hidden = !items.length;
    place.replaceChildren(...items.map(item => {
      const chip = element('span', `composer-file ${item.state}`);
      const open = button('composer-file-open', item.name, () => {
        if (!locked() && item.state === 'ready' && item.kind !== 'pdf')
          void review(item);
      });
      open.textContent = '';
      open.disabled = item.state !== 'ready' || item.kind === 'pdf';
      open.title = item.kind === 'picture' && item.state === 'ready' ? `${item.name} · ${item.size.join(' × ')} px · ${detailOf(item)}. Open to choose what goes with your message.`
        : item.kind === 'pdf' ? `${item.name}. A copy is saved in the project for the agent to open when you send.`
        : item.state === 'ready' ? `Look at what goes along from ${item.name}` : item.name;
      open.append(item.thumb ?? glyph(item.kind === 'picture' ? 'picture' : 'file'), element('strong', '', item.name), element('span', 'composer-file-detail', detailOf(item)));
      const remove = button('composer-remove', `Remove ${item.name}`, () => {
        if (locked())
          return;
        items = items.filter(other => other !== item);
        drawItems();
        field()?.focus({ preventScroll: true });
      }, 'close');
      chip.append(open, remove);
      return chip;
    }));
    resized?.();
  }

  // ---------- Pictures ----------
  function canvasOf(source, box, maximum) {
    const [x, y, width, height] = box;
    const factor = Math.min(1, maximum / Math.max(width, height));
    const canvas = element('canvas', '');
    canvas.width = Math.max(1, Math.round(width * factor));
    canvas.height = Math.max(1, Math.round(height * factor));
    canvas.getContext('2d', { willReadFrequently: true }).drawImage(source, x, y, width, height, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  const whole = canvas => [0, 0, canvas.width, canvas.height];

  /** The chosen part of a picture as PNG, made smaller until it fits beside the other pictures of the message. */
  function fitted(item, rect) {
    const others = used('png', item);
    for (const side of [1280, 1024, 800, 640]) {
      const selected = canvasOf(item.source, rect ?? whole(item.source), side);
      const png = selected.toDataURL('image/png').split(',')[1];
      if (png.length + others <= maximumPictureCharacters)
        return { png, selected };
    }
    return undefined;
  }

  function briefOf(selected, intent) {
    return visual.review(selected, intent).text;
  }

  function thumbOf(selected) {
    const thumb = canvasOf(selected, whole(selected), 44);
    thumb.className = 'composer-file-thumb';
    return thumb;
  }

  // ---------- Reading ----------
  function base64(bytes) {
    let binary = '';
    for (let at = 0; at < bytes.length; at += 0x8000)
      binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
    return btoa(binary);
  }

  /** Reads one file into its chip. Returns true when the developer has to choose a part because the whole does not fit. */
  async function read(file, item) {
    readers.identify(file.name, file.size);
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length !== file.size)
      throw new Error('It changed while it was read. Add it again.');
    const info = await readers.parse(file.name, bytes);
    Object.assign(item, { info, kind: info.kind, bytes: bytes.length });
    if (info.kind === 'pdf') {
      const pdf = base64(bytes);
      if (pdf.length + used('pdf', item) > maximumPdfCharacters)
        throw new Error('The PDF files of one message can be 8 MB together.');
      Object.assign(item, { pdf, text: `PDF document, ${sizeText(bytes.length)}.` });
      return false;
    }
    if (info.kind === 'picture') {
      const bitmap = await createImageBitmap(file);
      try {
        if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 16_000_000 || Math.max(bitmap.width, bitmap.height) > 8192)
          throw new Error('A picture can have 16 megapixels at most, and 8,192 pixels on a side.');
        item.source = canvasOf(bitmap, [0, 0, bitmap.width, bitmap.height], 2048);
      } finally {
        bitmap.close();
      }
      // The editable brief is independent of the PNG budget. Encode only after consent.
      const selected = canvasOf(item.source, whole(item.source), 1280);
      const generated = briefOf(selected, intents[0]);
      Object.assign(item, { intent: intents[0], generated, size: [selected.width, selected.height], text: generated, thumb: thumbOf(selected) });
      return generated.length > readers.maximumCharacters - used('text', item);
    }
    const { sections } = info;
    const everything = sections.length > 1 ? sections.map(section => `${section.title}\n${section.text}`).join('\n\n') : sections[0].text;
    if (everything.length > readers.maximumCharacters - used('text', item)) {
      Object.assign(item, { section: 0, text: '' });
      return true;
    }
    Object.assign(item, { section: sections.length > 1 ? -1 : 0, text: everything });
    return false;
  }

  /** Takes files from the clipboard, a drop or a chooser. Each is read on this computer and waits as a chip. */
  async function add(files) {
    sync();
    if (locked() || overlay)
      return error('Wait until the message before this one is taken, then add the file.');
    const target = destination();
    if (!target?.project || field()?.disabled)
      return error('Open a trusted project to add a file to a message.');
    const stamp = epoch;
    for (const file of files) {
      if (items.length >= maximumItems) {
        fail(file.name, `Up to ${maximumItems} files go along with one message.`);
        continue;
      }
      const item = { id: ++serial, name: file.name || 'pasted', state: 'reading' };
      items.push(item);
      drawItems();
      try {
        const choose = await read(file, item);
        if (stamp !== epoch)
          return;
        item.state = 'ready';
        drawItems();
        // A document longer than fits is not cut silently: the developer picks the part.
        if (choose && !await review(item, true)) {
          items = items.filter(other => other !== item);
          drawItems();
        }
      } catch (problem) {
        if (stamp !== epoch)
          return;
        items = items.filter(other => other !== item);
        drawItems();
        fail(file.name, problem?.constructor === Error && problem.message.length < 220 ? problem.message : 'It could not be read. Export a clean copy, then try again.');
      }
    }
  }

  /** Opens the file chooser of this computer. Nothing is read until a file is picked. */
  function choose() {
    if (locked() || overlay)
      return;
    const input = element('input', '');
    const stamp = epoch;
    input.type = 'file';
    input.multiple = true;
    input.accept = accepted;
    input.addEventListener('change', () => {
      if (stamp === epoch)
        void add([...input.files]);
    });
    input.click();
  }

  // ---------- Looking at what goes along ----------
  /**
   * Shows what goes along from one file and lets the developer narrow it: a part of a picture, one sheet or slide, or
   * an excerpt. With `required` the file is not in the message yet, because the whole does not fit. Resolves to
   * whether the choice was kept.
   */
  function review(item, required = false) {
    if (overlay)
      return Promise.resolve(false);
    const stamp = epoch;
    const { info } = item;
    const dialog = element('dialog', 'composer-review');
    const head = element('div', 'composer-review-row');
    const note = element('p', 'composer-review-note', `This goes to ${destination()?.label || 'the agent you choose'} with your next message, and only then. Check it for anything private.`);
    const pane = element('div', 'composer-review-pane');
    const text = element('textarea', 'composer-review-text');
    const count = element('small', 'composer-review-count');
    const warn = element('p', 'composer-review-warning');
    const foot = element('div', 'composer-review-row');
    const budget = readers.maximumCharacters - used('text', item);
    let applied = false;
    let brief = item.generated ?? '';
    let inspector;
    let intent = item.intent;
    let rect = item.rect;
    let section = item.section;
    let selected;
    const withPicture = element('input', '');
    withPicture.type = 'checkbox';
    withPicture.checked = Boolean(item.png);
    overlay = dialog;
    dialog.setAttribute('aria-label', `What goes along from ${item.name}`);
    text.spellcheck = false;
    text.setAttribute('aria-label', 'Text that goes along');
    warn.setAttribute('role', 'alert');
    head.append(element('strong', 'composer-review-title', item.name), button('composer-remove', 'Close without changes', () => dialog.close(), 'close'));

    const keep = button('composer-review-keep', required ? 'Add to the message' : 'Done', () => {
      if (stamp !== epoch || locked())
        return void (warn.textContent = 'The project changed meanwhile. Close this and add the file again.');
      if (!text.value.trim() || text.value.length > budget)
        return void (warn.textContent = 'Shorten the text, or write what the agent should know about this file.');
      const change = { intent, rect, section, text: text.value };
      if (item.kind === 'picture') {
        const chosen = withPicture.checked ? fitted(item, rect) : undefined;
        if (withPicture.checked && !chosen)
          return void (warn.textContent = 'The pictures of this message are too large together. Select a smaller part, or send the words only.');
        Object.assign(change, { generated: brief, reviewed: true, png: chosen?.png, size: [(chosen?.selected ?? selected).width, (chosen?.selected ?? selected).height], thumb: thumbOf(chosen?.selected ?? selected) });
      }
      Object.assign(item, change);
      applied = true;
      dialog.close();
    });

    function tally() {
      count.textContent = `${text.value.length.toLocaleString('en-US')} of ${budget.toLocaleString('en-US')} characters`;
      keep.disabled = !text.value.trim() || text.value.length > budget;
      warn.textContent = text.value.length > budget ? 'This is longer than fits in one message. Shorten it.' : '';
    }

    text.addEventListener('input', tally);
    if (item.kind === 'picture') {
      const { source } = item;
      const sharing = () => {
        const target = destination();
        const name = target?.label || 'The selected recipient';
        note.textContent = target?.local || !target?.agent || !target?.profile
          ? 'Local preview only. Choose a recipient in the composer to send a reference. Review sharing again after switching.'
          : withPicture.checked
          ? name + ' will get the selected picture and the brief. Image input may cost more. Review the crop for private information.'
          : name + ' will get the filename and the brief only. To show the actual screenshot, select “Send the picture itself”.';
        keep.textContent = withPicture.checked ? 'Use picture + brief' : 'Use brief only';
      };
      note.setAttribute('role', 'status');
      withPicture.addEventListener('change', sharing);
      sharing();
      const shown = canvasOf(source, whole(source), 780);
      const context = shown.getContext('2d');
      const purpose = element('select', 'composer-review-choice');
      const controls = element('div', 'composer-review-row');
      const option = element('label', 'composer-review-option');
      let first = true;
      let from;
      shown.className = 'composer-review-picture';
      shown.setAttribute('aria-label', 'Drag to select the part of the picture to analyze');
      purpose.setAttribute('aria-label', 'What the picture is for');
      for (const label of intents) {
        const choice = element('option', '', label);
        choice.value = label;
        purpose.append(choice);
      }
      purpose.value = intent;
      const point = event => {
        const box = shown.getBoundingClientRect();
        return { x: (event.clientX - box.left) * source.width / box.width, y: (event.clientY - box.top) * source.height / box.height };
      };

      const refresh = () => {
        inspector?.reset();
        selected = canvasOf(source, rect ?? whole(source), 1280);
        const next = briefOf(selected, intent);
        let edited = false;
        // The measured words follow the selection. What the developer wrote stays.
        if (!text.value.trim() || text.value === brief)
          text.value = next;
        else if (brief && text.value.startsWith(brief))
          text.value = next + text.value.slice(brief.length);
        else
          edited = Boolean(brief);
        brief = next;
        context.clearRect(0, 0, shown.width, shown.height);
        context.drawImage(source, 0, 0, shown.width, shown.height);
        if (rect) {
          const [x, y, width, height] = rect;
          const across = shown.width / source.width;
          const down = shown.height / source.height;
          context.fillStyle = '#060a11bb';
          context.fillRect(0, 0, shown.width, shown.height);
          context.drawImage(source, x, y, width, height, x * across, y * down, width * across, height * down);
          context.strokeStyle = '#83d4ff';
          context.lineWidth = 2;
          context.strokeRect(x * across, y * down, width * across, height * down);
        }
        tally();
        if (edited && !first && !warn.textContent)
          warn.textContent = 'The selection changed. Check your words against it.';
        first = false;
      };

      purpose.addEventListener('change', () => {
        intent = purpose.value;
        refresh();
      });
      shown.addEventListener('pointerdown', event => {
        shown.setPointerCapture(event.pointerId);
        from = point(event);
      });
      shown.addEventListener('pointermove', event => {
        if (!from)
          return;
        const box = readers.cropRect(from, point(event), source.width, source.height);
        if (!box)
          return;
        context.drawImage(source, 0, 0, shown.width, shown.height);
        context.strokeStyle = '#51d6ff';
        context.lineWidth = 3;
        context.strokeRect(...box.map((value, position) => value * (position % 2 ? shown.height / source.height : shown.width / source.width)));
      });
      shown.addEventListener('pointerup', event => {
        if (!from)
          return;
        rect = readers.cropRect(from, point(event), source.width, source.height) ?? rect;
        from = undefined;
        refresh();
      });
      shown.addEventListener('pointercancel', () => {
        from = undefined;
        refresh();
      });
      option.append(withPicture, document.createTextNode(' Send the picture itself'));
      controls.append(purpose, button('composer-review-button', 'Whole picture', () => {
        rect = undefined;
        refresh();
      }));
      pane.append(option, element('p', 'composer-review-note', 'For file-based agents, sharing saves a copy in .moesis/attachments. Apply your choice here, then press Send in the composer.'),
        shown, element('p', 'composer-review-note', 'Drag to analyze a region. Measurements are estimates for the selected crop.'), controls);
      text.value = item.text || brief;
      refresh();
      inspector = window.moesisVisualInspector(pane, visual, () => dialog.open && stamp === epoch ? selected : undefined, readers.identify);
      dialog.recipientChanged = () => {
        inspector.reset();
        withPicture.checked = false;
        sharing();
        warn.textContent = 'The recipient changed. Review the brief and picture sharing before sending.';
      };
    } else {
      const { sections } = info;
      const everything = sections.length > 1 ? sections.map(part => `${part.title}\n${part.text}`).join('\n\n') : sections[0].text;
      const select = element('select', 'composer-review-choice');
      const hint = element('p', 'composer-review-note');
      const source = element('textarea', 'composer-review-text source');
      const take = button('composer-review-button', 'Use the selected text', () => {
        if (source.selectionStart === source.selectionEnd)
          return void (warn.textContent = 'Select the part to send in the text above first.');
        text.value = source.value.slice(source.selectionStart, source.selectionEnd);
        tally();
      });
      select.setAttribute('aria-label', `Which ${info.unit} goes along`);
      source.readOnly = true;
      source.spellcheck = false;
      source.setAttribute('aria-label', 'The whole text. Select the part to send.');
      if (sections.length > 1 && everything.length <= budget) {
        const all = element('option', '', `All ${sections.length} ${info.unit}s`);
        all.value = '-1';
        select.append(all);
      }
      sections.forEach(({ title }, position) => {
        const choice = element('option', '', title);
        choice.value = String(position);
        select.append(choice);
      });
      if (section < 0 && everything.length > budget)
        section = 0;
      select.value = String(section);

      const load = () => {
        const whole = section < 0 ? everything : sections[section].text;
        const cut = whole.length > budget;
        source.hidden = take.hidden = !cut;
        source.value = cut ? whole : '';
        text.value = cut ? '' : whole;
        hint.textContent = [info.help, cut ? 'This is longer than fits in one message. Select the part to send, then choose Use the selected text.' : ''].filter(Boolean).join(' ');
        hint.hidden = !hint.textContent;
        tally();
      };

      select.addEventListener('change', () => {
        section = Number(select.value);
        load();
      });
      if (sections.length > 1)
        pane.append(select);
      pane.append(hint, source, take);
      load();
      if (item.text)
        text.value = item.text;
    }
    foot.append(count, button('composer-review-button', 'Cancel', () => dialog.close()), keep);
    dialog.append(head, note, pane, element('strong', 'composer-review-caption', 'Text that goes along'), text, warn, foot);
    document.body.append(dialog);
    tally();
    return new Promise(resolve => {
      dialog.addEventListener('close', () => {
        inspector?.dispose();
        dialog.remove();
        if (overlay === dialog)
          overlay = undefined;
        drawItems();
        field()?.focus({ preventScroll: true });
        resolve(applied);
      });
      dialog.showModal();
    });
  }

  // ---------- Sending ----------
  /** Review each unconfirmed image locally. Closing the dialog never submits the draft. */
  function reviewPictures() {
    if (overlay)
      return true;
    const pending = items.filter(item => item.kind === 'picture' && item.state === 'ready' && !item.reviewed);
    if (!pending.length)
      return false;
    const stamp = epoch;
    void (async () => {
      for (const item of pending)
        if (stamp !== epoch || !items.includes(item) || locked() || !await review(item))
          break;
    })().catch(() => error('Could not open the picture review. Open the picture chip and check the selection.'));
    return true;
  }

  /**
   * What goes along with the message that is sent now, addressed to who answers at this moment. Throws with the reason
   * when it cannot go. Returns nothing when no file was added.
   */
  function payload() {
    if (overlay || items.some(item => item.state !== 'ready'))
      throw new Error('A file is still being read. Send again in a moment.');
    if (!items.length)
      return undefined;
    if (items.some(item => item.kind === 'picture' && !item.reviewed))
      throw new Error('Review picture sharing before sending this message.');
    const target = destination();
    if (!target?.project)
      throw new Error('Open a trusted project to send files with a message.');
    if (scope !== scopeOf(target) || recipient !== recipientOf(target)) {
      sync();
      throw new Error('The destination changed. Check the attached files before sending.');
    }
    if (target.local)
      throw new Error('Local only is chosen, so nobody would receive the files. Choose who answers, or remove the files.');
    if (!target.agent || !target.profile)
      throw new Error('Choose who answers first. The files go to that agent or provider.');
    return {
      project: target.project, session: target.session ?? '', profile: target.profile, agent: target.agent,
      parts: items.map(({ name, kind, pdf, png, text }) => ({ name, text, ...kind === 'picture' ? { visual: true } : {}, ...png ? { png } : {}, ...pdf ? { pdf } : {} }))
    };
  }

  /** Puts away what went along with an accepted message: exactly the files that were sent, and what was said before. */
  function clear(sent = items) {
    items = items.filter(item => !sent.includes(item));
    issues = [];
    drawItems();
    drawIssues();
  }

  /** The files that go along if the message is sent now, so the same ones can be put away when it is accepted. */
  const held = () => [...items];
  const scopeOf = target => JSON.stringify([target?.project, target?.session ?? '']);
  const recipientOf = target => JSON.stringify([target?.agent, target?.profile, target?.local]);

  /** Call after every new model. What belonged to another project is put away, and the parts are drawn where they belong. */
  function sync() {
    const target = destination();
    const now = scopeOf(target);
    const next = recipientOf(target);
    if (scope !== undefined && scope !== now) {
      epoch++;
      overlay?.close();
      items = [];
      issues = [];
    } else if (recipient !== undefined && recipient !== next) {
      overlay?.recipientChanged?.();
      const shared = items.filter(item => item.png);
      for (const item of items.filter(item => item.kind === 'picture')) {
        item.png = undefined;
        item.reviewed = false;
      }
      if (shared.length)
        error('The recipient changed. Picture sharing is off. Review the picture chips to include pixels again.');
    }
    recipient = next;
    scope = now;
    drawItems();
    drawIssues();
  }

  const listening = new AbortController();
  const inside = event => {
    const input = field();
    return Boolean(input) && (event.target === input || Boolean(input.closest('form, .compose')?.contains(event.target)));
  };
  document.addEventListener('paste', event => {
    const files = [...event.clipboardData?.files ?? []];
    // Cells and words copied from an office program bring a picture of themselves. The words are what was meant.
    if (!files.length || !inside(event) || overlay || event.clipboardData.getData('text/plain').trim())
      return;
    event.preventDefault();
    event.stopPropagation();
    void add(files);
  }, { capture: true, signal: listening.signal });
  for (const kind of ['dragover', 'drop'])
    document.addEventListener(kind, event => {
      if (!inside(event) || overlay || ![...event.dataTransfer?.types ?? []].includes('Files'))
        return;
      event.preventDefault();
      event.stopPropagation();
      if (kind === 'drop')
        void add([...event.dataTransfer.files]);
    }, { capture: true, signal: listening.signal });

  return {
    get busy() {
      return Boolean(overlay) || items.some(item => item.state !== 'ready');
    },
    get count() {
      return items.length;
    },
    add, choose, clear, error, fail, held, payload, reviewPictures, sync,
    dispose() {
      listening.abort();
      epoch++;
      overlay?.close();
      items = [];
      issues = [];
    }
  };
};

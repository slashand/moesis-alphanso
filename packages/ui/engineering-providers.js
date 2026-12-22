// The developer's own providers, the models there and the work profiles that use them. The page supplies its drawing tools
// as `kit`. A key that is typed here stays in the memory of this page until it is saved, and is never written to its state.
window.moesisProviders = kit => {
  'use strict';
  const { button, card, choice, code, draft, draw, empty, go, h, model, more, note, opened, plural, post, primary, value, when } = kit;
  const mark = (text, tone = 'plain', title) => h('span', { class: `badge ${tone}`, title }, text);
  const formats = { chat: 'Chat Completions', responses: 'Responses', messages: 'Messages', generate: 'Generate content', ollama: 'Ollama' };
  const keyStates = { missing: ['Key missing', 'warn'], 'not-needed': ['No key needed', 'plain'], optional: ['No key saved', 'plain'], saved: ['Key saved', 'good'] };
  const accessStates = { answered: ['Works', 'good'], failed: ['Not available', 'bad'], listed: ['Listed, not used yet', 'plain'], untested: ['Not used yet', 'plain'] };
  const templates = [['Coding', 'ask', ['Coding']], ['Planning', 'read', ['Planning']], ['Review', 'read', ['Review']], ['Questions', 'read', ['Questions']], ['Database migration', 'ask', ['Database migration']]];
  const usualPurposes = ['Coding', 'Planning', 'Review', 'Questions', 'Tests', 'Documentation'];
  const view = () => model().providers;

  /** A name as it is compared before a removal, so nobody has to find a long dash on the keyboard. */
  const plain = text => text.trim().toLowerCase().replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s+/g, ' ');

  /** A field whose every change is drawn at once, because the notes and buttons beside it depend on it. */
  function live(id, label, read, write, options = {}) {
    const input = h(options.rows ? 'textarea' : 'input', {
      id, type: options.rows ? undefined : options.type ?? 'text', rows: options.rows, maxlength: options.limit ?? 200, placeholder: options.placeholder, autocomplete: 'off', spellcheck: options.rows ? 'true' : 'false',
      inputmode: options.mode, 'aria-describedby': options.note ? `${id}-note` : undefined, onkeydown: options.keydown
    });
    input.value = read() ?? '';
    input.addEventListener('input', event => {
      write(input.value);
      if (!event.isComposing)
        draw(id, true);
    });
    input.addEventListener('compositionend', () => draw(id, true));
    return h('div', { class: `field ${options.class ?? ''}` }, h('label', { for: id }, label), options.beside ? h('div', { class: 'beside' }, input, options.beside) : input, options.note && h('small', { id: `${id}-note`, class: options.tone }, options.note));
  }

  const choices = (label, entries, chosen, pick) => h('div', { class: 'choices', role: 'radiogroup', 'aria-label': label }, entries.map(([id, text, title]) => h('button', {
    type: 'button', role: 'radio', id: `${label.replace(/\W+/g, '-').toLowerCase()}-${id || 'auto'}`, class: 'pick', 'aria-checked': String(id === chosen), title, onclick: event => {
      pick(id);
      draw(event.currentTarget.id);
    }
  }, text)));

  /**
   * The skills a profile receives: Moesis's own and those of the library. Their instructions go with every message to its
   * model; nothing a skill asks for changes what the profile may do.
   */
  function skillChooser(form) {
    const offered = view().skillChoices;
    const gone = form.skills.filter(id => !offered.some(item => item.id === id));
    return h('div', { class: 'field full' }, h('span', {}, 'Skills (optional)'),
      offered.length ? h('div', { class: 'choices' }, offered.map(item => h('button', {
        type: 'button', id: `profile-skill-${item.id.replace(/[^a-z0-9]+/gi, '-')}`, class: 'pick', 'aria-pressed': String(form.skills.includes(item.id)), disabled: !item.usable && !form.skills.includes(item.id),
        title: item.usable ? item.description : 'It holds scripts or asks for tools. Trust it on the Skills page first.', onclick: event => {
          form.skills = form.skills.includes(item.id) ? form.skills.filter(id => id !== item.id) : [...form.skills, item.id].slice(0, 32);
          draw(event.currentTarget.id);
        }
      }, item.name))) : h('small', {}, 'No skill yet.'),
      gone.length > 0 && h('small', {}, `${gone.map(id => id.replace(/^(?:library|moesis)\//, '')).join(', ')} ${gone.length === 1 ? 'is' : 'are'} no longer there and will be left out.`),
      h('small', {}, 'Its model receives the instructions of each chosen skill. The profile keeps its own rights. ', h('button', { type: 'button', class: 'link', onclick: () => go('skills') }, 'Manage skills')));
  }

  const chip = (id, text, drop, label) => h('span', { class: 'chip' }, text, h('button', { type: 'button', id, class: 'link', 'aria-label': label, title: label, onclick: drop }, '×'));

  // ---------- Removing ----------
  /**
   * The button of a removal. It removes nothing: it opens the panel below, which says what stops working and waits for
   * the name.
   */
  const removing = (key, label, verb = 'Remove…') => button(`drop-${key}`, verb, () => {
    draft.removal = draft.removal === key ? undefined : key;
    delete draft[`typed-${key}`];
    draw(draft.removal ? `typed-${key}` : `drop-${key}`);
  }, { class: 'quiet', label: `Remove ${label}` });

  function removalPanel(key, { confirm, consequences, name, run }) {
    if (draft.removal !== key)
      return undefined;
    const id = `typed-${key}`;
    const agreed = () => plain(draft[id] ?? '') === plain(name);
    const close = () => {
      delete draft.removal;
      delete draft[id];
    };
    const go = () => {
      if (!agreed())
        return;
      run(draft[id]);
      close();
      draw(`drop-${key}`);
    };
    return h('div', { class: 'danger-zone', role: 'group', 'aria-label': `Remove ${name}` }, h('strong', {}, confirm), h('ul', {}, consequences.filter(Boolean).map(item => h('li', {}, item))),
      h('div', { class: 'row' }, live(id, ['Type ', h('strong', {}, name), ' to confirm'], () => draft[id], text => {
        draft[id] = text;
      }, {
        limit: 300, class: 'wide', keydown: event => {
          if (event.key === 'Enter')
            go();
        }
      }), h('div', { class: 'actions' }, button(`${id}-go`, 'Remove for good', go, { class: 'danger', disabled: !agreed() }), button(`${id}-keep`, 'Keep it', () => {
        close();
        draw(`drop-${key}`);
      }))));
  }

  const namesOf = items => items.map(item => `“${item.label}”`).join(', ');
  const relyingOn = profiles => view().profiles.filter(item => !profiles.includes(item) && item.fallback.some(id => profiles.some(profile => profile.id === id)));
  const lostProfiles = profiles => [profiles.length > 0 && `${plural(profiles.length, 'work profile')} ${profiles.length === 1 ? 'goes' : 'go'} with it: ${namesOf(profiles)}. Conversations stay readable but need another agent to continue.`,
  relyingOn(profiles).length > 0 && `${namesOf(relyingOn(profiles))} ${relyingOn(profiles).length === 1 ? 'loses' : 'lose'} a fallback.`];

  // ---------- The form of a provider ----------
  const combo = { open: false, active: -1, items: [] };
  const look = { count: 0, signature: undefined, request: undefined, timer: undefined };
  const sameAddress = (left, right) => left.trim().replace(/\/+$/, '').replace('//localhost', '//127.0.0.1') === right.trim().replace(/\/+$/, '').replace('//localhost', '//127.0.0.1');

  function addressOf(text) {
    let url;
    try {
      url = new URL(text.trim());
    } catch {
      return undefined;
    }
    const here = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
    if (url.username || url.password || url.search || url.hash || url.protocol !== 'https:' && !(url.protocol === 'http:' && here))
      return undefined;
    return { here, bare: here && url.protocol === 'http:' && /^\/?(?:v1|api)?\/?$/.test(url.pathname), host: url.hostname };
  }

  /** A name for a new provider, from the name of its key or from its address. */
  function suggestedName(form) {
    const titled = word => word && word[0].toUpperCase() + word.slice(1).toLowerCase();
    const key = view().found?.keys.find(item => item.id === form.found)?.name.replace(/[^a-z0-9]+/gi, '_').replace(/_?(?:API|ACCESS|AUTH|SECRET|TOKEN|KEY|BASE|URL)(?=_|$)/gi, '').replace(/^_+|_+$/g, '');
    if (key && /^[a-z]/i.test(key) && key.length <= 40)
      return key.split('_').filter(Boolean).map(titled).join(' ');
    const address = addressOf(form.address);
    if (!address)
      return '';
    return address.here ? 'This computer' : titled(address.host.split('.').filter(part => !['www', 'api'].includes(part)).at(-2) ?? address.host);
  }

  const open = (connection, focus) => {
    const known = view().providers.find(item => item.id === connection);
    if (view().found)
      post('providerFileClose');
    draft.provider = { connection, address: known?.address ?? '', format: known?.format ?? '', label: known?.label ?? '', auto: '', key: '', found: undefined, models: [], text: '', revision: 0, sent: undefined };
    Object.assign(look, { signature: undefined, request: undefined });
    delete draft.removal;
    draw(focus ?? 'provider-address');
  };
  const close = () => {
    const { connection } = draft.provider ?? {};
    clearTimeout(look.timer);
    delete draft.provider;
    if (view().found)
      post('providerFileClose');
    draw(connection ? `provider-change-${connection}` : 'provider-new');
  };

  /** Models that match what is typed: the exact ID first, then IDs that start with it, that contain it, and names. */
  function ranked(listing, text) {
    const wanted = text.trim().toLowerCase();
    const rank = id => {
      const lower = id.toLowerCase();
      const name = (listing.names[id] ?? '').toLowerCase();
      return lower === wanted ? 0 : lower.startsWith(wanted) ? 1 : lower.includes(wanted) ? 2 : name.includes(wanted) ? 3 : 4;
    };
    return wanted ? listing.models.map(id => [rank(id), id]).filter(([at]) => at < 4).sort((left, right) => left[0] - right[0] || left[1].localeCompare(right[1])).map(([, id]) => id) : listing.models;
  }

  function addModel(form, id) {
    const wanted = id.trim();
    if (!wanted || /\s/.test(wanted))
      return;
    if (!form.models.includes(wanted))
      form.models.push(wanted);
    form.text = '';
    Object.assign(combo, { open: false, active: -1 });
    draw('provider-model');
  }

  function modelField(form, listing, known) {
    const listed = listing?.state === 'listed' ? listing : undefined;
    const have = new Set([...known?.models.map(item => item.model) ?? [], ...form.models]);
    const matches = listed ? ranked(listed, form.text).filter(id => !have.has(id)) : [];
    const text = form.text.trim();
    combo.items = text && !/\s/.test(text) && !have.has(text) && !matches.includes(text) ? [...matches, undefined] : matches;
    combo.active = Math.min(combo.active, combo.items.length - 1);
    const showing = combo.open && listed && combo.items.length > 0;
    const pick = position => addModel(form, combo.items[position] ?? form.text);
    const input = h('input', {
      id: 'provider-model', type: 'text', role: 'combobox', maxlength: 200, autocomplete: 'off', spellcheck: 'false', placeholder: listed ? 'Search the listed models' : 'Model ID, as the provider writes it', 'aria-autocomplete': 'list',
      'aria-expanded': String(Boolean(showing)), 'aria-controls': 'provider-model-list', 'aria-describedby': 'provider-model-note', 'aria-activedescendant': showing && combo.active >= 0 ? `provider-model-${combo.active}` : undefined,
      onclick: () => {
        if (combo.open || !listed)
          return;
        combo.open = true;
        draw('provider-model', true);
      },
      onblur: () => setTimeout(() => {
        // The list is taken away by itself: a full redraw here would swallow the press that moved the focus.
        if (document.activeElement?.id !== 'provider-model') {
          combo.open = false;
          document.getElementById('provider-model-list')?.remove();
        }
      }, 150),
      onkeydown: event => {
        const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
        if (step && listed && combo.items.length) {
          event.preventDefault();
          combo.active = combo.open ? (combo.active + step + combo.items.length) % combo.items.length : 0;
          combo.open = true;
          draw('provider-model', true);
          document.getElementById(`provider-model-${combo.active}`)?.scrollIntoView({ block: 'nearest' });
        } else if (event.key === 'Enter') {
          event.preventDefault();
          if (showing && combo.active >= 0)
            pick(combo.active);
          else
            addModel(form, form.text);
        } else if (event.key === 'Escape' && combo.open) {
          event.stopPropagation();
          combo.open = false;
          draw('provider-model', true);
        }
      }
    });
    input.value = form.text;
    input.addEventListener('input', event => {
      form.text = input.value;
      Object.assign(combo, { open: true, active: -1 });
      if (!event.isComposing)
        draw('provider-model', true);
    });
    const waiting = look.request && !listing;
    const state = waiting ? 'Looking up the models for this key…' : !listing ? 'Enter the address and the key to see its models, or type a model ID.' : listed ? `${plural(listed.models.length, 'model')} listed. Choose one or more.` : listing.reason;
    return h('div', { class: 'field full' }, h('label', { for: 'provider-model' }, known?.models.length ? 'Add models' : 'Models'),
      form.models.length > 0 && h('div', { class: 'chips' }, form.models.map(id => chip(`provider-model-drop-${id}`, code(id), () => {
        form.models = form.models.filter(item => item !== id);
        draw('provider-model');
      }, `Leave out ${id}`))),
      h('div', { class: 'beside' }, h('div', { class: 'combo' }, input, showing && h('ul', { id: 'provider-model-list', class: 'combo-list', role: 'listbox', 'aria-label': 'Models of this provider' }, combo.items.slice(0, 300).map((id, position) => h('li', {
        id: `provider-model-${position}`, role: 'option', 'aria-selected': String(position === combo.active), onmousedown: event => event.preventDefault(), onclick: () => pick(position)
      }, id === undefined ? ['Use this exact ID: ', code(text)] : [h('span', {}, id), listed.names[id] && listed.names[id] !== id && h('small', {}, listed.names[id])])))),
        button('provider-model-add', 'Add', () => addModel(form, form.text), { disabled: !text || /\s/.test(text) })),
      h('small', { id: 'provider-model-note', class: listing?.state === 'refused' ? 'bad' : undefined, role: 'status' }, state));
  }

  /** Asks the host for the models, after a pause in typing and once for each address, format and key. */
  function schedule(form, ready) {
    const signature = JSON.stringify([form.connection, form.address.trim(), form.format, form.revision, form.found]);
    if (look.signature === signature)
      return;
    clearTimeout(look.timer);
    look.request = undefined;
    if (!ready)
      return;
    look.timer = setTimeout(() => {
      if (draft.provider !== form)
        return;
      look.signature = signature;
      look.request = `look-${++look.count}`;
      post('providerLook', {
        request: look.request, address: form.address.trim(), ...(form.connection ? { connection: form.connection } : {}), ...(form.format ? { format: form.format } : {}), ...(form.key.trim() ? { key: form.key.trim() } : form.found ? { found: form.found } : {})
      });
      draw(undefined, true);
    }, 700);
  }

  function foundKeys(form) {
    const { found } = view();
    if (!found)
      return undefined;
    const use = item => {
      form.found = item.recognized ? undefined : item.id;
      form.key = item.recognized ?? '';
      form.revision++;
      if (item.address)
        form.address = item.address;
      if (item.model && !form.models.includes(item.model))
        form.models.push(item.model);
      if (!form.label || form.label === form.auto)
        form.label = form.auto = suggestedName({ ...form, found: item.id });
      draw(form.address ? 'provider-label' : 'provider-address');
    };
    return h('div', { class: 'preview' }, h('div', { class: 'line' }, h('strong', {}, found.keys.length ? `${plural(found.keys.length, 'key')} in ${found.file}` : `No key was found in ${found.file}`), button('provider-file-close', 'Close', () => {
      form.found = undefined;
      post('providerFileClose');
    }, { class: 'quiet' })),
      found.image && found.keys.length > 0 && note('Read from a picture. Compare every character with it before you save.'),
      found.keys.length > 0 && h('ul', { class: 'boundaries' }, found.keys.map(item => h('li', {}, h('header', {}, h('h3', {}, item.name), button(`provider-found-${item.id}`, form.found === item.id ? 'In use' : 'Use this key', () => use(item), { disabled: form.found === item.id })),
        h('p', { class: 'facts' }, item.where, ` · ${item.length} characters`, item.address && [' · ', code(item.address)], item.model && [' · ', code(item.model)])))));
  }

  function providerForm() {
    const form = draft.provider;
    const known = view().providers.find(item => item.id === form.connection);
    if (!form.connection && (!form.label || form.label === form.auto))
      form.label = form.auto = suggestedName(form);
    const address = addressOf(form.address);
    const moved = known && (!sameAddress(form.address, known.address) || form.format !== known.format);
    const keyless = address?.bare && ['', 'chat', 'responses', 'ollama'].includes(form.format);
    const savedKey = known?.key === 'saved' && !moved;
    const given = Boolean(form.key.trim() || form.found);
    schedule(form, Boolean(address) && (keyless || address.here || savedKey || form.key.trim().length >= 8 || Boolean(form.found)));
    const { listing } = view();
    const current = look.request && listing?.request === look.request ? listing : undefined;
    const format = form.format || current?.format;
    const loose = form.text.trim();
    const changed = !known || moved || form.label.trim() !== known.label || given || form.models.length > 0;
    const problem = !form.address.trim() ? 'Enter the address of the provider.' : !address ? 'The address starts with https://. Only a server on this computer may use http://.' : !keyless && !address.here && !given && !savedKey ? moved ? 'The address changed, so enter the key for it. A saved key never goes to a new address.' : 'Enter the key.'
      : !form.label.trim() ? 'Give the provider a name.' : loose ? `Choose “${loose}” from the list, or press Enter to add it as typed.` : !changed ? 'Nothing has changed.' : undefined;
    const save = () => {
      if (problem || form.sent !== undefined && !kit.failed())
        return;
      form.sent = view().saved?.count ?? 0;
      post('providerSave', {
        label: form.label.trim(), address: form.address.trim(), models: form.models, ...(form.connection ? { connection: form.connection } : {}), ...(format ? { format } : {}), ...(form.key.trim() ? { key: form.key.trim() } : form.found ? { found: form.found } : {})
      });
      draw('provider-save');
    };
    const submit = event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        save();
      }
    };
    const usedKey = view().found?.keys.find(item => item.id === form.found);
    const recognized = view().found?.keys.some(item => item.recognized && item.recognized === form.key);
    return h('div', { class: 'preview', role: 'group', 'aria-label': known ? `Change ${known.label}` : 'New provider' }, h('h3', {}, known ? `Change ${known.label}` : 'New provider'),
      h('div', { class: 'row' },
        live('provider-address', 'Address', () => form.address, text => {
          form.address = text;
        }, { limit: 400, class: 'wide', mode: 'url', placeholder: 'https://… from its documentation', keydown: submit, note: keyless ? 'A server on this computer. It needs no key.' : 'The base URL, or the full address of a request.' }),
        !keyless && live('provider-key', 'Key', () => form.key, text => {
          form.key = text;
          form.found = undefined;
          form.revision++;
        }, {
          limit: 4096, class: 'wide', type: recognized ? 'text' : 'password', placeholder: usedKey ? `${usedKey.name} from ${view().found.file}` : savedKey ? 'Saved. Enter another one to replace it' : 'Paste the key', keydown: submit,
          beside: button('provider-file', 'From a file…', () => post('providerFile'), { title: 'Any .env file, JSON, YAML, TOML, CSV, TSV, text, or a screenshot' }), note: recognized ? 'Read from the picture. Compare every character.' : 'Kept in the secret storage of your editor and sent only to this address.'
        })),
      foundKeys(form),
      h('div', { class: 'row' }, live('provider-label', 'Name', () => form.label, text => {
        form.label = text;
      }, { keydown: submit, placeholder: 'How it appears in your agent list' })),
      modelField(form, current?.result, known),
      more('provider-format', ['Format: ', form.format ? formats[form.format] : format ? `${formats[format]}, recognized automatically` : 'recognized automatically'], () => h('div', { class: 'stack' }, choices('Format', [['', 'Automatic'], ...Object.entries(formats)], form.format, id => {
        form.format = id;
      }), note('Automatic looks at the address and at how the provider lists its models. Choose one when its documentation names another.'))),
      h('div', { class: 'actions' }, primary('provider-save', form.sent !== undefined && !kit.failed() ? 'Saving…' : known ? 'Save changes' : form.models.length ? 'Save provider' : 'Save without a model', save, { disabled: Boolean(problem) || form.sent !== undefined && !kit.failed() }), button('provider-cancel', 'Cancel', close)),
      h('p', { class: 'note', role: 'status' }, problem ?? (known ? 'Its work profiles stay as they are.' : form.models.length ? `${plural(form.models.length, 'work profile')} will appear in the agent list. Each asks before it changes a file, until you choose otherwise.` : 'You can add models later.')));
  }

  // ---------- Providers ----------
  function providerEntry(item) {
    const label = item.label;
    const its = models => view().profiles.filter(profile => models.some(entry => entry.id === profile.model));
    const keyed = item.key === 'saved';
    return h('li', { id: `provider-${item.id}`, class: draft.provider?.connection === item.id ? 'current' : undefined },
      h('header', {}, h('h3', {}, label), mark(...keyStates[item.key], item.keyUtc && `Saved ${when(item.keyUtc)}`), h('div', { class: 'actions' },
        button(`provider-models-${item.id}`, 'Add models', () => open(item.id, 'provider-model'), { label: `Add models of ${label}` }), button(`provider-change-${item.id}`, item.key === 'missing' ? 'Add its key' : 'Change', () => open(item.id, item.key === 'missing' ? 'provider-key' : 'provider-label'), { label: `Change ${label}` }),
        keyed && removing(`key-${item.id}`, `the key of ${label}`, 'Remove key…'), removing(`provider-${item.id}`, label))),
      h('p', { class: 'facts' }, `${formats[item.format]} · `, code(item.address), ' ', button(`provider-copy-${item.id}`, 'Copy', () => post('providerCopy', { connection: item.id }), { class: 'link', label: `Copy the address of ${label}` })),
      removalPanel(`key-${item.id}`, {
        name: label, confirm: `Remove the key of ${label} from this computer?`, run: typed => post('providerKeyRemove', { connection: item.id, typed }),
        consequences: [its(item.models).length ? `${namesOf(its(item.models))} cannot answer until you enter a key again.` : 'No work profile uses it now.', 'The provider, its models and its profiles stay.', 'The key stays valid at the provider. Withdraw it there if it became known.']
      }),
      removalPanel(`provider-${item.id}`, {
        name: label, confirm: `Remove ${label}?`, run: typed => post('providerRemove', { connection: item.id, typed }),
        consequences: [item.models.length > 0 && `${plural(item.models.length, 'model')} and the saved address go.`, ...lostProfiles(its(item.models)), keyed && 'Its key is deleted from this computer and cannot be shown again.']
      }),
      item.models.length ? kit.table(`Models of ${label}`, ['Model', 'Access', 'Used by', ''], item.models.map(entry => [code(entry.model), [h('div', {}, mark(...accessStates[entry.access])), entry.note && entry.access !== 'untested' && h('small', {}, entry.note, entry.observedUtc && ` ${when(entry.observedUtc)}`), entry.access === 'untested' && entry.note && h('small', {}, entry.note)],
      its([entry]).map(profile => profile.label).join(', ') || 'No profile', h('div', { class: 'actions' }, button(`model-check-${entry.id}`, 'Check', () => post('providerCheck', { model: entry.id }), { title: 'Asks the provider whether it lists this model for your key. No message is sent.', label: `Check ${entry.model}` }),
        button(`model-profile-${entry.id}`, 'New profile', () => openProfile(undefined, entry.id), { label: `New work profile with ${entry.model}` }), removing(`model-${entry.id}`, entry.model))])) : empty('No model yet. Add one to use this provider.'),
      item.models.map(entry => removalPanel(`model-${entry.id}`, { name: entry.model, confirm: `Remove ${entry.model} from ${label}?`, consequences: [...lostProfiles(its([entry])), 'The provider, its key and its other models stay.'], run: typed => post('modelRemove', { model: entry.id, typed }) })),
      draft.provider?.connection === item.id && providerForm());
  }

  function providerCard() {
    const { providers, strayKeys } = view();
    const adding = draft.provider && !draft.provider.connection;
    return card('own-providers', 'Your providers', 'Any service or local server that speaks one of the usual formats, with your own key. Moesis reaches it only when you look up its models or send a message to one of its profiles.',
      !adding && h('div', { class: 'actions' }, primary('provider-new', 'Create provider', () => open(undefined))), adding && providerForm(),
      providers.length > 0 ? h('ul', { class: 'boundaries providers' }, providers.map(providerEntry)) : !adding && empty('No provider yet.'),
      strayKeys.length > 0 && more('stray-keys', `${plural(strayKeys.length, 'saved key')} without a provider`, () => h('ul', { class: 'boundaries' }, strayKeys.map((item, position) => h('li', {}, h('header', {}, h('h3', {}, item.label), removing(`stray-${position}`, `the key of ${item.label}`, 'Remove key…')),
        h('p', { class: 'facts' }, 'Moesis does not use this key.'), removalPanel(`stray-${position}`, { name: item.label, confirm: `Remove the key of ${item.label}?`, consequences: ['It is deleted from this computer and cannot be shown again.', 'It stays valid at the provider until you withdraw it there.'], run: typed => post('providerStrayKeyRemove', { key: item.id, typed }) }))))));
  }

  // ---------- Work profiles ----------
  const modelName = id => {
    const provider = view().providers.find(item => item.models.some(entry => entry.id === id));
    const entry = provider?.models.find(item => item.id === id);
    return entry && { provider, text: `${provider.label} · ${entry.model}` };
  };
  const changesFiles = mode => !['chat', 'read'].includes(mode);
  const intentOf = form => changesFiles(form.mode) ? 'implement' : form.intent && form.intent !== 'implement' ? form.intent : 'inspect';
  const stateOf = form => JSON.stringify([form.label.trim(), form.model, form.mode, form.purposes, form.instructions.trim(), form.skills, form.reasoning, form.fallback, form.tokens.trim(), form.seconds.trim(), form.disabled]);

  function formOf(profile, copying = false) {
    return {
      profile: copying ? undefined : profile?.id, label: !profile ? '' : copying ? `Copy of ${profile.label}`.slice(0, 200) : profile.label, model: profile?.model ?? '', mode: profile?.mode ?? 'ask', intent: profile?.intent, purposes: [...profile?.purposes ?? []], purpose: '',
      instructions: profile?.instructions ?? '', skills: [...profile?.skills ?? []], reasoning: profile?.reasoning ?? '', fallback: [...profile?.fallback ?? []], tokens: String(profile?.maximumOutputTokens ?? ''), seconds: String(profile?.timeoutSeconds ?? ''), disabled: copying ? false : profile?.disabled ?? false, sent: undefined
    };
  }

  function openProfile(profile, chosenModel, copying = false) {
    const form = formOf(profile, copying);
    if (!profile)
      form.model = chosenModel ?? view().providers.flatMap(item => item.models)[0]?.id ?? '';
    form.before = form.profile && stateOf(form);
    draft.profile = form;
    delete draft.removal;
    draw('profile-label');
    document.getElementById('profile-label')?.scrollIntoView({ block: 'center' });
  }
  const closeProfile = () => {
    const { profile } = draft.profile;
    delete draft.profile;
    draw(profile ? `profile-change-${profile}` : 'profile-new');
  };

  const within = (text, low, high) => !text.trim() || /^\d+$/.test(text.trim()) && Number(text) >= low && Number(text) <= high;
  const fieldsOf = form => ({
    ...(form.profile ? { profile: form.profile } : {}), label: form.label.trim(), model: form.model, mode: form.mode, purposes: form.purposes, instructions: form.instructions.trim(), skills: form.skills, ...(form.reasoning ? { reasoning: form.reasoning } : {}), fallback: form.fallback,
    ...(form.tokens.trim() ? { maximumOutputTokens: Number(form.tokens) } : {}), ...(form.seconds.trim() ? { timeoutSeconds: Number(form.seconds) } : {}), disabled: form.disabled
  });

  function profileForm() {
    const form = draft.profile;
    const { modes, profiles, providers } = view();
    const chosen = modelName(form.model);
    const reasons = chosen && !chosen.provider.local && ['chat', 'responses'].includes(chosen.provider.format);
    if (!reasons)
      form.reasoning = '';
    const eligible = profiles.filter(item => item.id !== form.profile && item.intent === intentOf(form) && !item.disabled);
    form.fallback = form.fallback.filter(id => eligible.some(item => item.id === id));
    const addPurpose = text => {
      const label = text.trim().replace(/\s+/g, ' ').slice(0, 60);
      if (label && form.purposes.length < 16 && !form.purposes.some(item => plain(item) === plain(label)))
        form.purposes.push(label);
      form.purpose = '';
      draw('profile-purpose');
    };
    const problem = !form.label.trim() ? 'Give the profile a name.' : !chosen ? 'Choose a model.' : !within(form.tokens, 16, 128_000) ? 'The answer length is 16 to 128000 tokens, or empty.' : !within(form.seconds, 5, 600) ? 'The wait is 5 to 600 seconds, or empty.'
      : form.before === stateOf(form) ? 'Nothing has changed.' : undefined;
    const sending = form.sent !== undefined && !kit.failed();
    const save = () => {
      if (problem || sending)
        return;
      form.sent = view().saved?.count ?? 0;
      post('profileSave', fieldsOf(form));
      draw('profile-save');
    };
    const suggestions = [...new Set([...usualPurposes, ...profiles.flatMap(item => item.purposes)])].filter(label => !form.purposes.some(item => plain(item) === plain(label))).slice(0, 12);
    const toggle = id => {
      form.fallback = form.fallback.includes(id) ? form.fallback.filter(item => item !== id) : [...form.fallback, id].slice(0, 8);
      draw(`profile-fallback-${id}`);
    };
    return h('div', { class: 'preview', role: 'group', 'aria-label': form.profile ? 'Change the work profile' : 'New work profile' }, h('h3', {}, form.profile ? `Change ${profiles.find(item => item.id === form.profile)?.label ?? 'the profile'}` : 'New work profile'),
      !form.profile && h('div', { class: 'field full' }, h('span', {}, 'Start from'), choices('Start from', templates.map(([label]) => [label, label]), form.template, id => {
        const [label, mode, purposes] = templates.find(([name]) => name === id);
        const untouched = !form.label.trim() || templates.some(([name]) => name === form.label);
        Object.assign(form, { template: id, mode, purposes: [...purposes], ...(untouched ? { label } : {}) });
      })),
      h('div', { class: 'row' }, live('profile-label', 'Name', () => form.label, text => {
        form.label = text;
      }), choice('profile-model', 'Model', [...(chosen ? [] : [['', 'Choose a model']]), ...providers.flatMap(item => item.models.map(entry => [entry.id, `${item.label} · ${entry.model}`]))], {
        value: form.model, run: id => {
          form.model = id;
          draw('profile-model');
        }
      })),
      h('div', { class: 'field full' }, h('span', {}, 'What it may do'), choices('What it may do', modes.map(item => [item.id, item.label, item.detail]), form.mode, id => {
        form.mode = id;
      }), h('small', {}, modes.find(item => item.id === form.mode)?.detail, ' You can change this in each conversation.')),
      h('div', { class: 'field full' }, h('label', { for: 'profile-purpose' }, 'Purposes'), form.purposes.length > 0 && h('div', { class: 'chips' }, form.purposes.map(label => chip(`profile-purpose-drop-${plain(label)}`, label, () => {
        form.purposes = form.purposes.filter(item => item !== label);
        draw('profile-purpose');
      }, `Remove the purpose ${label}`))),
        h('div', { class: 'beside' }, (() => {
          const input = h('input', {
            id: 'profile-purpose', type: 'text', maxlength: 60, autocomplete: 'off', placeholder: 'Add your own', oninput: event => {
              form.purpose = event.target.value;
            }, onkeydown: event => {
              if (event.key === 'Enter') {
                event.preventDefault();
                addPurpose(event.target.value);
              }
            }
          });
          input.value = form.purpose;
          return input;
        })(), button('profile-purpose-add', 'Add', () => addPurpose(value('profile-purpose')))),
        suggestions.length > 0 && h('div', { class: 'choices' }, suggestions.map(label => h('button', { type: 'button', id: `profile-purpose-${plain(label)}`, class: 'pick', onclick: () => addPurpose(label), 'aria-label': `Add the purpose ${label}` }, `+ ${label}`)))),
      live('profile-instructions', 'Instructions for every answer (optional)', () => form.instructions, text => {
        form.instructions = text;
      }, { rows: 4, limit: 4000, class: 'full', placeholder: 'Our tests use node:test. Keep public names stable.' }),
      skillChooser(form),
      more('profile-more', 'Effort, fallback and limits', () => h('div', { class: 'stack' },
        reasons && h('div', { class: 'field full' }, h('span', {}, 'Reasoning effort'), choices('Reasoning effort', [['', 'As the model decides'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High']], form.reasoning, id => {
          form.reasoning = id;
        })),
        h('div', { class: 'field full' }, h('span', {}, 'If its provider cannot be reached, use'), eligible.length ? h('div', { class: 'choices' }, eligible.map(item => h('button', { type: 'button', id: `profile-fallback-${item.id}`, class: 'pick', 'aria-pressed': String(form.fallback.includes(item.id)), onclick: () => toggle(item.id) },
          form.fallback.includes(item.id) ? `${form.fallback.indexOf(item.id) + 1}. ${item.label}` : item.label))) : h('small', {}, 'No other profile has the same rights.'), h('small', {}, 'Only for a message that never arrived. Moesis never sends a message again that a provider may have received, and the conversation names the profile that answered.')),
        h('div', { class: 'row' }, live('profile-tokens', 'Longest answer, in tokens', () => form.tokens, text => {
          form.tokens = text;
        }, { limit: 6, mode: 'numeric', placeholder: 'As the provider allows' }), live('profile-seconds', 'Stop after silence, in seconds', () => form.seconds, text => {
          form.seconds = text;
        }, { limit: 3, mode: 'numeric', placeholder: '120' })))),
      h('div', { class: 'actions' }, primary('profile-save', sending ? 'Saving…' : 'Save profile', save, { disabled: Boolean(problem) || sending }), button('profile-cancel', 'Cancel', closeProfile)), h('p', { class: 'note', role: 'status' }, problem ?? 'Saved only on this computer.'));
  }

  function profileEntry(item) {
    const chosen = modelName(item.model);
    const relying = relyingOn([item]);
    return h('li', {}, h('header', {}, h('h3', {}, item.label), mark(view().modes.find(mode => mode.id === item.mode)?.label ?? item.mode, changesFiles(item.mode) ? 'warn' : 'plain'), item.disabled && mark('Turned off'), h('div', { class: 'actions' },
      button(`profile-change-${item.id}`, 'Change', () => openProfile(item), { label: `Change the profile ${item.label}` }), button(`profile-copy-${item.id}`, 'Duplicate', () => openProfile(item, undefined, true), { label: `Duplicate the profile ${item.label}` }),
      button(`profile-turn-${item.id}`, item.disabled ? 'Turn on' : 'Turn off', () => post('profileSave', fieldsOf({ ...formOf(item), disabled: !item.disabled })), { label: `${item.disabled ? 'Turn on' : 'Turn off'} the profile ${item.label}`, disabled: !chosen }), removing(`profile-${item.id}`, `the profile ${item.label}`))),
      h('p', { class: 'facts' }, chosen ? code(chosen.text) : 'Its model was removed. Choose another one.', item.purposes.length > 0 && ` · ${item.purposes.join(', ')}`, item.reasoning && ` · ${item.reasoning} effort`, item.fallback.length > 0 && ` · falls back to ${item.fallback.map(id => view().profiles.find(other => other.id === id)?.label).filter(Boolean).join(', ')}`),
      item.instructions && more(`profile-text-${item.id}`, 'Its instructions', () => h('p', { class: 'text' }, item.instructions)),
      item.skills.length > 0 && h('p', { class: 'facts' }, `Skills: ${item.skills.map(id => view().skillChoices.find(skill => skill.id === id)?.name ?? id.replace(/^(?:library|moesis)\//, '')).join(', ')}`),
      removalPanel(`profile-${item.id}`, { name: item.label, confirm: `Remove ${item.label}?`, consequences: ['Conversations stay readable but need another agent to continue.', relying.length > 0 && `${namesOf(relying)} ${relying.length === 1 ? 'loses' : 'lose'} a fallback.`, 'The provider, its model and its key stay.'], run: typed => post('profileRemove', { profile: item.id, typed }) }),
      draft.profile?.profile === item.id && profileForm());
  }

  function profileCard() {
    const { profiles, providers } = view();
    if (!providers.length)
      return undefined;
    const adding = draft.profile && !draft.profile.profile;
    return card('work-profiles', 'Work profiles', 'A model with its rights, instructions and purposes. Each one appears in the agent list of every conversation.',
      providers.some(item => item.models.length) && !adding && h('div', { class: 'actions' }, button('profile-new', 'New work profile', () => openProfile())), adding && profileForm(),
      profiles.length ? h('ul', { class: 'boundaries' }, profiles.map(profileEntry)) : !adding && empty('No work profile yet. Add a model to a provider first.'));
  }

  /** A form closes once the host says that what it sent was saved. */
  function settle() {
    const count = view().saved?.count ?? 0;
    if (draft.provider?.sent !== undefined && draft.provider.sent !== count && !kit.failed()) {
      clearTimeout(look.timer);
      delete draft.provider;
    }
    if (draft.profile?.sent !== undefined && draft.profile.sent !== count && !kit.failed())
      delete draft.profile;
    if (draft.provider?.sent !== undefined && kit.failed())
      draft.provider.sent = undefined;
    if (draft.profile?.sent !== undefined && kit.failed())
      draft.profile.sent = undefined;
    if (draft.createProvider) {
      delete draft.createProvider;
      draft.provider ??= { connection: undefined, address: '', format: '', label: '', auto: '', key: '', found: undefined, models: [], text: '', revision: 0, sent: undefined };
      opened.delete('provider-format');
      queueMicrotask(() => document.getElementById('provider-address')?.focus());
    }
  }

  return () => {
    settle();
    return [providerCard(), profileCard()];
  };
};

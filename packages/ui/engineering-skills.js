// The developer's skills: Moesis's own, their library, and every skill their agents read. The page supplies its drawing
// tools as `kit`. Nothing here runs a skill; every change goes to the host, which checks it again.
window.moesisSkills = kit => {
  'use strict';
  const { button, card, code, draft, draw, empty, h, model, more, note, opened, plural, post, primary, removal } = kit;
  const mark = (text, tone = 'plain', title) => h('span', { class: `badge ${tone}`, title }, text);
  const size = bytes => bytes < 1024 ? `${bytes} bytes` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  const day = utc => new Date(utc).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  const slug = id => id.replace(/[^a-zA-Z0-9]+/g, '-').slice(-80);

  /** A field whose text survives every redraw. */
  function text(id, label, options = {}) {
    const input = h(options.rows ? 'textarea' : 'input', { id, rows: options.rows, maxlength: options.limit ?? 200, placeholder: options.placeholder, autocomplete: 'off', spellcheck: options.rows ? 'true' : 'false', 'aria-describedby': options.hint ? `${id}-hint` : undefined });
    input.value = draft[id] ?? '';
    input.addEventListener('input', () => {
      draft[id] = input.value;
      if (options.live)
        draw(id, true);
    });
    return h('label', { class: `field ${options.class ?? ''}` }, h('span', {}, label), input, options.hint && h('small', { id: `${id}-hint` }, options.hint));
  }

  // ---------- Creating ----------
  function creating() {
    if (!opened.has('skill-new'))
      return undefined;
    const name = (draft['skill-name'] ?? '').trim();
    const valid = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) && name.length <= 64;
    const ready = valid && (draft['skill-description'] ?? '').trim();
    const create = () => {
      if (!ready)
        return;
      post('skillCreate', { name, description: draft['skill-description'].trim(), instructions: draft['skill-instructions'] ?? '' });
      opened.delete('skill-new');
      for (const id of ['skill-name', 'skill-description', 'skill-instructions'])
        delete draft[id];
    };
    return h('div', { class: 'skill-form' },
      h('div', { class: 'row' }, text('skill-name', 'Name', { limit: 64, placeholder: 'review-migrations', live: true, hint: name && !valid ? 'Lowercase letters, digits and single hyphens.' : 'Also the name of its folder.' }),
        text('skill-description', 'When to use it', { limit: 1024, placeholder: 'Use when a change adds or alters a database migration.', class: 'wide', live: true })),
      text('skill-instructions', 'Instructions', { rows: 8, limit: 40000, placeholder: 'The steps and rules an agent should follow.', class: 'wide' }),
      h('div', { class: 'actions' }, primary('skill-create', 'Create skill', create, { disabled: !ready }), button('skill-cancel', 'Cancel', () => {
        opened.delete('skill-new');
        draw('skill-new-open');
      }, { class: 'quiet' })));
  }

  // ---------- One skill ----------
  function sending(skill, view) {
    const key = `send-${slug(skill.id)}`;
    if (!opened.has(key))
      return undefined;
    const chosen = new Set(draft[key] ?? []);
    const toggle = id => event => {
      const next = new Set(draft[key] ?? []);
      event.target.checked ? next.add(id) : next.delete(id);
      draft[key] = [...next];
      draw(event.target.id);
    };
    return h('fieldset', { class: 'skill-send' }, h('legend', {}, `Send ${skill.name} to`),
      ['personal', 'project'].map(scope => {
        const here = view.targets.filter(item => item.scope === scope);
        return here.length > 0 && h('div', { class: 'choices-list' }, here.map(item => h('label', { class: 'check' },
          h('input', { type: 'checkbox', id: `${key}-${item.id.replace(':', '-')}`, checked: chosen.has(item.id), onchange: toggle(item.id) }), item.label)));
      }),
      !view.project && note('Open and trust a project to send a skill to one project only.'),
      note('Moesis copies the folder. A folder with the same name is never replaced, and nothing in it is run.'),
      h('div', { class: 'actions' }, primary(`${key}-go`, chosen.size ? `Send to ${plural(chosen.size, 'place')}` : 'Send', () => {
        post('skillSend', { skill: skill.id, targets: [...chosen] });
        opened.delete(key);
        delete draft[key];
      }, { disabled: !chosen.size }), button(`${key}-cancel`, 'Cancel', () => {
        opened.delete(key);
        draw(`${key}-open`);
      }, { class: 'quiet' })));
  }

  function skillItem(skill, view) {
    const id = slug(skill.id);
    const sendKey = `send-${id}`;
    const blocked = skill.needsTrust && !skill.trusted;
    const badges = [
      skill.where === 'moesis' && mark('Moesis', 'good'),
      skill.needsTrust && (skill.trusted ? mark('Trusted', 'good', 'You trusted this exact content.') : mark('Not trusted', 'warn', 'It holds scripts or asks for tools.')),
      skill.problems.length > 0 && mark(plural(skill.problems.length, 'problem'), 'warn'),
      skill.copy?.changed && mark('Changed since Moesis copied it', 'warn'),
      skill.copy?.outdated && !skill.copy.changed && mark('Outdated', 'warn', 'Its source has a newer version.'),
      skill.profiles.length > 0 && mark(`Given to ${skill.profiles.join(', ')}`, 'plain')
    ];
    const holds = [
      skill.scripts.length > 0 && h('p', {}, h('strong', {}, 'Programs it holds: '), skill.scripts.map((path, at) => [at ? ', ' : '', code(path)]), '. Moesis never runs them. An agent you send it to may, under that agent’s own permissions.'),
      skill.allowedTools && h('p', {}, h('strong', {}, 'Tools it asks for: '), code(skill.allowedTools), '. A profile that receives it keeps its own permissions.'),
      skill.compatibility && h('p', {}, h('strong', {}, 'Compatibility: '), skill.compatibility),
      skill.problems.length > 0 && h('ul', { class: 'plain' }, skill.problems.map(problem => h('li', {}, problem))),
      h('p', { class: 'facts' }, `${plural(skill.files, 'file')} · ${size(skill.bytes)} · SHA-256 `, code(skill.sha256.slice(0, 16)), skill.license ? ` · ${skill.license}` : '')
    ];
    return h('li', { class: 'skill' },
      h('header', {}, h('h3', {}, skill.name), badges),
      h('p', {}, skill.description || h('em', {}, 'No description, so an agent cannot tell when to use it.')),
      h('p', { class: 'facts' }, skill.origin, skill.version ? ` · version ${skill.version}` : '', ' · ', code(skill.path)),
      more(`holds-${id}`, 'What it holds', () => holds),
      skill.versions?.length > 0 && more(`versions-${id}`, plural(skill.versions.length, 'version'), () => h('ul', { class: 'plain' }, skill.versions.map(version => h('li', {}, day(version.at), ' ', code(version.id),
        version.current ? h('span', { class: 'badge plain' }, 'Current') : [' ', removal(`restore-${id}-${version.id}`, `${skill.name} as of ${day(version.at)}`, () => post('skillRestore', { skill: skill.id, version: version.id }), 'Restore')])))),
      h('div', { class: 'actions' },
        button(`open-${id}`, 'Open', () => post('skillOpen', { skill: skill.id }), { label: `Open ${skill.name}` }),
        skill.where !== 'agent' && button(`${sendKey}-open`, 'Send to agents…', () => {
          opened.has(sendKey) ? opened.delete(sendKey) : opened.add(sendKey);
          draw(`${sendKey}-open`);
        }, { disabled: blocked, title: blocked ? 'Trust it first.' : undefined, label: `Send ${skill.name} to agents` }),
        skill.where === 'agent' && button(`adopt-${id}`, 'Add to library', () => post('skillAdopt', { skill: skill.id }), { label: `Add ${skill.name} to your library` }),
        skill.where === 'moesis' && button(`adopt-${id}`, 'Copy to library', () => post('skillAdopt', { skill: skill.id }), { label: `Copy ${skill.name} to your library` }),
        button(`export-${id}`, 'Export…', () => post('skillExport', { skill: skill.id }), { label: `Export ${skill.name}` }),
        skill.needsTrust && (skill.trusted
          ? button(`distrust-${id}`, 'Withdraw trust', () => post('skillDistrust', { skill: skill.id }), { class: 'quiet', label: `Withdraw trust in ${skill.name}` })
          : button(`trust-${id}`, 'Trust it', () => post('skillTrust', { skill: skill.id }), { label: `Trust ${skill.name} as it is now` })),
        view.grants.outdated && skill.copy?.outdated && !skill.copy.changed && removal(`replace-${id}`, `the copy of ${skill.name} at ${skill.path}`, () => post('skillReplaceCopy', { skill: skill.id }), 'Update'),
        skill.where === 'library' && removal(`remove-${id}`, `${skill.name} from your library`, () => post('skillRemove', { skill: skill.id }))),
      sending(skill, view));
  }

  const list = (skills, view) => h('ul', { class: 'skills' }, skills.map(skill => skillItem(skill, view)));

  // ---------- Page ----------
  function skills() {
    const view = model().skills;
    const ours = view.skills.filter(item => item.where === 'moesis');
    const library = view.skills.filter(item => item.where === 'library');
    const found = view.skills.filter(item => item.where === 'agent');
    const places = [...new Map(found.map(item => [item.place.label, item.place])).values()];
    const locked = !view.grants.outdated || !view.grants.history;
    return [
      card('skills-library', 'Your skills', null,
        h('p', {}, 'A skill is a folder with a SKILL.md, in the open Agent Skills format. Your library is kept at ', code(view.library),
          ' and stays yours whichever agent, model or provider you use. Give a skill to a profile under Providers, or send it to the agents you use.'),
        h('div', { class: 'actions' },
          primary('skill-new-open', 'New skill', () => {
            opened.add('skill-new');
            draw('skill-name');
          }, { disabled: opened.has('skill-new') }),
          button('skill-import', 'Import…', () => post('skillImport')),
          button('skills-refresh', 'Look again', () => post('skillsRefresh'), { class: 'quiet' })),
        creating(),
        library.length ? list(library, view) : empty('Your library is empty. Create a skill, import one, or add one that an agent already reads.')),
      view.conflicts.length > 0 && card('skills-conflicts', 'Worth a look', 'Moesis explains these and changes nothing.', h('ul', { class: 'plain' }, view.conflicts.map(item => h('li', {}, item)))),
      card('skills-moesis', 'Moesis engineering skills', 'Ready to give to a profile or send to an agent. Copy one to your library to change your own version.', list(ours, view)),
      card('skills-found', 'Skills your agents read', 'Found where each agent looks for them: your personal folders, and this project’s when it is trusted. Moesis reads them and never moves or changes them.',
        places.length ? places.map(place => h('div', { class: 'skill-place' }, h('h3', {}, place.label, ' ', h('small', {}, `read by ${place.readers.join(', ')}`)), list(found.filter(item => item.place.label === place.label), view)))
          : empty('No agent has a skill yet.')),
      locked && note(model().account?.state === 'entitled' ? 'Your plan does not include outdated copies or skill versions.' : 'Sign in from the Moesis sidebar to use outdated copies and skill versions if your plan includes them.')
    ];
  }

  return skills;
};

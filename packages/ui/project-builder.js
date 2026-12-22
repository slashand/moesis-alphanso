// The project builder: the open projects in space, and a plan of steps across them. It draws what the host supplies. Every
// effect is a typed message that the host validates, and a plan runs only after its exact steps were approved here.
(() => {
  'use strict';
  const vscode = acquireVsCodeApi();
  const root = document.getElementById('builder');
  const { logo } = root.dataset;
  const post = (type, fields = {}) => vscode.postMessage({ type, ...fields });
  const plural = (value, word, many = `${word}s`) => `${Number(value).toLocaleString('en-US')} ${value === 1 ? word : many}`;
  const time = utc => new Date(utc).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const blank = () => ({ after: [], project: '', text: '', who: '' });
  const states = {
    completed: ['Completed', 'good'], ended: ['Ended', 'bad'], 'not-started': ['Not started', 'plain'], queued: ['Waiting', 'plain'], running: ['Running', 'busy'], stopped: ['Stopped', 'warn'], unknown: ['Outcome unknown', 'warn']
  };
  const outcomes = { completed: 'completed', failed: 'failed', limit: 'reached a limit', 'not-sent': 'was not sent', open: 'is working', refused: 'refused', 'sign-in': 'needs a sign-in', stopped: 'was stopped', unknown: 'has an unknown outcome' };
  const palette = ['#4cd5fc', '#a792ff', '#4fe1ad', '#ffb261', '#f37698', '#8aaafb', '#f3d16a', '#4dd1c8'];
  const start = () => ({ angle: .5, scale: 1, tilt: .5 });

  let model;
  let steps = [];
  let instructions = [];
  let form = blank();
  let editing;
  let picture = 'system';
  let project;
  let reviewing = false;
  let removing;
  let saving;
  let chosen;
  let camera = start();
  let found = [];
  let shown = '';
  let waiting = false;

  /** Builds an element. Text always goes through text nodes, so host values are never parsed as markup. */
  function h(tag, attributes, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attributes ?? {})) {
      if (value === undefined || value === null || value === false)
        continue;
      if (key === 'class')
        node.className = value;
      else if (key.startsWith('on'))
        node.addEventListener(key.slice(2), value);
      else
        node.setAttribute(key, value === true ? '' : String(value));
    }
    for (const child of children.flat(3))
      if (child !== undefined && child !== null && child !== false)
        node.append(child.nodeType ? child : document.createTextNode(String(child)));
    return node;
  }

  const button = (id, label, run, options = {}) => h('button', { type: 'button', id, class: options.class, disabled: options.disabled, title: options.title, 'aria-label': options.label, 'aria-pressed': options.pressed, onclick: run }, label);
  const badge = (words, tone = 'plain') => h('span', { class: `badge ${tone}` }, words);
  const card = (id, title, ...content) => h('section', { class: 'card', 'aria-labelledby': `${id}-title` }, h('header', {}, h('h2', { id: `${id}-title` }, title)), content);
  const details = new Set();

  function more(key, label, content) {
    const box = h('details', { open: details.has(key) }, h('summary', { id: `more-${key}` }, label), content());
    box.addEventListener('toggle', () => box.open ? details.add(key) : details.delete(key));
    return box;
  }

  const keep = () => post('save', { instructions, steps });
  const going = () => Boolean(model?.run?.going);
  const projectName = id => model.projects.find(item => item.id === id)?.name ?? 'A project that is not open';
  const isTask = who => who.startsWith('task:');
  const whoName = step => (isTask(step.who) ? model.tasks.find(item => item.id === step.who && item.project === step.project) : model.agents.find(item => item.id === step.who))?.label;
  const recordOf = id => model.run?.steps.find(item => item.id === id);
  const stateOf = id => recordOf(id)?.state;
  const numberOf = id => steps.findIndex(step => step.id === id) + 1;

  /** Steps that wait for this one, directly or through others. This one cannot wait for any of them. */
  function followers(id) {
    const result = new Set();
    const add = from => steps.filter(step => step.after.includes(from) && !result.has(step.id)).forEach(step => {
      result.add(step.id);
      add(step.id);
    });
    add(id);
    return result;
  }

  // ---------- The picture ----------
  /** The steps in columns: each stands one column behind the last step for which it waits. */
  function columns() {
    const level = new Map();
    const levelOf = step => {
      if (!level.has(step.id)) {
        level.set(step.id, 0);
        level.set(step.id, Math.max(-1, ...step.after.map(id => levelOf(steps.find(other => other.id === id) ?? { after: [], id }))) + 1);
      }
      return level.get(step.id);
    };
    steps.forEach(levelOf);
    return level;
  }

  function nodes() {
    const css = getComputedStyle(document.body);
    const tone = name => css.getPropertyValue(`--${name}`).trim();
    if (picture === 'plan') {
      const level = columns();
      const last = Math.max(1, ...steps.map(step => level.get(step.id)));
      return steps.map((step, at) => {
        const own = level.get(step.id);
        const beside = steps.filter(other => level.get(other.id) === own);
        const state = stateOf(step.id);
        const shade = state && state !== 'queued' ? tone(states[state][1] === 'plain' ? 'muted' : states[state][1]) : palette[Math.max(0, model.projects.findIndex(item => item.id === step.project)) % palette.length];
        return { id: step.id, name: `${at + 1}. ${whoName(step) ?? 'Not available'}`, detail: state ? states[state][0] : projectName(step.project), shade, tall: .2, x: own / last * 1.7 - .85, z: (beside.indexOf(step) - (beside.length - 1) / 2) * .5 };
      });
    }
    const { projects } = model;
    return projects.map((item, at) => {
      const around = 2 * Math.PI * at / projects.length;
      const edited = model.feed.filter(entry => entry.kind === 'edit' && entry.id === item.id);
      return {
        id: item.id, name: item.name, shade: edited.some(entry => entry.overlap) || item.removed?.length ? tone('bad') : palette[at % palette.length], tall: .12 + Math.min(.75, Math.log10(1 + (item.files ?? 0)) * .2),
        detail: item.unavailable ? 'Not read' : item.files === undefined ? 'Reading…' : edited.length ? `Edited by ${edited[0].agent}` : plural(item.files, 'file'), x: projects.length > 1 ? Math.cos(around) * .85 : 0, z: projects.length > 1 ? Math.sin(around) * .85 : 0
      };
    });
  }

  function paint() {
    const canvas = document.getElementById('builder-canvas');
    if (!canvas?.clientWidth)
      return;
    const ratio = Math.min(devicePixelRatio || 1, 2);
    const [width, height] = [canvas.clientWidth, canvas.clientHeight];
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    const context = canvas.getContext('2d');
    const css = getComputedStyle(document.body);
    const tone = name => css.getPropertyValue(`--${name}`).trim();
    const light = document.body.classList.contains('vscode-light') || document.body.classList.contains('vscode-high-contrast-light');
    context.scale(ratio, ratio);
    const [cosine, sine, flat, steep] = [Math.cos(camera.angle), Math.sin(camera.angle), Math.cos(camera.tilt), Math.sin(camera.tilt)];
    const reach = Math.min(width * .36, height * .5) * camera.scale;
    const place = (x, y, z) => {
      const back = x * sine + z * cosine;
      const depth = back * flat + y * steep;
      const scale = reach * 4 / (4 - depth);
      return { depth, scale, x: width / 2 + scale * (x * cosine - z * sine), y: height * .56 + scale * (back * steep - y * flat) };
    };
    const line = (from, to, stroke, size = 1) => {
      context.strokeStyle = stroke;
      context.lineWidth = size;
      context.beginPath();
      context.moveTo(from.x, from.y);
      context.lineTo(to.x, to.y);
      context.stroke();
    };
    const face = (points, fill) => {
      context.beginPath();
      points.forEach(({ x, y }, at) => at ? context.lineTo(x, y) : context.moveTo(x, y));
      context.closePath();
      context.fillStyle = fill;
      context.fill();
    };
    context.globalAlpha = .55;
    for (let at = -6; at <= 6; at++) {
      line(place(-1.3, 0, at / 4.6), place(1.3, 0, at / 4.6), tone('hairline'));
      line(place(at / 4.6, 0, -1.3), place(at / 4.6, 0, 1.3), tone('hairline'));
    }
    context.globalAlpha = 1;
    const drawn = nodes().map(node => ({ ...node, top: place(node.x, node.tall, node.z), chosen: node.id === (picture === 'plan' ? editing : project) }));
    const side = .13;
    for (const { chosen: marked, shade, tall, x, z } of drawn.toSorted((left, right) => left.top.depth - right.top.depth)) {
      const ring = [[-side, -side], [side, -side], [side, side], [-side, side]].map(([a, b]) => [x + a, z + b]);
      const [floor, roof] = [0, tall].map(y => ring.map(([a, b]) => place(a, y, b)));
      ring.forEach((_, at) => {
        const next = (at + 1) % 4;
        // A wall whose roof edge runs to the right faces away.
        if (roof[at].x >= roof[next].x) {
          face([floor[at], floor[next], roof[next], roof[at]], shade);
          face([floor[at], floor[next], roof[next], roof[at]], at % 2 ? 'rgba(0,0,0,.5)' : 'rgba(0,0,0,.3)');
        }
      });
      face(roof, shade);
      if (marked) {
        context.strokeStyle = tone('strong');
        context.lineWidth = 2;
        context.stroke();
      }
    }
    const pairs = picture === 'plan' ? steps.flatMap(step => step.after.map(id => [id, step.id])) : model.links.map(item => [item.consumer, item.provider]);
    for (const [from, to] of new Map(pairs.map(pair => [pair.join(' '), pair])).values()) {
      const [a, b] = [from, to].map(id => drawn.find(node => node.id === id)?.top);
      if (!a || !b)
        continue;
      const bend = { x: (a.x + b.x) / 2, y: Math.min(a.y, b.y) - 34 };
      context.beginPath();
      context.moveTo(a.x, a.y);
      context.quadraticCurveTo(bend.x, bend.y, b.x, b.y);
      context.strokeStyle = tone('moesis');
      context.lineWidth = 1.8;
      context.stroke();
      // The arrow stands before the end, where no label covers it.
      const along = t => ({ x: (1 - t) ** 2 * a.x + 2 * t * (1 - t) * bend.x + t * t * b.x, y: (1 - t) ** 2 * a.y + 2 * t * (1 - t) * bend.y + t * t * b.y });
      const [before, tip] = [along(.58), along(.62)];
      const turn = Math.atan2(tip.y - before.y, tip.x - before.x);
      for (const open of [-.5, .5])
        line(tip, { x: tip.x - 11 * Math.cos(turn + open), y: tip.y - 11 * Math.sin(turn + open) }, tone('moesis'), 2);
    }
    const font = css.fontFamily;
    found = drawn.toSorted((left, right) => left.top.depth - right.top.depth).map(({ detail, id, name, shade, top }) => {
      context.font = `600 12px ${font}`;
      const wide = Math.min(170, Math.max(context.measureText(name).width, 60) + 20);
      const x = Math.max(wide / 2 + 4, Math.min(width - wide / 2 - 4, top.x));
      const y = Math.max(46, top.y - 12);
      context.fillStyle = light ? 'rgba(255,255,255,.94)' : 'rgba(14,20,34,.92)';
      context.fillRect(x - wide / 2, y - 36, wide, 36);
      context.fillStyle = shade;
      context.fillRect(x - wide / 2, y - 36, 3, 36);
      context.textAlign = 'center';
      context.fillStyle = tone('strong');
      context.fillText(name, x, y - 21, wide - 14);
      context.font = `11px ${font}`;
      context.fillStyle = tone('muted');
      context.fillText(detail, x, y - 7, wide - 14);
      return { id, left: x - wide / 2, right: x + wide / 2, top: y - 38, bottom: top.y + 26 };
    });
    if (!drawn.length) {
      context.textAlign = 'center';
      context.font = `13px ${font}`;
      context.fillStyle = tone('muted');
      context.fillText(picture === 'plan' ? 'Add the first step on the right.' : 'Open project folders in this window to see them here.', width / 2, height / 2);
    }
  }

  /** Puts the mouse and the keyboard on the picture. The lists beside it lead to the same things without it. */
  function attach(canvas) {
    let press;
    const moved = change => {
      Object.assign(camera, change);
      camera.tilt = Math.max(.08, Math.min(1.5, camera.tilt));
      camera.scale = Math.max(.5, Math.min(4, camera.scale));
      paint();
    };
    canvas.addEventListener('pointerdown', event => {
      press = { ...camera, left: event.clientX, top: event.clientY };
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', event => {
      if (press)
        moved({ angle: press.angle + (event.clientX - press.left) * .008, tilt: press.tilt + (event.clientY - press.top) * .005 });
    });
    canvas.addEventListener('pointercancel', () => {
      press = undefined;
    });
    canvas.addEventListener('pointerup', event => {
      const still = press && Math.abs(event.clientX - press.left) + Math.abs(event.clientY - press.top) < 5;
      press = undefined;
      const hit = still && found.findLast(item => event.offsetX >= item.left && event.offsetX <= item.right && event.offsetY >= item.top && event.offsetY <= item.bottom);
      if (!hit)
        return;
      if (picture === 'plan')
        edit(hit.id);
      else {
        project = hit.id;
        draw();
      }
    });
    canvas.addEventListener('wheel', event => {
      event.preventDefault();
      moved({ scale: camera.scale * (event.deltaY > 0 ? .9 : 1.1) });
    }, { passive: false });
    canvas.addEventListener('keydown', event => {
      const changes = {
        '+': { scale: camera.scale * 1.2 }, '-': { scale: camera.scale / 1.2 }, ArrowDown: { tilt: camera.tilt - .12 }, ArrowLeft: { angle: camera.angle - .15 }, ArrowRight: { angle: camera.angle + .15 }, ArrowUp: { tilt: camera.tilt + .12 }, Home: start()
      };
      if (event.altKey || event.ctrlKey || event.metaKey || !Object.hasOwn(changes, event.key))
        return;
      event.preventDefault();
      moved(changes[event.key]);
    });
  }

  // ---------- The plan ----------
  function edit(id) {
    const step = steps.find(item => item.id === id);
    editing = step?.id;
    removing = undefined;
    form = step ? { ...step, after: [...step.after] } : blank();
    draw(step ? 'step-who' : undefined);
  }

  const complete = () => form.project && form.who && (isTask(form.who) || form.text.trim());
  const changed = () => {
    const step = steps.find(item => item.id === editing);
    return !step || ['project', 'text', 'who'].some(key => step[key] !== form[key]) || step.after.join() !== form.after.join();
  };

  function saveStep() {
    if (!complete() || !changed() || going())
      return;
    const step = { id: editing ?? crypto.randomUUID(), project: form.project, who: form.who, text: isTask(form.who) ? '' : form.text.trim(), after: form.after.filter(id => steps.some(item => item.id === id)) };
    steps = editing ? steps.map(item => item.id === editing ? step : item) : [...steps, step];
    // The next step usually follows in the same project, so that choice stays.
    [editing, form, picture] = [undefined, { ...blank(), after: [step.id], project: step.project }, 'plan'];
    keep();
    draw('step-who');
  }

  function removeStep(id) {
    steps = steps.filter(item => item.id !== id).map(item => ({ ...item, after: item.after.filter(other => other !== id) }));
    form.after = form.after.filter(other => other !== id);
    removing = undefined;
    if (editing === id)
      [editing, form] = [undefined, blank()];
    keep();
    draw('step-who');
  }

  function stepRow(step, at) {
    const record = recordOf(step.id);
    const who = whoName(step);
    return h('li', { class: step.id === editing ? 'current' : '' },
      h('header', {}, h('h3', {}, `${at + 1}. ${who ?? 'Not available any more'}`), badge(projectName(step.project)), record && badge(...states[record.state]), !who && badge('Choose again', 'warn')),
      step.text && h('p', { class: 'text clamp' }, step.text), step.after.length > 0 && h('p', { class: 'facts' }, `After ${step.after.map(id => `step ${numberOf(id)}`).join(' and ')}`), record?.reason && h('p', { class: 'facts' }, record.reason),
      h('div', { class: 'actions' }, record?.session && button(`open-${step.id}`, 'Open conversation', () => post('objective', { project: record.project, session: record.session })),
        !going() && button(`edit-${step.id}`, 'Change', () => edit(step.id), { class: 'quiet', label: `Change step ${at + 1}` }),
        !going() && (removing === step.id ? h('span', { class: 'confirm' }, button(`confirm-${step.id}`, 'Remove it', () => removeStep(step.id), { class: 'danger', label: `Confirm: remove step ${at + 1}` }), button(`keep-${step.id}`, 'Keep', () => {
          removing = undefined;
          draw(`remove-${step.id}`);
        }, { class: 'quiet' })) : button(`remove-${step.id}`, 'Remove', () => {
          removing = step.id;
          draw(`confirm-${step.id}`);
        }, { class: 'quiet', label: `Remove step ${at + 1}` }))));
  }

  function plan() {
    const locked = steps.length > 1 && !model.grants.orchestrate;
    const broken = steps.some(step => !whoName(step) || !model.projects.some(item => item.id === step.project));
    const { run } = model;
    const done = run && !run.going && run.steps.filter(item => item.state === 'completed').length;
    return card('plan', 'Plan', steps.length ? h('ol', { class: 'boundaries' }, steps.map(stepRow)) : h('p', { class: 'empty' }, 'No step yet. A step is a message for one of your agents, or a task that is defined in a project.'),
      locked && h('p', { class: 'locked' }, 'Your plan runs one step at a time. Several steps in one plan need a plan that includes them. ', button('compare-plans', 'Compare plans', () => post('plans'), { class: 'link' })),
      run && !run.going && h('p', { class: 'facts' }, `Last run ${time(run.endedUtc)}: ${done} of ${plural(run.steps.length, 'step')} ${run.steps.length === 1 ? 'is' : 'are'} complete. Nothing is resumed or sent again by itself.`),
      going() ? h('div', { class: 'actions' }, button('stop', 'Stop the plan', () => post('stop'), { class: 'danger' }), h('span', { class: 'facts', role: 'status' }, `${run.steps.filter(item => item.state === 'running').length} running, ${run.steps.filter(item => item.state === 'queued').length} waiting`))
        : steps.length > 0 && h('div', { class: 'actions' }, button('review', `Review and run ${plural(steps.length, 'step')}`, () => {
          reviewing = true;
          draw('run');
        }, { class: 'primary', disabled: locked || broken })));
  }

  /** The exact steps once more, as they will be sent. This is the one approval, and nothing starts before it. */
  function review() {
    const close = () => {
      reviewing = false;
      draw('review');
    };
    const box = h('dialog', {
      class: 'review', 'aria-labelledby': 'review-title', oncancel: event => {
        event.preventDefault();
        close();
      }
    }, h('h2', { id: 'review-title' }, `Run ${plural(steps.length, 'step')}?`),
      h('ol', { class: 'boundaries' }, steps.map((step, at) => h('li', {}, h('header', {}, h('h3', {}, `${at + 1}. ${whoName(step)}`), badge(projectName(step.project)), isTask(step.who) && badge('Task')), step.text && h('p', { class: 'text' }, step.text), step.after.length > 0 && h('p', { class: 'facts' }, `Starts after ${step.after.map(id => `step ${numberOf(id)}`).join(' and ')}`)))),
      h('p', { class: 'note' }, 'Steps in different projects can run at the same time. Each agent uses its own account, which may cost money, and still asks you for what its settings require.'),
      h('div', { class: 'actions' }, button('run', `Run ${plural(steps.length, 'step')}`, () => {
        reviewing = false;
        picture = 'plan';
        post('run', { steps });
        draw('stop');
      }, { class: 'primary' }), button('back', 'Go back', close)));
    return box;
  }

  function select(id, label, groups, value, run) {
    const list = h('select', { id, onchange: event => run(event.target.value) }, groups.map(([group, entries]) => {
      const options = entries.map(([key, text]) => h('option', { value: key }, text));
      return group ? entries.length > 0 && h('optgroup', { label: group }, options) : options;
    }));
    list.value = value;
    return h('label', { class: 'field' }, h('span', {}, label), list);
  }

  function editor() {
    const blocked = editing ? followers(editing) : new Set();
    const others = steps.filter(step => step.id !== editing && !blocked.has(step.id));
    const message = h('textarea', { id: 'step-text', rows: 5, maxlength: 20000, placeholder: 'What this agent should do, as you would write it in a conversation' });
    message.value = form.text;
    message.addEventListener('input', () => {
      const before = [Boolean(complete()), changed()].join();
      form.text = message.value;
      if (before !== [Boolean(complete()), changed()].join())
        draw(message.id);
    });
    const task = isTask(form.who);
    return card('editor', editing ? `Change step ${numberOf(editing)}` : 'Add a step',
      h('div', { class: 'row' }, select('step-project', 'Project', [['', [['', 'Choose…'], ...model.projects.map(item => [item.id, item.name])]]], form.project, value => {
        form.project = value;
        if (task)
          form.who = '';
        draw('step-project');
      }), select('step-who', 'Who does it', [['', [['', 'Choose…']]], ['Agents and profiles', model.agents.map(item => [item.id, item.label])], ['Tasks of this project', model.tasks.filter(item => item.project === form.project).map(item => [item.id, item.label])]], form.who, value => {
        form.who = value;
        draw('step-who');
      })),
      !model.agents.length && h('p', { class: 'note' }, 'No agent is on this computer yet. ', button('add-agents', 'Add one', () => post('agents'), { class: 'link' })),
      !task && h('label', { class: 'field full' }, h('span', {}, 'Message'), message),
      !task && instructions.length > 0 && select('step-instruction', 'Add a saved instruction', [['', [['', 'Choose…'], ...instructions.map(item => [item.id, item.name])]]], '', value => {
        const { text } = instructions.find(item => item.id === value) ?? {};
        if (text)
          form.text = form.text.trim() ? `${form.text.trim()}\n\n${text}` : text;
        draw('step-text');
      }),
      others.length > 0 && h('fieldset', {}, h('legend', {}, 'Starts after'), others.map(step => h('label', { class: 'check' }, h('input', {
        type: 'checkbox', id: `after-${step.id}`, checked: form.after.includes(step.id), onchange: event => {
          form.after = event.target.checked ? [...form.after, step.id] : form.after.filter(id => id !== step.id);
          draw(`after-${step.id}`);
        }
      }), `${numberOf(step.id)}. ${whoName(step) ?? 'Not available'} in ${projectName(step.project)}`))),
      h('div', { class: 'actions' }, button('step-save', editing ? 'Save the change' : 'Add step', saveStep, { class: 'primary', disabled: !complete() || !changed() || going() || !editing && steps.length >= 60 }), editing && button('step-cancel', 'Cancel', () => edit(undefined))));
  }

  function saved() {
    const text = form.text.trim();
    const name = h('input', { id: 'instruction-name', type: 'text', maxlength: 80, placeholder: 'Review like a maintainer', autocomplete: 'off' });
    name.value = saving ?? '';
    const add = () => {
      if (!saving?.trim() || !text)
        return;
      instructions = [...instructions, { id: crypto.randomUUID(), name: saving.trim(), text }];
      saving = undefined;
      keep();
      draw('instruction-name');
    };
    name.addEventListener('input', () => {
      const before = Boolean(saving?.trim());
      saving = name.value;
      if (before !== Boolean(saving.trim()))
        draw(name.id);
    });
    name.addEventListener('keydown', event => {
      if (event.key === 'Enter')
        add();
    });
    return card('instructions', 'Saved instructions', instructions.length ? h('ul', { class: 'boundaries' }, instructions.map(item => h('li', {}, h('header', {}, h('h3', {}, item.name), removing === item.id ? h('span', { class: 'confirm' }, button(`drop-${item.id}`, 'Remove it', () => {
      instructions = instructions.filter(other => other !== item);
      removing = undefined;
      keep();
      draw();
    }, { class: 'danger', label: `Confirm: remove ${item.name}` }), button(`hold-${item.id}`, 'Keep', () => {
      removing = undefined;
      draw();
    }, { class: 'quiet' })) : button(`forget-${item.id}`, 'Remove', () => {
      removing = item.id;
      draw(`drop-${item.id}`);
    }, { class: 'quiet', label: `Remove ${item.name}` })), h('p', { class: 'text clamp' }, item.text)))) : h('p', { class: 'empty' }, 'Keep a text that you use often, and add it to any step.'),
      h('div', { class: 'row' }, h('label', { class: 'field' }, h('span', {}, 'Save the message above under a name'), name), button('instruction-save', 'Save', add, { disabled: !saving?.trim() || !text || instructions.length >= 100 })),
      h('p', { class: 'note' }, 'Steps and instructions stay in this workspace on this computer. Do not put keys or passwords into them.'));
  }

  // ---------- The projects ----------
  function projects() {
    const item = model.projects.find(entry => entry.id === project) ?? model.projects[0];
    const picked = new Set(chosen ?? model.projects.map(entry => entry.id));
    const links = item ? model.links.filter(link => link.consumer === item.id || link.provider === item.id) : [];
    return card('projects', 'Projects', h('div', { class: 'choices' }, model.projects.map(entry => button(`project-${entry.id}`, entry.name, () => {
      project = entry.id;
      draw(`project-${entry.id}`);
    }, { class: 'pick', pressed: String(entry.id === item?.id) }))),
      item?.unavailable && h('p', { class: 'note' }, item.unavailable), item && !item.unavailable && item.files === undefined && h('p', { class: 'empty', role: 'status' }, 'Reading this project…'),
      item?.files > 0 && [
        h('p', { class: 'facts' }, `${plural(item.files, 'file')} in ${plural(item.areas, 'area')}${item.partial ? '. Part of it could not be read' : ''}.`),
        item.removed.length > 0 && h('div', {}, h('h3', {}, 'Removed since you opened this page'), h('ul', { class: 'plain' }, item.removed.map(change => h('li', { class: 'bad' }, change.kind === 'route-removed' ? change.route : `${change.field} in the answer of ${change.route}`, h('small', {}, change.path))))),
        links.length > 0 && h('div', {}, h('h3', {}, 'Connected projects'), h('ul', { class: 'plain' }, links.slice(0, 20).map(link => h('li', {}, link.consumer === item.id ? `Uses ${link.contract} of ${projectName(link.provider)}` : `${projectName(link.consumer)} uses ${link.contract}`, h('small', {}, `${link.path}${link.line ? `:${link.line}` : ''}`))))),
        !model.grants.links && model.projects.length > 1 && h('p', { class: 'locked' }, 'Which project relies on which is part of some plans. ', button('links-plans', 'Compare plans', () => post('plans'), { class: 'link' })),
        item.first.length > 0 && more('first', 'Review first', () => h('ul', { class: 'plain' }, item.first.map(file => h('li', {}, file.path, h('small', {}, file.next))))),
        h('div', { class: 'actions' }, button('wiki', 'Read its wiki', () => post('wiki', { project: item.id })))
      ],
      model.projects.length > 1 && more('workspace', 'Save projects as one workspace', () => h('div', { class: 'stack' }, h('fieldset', {}, h('legend', {}, 'Projects'), model.projects.map(entry => h('label', { class: 'check' }, h('input', {
        type: 'checkbox', id: `with-${entry.id}`, checked: picked.has(entry.id), onchange: event => {
          event.target.checked ? picked.add(entry.id) : picked.delete(entry.id);
          chosen = [...picked];
          draw(`with-${entry.id}`);
        }
      }), entry.name))), h('div', { class: 'actions' }, button('workspace-save', 'Save as…', () => post('workspace', { projects: [...picked] }), { disabled: !picked.size })))));
  }

  function activity() {
    return h('section', { class: 'feed', 'aria-labelledby': 'feed-title' }, h('h2', { id: 'feed-title' }, 'What agents did lately'), model.feed.length ? h('ul', { class: 'plain' }, model.feed.map(item => h('li', { class: item.overlap ? 'warn' : '' },
      h('span', { class: 'facts' }, `${time(item.at)} · ${item.project} · `), h('strong', {}, item.agent), item.kind === 'edit' ? [` edited ${item.path}`, item.overlap && ' Another agent edited it too.'] : [` ${outcomes[item.outcome] ?? item.outcome}${item.changed ? ` and changed ${plural(item.changed, 'file')}` : ''}. `,
      h('button', { type: 'button', class: 'link', onclick: () => post('objective', { project: item.id, session: item.session }) }, 'Open')]))) : h('p', { class: 'empty' }, 'Edits and messages of agents in these projects appear here.'));
  }

  // ---------- Page ----------
  function draw(focus) {
    if (!model)
      return;
    const active = focus ?? document.activeElement?.id;
    const typed = document.activeElement;
    const caret = active && typed?.id === active && (typed.tagName === 'TEXTAREA' || typed.type === 'text') ? [typed.selectionStart, typed.selectionEnd] : undefined;
    const [side, feed] = ['aside', '.feed'].map(name => document.querySelector(name)?.scrollTop ?? 0);
    const show = name => {
      picture = name;
      draw(`picture-${name}`);
    };
    const { work } = model;
    const body = !model.trusted ? [h('p', { class: 'empty alone' }, 'Trust this workspace to let Moesis read its projects.')] : [
      h('div', { class: 'stage' }, h('div', { class: 'stage-bar' }, h('div', { class: 'switch', role: 'group', 'aria-label': 'Picture' }, button('picture-system', 'Projects', () => show('system'), { pressed: String(picture === 'system') }), button('picture-plan', 'Plan', () => show('plan'), { pressed: String(picture === 'plan') })),
        h('span', { class: 'facts' }, 'Drag to turn. Scroll to zoom. Click a block to open it.'), button('fit', 'Fit', () => {
          camera = start();
          paint();
        }, { class: 'quiet' })),
        h('div', { class: 'plot' }, h('canvas', { id: 'builder-canvas', tabindex: 0, role: 'img', 'aria-label': `${picture === 'plan' ? `A plan of ${plural(steps.length, 'step')}` : plural(model.projects.length, 'project')}. Arrow keys turn the picture. The lists beside it lead to the same things.` })), activity()),
      h('aside', { 'aria-label': 'Plan and projects' }, work && window.moesisWork.notice(work.view, work.project, (action, identity) => post('work', { action, project: identity })),
        h('div', { role: 'status', 'aria-live': 'polite' }, model.error && h('p', { class: 'message bad' }, model.error), model.notice && h('p', { class: 'message good' }, model.notice)), plan(), !going() && editor(), projects(), !going() && saved())];
    const dialog = reviewing && !going() && review();
    root.replaceChildren(h('header', { class: 'bar' }, h('img', { src: logo, alt: '', width: 22, height: 22 }), h('div', {}, h('h1', {}, 'Project builder'), h('p', {}, plural(model.projects.length, 'open project'))), h('div', { class: 'actions end' }, button('refresh', 'Read again', () => post('refresh')))),
      h('main', {}, body), ...dialog ? [dialog] : []);
    dialog && dialog.showModal();
    const canvas = document.getElementById('builder-canvas');
    if (canvas)
      attach(canvas);
    paint();
    for (const [name, top] of [['aside', side], ['.feed', feed]])
      document.querySelector(name)?.scrollTo(0, top);
    if (active)
      document.getElementById(active)?.focus({ preventScroll: focus === undefined });
    if (caret)
      document.activeElement?.setSelectionRange?.(...caret);
  }

  let sizing;
  window.addEventListener('resize', () => {
    clearTimeout(sizing);
    sizing = setTimeout(paint, 60);
  });
  window.addEventListener('message', ({ data }) => {
    if (data?.type !== 'model')
      return;
    const { saved, ...facts } = data.model;
    const next = JSON.stringify(facts);
    if (!saved && next === shown)
      return;
    shown = next;
    const started = !going() && data.model.run?.going;
    model = data.model;
    if (model.saved) {
      ({ instructions, steps } = model.saved);
      if (steps.length)
        picture = 'plan';
    }
    if (started)
      [editing, picture] = [undefined, 'plan'];
    if (!form.project && model.projects?.length === 1)
      form.project = model.projects[0].id;
    // An open list would close under the pointer, so the page waits until it was left.
    if (document.activeElement?.tagName === 'SELECT')
      waiting = true;
    else
      draw();
  });
  root.addEventListener('focusout', ({ target }) => {
    if (waiting && target.tagName === 'SELECT')
      setTimeout(() => {
        waiting = false;
        draw();
      });
  });
  post('ready');
})();

// What may start in this project, and the next step when nothing may. Shared by the sidebar, the project page and the
// engineering page. The host decides every state; this only draws it and sends the developer's choice back.
window.moesisWork = (() => {
  'use strict';
  let moving = '';

  function h(tag, attributes, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attributes || {})) {
      if (value === undefined || value === false)
        continue;
      if (key.startsWith('on'))
        node.addEventListener(key.slice(2), value);
      else
        node.setAttribute(key, value === true ? '' : String(value));
    }
    node.append(...children.flat().filter(Boolean));
    return node;
  }

  const day = value => new Date(value).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });

  /** What a move changes, said before anything is asked. The request is sent only by the button below it. */
  function moveDetails(view, project, actions) {
    const current = view.activeName || 'Your current project';
    return h('div', { class: 'work-move', role: 'group', 'aria-labelledby': 'work-move-title' },
      h('strong', { id: 'work-move-title' }, `Move your Free project to ${project.name}?`),
      h('ul', {},
        h('li', {}, `${current} becomes read-only. You can still browse it and read its saved work.`),
        h('li', {}, 'Nothing on this computer is deleted, and your providers and work profiles stay as they are.'),
        h('li', {}, 'Slashand reviews each move. Your current project stays active until yours is approved.')),
      h('div', { class: 'work-actions' }, actions));
  }

  /**
   * The message for one project, or nothing when there is none to show. Another active project is always named as the
   * reason. A missing sign-in, registration or answer is explained once new work was asked for.
   */
  function notice(view, project, send) {
    if (!view || !project || ['active', 'checking'].includes(view.state) || view.state !== 'another-project' && !view.asked)
      return undefined;
    const act = action => () => send(action, project.identity);
    const button = (id, label, run, kind = '') => h('button', { type: 'button', id: `work-${id}`, class: `work-button ${kind}`.trim(), onclick: run }, label);
    const plans = () => button('plans', 'View plans', act('plans'), 'quiet');
    const box = (...content) => h('section', { class: `work-notice${view.asked ? ' asked' : ''}`, role: 'status', 'aria-label': 'Starting new work' }, content);
    const message = text => h('p', {}, text);
    const row = (...buttons) => h('div', { class: 'work-actions' }, buttons);
    if (view.state === 'unregistered')
      return box(message(view.message), message('It stays with your account on every computer on which you sign in.'), row(button('use', 'Use this project', act('use'), 'primary'), plans()));
    if (view.state === 'signed-out')
      return box(message(view.message), row(button('sign-in', 'Sign in', act('sign-in'), 'primary'), plans()));
    if (view.state !== 'another-project')
      return box(message(view.message), row(button('check', 'Check again', act('check'), 'primary')));
    const redraw = focus => {
      document.querySelector('.work-notice')?.replaceWith(notice(view, project, send));
      document.getElementById(focus)?.focus();
    };
    const open = view.canOpenActive && button('open-active', 'Open active project', act('open-active'), 'primary');
    if (view.move)
      return box(message(view.message), message(view.move.here ? `You asked to move your Free project here on ${day(view.move.requestedAt)}. Your current project stays active until the move is approved.`
        : `A move to another project has been waiting for an answer since ${day(view.move.requestedAt)}.`), row(open, button('check', 'Check again', act('check')), plans()));
    if (moving === project.identity) {
      const answer = run => () => {
        moving = '';
        run?.();
        redraw('work-move');
      };
      return box(message(view.message), moveDetails(view, project, [
        button('move-send', 'Send the request', answer(act('move')), 'primary'), button('move-keep', 'Keep my current project', answer())]));
    }
    return box(message(view.message), row(open, button('move', 'Move Free project', () => {
      moving = project.identity;
      redraw('work-move-keep');
    }), plans()));
  }

  /** Draws the message into its place on a page and keeps the keyboard focus on the same control. */
  function place(container, view, project, send) {
    const focused = document.activeElement?.id;
    const next = notice(view, project, send);
    container.replaceChildren(...next ? [next] : []);
    if (focused?.startsWith('work-'))
      document.getElementById(focused)?.focus({ preventScroll: true });
  }

  return { notice, place };
})();

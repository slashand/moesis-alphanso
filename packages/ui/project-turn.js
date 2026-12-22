// The conversation of an objective: what the developer wrote, what their own agent did and answered, and what Alphanso
// compared with the saved files afterwards. It only draws; the host owns the session with the agent and every record.
window.moesisTurn = function(tools) {
  'use strict';
  const { escape, plural, source, time } = tools;

  const button = (label, action, { data = {}, disabled = false, primary = false } = {}) => `<button type="button" class="${primary ? 'primary' : 'secondary'}" data-action="${action}"${Object.entries(data).map(([key, value]) => ` data-${key}="${escape(value)}"`).join('')}${disabled ? ' disabled' : ''}>${escape(label)}</button>`;
  const act = (label, step, ticket, options = {}) => button(label, 'question', { ...options, data: { step, ticket, ...options.data } });

  // ---------- Copy, save and delete ----------
  const icons = {
    copied: '<path d="M3.500 8.500l3 3 6-7"/>',
    copy: '<path d="M5.500 5.500h7a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1zM2.500 10.500v-8a1 1 0 0 1 1-1h7" transform="translate(0 -.5)"/>',
    forget: '<path d="M3 4.500h10M6.500 4.500v-2h3v2M4.500 4.500l.6 9h5.800l.6-9M7 7v4M9 7v4"/>',
    save: '<path d="M4 2.500h8v11L8 10.200 4 13.500z"/>'
  };
  const svg = name => `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">${icons[name]}</svg>`;
  const tool = (name, label, action, data = '') => `<button type="button" class="glyph" data-action="${action}"${data} aria-label="${label}" title="${label}">${svg(name)}</button>`;

  /** The tools of one answer. They stand below it, at the left. */
  function toolbar(answer, savedAnswers = [], run) {
    const kept = answer && savedAnswers.some(item => item.id === answer.id);
    const data = answer ? ` data-id="${escape(answer.id)}"` : '';
    return `<div class="answer-tools${kept ? ' kept' : ''}"><div role="toolbar" aria-label="Answer">${tool('copy', 'Copy', 'copy-answer', data)}${answer
      ? tool('save', kept ? 'Remove from Saved answers' : 'Save to Saved answers in the sidebar', 'save-answer', `${data} aria-pressed="${kept}"`) : ''}${run
        ? tool('forget', 'Delete the text of this answer from this computer', 'forget-ask', ` data-id="${escape(run.id)}"`) : ''}</div></div>`;
  }

  /** A copy button for one part of the feed. It shows while the pointer or the keyboard is in that part. */
  const copyPart = label => `<span class="copy-part">${tool('copy', label, 'copy-part')}</span>`;
  const block = text => `<div class="code-block" data-part>${copyPart('Copy the code')}<pre tabindex="0"><code data-copied>${escape(text)}</code></pre></div>`;

  /** Confirms a copy in the place of the button, and to a screen reader. */
  function copied(target) {
    const label = target.getAttribute('aria-label');
    target.innerHTML = svg('copied');
    target.setAttribute('aria-label', 'Copied');
    setTimeout(() => {
      target.innerHTML = svg('copy');
      target.setAttribute('aria-label', label);
    }, 1500);
  }

  /** The text of one answer with its tools. */
  const answerText = (answer, savedAnswers, run) => `<article class="answer-body" data-answer="${escape(answer.id)}" tabindex="-1">${prose(answer.text)}${toolbar(answer, savedAnswers, run)}</article>`;

  // ---------- Answer text ----------
  /** One line of an answer. Citations become links to the source; everything else stays text. */
  function inline(text) {
    const parts = [];
    const keep = html => `\u0000${parts.push(html) - 1}\u0000`;
    const marked = text.replaceAll('\u0000', '')
      .replace(/\[([^\]\n]{3,600})\](?!\()/g, (whole, inside) => {
        const cited = inside.split(/[,;]\s+/).map(item => /^`?([^`\s][^`]*?):(\d{1,7})(?:\s*[-–]\s*(\d{1,7}))?`?$/.exec(item.trim()));
        return cited.every(match => match && /[./]/.test(match[1])) ? keep(`<span class="cited">${cited.map(match => source(match[1], match[2], match[0].replaceAll('`', ''))).join(' ')}</span>`) : whole;
      })
      .replace(/`([^`\n]+)`/g, (whole, inside) => keep(`<code>${escape(inside)}</code>`));
    return escape(marked).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/\u0000(\d+)\u0000/g, (whole, position) => parts[Number(position)]);
  }

  /** The text of an answer with its headings, lists and code blocks. Markup in it is shown as text. */
  function prose(text) {
    const blocks = [];
    let list;
    let open;
    let paragraph = [];
    const flush = () => {
      if (paragraph.length)
        blocks.push(`<p>${paragraph.map(inline).join('<br>')}</p>`);
      if (list)
        blocks.push(`<${list.tag}>${list.items.map(item => `<li>${inline(item)}</li>`).join('')}</${list.tag}>`);
      paragraph = [];
      list = undefined;
    };
    for (const row of text.split(/\r?\n/)) {
      if (open) {
        if (/^\s*```/.test(row)) {
          blocks.push(block(open.join('\n')));
          open = undefined;
        } else
          open.push(row);
        continue;
      }
      const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(row);
      const item = /^\s*(?:([-*•])|(\d{1,3})[.)])\s+(.*)$/.exec(row);
      if (/^\s*```/.test(row)) {
        flush();
        open = [];
      } else if (heading) {
        flush();
        blocks.push(`<h4>${inline(heading[1])}</h4>`);
      } else if (item) {
        const tag = item[2] ? 'ol' : 'ul';
        if (paragraph.length || list && list.tag !== tag)
          flush();
        list ??= { items: [], tag };
        list.items.push(item[3]);
      } else if (!row.trim())
        flush();
      else if (list)
        list.items[list.items.length - 1] += ` ${row.trim()}`;
      else
        paragraph.push(row);
    }
    if (open)
      blocks.push(block(open.join('\n')));
    flush();
    return `<div class="prose">${blocks.join('')}</div>`;
  }

  // ---------- What the agent reports ----------
  const stepSigns = { delete: '−', edit: '✎', execute: '›', fetch: '↓', other: '•', read: '≡', search: '⌕', think: '…' };
  const stepStates = { failed: 'failed', pending: 'waiting', running: 'running' };
  const inside = path => !/^([a-z]:)?[\\/]/i.test(path);
  const pathLink = path => inside(path) ? source(path) : `<code>${escape(path)}</code>`;

  const lastLines = (text, count) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split(/\r?\n|\r/).filter(line => line.trim()).slice(-count).join('\n');

  /** What Alphanso knows about a command and what the command printed last, while it runs or after it failed. */
  function commandRows({ facts = {}, output = '', quiet, state }) {
    const { last, runs, shorter } = facts;
    const words = state === 'failed' ? [] : [runs && `runs ${escape(runs)}`, last && `${last.failed ? 'failed after' : 'took'} ${duration(last.ms)} last time`, shorter && `<code>${escape(shorter.title)}</code> took ${duration(shorter.ms)}`].filter(Boolean);
    const printed = lastLines(output, 6);
    const silence = quiet && !printed && state === 'running' ? `<p class="muted">${[
      quiet.lines ? `${plural(quiet.lines, 'line')} printed` : 'Nothing printed yet', quiet.lines && quiet.silentMs >= 5000 && `nothing new for ${duration(quiet.silentMs)}`,
      quiet.limitMs && `the agent ends it after ${duration(quiet.limitMs)}`
    ].filter(Boolean).join(' · ')}. The agent shows the output when the command ends.</p>` : '';
    return `${silence}${words.length ? `<p class="step-facts">Alphanso: ${words.join(' · ')}</p>` : ''}${printed ? `<div class="code-block" data-part>${copyPart('Copy what it printed')}<pre class="step-output" tabindex="0" aria-label="What the command printed last"><code data-copied>${escape(printed)}</code></pre></div>` : ''}`;
  }

  function stepRow({ began, facts, kind, ms, output, paths, quiet, state, title }) {
    // An agent on Windows may write the path with the other slash. It is still the same file.
    const named = path => title.replaceAll('\\', '/').includes(path);
    const shown = paths.filter(path => !named(path)).slice(0, 4);
    const opened = paths.length === 1 && named(paths[0]) && inside(paths[0]);
    const going = began && (state === 'running' || state === 'pending');
    return `<li class="step ${escape(state)}" data-part><span class="step-sign" aria-hidden="true">${stepSigns[kind] ?? stepSigns.other}</span>
      <span class="step-words">${opened ? source(paths[0], undefined, title) : escape(title)}${shown.length ? ` <span class="step-paths">${shown.map(pathLink).join(' ')}${paths.length > 4 ? ` +${paths.length - 4}` : ''}</span>` : ''}</span><span class="step-end">${copyPart('Copy this step')}${stepStates[state] ? `<span class="step-state">${stepStates[state]}</span>` : ''}${going ? `<time data-began="${escape(began)}"></time>` : ms >= 1000 ? `<span>${duration(ms)}</span>` : ''}</span>
      <span hidden data-copied>${escape(title)}</span>${kind === 'execute' && (going || state === 'failed') ? `<div class="step-more">${commandRows({ facts, output, quiet, state })}</div>` : ''}</li>`;
  }

  const number = value => Number(value).toLocaleString('en-US');

  /** Figures that the agent reported itself. One that it left out is left out here too. */
  function usageText(usage) {
    if (!usage)
      return '';
    return [
      usage.inputTokens !== undefined && `${number(usage.inputTokens)} tokens read`, usage.cachedTokens ? `${number(usage.cachedTokens)} from its cache` : '', usage.outputTokens !== undefined && `${number(usage.outputTokens)} written`,
      usage.costUsd !== undefined && `$${usage.costUsd.toFixed(usage.costUsd < 1 ? 4 : 2)} by its own account`
    ].filter(Boolean).join(' · ');
  }

  const duration = milliseconds => {
    const seconds = Math.max(0, Math.round(milliseconds / 1000));
    return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min${seconds % 60 ? ` ${seconds % 60} s` : ''}`;
  };

  // ---------- What Alphanso does beside the agent ----------
  /** The work so far in figures, counted from what the agent reported. */
  function workText(work, asked) {
    if (!work)
      return '';
    const { commands, edited, read, readAgain, searches, tools: used } = work;
    return [
      read && `${plural(read, 'file')} read${readAgain ? `, ${number(readAgain)} more than once` : ''}`, searches && `${plural(searches, 'search').replace(/searchs$/, 'searches')}`, commands && plural(commands, 'command'),
      edited && `${plural(edited, 'file')} edited`, used ? `project tools asked ${used === 1 ? 'once' : `${number(used)} times`}` : asked && read > 3 && 'project tools not asked'
    ].filter(Boolean).join(' · ');
  }

  /** Whether the agent used what Alphanso pointed at. It is a count of files, and no claim about what it saved. */
  function useLine(use) {
    if (!use?.pointed || !use.opened && !use.others)
      return '';
    return `<p class="work-line" role="note"><strong>Alphanso</strong> pointed at ${plural(use.pointed, 'file')}. The agent went to ${use.opened === use.pointed ? use.pointed === 1 ? 'it' : 'all of them' : use.opened ? `${number(use.opened)} of them` : 'none of them'}${use.others ? ` and to ${plural(use.others, 'other file')}` : ' and to no other'}.</p>`;
  }

  /** What Alphanso read in the message and in the project before the agent started. Nothing of it came from a model. */
  function guideView(live) {
    const { brief, familiar, guide, references: sent, state, work } = live;
    if (!guide)
      return state === 'starting' ? '<p class="muted">Alphanso is reading the project for this message…</p>' : '';
    const { changed, checks, earlier, look, partial, reading, slow } = guide;
    const files = list => list.map(item => typeof item === 'string' ? source(item) : `${source(item.path)}${item.at.length ? ` <span class="muted">${item.at.map(name => escape(name.split('@')[0])).join(', ')}</span>` : ''}`).join(', ');
    const rows = [
      ['Asked before', earlier.length && `<ol>${earlier.map(item => `<li>${escape(item.length > 160 ? `${item.slice(0, 159)}…` : item)}</li>`).join('')}</ol>`],
      ['Changed', changed.length && `${files(changed.slice(0, 5))}${changed.length > 5 ? ` and ${number(changed.length - 5)} more since the last commit` : ' since the last commit'}`],
      ['Look first', look.length && files(look)],
      ['Small checks', checks.length && checks.map(({ covers, display, usualMs }) => `<code>${escape(display)}</code>${covers === 'project' ? ' for the whole project' : ''}${usualMs === undefined ? '' : `, ${duration(usualMs)} last time`}`).join('<br>')],
      ['Slow here', slow.length && slow.map(({ ms, title }) => `<code>${escape(title)}</code>, ${duration(ms)}`).join('<br>')]
    ].filter(([, value]) => value);
    const counted = workText(work, true);
    const ahead = [look.length && `${plural(look.length, 'likely file')} with ${look.length === 1 ? 'its' : 'their'} lines`, changed.length && plural(changed.length, 'changed file'), checks.length && plural(checks.length, 'small check')].filter(Boolean).join(', ');
    return `<details class="alphanso" data-key="guide" open><summary><strong>Alphanso looked first</strong>${ahead ? `: ${ahead}` : ''}</summary>
      <p>It reads your message as: ${escape(reading)}.</p>
      <dl>${rows.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>
      ${partial ? '<p class="muted">Part of the project could not be read.</p>' : ''}
      <p class="muted">${familiar ? 'The agent has this from your last message.' : !sent.some(name => contextNames.includes(name)) || stopped(live) ? 'The agent did not receive this.' : state === 'starting' ? 'It goes along with your message, so the agent has less to search for.' : 'The agent received it with your message, so it has less to search for.'} Read on this computer without a model${brief ? `, about ${number(Math.ceil(brief.length / 4 / 50) * 50)} tokens` : ''}.</p>
      ${brief ? `<details data-key="brief"><summary>The exact text that went along</summary><div class="code-block" data-part>${copyPart('Copy this text')}<pre class="step-output" tabindex="0"><code data-copied>${escape(brief)}</code></pre></div></details>` : ''}</details>
      ${counted ? `<p class="work-line" role="note">So far: ${escape(counted)}</p>` : ''}${useLine(live.use)}`;
  }

  // An earlier version named it the project brief.
  const contextNames = ['Alphanso context', 'Project brief'];
  const along = (names, link) => names.map(name => name === 'Handoff' ? 'the handoff of the work so far' : contextNames.includes(name) ? 'the context from Alphanso' : link(name)).join(', ');

  const planList = plan => plan.length ? `<ol class="agent-plan" aria-label="Plan of the agent">${plan.map(step => `<li class="${escape(step.state)}">${escape(step.text)}</li>`).join('')}</ol>` : '';

  // ---------- A finished message ----------
  const outcomes = { failed: 'Failed', limit: 'Reached a limit', 'not-sent': 'Not sent', refused: 'Declined', 'sign-in': 'Sign in needed', stopped: 'Stopped', unknown: 'End unknown' };

  function changedList({ changed }) {
    if (!changed?.length)
      return '';
    const state = item => item.before === undefined ? 'new' : item.after === undefined ? 'deleted' : 'changed';
    const others = changed.filter(item => !item.reported).length;
    return `<details class="run-files" data-key="files"${changed.length <= 6 ? ' open' : ''}><summary>${plural(changed.length, 'changed file')}</summary><ul>${changed.slice(0, 200).map(item =>
      `<li>${item.after === undefined ? `<code>${escape(item.path)}</code>` : source(item.path)}<span class="muted">${state(item)}${item.reported ? '' : ', not named by the agent'}</span></li>`).join('')}</ul>
      ${others ? '<p class="muted">A file that the agent did not name changed while it worked. Someone else may have saved it.</p>' : ''}</details>`;
  }

  /** What Alphanso could compare in the answer. Its notes can go back to the agent as a message that the developer sends. */
  function reviewed({ id, review }) {
    if (!review || !review.total && !review.notes.length)
      return '';
    return `<div class="run-review"><p>${review.total ? `Alphanso found ${review.matched} of ${plural(review.total, 'named place')} in the saved files.` : 'Alphanso compared the answer with the saved files.'} ${review.notes.length ? '' : 'Whether the meaning is right is not checked.'}</p>
      ${review.notes.length ? `<ul class="turn-notes">${review.notes.map(item => `<li>${escape(item.text)}</li>`).join('')}</ul>${button('Ask the agent to correct this', 'correct', { data: { id } })}` : ''}</div>`;
  }

  function runView(run, savedAnswers, forgetting) {
    const ended = outcomes[run.outcome];
    const usage = usageText(run.usage);
    return `<section class="run" data-run="${escape(run.id)}" aria-label="Answer of ${escape(run.agent)}">
      <div class="run-head"><strong>${escape(run.agent)}</strong><span class="muted">${[run.model, time(run.finishedUtc), run.elapsedMs === undefined ? '' : duration(run.elapsedMs)].filter(Boolean).map(escape).join(' · ')}</span>${ended ? `<span class="status ${['failed', 'refused'].includes(run.outcome) ? 'failed' : 'stale'}">${ended}</span>` : ''}</div>
      ${run.references?.length ? `<p class="muted">Sent along: ${along(run.references, source)}</p>` : ''}
      ${run.steps.length ? `<details class="run-steps" data-key="steps-${escape(run.id)}"><summary>${plural(run.steps.length, 'step')}${workText(run.work) ? `: ${escape(workText(run.work))}` : ''}</summary><ul class="steps">${run.steps.map(stepRow).join('')}</ul></details>` : ''}${useLine(run.use)}
      ${run.answer ? answerText(run.answer, savedAnswers, run) : run.outcome === 'completed' ? '<p class="muted">The agent ended without a text, or its text was deleted here.</p>' : ''}
      ${forgetting === run.id ? `<div class="approval" role="group" aria-label="Delete this answer"><span>Delete the text of this answer from this computer? What changed and how it ended stays on record. The agent keeps its own history.</span><div class="actions">${act('Delete the text', 'forget', run.id, { primary: true })}${button('Keep it', 'forget-cancel')}</div></div>` : ''}
      ${run.answer?.cut ? '<p class="muted">The end of this answer is not kept here. Open the agent itself to read it.</p>' : ''}
      ${run.advice ? `<p role="status">${escape(run.advice)}</p>` : ''}${run.detail ? `<div data-part class="code-block"><p class="run-detail" data-copied>${escape(run.detail)}</p>${copyPart('Copy this')}</div>` : ''}
      ${changedList(run)}${reviewed(run)}${usage ? `<p class="run-usage muted">${escape(usage)}</p>` : ''}</section>`;
  }

  /** A request that an earlier version sent to a model by itself. It stays readable, and nothing repeats it. */
  function earlierRequest({ approvedUtc, origin, outcome }) {
    const end = outcome === 'answered' ? 'It was answered. The text was not kept here.' : outcome === 'unknown' || outcome === 'open' ? 'No end was confirmed, so it may have been billed there.' : 'It brought no answer.';
    return `<div class="told"><p class="muted">Moesis itself sent this to ${escape(origin)} on ${escape(time(approvedUtc))}. ${end} Moesis no longer uses a provider.</p></div>`;
  }

  /**
   * The messages that ended, oldest first. A message that no agent received says so and offers to send it, because nothing
   * is ever sent again by itself.
   */
  function messages({ forgetting, live, messages: all, result, savedAnswers, to }) {
    return all.map((message, position) => {
      const last = position === all.length - 1;
      const under = live?.investigation === message.id;
      const unsent = last && !under && !message.runs.length;
      return `<section class="message" data-message="${escape(message.id)}"><div class="asked" data-part><div class="run-head"><strong>You</strong><time class="muted" datetime="${escape(message.observedUtc)}">${escape(time(message.observedUtc))}</time></div><p data-copied>${escape(message.question)}</p>${copyPart('Copy this message')}</div>
        ${message.earlier.map(earlierRequest).join('')}${message.runs.map(run => runView(run, savedAnswers, forgetting)).join('')}
        ${unsent ? `<div class="run"><p class="muted">No agent received this message.</p><div class="actions">${act(to ? `Send it to ${to}` : 'Send it', 'again', message.id, { disabled: !to })}</div></div>` : ''}
        ${last && !under && result ? `<div class="told">${result}</div>` : ''}</section>`;
    }).join('');
  }

  // ---------- A message on its way ----------
  const noteActions = { agent: ['Choose who answers', 'choose'], agents: ['Open Coding agents', 'palette'], providers: ['Open Providers', 'palette'], storage: ['Open Storage', 'palette'], terminal: ['Open the agent in a terminal', 'agent-terminal'] };
  const stopped = live => live.state === 'blocked' || live.state === 'local';

  /** One line that says what happens now, from what the agent reported. */
  function nowText(live) {
    const agent = live.agent ?? 'your agent';
    const current = [...live.steps].reverse().find(step => step.state === 'running' || step.state === 'pending');
    return live.state === 'starting' ? `Starting ${agent}` : live.state === 'asking' ? `${agent} waits for you` : current ? current.title : live.answer && !live.thinking ? `${agent} is writing` : `${agent} is working`;
  }

  function liveView(live, { answer = '' } = {}) {
    const { open, text } = live.note ?? {};
    const [label, action] = noteActions[open] ?? [];
    const shown = live.steps.slice(-8);
    const hidden = live.steps.length - shown.length;
    const agent = live.agent ? `<strong>${escape(live.agent)}</strong>` : '';
    const context = live.usage?.contextTokens !== undefined && live.usage.contextLimit ? `<span class="muted">${Math.round(live.usage.contextTokens / live.usage.contextLimit * 100)}% of its context in use</span>` : '';
    return `<section class="run live" data-state="${escape(live.state)}" aria-label="Message on its way" aria-busy="${!stopped(live)}">
      ${agent || context ? `<div class="run-head">${agent}${context}</div>` : ''}
      ${live.references.length && !stopped(live) ? `<p class="muted">Sent along: ${along(live.references, escape)}</p>` : ''}
      ${guideView(live)}
      ${live.notices.map(item => `<p class="muted">${escape(item)}</p>`).join('')}${planList(live.plan)}
      ${live.steps.length ? `<ul class="steps">${hidden > 0 ? `<li class="step"><span class="step-sign" aria-hidden="true">•</span><span class="step-words muted">${plural(hidden, 'earlier step')}</span></li>` : ''}${shown.map(stepRow).join('')}</ul>` : ''}
      ${live.answer ? `<article class="answer-body" data-part>${prose(live.answer)}<div class="answer-tools"><div>${tool('copy', 'Copy what is written so far', 'copy-part', ' data-live="true"')}</div></div></article>` : ''}
      ${stopped(live) ? `<p role="status">${escape(live.state === 'local' ? 'Local only is chosen, so no agent received this message. This is what Alphanso found on this computer.' : text ?? 'The message did not arrive.')}</p>
        ${live.state === 'local' ? answer : ''}<div class="actions">${live.state === 'local' ? button('Choose who answers', 'choose', { primary: true }) : ''}${label ? button(label, action, { primary: true, data: action === 'palette' ? { id: open } : {} }) : ''}${act(live.state === 'local' ? 'Send it to the chosen agent' : 'Send it again', 'again', live.ticket)}</div>`
        : `<div class="now"><span class="now-mark" aria-hidden="true"></span><span class="now-text">${escape(nowText(live))}</span><time class="muted" data-began="${escape(live.began)}"></time>${act('Stop', 'stop', live.ticket)}</div>`}</section>`;
  }

  // ---------- What the agent asks ----------
  /** The agent's own question with its own choices. Drawn once for each ticket, so what is typed here stays. */
  function request(live) {
    const asked = live?.state === 'asking' ? live.request : undefined;
    if (!asked)
      return '';
    const choice = item => `<button type="button" class="${item.effect === 'allow' ? 'primary' : 'secondary'}" data-action="reply" data-choice="${escape(item.id)}">${escape(item.label)}</button>`;
    const answers = asked.questions.map((item, at) => `<fieldset data-question="${escape(item.id)}"><legend>${escape(item.title || item.text)}</legend>${item.title && item.text !== item.title ? `<p class="muted">${escape(item.text)}</p>` : ''}
      ${item.options.map((option, position) => `<label class="reply-option"><input type="radio" name="reply-${at}" value="${escape(option.label)}"${position || item.free ? '' : ' checked'}><span>${escape(option.label)}${option.detail ? `<span class="muted">${escape(option.detail)}</span>` : ''}</span></label>`).join('')}
      ${item.free || !item.options.length ? `<input type="${item.secret ? 'password' : 'text'}" class="reply-text" maxlength="4000" autocomplete="off" aria-label="${escape(item.options.length ? 'Another answer' : item.title || item.text)}" placeholder="${item.options.length ? 'Another answer' : 'Your answer'}">` : ''}</fieldset>`).join('');
    return `<section class="request" role="group" aria-label="${escape(live.agent ?? 'Your agent')} asks" data-ticket="${escape(live.ticket)}" tabindex="-1">
      <div class="run-head"><strong>${escape(live.agent ?? 'Your agent')} asks</strong></div><p>${escape(asked.title)}</p>
      ${asked.detail ? `<pre tabindex="0" aria-label="Details">${escape(asked.detail)}</pre>` : ''}${asked.paths.length ? `<p class="muted">${asked.paths.slice(0, 12).map(pathLink).join(', ')}${asked.paths.length > 12 ? ` and ${asked.paths.length - 12} more` : ''}</p>` : ''}${answers}
      <div class="actions">${asked.choices.map(choice).join('')}${asked.questions.length ? '<button type="button" class="primary" data-action="reply" data-answers="true">Answer</button>' : ''}${asked.choices.some(item => item.effect === 'deny') ? '' : '<button type="button" class="link" data-action="reply">Dismiss</button>'}</div></section>`;
  }

  /** Saved answers of this objective that the conversation does not show already. */
  function saved({ savedAnswers, turn }) {
    const shown = new Set((turn?.messages ?? []).flatMap(message => message.runs).map(run => run.answer?.id));
    const others = savedAnswers.filter(item => !shown.has(item.id));
    return others.length ? `<details class="section" data-key="saved" open><summary>Saved answers (${others.length})</summary>${others.map(item =>
      `<section class="operator"><div class="head"><strong>${escape(item.profile)}</strong><span class="muted">${[item.model, time(item.observedUtc)].filter(Boolean).map(escape).join(' &middot; ')}</span></div>
      <p class="muted">${escape(item.question)}</p>${answerText(item, savedAnswers)}
      ${item.citations.total ? `<p class="muted">${item.citations.matched} of ${plural(item.citations.total, 'named place')} matched the saved files then.</p>` : ''}
      ${item.notes.length ? `<ul class="turn-notes">${item.notes.map(note => `<li>${escape(note)}</li>`).join('')}</ul>` : ''}</section>`).join('')}</details>` : '';
  }

  /** The saved handoff of this objective and when it was prepared. Creating one sends nothing. */
  function handoff(saved) {
    if (!saved)
      return '';
    const open = (label, step, id) => `<button type="button" class="link" data-action="handoff" data-step="${step}"${id ? ` data-id="${escape(id)}"` : ''}>${label}</button>`;
    return `<p class="handoff-line">${saved.count ? `<span>Handoff <time datetime="${escape(saved.createdUtc)}">${escape(time(saved.createdUtc))}</time>${saved.earlier ? ' &middot; earlier version' : ''}</span>${open('Open handoff', 'show', saved.id)}${open('Create new', 'create')}${open('All reports', 'list')}`
      : `<span class="muted">No handoff yet</span>${open('Create handoff', 'create')}${open('All reports', 'list')}`}</p>`;
  }

  return { answer: answerText, button, copied, duration, handoff, live: liveView, messages, nowText, request, saved, toolbar, work: workText };
};

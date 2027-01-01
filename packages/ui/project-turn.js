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
    save: '<path d="M4 2.500h8v11L8 10.200 4 13.500z"/>',
    stop: '<rect x="3" y="3" width="10" height="10" rx="1"/>'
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
    const codeReference = value => {
      const match = /^([\w@./-]+\.[a-z0-9]+):(\d{1,7})(?:[-–]\d+)?$/i.exec(value);
      return match && !/^(?:\/|\.\.)/.test(match[1]) ? source(match[1], match[2], value) : `<code>${escape(value)}</code>`;
    };
    const marked = text.replaceAll('\u0000', '')
      .replace(/\[([^\]\n]{3,600})\](?!\()/g, (whole, inside) => {
        const cited = inside.split(/[,;]\s+/).map(item => /^`?([^`\s][^`]*?):(\d{1,7})(?:\s*[-–]\s*(\d{1,7}))?`?$/.exec(item.trim()));
        return cited.every(match => match && /[./]/.test(match[1])) ? keep(`<span class="cited">${cited.map(match => source(match[1], match[2], match[0].replaceAll('`', ''))).join(' ')}</span>`) : whole;
      })
      .replace(/`([^`\n]+)`/g, (whole, inside) => keep(codeReference(inside)))
      // A link shows its words. A file of the project opens; an address stays text, because an answer may hold any address.
      .replace(/(?<!!)\[([^\]\n]{1,300})\]\(<?([^\s()<>]{1,2000})>?\)/g, (whole, words, target) => {
        const label = words.replaceAll('**', '').replace(/\u0000(\d+)\u0000/g, (mark, position) => parts[Number(position)].replace(/<[^>]*>/g, ''));
        const file = /^(?![a-z][a-z0-9+.-]*:|[\\/#])([^#?:]+\.[A-Za-z0-9]{1,12})(?:#L(\d{1,7})(?:-L?\d{1,7})?|:(\d{1,7}))?$/i.exec(target);
        if (file)
          return keep(source(file[1].replace(/^\.\//, ''), file[2] ?? file[3], label));
        return /^https?:\/\//i.test(target) ? keep(`<span class="address">${label === target || label + '/' === target ? escape(target) : `${escape(label)} (${escape(target)})`}</span>`) : whole;
      });
    return escape(marked).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/\u0000(\d+)\u0000/g, (whole, position) => parts[Number(position)]);
  }

  /** A pipe inside code or an escaped pipe belongs to the cell. */
  function cells(line) {
    const row = line.trim().replace(/^\||(?<!\\)\|$/g, '');
    const parts = [''];
    let code = false;
    for (let at = 0; at < row.length; at++) {
      const c = row[at];
      if (c === '\\' && row[at + 1] === '|') {
        parts[parts.length - 1] += '|';
        at++;
      } else if (c === '|' && !code) {
        if (parts.length >= 40)
          return [];
        parts.push('');
      } else {
        if (c === '`')
          code = !code;
        parts[parts.length - 1] += c;
      }
    }
    return parts.map(value => value.trim());
  }

  /** Render known Markdown blocks only. HTML, images and external link targets are inert. */
  const recent = new Map();
  function prose(text) {
    if (text.length > 24000)
      return renderProse(text);
    if (!recent.has(text)) {
      if (recent.size >= 32)
        recent.delete(recent.keys().next().value);
      recent.set(text, renderProse(text));
    }
    return recent.get(text);
  }

  function renderProse(text) {
    const lines = text.split(/\r?\n/);
    const blocks = [];
    const item = row => /^(\s*)(?:([-*•])|(\d{1,6})[.)])\s+(.*)$/.exec(row);
    let pos = 0;
    function list(depth) {
      const first = item(lines[pos]);
      const tag = first[3] ? 'ol' : 'ul';
      let html = first[3] && first[3] !== '1' ? `<ol start="${Number(first[3])}">` : `<${tag}>`;
      while (pos < lines.length) {
        const entry = item(lines[pos]);
        if (!entry || entry[1].length !== first[1].length || Boolean(entry[3]) !== Boolean(first[3]))
          break;
        pos++;
        html += '<li>' + inline(entry[4]);
        while (pos < lines.length) {
          const next = lines[pos];
          if (!next.trim()) {
            pos++;
            continue;
          }
          if (next.search(/\S/) <= first[1].length)
            break;
          if (item(next) && depth < 8)
            html += list(depth + 1);
          else {
            html += '<br>' + inline(next.trim());
            pos++;
          }
        }
        html += '</li>';
      }
      return html + `</${tag}>`;
    }
    const paragraph = [];
    const flush = () => {
      if (paragraph.length)
        blocks.push('<p>' + paragraph.splice(0).map(inline).join('<br>') + '</p>');
    };
    while (pos < lines.length) {
      const row = lines[pos];
      const fence = /^\s*(```+|~~~+)/.exec(row);
      const heading = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(row);
      const divider = row.includes('|') && lines[pos + 1]?.includes('|') ? cells(lines[pos + 1]) : [];
      if (divider.length && divider.every(value => /^:?-{3,}:?$/.test(value)) && cells(row).length === divider.length) {
        flush();
        const header = cells(row);
        const rows = [];
        pos += 2;
        while (pos < lines.length && lines[pos].includes('|')) {
          const fields = cells(lines[pos]);
          if (fields.length !== header.length)
            break;
          rows.push('<tr>' + fields.map(value => '<td>' + inline(value) + '</td>').join('') + '</tr>');
          pos++;
        }
        blocks.push('<div class="table-scroll" tabindex="0" role="region" aria-label="Table"><table><thead><tr>' +
          header.map(value => '<th scope="col">' + inline(value) + '</th>').join('') + '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>');
      } else if (fence) {
        flush();
        const start = ++pos;
        while (pos < lines.length && !lines[pos].trimStart().startsWith(fence[1]))
          pos++;
        blocks.push(block(lines.slice(start, pos++).join('\n')));
      } else if (item(row)) {
        flush();
        blocks.push(list(0));
      } else {
        if (!row.trim() || heading || /^>\s/.test(row) || /^(-{3,}|\*{3,})$/.test(row))
          flush();
        if (heading) {
          const level = Math.min(6, 2 + heading[1].length);
          blocks.push(`<h${level}>${inline(heading[2])}</h${level}>`);
        } else if (/^>\s/.test(row))
          blocks.push('<blockquote>' + inline(row.slice(2)) + '</blockquote>');
        else if (/^(-{3,}|\*{3,})$/.test(row))
          blocks.push('<hr>');
        else if (row.trim())
          paragraph.push(row);
        pos++;
      }
    }
    flush();
    return `<div class="prose">${blocks.join('')}</div>`;
  }

  // ---------- What the agent reports ----------
  const stepNames = { delete: 'Delete', edit: 'Edit', execute: 'Shell', fetch: 'Fetch', other: 'Tool', read: 'Read', search: 'Search', think: 'Think' };
  const stepStates = { denied: 'Denied', stopped: 'Stopped', cancelled: 'Cancelled', completed: 'Completed', failed: 'Failed', pending: 'Waiting', running: 'Running' };
  const inside = path => !/^([a-z]:)?[\\/]/i.test(path);
  const pathLink = path => inside(path) ? source(path) : `<code>${escape(path)}</code>`;

  const lastLines = (text, count) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split(/\r?\n|\r/).filter(line => line.trim()).slice(-count).join('\n');

  /** The last lines the agent supplied for this command. Output is available only in the live view. */
  function commandRows({ facts = {}, output = '', quiet, state }) {
    const { last, runs, shorter } = facts;
    const words = state === 'failed' ? [] : [runs && `runs ${escape(runs)}`, last && `${last.failed ? 'failed after' : 'took'} ${duration(last.ms)} last time`, shorter && `<code>${escape(shorter.title)}</code> took ${duration(shorter.ms)}`].filter(Boolean);
    const printed = lastLines(output, 6);
    const more = output.trim() !== printed && output.split('\n').length > 6 ? `<details><summary>Expand captured output</summary>${block(output)}</details>` : '';
    const silence = quiet && !printed && state === 'running' ? `<p class="muted">${[
      quiet.lines ? `${plural(quiet.lines, 'line')} printed` : 'Nothing printed yet', quiet.lines && quiet.silentMs >= 5000 && `nothing new for ${duration(quiet.silentMs)}`,
      quiet.limitMs && `time limit ${duration(quiet.limitMs)}`
    ].filter(Boolean).join(' · ')}. Output may arrive when the command ends.</p>` : '';
    return `${silence}${words.length ? `<p class="step-facts">Alphanso: ${words.join(' · ')}</p>` : ''}${printed ? `<div class="code-block" data-part>${copyPart('Copy what it printed')}<pre class="step-output" tabindex="0" aria-label="What the command printed last"><code data-copied>${escape(printed)}</code></pre></div>${more}` : ''}`;
  }

  function stepRow({ began, command, diff, error, limitation, operation, summary, exitCode, facts, kind, ms, offsetMs, output, paths, quiet, reused, state, title }) {
    // An agent on Windows may write the path with the other slash. It is still the same file.
    const named = path => title.replaceAll('\\', '/').includes(path);
    const shown = paths.filter(path => !named(path)).slice(0, 4);
    const going = began && (state === 'running' || state === 'pending');
    const offset = Number.isFinite(offsetMs) && offsetMs >= 0 ? `<span class="step-offset" title="Time from the start of the message">+${duration(offsetMs)}</span>` : '';
    // What went in: the command, or the files it names. A step that reported only its status repeats nothing.
    const input = kind === 'execute' && command ? command : '';
    const files = input ? shown : paths.slice(0, 4);
    const more = paths.length > 4 ? ' +' + (paths.length - 4) : '';
    const preview = kind === 'execute' ? commandRows({ facts, quiet: output ? undefined : quiet, state }) : '';
    // A result that has ended shows its first three lines. The rest opens on request and stays open while the page is redrawn.
    const channel = (label, body) => {
      if (!body)
        return '';
      const lines = body.split('\n').length;
      const fold = !going && (lines > 3 || body.length > 360)
        ? `<details class="output-fold" data-k="${label}-fold"><summary><span class="fold-more">${lines > 3 ? `Show all ${number(lines)} lines` : 'Show all'}</span><span class="fold-less">Show less</span></summary></details>` : '';
      return `<div class="step-line" data-k="${label}"><span class="step-label">${label}</span><div class="step-more">${block(body)}${fold}</div></div>`;
    };
    const status = Object.hasOwn(stepStates, state) ? stepStates[state] : 'Status unavailable';
    const name = Object.hasOwn(stepNames, kind) ? stepNames[kind] : 'Tool';
    const key = escape(operation ?? String(offsetMs ?? '') + '-' + title);
    const reason = limitation === 'withheld' ? ' · Withheld' : limitation === 'truncated' ? ' · Partial result' :
      limitation === 'empty' || output === '' && !error && !diff && !summary ? ' · Empty output' : '';
    return `<li class="step ${escape(state)}" data-k="operation-${key}" data-part>
      <details data-operation="${key}"${going || state === 'failed' ? ' open' : ''}>
      <summary><span class="step-head"><strong>${name}</strong><span class="step-title">${escape(title)}</span>${offset}<span class="step-end">
      <span class="step-state">${status}${Number.isInteger(exitCode) ? ' · Exit ' + exitCode : ''}${reused ? ' · Reused' : ''}${reason}</span>
      ${going ? `<time data-began="${escape(began)}"></time>` : ms >= 1000 ? `<span>${duration(ms)}</span>` : ''}</span></span></summary>
      ${input || files.length ? `<div class="step-line" data-k="IN"><span class="step-label">IN</span><div class="step-words">${escape(input)}${files.length ? `${input ? ' ' : ''}<span class="step-paths">${files.map(pathLink).join(' ')}${more}</span>` : ''}</div>${copyPart('Copy this step')}</div>` : ''}
      <span hidden data-copied>${escape(input || [title, ...paths].join(' '))}</span>${preview}${limitation === 'withheld' ? '' : channel('OUT', output) + channel('ERR', error) + channel('DIFF', diff) + channel('SUMMARY', summary)}</details></li>`;
  }

  const number = value => Number(value).toLocaleString('en-US');

  /** Figures that the agent reported itself. One that it left out is left out here too. */
  function usageText(usage) {
    if (!usage)
      return '';
    return [
      usage.inputTokens !== undefined && `${number(usage.inputTokens)} tokens read`, usage.cachedTokens ? `${number(usage.cachedTokens)} of them from cache` : '', usage.outputTokens !== undefined && `${number(usage.outputTokens)} written`,
      usage.costUsd !== undefined && `$${usage.costUsd.toFixed(usage.costUsd < 1 ? 4 : 2)} by its own account`
    ].filter(Boolean).join(' · ');
  }

  const about = tokens => tokens >= 10_000 ? `about ${number(Math.round(tokens / 1000))},000 tokens` : `about ${number(tokens)} tokens`;
  /** An agent may put its workspace or account in front of the model, in brackets. That part is not for this page. */
  const modelName = model => String(model ?? '').replace(/^\s*\[[^\]]*\]\s*/, '');

  const wave = '<svg class="switch-wave" width="100%" height="8" aria-hidden="true"><defs><pattern id="switch-wave" width="16" height="8" patternUnits="userSpaceOnUse"><path d="M0 4q4-5 8 0t8 0" fill="none" stroke="currentColor" stroke-width="1.6"/></pattern></defs><rect width="100%" height="8" fill="url(#switch-wave)"/></svg>';

  /**
   * Another agent, profile or model goes on from here: a wave, who it is, and the wave again. Only the agent is named.
   * How an agent calls its own model or account belongs to the figures that it reported, never to this line.
   */
  function switchMark(change, next = false) {
    if (!change)
      return '';
    const { empty, from, full, passed, same, to, without } = change;
    const words = same ? 'It keeps its own conversation.'
      : empty ? `${escape(from)} was chosen before. Nothing was sent yet.`
      : passed ? `Alphanso passed on ${about(passed)} from ${escape(from)}${full > passed ? ` instead of ${about(full)}` : ''}.`
      : next && !without ? `Alphanso passes on a short record of the work with ${escape(from)}, not the whole conversation.`
      : `Nothing from ${escape(from)} ${next ? 'goes' : 'went'} along.`;
    return `<div class="switch-mark" data-k="switch" role="note"${passed ? ' title="Estimated from the length of the text. The provider counts its own tokens."' : ''}><div class="switch-line">${wave}<strong>${same ? `${escape(to)} changed its model` : `Changed to ${escape(to)}`}</strong>${wave}</div><span>${words}</span></div>`;
  }

  const short = value => value >= 1e6 ? `${(value / 1e6).toFixed(value < 1e7 ? 1 : 0)}M` : value >= 1000 ? `${Math.round(value / 1000)}k` : number(value);
  const reported = item => item.inputTokens === undefined && item.outputTokens === undefined ? undefined : (item.inputTokens ?? 0) + (item.outputTokens ?? 0);
  /** One agent in a few words, as the Alphanso tab says it. */
  const usedBy = item => [plural(item.messages, 'message'), reported(item) === undefined ? 'usage not reported' : `${short(reported(item))} tokens`, ...item.costUsd === undefined ? [] : [`$${item.costUsd.toFixed(2)}`]].join(' · ');

  /** One agent of this objective: a line with its sum, which opens to a table with a row for each model. */
  function agentUsage(item, next) {
    const cell = (value, words = number) => `<td>${value === undefined ? '<span class="muted" title="Not reported">unknown</span>' : words(value)}</td>`;
    return `<details class="usage-agent" data-key="usage-${escape(item.id)}"><summary title="Show the figures of ${escape(item.label)}"><strong>${escape(item.label)}</strong>${next ? '<span class="usage-next">Answers next</span>' : ''}<span class="usage-sum">${escape(usedBy(item))}</span></summary>
      <div class="usage-table" tabindex="0" role="group" aria-label="Figures of ${escape(item.label)}"><table><thead><tr>${['Model', 'Messages', 'Read', 'From cache', 'Written', 'Cost'].map(name => `<th scope="col">${name}</th>`).join('')}</tr></thead>
        <tbody>${item.models.map(row => `<tr><th scope="row">${escape(modelName(row.model) || 'Not reported')}</th>${cell(row.messages)}${cell(row.inputTokens)}${cell(row.cachedTokens)}${cell(row.outputTokens)}${cell(row.costUsd, value => `$${value.toFixed(4)}`)}</tr>`).join('')}</tbody></table></div></details>`;
  }

  /** The agent that holds the context, in one line. It opens to every agent of this objective. */
  function meter(state, live, room) {
    const usage = live?.usage;
    const agent = live?.agent ?? state?.agent;
    if (!agent)
      return '';
    // The figures of the last answer say nothing about another agent that has not reported yet.
    const own = !live?.agent || live.agent === state?.agent && live.model === state?.model;
    const used = usage?.contextTokens ?? (own ? state?.contextTokens : undefined);
    const limit = usage?.contextLimit ?? (own ? state?.contextLimit : undefined);
    const share = used !== undefined && limit ? Math.min(100, Math.round(used / limit * 100)) : undefined;
    const agents = state?.agents ?? [];
    const holder = agents.find(item => item.label === agent);
    const full = used === undefined ? '' : `${number(used)}${limit ? ` of ${number(limit)}` : ''} tokens in context`;
    const words = room?.making ? 'Making room in this conversation. You can keep writing.'
      : [state?.made && own && used === undefined ? 'Room made' : share !== undefined ? `${share}% of its context` : full || 'Context use not reported', ...holder ? [usedBy(holder)] : []].join(' · ');
    // Another agent that was chosen meanwhile starts with its own context, so there is nothing to make room in.
    const offered = room && state?.agentId === room.agentId && own;
    const larger = offered ? room.windows.filter(item => item.id === room.window || !(limit >= item.tokens)) : [];
    const busy = room?.busy || room?.making;
    const who = escape(agent);
    return `<div class="meter-line"><details class="context-meter" data-key="context-meter"${share >= 80 ? ' data-full="true"' : ''}><summary title="${full ? `${who}: ${full}` : `Show the agents of this objective`}"><strong>${who}</strong>${share === undefined ? '' : `<progress class="meter-bar" max="100" value="${share}" aria-label="Context in use"></progress>`}<span${room?.making ? ' role="status"' : ''}>${escape(words)}</span>${window.moesisIcons.svg('chevron', 12)}</summary>
      <div class="meter-more">${full ? `<p>${who} has ${full}.${offered && room.can ? ' When it is full, the agent makes room by itself and goes on, unless its own settings say otherwise.' : ''}</p>` : ''}
      ${larger.map(item => `<p>${item.id === room.window ? `${escape(item.label)} is in use for this conversation.` : `<button type="button" class="link" data-action="room" data-choice="window.${escape(item.id)}"${busy ? ' disabled' : ''}>Use ${escape(item.label)} with ${number(item.tokens)} tokens</button> Same conversation. It can cost more.`}</p>`).join('')}
      ${agents.map(item => agentUsage(item, item.id === room?.agentId)).join('')}
      <p>Each agent reports its own figures, for this objective, when an answer ends.${state?.made ? ' The tokens for making room are not included.' : ''}</p></div></details>
      ${offered && room.can && !state.made && !room.making ? `<button type="button" class="link make-room" data-action="room" data-choice="compact"${busy ? ' disabled' : ''} title="${busy ? `${who} is still at work.` : `${who} shortens its memory of this conversation and goes on here. It uses some of your tokens with ${who}.`}">${window.moesisIcons.svg('raise', 14)}Make room</button>` : ''}</div>`;
  }

  const duration = milliseconds => {
    const seconds = Math.max(0, Math.round(milliseconds / 1000));
    return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min${seconds % 60 ? ` ${seconds % 60} s` : ''}`;
  };

  /** Keep adjacent operations together, in the order they were first reported. Never guess a step's position. */
  function updates(steps, text, dialogue = []) {
    const questions = count => dialogue.filter(pair => pair.afterStep === count).map(pair =>
      `<blockquote class="question-pair"><strong>Question</strong><p>${escape(pair.text)}</p><strong>You</strong><p>${escape(pair.answer)}</p></blockquote>`).join('');
    const groups = [];
    let cursor = 0;
    for (const step of steps) {
      const at = step.answerOffset;
      if (!Number.isSafeInteger(at) || at < cursor || at > text.length)
        return { history: steps.length ? [stepGroup('', steps)] : [], tail: text };
      if (!groups.length || at !== cursor)
        groups.push({ before: text.slice(cursor, at), rows: [] });
      groups.at(-1).rows.push(step);
      cursor = at;
    }
    let count = 0;
    const history = groups.map((group, index) => {
      const first = count;
      count += group.rows.length;
      return stepGroup(group.before, group.rows, index > 0, index) + group.rows.map((_, i) => questions(first + i + 1)).join('');
    });
    if (questions(0))
      history.unshift(questions(0));
    return { history, tail: text.slice(cursor) };
  }

  // A quiet rule separates one phase from the next. It carries no words: the text and the tools speak for themselves.
  const continuation = '<div class="turn-divider" aria-hidden="true"></div>';

  function stepGroup(before, rows, continued = false, index = 0) {
    const key = rows[0].operation ?? index;
    return `<div class="turn-update" data-k="phase-${escape(key)}">${before.trim() ? (continued ? continuation : '') + prose(before) : ''}<ul class="steps" data-k="tools">${rows.map(stepRow).join('')}</ul></div>`;
  }

  /** Older single-line transcripts lost their boundaries. Only suggest paragraph breaks when the phase count agrees.
   * The stored answer, copy action and tool order never depend on this approximation. */
  function readableText({ activity, answer, steps }) {
    const text = answer?.text ?? '';
    if (!text || text.includes('\n') || !steps.length || steps.some(step => step.answerOffset !== undefined) || activity?.truncated)
      return text;
    const count = activity?.phases?.filter(item => item.phase === 'streaming').length;
    if (!(count > 1))
      return text;
    let breaks = 0;
    const spaced = text.replace(/`[^`]*`|https?:\/\/\S+|[a-z][.!?](?=[A-Z](?:[a-z]+\b|[ ’']))/g, match => {
      if (match.length !== 2)
        return match;
      breaks++;
      return match + '\n\n';
    });
    return breaks === count - 1 ? spaced : text;
  }

  // ---------- What Alphanso does beside the agent ----------
  /** The work so far in figures, counted from what the agent reported. */
  function workText(work) {
    if (!work)
      return '';
    const { commands, edited, read, readAgain, searches, tools: used, toolsCompleted } = work;
    return [
      read && `${plural(read, 'file')} read${readAgain ? `, ${number(readAgain)} more than once` : ''}`, searches && `${plural(searches, 'search').replace(/searchs$/, 'searches')}`, commands && plural(commands, 'command'),
      edited && `${plural(edited, 'file')} reported edited`, used && `project tools requested ${number(used)} · completed ${number(toolsCompleted)}`
    ].filter(Boolean).join(' · ');
  }

  /** Whether the agent used what Alphanso pointed at. It is a count of files, and no claim about what it saved. */
  function useLine(use, agent) {
    if (!use?.pointed || !use.opened && !use.others)
      return '';
    return `<p class="work-line" role="note"><strong>Alphanso</strong> pointed at ${plural(use.pointed, 'file')}. ${escape(agent || 'The agent')} visited ${use.opened === use.pointed ? use.pointed === 1 ? 'it' : 'all of them' : use.opened ? `${number(use.opened)} of them` : 'none of them'}${use.others ? `${use.opened ? ' and' : ', but'} ${plural(use.others, 'other file')}` : use.opened ? ' and no other file' : ''}.</p>`;
  }

  /** Delivery is independent of project tools. Older references do not attest to a wire request. */
  function receipt({ activity, agent, answer, delivery, work }) {
    const labels = {
      acknowledged: 'The provider accepted a request with Alphanso context. Whether it used that evidence is unknown.',
      attached: 'Alphanso context is attached. Dispatch is pending.',
      delegated: 'This plan step cannot inherit context. Send a direct message to share it.',
      dispatched: delivery?.responded || answer ? `${agent || 'The agent'} responded. Context was sent. Its use is unknown.` : 'Moesis dispatched the attached context. Receipt is unconfirmed.',
      empty: 'No relevant saved evidence was found. Name a file or refresh the project.',
      error: 'Alphanso could not prepare context. Refresh the project before retrying.',
      failed: 'Context was not dispatched. Check access and sharing before retrying.',
      local: 'Local only. Choose an agent to share context.',
      off: `Automatic project context is Off. No brief was attached. ${agent || 'The agent'} can still request permitted project tools.`,
      omitted: 'Context was omitted for this message. Check sharing before sending again.',
      preparing: 'Alphanso is preparing local evidence.',
      prepared: 'Alphanso prepared local evidence. Dispatch is pending.',
      reused: 'The same conversation retained this context. No duplicate block was added.',
      unavailable: 'The index was unavailable. Refresh the saved project and try again.',
      unknown: delivery?.responded ? 'A response arrived. Use of the attached context is unconfirmed.' : 'Delivery is unknown. Check the conversation before retrying.'
    };
    const text = labels[delivery?.state] ?? 'Context delivery was not recorded.';
    const counts = [
      activity?.exchanges !== undefined && plural(activity.exchanges, 'exchange'),
      activity?.attempts !== undefined && plural(activity.attempts, 'HTTP attempt'),
      activity?.offered && 'Project tools offered ' + activity.offered.length,
      activity?.offered && !work?.tools && 'requested 0 · completed 0',
      activity?.truncated && 'Earlier activity omitted'
    ].filter(Boolean);
    return '<p class="muted">' + escape(text) + '</p>' + (counts.length ? '<p class="muted">' + escape(counts.join(' · ')) + '</p>' : '');
  }

  /** What Alphanso read in the message and in the project before the agent started. Nothing of it came from a model. */
  function guideView(live) {
    const { brief, guide, work } = live;
    if (!guide)
      return receipt(live);
    const { changed, checks, earlier, look, partial, reading, slow } = guide;
    const files = list => list.map(item => typeof item === 'string' ? source(item) : `${source(item.path)}${item.reason ? ' (' + escape(item.reason) + ')' : ''}${item.at.length ? ` <span class="muted">${item.at.map(name => escape(name.split('@')[0])).join(', ')}</span>` : ''}`).join(', ');
    const rows = [
      ['Asked before', earlier.length && `<ol>${earlier.map(item => `<li>${escape(item.length > 160 ? `${item.slice(0, 159)}…` : item)}</li>`).join('')}</ol>`],
      ['Changed', changed.length && `${files(changed.slice(0, 5))}${changed.length > 5 ? ` and ${number(changed.length - 5)} more since the last commit` : ' since the last commit'}`],
      ['Look first', look.length && files(look)],
      ['Small checks', checks.length && checks.map(({ covers, display, usualMs }) => `<code>${escape(display)}</code>${covers === 'project' ? ' for the whole project' : ''}${usualMs === undefined ? '' : `, ${duration(usualMs)} last time`}`).join('<br>')],
      ['Slow here', slow.length && slow.map(({ ms, title }) => `<code>${escape(title)}</code>, ${duration(ms)}`).join('<br>')]
    ].filter(([, value]) => value);
    const counted = workText(work);
    const ahead = [look.length && `${plural(look.length, 'likely file')} with ${look.length === 1 ? 'its' : 'their'} lines`, changed.length && plural(changed.length, 'changed file'), checks.length && plural(checks.length, 'small check')].filter(Boolean).join(', ');
    return `<details class="alphanso" data-key="guide"><summary><strong>Alphanso looked first</strong>${ahead ? `: ${ahead}` : ''}</summary>
      <p>It reads your message as: ${escape(reading)}.</p>
      <dl>${rows.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>
      ${partial ? '<p class="muted">Part of the project could not be read.</p>' : ''}
      ${receipt(live)}
      ${brief ? `<details data-key="brief"><summary>Prepared context</summary><div class="code-block" data-part>${copyPart('Copy this text')}<pre class="step-output" tabindex="0"><code data-copied>${escape(brief)}</code></pre></div></details>` : ''}</details>
      ${counted ? `<p class="work-line" role="note">So far: ${escape(counted)}</p>` : ''}${useLine(live.use, live.agent)}`;
  }

  // An earlier version named it the project brief.
  const contextNames = ['Alphanso context', 'Project brief'];
  // Files added to one message are recorded by their number. They are no place in the project, so they are no link.
  const along = (names, link) => names.map(name => name === 'Handoff' ? 'the handoff of the work so far' : contextNames.includes(name) ? 'the context from Alphanso' : /^\d+ added files?(?: · |$)/.test(name) ? escape(name) : link(name)).join(', ');

  const planList = plan => plan.length ? `<ol class="agent-plan" aria-label="Plan of the agent">${plan.map(step => `<li class="${escape(step.state)}">${escape(step.text)}</li>`).join('')}</ol>` : '';

  // ---------- A finished message ----------
  const outcomes = { completed: 'Completed', failed: 'Failed', limit: 'Reached a limit', 'not-sent': 'Not sent', refused: 'Declined', 'sign-in': 'Sign in needed', stopped: 'Cancelled', unknown: 'Delivery uncertain' };

  function changedList({ agent, changed, steps, partial }) {
    const edits = steps.filter(step => ['edit', 'delete'].includes(step.kind) && step.state === 'completed');
    if (!changed?.length && edits.length)
      return `<p class="muted">${escape(agent)} reported ${plural(edits.length, 'edit operation')}. ${changed ? 'Moesis observed no difference in the monitored files.' : 'Saved changes could not be compared.'}${partial ? ' Coverage was partial.' : ''}</p>`;
    if (!changed?.length)
      return '';
    const state = item => item.matchesSaved === false ? 'changed again' : item.before === undefined ? 'new' : item.after === undefined ? 'deleted' : 'changed';
    const matched = changed.filter(item => item.matchesSaved === true).length;
    const confirmation = matched ? ` · ${matched} still match${matched === 1 ? 'es' : ''} the saved version` : '';
    const others = changed.filter(item => !item.reported).length;
    return `<details class="run-files" data-key="files"${changed.length <= 6 ? ' open' : ''}><summary>${plural(changed.length, 'changed file')} observed${confirmation}${partial ? ' · partial coverage' : ''}</summary><ul>${changed.slice(0, 200).map(item =>
      `<li>${item.after === undefined ? `<code>${escape(item.path)}</code>` : source(item.path)}<span class="muted">${state(item)}${item.reported ? '' : ', not named by ' + escape(agent)}</span></li>`).join('')}</ul>
      ${others ? '<p class="muted">A different file also changed during this turn. Someone else may have saved it.</p>' : ''}</details>`;
  }

  /** What Alphanso could compare in the answer. Its notes can go back to the agent as a message that the developer sends. */
  function reviewed({ agent, id, review }) {
    if (!review || !review.total && !review.notes.length)
      return '';
    return `<details class="run-review"${review.notes.length ? ' open' : ''}><summary>Alphanso${review.total ? ' · ' + review.matched + ' of ' + plural(review.total, 'line reference') + ' in range' : ' · Review notes'}</summary><p>Checked against indexed text only. This does not verify the claims.</p>
      ${review.notes.length ? `<ul class="turn-notes">${review.notes.map(item => `<li>${escape(item.text)}</li>`).join('')}</ul>${button(`Ask ${agent || 'the agent'} to review this`, 'correct', { data: { id } })}` : ''}</details>`;
  }

  // Only host-recorded numbers and static labels are shown here. Never render a serialized request.
  function contextReceipt(run, evidence = false) {
    const entries = run.usage?.contextRequests;
    if (!Array.isArray(entries) || !entries.length)
      return run.agentManaged ? `<details class="run-review"><summary>Context</summary><p>${escape(run.agent)} manages its own requests. Moesis cannot verify the full body, cache use or charges.</p></details>` : '';
    const measured = value => Number.isSafeInteger(value) && value >= 0;
    const amount = value => measured(value) ? number(value) : 'unknown';
    const rows = entries.map((item, index) => {
      const state = { responded: 'Response received', unknown: 'Delivery unknown', 'not sent': 'Not sent', refused: 'Request refused' }[item.state] || 'Delivery unknown';
      const reason = item.excluded || item.duplicates ? [
        item.duplicates && plural(item.duplicates, 'duplicate project block'),
        item.excluded && plural(item.excluded, 'reviewed range') + ' omitted',
        item.reason === 'estimated lower input cost' ? 'lower estimated input cost' : 'smaller body'
      ].filter(Boolean).join(' · ') : item.reason;
      const usage = [['Input', item.inputTokens], ['Cache read', item.cachedTokens], ['Cache write', item.cacheWriteTokens], ['Output', item.outputTokens]]
        .filter(([, value]) => measured(value)).map(([label, value]) => label + ' ' + amount(value)).join(' · ');
      return `<p><strong>${index + 1} · ${state}</strong><br>Original ${amount(item.originalBytes)} B · Prepared ${amount(item.bodyBytes)} B<br>${escape(reason)}${usage ? '<br>Reported tokens · ' + usage : ''}${item.usageConflict ? '<br>Inconsistent cache counts' : ''}</p>`;
    });
    return `<details class="run-review context-receipt" data-key="context-${escape(run.id)}"><summary>Context</summary>${evidence ? '<strong>' + escape(run.agent) + ' · Latest message</strong>' : ''}${rows.join('')}<p class="muted">Only responses confirm delivery. Missing usage is unknown. A smaller request does not establish cost savings.</p>${button('Context in requests', 'palette', { data: { id: 'contextGuide' } })}</details>`;
  }

  function runView(run, savedAnswers, forgetting) {
    const ended = outcomes[run.outcome];
    const usage = usageText(run.usage);
    const readable = readableText(run);
    const { history, tail } = updates(run.steps, readable, run.dialogue);
    return `${switchMark(run.change)}<section class="run" data-k="run-${escape(run.id)}" data-run="${escape(run.id)}" aria-label="Answer of ${escape(run.agent)}">
      <div class="run-head"><strong>${escape(run.agent)}</strong><span class="muted">${[modelName(run.model), time(run.finishedUtc), run.elapsedMs === undefined ? '' : duration(run.elapsedMs)].filter(Boolean).map(escape).join(' · ')}</span>${ended ? `<span class="status ${run.outcome === 'completed' ? 'passed' : ['failed', 'refused'].includes(run.outcome) ? 'failed' : 'stale'}">${ended}</span>` : ''}</div>
      ${receipt(run)}
      ${run.activity?.summary ? `<div data-k="summary"><strong>${escape(run.activity.summary.source)} · Summary</strong>${prose(run.activity.summary.text)}</div>` : ''}
      ${readable !== (run.answer?.text ?? '') ? '<p class="muted">Paragraph breaks estimated from the recorded phases. Copy preserves the original.</p>' : ''}
      ${run.references?.length ? `<p class="muted">Attachments recorded · ${along(run.references, source)}</p>` : ''}
      ${run.steps.length ? `<p class="muted">${plural(run.steps.length, 'step')}${workText(run.work) ? ' · ' + escape(workText(run.work)) : ''}</p>` : ''}${history.join('')}${useLine(run.use, run.agent)}
      ${history.length && tail.trim() ? continuation : ''}
      ${run.answer ? answerText({ ...run.answer, text: tail }, savedAnswers, run) : run.outcome === 'completed' ? '<p class="muted">No answer text is saved here.</p>' : ''}
      ${forgetting === run.id ? `<div class="approval" role="group" aria-label="Delete this answer"><span>Delete the text of this answer from this computer? What changed and how it ended stays on record. The agent keeps its own history.</span><div class="actions">${act('Delete the text', 'forget', run.id, { primary: true })}${button('Keep it', 'forget-cancel')}</div></div>` : ''}
      ${run.answer?.cut ? '<p class="muted">The end of this answer is not kept here. Open the agent itself to read it.</p>' : ''}
      ${run.summary ? `<div role="status"><strong>Moesis · Partial result</strong><p>${escape(run.summary)}</p></div>` : ''}
      ${!run.summary && run.advice ? `<p role="status">${escape(run.advice)}</p>` : ''}${!run.summary && run.detail ? `<div data-part class="code-block"><p class="run-detail" data-copied>${escape(run.detail)}</p>${copyPart('Copy this')}</div>` : ''}
      ${run.outcome === 'refused' && /key|credential/i.test(run.detail ?? '') ? button('Check provider credentials', 'palette', { data: { id: 'providers' } }) : ''}
      ${changedList(run)}${reviewed(run)}${contextReceipt(run)}${usage ? `<p class="run-usage muted">${escape(usage)}</p>` : ''}</section>`;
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
  function releaseView(release) {
    const sources = release.facts.filter(item => item.origin).map(item => {
      const label = [item.source, item.kind, item.environment, item.version, item.observedUtc].filter(Boolean).join(' · ');
      return `<li>${escape(label)} ${source(item.origin.path, item.origin.line)}</li>`;
    });
    return `<section class="run release-result" role="status"><strong>Alphanso · Local findings</strong>
      <p>${escape(release.comparison)}</p>
      <p><strong>Next</strong> ${escape(release.next)}</p>
      ${release.siteMissing ? '<button type="button" class="link" data-action="addWebsite">Add website folder to workspace…</button> <span class="muted">Open the website project to check its source.</span>' : ''}
      ${sources.length ? `<ul class="plain">${sources.join('')}</ul>` : ''}
      <small class="muted">Saved files and recordings cannot confirm a live deployment.</small></section>`;
  }

  function evidenceView(insight) {
    if (!insight?.sources.length)
      return '';
    const links = insight.sources.map(item => `<li>${source(item.path, item.line)} · ${escape(item.reason)}</li>`);
    return `<details class="alphanso"><summary><strong>Alphanso</strong> · ${escape(insight.local || insight.sources[0].reason + ' in ' + insight.sources[0].path)}</summary><p>${escape(insight.scope)} · Source matches only</p><ul>${links.join('')}</ul></details>`;
  }

  function messages({ forgetting, live, messages: all, result, savedAnswers, to }) {
    return all.map((message, position) => {
      const last = position === all.length - 1;
      const under = live?.investigation === message.id;
      const unsent = last && !under && !message.runs.length;
      return `<section class="message" data-k="message-${escape(message.id)}" data-message="${escape(message.id)}"><div class="asked" data-part><div class="run-head"><strong>You</strong><time class="muted" datetime="${escape(message.observedUtc)}">${escape(time(message.observedUtc))}</time></div><p data-copied>${escape(message.question)}</p>${copyPart('Copy this message')}</div>
        ${message.release ? releaseView(message.release) : evidenceView(message.insight)}${message.earlier.map(earlierRequest).join('')}${message.runs.map(run => runView(run, savedAnswers, forgetting)).join('')}
        ${unsent ? `<div class="run"><p class="muted">No agent received this message.</p><div class="actions">${act(to ? `Send it to ${to}` : 'Send it', 'again', message.id, { disabled: !to })}</div></div>` : ''}
        ${last && !under && !message.release && result ? `<div class="told">${result}</div>` : ''}</section>`;
    }).join('');
  }

  // ---------- A message on its way ----------
  // What stands around the live part: who answers next, and who holds the context.
  liveView.next = change => switchMark(change, true);
  liveView.meter = meter;
  liveView.stopMark = svg('stop');

  const noteActions = { agent: ['Choose who answers', 'choose'], agents: ['Open Coding agents', 'palette'], providers: ['Open Providers', 'palette'], storage: ['Open Storage', 'palette'], terminal: ['Open the agent in a terminal', 'agent-terminal'] };
  const stopped = live => live.state === 'blocked' || live.state === 'local';

  /** One line that says what happens now, from what the agent reported. */
  function nowText(live) {
    const agent = live.agent ?? 'your agent';
    return live.now ?? (live.state === 'asking' ? 'Moesis is waiting for your decision' : agent + ' is working');
  }

  function liveView(live, { answer = '', dismissed } = {}) {
    const { open, text } = live.note ?? {};
    const [label, action] = noteActions[open] ?? [];
    const { history, tail } = updates(live.steps, live.answer ?? '', live.dialogue);
    const phase = live.activity?.phases?.at(-1);
    const since = Date.parse(live.began) + phase?.ms;
    const clock = live.health ? `<span>This phase <time data-elapsed="${Math.max(0, live.health.elapsedMs - (phase?.ms ?? 0))}">${duration(Math.max(0, live.health.elapsedMs - (phase?.ms ?? 0)))}</time></span>` : Number.isFinite(since) ? `<span>This phase <time data-began="${new Date(since).toISOString()}"></time></span>` : '';
    const health = live.health;
    // A notice that was put away stays away until what it says changes.
    const adviceKey = health?.advice ? (health.advice.operation ?? '') + ' ' + health.advice.text.replace(/\d+/g, '#') : '';
    const advisory = adviceKey && dismissed !== adviceKey ? health.advice : undefined;
    const working = live.steps.findLast?.(item => item.state === 'running' || item.state === 'pending')?.operation ?? live.steps.at(-1)?.operation;
    const stop = live.unsupportedStop ? '<span class="muted">Stop in the original session.</span>' : live.stoppable ? `<button type="button" class="secondary stop-run" data-action="question" data-step="stop" data-ticket="${escape(live.stopTicket ?? live.ticket)}" aria-label="Stop ${escape(live.agent || 'current')} run" title="${live.inputWindow === 'direct' ? 'Stop local reception. Remote cancellation and charges may continue.' : 'Stop this run in its own agent session.'}">${svg('stop')}Stop</button>` : '';
    const agent = live.agent ? `<strong>${escape(live.agent)}</strong>` : '';
    const context = live.usage?.contextTokens !== undefined && live.usage.contextLimit ? `<span class="muted">${Math.round(live.usage.contextTokens / live.usage.contextLimit * 100)}% of its context in use</span>` : '';
    return `${switchMark(live.change)}<section class="run live" data-k="run-${escape(live.recordId ?? live.investigation)}" data-state="${escape(live.state)}" aria-label="Message on its way" aria-busy="${!stopped(live)}">
      ${agent || context ? `<div class="run-head">${agent}${context}</div>` : ''}
      ${live.references.length && !stopped(live) ? `<p class="muted">Attached · ${along(live.references, escape)}</p>` : ''}
      ${guideView(live)}
      ${live.notices.map(item => `<p class="muted">${escape(item)}</p>`).join('')}${planList(live.plan)}
      ${health?.summary ? `<div data-k="summary"><strong>${escape(health.summary.source)} · Summary</strong>${prose(health.summary.text)}</div>` : ''}
      ${history.join('')}
      ${history.length && tail.trim() ? continuation : ''}
      ${live.answer ? `<article class="answer-body" data-part>${tail.trim() ? prose(tail) : ''}<div class="answer-tools"><div>${tool('copy', 'Copy what is written so far', 'copy-part', ' data-live="true"')}</div></div></article>` : ''}
      ${stopped(live) ? `<p role="status">${escape(live.state === 'local' ? text ?? 'Local only is chosen, so no agent received this message. This is what Alphanso found on this computer.' : text ?? 'The message did not arrive.')}</p>
        ${live.state === 'local' ? answer : ''}<div class="actions">${live.state === 'local' ? button('Choose who answers', 'choose', { primary: true }) : ''}${label ? button(label, action, { primary: true, data: action === 'palette' ? { id: open } : {} }) : ''}${act(live.state === 'local' ? 'Send it to the chosen agent' : 'Send it again', 'again', live.ticket)}</div>`
        : `<div class="now" data-k="now"><span class="now-mark" aria-hidden="true"></span><div class="now-status" data-action="run-top" title="Go to the start of this run"><span class="now-text">${escape(nowText(live))}</span>
          ${advisory ? `<div class="run-advice" data-k="advice"><span><strong>Alphanso</strong> · ${escape(advisory.text)}</span> ${advisory.operation ? button('Review earlier result', 'prior-result', { data: { id: advisory.operation } }) + button('Dismiss', 'dismiss-advice', { data: { id: adviceKey } }) : working ? button('Review activity', 'prior-result', { data: { id: working } }) : ''}</div>` : ''}
          ${health?.unconfirmed ? `<div class="run-advice" data-k="unconfirmed"><span><strong>Alphanso</strong> · It may still be running. Check the agent itself before you send anything again.</span> ${button('Open the agent in a terminal', 'agent-terminal')}</div>` : ''}
          <div class="now-clocks muted">${clock}<span>Total ${live.health ? `<time data-elapsed="${live.health.elapsedMs}">${duration(live.health.elapsedMs)}</time>` : `<time data-began="${escape(live.began)}"></time>`}</span>${live.steps.length ? `<span>${plural(live.steps.length, 'step')}</span>` : ''}</div></div>${stop}</div>`}</section>`;
  }

  // ---------- What the agent asks ----------
  /** The agent's own question with its own choices. Drawn once for each ticket, so what is typed here stays. */
  function request(live) {
    const asked = live?.state === 'asking' ? live.request : undefined;
    if (!asked)
      return '';
    if (asked.kind === 'question' && (!asked.questions?.length || asked.questions.some(item => !item.text && !item.title)))
      return `<section class="request" data-ticket="${escape(live.ticket)}">The question is incomplete. Review it in the original session.${button('Cancel', 'reply')}</section>`;
    const choice = item => `<button type="button" class="${item.effect === 'allow' ? 'primary' : 'secondary'}" data-action="reply" data-choice="${escape(item.id)}">${escape(item.label)}</button>${item.note ? `<p class="muted choice-note">${escape(item.note)}</p>` : ''}`;
    const answerOnly = asked.questions.length && !asked.choices.length;
    const answers = asked.questions.map((item, at) => `<fieldset data-question="${escape(item.id)}"><legend>${item.title && item.text && item.title !== item.text ? `<span class="question-topic muted">${escape(item.title)}</span>` : ''}${escape(item.text || item.title)}</legend>
      ${item.multiple ? '<span class="muted">Select one or more options or write your own answer.</span>' : ''}
      ${item.options.map((option, position) => `<label class="reply-option"><input type="${item.multiple ? 'checkbox' : 'radio'}" name="reply-${at}" value="${escape(option.label)}"><span>${escape(option.label)}${option.detail ? `<span class="muted">${escape(option.detail)}</span>` : ''}</span></label>`).join('')}
      ${item.free || !item.options.length ? `<input type="${item.secret ? 'password' : 'text'}" class="reply-text" maxlength="4000" autocomplete="off" aria-label="${escape(item.options.length ? 'Another answer' : item.title || item.text)}" placeholder="${item.options.length ? 'Another answer' : 'Your answer'}">` : ''}</fieldset>`).join('');
    return `<section class="request" role="group" aria-label="${escape(live.agent ?? 'Your agent')} asks" data-ticket="${escape(live.ticket)}" tabindex="-1">
      <div class="run-head"><strong>${escape(live.agent ?? 'Your agent')} asks</strong>${answerOnly ? '<span data-position></span><button type="button" class="link" data-action="focus-question">Focus</button>' : ''}</div>${answerOnly ? '' : `<p>${escape(asked.title)}</p>`}
      ${asked.detail ? `<pre tabindex="0" aria-label="Details">${escape(asked.detail)}</pre>` : ''}${asked.paths.length ? `<p class="muted">${asked.paths.slice(0, 12).map(pathLink).join(', ')}${asked.paths.length > 12 ? ` and ${asked.paths.length - 12} more` : ''}</p>` : ''}${answerOnly ? `<div class="question-fields">${answers}</div>` : answers}
      <div class="actions">${answerOnly && asked.questions.length > 1 ? button('Back', 'prev-question') + button('Next', 'next-question') : ''}${asked.choices.map(choice).join('')}${answerOnly ? `<button type="button" class="primary" data-action="reply" data-answers="true" disabled>Answer ${escape(live.agent ?? '')}</button>` : ''}${asked.choices.some(item => item.effect === 'deny') ? '' : '<button type="button" class="link" data-action="reply">Cancel</button>'}</div></section>`;
  }

  /** Saved answers of this objective that the conversation does not show already. */
  function saved({ savedAnswers, turn }) {
    const shown = new Set((turn?.messages ?? []).flatMap(message => message.runs).map(run => run.answer?.id));
    const others = savedAnswers.filter(item => !shown.has(item.id));
    return others.length ? `<details class="section" data-key="saved" open><summary>Saved answers (${others.length})</summary>${others.map(item =>
      `<section class="operator"><div class="head"><strong>${escape(item.profile)}</strong><span class="muted">${[modelName(item.model), time(item.observedUtc)].filter(Boolean).map(escape).join(' &middot; ')}</span></div>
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

  return { answer: answerText, button, contextReceipt, copied, duration, handoff, live: liveView, messages, nowText, request, saved, toolbar, work: workText };
};

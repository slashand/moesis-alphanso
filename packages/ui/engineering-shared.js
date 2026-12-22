// Shared work and verification machines for the engineering page. The page supplies its own drawing tools as `kit`.
window.moesisShared = kit => {
  'use strict';
  const { badge, button, card, choice, clear, code, draft, draw, duration, empty, field, h, more, note, plural, post, primary, removal, table, value, when } = kit;
  const mark = (text, tone = 'plain') => h('span', { class: `badge ${tone}` }, text);
  const short = commit => code(String(commit).slice(0, 10));
  const kinds = { architecture: 'Architecture', decision: 'Decision', evidence: 'Result', objective: 'Objective', plan: 'Plan', report: 'Pull request' };
  const states = { done: ['Done', 'good'], superseded: ['Replaced', 'warn'], withdrawn: ['Withdrawn', 'warn'] };
  const checkbox = (label, checked, change, options = {}) => h('label', { class: 'check' }, h('input', { type: 'checkbox', id: options.id, checked, disabled: options.disabled, onchange: event => change(event.target.checked) }), label);
  const site = (id, label, page, fields = {}) => button(id, label, () => post('sharedSite', { page, ...fields }), { class: 'link' });
  let view;

  /** A longer text that keeps its content through redraws. */
  function area(id, label, options = {}) {
    const input = h('textarea', { id, rows: options.rows ?? 3, maxlength: options.limit ?? 4000, placeholder: options.placeholder });
    input.value = draft[id] ?? '';
    input.addEventListener('input', () => {
      draft[id] = input.value;
    });
    return h('label', { class: 'field full' }, h('span', {}, label), input);
  }

  // ---------- What a record holds ----------
  // Their order here is the order in which a record shows them.
  const parts = {
    statement: 'Decision', reason: 'Reason', scope: 'Applies to', objective: 'Objective', goal: 'Goal', number: 'Pull request', base: 'Compared with', check: 'Check', outcome: 'Outcome', commit: 'Source', summary: 'Summary',
    decisions: 'Decisions', pending: 'Still open', evidence: 'Evidence', checks: 'Checks', gaps: 'Not verified', modules: 'Modules', edges: 'Dependencies between modules', externals: 'Dependencies on other projects',
    at: 'Observed', milliseconds: 'Duration', environment: 'Environment', detail: 'Detail'
  };
  const order = Object.keys(parts);
  const rank = name => order.includes(name) ? order.indexOf(name) : order.length;
  const teamName = id => view.workspace?.teams?.find(item => item.id === id)?.name ?? 'another team';
  const projectName = id => view.workspace?.projects?.find(item => item.id === id)?.name ?? 'another project';

  function lines(name, content) {
    if (content === null || content === undefined || content === '' || name === 'withheld' && !content)
      return [];
    if (name === 'withheld')
      return ['Part of this baseline belongs to projects you cannot open.'];
    if (name === 'at')
      return [when(content)];
    if (name === 'milliseconds')
      return [duration(content)];
    if (name === 'commit')
      return [String(content).length === 40 ? `Commit ${content}` : `Files with the digest ${content}. They were not a committed revision.`];
    if (!Array.isArray(content))
      return [String(content)];
    return content.map(item => typeof item === 'string' ? item : name === 'edges' ? `${item[0]} uses ${item[1]}` : name === 'externals' ? `${item.from} uses ${item.to} in ${projectName(item.project)}`
      : name === 'modules' ? `${item.name} · ${plural(item.files, 'file')}${item.team ? ` · ${teamName(item.team)}` : ''}` : `${item.check}: ${item.outcome}${item.commit ? ` on ${item.commit.slice(0, 10)}` : ''} · ${when(item.at)}`);
  }

  /** Every field of a record. One this version does not know comes last, under its own name. The same drawing serves a preview and a record someone shared. */
  function contents(key, body) {
    return h('dl', { class: 'contents' }, Object.entries(body).sort(([left], [right]) => rank(left) - rank(right)).flatMap(([name, content]) => {
      const shown = lines(name, content);
      if (!shown.length)
        return [];
      const list = items => items.length === 1 && !Array.isArray(content) ? h('p', { class: 'text' }, items[0]) : h('ul', { class: 'plain' }, items.map(item => h('li', {}, item)));
      return [h('dt', {}, name === 'withheld' ? 'Withheld' : parts[name] ?? name), h('dd', {}, list(shown.slice(0, 12)), shown.length > 12 && more(`${key}-${name}`, `${shown.length - 12} more`, () => list(shown.slice(12))))];
    }));
  }

  // ---------- Sharing ----------
  const offers = {
    objective: ['workspace.shared', 'An objective'], result: ['evidence.shared', 'A check result'], decision: ['memory.shared', 'A decision'], architecture: ['architecture.team', 'The architecture of this commit'], report: ['pr.automated', 'A pull request report']
  };
  const has = (...features) => features.some(feature => view.workspace.features.includes(feature));

  function readers() {
    const chosen = draft.readers ??= { who: '', teams: [], members: [] };
    const toggle = (list, id) => on => {
      chosen[list] = on ? [...chosen[list], id] : chosen[list].filter(item => item !== id);
      draw(`reader-${id}`);
    };
    const others = view.workspace.members.filter(item => item.id !== view.workspace.me);
    return [choice('share-readers', 'Who can read it', [['', 'Choose…'], ['everyone', `Everyone in ${view.workspace.name}`], ['named', 'Only the people and teams I choose']], {
      value: chosen.who, run: who => {
        chosen.who = who;
        draw('share-readers');
      }
    }),
    chosen.who === 'named' && h('fieldset', { class: 'full' }, h('legend', {}, 'People and teams'), view.workspace.teams.map(item => checkbox(`${item.name} (team)`, chosen.teams.includes(item.id), toggle('teams', item.id), { id: `reader-${item.id}` })),
      others.map(item => checkbox(item.name, chosen.members.includes(item.id), toggle('members', item.id), { id: `reader-${item.id}` })), !others.length && !view.workspace.teams.length && note('Nobody else is in this workspace yet.'))];
  }

  function whatToShare(what) {
    const here = view.here;
    if (what === 'objective')
      return here.objectives.length ? choice('share-item', 'Objective', here.objectives.map(item => [item.id, `${item.title.slice(0, 90)}${item.shared ? ' · shared before' : ''}`]), { run: () => draw('share-item') }) : note('Start an objective first.');
    if (what === 'result') {
      const item = here.results.find(entry => entry.id === (draft['share-item'] ?? here.results[0]?.id)) ?? here.results[0];
      if (!item)
        return note('Run a check in an objective first.');
      const wanted = [...new Set((view.rules?.requirements ?? []).map(entry => entry.check))];
      const key = `share-name-${item.key}`;
      return [choice('share-item', 'Result', here.results.map(entry => [entry.id, `${entry.title}: ${entry.outcome}${entry.state === 'stale' ? ', out of date' : ''} · ${when(entry.at)}`]), { run: () => draw('share-item') }),
      field(key, 'Name of this check in the workspace', { limit: 120, value: here.checkNames[item.key] ?? wanted[0] ?? item.key.slice(0, 120) }), wanted.length > 0 && note('Rules here ask for: ', wanted.map((name, position) => [position ? ', ' : '', code(name)]), '. A result counts only under that exact name.')];
    }
    if (what === 'decision') {
      const current = view.records.filter(item => item.kind === 'decision' && (item.author?.id === view.workspace.me || view.workspace.manages));
      return here.decisions.length ? [choice('share-item', 'Decision', here.decisions.map(item => [item.id, item.title.slice(0, 90)]), { run: () => draw('share-item') }),
      current.length > 0 && choice('share-replaces', 'Replaces', [['', 'No earlier decision'], ...current.map(item => [item.id, item.title.slice(0, 90)])]), area('share-reason', 'Why (optional)', { rows: 2 }),
      checkbox('For every project of the workspace', Boolean(draft.wide), on => {
        draft.wide = on;
      }, { id: 'share-wide' })] : note('Save a decision in an objective first.');
    }
    if (what === 'architecture') {
      const owners = draft.owners ??= Object.fromEntries((view.architecture?.baseline?.modules ?? []).filter(item => item.team).map(item => [item.name, item.team.id]));
      return [!here.commit || here.dirty ? note('Commit your changes first. A shared baseline names one exact commit.') : h('p', { class: 'full' }, plural(here.modules.length, 'module'), ' at ', short(here.commit), '. Module names and the dependencies between them are shared, never file names.'),
      view.workspace.teams.length > 0 && h('div', { class: 'full' }, more('owners', 'Teams responsible for modules', () => h('div', { class: 'owners' }, here.modules.map((item, position) => choice(`owner-${position}`, item.name, [['', 'No team'], ...view.workspace.teams.map(team => [team.id, team.name])],
        {
          value: owners[item.name] ?? '', run: team => {
            if (team)
              owners[item.name] = team; else
              delete owners[item.name];
          }
        })))))];
    }
    return [!here.commit || here.dirty ? note('Commit your changes first. A report names one exact commit.') : undefined, field('share-base', 'Compare with', { value: view.base, placeholder: 'origin/main' }), field('share-number', 'Pull request number (optional)', { mode: 'numeric', limit: 9, placeholder: '128' }),
    note('Sharing it again for the same number updates one report. Results from continuous integration update it as well.')];
  }

  function preview() {
    const what = draft['share-what'];
    const chosen = draft.readers;
    const item = document.getElementById('share-item')?.value;
    const number = Number(value('share-number'));
    const name = [...document.querySelectorAll('input')].find(input => input.id.startsWith('share-name-'))?.value.trim();
    post('sharePreview', {
      what, everyone: chosen.who === 'everyone', teams: chosen.who === 'named' ? chosen.teams : [], members: chosen.who === 'named' ? chosen.members : [],
      ...(item ? { item } : {}), ...(what === 'result' && name ? { name } : {}), ...(what === 'architecture' ? { owners: draft.owners ?? {} } : {}),
      ...(what === 'decision' ? { wide: Boolean(draft.wide), reason: value('share-reason'), ...(value('share-replaces') ? { replaces: value('share-replaces') } : {}) } : {}),
      ...(what === 'report' ? { base: value('share-base'), ...(Number.isSafeInteger(number) && number > 0 ? { number } : {}) } : {})
    });
  }

  function sharing() {
    if (view.draft)
      return card('share', 'Review what will be shared', `${kinds[view.draft.kind]} for ${view.draft.workspace}. This is all of it.`, h('div', { class: 'preview' }, h('h3', {}, view.draft.title), contents('draft', view.draft.body)),
        h('p', {}, view.draft.again ? 'The people who can read the shared objective now will see this version.' : ['It will be readable by ', h('strong', {}, view.draft.readers), '.']),
        h('div', { class: 'actions' }, primary('share-confirm', view.draft.again ? 'Share this version' : 'Share', () => {
          post('shareConfirm', { draft: view.draft.id });
          clear('share-reason', 'share-number');
        }), button('share-cancel', 'Discard', () => post('shareCancel'))));
    const possible = Object.entries(offers).filter(([what, [feature]]) => has(feature) || what === 'decision' && has('memory.organization'));
    if (!possible.length)
      return undefined;
    const what = possible.some(([id]) => id === draft['share-what']) ? draft['share-what'] : possible[0][0];
    draft['share-what'] = what;
    return card('share', 'Share from this project', 'Choose one thing. You see exactly what would be sent before anyone else can.', h('div', { class: 'row' },
      choice('share-what', 'What', possible.map(([id, [, label]]) => [id, label]), {
        value: what, run: () => {
          clear('share-item');
          draw('share-what');
        }
      }), whatToShare(what), readers()),
      h('div', { class: 'actions' }, primary('share-preview', 'Preview', preview, { disabled: !draft.readers?.who })));
  }

  // ---------- Steps ----------
  const stepStates = { approved: ['Approved', 'good'], submitted: ['Waiting for approval', 'busy'], working: ['In progress', 'busy'] };
  function people(step) {
    return [['', 'Nobody yet'], ...view.workspace.members.filter(item => item.seated).map(item => [`member ${item.id}`, item.name]), ...(has('agents.crossTeam') ? view.workspace.teams.map(item => [`team ${item.id}`, `${item.name} (team)`]) : [])]
      .filter(([id]) => step || id !== '');
  }
  const holderOf = text => {
    const [kind, id] = (text ?? '').split(' ');
    return id ? { [kind]: id } : {};
  };

  function stepCard(step) {
    const act = (action, fields = {}) => () => post('stepAct', { step: step.id, revision: step.revision, action, ...fields });
    const mine = view.records.filter(item => item.author?.id === view.workspace.me && item.kind !== 'plan');
    const handed = draft[`hand-${step.id}`] ??= [];
    const [label, tone] = stepStates[step.status] ?? (step.ready ? ['Can start', 'good'] : ['Waits for an earlier step', 'warn']);
    const received = step.needs.flatMap(item => item.artifacts);
    const may = action => step.may.includes(action);
    return h('li', {}, h('header', {}, h('h3', {}, step.title), mark(label, tone)),
      h('p', { class: 'facts' }, step.plan?.title ?? 'From another team', ' · ', step.holder?.name ?? step.team?.name ?? 'Nobody yet', step.needs.some(item => item.status !== 'approved') && ` · waits for ${step.needs.filter(item => item.status !== 'approved').map(item => item.title ?? 'a step you cannot see').join(', ')}`),
      step.note && h('p', {}, step.note),
      received.length > 0 && h('p', {}, 'Handed over to you: ', received.map(item => button(`artifact-${step.id}-${item.id}`, item.title, () => post('sharedOpen', { record: item.id }), { class: 'link' }))),
      step.artifacts.length > 0 && h('p', {}, 'Handed in: ', step.artifacts.map(item => button(`artifact-${step.id}-${item.id}`, item.title, () => post('sharedOpen', { record: item.id }), { class: 'link' }))),
      may('submit') && more(`submit-${step.id}`, 'Hand in', () => h('div', { class: 'row' }, mine.length ? h('fieldset', { class: 'full' }, h('legend', {}, 'Records to hand over'), mine.slice(0, 20).map(item => checkbox(`${kinds[item.kind]}: ${item.title}`, handed.includes(item.id), on => {
        draft[`hand-${step.id}`] = on ? [...handed, item.id] : handed.filter(id => id !== item.id);
        draw(`hand-${step.id}-${item.id}`);
      }, { id: `hand-${step.id}-${item.id}` })))
        : note('Share a result or an objective first to hand it over.'), area(`note-${step.id}`, 'Note', { rows: 2, limit: 2000 }), primary(`submit-go-${step.id}`, 'Hand in', () => {
          post('stepAct', { step: step.id, revision: step.revision, action: 'submit', artifacts: draft[`hand-${step.id}`], note: value(`note-${step.id}`) });
          clear(`note-${step.id}`, `hand-${step.id}`);
        }))),
      may('return') && area(`return-${step.id}`, 'Note for a return', { rows: 2, limit: 2000 }),
      h('div', { class: 'actions' }, may('take') && step.ready && primary(`take-${step.id}`, 'Take this step', act('take')), step.status === 'working' && step.holder?.id === view.workspace.me && button(`start-${step.id}`, 'Start an objective for it', () => post('stepStart', { step: step.id })),
        may('approve') && primary(`approve-${step.id}`, 'Approve', act('approve')), may('return') && button(`return-go-${step.id}`, 'Return', () => {
          act('return', { note: value(`return-${step.id}`) })();
          clear(`return-${step.id}`);
        })),
      may('assign') && more(`assign-${step.id}`, 'Assign to someone else', () => h('div', { class: 'row' }, choice(`holder-${step.id}`, 'Person or team', people(true)), button(`assign-go-${step.id}`, 'Assign', () => post('stepAssign', { step: step.id, revision: step.revision, ...holderOf(document.getElementById(`holder-${step.id}`).value) })))));
  }

  function newPlan() {
    const plan = draft.plan2 ??= { key: crypto.randomUUID(), steps: [{ title: '', holder: '', after: false }], everyone: true };
    const share = () => {
      post('planShare', { key: plan.key, title: value('plan-title'), goal: value('plan-goal'), everyone: plan.everyone, steps: plan.steps.filter(item => item.title.trim()).map(item => ({ title: item.title.trim(), after: item.after, ...holderOf(item.holder) })) });
      draft.planSent = plan.key;
    };
    const row = (step, position) => {
      const title = h('input', { id: `plan-step-${position}`, type: 'text', maxlength: 300, placeholder: 'What this step delivers', autocomplete: 'off' });
      title.value = step.title;
      title.addEventListener('input', () => {
        step.title = title.value;
      });
      return h('div', { class: 'row step' }, h('label', { class: 'field wide' }, h('span', {}, `Step ${position + 1}`), title), choice(`plan-holder-${position}`, 'Given to', [['', 'Whoever takes it'], ...people(false)], {
        value: step.holder, run: holder => {
          step.holder = holder;
        }
      }),
        position > 0 && checkbox('Waits for the step before', step.after, on => {
          step.after = on;
        }, { id: `plan-after-${position}` }), plan.steps.length > 1 && button(`plan-drop-${position}`, 'Remove', () => {
          plan.steps.splice(position, 1);
          draw('plan-more');
        }, { class: 'quiet', label: `Remove step ${position + 1}` }));
    };
    return h('div', { class: 'stack' }, h('div', { class: 'row' }, field('plan-title', 'Title', { class: 'wide' }), area('plan-goal', 'Goal', { rows: 2 })), plan.steps.map(row),
      checkbox('Everyone in the workspace can follow this plan', plan.everyone, on => {
        plan.everyone = on;
      }, { id: 'plan-everyone' }),
      h('div', { class: 'actions' }, button('plan-more', 'Add a step', () => {
        if (plan.steps.length < 40)
          plan.steps.push({ title: '', holder: '', after: true });
        draw(`plan-step-${plan.steps.length - 1}`);
      }), primary('plan-share', 'Share the plan', share)));
  }

  function steps() {
    if (!view.steps)
      return undefined;
    if (draft.planSent && view.steps.length && !kit.failed()) {
      // The plan arrived, so its form starts empty again. After a refusal the form stays for another try.
      clear('plan2', 'planSent', 'plan-title', 'plan-goal');
    }
    const open = view.steps.filter(item => item.status !== 'approved'), finished = view.steps.filter(item => item.status === 'approved');
    return card('steps', 'Steps', 'Work moves from one person or team to the next by approval. Whoever handed a step in never approves it.',
      open.length ? h('ul', { class: 'boundaries' }, open.map(stepCard)) : empty('No step is open.'), finished.length > 0 && more('steps-finished', plural(finished.length, 'approved step'), () => h('ul', { class: 'boundaries' }, finished.map(stepCard))),
      view.linked && more('plan-new', 'Share a new plan', newPlan));
  }

  // ---------- Records ----------
  function reviews(record) {
    const own = record.author?.id === view.workspace.me || record.versions.some(item => item.author?.id === view.workspace.me);
    const send = supported => () => {
      post('sharedReview', { record: record.id, revision: record.revision, supported, note: value('review-note') });
      clear('review-note');
    };
    return [record.reviews.length > 0 && h('div', {}, h('h3', {}, 'Reviews'), h('ul', { class: 'plain' }, record.reviews.map(item => h('li', {}, h('strong', {}, item.by?.name ?? 'A former member'), ' ', !item.applies ? mark(`Read version ${item.revision}`, 'warn') : item.verdict === 'supported' ? mark('Supports it', 'good') : mark('Has concerns', 'bad'), item.note && h('p', { class: 'text' }, item.note))))),
    has('verification.peer') && !own && h('div', { class: 'stack' }, area('review-note', `Your review of version ${record.revision}`, { rows: 2, placeholder: 'What you checked yourself' }), h('div', { class: 'actions' }, primary('review-supported', 'Supports it', send(true)), button('review-concerns', 'Has concerns', send(false))))];
  }

  function opened(record) {
    const changeable = record.mayShare && record.kind !== 'plan';
    return card('opened', record.title, `${kinds[record.kind] ?? record.kind} · ${record.project?.name ?? 'Whole workspace'} · ${record.author?.name ?? 'Reported automatically'} · version ${record.revision} · ${when(record.updatedAt)}`,
      states[record.status] && h('p', {}, mark(...states[record.status])), contents('opened', record.body), reviews(record),
      h('div', { class: 'actions' }, record.kind === 'objective' && record.status === 'open' && view.linked && primary('opened-continue', 'Carry on here', () => post('sharedContinue', { record: record.id })),
        changeable && record.kind === 'objective' && record.status === 'open' && button('opened-done', 'Mark as done', () => post('sharedStatus', { record: record.id, status: 'done' })),
        changeable && record.status === 'done' && button('opened-open', 'Open again', () => post('sharedStatus', { record: record.id, status: 'open' })),
        changeable && removal('opened', 'it for everyone', () => post('sharedStatus', { record: record.id, status: 'withdrawn' }), 'Withdraw'), button('opened-close', 'Close', () => post('sharedClose')), site('opened-site', 'Versions and access', 'record', { record: record.id })));
  }

  function records() {
    const kind = draft['records-kind'] ?? '';
    const shown = view.records.filter(item => !kind || item.kind === kind);
    const present = [...new Set(view.records.map(item => item.kind))];
    return card('records', 'Shared here', view.linked ? 'What you can open for this project and for the whole workspace.' : 'What you can open in this workspace.',
      present.length > 1 && choice('records-kind', 'Show', [['', 'Everything'], ...present.map(item => [item, kinds[item] ?? item])], { run: () => draw('records-kind') }),
      shown.length ? table('Shared records', ['Record', 'By', 'Changed'], shown.map(item => [[button(`record-${item.id}`, item.title, () => post('sharedOpen', { record: item.id }), { class: 'link' }), h('div', {}, mark(kinds[item.kind] ?? item.kind), states[item.status] && mark(...states[item.status]), item.revision > 1 && h('small', {}, `version ${item.revision}`))],
      [item.author?.name ?? 'Reported automatically', h('small', {}, item.project?.name ?? 'Whole workspace')], when(item.updatedAt)])) : empty('Nothing is shared here yet.'));
  }

  // ---------- Guidance, rules, architecture and activity ----------
  function guidance() {
    return view.guidance && card('guidance', 'Decisions that guide work here', 'Moesis adds these to the review of every objective in this project, each with its version. A replaced or withdrawn decision leaves with the next read.',
      view.guidance.length ? h('ul', { class: 'decisions' }, view.guidance.map(item => h('li', {}, h('p', {}, button(`guide-${item.id}`, String(item.body.statement ?? item.title), () => post('sharedOpen', { record: item.id }), { class: 'link' })), h('small', {}, `${item.author?.name ?? 'A former member'} · version ${item.revision} · ${item.project?.name ?? 'every project'} · ${when(item.updatedAt)}`)))) : empty('No decision is shared with this project.'));
  }

  const verdict = { met: ['Met', 'good'], missing: ['No result', 'warn'], failed: ['Failed', 'bad'], old: ['Too old', 'warn'], unreviewed: ['Needs a review', 'warn'], excepted: ['Exception', 'plain'] };
  function rules() {
    if (!view.rules)
      return undefined;
    const { accepted, commit, requirements, verdicts } = view.rules;
    return card('workspace-rules', 'Acceptance rules of the workspace', 'Everyone gets the same answer for the same commit.',
      !requirements.length ? empty('No rule covers this project.') : [h('p', {}, commit ? [mark(accepted ? 'Accepted' : 'Not accepted', accepted ? 'good' : 'bad'), ' for ', short(commit)] : 'Commit your changes to see whether they are accepted.'),
      table('Acceptance rules', ['Check', 'State', 'Set by'], (verdicts ?? requirements).map(item => [[code(item.check), h('small', {}, [item.maximumAgeDays && `no older than ${item.maximumAgeDays} days`, item.review && 'reviewed by someone else'].filter(Boolean).join(', '))], item.state ? mark(...verdict[item.state] ?? [item.state]) : '—',
      [item.from.map(from => h('div', {}, `${from.title}, version ${from.revision}`, from.level === 'organization' ? ' · organization' : '')), item.exception && h('small', {}, `Exception until ${when(item.exception.until)}: ${item.exception.reason}`)]]))],
      h('div', {}, site('rules-site', 'Open the rules on the account site', 'rules')));
  }

  function architecture() {
    const { baseline, change } = view.architecture ?? {};
    return view.architecture && card('shared-architecture', 'Shared architecture', 'The baseline your teammates compare with, and who answers for each module.', !baseline ? empty('No baseline is shared for this project.') : [
      h('p', {}, `Version ${baseline.revision} at `, short(baseline.commit), ` · ${plural(baseline.modules.length, 'module')} · ${when(baseline.updatedAt)}`),
      change && (change.affected.length ? h('p', { class: 'modules' }, h('strong', {}, 'Changed in this version: '), change.affected.map(item => mark(`${item.module}${item.team ? ` · ${item.team}` : ''}`, 'warn'))) : h('p', {}, 'The last version changed no module or dependency.')),
      h('div', {}, site('insight-site', 'Trace impact across projects', 'insight'))]);
  }

  const acts = { approved: 'approved a step of', assigned: 'reassigned a step of', changed: 'changed', done: 'finished', reopened: 'reopened', returned: 'returned a step of', shared: 'shared', started: 'started a step of', submitted: 'handed in a step of', superseded: 'replaced', withdrawn: 'withdrew' };
  function activity() {
    const said = line => {
      const [what, how] = line.action.split('.');
      return what === 'check' ? { passed: 'reported a passing check', failed: 'reported a failing check' }[how] ?? 'could not run a check' : what === 'access' ? 'changed who can read' : what === 'review' ? 'reviewed' : acts[how] ?? 'changed';
    };
    return view.activity && card('activity', 'Activity', undefined, view.activity.length ? h('ol', { class: 'plain' }, view.activity.map(line => h('li', {}, h('strong', {}, line.by?.name ?? line.source ?? 'A former member'), ` ${said(line)} `,
      line.record && button(`activity-${line.id}`, line.record.title ?? 'a record', () => post('sharedOpen', { record: line.record.id }), { class: 'link' }), h('small', {}, `${line.project ? `${line.project.name} · ` : ''}${when(line.at)}`)))) : empty('Nothing happened here yet.'), h('div', {}, site('activity-site', 'Filter by person or project', 'work')));
  }

  /** Who is assigned to this project, in words. Assignment never says that somebody is working now. */
  function assigned() {
    const found = view.workspace.projects.find(item => item.id === view.linked.id), count = found?.coverage;
    if (!count)
      return h('p', { id: 'project-people' }, h('small', {}, 'Assignment is unavailable.'));
    const parts = count.teams ? [plural(count.teams, 'team'), `${count.people} ${count.people === 1 ? 'person' : 'people'} assigned`, `${count.ready} with a seat`]
      : [`No team is assigned${found.restricted ? '' : ', and everyone with a seat can open it'}`];
    return h('p', { id: 'project-people' }, [...parts, count.services && plural(count.services, 'integration')].filter(Boolean).join(' · '));
  }

  function place() {
    const pick = view.workspaces.length > 1 && choice('workspace-pick', 'Workspace for this project', view.workspaces.map(item => [item.id, item.name]), { value: view.workspace?.id, run: workspace => post('sharedWorkspace', { workspace }) });
    if (view.state !== 'ready')
      return card('workspace', 'Workspace', undefined, h('p', {}, view.message), pick, h('div', { class: 'actions' }, view.state === 'none' && primary('workspace-site', 'Open the account site', () => post('sharedSite', { page: 'work' })), view.state !== 'signed-out' && button('workspace-refresh', 'Check again', () => post('sharedRefresh'))));
    return card('workspace', view.workspace.name, undefined, pick, view.linked ? h('div', { class: 'stack' }, h('p', {}, 'This project is ', h('strong', {}, view.linked.name), ' in the workspace. Nothing in it is shared until you share it.'), assigned())
      : h('div', { class: 'stack' }, h('p', {}, view.unaddressed ? 'This project is not in the workspace yet, and its repository has no remote address, so teammates could not find it as the same project. Add a remote before you add it here if others work on it.' : 'This project is not in the workspace yet. Adding it sends its name and a digest, so teammates with the same repository find it. Its address, path and files stay on this computer.'), h('div', { class: 'actions' }, primary('workspace-link', `Add ${kit.model().project.name}`, () => post('sharedLink')))),
      h('div', { class: 'actions' }, button('workspace-refresh', 'Refresh', () => post('sharedRefresh')), site('access-site', 'Teams and access', 'access')));
  }

  function shared(next) {
    view = next;
    if (!view.state)
      return [empty('Reading the workspace…')];
    if (view.state !== 'ready')
      return [place()];
    return [place(), view.opened && opened(view.opened), (view.linked || view.draft || has('memory.shared', 'memory.organization')) && sharing(), steps(), records(), guidance(), rules(), architecture(), activity()];
  }

  // ---------- Machines ----------
  const jobStates = { queued: ['Waiting', 'plain'], running: ['Taken', 'busy'], passed: ['Passed', 'good'], failed: ['Failed', 'bad'], error: ['Could not run', 'warn'], declined: ['Declined', 'warn'], cancelled: ['Cancelled', 'plain'], unknown: ['Outcome unknown', 'warn'] };
  function machineCard(machine, here) {
    return h('li', {}, h('header', {}, h('h3', {}, machine.name), here && mark('This computer', 'good'), mark(machine.workspaceName ?? 'Yours only'), machine.mine && removal(machine.id, `the machine ${machine.name}`, () => post('machineRemove', { machine: machine.id }))),
      h('p', { class: 'facts' }, `${machine.environment} · ${machine.lastSeenAt ? `last asked for work ${when(machine.lastSeenAt)}` : 'never asked for work yet'}`),
      machine.jobs.length > 0 && table(`Checks sent to ${machine.name}`, ['Check', 'Commit', 'Outcome', 'Duration', 'Sent'], machine.jobs.slice(0, 10).map(job => [[code(job.check), job.project && h('small', {}, job.project)], short(job.commit), [mark(...jobStates[job.status] ?? [job.status]), job.detail && h('small', {}, job.detail)], duration(job.milliseconds ?? undefined), when(job.createdAt)])));
  }

  function machines(next) {
    if (next.message)
      return [card('machines', 'Verification machines', undefined, h('p', {}, next.message))];
    if (!next.machines)
      return [empty('Reading your machines…')];
    const places = [...(next.personal ? [['', 'Only my own editors']] : []), ...next.workspaces.map(item => [item.id, item.name])].filter(([id]) => !next.machines.some(machine => next.here.includes(machine.id) && (machine.workspace ?? '') === id));
    const add = () => {
      post('machineAdd', { name: value('machine-name') || next.name, ...(value('machine-place') ? { workspace: value('machine-place') } : {}) });
      clear('machine-name');
    };
    const targets = next.machines.filter(item => !next.here.includes(item.id) || next.machines.length === 1);
    return [next.local && card('request', `Run ${next.local.check}?`, `${next.local.by} asks for it on ${next.local.project} at commit ${next.local.commit.slice(0, 10)}.`, next.local.state === 'running' ? h('p', {}, mark('Running', 'busy')) : [note('It runs only if this project is at that commit without pending changes. The result is sent back; the output stays here.'),
    h('div', { class: 'actions' }, primary('job-run', 'Run it', () => post('machineJob', { job: next.local.id, run: true })), button('job-decline', 'Decline', () => post('machineJob', { job: next.local.id, run: false })))]),
    card('machines', 'Verification machines', 'A computer that runs checks for your other editors. It asks for work itself, so nothing can reach it from outside.',
      next.problem && h('p', { class: 'message bad' }, next.problem), next.unsent > 0 && note(`${plural(next.unsent, 'result')} still to be confirmed by the service. Nothing runs again for that.`),
      next.machines.length ? h('ul', { class: 'boundaries' }, next.machines.map(machine => machineCard(machine, next.here.includes(machine.id)))) : empty(places.length || next.personal ? 'No machine is registered.' : 'Verification machines are part of some plans. Neither your plan nor a workspace you have a seat in includes them.'),
      h('div', { class: 'actions' }, button('machines-refresh', 'Refresh', () => post('machineRefresh')))),
    next.here.length > 0 && card('this-computer', 'This computer', undefined, checkbox('Take checks sent to this computer while Moesis is open', next.listening, on => post('machineListen', { on }), { id: 'machine-listen' }), checkbox('Ask me before each one', next.asking, on => post('machineAsk', { on }), { id: 'machine-ask' }),
      note('Only a check you approved here before can run, for a project open in this window at exactly the requested commit. A request never carries a command.')),
    places.length > 0 && card('machine-add', 'Register this computer', undefined, h('div', { class: 'row' }, field('machine-name', 'Name', { limit: 80, value: next.name, run: add }), choice('machine-place', 'Runs checks for', places), primary('machine-register', 'Register', add))),
    next.machines.length > 0 && card('machine-send', 'Send a check', undefined, !next.checks.length ? empty('Run a check here once. Then it can be sent to another computer.') : !next.commit || next.dirty ? empty('Commit your changes first. A check is sent for one exact commit.')
      : h('div', { class: 'row' }, choice('send-machine', 'Machine', (targets.length ? targets : next.machines).map(item => [item.id, item.name])), choice('send-check', 'Check', next.checks.map(item => [item.key, item.name || item.label])), primary('send-go', `Send for ${next.commit.slice(0, 10)}`, () => post('machineSend', { machine: document.getElementById('send-machine').value, check: document.getElementById('send-check').value })))),
    next.workspaces.length > 0 && next.checks.length > 0 && card('check-names', 'Names of your checks in a workspace', 'A workspace machine and a workspace rule know a check by this name. Give it the same name on every computer.', next.checks.map((item, position) => {
      const save = () => post('nameCheck', { check: item.key, name: value(`check-name-${position}`) });
      return h('div', { class: 'row' }, field(`check-name-${position}`, item.label, { limit: 120, value: item.name, placeholder: item.key, run: save, class: 'wide' }), button(`check-save-${position}`, 'Save', save, { label: `Save the name of ${item.label}` }));
    }))];
  }

  /** Managed operations this month, as counts. Their cost is Slashand's and is never shown as the developer's. */
  function managed(usage) {
    return card('managed', 'Moesis managed operations', 'Managed operations run on the Moesis service and never use your models or keys. Their use is kept in your Moesis account and is not added to the figures above.',
      !usage ? empty('Sign in to see how often you used them this month. When the service cannot be reached, the count is unknown.') : !usage.operations.length ? empty(`None since ${when(usage.since)}.`)
        : table('Managed operations this month', ['Operation', 'Requests', 'Answered', 'Outcome unknown', 'Typical time'], usage.operations.map(item => [item.name, item.requests, item.completed, item.unknown, duration(item.milliseconds ?? undefined)])));
  }

  return { machines, managed, shared };
};

// Moesis engineering page. Draws host-supplied records; every effect is a typed message the host validates.
(() => {
  'use strict';
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const logo = app.dataset.logo;
  // What the developer is typing or has opened. It stays through every redraw and is never sent by itself.
  const draft = {};
  const opened = new Set();
  let model;
  let waiting = true;

  const sections = {
    overview: 'Projects', wiki: 'Wiki', architecture: 'Architecture', checks: 'Verification', agents: 'Agents', skills: 'Skills', providers: 'Providers', shared: 'Shared work', machines: 'Machines', history: 'Investigations', reports: 'Reports', costs: 'Usage and cost'
  };
  const offers = {
    'agents.orchestrate': 'Give several agents one plan. Each step has its own conversation, and starts only after the steps it waits for were completed.',
    'agents.supervise': 'Hold one agent while the others continue.',
    'analytics.engineering': 'Compare check failures and durations between two periods, down to the runs behind each figure.',
    'architecture.boundaries': 'Define folders that must stay apart and see the exact dependency that crosses them.',
    'architecture.monitor': 'Save the architecture as it is and see every dependency added or removed since.',
    'clients.isolate': 'Keep each client’s projects, search, shared decisions and reports apart.',
    'cost.analysis': 'See the time, tokens, cost and lasting changes of each of your coding agents.',
    'delivery.reports': 'Prepare a report of one client’s changes, checks and open risks for a period.',
    'dependencies.crossRepo': 'See which of your projects depend on a package another one provides, and at what revision.',
    'handoff.automated': 'Prepare a handoff whenever a check finishes or you move to another objective.',
    'integration.ciPersonal': 'Import results from continuous integration. Each one counts only for its own commit.',
    'investigation.history': 'Find an earlier investigation by objective or file, and see which conclusions later edits invalidated.',
    'memory.crossProject': 'Share a decision with related projects. Corrections follow it, and other client spaces never see it.',
    'policy.personal': 'Write your own acceptance rules. A rule without evidence is not met.',
    'portfolio.overview': 'Compare the state of your projects and open the objective behind each risk.',
    'pr.summary': 'Draft a pull request description from the changes and the checks on record. Untested parts are named.',
    'release.readiness': 'Decide on a release from your rules and the evidence for one exact commit.',
    'verification.parallel': 'Run one check in several Node.js versions at once and see each outcome.',
    'verification.plan': 'Match every changed part of the project with a check that can run, and see what has none.'
  };
  const standing = {
    passed: ['Passed', 'good'], failed: ['Failed', 'bad'], stale: ['Out of date', 'warn'], running: ['Running', 'busy'], unknown: ['Outcome unknown', 'warn'], unavailable: ['Not compared', 'warn'],
    completed: ['Completed', 'good'], ended: ['Ended', 'bad'], held: ['Held', 'warn'], 'not-started': ['Not started', 'plain'], queued: ['Waiting', 'plain'], refused: ['Not started', 'warn'],
    met: ['Met', 'good'], missing: ['No evidence', 'warn'], ready: ['Ready', 'good'], 'not-ready': ['Not ready', 'bad'], current: ['Still true', 'good'], moved: ['Moved', 'plain'], changed: ['Changed', 'bad'], removed: ['Removed', 'bad']
  };

  const post = (type, fields = {}) => vscode.postMessage({ type, project: model?.project?.identity, ...fields });
  const plural = (value, word, many = `${word}s`) => `${Number(value).toLocaleString('en-US')} ${value === 1 ? word : many}`;
  const when = utc => {
    const date = new Date(utc);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  };
  const duration = value => value === undefined ? '—' : value < 1000 ? `${value} ms` : `${(value / 1000).toFixed(1)} s`;

  /** Build an element. Text always goes through text nodes, so host values are never parsed as markup. */
  function h(tag, attributes, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attributes || {})) {
      if (value === undefined || value === null || value === false)
        continue;
      if (key === 'class')
        node.className = value;
      else if (key.startsWith('on'))
        node.addEventListener(key.slice(2), value);
      else
        node.setAttribute(key, value === true ? '' : String(value));
    }
    for (const child of children.flat(3)) {
      if (child === undefined || child === null || child === false)
        continue;
      node.append(child.nodeType ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  const button = (id, label, run, options = {}) => h('button', { type: 'button', id, class: options.class, disabled: options.disabled, title: options.title, 'aria-label': options.label, onclick: run }, label);
  const primary = (id, label, run, options = {}) => button(id, label, run, { ...options, class: 'primary' });
  const badge = state => h('span', { class: `badge ${standing[state]?.[1] ?? 'plain'}` }, standing[state]?.[0] ?? state);
  const note = (...content) => h('p', { class: 'note' }, content);
  const empty = (...content) => h('p', { class: 'empty' }, content);
  const code = value => h('code', {}, value);

  /** A saved file that opens at its line. */
  const source = (path, line, target) => h('button', { type: 'button', class: 'link path', onclick: () => post('source', { path, line, target }) }, line ? `${path}:${line}` : path);

  /** A field that keeps its text through redraws. Enter runs the action beside it. */
  function field(id, label, options = {}) {
    const input = h('input', { id, type: options.type ?? 'text', maxlength: options.limit ?? 200, placeholder: options.placeholder, autocomplete: 'off', spellcheck: 'false', inputmode: options.mode });
    input.value = draft[id] ?? options.value ?? '';
    input.addEventListener('input', () => {
      draft[id] = input.value;
    });
    if (options.run)
      input.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          options.run();
        }
      });
    return h('label', { class: `field ${options.class ?? ''}` }, h('span', {}, label), input);
  }

  function choice(id, label, entries, options = {}) {
    const select = h('select', {
      id, onchange: event => {
        draft[id] = event.target.value;
        options.run?.(event.target.value);
      }
    }, entries.map(([value, text]) => h('option', { value }, text)));
    const wanted = options.value ?? draft[id];
    if (entries.some(([value]) => value === wanted))
      select.value = wanted;
    return h('label', { class: 'field' }, h('span', {}, label), select);
  }
  const value = id => (document.getElementById(id)?.value ?? '').trim();
  const clear = (...ids) => {
    for (const id of ids)
      delete draft[id];
  };

  function card(id, title, about, ...content) {
    return h('section', { class: 'card', 'aria-labelledby': `${id}-title` }, h('header', {}, h('h2', { id: `${id}-title` }, title), about && h('p', {}, about)), content);
  }

  /** A card whose content needs a grant. Without it the card says what it does, and what already exists is unaffected. */
  function granted(feature, id, title, content, about) {
    if (model.grants[feature])
      return card(id, title, about ?? offers[feature], content());
    return card(id, title, offers[feature], h('p', { class: 'locked' }, model.account.state === 'entitled' ? 'Your plan does not include this.' : 'Sign in from the Moesis sidebar to use this if your plan includes it.',
      ' ', h('button', { type: 'button', class: 'link', onclick: () => vscode.postMessage({ type: 'plans' }) }, 'Compare plans')));
  }

  function table(label, headings, rows) {
    return h('div', { class: 'table-wrap' }, h('table', { 'aria-label': label }, h('thead', {}, h('tr', {}, headings.map(text => h('th', { scope: 'col' }, text)))),
      h('tbody', {}, rows.map(cells => h('tr', {}, cells.map((cell, position) => h('td', { 'data-heading': headings[position] }, cell)))))));
  }

  /** A removal that asks once in place. Nothing is removed by the first press. */
  function removal(key, label, run, verb = 'Remove') {
    if (!opened.has(`remove-${key}`))
      return button(`remove-${key}`, verb, () => {
        opened.add(`remove-${key}`);
        draw(`confirm-${key}`);
      }, { class: 'quiet', label: `${verb} ${label}` });
    return h('span', { class: 'confirm' }, button(`confirm-${key}`, `${verb} it`, () => {
      opened.delete(`remove-${key}`);
      run();
    }, { class: 'danger', label: `Confirm: ${verb.toLowerCase()} ${label}` }),
      button(`keep-${key}`, 'Keep', () => {
        opened.delete(`remove-${key}`);
        draw(`remove-${key}`);
      }, { class: 'quiet' }));
  }

  function more(key, label, content) {
    const details = h('details', { open: opened.has(key) }, h('summary', { id: `more-${key}` }, label), content());
    details.addEventListener('toggle', () => details.open ? opened.add(key) : opened.delete(key));
    return details;
  }

  // ---------- Projects ----------
  function riskList(project) {
    if (!project.observation)
      return empty('Not observed yet. Open the project once to record its state.');
    if (!project.risks.length)
      return empty('No open risk at the last observation.');
    return h('ul', { class: 'risks' }, project.risks.map(risk => h('li', { class: risk.kind },
      risk.sessionId && project.open ? h('button', { type: 'button', class: 'link', onclick: () => post('objective', { target: project.identity, session: risk.sessionId }) }, risk.label) : h('span', {}, risk.label),
      risk.objective && h('small', {}, `Objective: ${risk.objective}`), risk.path && source(risk.path, risk.line, project.identity))));
  }

  function projectCard(project) {
    const seen = project.observation;
    return h('article', { class: `project ${project.current ? 'current' : ''}` },
      h('header', {}, h('h3', {}, project.name), project.risks.length ? h('span', { class: 'badge warn' }, plural(project.risks.length, 'risk')) : seen && h('span', { class: 'badge good' }, 'No open risk'),
        !project.open && button(`open-${project.identity}`, 'Open', () => post('openProject', { target: project.identity }), { label: `Open ${project.name} in a new window` })),
      h('p', { class: 'facts' }, plural(project.objectives, 'objective'), project.running ? ` · ${project.running} running` : '', seen ? ` · ${project.open ? 'observed' : 'last observed'} ${when(seen.observedUtc)}` : '',
        seen?.commit ? [' at ', code(seen.commit.slice(0, 10)), seen.branch ? ` on ${seen.branch}` : '', seen.dirty ? ', with uncommitted changes' : ''] : ''),
      seen?.drift && h('p', { class: 'facts' }, `Since ${seen.drift.baseline}: ${plural(seen.drift.added, 'dependency', 'dependencies')} added, ${seen.drift.removed} removed.`,
        seen.drift.changes.length > 0 && more(`drift-${project.identity}`, 'Show the changes', () => h('ul', { class: 'plain' }, seen.drift.changes.map(change => h('li', {}, source(change.source, change.line, project.identity), ` now uses ${change.target}`))))),
      riskList(project));
  }

  function overview(view) {
    const chosen = new Set(draft.shareTargets ?? []);
    const create = () => {
      post('createSpace', { name: value('space-name') });
      clear('space-name');
    };
    return [
      card('tools', 'Work across projects', 'Plan steps for agents and tasks in one or several projects, or look at the map of a public repository before you use it.',
        h('div', { class: 'actions' }, primary('open-builder', 'Open the project builder', () => post('openBuilder')), button('open-public-map', 'Map a public repository', () => post('openPublicMap')))),
      granted('portfolio.overview', 'portfolio', view.space ? `Projects of ${view.space.name}` : 'Your projects', () => h('div', { class: 'projects' }, view.projects.map(projectCard))),
      granted('clients.isolate', 'space', 'Client space', () => [
        h('p', {}, view.space ? ['This project belongs to ', h('strong', {}, view.space.name), '. Only projects of that space appear on this page.'] : 'This project is outside every client space.'),
        h('div', { class: 'row' }, view.spaces.length > 0 && choice('space-move', 'Space of this project', [['', 'No client space'], ...view.spaces.map(item => [item.id, item.name])],
          { value: view.space?.id ?? '', run: id => post('assignSpace', id ? { space: id } : {}) }), field('space-name', 'New client space', { limit: 80, placeholder: 'Client name', run: create }), primary('space-create', 'Create and move here', create))]),
      granted('memory.crossProject', 'shared', 'Shared decisions', () => [
        view.recalled.length ? h('ul', { class: 'decisions' }, view.recalled.map(item => h('li', {}, h('p', {}, item.text), h('small', {}, `From ${item.project.name} · ${item.objective} · revision ${item.revision} · ${when(item.decidedUtc)}`))))
          : empty('No related project shared a decision with this one.'),
        view.shared.length > 0 && h('div', {}, h('h3', {}, 'Shared from this project'), h('ul', { class: 'decisions' }, view.shared.map(item => h('li', {}, h('p', {}, item.text ?? 'This decision was forgotten, so nothing is shared.'),
          h('small', {}, `With ${item.targets.join(', ') || 'no project of this space'}`), removal(item.id, 'this share', () => post('unshareDecision', { id: item.id })))))),
        view.decisions.length > 0 && view.targets.length > 0 ? h('div', { class: 'row' }, choice('share-decision', 'Decision', view.decisions.map(item => [`${item.sessionId} ${item.id}`, item.text.slice(0, 90)])),
          h('fieldset', {}, h('legend', {}, 'Share with'), view.targets.map(item => h('label', { class: 'check' }, h('input', {
            type: 'checkbox', checked: chosen.has(item.identity), onchange: event => {
              event.target.checked ? chosen.add(item.identity) : chosen.delete(item.identity);
              draft.shareTargets = [...chosen];
            }
          }), item.name))), primary('share', 'Share', () => {
            const [session, decision] = value('share-decision').split(' ');
            post('shareDecision', { session, decision, targets: [...chosen] });
          })) : note(view.decisions.length ? 'Open another project of this space once to share with it.' : 'Save a decision in an objective to share it.')]),
      granted('dependencies.crossRepo', 'dependencies', 'Dependencies between your projects', () => view.dependencies.length
        ? table('Dependencies between projects', ['Consumer', 'Revision', 'Needs', 'Provided by', 'Agreement'], view.dependencies.map(item => [
          [h('strong', {}, item.consumer), h('small', {}, item.consumerManifest), item.uses?.length > 0 && h('div', {}, item.uses.map(use => source(use.path, use.line)))],
          item.consumerCommit ? code(item.consumerCommit.slice(0, 10)) : 'No commit', [code(item.providerPackage), ' ', item.requirement],
          [h('strong', {}, item.provider), h('small', {}, item.providerVersion ? `version ${item.providerVersion}` : 'no version declared')],
          h('span', { class: `badge ${{ yes: 'good', linked: 'good', no: 'bad', unknown: 'plain' }[item.agreement]}` }, { yes: 'Satisfied', linked: 'Linked folder', no: 'Not satisfied', unknown: 'Not judged' }[item.agreement])]))
        : empty('No observed project depends on a package another one declares.'))
    ];
  }

  // ---------- Architecture ----------
  function changes(title, list, total, verb) {
    return list.length > 0 && h('div', {}, h('h3', {}, `${title} (${total})`), h('ul', { class: 'changes' }, list.map(item => h('li', {},
      source(item.source, verb === 'uses' ? item.line : undefined), ` ${verb} `, code(item.target), item.newBetweenModules && h('span', { class: 'badge warn' }, `${item.sourceModule} → ${item.targetModule}`)))), list.length < total && note(`The first ${list.length} are shown.`));
  }

  function architecture(view) {
    const save = () => {
      post('saveBaseline', { name: value('baseline-name') });
      clear('baseline-name');
    };
    const add = () => {
      post('addBoundary', { name: value('boundary-name'), from: value('boundary-from'), to: value('boundary-to') });
      clear('boundary-name', 'boundary-from', 'boundary-to');
    };
    const compared = view.baselines.find(item => item.compared);
    return [
      granted('architecture.monitor', 'baseline', 'Architecture since a baseline', () => [
        view.partial && note('Part of the project was not read. A missing dependency here is not proof that there is none.'),
        view.drift ? h('p', {}, `Compared with ${compared.name}, saved ${when(compared.createdUtc)}: `, h('strong', {}, `${view.drift.addedTotal} added`), ', ', h('strong', {}, `${view.drift.removedTotal} removed`), '.') : empty(`No baseline yet. The project has ${plural(view.relationships, 'resolved dependency', 'resolved dependencies')}.`),
        view.drift && changes('Added', view.drift.added, view.drift.addedTotal, 'uses'), view.drift && changes('Removed', view.drift.removed, view.drift.removedTotal, 'used'),
        view.drift?.affectedModules.length > 0 && h('p', { class: 'modules' }, h('strong', {}, 'Affected: '), view.drift.affectedModules.map(item => h('span', { class: `badge ${item.reason === 'changed' ? 'warn' : 'plain'}` }, item.module, item.reason === 'consumer' ? ' uses it' : ''))),
        h('div', { class: 'row' }, field('baseline-name', 'Save the architecture as it is now', { limit: 120, placeholder: 'Before the checkout change', run: save }), primary('baseline-save', 'Save baseline', save)),
        view.baselines.length > 0 && more('baselines', `${plural(view.baselines.length, 'saved baseline')}`, () => h('ul', { class: 'plain' }, view.baselines.map(item => h('li', {}, h('strong', {}, item.name), ` · ${when(item.createdUtc)} · ${plural(item.edges, 'dependency', 'dependencies')}`,
          item.commit && [' · ', code(item.commit.slice(0, 10))], ' ', removal(item.id, `the baseline ${item.name}`, () => post('removeBaseline', { id: item.id }))))))]),
      granted('architecture.boundaries', 'boundaries', 'Module boundaries', () => [
        view.boundaries.length ? h('ul', { class: 'boundaries' }, view.boundaries.map(item => {
          const own = view.violations.filter(violation => violation.boundaryId === item.id);
          return h('li', {}, h('header', {}, h('h3', {}, item.name), own.length ? h('span', { class: 'badge bad' }, plural(own.length, 'crossing')) : h('span', { class: 'badge good' }, 'Kept'), removal(item.id, `the boundary ${item.name}`, () => post('removeBoundary', { id: item.id }))),
            h('p', { class: 'facts' }, code(item.from), ' must not use ', code(item.to)),
            own.length > 0 && h('ul', { class: 'changes' }, own.map(violation => h('li', {}, source(violation.source, violation.line), ' uses ', code(violation.target), violation.new === true && h('span', { class: 'badge warn' }, 'New'),
              button(`allow-${violation.source}-${violation.target}`, 'Allow', () => post('exceptBoundary', { id: item.id, edge: `${violation.source} -> ${violation.target}`, allow: true }), { class: 'quiet', label: `Allow ${violation.source} to use ${violation.target}` })))),
            item.exceptions.length > 0 && more(`exceptions-${item.id}`, plural(item.exceptions.length, 'exception'), () => h('ul', { class: 'plain' }, item.exceptions.map(edge => h('li', {}, code(edge), ' ', button(`deny-${edge}`, 'Withdraw', () => post('exceptBoundary', { id: item.id, edge, allow: false }), { class: 'quiet' }))))));
        })) : empty('No boundary is defined.'),
        view.violationsTotal > view.violations.length && note(`${view.violationsTotal} crossings in total. The first ${view.violations.length} are shown.`),
        h('div', { class: 'row' }, field('boundary-from', 'Folder', { limit: 1024, placeholder: 'apps/web', run: add }), field('boundary-to', 'Must not use', { limit: 1024, placeholder: 'packages/database', run: add }),
          field('boundary-name', 'Name (optional)', { placeholder: 'Pages never read the database', run: add }), primary('boundary-add', 'Add boundary', add))]),
      coding.ownership(view), coding.outside()
    ];
  }

  // ---------- Verification ----------
  function period(title, item) {
    return h('div', { class: 'figure' }, h('small', {}, title), h('strong', {}, item.failureRate === undefined ? 'No settled run' : `${Math.round(item.failureRate * 100)}% failed`),
      h('span', {}, `${item.failed} of ${item.failed + item.passed} settled · median ${duration(item.medianDurationMs)}${item.unsettled ? ` · ${item.unsettled} without an outcome` : ''}`));
  }

  function checks(view) {
    const picked = new Set(draft.environments ?? view.environments.map(item => item.id));
    const addEnvironment = () => {
      post('addEnvironment', { name: value('environment-name'), node: value('environment-node') });
      clear('environment-name', 'environment-node');
    };
    const kind = draft['rule-kind'] ?? 'check';
    const names = [...new Set(view.external.map(item => item.name))];
    const targets = kind === 'check' ? view.standings.map(item => [item.key, item.label]) : kind === 'ci' ? names.map(name => [name, name]) : [];
    const addRule = () => {
      post('addRule', { kind, name: value('rule-name'), everywhere: Boolean(document.getElementById('rule-everywhere')?.checked), ...(targets.length ? { target: document.getElementById('rule-target').value } : {}) });
      clear('rule-name');
    };
    const stale = view.standings.filter(item => item.state === 'stale');
    return [
      card('standings', 'Checks on record', 'Each check with its latest outcome across every objective. A pass counts only for the files as they are now.',
        stale.length > 0 && note(`${plural(stale.length, 'check')} ${stale.length === 1 ? 'is' : 'are'} out of date because the checked files changed.`),
        view.standings.length ? table('Checks on record', ['Check', 'State', 'Changed since', 'Observed'], view.standings.map(item => [
          h('button', { type: 'button', class: 'link', onclick: () => post('objective', { target: model.project.identity, session: item.sessionId }) }, item.label), badge(item.state),
          item.changed.length ? item.changed.slice(0, 4).map(path => source(path)) : '—', when(item.observedUtc)])) : empty('No check has run in this project. Start an objective and approve one.')),
      granted('verification.plan', 'plan', 'Checks for the current changes', () => view.changes ? h('ul', { class: 'boundaries' }, view.plan.map(item => h('li', {},
        h('header', {}, h('h3', {}, item.module), h('span', { class: `badge ${item.covered ? 'good' : 'bad'}` }, item.covered ? 'A check reaches it' : 'No check reaches it')),
        h('p', { class: 'facts' }, item.changed.slice(0, 6).map(path => source(path)), item.changed.length > 6 && ` and ${item.changed.length - 6} more`),
        item.checks.length > 0 && h('ul', { class: 'plain' }, item.checks.map(check => h('li', {}, code(check.display), ' ', check.standing ? badge(check.standing) : h('span', { class: 'badge plain' }, 'Never ran'), check.covers === 'project' && h('small', {}, ' Whole project; not proof of this part')))),
        item.unsupported.length > 0 && h('ul', { class: 'plain' }, item.unsupported.map(check => h('li', {}, `By hand: ${check.label}. ${check.reason}`))),
        item.covered && button(`verify-${item.module}`, 'Review and run in an objective', () => post('verify', { path: item.changed.find(path => !/\.(md|txt)$/i.test(path)) ?? item.changed[0] }))))) : empty('No pending change. Edit a file, and its checks appear here.')),
      granted('verification.parallel', 'environments', 'Several environments', () => [
        view.environments.length ? h('fieldset', {}, h('legend', {}, 'Run in'), view.environments.map(item => h('div', { class: 'environment' }, h('label', { class: 'check' }, h('input', {
          type: 'checkbox', checked: picked.has(item.id), onchange: event => {
            event.target.checked ? picked.add(item.id) : picked.delete(item.id);
            draft.environments = [...picked];
          }
        }), item.name, h('small', {}, item.node)), removal(item.id, `the environment ${item.name}`, () => post('removeEnvironment', { id: item.id }))))) : empty('Add two Node.js installations to run a check in both.'),
        view.environments.length > 1 && view.standings.length > 0 && h('div', { class: 'row' }, choice('parallel-check', 'Check', view.standings.map(item => [item.key, item.label])),
          primary('parallel-run', 'Run in the chosen environments', () => post('runTogether', { check: document.getElementById('parallel-check').value, environments: [...picked] }), { disabled: view.standings.some(item => item.state === 'running') })),
        view.runs.length > 0 && table('Runs in several environments', ['Check', 'Environment', 'Outcome', 'Duration', 'Started'], view.runs.map(item => [item.label, item.environment ?? '—', badge(item.outcome), duration(item.durationMs), when(item.startedUtc)])),
        h('div', { class: 'row' }, field('environment-name', 'Name', { limit: 60, placeholder: 'Node 22' }), field('environment-node', 'Path of node', { limit: 1024, placeholder: 'C:\\tools\\node-22\\node.exe', run: addEnvironment, class: 'wide' }), button('environment-add', 'Add environment', addEnvironment))]),
      granted('policy.personal', 'rules', 'Acceptance rules', () => [
        view.rules.length ? h('ul', { class: 'rules' }, view.rules.map(item => h('li', {}, h('header', {}, h('h3', {}, item.rule.name), badge(item.state), removal(item.rule.id, `the rule ${item.rule.name}`, () => post('removeRule', { id: item.rule.id }))),
          h('p', { class: 'facts' }, item.reason, item.rule.project ? '' : ' Applies to every project of this space.')))) : empty('No rule yet. A release is never ready without one.'),
        h('div', { class: 'row' }, choice('rule-kind', 'A release needs', [['check', 'A check to pass'], ['ci', 'A CI result for the commit'], ['boundaries', 'Every boundary kept'], ['baseline', 'No dependency added since the baseline']], { value: kind, run: () => draw('rule-kind') }),
          (kind === 'check' || kind === 'ci') && (targets.length ? choice('rule-target', kind === 'check' ? 'Check' : 'Result', targets) : note(kind === 'check' ? 'Run the check once, then choose it here.' : 'Import a result first.')),
          field('rule-name', 'Name', { limit: 120, placeholder: 'Unit tests pass', run: addRule }), h('label', { class: 'check' }, h('input', { type: 'checkbox', id: 'rule-everywhere' }), 'For every project of this space'),
          primary('rule-add', 'Add rule', addRule, { disabled: (kind === 'check' || kind === 'ci') && !targets.length }))]),
      granted('integration.ciPersonal', 'ci', 'Continuous integration', () => [
        view.external.length ? table('Imported results', ['Run', 'Commit', 'Outcome', 'Applies now', 'Finished'], view.external.map(item => [item.url ? h('a', { href: item.url }, item.name) : item.name, code(item.commit.slice(0, 10)), badge(item.outcome),
        h('span', { class: `badge ${item.standing === 'current' ? 'good' : 'plain'}` }, { current: 'To this commit', 'other-commit': 'Another commit', 'uncommitted-changes': 'Not to your pending edits' }[item.standing]), when(item.finishedUtc)])) : empty('No result was imported.'),
        note('Export runs as JSON, for example with ', code('gh run list --json databaseId,workflowName,headSha,conclusion,updatedAt,url'), '.'), primary('ci-import', 'Import results…', () => post('importResults'))]),
      granted('analytics.engineering', 'analytics', 'Failures and duration over time', () => [
        choice('days', 'Length of each period', [['7', '7 days'], ['14', '14 days'], ['30', '30 days'], ['90', '90 days']], { value: String(view.days), run: days => post('days', { days: Number(days) }) }),
        h('div', { class: 'figures' }, period('Earlier period', view.analytics.earlier), period('Latest period', view.analytics.later)),
        view.analytics.checks.length > 0 && table('Each check', ['Check', 'Earlier', 'Latest', 'Median'], view.analytics.checks.map(item => [item.label, `${item.earlier.failed} of ${item.earlier.failed + item.earlier.passed} failed`, `${item.later.failed} of ${item.later.failed + item.later.passed} failed`, `${duration(item.earlier.medianDurationMs)} → ${duration(item.later.medianDurationMs)}`])),
        view.analytics.later.source.length > 0 && more('analytics-runs', `The ${plural(view.analytics.later.source.length, 'run')} behind the latest figures`, () => h('ul', { class: 'plain' }, view.analytics.later.source.slice(0, 60).map(item => h('li', {}, badge(item.outcome), ' ',
          h('button', { type: 'button', class: 'link', onclick: () => post('objective', { target: model.project.identity, session: item.sessionId }) }, item.label), ` · ${when(item.observedUtc)} · ${duration(item.durationMs)}`))))]),
      coding.verdicts(view), coding.processing()
    ];
  }

  // ---------- Investigations ----------
  function history(view) {
    const search = () => post('query', { text: value('history-query') });
    return [granted('investigation.history', 'history', 'Earlier investigations', () => [
      h('div', { class: 'row' }, field('history-query', 'Objective or file', { value: view.query, placeholder: 'payment, or src/price', run: search, class: 'wide' }), primary('history-search', 'Search', search)),
      view.query && !view.results.length && empty('No earlier investigation matches.'),
      h('ul', { class: 'boundaries' }, view.results.map(item => h('li', {},
        h('header', {}, h('h3', {}, item.question), item.open ? item.invalidated ? h('span', { class: 'badge bad' }, `${plural(item.invalidated, 'conclusion')} no longer hold${item.invalidated === 1 ? 's' : ''}`) : h('span', { class: 'badge good' }, 'Conclusions still hold') : h('span', { class: 'badge plain' }, 'Open the project to compare'),
          item.open && button(`history-${item.sessionId}-${item.observedUtc}`, 'Open objective', () => post('objective', { target: item.identity, session: item.sessionId }))),
        h('p', { class: 'facts' }, `${item.project} · ${when(item.observedUtc)} · matched by ${item.matchedBy === 'objective' ? 'its objective' : 'a file'}`),
        more(`findings-${item.sessionId}-${item.observedUtc}`, plural(item.findings.length, 'finding'), () => [h('ul', { class: 'plain' }, item.findings.map(finding => h('li', {}, item.open && finding.standing !== 'removed' ? source(finding.path, finding.standing === 'current' ? finding.line : undefined, item.identity) : code(finding.path), ' ', finding.standing !== 'unknown' && badge(finding.standing)))),
        item.endedDependencies.length > 0 && h('p', {}, 'No longer true: ', item.endedDependencies.map(edge => h('div', {}, code(edge))))]))))]), coding.lessons()];
  }

  // ---------- Reports ----------
  const reportKinds = { handoff: 'Handoff', 'pull-request': 'Pull request draft', delivery: 'Delivery report', readiness: 'Release decision' };
  function reports(view) {
    const draftRequest = () => post('preparePullRequest', { base: value('pull-base') });
    return [
      card('handoff', 'Handoff', 'The objective, its decisions, what remains and the dated evidence, so someone else or a later session can continue.',
        view.objectives.length ? h('div', { class: 'row' }, choice('handoff-objective', 'Objective', view.objectives.map(item => [item.id, item.objective.slice(0, 100)])), primary('handoff-prepare', 'Prepare handoff', () => post('prepareHandoff', { session: document.getElementById('handoff-objective').value }))) : empty('Start an objective first.'),
        model.grants['handoff.automated'] || view.automaticHandoffs ? h('label', { class: 'check' }, h('input', { type: 'checkbox', id: 'automatic-handoffs', checked: view.automaticHandoffs, onchange: event => post('automaticHandoffs', { on: event.target.checked }) }), offers['handoff.automated']) : note('Automatic handoffs at each task boundary are part of some plans.')),
      granted('pr.summary', 'pull', 'Pull request draft', () => h('div', { class: 'row' }, field('pull-base', 'Compare with', { value: view.base, placeholder: 'origin/main', run: draftRequest }), primary('pull-prepare', 'Draft description', draftRequest))),
      granted('release.readiness', 'release', 'Release decision', () => [h('p', {}, model.revision.commit ? ['Evaluates ', code(model.revision.commit.slice(0, 12)), model.revision.dirty ? ' with uncommitted changes, so it cannot be ready.' : '.'] : 'This folder has no commit, so no release can be ready.'), primary('release-prepare', 'Evaluate this revision', () => post('prepareReadiness'))]),
      granted('delivery.reports', 'delivery', 'Delivery report', () => h('div', { class: 'row' }, choice('delivery-days', 'Period', [['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days']]), primary('delivery-prepare', 'Prepare report', () => post('prepareDelivery', { days: Number(document.getElementById('delivery-days').value) })))),
      card('saved', 'Saved reports', 'Each report keeps the state it described. Later changes never rewrite it.', view.reports.length ? h('ul', { class: 'boundaries' }, view.reports.map(item => h('li', {},
        h('header', {}, h('h3', {}, item.title), h('span', { class: 'badge plain' }, reportKinds[item.kind]), item.decision && badge(item.decision), item.stale && h('span', { class: 'badge warn' }, 'The project changed since')),
        h('p', { class: 'facts' }, when(item.createdUtc), item.commit && [' · ', code(item.commit.slice(0, 10)), item.dirty ? ' with pending edits' : ''], item.reason && ` · ${item.reason}`),
        h('div', { class: 'actions' }, button(`open-${item.id}`, 'Open', () => post('openReport', { id: item.id })), button(`copy-${item.id}`, 'Copy', () => post('copyReport', { id: item.id })), button(`export-${item.id}`, 'Save as…', () => post('exportReport', { id: item.id })),
          item.sessionId && button(`continue-${item.id}`, 'Open objective', () => post('objective', { target: model.project.identity, session: item.sessionId })), removal(item.id, `the report ${item.title}`, () => post('removeReport', { id: item.id }))))))
        : empty('No report was prepared yet.'))
    ];
  }

  /** Moves to another section, as its entry in the list does. */
  const go = tab => {
    waiting = true;
    vscode.postMessage({ type: 'tab', tab });
    draw(`tab-${tab}`);
  };

  const kit = {
    badge, button, card, choice, clear, code, draft, draw: (focus, typing) => draw(focus, typing), duration, empty, failed: () => Boolean(model.error), field, go, granted, h, model: () => model, more, note, opened, plural, post, primary, removal, source, table, value, when
  };
  const workspace = window.moesisShared(kit);
  const coding = window.moesisAgents(kit);
  const providers = window.moesisProviders(kit);
  const skills = window.moesisSkills(kit);
  const wiki = window.moesisWiki(kit);
  const costs = () => [coding.comparison(), workspace.managed(model.managed)];

  // ---------- Page ----------
  function draw(focus, typing = false) {
    const caret = typing ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : undefined;
    const active = focus ?? document.activeElement?.id;
    const scroll = document.querySelector('main')?.scrollTop ?? 0;
    // Providers joins the list once there is one; until then the page of agents offers the first.
    const tabs = Object.entries(sections).filter(([id]) => id !== 'providers' || model?.ownProviders || model?.tab === id).map(([id, label]) => h('button', {
      type: 'button', role: 'tab', id: `tab-${id}`, 'aria-selected': String(model?.tab === id), tabindex: model?.tab === id ? '0' : '-1', onclick: () => go(id)
    }, label));
    const list = h('div', {
      class: 'tabs', role: 'tablist', 'aria-label': 'Engineering sections', onkeydown: event => {
        const move = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
        if (move) {
          event.preventDefault();
          const position = (tabs.indexOf(document.activeElement) + move + tabs.length) % tabs.length;
          tabs[position].focus();
          tabs[position].click();
        }
      }
    }, tabs);
    const views = { overview, wiki, architecture, checks, agents: coding.agents, skills, providers, shared: workspace.shared, machines: workspace.machines, history, reports, costs };
    const work = model?.project && window.moesisWork.notice(model.work, model.project, (action, project) => vscode.postMessage({ type: 'work', action, project }));
    const body = !model ? [] : !model.trusted ? [empty('Trust this workspace to let Moesis read its projects.')] : model.tab === 'providers' && model.providers ? views.providers() : model.tab === 'skills' && model.skills ? views.skills() : !model.project ? [model.error ? undefined : empty('Open a project folder to keep engineering records.')]
      : model.withheld ? [empty('This section compares saved records with the project’s files, which are read only for your active Free project. Reports, investigations and everything else you saved stay here to read.')]
        : Object.hasOwn(views, model.tab) && (model.tab === 'costs' || model[model.tab]) ? views[model.tab](model[model.tab]) : [];
    app.replaceChildren(
      h('header', { class: 'bar' }, h('img', { src: logo, alt: '', width: 22, height: 22 }), h('div', {}, h('h1', {}, 'Engineering'), model?.project && h('p', {}, model.project.name,
        model.revision?.commit && [' · ', code(model.revision.commit.slice(0, 10)), model.revision.branch ? ` on ${model.revision.branch}` : '', model.revision.dirty ? ' · uncommitted changes' : ''])), model && h('button', { type: 'button', class: 'quiet guide', id: 'open-guide', onclick: () => vscode.postMessage({ type: 'guide' }) }, 'How this works'), waiting && h('span', { class: 'progress', role: 'progressbar', 'aria-label': 'Reading the records' })),
      list, h('main', { role: 'tabpanel', 'aria-labelledby': `tab-${model?.tab}` }, work && h('div', { class: 'work-place' }, work), h('div', { role: 'status', 'aria-live': 'polite' }, model?.error && h('p', { class: 'message bad' }, model.error), model?.notice && h('p', { class: 'message good' }, model.notice)), body));
    document.querySelector('main').scrollTop = scroll;
    if (active)
      document.getElementById(active)?.focus({ preventScroll: true });
    if (caret)
      document.activeElement?.setSelectionRange?.(...caret);
  }

  window.addEventListener('message', event => {
    if (event.data?.type !== 'model')
      return;
    const previousTab = model?.tab;
    // A field being typed keeps its caret: its element is replaced, so the selection is put back.
    const typed = document.activeElement;
    const selection = typed?.tagName === 'TEXTAREA' || typed?.tagName === 'INPUT' && typed.type === 'text' ? [typed.selectionStart, typed.selectionEnd] : undefined;
    const incoming = event.data.model;
    const tab = typeof incoming?.tab === 'string' && Object.hasOwn(sections, incoming.tab) ? incoming.tab : 'overview';
    model = { ...incoming, tab };
    waiting = false;
    draw();
    if (selection && document.activeElement?.id === typed.id)
      document.activeElement.setSelectionRange(...selection);
    if (previousTab !== tab)
      document.querySelector('main').scrollTop = 0;
  });
  draw();
  vscode.postMessage({ type: 'ready' });
})();

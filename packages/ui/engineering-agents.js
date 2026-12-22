// Coding agents, the profiles that teams share, plans, and what Alphanso concludes from the records. The page supplies its
// own drawing tools as `kit`.
window.moesisAgents = kit => {
  'use strict';
  const { badge, button, card, choice, clear, code, draft, draw, duration, empty, field, go, granted, h, model, more, note, plural, post, primary, removal, source, table, value, when } = kit;
  const mark = (text, tone = 'plain') => h('span', { class: `badge ${tone}` }, text);
  const print = pin => code(pin.match(/.{1,8}/g).join(' '));
  const checkbox = (id, label, checked, change, disabled = false) => h('label', { class: 'check' }, h('input', { type: 'checkbox', id, checked, disabled, onchange: event => change(event.target.checked) }), label);
  const whole = number => Number(number).toLocaleString('en-US');
  const objective = (session, label, project = model().project.identity) => h('button', { type: 'button', class: 'link', onclick: () => post('objective', { target: project, session }) }, label);

  // ---------- Agents ----------
  const protocols = [['acp', 'Agent Client Protocol'], ['stream-json', 'JSON lines (stream-json)'], ['app-server', 'App server (JSON-RPC)']];

  function agentForm(existing) {
    const key = existing ? `agent-${existing.id}` : 'agent-new';
    const add = () => {
      post('addAgent', {
        ...(existing ? { agent: existing.id } : {}), label: value(`${key}-label`), protocol: document.getElementById(`${key}-protocol`).value, command: value(`${key}-command`),
        args: document.getElementById(`${key}-args`).value.split('\n').map(item => item.trim()).filter(Boolean)
      });
      clear(`${key}-label`, `${key}-command`, `${key}-args`, `${key}-protocol`, 'addingAgent');
    };
    const lines = h('textarea', { id: `${key}-args`, rows: 3, maxlength: 4000, spellcheck: 'false', placeholder: '--acp' });
    lines.value = draft[`${key}-args`] ?? existing?.args?.join('\n') ?? '';
    lines.addEventListener('input', () => {
      draft[`${key}-args`] = lines.value;
    });
    return h('div', { class: 'stack' }, h('div', { class: 'row' }, field(`${key}-label`, 'Name', { limit: 60, value: existing?.label, placeholder: 'My agent' }),
      field(`${key}-command`, 'Program', { limit: 1024, value: existing?.command, placeholder: 'my-agent', class: 'wide' }),
      choice(`${key}-protocol`, 'How it talks', protocols, { value: draft[`${key}-protocol`] ?? existing?.protocol ?? 'acp' })),
      h('label', { class: 'field full' }, h('span', {}, 'Arguments, one on each line (optional)'), lines),
      note('The agent starts with its own settings and account. Never type a key here.'), h('div', { class: 'actions' }, primary(`${key}-add`, existing ? 'Save' : 'Add agent', add)));
  }

  function installed(view) {
    return card('agents-here', 'Your coding agents', 'Each one works with its own account, model, tools and permissions. Moesis hands it your message and shows what it does.',
      view.here.length ? h('ul', { class: 'boundaries' }, view.here.map(item => h('li', {}, h('header', {}, h('h3', {}, item.label), mark(item.detail, item.detail === 'Ready' ? 'good' : 'plain'),
        item.added && removal(`agent-${item.id}`, item.label, () => post('removeAgent', { agent: item.id }))),
        item.added && more(`edit-${item.id}`, 'Change', () => agentForm(item))))) : empty('No coding agent was found on this computer. Install one, add the program that you use, or create a provider with your own key.'),
      view.missing.length > 0 && note('Also recognized once installed: ', view.missing.map(item => item.label).join(', '), '.'),
      h('div', { class: 'actions' }, button('agent-add', 'Add another agent', () => {
        draft.addingAgent = !draft.addingAgent;
        draw(draft.addingAgent ? 'agent-new-label' : 'agent-add');
      }), button('provider-create', 'Create provider', () => {
        draft.createProvider = true;
        go('providers');
      }, { title: 'Use a model with your own key, or a server on this computer' })), draft.addingAgent && agentForm());
  }

  function tools(view) {
    return card('agent-tools', 'Project knowledge for your agents', 'Local tools that an agent may call: search the project, read what depends on a file, earlier decisions, recorded checks and similar failures. They read the project and change nothing.',
      checkbox('offer-tools', 'Offer these tools to agents that Moesis starts', view.toolsOffered, on => post('offerTools', { on })),
      h('p', {}, 'For an agent that runs in a terminal or another window:'),
      h('div', { class: 'actions' }, button('copy-tools', 'Copy the tool server settings', () => post('copyTools')), button('copy-hook', 'Copy the activity hook', () => post('copyHook'))),
      note('The hook reports only which files the agent edits, so the map shows its work and Moesis sees when two agents edit the same file.'));
  }

  function activity(view) {
    if (!view.edits.length && !view.overlaps.length)
      return undefined;
    const byAgent = Object.entries(Object.groupBy(view.edits, item => item.agent));
    return card('agent-activity', 'Edited in the last half hour', undefined,
      view.overlaps.length > 0 && h('ul', { class: 'risks' }, view.overlaps.map(item => h('li', { class: 'failed' }, source(item.path), ` was edited by ${[...new Set(item.edits.map(edit => edit.agent))].join(' and ')}. Compare their changes before you keep both.`))),
      h('ul', { class: 'plain' }, byAgent.map(([agent, edits]) => h('li', {}, h('strong', {}, agent), ' ', edits.slice(0, 8).map(item => source(item.path)), edits.length > 8 && `and ${edits.length - 8} more`))));
  }

  // ---------- Plans ----------
  const planStates = { finished: 'Finished', ready: 'Starting', running: 'Running', stopped: 'Stopped', waiting: 'Waiting for a held agent' };
  const isGoing = plan => ['ready', 'running', 'waiting'].includes(plan?.state);

  function currentPlan(plan) {
    const going = isGoing(plan);
    const supervised = model().grants['agents.supervise'];
    return card('plan-now', `Plan: ${planStates[plan.state]}`, 'Agents take turns, so no two of them change the project at once.',
      h('ol', { class: 'boundaries' }, plan.steps.map((step, position) => h('li', {},
        h('header', {}, h('h3', {}, `${position + 1}. ${step.text}`), badge(step.state),
          going && supervised && ['queued', 'running'].includes(step.state) && button(`hold-${step.id}`, step.state === 'running' ? 'Stop this agent' : 'Hold', () => post('holdAgent', { step: step.id }), { label: `Hold step ${position + 1}` }),
          going && supervised && step.state === 'held' && !step.started && button(`release-${step.id}`, 'Continue', () => post('releaseAgent', { step: step.id }), { label: `Continue step ${position + 1}` })),
        h('p', { class: 'facts' }, step.agent, step.after.length ? ` · after ${step.after.map(text => `“${text.slice(0, 60)}”`).join(', ')}` : '', step.session && [' · ', objective(step.session, 'Open conversation')]),
        step.reason && h('p', {}, step.reason)))),
      going && h('div', { class: 'actions' }, button('plan-stop', 'Stop the plan', () => post('stopAgents'), { class: 'danger' })),
      going && !supervised && note('Holding a single agent is part of some plans. You can always stop the whole plan.'));
  }

  const blank = view => ({ id: crypto.randomUUID(), text: '', agent: view.planAgents[0]?.id ?? '', after: [] });
  function newPlan(view) {
    const steps = draft.planSteps ??= [blank(view)];
    const ready = steps.filter(item => item.text.trim() && item.agent);
    const row = (step, position) => {
      const input = h('textarea', { id: `step-${step.id}`, rows: 2, maxlength: 20000, placeholder: 'What this agent should do' });
      input.value = step.text;
      input.addEventListener('input', () => {
        const was = Boolean(step.text.trim());
        step.text = input.value;
        if (was !== Boolean(step.text.trim()))
          draw(input.id, true);
      });
      const earlier = steps.slice(0, position);
      return h('li', {}, h('div', { class: 'row' }, h('label', { class: 'field full' }, h('span', {}, `Step ${position + 1}`), input),
        choice(`step-agent-${step.id}`, 'Agent', view.planAgents.map(item => [item.id, item.label]), {
          value: step.agent, run: id => {
            step.agent = id;
          }
        }),
        earlier.length > 0 && h('fieldset', {}, h('legend', {}, 'Starts after'), earlier.map((other, at) => checkbox(`step-after-${step.id}-${at}`, `Step ${at + 1}`, step.after.includes(other.id), on => {
          step.after = on ? [...step.after, other.id] : step.after.filter(id => id !== other.id);
        }))),
        steps.length > 1 && button(`step-drop-${step.id}`, 'Remove', () => {
          draft.planSteps = steps.filter(item => item !== step).map(item => ({ ...item, after: item.after.filter(id => id !== step.id) }));
          draw('plan-add');
        }, { class: 'quiet', label: `Remove step ${position + 1}` })));
    };
    return granted('agents.orchestrate', 'plan-new', 'Several agents, one plan', () => [
      !view.planAgents.length ? empty('Add a coding agent first.') : h('ol', { class: 'boundaries' }, steps.map(row)),
      view.planAgents.length > 0 && note(button('plan-builder', 'Open the project builder', () => post('openBuilder'), { class: 'link' }), ' to plan across several projects and with tasks.'),
      view.planAgents.length > 0 && note('Each step opens its own conversation. A step starts only after those it waits for were completed, and every agent asks you for what its own settings require.'),
      view.planAgents.length > 0 && h('div', { class: 'actions' }, button('plan-add', 'Add a step', () => {
        const step = { ...blank(view), after: steps.length ? [steps.at(-1).id] : [] };
        steps.push(step);
        draw(`step-${step.id}`);
      }, { disabled: steps.length >= 20 }), primary('plan-start', `Start ${plural(ready.length, 'step')}`, () => {
        const ids = new Set(ready.map(item => item.id));
        post('startAgents', { steps: ready.map(({ after, agent, id, text }) => ({ id, agent, text: text.trim(), after: after.filter(other => ids.has(other)) })) });
        draft.planSent = ready[0].id;
      }, { disabled: !ready.length }))]);
  }

  // ---------- Team profiles ----------
  const origins = { 'agent-settings': 'The agent’s own settings', 'company-sso': 'Company sign-in', 'enterprise-gateway': 'Company gateway' };
  const directoryStates = { expired: ['Expired', 'warn'], invalid: ['Not readable', 'bad'], valid: ['Signed and current', 'good'] };

  function directory(item) {
    return h('li', {}, h('header', {}, h('h3', {}, item.organization ? `${item.team} · ${item.organization}` : item.team), mark(...directoryStates[item.state]), removal(`directory-${item.key}`, `the profiles of ${item.team}`, () => post('profilesRemove', { key: item.key }))),
      h('p', { class: 'facts' }, item.origin === 'file' ? 'From a file' : 'From your organization', ` · version ${item.revision}`, item.publishedBy && ` · published by ${item.publishedBy}`, item.expires && ` · valid until ${when(item.expires)}`),
      item.profiles.length > 0 && h('ul', { class: 'plain' }, item.profiles.map(profile => h('li', {}, h('strong', {}, profile.name), ' ', mark(profile.runtime), h('small', {}, `${profile.signIn} · alias ${profile.alias}`)))),
      more(`pin-${item.key}`, 'Fingerprint of the publisher’s key', () => h('p', {}, print(item.pin))));
  }

  function publisher(item) {
    const key = `publish-${item.organization.id}-${item.team.id}`;
    const profiles = draft[key] ??= item.profiles.map(({ alias, id, name, runtime, source: from }) => ({ alias, id, name, runtime, source: from }));
    const given = profiles.map(profile => ({ ...profile, id: profile.id || profile.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) }));
    const saved = JSON.stringify(item.profiles.map(({ alias, id, name, runtime, source: from }) => ({ alias, id, name, runtime, source: from })));
    const now = JSON.stringify(given);
    const complete = given.every(profile => profile.id && profile.name.trim() && profile.runtime.trim() && profile.alias.trim());
    const entry = (profile, position) => {
      const input = (name, label, placeholder) => {
        const id = `${key}-${position}-${name}`;
        const node = h('input', { id, type: 'text', maxlength: 63, placeholder, autocomplete: 'off', spellcheck: 'false' });
        node.value = profile[name];
        node.addEventListener('input', () => {
          profile[name] = node.value;
          draw(id, true);
        });
        return h('label', { class: 'field' }, h('span', {}, label), node);
      };
      return h('li', {}, h('div', { class: 'row' }, input('name', 'Name', 'Development'), input('runtime', 'Agent', 'agent-id'), input('alias', 'Alias that the agent or gateway resolves', 'development-default'),
        choice(`${key}-${position}-source`, 'Signs in with', Object.entries(origins), {
          value: profile.source, run: from => {
            profile.source = from;
            draw(`${key}-${position}-source`);
          }
        }), button(`${key}-${position}-drop`, 'Remove', () => {
          profiles.splice(position, 1);
          draw(`${key}-add`);
        }, { class: 'quiet', label: `Remove ${profile.name || 'this profile'}` })));
    };
    return h('li', {}, h('header', {}, h('h3', {}, `${item.team.name} · ${item.organization.name}`), item.published ? mark(`Version ${item.published.revision}`, 'good') : mark('Nothing published'),
      item.published && removal(`withdraw-${key}`, `the profiles of ${item.team.name} for everyone`, () => post('profilesWithdraw', { workspace: item.organization.id, team: item.team.id }), 'Withdraw')),
      item.published && h('p', { class: 'facts' }, `Valid until ${when(item.published.expiresAt)}`, item.published.publisher && ` · published by ${item.published.publisher}`),
      h('ul', { class: 'boundaries' }, profiles.map(entry)), h('div', { class: 'actions' }, button(`${key}-add`, 'Add a profile', () => {
        profiles.push({ alias: '', id: '', name: '', runtime: '', source: 'agent-settings' });
        draw(`${key}-${profiles.length - 1}-name`);
      }), primary(`${key}-send`, 'Sign and publish', () => {
        post('profilesPublish', { workspace: item.organization.id, team: item.team.id, profiles: given });
        delete draft[key];
      }, { disabled: !given.length || !complete || now === saved })));
  }

  function team(view) {
    const { directories, managed, otherKeys, refreshing, standing } = view.team;
    const chooseFiles = () => {
      post('profilesImport', { team: value('import-team'), pin: value('import-pin') });
    };
    return card('team-profiles', 'Profiles that your teams share', 'A profile names an agent and an alias. It carries no address, key or price, and it gives nobody access.',
      standing.message && h('p', { class: standing.state === 'denied' || standing.state === 'unavailable' ? 'note' : 'empty' }, standing.message),
      otherKeys.map(item => h('div', { class: 'preview' }, h('h3', {}, `${item.team} is now signed with another key`), h('p', {}, 'Ask the administrator for the new fingerprint by another way than this page, and compare it.'),
        h('p', {}, 'New: ', print(item.pin)), item.trusted && h('p', {}, 'Trusted until now: ', print(item.trusted)), h('div', { class: 'actions' }, button(`trust-${item.key}`, 'The fingerprints match, trust it', () => post('profilesTrust', { key: item.key, pin: item.pin }))))),
      directories.length > 0 && h('ul', { class: 'boundaries' }, directories.map(directory)),
      h('div', { class: 'actions' }, button('profiles-refresh', refreshing ? 'Checking…' : 'Check for changes', () => post('profilesRefresh'), { disabled: refreshing })),
      managed.length > 0 && h('div', { class: 'stack' }, h('h3', {}, 'Teams whose profiles you publish'), h('ul', { class: 'boundaries' }, managed.map(publisher))),
      more('profiles-import', 'Import signed files', () => h('div', { class: 'stack' }, h('div', { class: 'row' }, field('import-team', 'Team', { limit: 63, placeholder: 'platform' }), field('import-pin', 'Fingerprint of the publisher’s key', { limit: 100, placeholder: 'From your administrator', class: 'wide' })),
        note('You then choose the directory, its signature and the public key.'), h('div', { class: 'actions' }, button('import-choose', 'Choose files…', chooseFiles)))));
  }

  /** The profiles of the developer's own providers, which answer in the same conversations as the agents above. */
  function ownProfiles(view) {
    return (view.profiles.length > 0 || view.allowed.length > 0) && card('own-profiles', 'Your providers', 'Work profiles that use your own keys. Choose one in the agent list of any conversation.',
      view.profiles.length > 0 && h('ul', { class: 'boundaries' }, view.profiles.map(item => h('li', {}, h('header', {}, h('h3', {}, item.label), mark(item.available ? 'Configured' : 'Key missing', item.available ? 'good' : 'warn')), h('p', { class: 'facts' }, item.detail)))),
      h('div', { class: 'actions' }, button('open-providers', 'Open Providers', () => go('providers'))),
      view.allowed.length > 0 && more('allowed-commands', `${plural(view.allowed.length, 'command')} that they run here without asking`, () => h('ul', { class: 'plain' }, view.allowed.map((command, position) => h('li', {}, code(command), ' ', button(`command-forget-${position}`, 'Ask again', () => post('commandForget', { command }), { class: 'quiet', label: `Ask again before ${command}` }))))));
  }

  function agents(view) {
    if (draft.planSent && view.plan?.steps.some(step => step.id === draft.planSent))
      clear('planSent', 'planSteps');
    return [view.plan && currentPlan(view.plan), installed(view), ownProfiles(view), activity(view), tools(view), model().grants['agents.orchestrate'] && !isGoing(view.plan) && newPlan(view), view.team && team(view)];
  }

  // ---------- What Alphanso concludes ----------
  function review(id, title, about, content) {
    const { reviews } = model();
    return card(id, title, about, reviews?.pending && h('p', { class: 'empty', role: 'status' }, 'Alphanso is reading the project and its records.'), reviews?.error && h('p', { class: 'message bad' }, reviews.error, ' ', button(`${id}-again`, 'Read again', () => post('reviewAgain'), { class: 'link' })),
      !reviews?.pending && !reviews?.error && !reviews && empty('Nothing was read yet.'), reviews?.[{ outside: 'dependencies', owners: 'owners', processing: 'processing', lessons: 'lessons', comparison: 'comparison' }[id]] && content(reviews));
  }

  function ownership(view) {
    const add = () => {
      post('addOwner', { folder: value('owner-folder'), team: value('owner-team') });
      clear('owner-folder', 'owner-team');
    };
    return review('owners', 'Teams and their parts', 'Who answers for each part. Reports name the teams that a change reaches.', ({ owners }) => [
      h('p', { class: 'facts' }, owners.file ? ['Read from ', source(owners.file), owners.unread ? `. ${plural(owners.unread, 'line')} could not be understood.` : ''] : 'This project has no owners file.'),
      !owners.parts.some(item => item.teams.length) ? empty('No part has an owner yet. Set one here, or add an owners file to the project.') : table('Owners of each part', ['Part', 'Files', 'Teams'], owners.parts.slice(0, 80).map(item => [item.part, whole(item.files), h('span', {}, item.teams.length ? item.teams.map(team => mark(team)) : mark('Nobody', 'warn'))])),
      view.owners.length > 0 && h('ul', { class: 'plain' }, view.owners.map(item => h('li', {}, code(item.folder || 'Whole project'), ` belongs to ${item.team} `, removal(`owner-${item.folder}`, `the owner of ${item.folder || 'the project'}`, () => post('removeOwner', { folder: item.folder }))))),
      h('div', { class: 'row' }, field('owner-folder', 'Folder or file', { limit: 1024, placeholder: 'apps/desktop' }), field('owner-team', 'Team', { limit: 100, placeholder: '@company/desktop', run: add }), button('owner-add', 'Set the owner', add))]);
  }

  function outside() {
    return review('outside', 'Outside packages', 'What the project leans on, where, and what could take its place. Replacing one is your decision.', ({ dependencies }) => [
      dependencies.packages.length ? table('Outside packages', ['Package', 'Used in', 'Alternative'], dependencies.packages.slice(0, 40).map(item => [
        [h('strong', {}, item.name), ' ', !item.declared && mark('Not declared', 'warn'), item.names.length > 0 && h('small', {}, item.names.slice(0, 6).join(', '), item.names.length > 6 && ` and ${item.names.length - 6} more`)],
        [`${plural(item.files, 'file')} in ${plural(item.components, 'part')}`, item.examples[0] && h('div', {}, source(item.examples[0].path, item.examples[0].line))],
        item.alternative ? [h('strong', {}, item.alternative.use), h('small', {}, item.alternative.reason)] : '—'])) : empty('No saved file imports an outside package.'),
      dependencies.total > Math.min(40, dependencies.packages.length) && note(`${whole(dependencies.total)} in total. The most used are shown.`),
      dependencies.overlapping.length > 0 && h('div', {}, h('h3', {}, 'Several packages for one job'), h('ul', { class: 'plain' }, dependencies.overlapping.map(item => h('li', {}, `${item.purpose}: `, item.names.map(name => [code(name), ' ']))))),
      dependencies.unused.length > 0 && more('unused-packages', `${plural(dependencies.unused.length, 'declared package')} that no saved file imports`, () => h('ul', { class: 'plain' }, dependencies.unused.map(item => h('li', {}, code(item.name), ' in ', source(item.manifest)))))]);
  }

  function processing() {
    return review('processing', 'Where the time goes', 'Measured by the checks that Moesis ran, and by what each file makes stale.', ({ processing: { chain, checks, repeatedMs, wide } }) => [
      repeatedMs > 0 && h('p', {}, h('strong', {}, duration(repeatedMs)), ' went to checks that ran again on exactly the same files after they had passed.'),
      checks.length ? table('Time of each check', ['Check', 'Runs', 'Typical time', 'Total', 'Known result repeated'], checks.slice(0, 20).map(item => [item.label, whole(item.runs),
      [duration(item.medianMs), item.trend !== undefined && Math.abs(item.trend) >= .1 && mark(`${Math.round(Math.abs(item.trend) * 100)}% ${item.trend > 0 ? 'slower' : 'faster'} lately`, item.trend > 0 ? 'warn' : 'good')], duration(item.totalMs), item.repeated ? `${plural(item.repeated, 'run')} · ${duration(item.repeatedMs)}` : '—'])) : empty('No finished check is on record yet, so there is no time to compare.'),
      wide.length > 0 && h('div', {}, h('h3', {}, 'Files that make the most work stale'), table('Files with wide effects', ['File', 'Files that depend on it', 'Parts', 'Tests'], wide.map(item => [source(item.path), whole(item.dependents), whole(item.components), whole(item.tests)]))),
      chain && chain.steps.length > 1 && h('div', {}, h('h3', {}, 'Longest chain of parts'), h('p', {}, chain.steps.map((step, position) => [position > 0 && ' → ', h('strong', {}, step.component), step.durationMs !== undefined && ` ${duration(step.durationMs)}`])),
        note(chain.complete ? `At least ${duration(chain.measuredMs)} even when everything else is built at the same time.` : 'These parts wait for each other. Splitting one of them shortens every build of the last.')),
      chain?.circular.length > 0 && note('These parts depend on each other in a circle, so they cannot be built in order: ', chain.circular.join(', '), '.')]);
  }

  function lessons() {
    return review('lessons', 'Patterns in earlier work', 'Counted from what agents changed and from recorded runs, never from an answer.', ({ lessons: list }) => list.length
      ? h('ul', { class: 'plain' }, list.map(item => h('li', {}, item.text, ' ', source(item.path)))) : empty('No change was taken back, repeated or followed by the same failure yet.'));
  }

  const outcomes = { completed: 'Completed', failed: 'Failed', limit: 'Limit reached', 'not-sent': 'Not sent', open: 'Running', refused: 'Refused', 'sign-in': 'Needs sign-in', stopped: 'Stopped', unknown: 'Outcome unknown' };
  const money = cost => cost === undefined ? 'Not reported' : `$${cost.toFixed(cost < 1 ? 4 : 2)}`;
  function comparison() {
    if (!model().grants['cost.analysis'])
      return granted('cost.analysis', 'comparison', 'Your coding agents compared');
    return review('comparison', 'Your coding agents compared', 'What the agents reported about themselves, and what later work took back. A cost appears only when the agent reported it.', ({ comparison: { agents: list, pairs } }) => [
      list.length ? table('Agents', ['Agent', 'Messages', 'Completed', 'Typical time', 'Files changed', 'Taken back later', 'Tokens', 'Cost'], list.map(item => [h('strong', {}, item.label), whole(item.messages), [`${item.completed} of ${item.messages - item.unknown}`, item.unknown > 0 && h('small', {}, `${item.unknown} with an unknown outcome`)],
      duration(item.medianMs), whole(item.changedFiles), whole(item.undone), item.inputTokens === undefined ? 'Not reported' : `${whole(item.inputTokens)} in · ${whole(item.outputTokens ?? 0)} out`,
      [money(item.costUsd), item.costUsd !== undefined && item.costed < item.messages && h('small', {}, `for ${item.costed} of ${item.messages} messages`)]])) : empty('No agent has worked here yet.'),
      pairs.length > 0 ? h('div', {}, h('h3', {}, 'The same message to several agents'), h('ul', { class: 'boundaries' }, pairs.slice(0, 20).map(pair => h('li', {}, objective(pair.session, 'Open conversation'), table('One message to several agents', ['Agent', 'Outcome', 'Time', 'Files changed', 'Tokens', 'Cost'], pair.runs.map(run => [run.agent, outcomes[run.outcome] ?? run.outcome, duration(run.elapsedMs), run.changedFiles ?? '—', run.tokens === undefined ? 'Not reported' : whole(run.tokens), money(run.costUsd)]))))))
        : list.length > 1 && note('Only the same message sent from the same saved files compares agents fairly. There is no such pair yet.')]);
  }

  // ---------- Signed reports of an independent verifier ----------
  const results = { FAIL: ['Failed', 'bad'], PARTIAL: ['Passed in part', 'warn'], PASS: ['Passed', 'good'], UNVERIFIED: ['Not verified', 'warn'] };
  const rows = { fail: ['Not met', 'bad'], pass: ['Met', 'good'], unknown: ['No evidence', 'warn'] };
  function verdicts(view) {
    return card('verdicts', 'Reports of an independent verifier', 'Somebody who did not do the work checks it and signs the result. It counts only for exactly the files that were checked.',
      view.verdicts.length ? h('ul', { class: 'boundaries' }, view.verdicts.map(item => h('li', {}, h('header', {}, h('h3', {}, item.task || 'Signed report'), mark(...results[item.result]), !item.current && mark('For other files than now', 'warn'), removal(item.id, 'this report', () => post('removeVerdict', { id: item.id }))),
        h('p', {}, item.reason), item.next && h('p', { class: 'facts' }, `Next: ${item.next}`),
        item.rows.length > 0 && more(`verdict-${item.id}`, plural(item.rows.length, 'criterion', 'criteria'), () => h('ul', { class: 'plain' }, item.rows.map(row => h('li', {}, code(row.id), ' ', mark(...rows[row.outcome]), row.core && mark('Decides alone'), row.next && h('small', {}, row.next))))),
        h('p', { class: 'facts' }, `Imported ${when(item.importedUtc)}`, item.verifier && [' · verifier ', code(item.verifier.slice(0, 16))])))) : empty('No signed report was imported.'),
      h('div', { class: 'row' }, field('verdict-pin', 'Fingerprint of the verifier’s key', { limit: 100, class: 'wide', placeholder: 'Received from the verifier' }), primary('verdict-import', 'Choose the four files…', () => post('importVerdict', { pin: value('verdict-pin') }))),
      note('The plan, the report, its signature and the public key. These files are identified now as ', code(view.identity.slice(0, 16)), '.'));
  }

  return { agents, comparison, lessons, outside, ownership, processing, verdicts };
};

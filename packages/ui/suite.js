/** Rebase only newer local input onto this exact committed interpretation, never a later
 * model publication. Missing or failed receipts retain the original compare-and-set base. */
function acknowledgeEngineeringIntentDraft(drafts, submission, message) {
  if (!submission || submission.requestId !== message.requestId)
    return 'unrelated';
  if (message.error)
    return 'failed';
  const reference = message.committedIntentReference;
  if (!Object.hasOwn(message, 'committedIntentReference') || !(reference === null || typeof reference === 'string' && /^[a-f0-9]{64}$/.test(reference)))
    return 'unqualified';
  const current = drafts[submission.formId];
  if (current && JSON.stringify(current) === JSON.stringify(submission.values))
    delete drafts[submission.formId];
  else if (current)
    current.expectedCorrection = reference ?? '';
  return 'committed';
}
/** Older unsolicited refreshes cannot erase a newer status. A delayed request receipt
 * must still reach draft acknowledgement even when its model publication is older. */
function acceptSuitePublication(message, lastSequence) {
  return !Number.isSafeInteger(message.sequence) || message.sequence >= lastSequence || typeof message.requestId === 'string' && message.requestId.length > 0;
}
(() => {
  'use strict';
  const host = acquireVsCodeApi();
  const saved = host.getState() || {};
  let model;
  let lastSequence = 0;
  let selectedTaskId = saved.selectedTaskId;
  const initialTaskId = document.body.dataset.initialTaskId;
  let requestedTaskId = initialTaskId ? decodeURIComponent(initialTaskId) : undefined;
  let page = initialTaskId ? 'tasks' : saved.page || document.body.dataset.section || 'tasks';
  const drafts = saved.drafts || {};
  let discardSelection;
  let recoveryUnavailable = false;
  let pending = false;
  let submittedNote;
  let submittedIntent = saved.submittedIntent;
  let tasksBeforeObjective;
  let requestFocus;
  const element = id => document.getElementById(id);
  const text = (tag, content, className) => {
    const node = document.createElement(tag);
    node.textContent = content;
    if (className)
      node.className = className;
    return node;
  };
  const state = () => {
    try {
      host.setState({ page, selectedTaskId, drafts, submittedIntent, appearance: document.body.dataset.appearance || 'system' });
      recoveryUnavailable = false;
    }
    catch {
      recoveryUnavailable = true;
      element('status').textContent = 'Local draft recovery storage is unavailable. Current input remains in this view; save or copy meaningful edits before closing it.';
      element('status').dataset.error = 'true';
    }
  };
  function send(action, fields = {}) {
    if (pending && !['ready', 'refresh'].includes(action))
      return;
    const id = crypto.randomUUID();
    const focused = document.activeElement;
    if (focused?.form && !focused.id)
      focused.id = `submit-${focused.form.getAttribute('id')}`;
    requestFocus = { requestId: id, controlId: focused?.id };
    pending = true;
    for (const button of document.querySelectorAll('button[type="submit"]'))
      button.disabled = true;
    element('status').textContent = 'Working locally…';
    if (action === 'read-context') {
      if (focused?.tagName === 'BUTTON')
        focused.disabled = true;
      const status = element('status');
      status.tabIndex = -1;
      status.focus({ preventScroll: true });
    }
    if (action.startsWith('work-package-')) {
      for (const identity of ['work-package-template', 'work-package-review'])
        element(identity).disabled = true;
      const status = element('work-package-status');
      status.textContent = 'Opening native work package controls. Task creation requires a complete review.';
      status.focus({ preventScroll: true });
    }
    if (action === 'note')
      submittedNote = { requestId: id, formId: `note-${fields.taskId}`, text: fields.text };
    if (action === 'task-intent') {
      const formId = `intent-${fields.taskId}`;
      submittedIntent = { requestId: id, formId, values: structuredClone(drafts[formId]) };
      state();
    }
    host.postMessage({ protocolVersion: 1, id, expectedRevision: model?.revision || 0, action, ...fields });
  }

  const pages = ['tasks', 'tools', 'activity'];
  function showPage(next) {
    // Providers, work profiles and budgets are gone from the product, and an address of an earlier version opens the tasks.
    page = pages.includes(next) ? next : 'tasks';
    document.body.dataset.activePage = page;
    for (const button of document.querySelectorAll('[data-page]')) {
      const current = button.dataset.page === page;
      button.setAttribute('aria-current', current ? 'page' : 'false');
      element(button.dataset.page).hidden = !current;
    }
    state();
  }

  function button(label, run, disabled = false, reason) {
    const control = text('button', label);
    control.type = 'button';
    control.disabled = disabled;
    if (reason)
      control.title = reason;
    control.addEventListener('click', run);
    return control;
  }

  function listItem(title, detail) {
    const item = document.createElement('li');
    item.append(text('strong', title), text('p', detail, 'muted'));
    return item;
  }

  function formValues(form) {
    return Object.fromEntries([...form.elements].filter(control => control.name).map(control => [control.name, control.type === 'checkbox' ? control.checked : control.type === 'select-multiple' ? [...control.selectedOptions].map(option => option.value) : control.value]));
  }

  function restore(form, values) {
    if (!values)
      return;
    for (const control of form.elements)
      if (control.name && Object.hasOwn(values, control.name)) {
        if (control.type === 'checkbox')
          control.checked = values[control.name] === true;
        else if (control.type === 'select-multiple')
          for (const option of control.options)
            option.selected = Array.isArray(values[control.name]) && values[control.name].includes(option.value);
        else if (control.value !== values[control.name])
          control.value = values[control.name];
      }
  }

  function remember(form) {
    const formId = form.getAttribute('id'), values = formValues(form);
    drafts[formId] = values;
    state();
  }

  function fields(form) {
    return formValues(form);
  }

  function renderTasks() {
    if (requestedTaskId && model.tasks.some(task => task.id === requestedTaskId)) {
      selectedTaskId = requestedTaskId;
      requestedTaskId = undefined;
    }
    // An objective created on this page opens, so that its buttons never act on the one shown before.
    if (tasksBeforeObjective && model.activeTaskId && !tasksBeforeObjective.has(model.activeTaskId)) {
      selectedTaskId = model.activeTaskId;
      tasksBeforeObjective = undefined;
    }
    if (!model.tasks.some(task => task.id === selectedTaskId))
      selectedTaskId = model.activeTaskId || model.tasks.at(-1)?.id;
    const list = element('task-list');
    list.replaceChildren();
    for (const task of model.tasks) {
      const item = document.createElement('li');
      const control = button(`${task.objective} · ${task.state}`, () => {
        selectedTaskId = task.id;
        renderTask();
        renderTasks();
        state();
      });
      control.dataset.taskId = task.id;
      control.setAttribute('aria-current', String(task.id === selectedTaskId));
      item.append(control);
      list.append(item);
    }
    if (!model.tasks.length)
      list.append(text('li', 'No objectives in this workspace yet.'));
    element('workspace-context').textContent = model.source
      ? `Source in focus: ${model.source.name}` : 'Explore the workspace or return to an objective.';
    element('source-scope').textContent = model.source ? `Source scope: ${model.source.name} · document v${model.source.version}` : 'Open a source file to use it for this objective.';
    element('objective-form').querySelector('[type="submit"]').disabled = !model.source || pending;
    const prerequisite = element('objective-form').elements.namedItem('prerequisite');
    const previous = prerequisite.value || drafts['objective-form']?.prerequisite || '';
    prerequisite.replaceChildren(new Option('Independent task', ''), ...model.tasks.map(task => new Option(`${task.objective} · ${task.state}`, task.id)));
    prerequisite.value = previous;
    renderTask();
  }

  function renderEngineeringStrategy(container, task) {
    const assessment = task.engineeringIntent;
    const section = document.createElement('section');
    section.setAttribute('aria-label', 'Engineering strategy');
    section.append(text('h3', 'Engineering strategy'));
    if (assessment?.status !== 'provisional') {
      section.append(text('p', assessment?.reason || 'Strategy assessment is unavailable.'));
      container.append(section);
      return;
    }
    section.append(text('p', `Provisional · ${assessment.source === 'developer-correction' ? 'developer classification' : 'automatic lexical assessment'}`),
      text('p', 'Advisory guidance only. Saving this interpretation does not change permissions, worker inputs, approvals, required acceptance or recorded evidence.', 'muted'));
    const steps = document.createElement('ol');
    for (const step of assessment.strategySteps)
      steps.append(text('li', step));
    section.append(steps);
    section.append(text('p', `Suggested checks: ${assessment.suggestedEvidence.join(', ') || 'none inferred'}. Required acceptance remains separately listed.`));
    const gaps = document.createElement('ul');
    for (const gap of [...assessment.unknowns, ...assessment.limits])
      gaps.append(text('li', gap));
    section.append(gaps);
    const form = document.createElement('form');
    form.id = `intent-${task.id}`;
    const base = document.createElement('input');
    base.type = 'hidden';
    base.name = 'expectedCorrection';
    base.value = task.intentCorrectionReference ?? '';
    form.append(base);
    const choices = model.engineeringIntentChoices;
    for (const [group, title] of [['objectives', 'Objectives'], ['deliverables', 'Deliverables'], ['impacts', 'Possible impact areas']]) {
      const fieldset = document.createElement('fieldset');
      fieldset.append(text('legend', title));
      for (const value of choices[group]) {
        const label = document.createElement('label'), input = document.createElement('input');
        input.type = 'checkbox';
        input.name = `${group}:${value}`;
        input.id = `intent-${task.id}-${group}-${value}`;
        input.checked = assessment[group].includes(value);
        input.disabled = task.state === 'cancelled';
        label.append(input, document.createTextNode(value));
        fieldset.append(label);
      }
      form.append(fieldset);
    }
    const initialValues = formValues(form);
    restore(form, drafts[form.id]);
    const status = text('p', '', 'muted');
    status.id = `intent-status-${task.id}`;
    status.setAttribute('role', 'status');
    form.append(status);
    const save = text('button', 'Save interpretation');
    save.type = 'submit';
    save.id = `intent-save-${task.id}`;
    const automatic = button('Use automatic interpretation', () => {
      remember(form);
      send('task-intent', { taskId: task.id, correction: null, expectedCorrection: base.value || null });
    });
    automatic.id = `intent-automatic-${task.id}`;
    const reload = button('Reload saved interpretation', () => {
      remember(form);
      discardSelection = { kind: 'intent', formId: form.id, values: JSON.stringify(drafts[form.id]), trigger: reload };
      element('configuration-discard-heading').textContent = 'Discard local interpretation changes?';
      element('configuration-discard-detail').textContent = 'Replace only this local interpretation draft with the latest saved classification? Stored tasks, permissions and evidence stay intact. This does not undo an earlier submitted save.';
      element('configuration-discard-dialog').showModal();
      element('configuration-discard-cancel').focus();
    });
    reload.id = `intent-reload-${task.id}`;
    const update = () => {
      const values = formValues(form), selected = group => choices[group].filter(value => values[`${group}:${value}`]);
      save.disabled = pending || task.state === 'cancelled' || !selected('objectives').length || !selected('deliverables').length;
      automatic.disabled = pending || task.state === 'cancelled' || !base.value;
      reload.disabled = pending || !Object.hasOwn(drafts, form.id);
      status.textContent = base.value !== (task.intentCorrectionReference ?? '') ? 'Saved interpretation changed. Your local draft is preserved; reload saved interpretation or review the conflict before saving.' :
        Object.hasOwn(drafts, form.id) ? 'Local interpretation draft is preserved until saved or explicitly discarded.' : 'No local interpretation changes.';
    };
    form.addEventListener('input', () => {
      const values = formValues(form);
      if (JSON.stringify(values) === JSON.stringify(initialValues) && submittedIntent?.formId !== form.id) {
        delete drafts[form.id];
        state();
      }
      else
        remember(form);
      update();
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      remember(form);
      const values = formValues(form);
      send('task-intent', {
        taskId: task.id, expectedCorrection: base.value || null, correction: {
          schemaVersion: 1,
          ...Object.fromEntries(['objectives', 'deliverables', 'impacts'].map(group => [group, choices[group].filter(value => values[`${group}:${value}`])]))
        }
      });
    });
    form.append(save, automatic, reload);
    update();
    section.append(form);
    container.append(section);
  }

  const scopeOpenByTask = new Map();
  function renderTask() {
    const container = element('task-detail');
    const task = model.tasks.find(candidate => candidate.id === selectedTaskId);
    if (!task) {
      container.replaceChildren(text('h2', 'No objective selected'), text('p', 'Review a source file to start, or choose an objective from the list.', 'muted'));
      return;
    }
    // Background receipts must not replace a focused draft editor or lose its selection.
    const focused = container.contains(document.activeElement) ? document.activeElement.id : undefined;
    const selection = focused && 'selectionStart' in document.activeElement ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : undefined;
    const heading = text('h2', task.objective);
    heading.id = `task-heading-${task.id}`;
    heading.tabIndex = -1;
    container.replaceChildren(heading, text('p', `${task.policy} · ${task.state}`, 'state'), text('p', task.reason || 'Record a plan and inspect current native facts.'));
    const scope = document.createElement('dl');
    for (const [label, value] of [['Source', task.snapshot.uri], ['Effects', task.authority.actions.join(', ')], ['Network', task.authority.egress], ['Analysis target', task.snapshot.analysisTarget], ['Source SHA-256', task.snapshot.sourceSha256]])
      scope.append(text('dt', label), text('dd', value));
    if (task.workPackage)
      scope.append(text('dt', 'Work package'), text('dd', `${task.workPackage.id} · ${task.workPackage.key}`));
    if (task.workPackage) {
      const group = document.createElement('nav');
      group.setAttribute('aria-label', 'Work package tasks');
      for (const member of model.tasks.filter(candidate => candidate.workPackage?.id === task.workPackage.id)) {
        const control = button(`${member.workPackage.key}: ${member.objective} · ${member.state}`, () => {
          selectedTaskId = member.id;
          renderTasks();
          state();
          const heading = element('task-detail').querySelector('h2');
          if (heading) {
            heading.tabIndex = -1;
            heading.focus({ preventScroll: true });
          }
        });
        control.id = `work-package-task-${member.id}`;
        control.setAttribute('aria-current', member.id === task.id ? 'page' : 'false');
        group.append(control);
      }
      container.append(group);
    }
    const scopeDetails = document.createElement('details');
    scopeDetails.append(text('summary', 'Source and authority'), scope);
    const previousScope = scopeOpenByTask.get(task.id);
    if (previousScope)
      scopeDetails.open = true;
    scopeDetails.addEventListener('toggle', () => {
      scopeOpenByTask.set(task.id, scopeDetails.open);
    });
    container.append(scopeDetails);
    renderEngineeringStrategy(container, task);
    const verification = model.workers?.tasks?.[task.id];
    if (verification) {
      const workerState = text('p', `Verification worker · ${verification.state}: ${verification.reason}`);
      workerState.id = `verification-worker-status-${task.id}`;
      workerState.setAttribute('role', 'status');
      const retry = button('Retry compiler verification', () => send('worker-retry', { taskId: task.id }), pending || !verification.canRetry,
        verification.canRetry ? undefined : verification.reason);
      retry.id = `verification-worker-retry-${task.id}`;
      retry.setAttribute('aria-describedby', workerState.id);
      container.append(text('h3', 'Verification worker'), workerState, retry);
    }
    const readContext = task.workspace?.readContext || [];
    container.append(text('h3', 'Selected read context'), text('p', readContext.length ?
      `${readContext.length}/3 reviewed files · ${readContext.reduce((sum, reference) => sum + reference.byteLength, 0)}/16384 bytes. Changed or unsaved files require a native refresh before model work.` :
      'No additional files selected. Review up to three saved UTF8 files as read input; source edits remain scoped to this objective.', 'muted'));
    if (readContext.length) {
      const references = document.createElement('ul');
      for (const reference of readContext)
        references.append(listItem(reference.uri, `${reference.byteLength} bytes · SHA-256 ${reference.sourceSha256}`));
      container.append(references);
    }
    const contextReview = button('Review read context', () => send('read-context', { taskId: task.id }), pending || task.state === 'cancelled' || !task.authority.actions.includes('inspect'));
    contextReview.id = `read-context-${task.id}`;
    container.append(contextReview);
    if (task.blockers?.length)
      container.append(text('p', `Waiting for: ${task.blockers.map(id => model.tasks.find(candidate => candidate.id === id)?.objective || id).join(', ')}`, 'state'));
    if (task.prerequisites?.length) {
      const dependencies = text('div', '', 'actions');
      for (const id of task.prerequisites)
        dependencies.append(button(`Prerequisite: ${model.tasks.find(candidate => candidate.id === id)?.objective || id}`, () => {
          selectedTaskId = id;
          renderTasks();
          state();
        }));
      container.append(dependencies);
    }
    const inactive = ['paused', 'cancelled'].includes(task.state) || task.blockers?.length > 0;
    const actions = text('div', '', 'actions');
    const taskAction = action => send(action, { taskId: task.id });
    actions.append(button('Open source', () => taskAction('source')), button('Evidence JSON', () => taskAction('inspect')),
      button('Acceptance report', () => taskAction('acceptance-report'), false, 'Lists each required check, its state and the saved evidence behind it. Included in Moesis Pro and above.'),
      button('Inspect affected objectives', () => taskAction('impact'), false, 'Trace saved task dependencies and verification gaps; source semantics and UI impact remain explicitly incomplete'),
      button('Inspect editor context', () => taskAction('facts'), inactive || task.state === 'review-ready'),
      button('Compiler check', () => taskAction('check'), inactive || task.compilerMissing || !task.requiredEvidence.includes('compiler')),
      button('Propose source change', () => taskAction('propose'), inactive || task.state === 'review-ready' || !task.authority.actions.includes('edit')),
      button(task.policy === 'plan' ? 'Accept saved plan' : 'Record source review', () => taskAction('review'), inactive || task.state === 'review-ready'),
      button(task.state === 'paused' ? 'Resume' : 'Pause', () => taskAction(task.state === 'paused' ? 'resume' : 'pause'), task.state === 'cancelled'),
      button('Cancel task', () => taskAction('cancel'), task.state === 'cancelled'));
    container.append(actions);
    if (task.compilerMissing)
      container.append(text('p', 'This objective requires a compiler check, and no compiler adapter is active for this file. No result is recorded, so this requirement stays open.', 'state'));
    // Tests are named only for an objective that requires them, and a missing adapter is said plainly, never as a result.
    if (task.tests?.state === 'unavailable')
      container.append(text('p', task.tests.reason, 'state'));
    renderAgentWork(container, task);
    container.append(text('h3', 'Acceptance'));
    const conditions = document.createElement('ul');
    for (const condition of task.conditions)
      conditions.append(text('li', `${condition.kind}: ${condition.state}`));
    container.append(conditions);
    const facts = model.facts?.[task.id];
    const impact = model.impacts?.[task.id];
    if (impact) {
      const detail = document.createElement('details');
      detail.append(text('summary', `Affected objectives · ${impact.stale ? 'stale; inspect again' : 'current task snapshot'} · ${impact.impacted.length} objectives`));
      detail.append(text('p', 'What-if source-change recommendations from saved task links. These are not compiler dependencies, execution permissions or completed verification.', 'muted'));
      detail.append(text('p', `${impact.incomplete ? 'Coverage incomplete' : 'Declared graph coverage available'} · ${impact.missingWorkflows} missing or unavailable check workflows${impact.truncated ? ' · traversal boundary reached' : ''}`, 'state'));
      const affected = document.createElement('ul');
      for (const entry of impact.impacted.slice(0, 24)) {
        const item = document.createElement('li');
        const names = entry.path.map(id => model.tasks.find(candidate => candidate.id === id)?.objective || id);
        item.append(text('span', `${names.join(' → ')} · dependency depth ${entry.depth}`));
        affected.append(item);
      }
      detail.append(affected);
      if (impact.impacted.length > 24)
        detail.append(text('p', `${impact.impacted.length - 24} more objectives appear in the complete read-only JSON report.`));
      const checks = document.createElement('ul');
      for (const kind of ['compiler', 'tests', 'visual', 'interaction', 'review', 'plan']) {
        const entries = impact.checks.filter(entry => entry.kind === kind);
        if (entries.length)
          checks.append(text('li', `${kind}: ${entries.length} recommendations; ${entries.filter(entry => entry.state === 'adapter-advertised').length} advertised workflows. No result is accepted by inspection.`));
      }
      detail.append(checks);
      for (const gap of impact.gaps)
        detail.append(text('p', gap, 'muted'));
      container.append(detail);
    }
    if (facts) {
      const detail = document.createElement('details');
      detail.append(text('summary', `Native context · ${facts.stale ? 'stale source' : 'current snapshot'} · line ${facts.position.line + 1}`));
      for (const documentation of facts.hover)
        detail.append(text('pre', documentation));
      if (!facts.hover.length)
        detail.append(text('p', 'No hover at this position. Select a symbol in the source editor and inspect again.'));
      detail.append(text('h3', 'Native document symbols'), text('pre', facts.outline.map(symbol => `${symbol.name} · line ${symbol.line + 1}`).join('\n') || 'No symbols returned'), text('h3', 'Compiler project facts'), text('pre', JSON.stringify(facts.project, null, 2)));
      container.append(detail);
    }
    const planForm = document.createElement('form');
    planForm.id = `plan-${task.id}`;
    const planLabel = text('label', 'Actionable plan');
    const planInput = document.createElement('textarea');
    planInput.name = 'text';
    planInput.id = `plan-input-${task.id}`;
    planInput.rows = 6;
    planInput.maxLength = 32000;
    planInput.required = true;
    planInput.value = task.workspace?.plan || '';
    planLabel.append(planInput);
    const savePlan = text('button', 'Save plan');
    savePlan.type = 'submit';
    savePlan.disabled = pending || task.state === 'cancelled';
    planForm.append(planLabel, savePlan);
    planForm.addEventListener('input', () => remember(planForm));
    restore(planForm, drafts[planForm.getAttribute('id')]);
    planForm.addEventListener('submit', event => {
      event.preventDefault();
      send('plan', { taskId: task.id, text: planInput.value });
    });
    container.append(planForm);
    const noteForm = document.createElement('form');
    noteForm.id = `note-${task.id}`;
    const noteLabel = text('label', 'Developer observation or decision');
    const noteInput = document.createElement('textarea');
    noteInput.name = 'text';
    noteInput.id = `note-input-${task.id}`;
    noteInput.rows = 3;
    noteInput.required = true;
    noteInput.maxLength = 32000;
    noteLabel.append(noteInput);
    const saveNote = text('button', 'Add observation');
    saveNote.type = 'submit';
    saveNote.disabled = pending || task.state === 'cancelled';
    noteForm.append(noteLabel, saveNote);
    noteForm.addEventListener('input', () => remember(noteForm));
    restore(noteForm, drafts[noteForm.getAttribute('id')]);
    noteForm.addEventListener('submit', event => {
      event.preventDefault();
      send('note', { taskId: task.id, text: noteInput.value });
    });
    container.append(noteForm);
    if (task.workspace?.notes.length) {
      container.append(text('h3', 'History'));
      for (const note of task.workspace.notes)
        container.append(text('p', `${note.observedUtc} · ${note.text}`));
    }
    const changes = model.proposals.filter(proposal => proposal.taskId === task.id);
    if (changes.length) {
      container.append(text('h3', 'Proposed changes'));
      for (const proposal of changes) {
        const item = listItem(`${proposal.status} · ${proposal.id.slice(0, 8)}`, proposal.reason || 'Edit the proposed source in the native diff editor.');
        item.append(button('Review diff', () => send('diff', { proposalId: proposal.id })), button('Apply & verify', () => send('apply', { proposalId: proposal.id }), inactive || proposal.status !== 'staged' || task.state === 'review-ready'));
        container.append(item);
      }
    }
    [...container.querySelectorAll('button')].forEach((control, index) => {
      if (!control.id)
        control.id = `task-${task.id}-action-${index}`;
    });
    if (focused) {
      const target = element(focused);
      if (target && !target.disabled)
        target.focus({ preventScroll: true }); else
        container.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
      if (selection && target?.setSelectionRange)
        target.setSelectionRange(...selection);
    }
  }

  /** What an agent may do for this objective, and what earlier versions recorded when they asked a model themselves. */
  function renderAgentWork(container, task) {
    const actions = text('div', '', 'actions');
    actions.append(button('Continue with a coding agent', () => send('agent', { taskId: task.id }), task.state === 'cancelled', 'Opens a new objective with this text in the composer. You read it before you send it.'));
    container.append(text('h3', 'Coding agent'), text('p', 'Your own coding agent does the work, with its own model and permissions. Moesis writes the message for you to check, and you send it.', 'muted'), actions);
    const replies = task.workspace?.discussion || [];
    if (replies.length) {
      const earlier = document.createElement('details');
      earlier.append(text('summary', `${plural(replies.length, 'answer')} from an earlier version`));
      for (const reply of replies)
        earlier.append(text('strong', reply.question), text('p', reply.inferenceFacts.observedUtc, 'muted'), text('pre', reply.answer));
      container.append(earlier);
    }
    if (model.earlierRuns?.[task.id]) {
      const note = text('p', `${plural(model.earlierRuns[task.id], 'model run')} of an earlier version ${model.earlierRuns[task.id] === 1 ? 'is' : 'are'} kept as history. Nothing is sent again.`, 'muted');
      container.append(note, button('Open the history', () => send('model-history')));
    }
  }

  /** One line of what is allowed now: the state first, then why, then what would change it. */
  function grantRow(name, state, detail) {
    const row = text('div', '', 'grant');
    const label = { allowed: 'Allowed', approval: 'Asks you first', denied: 'Not allowed', none: 'Not available' }[state];
    row.append(text('strong', name), text('span', label, `grant-state ${state}`), text('p', detail, 'muted'));
    return row;
  }

  function toolActions(...entries) {
    const row = text('div', '', 'actions');
    for (const [label, run] of entries)
      row.append(button(label, run, Boolean(pending)));
    return row;
  }

  /** The last three parts of a file address: enough to tell two files of the same name apart. */
  const plural = (count, one) => `${count} ${one}${count === 1 ? '' : 's'}`;

  function renderProblems({ trusted, problems }) {
    const panel = element('tool-problems');
    if (!problems) {
      panel.replaceChildren(text('p', trusted ? 'Open a source file to see what VS Code reports for it.' : 'Trust this workspace to see what VS Code reports for a file.', 'muted'));
      return;
    }
    const list = document.createElement('ul');
    list.className = 'problem-list';
    for (const item of problems.items) {
      const row = document.createElement('li');
      row.append(text('span', item.severity === 'error' ? 'Error' : 'Warning', `grant-state ${item.severity === 'error' ? 'denied' : 'approval'}`),
        text('span', `Line ${item.line}${item.source ? ` · ${item.source}` : ''}`, 'muted'), text('p', item.message));
      list.append(row);
    }
    const hidden = problems.errors + problems.warnings - problems.items.length;
    panel.replaceChildren(text('p', problems.file, 'tool-file'), text('p', `${plural(problems.errors, 'error')} · ${plural(problems.warnings, 'warning')}`, 'tool-count'), list,
      ...(hidden > 0 ? [text('p', `${hidden} more in Problems.`, 'muted')] : []),
      text('p', 'Your language extensions report these. They do not show that a build passed.', 'muted'),
      toolActions(['Show Problems', () => send('tool-problems')]));
  }

  function renderTaskPermissions(selector) {
    const chosen = model.tasks.some(task => task.id === selector.value) ? selector.value : model.activeTaskId;
    selector.replaceChildren(...model.tasks.length ? model.tasks.map(task => new Option(`${task.objective} · ${task.state}`, task.id)) : [new Option('No file tasks yet', '')]);
    selector.disabled = !model.tasks.length;
    if (model.tasks.some(task => task.id === chosen))
      selector.value = chosen;
    const task = model.tasks.find(item => item.id === selector.value);
    const panel = element('tool-task');
    if (!task) {
      panel.replaceChildren(text('p', 'A file task names the files it covers and whether a proposed change may be applied to them.', 'muted'),
        toolActions(['Go to tasks', () => showPage('tasks')]));
      return;
    }
    const granted = task.authority.actions;
    const closed = task.state === 'cancelled' || task.state === 'paused';
    const files = document.createElement('ul');
    files.className = 'file-scope';
    files.append(...task.scopedFiles.map(file => text('li', file)));
    panel.replaceChildren(text('h3', 'Files it covers'), files,
      ...(closed ? [text('p', task.state === 'paused' ? 'This task is paused. Nothing runs until you resume it on the Moesis tab.' : 'This task is cancelled. Nothing can run for it.', 'state')] : []),
      grantRow('Read', granted.includes('inspect') ? 'allowed' : 'denied', 'Only the files above, and read context you added to the task.'),
      grantRow('Check', !granted.includes('check') ? 'denied' : task.compilerMissing ? 'none' : 'allowed', task.compilerMissing
        ? 'This task requires a compiler check, and no compiler adapter is active for its file. The requirement stays open.' : 'Records check results on this task.'),
      grantRow('Edit', granted.includes('edit') ? 'approval' : 'denied', granted.includes('edit')
        ? 'You apply each proposed change yourself, and a changed file stops it.' : 'This task is read-only. To change files, create an implementation task on the Moesis tab.'),
      grantRow('Run programs', granted.includes('execute') ? 'approval' : 'denied', 'File tasks do not start programs. Approve project checks by their exact command on the project map.'),
      grantRow('Network', task.authority.egress === 'denied' ? 'denied' : 'approval', 'A file task reaches no network.'),
      toolActions(['Open this task', () => {
        selectedTaskId = task.id;
        renderTasks();
        showPage('tasks');
      }], ['Open file', () => send('source', { taskId: task.id })]));
  }

  function renderTools() {
    const facts = model.toolFacts;
    renderProblems(facts);
    renderTaskPermissions(element('permission-objective'));
    const { agents, project } = facts;
    const readOnly = project?.permission === 'read-only';
    element('tool-checks').replaceChildren(
      text('p', project ? `${project.name} · ${project.permissionLabel}` : facts.trusted ? 'Open a project folder to ask about it.' : 'Trust this workspace to use project questions and checks.', 'tool-file'),
      ...(project ? [
        grantRow('Project checks', readOnly ? 'denied' : 'approval', readOnly ? 'Checks are switched off for this project. Change that behind the lock beside the message box.' : 'Each check runs its exact command once you approve it.')] : []),
      grantRow('Compiler check', facts.compiler ? 'allowed' : 'none', facts.compiler ? 'A compiler adapter is active for this file.' : 'No compiler adapter is active for this file. Run the project’s own build check on the map instead.'),
      grantRow('Automatic task checks', model.workers?.enabled ? 'allowed' : 'none', model.workers?.enabled ? `On, up to ${model.workers.concurrency} at once. They repeat checks the task already allows.` : 'Off. Start them on the Moesis tab.'),
      toolActions(['Open project map', () => send('tool-project')], ['View activity', () => showPage('activity')]));
    element('tool-agents').replaceChildren(
      text('p', agents.length ? agents.join(' · ') : 'No coding agent was found on this computer.', 'tool-count'),
      text('p', 'Each agent uses its own account, model and permissions. Moesis reads none of them and asks you nothing on top.', 'muted'),
      toolActions(['Manage coding agents', () => send('agents')]));
  }

  function renderResources() {
    renderTools();
    const activity = element('activity-list');
    const expanded = new Set([...activity.querySelectorAll('details[open]')].map(detail => detail.dataset.evidenceId));
    activity.replaceChildren();
    if (!model.tasks.some(task => task.evidence.length))
      activity.append(text('p', 'No evidence was recorded yet.', 'muted'));
    for (const task of model.tasks.filter(task => task.evidence.length)) {
      activity.append(text('h2', task.objective));
      for (const receipt of [...task.evidence].reverse()) {
        const details = document.createElement('details');
        details.className = 'receipt';
        details.dataset.evidenceId = receipt.id;
        details.open = expanded.has(receipt.id);
        details.append(text('summary', `${receipt.kind} · ${receipt.outcome} · ${receipt.tool} · ${receipt.observedUtc}`), text('pre', receipt.receipt));
        activity.append(details);
      }
    }
  }
  document.addEventListener('click', event => {
    const target = event.target.closest('button');
    if (target?.dataset.page)
      showPage(target.dataset.page);
  });
  const discardDialog = element('configuration-discard-dialog');
  document.addEventListener('keydown', event => {
    if (!discardDialog.open || event.key !== 'Tab')
      return;
    const controls = [...discardDialog.querySelectorAll('button, [href], input, select, textarea, [tabindex]')]
      .filter(control => !control.disabled && control.tabIndex >= 0 && !control.hidden && control.getClientRects().length);
    const position = controls.indexOf(document.activeElement);
    if (!controls.length) {
      event.preventDefault();
      discardDialog.tabIndex = -1;
      discardDialog.focus();
    }
    else if (position < 0 || event.shiftKey && position === 0 || !event.shiftKey && position === controls.length - 1) {
      event.preventDefault();
      controls[event.shiftKey ? controls.length - 1 : 0].focus();
    }
  });
  element('configuration-discard-cancel').addEventListener('click', () => discardDialog.close('cancel'));
  discardDialog.addEventListener('cancel', event => {
    event.preventDefault();
    discardDialog.close('cancel');
  });
  element('configuration-discard-confirm').addEventListener('click', () => {
    const selection = discardSelection;
    if (!selection)
      return;
    if (JSON.stringify(drafts[selection.formId]) !== selection.values) {
      discardDialog.close('changed');
      element('status').textContent = 'The interpretation draft changed during review. Your input was preserved.';
      return;
    }
    delete drafts[selection.formId];
    state();
    renderTasks();
    discardDialog.close('discard');
  });
  discardDialog.addEventListener('close', () => {
    const selection = discardSelection;
    discardSelection = undefined;
    if (selection?.trigger?.isConnected && !selection.trigger.disabled && selection.trigger.getClientRects().length)
      selection.trigger.focus({ preventScroll: true });
    else if (selection) {
      const form = element(selection.formId), target = !form || form.closest('section')?.hidden ? element('status') : form.elements.namedItem('label') || form.querySelector('input:not([type="hidden"])') || element('status');
      if (target === element('status'))
        target.tabIndex = -1;
      target.focus({ preventScroll: true });
    }
  });
  for (const form of document.querySelectorAll('form')) {
    restore(form, drafts[form.getAttribute('id')]);
    form.addEventListener('input', () => remember(form));
  }
  element('objective-form').addEventListener('submit', event => {
    event.preventDefault();
    const values = fields(event.currentTarget);
    tasksBeforeObjective = new Set(model.tasks.map(task => task.id));
    send('objective', { objective: values.objective, policy: values.policy, sourceIdentity: model.source.identity, prerequisites: values.prerequisite ? [values.prerequisite] : [], requiredEvidence: ['compiler', 'tests', 'visual'].filter(name => values[name]) });
  });
  element('permission-objective').addEventListener('change', renderTools);
  element('workers-start').addEventListener('click', () => send('workers', { enabled: true, concurrency: Number(element('worker-count').value) }));
  for (const identity of ['work-package-template', 'work-package-review'])
    element(identity).addEventListener('click', () => send(identity));
  element('workers-stop').addEventListener('click', () => send('workers', { enabled: false, concurrency: Number(element('worker-count').value) }));
  element('worker-count').addEventListener('change', () => {
    if (model)
      element('workers-start').disabled = Boolean(model.workers?.enabled && Number(element('worker-count').value) === model.workers.concurrency);
  });
  const appearance = element('appearance');
  const options = element('appearance-options');
  appearance.addEventListener('click', () => {
    options.hidden = !options.hidden;
    appearance.setAttribute('aria-expanded', String(!options.hidden));
    if (!options.hidden)
      options.querySelector('input:checked').focus();
  });
  function theme(value) {
    document.body.dataset.appearance = value;
    appearance.textContent = value === 'dark' ? '☾' : value === 'light' ? '☀' : '◐';
    appearance.setAttribute('aria-label', `Appearance: ${value}`);
    for (const control of options.querySelectorAll('input'))
      control.checked = control.value === value;
    state();
  }
  options.addEventListener('change', event => theme(event.target.value));
  function closeAppearance(restoreFocus) {
    options.hidden = true;
    appearance.setAttribute('aria-expanded', 'false');
    if (restoreFocus)
      appearance.focus();
  }
  options.addEventListener('focusout', event => {
    // A click on label text can blur the radio before the label forwards activation.
    if (event.relatedTarget && !options.contains(event.relatedTarget))
      closeAppearance(false);
  });
  document.addEventListener('click', event => {
    if (!options.hidden && !options.contains(event.target) && event.target !== appearance)
      closeAppearance(false);
  });
  document.addEventListener('keydown', event => {
    if (!options.hidden && (event.key === 'Escape' || event.key === 'Enter')) {
      event.preventDefault();
      closeAppearance(true);
    }
  });
  window.addEventListener('message', event => {
    if (!event.data || typeof event.data !== 'object')
      return;
    if (event.data.type === 'fault') {
      element('status').textContent = event.data.message;
      element('status').dataset.error = 'true';
      for (const control of document.querySelectorAll('button[type="submit"]'))
        control.disabled = true;
      return;
    }
    if (event.data.type === 'navigate') {
      if (typeof event.data.taskId === 'string') {
        requestedTaskId = event.data.taskId;
        if (model)
          renderTasks();
      }
      showPage(event.data.section);
      return;
    }
    if (event.data.type !== 'state')
      return;
    if (model && !acceptSuitePublication(event.data, lastSequence))
      return;
    // Acknowledgements still clear their exact draft/request, while older asynchronous
    // publications cannot restore stale task state over a newer live update.
    if (!Number.isSafeInteger(event.data.sequence) || event.data.sequence >= lastSequence) {
      model = event.data.model;
      lastSequence = event.data.sequence || lastSequence;
    }
    const workers = model.workers || { enabled: false, active: [], concurrency: 1 };
    element('worker-status').textContent = `Verification workers ${workers.enabled ? 'enabled' : 'stopped'} · ${workers.active.length}/${workers.concurrency} active`;
    const workerRecent = element('worker-recent');
    workerRecent.replaceChildren();
    for (const observation of workers.recent || []) {
      const objective = model.tasks.find(task => task.id === observation.taskId)?.objective || observation.taskId;
      workerRecent.append(listItem(`${objective} · ${observation.outcome}`, observation.message));
    }
    element('workers-stop').disabled = !workers.enabled;
    element('workers-start').disabled = workers.enabled && Number(element('worker-count').value) === workers.concurrency;
    if (submittedNote && submittedNote.requestId === event.data.requestId && !event.data.error) {
      const form = element(submittedNote.formId);
      if (form?.elements.namedItem('text').value === submittedNote.text) {
        form.reset();
        delete drafts[submittedNote.formId];
      }
      submittedNote = undefined;
    }
    const intentAcknowledged = acknowledgeEngineeringIntentDraft(drafts, submittedIntent, event.data);
    if (intentAcknowledged !== 'unrelated') {
      submittedIntent = undefined;
      state();
    }
    if (event.data.requestId) {
      pending = false;
      for (const control of document.querySelectorAll('button[type="submit"]'))
        control.disabled = false;
    }
    element('status').textContent = event.data.message || '';
    element('status').dataset.error = String(Boolean(event.data.error));
    for (const identity of ['work-package-template', 'work-package-review'])
      element(identity).disabled = pending;
    element('work-package-status').textContent = pending ? 'Waiting for native package controls; creation requires explicit review.' : 'Edit the JSON proposal in the native editor, then review creation.';
    const connection = model.connection;
    element('connection').textContent = connection?.state === 'Ready' ? 'Editor context ready' : 'Editor context unavailable';
    const focusedTask = document.activeElement?.dataset.taskId;
    const acknowledgedFocus = requestFocus && requestFocus.requestId === event.data.requestId ? requestFocus : undefined;
    const focusedControl = (document.activeElement === document.body && acknowledgedFocus ? acknowledgedFocus.controlId : document.activeElement?.id);
    if (acknowledgedFocus)
      requestFocus = undefined;
    renderTasks();
    renderResources();
    if (focusedTask)
      [...element('task-list').querySelectorAll('button')].find(control => control.dataset.taskId === focusedTask)?.focus({ preventScroll: true });
    else if (focusedControl) {
      const control = element(focusedControl);
      if (control && !control.disabled)
        control.focus({ preventScroll: true });
      else if (focusedControl.startsWith('read-context-')) {
        const status = element('status');
        status.tabIndex = -1;
        status.focus({ preventScroll: true });
      }
    }
    state();
  });
  theme(saved.appearance || 'system');
  showPage(page);
  send('ready');
})();

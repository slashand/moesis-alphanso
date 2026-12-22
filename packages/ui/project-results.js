// What Alphanso knows about finished work: the report under an answer, and the evidence of an objective with its
// requirements, checks and sources. It only draws what the host derived from saved files, Git and recorded checks.
window.moesisResults = function(tools) {
  'use strict';
  const { elsewhere, escape, plural, short, source, time, toolbar } = tools;
  const statusText = { 'not-run': 'Not run', running: 'Running', passed: 'Passed &middot; current', failed: 'Failed', stale: 'Stale', unknown: 'Unknown' };
  const outcomeText = { failed: 'Failed', passed: 'Passed' };

  // ---------- Did it accomplish what you asked? ----------
  const componentStates = { failed: 'A check failed', open: 'Not verified', partly: 'Partly verified', verified: 'Verified' };

  function reportLink({ evidenceId, kind, label, line, path, project, sessionId }) {
    if (kind === 'file')
      return source(path, line, label, project);
    if (kind === 'check')
      return `<button type="button" class="link" data-action="open-evidence" data-session="${escape(sessionId)}" data-id="${escape(evidenceId)}">${escape(label)}</button>`;
    return `<button type="button" class="link" data-action="focus" data-path="${escape(path ?? label)}">${escape(label)}</button>`;
  }

  const marks = { failed: 'close', nothing: 'info', open: 'records', verified: 'check' };
  const partTones = { failed: 'failed', open: 'not-run', partly: 'stale', verified: 'passed' };

  const statementRow = item => `<li class="${escape(item.tone)}"><p>${escape(item.text)}</p>
    ${item.links.length ? `<p class="statement-links">${item.links.map(reportLink).join('')}${item.more ? `<span class="muted">and ${Number(item.more).toLocaleString('en-US')} more</span>` : ''}</p>` : ''}</li>`;

  const partRow = item => `<li><i class="part-dot ${partTones[item.state]}" aria-hidden="true"></i><button type="button" class="link" data-action="focus" data-path="${escape(item.id)}">${escape(item.id)}</button>
    <span class="muted">${item.changed ? `${item.changed} changed` : 'uses what changed'}${item.owners.length ? ` · ${item.owners.map(escape).join(', ')}` : ''}</span><span class="part-state ${partTones[item.state]}"${item.checks.length ? ` title="${escape(item.checks.join('\n'))}"` : ''}>${componentStates[item.state]}</span>${item.why ? `<span class="part-why muted">${escape(item.why)}</span>` : ''}</li>`;

  /** The parts as one line, so the share that is verified shows before any word is read. */
  function partsBar(components) {
    const order = ['verified', 'partly', 'open', 'failed'];
    const counts = order.map(state => [state, components.filter(item => item.state === state).length]).filter(([, count]) => count);
    return `<div class="parts-bar" role="img" aria-label="${escape(counts.map(([state, count]) => `${componentStates[state]}: ${count}`).join(', '))}">${components.map((item, at) => ({ at, state: item.state })).sort((left, right) => order.indexOf(left.state) - order.indexOf(right.state) || left.at - right.at).map(({ state }) => `<i class="${partTones[state]}"></i>`).join('')}</div>`;
  }

  /** At most three steps that would settle what is open, the most useful first. Each is one press, and none runs by itself. */
  function nextSteps({ statements, verdict }) {
    const { session } = tools.model();
    const steps = [];
    const earlier = statements.find(item => item.kind === 'interface');
    if (earlier)
      steps.push(['Places still use the former structure.', 'next-ask', `Ask ${tools.model().composer?.profileLabel || 'the agent'} to correct them`, earlier.links.filter(link => link.path).map(link => link.line ? `${link.path}:${link.line}` : link.path).join(', ')]);
    const failing = session.checks.find(check => check.status === 'failed');
    if (failing)
      steps.push([`${failing.label} fails on the files as they are now.`, 'next-ask', `Ask ${tools.model().composer?.profileLabel || 'the agent'} to find out why`, failing.display]);
    for (const check of session.checks.filter(item => ['not-run', 'stale', 'unknown'].includes(item.status)).sort((left, right) => Number(left.covers === 'project') - Number(right.covers === 'project')).slice(0, 2))
      steps.push([`${check.label} ${check.status === 'stale' ? 'passed or failed on earlier files' : 'has not run on these files'}.`, 'next-check', check.status === 'stale' ? 'Run it again' : 'Review and run it', check.id]);
    if (!session.criteria.length && verdict.state !== 'failed')
      steps.push(['Add a requirement to track what counts as success.', 'next-requirement', 'Add what must be true', '']);
    return steps.slice(0, 3).map(([text, action, label, value]) => `<li><span>${escape(text)}</span><button type="button" class="secondary" data-action="${action}" data-value="${escape(value)}" data-about="${escape(text)}">${escape(label)}</button></li>`).join('');
  }

  /** The report about the last message: the answer, its figures, what to do next, and the records behind it on demand. */
  function card(report, pending) {
    if (!report)
      return pending ? '<section class="report pending" aria-label="Report"><p role="status">Alphanso is comparing the project with how it was before…</p></section>' : '';
    const { changed = 0, components, observedUtc, partial, statements, verdict } = report;
    const nothing = verdict.state === 'nothing';
    if (nothing && !changed)
      return '';
    const verified = components.filter(item => item.state === 'verified').length;
    const urgent = statements.filter(item => item.tone === 'attention' && item.kind !== 'verified');
    const steps = nothing ? '' : nextSteps(report);
    return `<section class="report ${escape(verdict.state)}" aria-label="${nothing ? 'Report' : 'Did it accomplish what you asked?'}">
      <header>${window.moesisIcons.svg(marks[verdict.state] ?? 'info', 18)}<div>${nothing ? '' : '<p class="report-question">Did it accomplish what you asked?</p>'}<h3>${escape(verdict.title)}</h3><p>${escape(verdict.text)}</p></div></header>
      ${nothing ? '' : `<dl class="report-figures"><div><dd>${changed}</dd><dt>${changed === 1 ? 'file changed' : 'files changed'}</dt></div><div><dd>${components.length}</dd><dt>${components.length === 1 ? 'part affected' : 'parts affected'}</dt></div><div><dd>${verified} of ${components.length}</dd><dt>${components.length === 1 ? 'part verified' : 'parts verified'}</dt></div></dl>${components.length ? partsBar(components) : ''}`}
      ${urgent.length ? `<h4>Needs a look</h4><ul class="statements">${urgent.map(statementRow).join('')}</ul>` : ''}
      ${steps ? `<h4>Next</h4><ul class="report-next">${steps}</ul>` : ''}
      ${components.length ? `<h4>Where it reaches</h4><ul class="report-parts">${components.slice(0, 4).map(partRow).join('')}</ul>${components.length > 4 ? `<details data-key="components"><summary>${plural(components.length - 4, 'more part')}</summary><ul class="report-parts">${components.slice(4).map(partRow).join('')}</ul></details>` : ''}` : ''}
      ${statements.length ? `<details data-key="basis"><summary>How Alphanso knows this</summary><ul class="report-basis">${statements.map(item => `<li><p>${escape(item.text)}</p><p class="muted">${escape(item.basis)}</p></li>`).join('')}</ul></details>` : ''}
      <footer><span class="muted">From your saved files, Git and recorded checks, ${escape(time(observedUtc))}.${partial ? ' Part of the project could not be read, so something may be missing.' : ''}${pending ? ' Being updated.' : ''}</span><button type="button" class="link" data-action="tab" data-tab="evidence">Evidence and checks</button></footer></section>`;
  }

  // ---------- Requirements ----------
  const standings = { changed: ['stale', 'Changed since'], met: ['passed', 'Met'], 'not-met': ['failed', 'Not met'], open: ['not-run', 'Open'] };

  function requirement(item) {
    const [tone, label] = standings[item.state];
    const judge = (met, words) => `<button type="button" class="secondary" data-action="criterion" data-id="${escape(item.id)}" data-met="${met}">${words}</button>`;
    return `<li><div class="head"><span>${escape(item.text)}</span><span class="status ${tone}">${label}</span></div><p class="muted">${escape(item.reason)}${item.evidenceId ? ` <button type="button" class="link" data-action="open-evidence" data-session="${escape(item.sessionId)}" data-id="${escape(item.evidenceId)}">See the run</button>` : ''}</p>
      <div class="actions">${item.check ? '' : `${judge(true, 'It is met')}${judge(false, 'It is not met')}`}<button type="button" class="link" data-action="criterion" data-id="${escape(item.id)}" data-remove="true">Remove</button></div></li>`;
  }

  /** What must be true for this objective, in the developer's words. `draft` is what was typed and not added yet. */
  function requirements({ checks, criteria, criteriaLimit }, draft) {
    const keys = [...new Map(checks.map(check => [check.key, check])).values()];
    return `<details class="section" data-key="requirements" open><summary>Requirements (${criteria.length})</summary>
      <p class="muted">Say what must be true when this is done. A check can decide it, or you do.</p>
      ${criteria.length ? `<ul class="requirements">${criteria.map(requirement).join('')}</ul>` : ''}
      ${criteria.length < criteriaLimit ? `<form class="criterion-form" data-form="criterion"><input type="text" id="criterion-text" maxlength="300" autocomplete="off" aria-label="Requirement" placeholder="The sign-in still works with an old token" value="${escape(draft.text)}">
      <select id="criterion-check" aria-label="Decided by"><option value="">I decide it myself</option>${keys.length ? `<optgroup label="Alphanso decides it when this check passes">${keys.map(check => `<option value="${escape(check.key)}"${check.key === draft.check ? ' selected' : ''}>${escape(check.label)}</option>`).join('')}</optgroup>` : '<optgroup label="Alphanso has no check for this objective yet"></optgroup>'}</select>
      <button type="submit" class="secondary"${draft.text.trim() ? '' : ' disabled'}>Add</button></form>` : ''}</details>`;
  }

  // ---------- Sources, checks and evidence ----------
  function findingRow(item) {
    return `<div class="card"><div class="head"><button type="button" class="link" data-action="focus" data-path="${escape(item.path)}">${escape(item.path)}:${escape(item.line)}</button>
      <button type="button" class="secondary" data-action="source" data-path="${escape(item.path)}" data-line="${escape(item.line)}" aria-label="Open ${escape(item.path)} at line ${escape(item.line)}">Open</button></div>
      <span class="muted">${escape(item.reason)}</span>${item.excerpt ? `<code class="excerpt">${escape(item.excerpt)}</code>` : ''}</div>`;
  }

  function checkCard(check) {
    const model = tools.model();
    const running = model.session.checks.some(item => item.status === 'running');
    const changed = check.status === 'stale' && check.changed?.length ? `<p class="muted">Changed input: ${check.changed.slice(0, 6).map(path =>
      `<button type="button" class="link" data-action="source" data-path="${escape(path)}">${escape(path)}</button>`).join(', ')}${check.changed.length > 6 ? ` and ${check.changed.length - 6} more` : ''}</p>` : '';
    const approval = tools.approving() === check.id ? `<div class="approval" role="group" aria-label="Approve ${escape(check.label)}">
      <dl><dt>Command</dt><dd><code>${escape(check.display)}</code></dd>
      <dt>Directory</dt><dd><code>${escape(check.cwd ? model.project.root + '/' + check.cwd : model.project.root)}</code></dd>
      <dt>Executable</dt><dd>Node.js resolved on this machine at run time; its path and SHA-256 are recorded</dd>
      <dt>Inputs bound</dt><dd>${check.covers === 'project' ? 'Every saved file in the project' : 'The test file, its package manifest and every saved file it reaches'}</dd>
      <dt>Environment</dt><dd>Your environment without credential-like variables. No shell.</dd>
      <dt>Basis</dt><dd>${escape(check.basis)}</dd></dl>
      <div class="actions"><button type="button" class="primary" data-action="approve" data-id="${escape(check.id)}" ${running ? 'disabled' : ''}>Approve and run</button>
      <button type="button" class="secondary" data-action="review" data-id="${escape(check.id)}">Cancel</button></div></div>` : '';
    return `<div class="card ${escape(check.status)}"><div class="head"><span class="label">${escape(check.label)}</span><span class="status ${check.status === 'earlier' ? 'historical' : escape(check.status)}">${check.status === 'earlier' ? `${escape(outcomeText[check.outcome] ?? check.outcome)} earlier &middot; not compared` : statusText[check.status]}</span></div>
      <code>${escape(check.display)}</code><span class="muted">in ${escape(check.cwd || 'project root')} &middot; ${escape(check.basis)}</span>
      ${check.prerequisite ? `<span class="muted">The package script runs <code>${escape(check.prerequisite)}</code> first; run the build check before this test.</span>` : ''}${changed}
      ${model.composer?.checks === 'read-only' ? '<span class="muted">Checks are switched off for this project. Choose “Ask before a check runs” behind the lock to run one.</span>' : approval || (check.status === 'running' ? '' : `<div class="actions"><button type="button" class="secondary" data-action="review" data-id="${escape(check.id)}" ${running ? 'disabled' : ''}>${check.status === 'not-run' ? 'Review and approve' : 'Run again'}</button></div>`)}</div>`;
  }

  function evidenceCard(item) {
    const applicability = item.outcome === 'running' ? '' : item.applicability.state === 'current'
      ? '<span class="status passed">Applies to current inputs</span>'
      : item.applicability.state === 'unavailable' ? '<span class="status historical">Not compared with your current files</span>' : `<span class="status stale">Stale</span>${item.applicability.changed.length ? `<p class="muted">Changed since the run: ${item.applicability.changed.slice(0, 8).map(path =>
        `<button type="button" class="link" data-action="source" data-path="${escape(path)}">${escape(path)}</button>`).join(', ')}</p>` : ''}`;
    return `<div class="card ${escape(item.outcome)}" data-evidence="${escape(item.id)}" tabindex="-1"><div class="head"><span class="label">${escape(item.check.label)}</span><span class="status ${escape(item.outcome === 'running' ? 'running' : item.applicability.state === 'current' ? item.outcome : 'historical')}">${escape(item.applicability.state === 'current' || item.outcome === 'running' ? item.outcome : item.outcome + ' earlier')}</span></div>
      <dl class="facts"><dt>Command</dt><dd><code>${escape([item.command.executable, ...item.command.args].join(' '))}</code></dd>
      <dt>Directory</dt><dd><code>${escape(item.command.cwd)}</code></dd>
      <dt>Executable</dt><dd><code>sha256 ${short(item.command.executableSha256)}</code></dd>
      <dt>Inputs</dt><dd><button type="button" class="link" data-action="evidence" data-path="${escape(item.inputs.reference)}">${short(item.inputs.identity)}</button> &middot; ${plural(item.inputs.files, 'file')}</dd>
      <dt>Approved</dt><dd>${escape(time(item.approvedUtc))}</dd>
      ${item.finishedUtc ? `<dt>Finished</dt><dd>${escape(time(item.finishedUtc))} &middot; ${(item.durationMs / 1000).toFixed(1)} s &middot; exit ${escape(item.exitCode ?? item.signal ?? 'none')}</dd>` : ''}
      <dt>Output</dt><dd><button type="button" class="link" data-action="evidence" data-path="${escape(item.output.reference)}">output.txt</button>${item.output.sha256 ? ` &middot; ${(item.output.bytes / 1024).toFixed(1)} KiB &middot; sha256 ${short(item.output.sha256)}${item.output.truncated ? ' &middot; truncated' : ''}` : ''}</dd></dl>
      ${applicability}${item.note ? `<p class="muted">${escape(item.note)}</p>` : ''}</div>`;
  }

  function assessmentView(session) {
    const assessment = session.assessment;
    if (!assessment)
      return '';
    const { answer, busy, pending, waiting } = assessment;
    const close = '<button type="button" class="link" data-action="closeReview">Close</button>';
    if (busy)
      return '<div class="operator" role="status">Contacting the managed service…</div>';
    if (answer) {
      const { choice, result, facts } = answer;
      const { finding, next, uncertainty, citations, parts } = result.assessment;
      const revised = parts.find(part => part.kind === 'revised');
      // The latest question is what a revision would replace.
      const original = (facts.find(item => item.kind === 'follow-up') ?? facts[0])?.text;
      const cited = [...new Set([...citations, ...parts.flatMap(part => part.citations)])].sort((left, right) => left - right);
      return `<section class="operator" aria-label="${escape(choice.name)}">
        <div class="head"><strong>${escape(choice.name)} · Advisory</strong>${close}</div>
        <p>${escape(parts.some(part => part.kind === 'unmet' || part.kind === 'unknown') ? 'Not every criterion is confirmed. Read each one below with its evidence.' : finding)}</p>
        ${revised ? `<div class="operator-compare"><div><span class="muted">Original</span><p>${escape(original)}</p></div><div><span class="muted">Revised</span><p>${escape(revised.text)}</p></div></div>
        <div class="actions"><button type="button" class="secondary" data-action="use-revision">Edit the revision below</button><button type="button" class="link" data-action="closeReview">Keep the original</button></div>` : ''}
        ${parts.length > (revised ? 1 : 0) ? `<ul class="operator-parts">${parts.filter(part => part !== revised).map(part =>
        `<li><span class="operator-kind" data-kind="${escape(part.kind)}">${escape(part.name)}</span> ${escape(part.text)}${part.citations.length ? ` <span class="muted">Observation ${part.citations.map(escape).join(', ')}</span>` : ''}</li>`).join('')}</ul>` : ''}
        <p>Uncertain · ${escape(uncertainty)}</p><p>Next · ${escape(next)}</p>
        <details><summary>Observations cited</summary>${cited.map(id =>
          `<p>${escape(id)} · ${escape(facts[id - 1]?.text)}</p>`).join('')}</details>
        <p class="muted">${escape(choice.workspace)} · ${result.receipt.charged === null ? 'Included during Early Access' : plural(result.receipt.charged, 'credit')}<br>
        Receipt ${escape(result.receipt.id)}</p></section>`;
    }
    if (waiting)
      return `<section class="operator" aria-label="Managed review">
        <div class="head"><strong>${escape(waiting.name)} · No answer yet</strong>${close}</div>
        <p>The request may have run. Checking returns its answer if there is one and never runs it twice.</p>
        <button type="button" class="secondary" data-action="recheckReview">Check for the answer</button></section>`;
    if (!pending)
      return `<div class="operator"><strong>Managed review</strong>
        <p class="muted">${session.review.current ? 'Slashand offers reviews by its own model, apart from your agent. See which ones your account can use now. This step sends no project details.'
          : elsewhere() ? 'A review belongs to your active Free project.'
            : session.review.state === 'unsaved' ? 'Save your edits and refresh this investigation before you ask for a review.' : 'Refresh this investigation before you ask for a review. Its evidence is not current.'}</p>
        <button type="button" class="secondary" data-action="options" ${session.review.current ? '' : 'disabled'}>Review options</button></div>`;
    return `<section class="operator">
      <div class="head"><strong>Review before sending</strong>${close}</div>
      <p>Only the observations below go to the Moesis service at ${escape(pending.origin)}, which passes them to the model it uses for this feature. Check the text for sensitive details.${pending.included ? ' The service keeps the answer for a day so a lost reply can be fetched, and does not keep the observations.' : ''}</p>
      <ol class="observations">${pending.facts.map(item =>
      `<li><span class="muted">${escape(item.kind)}</span> <span>${escape(item.text)}</span></li>`).join('')}</ol>
      ${pending.options.map(choice => `<div class="operator-offer">
        <strong>${escape(choice.name)}</strong> · ${escape(choice.role)}
        <p class="muted">${escape(choice.workspace)} · ${choice.price ? plural(choice.price.available, 'credit') + ' available' : 'Included during Early Access'}</p>
        <button type="button" class="secondary" data-action="sendReview" data-ticket="${escape(pending.id)}" aria-label="${escape(choice.name)}: send ${plural(pending.facts.length, 'observation')}"
          data-version="${escape(choice.version)}" ${choice.price && choice.price.available < choice.price.cost ? 'disabled' : ''}>
          ${!choice.price ? 'Send ' + plural(pending.facts.length, 'observation') : choice.price.available < choice.price.cost ? 'Insufficient credits' : 'Send for ' + plural(choice.price.cost, 'credit')}</button>
        </div>`).join('')}</section>`;
  }

  function answerView(session) {
    const { answer } = session;
    if (!answer)
      return session.indexChanged ? '<div class="banner warn">The saved project changed after this investigation.</div>' : '';
    const { body, more, next, note, outdated, places, title } = answer;
    return `<section class="operator answer" data-copy aria-label="Answer from the project"><div data-text>
      <h3>${escape(title)}</h3><p>${escape(body)}</p>
      ${places.length ? `<ul>${places.map(item => `<li><button type="button" class="link operator-path" data-action="source" data-path="${escape(item.path)}"${item.line ? ` data-line="${escape(item.line)}"` : ''}>${escape(item.path)}${item.line ? `:${escape(item.line)}` : ''}</button>${item.detail ? `<span class="muted">${escape(item.detail)}</span>` : ''}</li>`).join('')}</ul>` : ''}
      ${more ? `<p class="muted">and ${Number(more).toLocaleString('en-US')} more</p>` : ''}
      ${note ? `<p class="muted">${escape(note)}</p>` : ''}${next ? `<p class="muted">${escape(next)}</p>` : ''}</div>${toolbar()}
      ${outdated ? `<button type="button" class="secondary" data-action="investigateFile" data-path="${escape(session.investigations.at(-1).focus)}">Refresh</button>` : ''}</section>`;
  }

  /** The state of the planned checks in words. A check that never ran is not counted as a failure. */
  function checkSummary(checks) {
    const all = state => checks.filter(check => check.state === state).length;
    const passed = all('passed'), failed = all('failed'), missing = all('missing'), other = checks.length - passed - failed - missing;
    return [passed && `${passed} passed`, failed && `${failed} failed`, other && `${other} not current`, missing && `${missing} not run`].filter(Boolean).join(' · ') || 'No checks planned';
  }

  function operatorView(session) {
    const review = session.review;
    if (!review)
      return '<p class="muted">Trust the workspace to review the evidence.</p>';
    const { action, added, brief, candidates, checks, decisions, focus, matches, recurring, related, state, warnings } = review;
    const rule = note => `<div class="operator-rule" data-decision="${escape(note?.id)}" data-scope="${escape(note?.scope)}">
      ${note ? `<span class="muted">${note.scope === 'project' ? 'Project' : 'Objective'} · ${escape(time(note.at))}</span>` :
        '<div class="scope-choice" role="radiogroup" aria-label="Decision applies to"><label><input type="radio" name="decision-scope" value="objective" checked>This objective</label><label><input type="radio" name="decision-scope" value="project">Every objective in this project</label></div>'}
      <textarea rows="2" maxlength="500" aria-label="Developer decision" placeholder="What should Alphanso remember?">${escape(note?.text)}</textarea>
      <label class="muted">Flag a literal in relevant files or paths (optional)
        <input type="text" name="watch" maxlength="100" value="${escape(note?.watch)}" placeholder="e.g. showInputBox("></label>
      <div class="actions"><button type="button" class="secondary" data-action="decision">${note ? 'Update' : 'Remember'}</button>
      ${note ? '<button type="button" class="link" data-action="decision" data-remove="true">Forget</button>' : ''}</div></div>`;
    return `<section class="operator" aria-label="Alphanso review">
      <div class="head"><strong>Alphanso</strong><span class="muted">${checkSummary(checks)}</span></div>
      <p role="status">${escape(state === 'unavailable' && elsewhere() ? 'This is the saved record. It is not compared with your current files while another project is your Free project.' : action)}</p>
      ${warnings.map(warning => `<p class="muted">${escape(warning)}</p>`).join('')}
      ${matches.map(item => `<p>${escape(item.decision)}<br>
        <button type="button" class="link operator-path" data-action="source" data-path="${escape(item.path)}" data-line="${escape(item.line)}">${escape(item.path)}${item.kind === 'text' ? ':' + item.line : ' · path'}</button></p>`).join('')}
      ${focus ? `<p>Following <code>${escape(focus)}</code></p>` : ''}
      ${!focus && candidates.length > 1 && review.current ? candidates.map(path =>
      `<button type="button" class="link operator-path" data-action="investigateFile" data-path="${escape(path)}">${escape(path)}</button>`).join('') : ''}
      ${focus && review.current ? '<button type="button" class="secondary" data-action="investigateFile" data-path="">Refresh all matches</button>' : ''}
      ${added.length ? `<p>New in this investigation · ${added.map(escape).join(', ')}</p>` : ''}
      ${recurring.map(item => `<p class="muted">${escape(item.label)} · ${plural(item.failed, 'earlier failure')} in this project. Last seen ${escape(time(item.latestFailure))}.</p>`).join('')}
      ${related.map(item => `<p class="muted">Also touched ${escape(item.overlap[0])} · ${item.sameIndex ? 'same saved index' : 'earlier snapshot'}<br>
        <button type="button" class="link" data-action="session" data-id="${escape(item.id)}">${escape(item.objective)}</button></p>`).join('')}
      <details class="operator-decisions"><summary>Developer decisions (${decisions.length})</summary>
        ${rule()}${decisions.map(note => note.origin === session.id ? rule(note) :
        `<p>${escape(note.text)}<br><button type="button" class="link" data-action="session" data-id="${escape(note.origin)}">Edit in ${escape(note.objective)}</button></p>`).join('')}
      </details>
      <details data-key="brief"><summary>Review the local brief</summary><pre>${escape(brief)}</pre></details>
      </section>`;
  }

  /** Everything recorded about an objective beside its conversation. */
  function evidence(session, { draft, savedSection, context }) {
    const latest = session.investigations.at(-1);
    const { report } = latest;
    const { assessment } = session;
    const troubled = session.checks.some(check => ['failed', 'running', 'unknown'].includes(check.status));
    const section = (key, label, content, open) => `<details class="section" data-key="${key}" ${open ? 'open' : ''}><summary>${label}</summary>${content}</details>`;
    const limits = [...(session.turn?.messages ?? []).flatMap(item => item.runs), session.turn?.live].flatMap(run =>
      (run?.steps ?? []).flatMap(step => {
        const reason = step.limitation ?? (!step.output && !step.error && !step.diff && !step.summary && !['pending', 'running'].includes(step.state) ? 'status only' : '');
        return reason ? [`<li>${escape(run.agent)} · ${escape(step.title)} · ${escape(reason)}</li>`] : [];
      }));
    const requests = context && (session.turn?.messages ?? []).flatMap(item => item.runs).filter(run => run.agentManaged || run.usage?.contextRequests?.length);
    const recent = requests?.at(-1);
    return `${recent ? context(recent, true) : ''}${requirements(session, draft)}
      ${limits.length ? section('operation-limits', 'Tool result limits', `<ul>${limits.join('')}</ul>`, false) : ''}
      ${section('checks', `Checks (${session.checks.length})`, `<div class="timeline">${session.checks.map(checkCard).join('') || '<p class="muted">No supported check was planned.</p>'}
        ${session.unsupported.map(item => `<div class="card"><div class="head"><span class="label">${escape(item.label)}</span><span class="status unknown">Unsupported</span></div>
        ${item.scriptText ? `<code>${escape(item.scriptText)}</code>` : ''}<span class="muted">${escape(item.reason)}</span></div>`).join('')}</div>`, troubled || session.checks.length)}
      ${section('evidence', `Check runs (${session.evidence.length})`, `<div class="timeline">${session.evidence.slice().reverse().map(evidenceCard).join('') || '<p class="muted">No check has run for this objective.</p>'}</div>`, session.evidence.length)}
      ${section('local', 'Found on this computer', `<p class="meta">Read ${escape(time(latest.observedUtc))} &middot; ${plural(report.sourcesRead, 'source')} &middot; ${plural(report.relationships, 'relationship')} ${report.partial ? ' &middot; partial coverage' : ''}</p>${answerView(session)}${operatorView(session)}`, true)}
      ${section('sources', `Source references (${report.findings.length})`, `<div class="timeline">${report.findings.map(findingRow).join('') || '<p class="muted">No saved source matched the words of this message.</p>'}</div>`)}
      ${section('consumers', `Affected consumers (${report.impact.length})`, `<div class="timeline">${report.impact.map(item =>
      `<div class="card"><div class="head"><button type="button" class="link" data-action="focus" data-path="${escape(item.path)}">${escape(item.path)}:${escape(item.line)}</button>
        <button type="button" class="secondary" data-action="source" data-path="${escape(item.path)}" data-line="${escape(item.line)}">Open</button></div><span class="muted">${item.distance === 1 ? 'Uses' : `${item.distance} steps from`} ${escape(item.via)}</span></div>`).join('')
      || '<p class="muted">No consumer resolved from these files. Unresolved relationships may still exist.</p>'}</div>`)}
      ${savedSection}
      ${section('plan', 'Why these checks', `<ol class="timeline">${latest.plan.map(step => `<li class="card">${escape(step)}</li>`).join('')}</ol>${session.rules.map(rule => `<p class="muted">${escape(rule)}</p>`).join('')}
        <p class="muted">Identity of the project that was read <code>${short(latest.indexIdentity)}</code>. Relationship coverage is listed on every map edge.</p>`)}
      ${assessment ? section('managed', 'Managed review', assessmentView(session), assessment.answer || assessment.busy || assessment.pending || assessment.waiting) : ''}`;
  }

  /** How many requirements and checks need the developer, for the name of the tab. */
  const openPoints = ({ checks, criteria }) => criteria.filter(item => item.state !== 'met').length + checks.filter(check => ['failed', 'stale', 'unknown'].includes(check.status)).length;

  return { answer: answerView, card, evidence, openPoints };
};

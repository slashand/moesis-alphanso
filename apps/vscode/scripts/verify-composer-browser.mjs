import fs from 'node:fs';
import check from 'node:assert/strict';
// Run from the repository root with a local Playwright Chromium launcher. No extension, account or agent is opened.
export async function verifyComposer(chromium, dir) {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const p = await browser.newPage({ viewport: { width: 1000, height: 808 } });
  const errs = [];
  p.on('pageerror', e => { console.log(e.message.slice(0, 100), e.stack.split('\n')[1]); errs.push(e.name); });
  p.setDefaultTimeout(2300);
  const project = { identity: 'example', name: 'Example' };
  const model = { projects: [project], project, trusted: true, composer: { agentId: 'recorder', profileLabel: 'Recorder', permissionLabel: 'Agent managed', checks: [], agentCount: 1, profileAvailable: true }, pictures: { live: 'on' }, sessions: [], skills: [], activity: { edits: [], overlaps: [], runs: [] }, sash: {}, work: {}, unreadableSessions: 0 };
  const render = async (patch) => { Object.assign(model, patch); await p.evaluate(m => window.dispatchEvent(new MessageEvent('message', { data: { type: 'model', model: m } })), model); await p.waitForTimeout(70); };
  const root = 'packages/ui/';
  const markup = fs.readFileSync('apps/vscode/src/project-workspace.ts', 'utf8');
  await p.setContent('<body><div id=app data-pane="split"></div></body>');
  await p.evaluate(() => { window.sent = []; window.acquireVsCodeApi = () => ({ getState: () => window.saved, setState: x => window.saved = x, postMessage: m => window.sent.push(m) }); });
  for (const [, name] of markup.matchAll(/media\('([^']+\.(?:js|css))'\)/g)) {
    if (name.includes('scene'))
      continue;
    if (name.endsWith('css'))
      await p.addStyleTag({ path: root + name });
    else
      await p.addScriptTag({ path: root + name });
  }
  await render({ pane: 'conversation', brief: true });
  const q = s => p.locator(s), field = q('#objective'), trigger = q('#brief-chip'), panel = q('#context-info');
  const messages = () => p.evaluate(() => window.sent.splice(0));
  const reply = m => p.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), m);
  const focus = () => p.evaluate(() => document.activeElement.id);
  {
    const session = { id: 's', title: 'Task', objective: 'Verify the scheduler', checks: [], evidence: [], criteria: [], investigations: [], savedAnswers: [], turn: { messages: [], activity: { runs: [], open: [], incomplete: false } } };
    await render({ runsAvailable: true, session });
    await messages();
    const chip = q('#agents-chip'), popup = q('#agent-info');
    await chip.focus();
    await p.keyboard.press('Enter');
    check.match(await popup.innerText(), /Runs · 0/);
    session.turn.activity.incomplete = true;
    await render({ session });
    check.match(await popup.innerText(), /History unavailable/);
    session.turn.activity = { runs: [{ id: 'r', state: 'completed', agent: 'Recorder', steps: 3, changes: 1, elapsed: 1590 }], open: [] };
    const workflow = { id: 'plan', state: 'running', steps: ['a', 'b', 'c'].map((id, i) => ({ id, session: i === 0 ? 's' : i === 1 ? 'b' : undefined, after: i === 2 ? ['a', 'b'] : [], state: i === 2 ? 'queued' : 'running', text: ['Check inputs', 'Review tests', 'Compare results'][i], agent: 'Recorder' })) };
    await render({ session, workflow });
    check.match(await popup.innerText(), /Prerequisites · 1, 2/);
    for (const width of [320, 480, 680, 1000, 1440]) {
      await p.setViewportSize({ width, height: 760 });
      await p.waitForFunction(() => document.querySelector('#agent-info').getBoundingClientRect().right <= innerWidth + 1);
      await p.waitForTimeout(100);
      const r = await popup.boundingBox();
      check.ok(r.x >= 0 && r.x + r.width <= width + 1 && r.y >= 0);
      check.equal(await popup.evaluate(e => e.scrollWidth <= e.clientWidth + 1), true);
      if (dir && (width === 320 || width === 1000))
        await q('#talk').screenshot({ path: dir + '/Agents-' + width + '.png' });
    }
    await p.keyboard.press('Escape');
    check.equal(await focus(), 'agents-chip');
    check.deepEqual(await messages(), []);
    await render({ runsAvailable: false });
    check.ok(await chip.isHidden());
    check.deepEqual(errs, []);
    console.log('PASS activity');
  }
  {
    const session = { id: 's', title: 'Task', objective: 'Verify the scheduler', checks: [], evidence: [], criteria: [], investigations: [], savedAnswers: [], turn: { messages: [], activity: { runs: [], open: [], incomplete: false } } };
    await render({ runsAvailable: true, session });
    await messages();
    const btn = q('#follow-up'), hint = 'Which checks need to run again after the lockfile change?';
    const next = async (id) => { session.turn.suggestion = { id, text: hint }; await render({ session }); await field.focus(); };
    await next('a');
    await render({});
    check.ok(await btn.isVisible());
    check.equal(await field.inputValue(), '');
    check.equal(await p.evaluate(() => JSON.stringify(window.saved || {}).includes('lockfile')), false);
    for (const width of [320, 480, 680, 1000, 1440]) {
      await p.setViewportSize({ width, height: 760 });
      await p.waitForFunction(() => { const e = document.getElementById("objective"); return e.scrollHeight <= e.clientHeight + 1; });
      await p.waitForTimeout(100);
      check.ok(await field.evaluate(e => e.scrollHeight <= e.clientHeight + 1 && e.scrollWidth <= e.clientWidth + 1));
      if (dir && (width === 320 || width === 1000))
        await q('#composer').screenshot({ path: dir + '/Suggestion-' + width + '.png' });
    }
    await field.press('Escape');
    await render({});
    check.ok(await btn.isHidden());
    await next('b');
    await field.press('Shift+Tab');
    check.equal(await field.inputValue(), '');
    await render({ tabMovesFocus: true });
    await field.press('Tab');
    check.equal(await field.inputValue(), '');
    check.equal(await focus(), 'follow-up');
    await btn.press('Enter');
    check.equal(await field.inputValue(), hint);
    await render({ tabMovesFocus: false });
    check.equal(await field.inputValue(), hint);
    await field.fill('');
    await next('c');
    await field.dispatchEvent('compositionstart');
    await field.dispatchEvent('keydown', { key: 'Tab', isComposing: true });
    await field.dispatchEvent('compositionend');
    check.equal(await field.inputValue(), '');
    await next('d');
    await field.fill('Typed');
    await render({});
    check.equal(await field.inputValue(), 'Typed');
    await field.fill('');
    check.ok(await btn.isHidden());
    await next('e');
    await reply({ type: 'voice', kind: 'text', text: 'Spoken' });
    check.equal((await field.inputValue()).trim(), 'Spoken');
    await field.fill('');
    await next('f');
    await field.press('Tab');
    check.equal(await field.inputValue(), hint);
    check.deepEqual(await messages(), []);
    await field.press('End');
    await field.pressSequentially(' Explain.');
    await field.press('Enter');
    const sent = await messages();
    check.deepEqual(sent.map(m => m.type), ['submit']);
    check.equal(sent[0].text, hint + ' Explain.');
    check.deepEqual(errs, []);
    console.log('PASS predictive input');
  }
  await browser.close();
}

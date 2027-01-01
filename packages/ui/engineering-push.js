// The review before a push: what the host measured between the local work and origin, drawn as findings, a picture of how
// far the change reaches, and figures of the whole project. The page supplies its own drawing tools as `kit`.
window.moesisPush = kit => {
  'use strict';
  const { button, card, code, empty, field, h, more, note, plural, post, primary, source, table, value, when } = kit;
  const verdicts = { stop: ['Do not push yet', 'bad'], look: ['Settle these points first', 'warn'], clear: ['Nothing in the structure stands against it', 'good'] };
  const severities = { stop: ['Stop', 'bad'], look: ['Look', 'warn'], note: ['Note', 'plain'] };
  const steps = ['one step', 'two steps', 'three steps', 'more steps'];
  const number = figure => figure.toLocaleString('en-US');
  const maximumDots = 90;

  function svg(tag, attributes, ...children) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, item] of Object.entries(attributes))
      node.setAttribute(key, String(item));
    node.append(...children);
    return node;
  }

  /** The change in the middle and a ring for each further step. A dot is one file, up to a limit that the text states. */
  function ripples({ files, reached, ripples: rings }) {
    const dots = (count, near, far, name) => {
      const shown = Math.min(count, maximumDots);
      // The golden angle spreads any number of dots evenly.
      return Array.from({ length: shown }, (_, at) => {
        const distance = Math.sqrt(near * near + (far * far - near * near) * (at + .5) / shown);
        const angle = at * 2.39996;
        return svg('circle', { class: name, cx: (130 + distance * Math.cos(angle)).toFixed(1), cy: (130 + distance * Math.sin(angle)).toFixed(1), r: 2.6 });
      });
    };
    const label = `${plural(files, 'changed file')}, reaching ${plural(reached, 'more file')}: ${rings.map((count, at) => `${count} in ${steps[at]}`).join(', ')}.`;
    return svg('svg', { class: 'ripples', viewBox: '0 0 260 260', role: 'img', 'aria-label': label },
      ...[127, 106, 85, 64, 43].map(radius => svg('circle', { class: 'ring', cx: 130, cy: 130, r: radius })), ...dots(files, 0, 38, 'change'), ...rings.flatMap((count, at) => dots(count, 47 + at * 21, 61 + at * 21, `reach reach-${at + 1}`)));
  }

  /** How two figures differ. `better` says which direction is good; without it, neither is. */
  function difference(first, second, better) {
    const change = second - first;
    return h('span', { class: change && better ? `badge ${Math.sign(change) === better ? 'good' : 'bad'}` : 'badge' }, change ? `${change > 0 ? '+' : '−'}${number(Math.abs(change))}` : 'same');
  }

  function result({ at, review, stale }) {
    const { after, before, change, findings, read, state } = review;
    const [words, tone] = verdicts[review.verdict];
    const finding = item => h('li', {}, h('span', { class: `badge ${severities[item.severity][1]}` }, severities[item.severity][0]), item.path && [source(item.path, item.line), ' '], item.text, ' ', h('span', { class: 'next' }, item.next));
    const first = findings.filter(item => item.severity !== 'note');
    const notes = findings.filter(item => item.severity === 'note');
    const measures = [
      ['Files', before.files, after.files], ['Lines', before.lines, after.lines], ['References between files', before.references, after.references],
      ['Files in a cycle', before.cycleFiles, after.cycleFiles, -1], ['Source files that no test reaches', before.unreached, after.unreached, -1]
    ];
    return [
      h('p', {}, h('span', { class: `badge ${tone}` }, words), state.branch && [code(state.branch), ' '], 'against ', code(state.base), ` · ${plural(state.ahead, 'commit')} ahead, ${number(state.behind)} behind · reviewed ${when(at)}`),
      h('p', { class: 'facts' }, state.candidate === 'saved' ? 'Nothing is committed yet, so the saved edits were reviewed. ' : state.unpushed ? `${plural(state.unpushed, 'commit')} on no branch of origin yet. ` : 'Every commit is already on a branch of origin. ',
        state.fetchedUtc ? `Origin is as you fetched it ${when(state.fetchedUtc)}.` : 'When origin was fetched is not known.'),
      stale && note('The project changed since. Review it again before you push.'), review.partial && note('Part of the project could not be read, so something may be missing.'),
      first.length > 0 && h('ul', { class: 'findings' }, first.map(finding)),
      notes.length > 0 && more('push-notes', plural(notes.length, 'note'), () => h('ul', { class: 'findings' }, notes.map(finding))),
      h('div', { class: 'footprint' }, h('figure', {}, ripples(change), h('figcaption', {}, h('span', { class: 'key change' }), 'changed ', h('span', { class: 'key reach' }), `reached, by steps${Math.max(change.files, ...change.ripples) > maximumDots ? ` (at most ${maximumDots} dots for each ring)` : ''}`)),
        h('div', {}, h('p', {}, `${plural(change.files, 'file')} changed (+${number(change.added)} −${number(change.removed)}). ${plural(change.reached, 'more file')} ${change.reached === 1 ? 'depends' : 'depend'} on them, and ${plural(change.tests.length, 'test')} ${change.tests.length === 1 ? 'reaches' : 'reach'} them.`),
          table('Parts of the project', ['Part', 'Changed', 'Reached', 'Share touched'], change.areas.map(item => [item.area, number(item.changed), number(item.reached), h('progress', { max: Math.max(item.files, item.changed + item.reached, 1), value: item.changed + item.reached, 'aria-label': `${item.changed + item.reached} of ${item.files} files of ${item.area}` })])))),
      table('The whole project', ['Measure', 'Origin', 'With this work', 'Difference'], measures.map(([label, one, two, better]) => [label, number(one), number(two), difference(one, two, better)])),
      read.length > 0 && more('push-read', 'Read in this order', () => table('Read in this order', ['File', 'Lines', 'Used by', 'Tests'], read.map(item => [source(item.path), `+${number(item.added ?? 0)} −${number(item.removed ?? 0)}`, plural(item.users, 'file'), item.tests || 'None']))),
      note('This compares structure, history and added lines. No check ran, and nobody judged the logic. The skill review-before-push gives that part to your agent.'),
      h('div', { class: 'actions' }, button('push-save', 'Save as a report', () => post('savePushReview')))
    ];
  }

  return (push, base) => {
    const run = () => post('reviewPush', { base: value('push-base') });
    return card('push', 'Review before a push', 'Compares your local work with origin and measures the whole project on both sides. It runs on this computer and uses no tokens.',
      h('div', { class: 'row' }, field('push-base', 'Compare with', { value: base, placeholder: 'origin/main', run }), primary('push-review', push?.pending ? 'Reviewing…' : 'Review', run, { disabled: push?.pending })),
      push?.error && h('p', { class: 'message bad' }, push.error), push?.review ? result(push) : !push && empty('No review yet.'));
  };
};

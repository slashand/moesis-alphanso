// The wiki of the engineering page: the project described from its saved files, as the host read them. The page supplies
// its own drawing tools as `kit`.
window.moesisWiki = kit => {
  'use strict';
  const { button, card, empty, h, more, note, plural, post, source, table } = kit;
  const names = (values, none) => values.length ? values.join(', ') : none;

  return view => [
    card('wiki', 'Wiki of this project', 'Written from your saved files and kept current with them. No model writes any of it.',
      h('p', {}, `${plural(view.files, 'file')} in ${plural(view.areasTotal, 'area')}, ${plural(view.references, 'reference')}${view.commits === undefined ? '' : `, ${plural(view.commits, 'recent commit')}`}.`), view.partial && note('Part of the project could not be read, so something may be missing here.'),
      h('div', { class: 'actions' }, button('wiki-open', 'Open as a document', () => post('wikiOpen')), button('map-save', 'Save the map as a file…', () => post('mapSave')))),
    card('areas', 'Areas', 'Who looks after each area, where to start reading, and what it needs.', h('ul', { class: 'boundaries' }, view.areas.map(area => h('li', {}, h('header', {}, h('h3', {}, area.area), h('small', {}, `${plural(area.files, 'file')}, ${plural(area.tests, 'test file')}`)),
      h('dl', { class: 'contents' }, h('dt', {}, 'Looked after by'), h('dd', {}, names(area.owners, 'Nobody is named')), area.entryPoints.length > 0 && [h('dt', {}, 'Start with'), h('dd', {}, area.entryPoints.map(path => source(path)))],
        area.uses.length > 0 && [h('dt', {}, 'Uses'), h('dd', {}, names(area.uses))], area.usedBy.length > 0 && [h('dt', {}, 'Used by'), h('dd', {}, names(area.usedBy))])))), view.areasTotal > view.areas.length && note(`The first ${view.areas.length} are shown. The document holds all of them.`)),
    card('first', 'Review first', 'Ordered by size, recent changes, branches and how many files refer to each. It is not the chance of a defect.', view.first.length
      ? table('Files to review first', ['File', 'Size', 'Recent commits', 'Used by', 'Tests', 'Next'], view.first.map(item => [source(item.path), plural(item.lines, 'line'), item.changes ?? 'No history', plural(item.users, 'file'), item.tests || 'None', item.next])) : empty('No source file was read.')),
    view.unreferencedTotal > 0 && card('unreferenced', 'Nothing refers to these', 'No saved file names them. Something that loads them by configuration does not appear, so check before you remove one.',
      more('unreferenced', plural(view.unreferencedTotal, 'file'), () => h('ul', { class: 'plain' }, view.unreferenced.map(path => h('li', {}, source(path)))))),
    view.routesTotal > 0 && card('routes', 'HTTP routes', 'Addresses that stand literally in the source or in an OpenAPI document.', more('routes', plural(view.routesTotal, 'route'), () => table('HTTP routes', ['Address', 'Where'], view.routes.map(route => [h('code', {}, `${route.verb} ${route.url}`), source(route.path, route.line)]))))
  ];
};

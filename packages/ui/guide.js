// The guide inside the editor. The pages were written and checked with the website, and nothing here loads from a network.
(() => {
  'use strict';
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const { images, logo } = app.dataset;
  let pages = [];
  let site = '';
  let place = { page: 'index' };
  let found = -1;
  let index;

  const escape = value => String(value).replace(/[&<>"']/g, sign => `&#${sign.charCodeAt(0)};`);
  const pageOf = slug => pages.find(item => item.slug === slug);

  /** Pages and sections that hold every word, titles before mentions. */
  function search(text) {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const phrase = words.join(' ');
    // Only the first real query pays to normalize the shipped text.
    index ??= pages.flatMap(page => [
      { page: page.slug, title: page.title, where: page.section, body: page.label + ' ' + page.description },
      ...page.headings.map(item => ({ page: page.slug, section: item.id, title: item.text, where: page.title, body: item.body }))
    ]).map(item => ({ ...item, name: item.title.toLowerCase(), all: (item.title + ' ' + item.body).toLowerCase() }));
    return index.filter(item => words.every(word => item.all.includes(word))).map(item => ({
      ...item, rank: item.name === phrase ? 5 : item.name.startsWith(phrase) ? 4 : words.every(word => item.name.includes(word)) ? 3 : 1
    })).sort((left, right) => right.rank - left.rank).slice(0, 12);
  }

  function rail() {
    const sections = [...new Set(pages.map(item => item.section))];
    return sections.map(section => `<section><h2>${escape(section)}</h2>${pages.filter(item => item.section === section).map(item =>
      `<a href="#${item.slug}" data-page="${item.slug}"${item.slug === place.page ? ' aria-current="page"' : ''}>${escape(item.label)}</a>`).join('')}</section>`).join('');
  }

  function draw() {
    const page = pageOf(place.page);
    const at = pages.indexOf(page);
    const step = (item, label, name) => item ? `<a class="${name}" href="#${item.slug}" data-page="${item.slug}"><small>${label}</small>${escape(item.title)}</a>` : '<span></span>';
    app.innerHTML = `<header class="bar"><img src="${logo}" alt="" width="22" height="22"><h1>Moesis Guide</h1>
        <div class="search"><input type="search" id="search" placeholder="Search the guide" aria-label="Search the guide" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="results"><ul id="results" role="listbox" hidden></ul></div>
        <a class="site" href="${site}/docs${page.slug === 'index' ? '' : `/${page.slug}`}">Open on the website</a></header>
      <nav class="rail" aria-label="Guide">${rail()}</nav>
      <main tabindex="-1"><article><p class="where">${escape(page.section)}</p><h1>${escape(page.title)}</h1><p class="lead">${escape(page.description)}</p>${page.html}
        <nav class="steps" aria-label="Previous and next">${step(pages[at - 1], 'Previous', 'previous')}${step(pages[at + 1], 'Next', 'next')}</nav></article>
        <aside aria-label="On this page"><h2>On this page</h2>${page.headings.filter(item => item.level === 2).map(item => `<a href="#${page.slug}/${item.id}" data-page="${page.slug}" data-section="${item.id}">${escape(item.text)}</a>`).join('')}</aside></main>`;
    for (const image of app.querySelectorAll('article img[data-image]')) {
      image.loading = 'lazy';
      image.decoding = 'async';
      image.src = `${images}/${image.dataset.image}`;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'picture';
      button.title = 'Open the picture in its own tab';
      button.dataset.name = image.dataset.image;
      image.replaceWith(button);
      button.append(image);
    }
    for (const heading of app.querySelectorAll('article h2[id], article h3[id]')) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ask';
      button.dataset.ask = heading.id;
      button.title = 'Put this section into a new objective. Nothing is sent until you press Enter.';
      button.textContent = 'Ask about this';
      heading.append(button);
    }
    // A newly mounted rail already starts at the introduction. Avoid forcing
    // layout between the DOM replacement and the browser's first frame.
    if (at > 0)
      app.querySelector('.rail [aria-current]')?.scrollIntoView({ block: 'nearest' });
  }

  function go(next, focus = true, announce = true) {
    const moved = next.page !== place.page || !app.querySelector('article');
    place = pageOf(next.page) ? next : { page: 'index' };
    vscode.setState(place);
    if (announce)
      vscode.postMessage({ type: 'at', ...place });
    if (moved)
      draw();
    const main = app.querySelector('main');
    const target = place.section && document.getElementById(place.section);
    if (target)
      target.scrollIntoView({ block: 'start' });
    else if (!moved)
      main.scrollTop = 0;
    if (focus)
      main.focus({ preventScroll: true });
    if (moved && !target)
      app.querySelector('aside a')?.setAttribute('data-current', '');
    else
      mark();
  }

  /** The outline follows the section that is being read. */
  function mark() {
    const main = app.querySelector('main');
    const headings = [...app.querySelectorAll('article > h2[id]')];
    const top = main.getBoundingClientRect().top + 90;
    const current = headings.findLast(item => item.getBoundingClientRect().top < top) ?? headings[0];
    for (const link of app.querySelectorAll('aside a'))
      link.toggleAttribute('data-current', link.dataset.section === current?.id);
  }

  function results(field) {
    const list = document.getElementById('results');
    const items = field.value.trim().length > 1 ? search(field.value) : [];
    found = Math.min(found, items.length - 1);
    list.hidden = field.value.trim().length < 2;
    field.setAttribute('aria-expanded', String(!list.hidden));
    list.innerHTML = items.length ? items.map((item, index) => `<li role="option" id="result-${index}" aria-selected="${index === found}" data-page="${item.page}"${item.section ? ` data-section="${item.section}"` : ''}><strong>${escape(item.title)}</strong><small>${escape(item.where)}</small></li>`).join('')
      : '<li class="none">Nothing in the guide matches these words.</li>';
    if (found >= 0)
      field.setAttribute('aria-activedescendant', `result-${found}`);
    else
      field.removeAttribute('aria-activedescendant');
  }

  app.addEventListener('input', event => {
    if (event.target.id === 'search') {
      found = 0;
      results(event.target);
    }
  });
  app.addEventListener('keydown', event => {
    if (event.target.id !== 'search')
      return;
    const list = document.getElementById('results');
    const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (move) {
      event.preventDefault();
      const count = list.querySelectorAll('[role="option"]').length;
      found = count ? (found + move + count) % count : -1;
      results(event.target);
    } else if (event.key === 'Enter')
      list.querySelector('[aria-selected="true"]')?.click();
    else if (event.key === 'Escape') {
      event.target.value = '';
      results(event.target);
    }
  });
  app.addEventListener('click', event => {
    const target = event.target.closest('[data-page], [data-name], [data-ask]');
    if (!target) {
      const list = document.getElementById('results');
      if (list && event.target.id !== 'search')
        list.hidden = true;
      return;
    }
    event.preventDefault();
    if (target.dataset.name)
      vscode.postMessage({ type: 'image', name: target.dataset.name });
    else if (target.dataset.ask)
      vscode.postMessage({ type: 'ask', page: place.page, section: target.dataset.ask });
    else
      go({ page: target.dataset.page, ...target.dataset.section ? { section: target.dataset.section } : {} });
  });
  document.addEventListener('scroll', event => event.target.tagName === 'MAIN' && mark(), true);

  window.addEventListener('message', ({ data }) => {
    if (data?.type === 'guide') {
      ({ pages, site } = data);
      index = undefined;
      go(data.place, false);
    } else if (data?.type === 'go' && pages.length)
      go(data.place);
  });
  // Decode locally without another host round trip. Older webviews and an
  // unreadable seed can still request the original book over the message channel.
  async function unpack(encoded) {
    const bytes = typeof Uint8Array.fromBase64 === 'function' ? Uint8Array.fromBase64(encoded)
      : Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).json();
  }

  const seed = document.getElementById('guide-data');
  const requestBook = () => vscode.postMessage({ type: 'ready' });
  if (seed) {
    const book = unpack(seed.content.textContent);
    seed.remove();
    book.then(data => {
      ({ pages, site } = data);
      const page = pages[Number(seed.dataset.page)] ?? pageOf('index');
      const section = page.headings[Number(seed.dataset.section)]?.id;
      go({ page: page.slug, ...section ? { section } : {} }, false, false);
      vscode.postMessage({ type: 'ready', ...place });
    }, requestBook);
  } else
    requestBook();
})();

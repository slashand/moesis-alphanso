// Project paths after an `@`: both separators, quotes and spaces, and nothing outside the project.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectAnswer, questionFocus } from '../dist/project-answer.js';
import { complete, current, folder, MentionProblem, normalize, outgoing, search, suggest } from '../dist/project-mentions.js';

const paths = ['src/menu/list.ts', 'src/menu/total.ts', 'src/Menu Items/Bistro POS.ts', 'src/Menu Items/Prep/Kitchen.txt', 'src/other.ts', 'src/menu-other/next.ts', 'README.md', 'lib/Menu.ts', 'src/@types/Item.ts'];
const index = { sources: new Map(paths.map(path => [path, {}])), symbols: new Map(), identity: 'x' };
const typed = text => current(text, text.length, text.length);

for (const query of ['src/menu/', 'src\\menu\\', 'src\\menu/', 'src/menu\\', './src/menu/', '.\\src\\menu\\', '/src/menu/', '\\src\\menu\\', 'src//menu//']) {
  test(`a folder opens with either separator: ${query}`, () => {
    const state = typed(`Review @${query}`);

    assert.equal(state.query, 'src/menu/');
    assert.deepEqual(suggest(paths, query).map(item => item.path), ['src/menu', 'src/menu/list.ts', 'src/menu/total.ts']);
    assert.equal(folder(`Review @${query}`), 'src/menu/');
  });
}

for (const query of ['../', '..\\', 'src/../', 'src\\..\\', 'C:\\Users\\name', '\\\\host\\share', '//host/share', '/../file', '~/stuff', 'src:\\dir', 'src/\0', 'src/missing/']) {
  test(`nothing is offered outside the project or for a folder that is not there: ${JSON.stringify(query)}`, () => {
    assert.deepEqual(suggest(paths, query), []);
  });
}

for (const mention of ['@src/menu/list.ts', '@src\\menu\\list.ts', '@src\\menu/list.ts', '@"src/Menu Items/Bistro POS.ts"', '\'unused\' @\'src\\Menu Items\\Bistro POS.ts\'']) {
  test(`Alphanso finds the mentioned file: ${mention}`, () => {
    const expected = mention.includes('Items') ? paths[2] : paths[0];

    assert.equal(questionFocus(index, search(`Read ${mention}`)), expected);
  });
}

for (const mention of ['@src\\menu\\', '@src/menu/', '@"src\\Menu Items\\"', '@\'src/Menu Items/\'']) {
  test(`Alphanso lists the mentioned folder: ${mention}`, () => {
    const session = { investigations: [{ question: `List ${mention}`, indexIdentity: 'x', report: { findings: [], partial: false } }] };

    const answer = projectAnswer(session, index, { current: true }, false);

    assert.equal(answer.title, mention.includes('Items') ? 'src/Menu Items/' : 'src/menu/');
    assert.equal(answer.places.length, 2);
  });
}

test('a folder with a space is quoted, and the file in it closes the quote', () => {
  const text = 'Check @src\\Me and tax';
  const end = text.indexOf(' and');

  const opened = complete(text, current(text, end, end), { kind: 'folder', path: 'src/Menu Items' });
  const next = `Check ${opened.replacement}`;
  const chosen = complete(next, typed(next), { kind: 'file', path: paths[2] });

  assert.equal(opened.replacement, '@"src\\Menu Items\\');
  assert.equal(opened.open, true);
  assert.equal(chosen.replacement, '@"src\\Menu Items\\Bistro POS.ts" ');
  assert.equal(chosen.open, false);
});

test('a single quote and mixed separators keep the separator typed last', () => {
  const text = 'Check @\'src\\Menu Items/Pr';

  const state = typed(text);

  assert.equal(state.query, 'src/Menu Items/Pr');
  assert.equal(state.separator, '/');
  assert.equal(complete(text, state, { kind: 'folder', path: 'src/Menu Items/Prep', self: true }).replacement, '@\'src/Menu Items/Prep/\' ');
});

test('using a folder and choosing a file write the separator typed last', () => {
  const text = '@src/menu\\';
  const state = typed(text);

  assert.equal(complete(text, state, { kind: 'folder', path: 'src/menu', self: true }).replacement, '@src\\menu\\ ');
  assert.equal(complete(text, state, { kind: 'file', path: paths[0] }).replacement, '@src\\menu\\list.ts ');
});

test('prose, addresses, commands and plain paths are no mentions', () => {
  const message = 'mail a@b.com /test C:\\src @src\\menu\\list.ts and @"src\\Menu Items\\Bistro POS.ts"';

  for (const text of ['dev@sample.org', '/commands', '/agent', '/', 'C:\\logs\\a.txt', 'done @src/menu/ '])
    assert.equal(typed(text), undefined);

  assert.equal(search(message), 'mail a@b.com /test C:\\src src/menu/list.ts and "src/Menu Items/Bistro POS.ts"');
  assert.equal(outgoing(message), message);
  assert.equal(outgoing('@\\src\\menu\\list.ts'), '@src/menu/list.ts');
  assert.equal(outgoing('@/src/menu/list.ts'), '@src/menu/list.ts');
  assert.ok(typed('@src\\@types\\I'));
});

test('a mention that leaves the project or never closes its quote is pointed out, with the file it named', () => {
  for (const text of ['@"src\\Menu Items\\', '@../other', '@D:\\private', '@\\\\host\\share', '@\'d:\\tom and yesi/50-words/part-0002/test.xlsx\''])
    assert.throws(() => outgoing(text), MentionProblem);

  assert.throws(() => outgoing('read @\'d:\\tom and yesi/50-words/part-0002/part 0002 - 50-words-list-day-2.xlsx"'), problem => problem.file === 'part 0002 - 50-words-list-day-2.xlsx');
  assert.throws(() => outgoing('@"src\\Menu Items\\'), problem => problem.file === undefined);
});

test('a project path over 200 characters works, up to the bound', () => {
  const long = `${'folder/'.repeat(35)}name.ts`;

  assert.equal(typed(`@${long}`).query, long);
  assert.equal(suggest([long], long)[0].path, long);
  assert.equal(normalize('a'.repeat(1025)), null);
});

test('a sibling whose name differs only in case never appears in the folder that was typed', () => {
  const files = ['Menu/Alpha.ts', 'menu/Beta.ts', 'test/menu/alpha.ts'];

  assert.deepEqual(suggest(files, 'Menu\\').map(item => item.path), ['Menu', 'Menu/Alpha.ts']);
  assert.deepEqual(suggest(files, 'menu\\alpha'), []);
});

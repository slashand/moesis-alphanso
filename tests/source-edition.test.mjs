import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const extension = new URL('../apps/vscode/', import.meta.url);
const read = path => readFileSync(new URL(path, extension), 'utf8');

test('both composers load the built reference tools in browser order', () => {
  const scripts = ['vendor/sax.js', 'project-mentions.js', 'reference-readers.js', 'alphanso-visual.js', 'project-references.js', 'project-composer.js'];
  const page = {};
  page.window = page;
  for (const script of scripts)
    runInNewContext(read('media/' + script), page, { filename: script });

  assert.equal(typeof page.sax.parser, 'function');
  assert.equal(typeof page.moesisProjectMentions.suggest, 'function');
  assert.equal(typeof page.moesisReferenceReaders, 'function');
  assert.equal(typeof page.moesisVisual.review, 'function');
  assert.equal(typeof page.moesisVisualInspector, 'function');
  assert.equal(typeof page.moesisReferences, 'function');
  assert.equal(typeof page.moesisComposer, 'function');
  for (const host of ['src/overview.ts', 'src/project-workspace.ts']) {
    const source = read(host);
    let previous = -1;
    for (const script of scripts) {
      const position = source.indexOf("'" + script + "'", previous + 1);
      assert.ok(position > previous, host + ' is missing or misorders ' + script);
      previous = position;
    }
  }
});

test('the source build carries each bundled browser library notice', () => {
  for (const name of ['d3', 'sax', 'three']) {
    const notice = 'media/vendor/' + name + '.LICENSE.txt';
    assert.ok(read(notice).trim(), notice);
    assert.ok(read('THIRD-PARTY.md').includes(notice), notice);
  }
});

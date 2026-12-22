import assert from 'node:assert/strict';
import test from 'node:test';
import { versionAgreement } from '../dist/package-manifests.js';
import { questionFocus } from '../dist/project-answer.js';
import { dependencyReview } from '../dist/project-context.js';
import { indexProject, projectTestPath } from '../dist/project-intelligence.js';
import { declaredShapes } from '../dist/response-shapes.js';
import { reviewPriorities } from '../dist/review-priorities.js';
import { serviceContracts } from '../dist/service-contracts.js';

const index = (path, text) => indexProject([path], [{ path, text }]);

test('dependency review recognizes named, side-effect and dynamic imports', () => {
  const source = "import type { Entry } from 'entries';\nimport 'setup-kit';\nimport('optional-kit')";
  const review = dependencyReview(index('src/main.ts', source));

  assert.deepEqual(review.packages.map(item => item.name), ['entries', 'optional-kit', 'setup-kit']);
  assert.deepEqual(review.packages[0].names, ['Entry']);
  assert.equal(versionAgreement('^ 1.2.3', '1.2.4'), 'yes');
  assert.equal(projectTestPath('src/test_part.unit.ts'), true);
});

test('large benign inputs terminate and incomplete source gives no invented result', () => {
  const tabs = '\t'.repeat(200000);
  const words = 'word.'.repeat(40000);
  const project = index('src/main.ts', words);
  const start = performance.now();

  assert.equal(versionAgreement('^' + tabs, '1.0.0'), 'unknown');
  assert.equal(dependencyReview(index('input.ts', 'import' + tabs)).total, 0);
  assert.equal(dependencyReview(index('input.ts', 'import ' + '{'.repeat(200000))).total, 0);
  assert.equal(questionFocus(project, 'x'.repeat(200000)), undefined);
  assert.equal(projectTestPath('test_' + '.'.repeat(200000)), false);
  assert.deepEqual(declaredShapes({ path: 'input.go', text: '/* '.repeat(70000) + 'type Hidden struct {}' }), []);
  reviewPriorities(project);
  serviceContracts(index('openapi'.repeat(30000) + '.txt', ''));

  assert.ok(performance.now() - start < 2000);
});

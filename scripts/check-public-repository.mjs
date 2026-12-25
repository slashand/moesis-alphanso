#!/usr/bin/env node
// Checks the files that GitHub visitors read first: community files, issue forms, relative links, local paths,
// private environment files, license references and the changelog. It reads tracked files only and prints paths, never
// file content. Run it from the repository root: node scripts/check-public-repository.mjs

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';

const root = process.cwd();
const failures = [];
const fail = (check, detail) => failures.push(`${check}: ${detail}`);
const read = path => readFileSync(join(root, path), 'utf8');
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);

/** Files every visitor route depends on. */
const required = ['README.md', 'LICENSE.txt', 'NOTICE.txt', 'THIRD_PARTY_NOTICES.md', 'CONTRIBUTING.md', 'CODE_OF_CONDUCT.md', 'SECURITY.md', 'SUPPORT.md', 'ROADMAP.md', 'CHANGELOG.md',
  '.github/CODEOWNERS', '.github/PULL_REQUEST_TEMPLATE.md', '.github/ISSUE_TEMPLATE/config.yml', 'docs/README.md', 'docs/getting-started.md', 'docs/installation.md', 'docs/troubleshooting.md', 'docs/faq.md',
  'apps/vscode/LICENSE.txt', 'apps/vscode/THIRD-PARTY.md'];
for (const path of required)
  if (!tracked.includes(path))
    fail('community file', `${path} is missing or not tracked`);

/** Pages written for visitors. Historical engineering records are left as they were written. */
const visitorPages = tracked.filter(path => /^[^/]+\.md$/.test(path) || /^docs\/(?:[^/]+|community\/[^/]+)\.md$/.test(path) || /^\.github\/[^/]+\.md$/.test(path))
  .filter(path => !['AGENTS.md', 'CLAUDE.md', 'docs/architecture.md'].includes(path));

const anchorOf = heading => heading.trim().toLowerCase().replace(/[`*_~]/g, '').replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-');
const anchorsIn = path => new Set([...read(path).matchAll(/^#{1,6}\s+(.+?)\s*$/gm)].map(match => anchorOf(match[1])));
for (const page of visitorPages) {
  const text = read(page).replace(/```[\s\S]*?```/g, '');
  if (/github\.com\/slashand\/moesis(?:[\/.#?)]|$)/m.test(text))
    fail('link', page + ' refers to the engineering repository');
  const targets = [...text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g), ...text.matchAll(/\b(?:src|href)="([^"]+)"/g)].map(match => match[1]);
  for (const target of targets) {
    if (/^(?:[a-z][a-z0-9+.-]*:|<)/i.test(target))
      continue;
    const [file, anchor] = target.split('#');
    const resolved = file === '' ? page : normalize(join(dirname(page), decodeURIComponent(file))).replace(/\\/g, '/');
    if (resolved.startsWith('..') || !existsSync(join(root, resolved))) {
      fail('link', `${page} points to ${target}, which does not exist`);
      continue;
    }
    if (anchor && resolved.endsWith('.md') && statSync(join(root, resolved)).isFile() && !anchorsIn(resolved).has(anchor.toLowerCase()))
      fail('link', `${page} points to ${target}, but that page has no such heading`);
  }
  const lines = read(page).split('\n');
  lines.forEach((line, index) => {
    if (/\b[A-Za-z]:[\\/](?:dev|Users|Work|Private)[\\/]/.test(line) || /(?:^|[\s`'"(])\/(?:home|Users)\/[a-z][\w.-]*\//.test(line))
      fail('local path', `${page}:${index + 1} names a folder of one computer`);
  });
}

/** Labels the issue forms may set. Each must exist in the repository, or GitHub drops it silently. */
const formLabels = new Set(['type: bug', 'type: feature', 'type: documentation', 'type: performance', 'type: integration', 'type: accessibility', 'type: question', 'type: regression',
  'area: code-graph', 'area: verification', 'status: needs-triage', 'community: feedback']);
const fieldTypes = new Set(['markdown', 'textarea', 'input', 'dropdown', 'checkboxes']);
const forms = tracked.filter(path => /^\.github\/ISSUE_TEMPLATE\/[^/]+\.ya?ml$/.test(path) && !path.endsWith('config.yml'));
if (forms.length === 0)
  fail('issue form', 'no issue form is tracked');
for (const form of forms) {
  const text = read(form);
  for (const key of ['name', 'description', 'body'])
    if (!new RegExp(`^${key}:`, 'm').test(text))
      fail('issue form', `${form} has no top-level ${key}`);
  const labels = /^labels:\s*\[(.*)\]\s*$/m.exec(text);
  for (const label of labels ? [...labels[1].matchAll(/'([^']+)'/g)].map(match => match[1]) : [])
    if (!formLabels.has(label))
      fail('issue form', `${form} sets the unknown label "${label}"`);
  const types = [...text.matchAll(/^  - type:\s*(\S+)\s*$/gm)].map(match => match[1]);
  for (const type of types)
    if (!fieldTypes.has(type))
      fail('issue form', `${form} uses the unknown field type ${type}`);
  const ids = [...text.matchAll(/^    id:\s*(\S+)\s*$/gm)].map(match => match[1]);
  if (new Set(ids).size !== ids.length)
    fail('issue form', `${form} repeats a field id`);
  if (ids.length !== types.filter(type => type !== 'markdown').length)
    fail('issue form', `${form} has a field without an id`);
  if (ids.some(id => !/^[A-Za-z0-9_-]+$/.test(id)))
    fail('issue form', `${form} has an id with characters GitHub refuses`);
}
if (tracked.includes('.github/ISSUE_TEMPLATE/config.yml')) {
  const config = read('.github/ISSUE_TEMPLATE/config.yml');
  if (!/^blank_issues_enabled:\s*(?:true|false)\s*$/m.test(config))
    fail('issue form', 'config.yml does not say whether blank issues are allowed');
  if (!/url: https:\/\/github\.com\/slashand\/moesis-alphanso\/blob\/main\/SECURITY\.md$/m.test(config))
    fail('issue form', 'config.yml offers no private route for vulnerabilities');
}

for (const path of tracked) {
  if (/(?:^|\/)\.env(?:\.(?!example$)[^/]*)?$/.test(path) || /\.(?:pem|pfx|p12|key|keystore)$/.test(path) || /(?:^|\/)(?:credentials\.json|id_(?:rsa|ed25519|ecdsa))$/.test(path))
    fail('private material', `${path} looks like an environment, key or credential file and is tracked`);
  if (/^(?:apps\/(?!vscode\/)|packages\/(?!(?:alphanso|moesis|protocol|ui|workspace)\/)|docs\/history\/|deploy\/|infra\/|scripts\/release\/|\.github\/workflows\/(?!(?:repository-files|source-review|release-vsix)\.yml$))/.test(path))
    fail('scope', path);
  if (/^services\//.test(path))
    fail('private material', `${path} lies under services/, which belongs to the private repository`);
}

const extension = JSON.parse(read('apps/vscode/package.json'));
const reference = /^SEE LICENSE IN (.+)$/.exec(extension.license ?? '');
if (!reference || !tracked.includes(`apps/vscode/${reference[1]}`))
  fail('license', 'apps/vscode/package.json does not name a tracked license file');
for (const path of tracked.filter(path => /(?:^|\/)package\.json$/.test(path) && !/(?:^|\/)(?:node_modules|fixtures?|test)\//.test(path))) {
  const manifest = JSON.parse(read(path));
  if (manifest.private !== true)
    fail('license', `${path} is not marked private, so it could be published by mistake`);
  if (!/^(?:UNLICENSED|SEE LICENSE IN .+)$/.test(manifest.license ?? ''))
    fail('license', `${path} states the license "${manifest.license}", which grants rights Slashand has not approved`);
}
for (const mark of ['Copyright (c) 2026 Slashand LLC', 'grants no license'])
  if (tracked.includes('LICENSE.txt') && !read('LICENSE.txt').includes(mark))
    fail('license', `LICENSE.txt no longer says "${mark}"`);

if (tracked.includes('CHANGELOG.md') && !/^### \d{2}\.\d{4}\.\d+/m.test(read('CHANGELOG.md')))
  fail('changelog', 'CHANGELOG.md names no released version');

if (failures.length > 0) {
  console.error(`${failures.length} problem${failures.length === 1 ? '' : 's'} in the public repository files:\n`);
  for (const failure of failures)
    console.error(`  ${failure}`);
  console.error('\nFix the file named in each line, then run: node scripts/check-public-repository.mjs');
  process.exit(1);
}
console.log(`Public repository files are in order: ${required.length} community files, ${visitorPages.length} visitor pages, ${forms.length} issue forms.`);

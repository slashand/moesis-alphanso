// Copies of added files for an agent that opens them by path: saved inside the project, ignored by Git, and never outside their folder.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createRequire } from 'node:module';

const { maximumPastedBytes, maximumPictureBytes, maximumTextBytes, pastedKind, pastedPath, savePasted } = createRequire(import.meta.url)('../out/pasted-files.js');

test('a copy is saved in the attachments folder of the project, which ignores itself in Git', async t => {
  const root = mkdtempSync(join(tmpdir(), 'moesis-pasted-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const content = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('a small picture')]);
  const saved = await savePasted(root, 'C:\\Users\\someone\\Screen shot (1).png', content.toString('base64'), new Date('2026-12-21T14:05:09Z'));
  assert.match(saved.path, pastedPath);
  assert.match(saved.path, /^\.moesis\/attachments\/20261221-140509-[a-f0-9]{6}-Screen-shot-1-\.png$/);
  assert.equal(saved.bytes, content.length);
  assert.deepEqual(readFileSync(join(root, saved.path)), content);
  assert.equal(readFileSync(join(root, '.moesis/attachments/.gitignore'), 'utf8'), '*\n');
  assert.deepEqual(readdirSync(join(root, '.moesis/attachments')).sort(), ['.gitignore', saved.path.split('/').at(-1)].sort());
});

test('what is not a pasted file is refused', async t => {
  const root = mkdtempSync(join(tmpdir(), 'moesis-pasted-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  await assert.rejects(savePasted(root, 'empty.txt', ''));
  await assert.rejects(savePasted(root, 'bad.txt', 'not base64 !'));
  await assert.rejects(savePasted(root, 'large.bin', Buffer.alloc(maximumPastedBytes + 1).toString('base64')));
  await assert.rejects(savePasted(root, 'setup.exe', Buffer.from('MZ').toString('base64')), /cannot be attached/);
  await assert.rejects(savePasted(root, '.env', Buffer.from('KEY=1').toString('base64')), /credentials/);
  for (const path of ['../outside.txt', '.moesis/attachments/../../package.json', 'src/app.js', '.moesis/attachments/', '.moesis/attachments/.gitignore/x', '.moesis/attachments/a b.png'])
    assert.equal(pastedPath.test(path), false, path);
  assert.equal(existsSync(join(root, '.moesis')), false);
});

test('only pictures, PDF and text are attached, and each is judged by its own bytes', () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(8)]);
  assert.equal(pastedKind('shot.PNG', png), 'picture');
  assert.equal(pastedKind('photo.jpeg', jpeg), 'picture');
  assert.equal(pastedKind('anim.gif', Buffer.from('GIF89a....')), 'picture');
  assert.equal(pastedKind('art.webp', webp), 'picture');
  assert.equal(pastedKind('paper.pdf', Buffer.from('%PDF-1.7 ...')), 'pdf');
  assert.equal(pastedKind('notes.md', Buffer.from('# Notes\n')), 'text');
  assert.equal(pastedKind('store.mjs', Buffer.from('export const a = 1;\n')), 'text');
  // A name does not make a picture.
  assert.throws(() => pastedKind('shot.png', Buffer.from('MZ this is a program')), /not a PNG/);
  assert.throws(() => pastedKind('shot.jpg', png), /not a JPG/);
  assert.throws(() => pastedKind('paper.pdf', png), /not a PDF/);
  // Programs, archives, office documents and unknown types.
  for (const name of ['setup.exe', 'lib.dll', 'run.bat', 'install.msi', 'app.apk', 'archive.zip', 'backup.tar.gz', 'report.docx', 'sheet.xlsx', 'movie.mp4', 'data.bin', 'noextension'])
    assert.throws(() => pastedKind(name, Buffer.from('content')), /cannot be attached/, name);
  // Keys and credentials, even as text.
  for (const name of ['.env', '.env.production', 'prod.env', 'server.pem', 'id_rsa', 'private.key', 'credentials.json', 'my-secrets.yaml', 'passwords.txt'])
    assert.throws(() => pastedKind(name, Buffer.from('A=1')), /key or a credentials file/, name);
  // Text must be text, and each kind has its size.
  assert.throws(() => pastedKind('data.json', Buffer.from([0x7b, 0x00, 0x7d])), /not text/);
  assert.throws(() => pastedKind('data.txt', Buffer.from([0xff, 0xfe, 0x41])), /UTF-8/);
  assert.throws(() => pastedKind('big.txt', Buffer.alloc(maximumTextBytes + 1, 0x61)), /1 MB/);
  assert.throws(() => pastedKind('big.png', Buffer.concat([png, Buffer.alloc(maximumPictureBytes)])), /5 MB/);
});

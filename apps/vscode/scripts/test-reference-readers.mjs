// Files added to a message are read on this computer: text, Word, Excel, PowerPoint, pictures and PDF. Every archive
// here is built in the test, so no document of anyone is needed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';

const page = {};
new Function('window', readFileSync(new URL('../../../packages/ui/reference-readers.js', import.meta.url), 'utf8'))(page);
const readers = page.moesisReferenceReaders(createRequire(import.meta.url)('../../../packages/ui/vendor/sax.js'));

/** A ZIP archive of the given parts, as an office program writes one. `stored` keeps the parts unpacked. */
function archive(parts, stored = false) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(parts)) {
    const data = Buffer.from(content);
    const packed = stored ? data : deflateRawSync(data);
    const label = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(label.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(stored ? 0 : 8, 10);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(label.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, label, packed);
    centrals.push(central, label);
    offset += 30 + label.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(parts).length, 8);
  end.writeUInt16LE(Object.keys(parts).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, directory, end]));
}

const types = '<Types/>';
const document = body => archive({ '[Content_Types].xml': types, 'word/document.xml': body });
const workbookParts = {
  '[Content_Types].xml': types,
  'xl/workbook.xml': '<workbook xmlns:r="r"><sheets><sheet name="Café" r:id="A"/><sheet name="Hidden" state="veryHidden" r:id="B"/><sheet name="Lunch" r:id="C"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="A" Target="worksheets/sheet1.xml" Type="x/worksheet"/><Relationship Id="B" Target="worksheets/sheet2.xml" Type="x/worksheet"/><Relationship Id="C" Target="/xl/worksheets/sheet3.xml" Type="x/worksheet"/></Relationships>',
  'xl/sharedStrings.xml': '<sst><si><t>Name</t></si><si><t>Price</t></si><si><r><t>Fresh </t></r><r><t>tea</t></r><rPh><t>furigana</t></rPh></si><si><t>do not read</t></si><si><t>hidden row</t></si></sst>',
  'xl/worksheets/sheet1.xml': '<worksheet><cols><col min="3" max="3" hidden="1"/></cols><sheetData>' +
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>3</v></c></row>' +
    '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>3.25</v></c><c r="C2" t="s"><v>3</v></c></row>' +
    '<row r="3" hidden="1"><c r="A3" t="s"><v>4</v></c><c r="B3"><v>4</v></c></row>' +
    '<row r="4"><c r="B4"><f>2+3</f></c></row><row r="5"><c r="B5" t="b"><v>1</v></c><c r="A5"><f>1+1</f><v>2</v></c></row>' +
    '</sheetData></worksheet>',
  'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row><c r="A1" t="inlineStr"><is><t>hidden sheet</t></is></c></row></sheetData></worksheet>',
  'xl/worksheets/sheet3.xml': '<worksheet><sheetData><row><c r="B2" t="inlineStr"><is><t>Salad</t></is></c></row></sheetData></worksheet>'
};
const deckParts = {
  '[Content_Types].xml': types,
  'ppt/presentation.xml': '<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst><p:sldId id="256" r:id="S1"/><p:sldId id="257" r:id="S2"/><p:sldId id="258" r:id="S3"/></p:sldIdLst></p:presentation>',
  'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="S1" Target="slides/slide1.xml" Type="x/slide"/><Relationship Id="S2" Target="slides/slide2.xml" Type="x/slide"/><Relationship Id="S3" Target="slides/slide3.xml" Type="x/slide"/><Relationship Id="N" Target="notesMasters/notesMaster1.xml" Type="x/notesMaster"/></Relationships>',
  'ppt/slides/slide1.xml': '<p:sld xmlns:p="p" xmlns:a="a"><p:txBody><a:p><a:r><a:t>Slide One</a:t></a:r></a:p></p:txBody></p:sld>',
  'ppt/slides/slide2.xml': '<p:sld xmlns:p="p" xmlns:a="a" show="0"><p:txBody><a:p><a:r><a:t>Skipped in the show</a:t></a:r></a:p></p:txBody></p:sld>',
  'ppt/slides/slide3.xml': '<p:sld xmlns:p="p" xmlns:a="a"><p:txBody><a:p><a:r><a:t>Slide Two</a:t></a:r></a:p></p:txBody></p:sld>',
  'ppt/notesSlides/notesSlide1.xml': '<p:notes xmlns:p="p" xmlns:a="a"><a:t>private notes</a:t></p:notes>'
};
const sample = 'café 🍵\nline two';
const text = (name, content) => readers.parse(name, new Uint8Array(Buffer.from(content)));

// ---------- Text ----------
for (const [encoding, bytes] of [['UTF-8', Buffer.from(sample)], ['UTF-8 with a mark', Buffer.from(`\ufeff${sample}`)], ['UTF-16 LE', Buffer.from(`\ufeff${sample}`, 'utf16le')], ['UTF-16 BE', Buffer.from(`\ufeff${sample}`, 'utf16le').swap16()]]) {
  test(`a text file in ${encoding} with spaces in its name is read`, async () => {
    const read = await readers.parse('part 0002 - file.TXT', new Uint8Array(bytes));

    assert.equal(read.kind, 'document');
    assert.equal(read.sections[0].text, sample);
  });
}

for (const extension of ['txt', 'md', 'csv', 'tsv', 'json', 'yaml', 'js', 'py', 'xml', 'html', 'rs', 'cs', 'tsx', 'sql']) {
  test(`a .${extension} file stays the text that it is`, async () => {
    assert.equal((await text(`data.${extension}`, '<em>text</em>\r\nexample')).sections[0].text, '<em>text</em>\nexample');
  });
}

// ---------- Office documents ----------
test('a Word document gives its body and tables, without what was deleted', async () => {
  const body = '<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>Bistro &amp; Co</w:t></w:r></w:p><w:p><w:r><w:t>Café 🧾</w:t></w:r><w:r><w:t xml:space="preserve"> special</w:t></w:r></w:p>' +
    '<w:p><w:del><w:r><w:delText>removed</w:delText></w:r></w:del><w:r><w:t>kept</w:t></w:r></w:p>' +
    '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Coffee</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>3.25</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>';

  const { sections: [section], unit } = await readers.parse('notes.docx', document(body));

  assert.match(section.text, /Bistro & Co/);
  assert.match(section.text, /Café 🧾 special/);
  assert.match(section.text, /Coffee[\s\S]*3\.25/);
  assert.match(section.text, /kept/);
  assert.doesNotMatch(section.text, /removed/);
  assert.equal(unit, 'part');
});

test('a workbook gives its visible sheets and cells, and runs no formula', async () => {
  const { sections, unit } = await readers.parse('menu.xlsx', archive(workbookParts));

  assert.equal(unit, 'sheet');
  assert.deepEqual(sections.map(section => section.title), ['Café', 'Lunch']);
  assert.match(sections[0].text, /A1 {2}Name\nB1 {2}Price\nA2 {2}Fresh tea\nB2 {2}3\.25/);
  assert.match(sections[0].text, /B4 {2}\[formula, no cached value\]/);
  assert.match(sections[0].text, /B5 {2}TRUE/);
  assert.match(sections[0].text, /A5 {2}\[cached formula result\] 2/);
  assert.doesNotMatch(JSON.stringify(sections), /hidden|do not read|furigana|2\+3/i);
  assert.equal(sections[1].text, 'B2  Salad');
});

test('a presentation gives its slides in order, without hidden slides and speaker notes', async () => {
  const { sections, unit } = await readers.parse('deck.pptx', archive(deckParts));

  assert.equal(unit, 'slide');
  assert.deepEqual(sections.map(section => [section.title, section.text]), [['Slide 1', 'Slide One'], ['Slide 3', 'Slide Two']]);
});

test('an archive without compression reads the same', async () => {
  assert.equal((await readers.parse('plain.docx', archive({ '[Content_Types].xml': types, 'word/document.xml': '<d><p><t>stored</t></p></d>' }, true))).sections[0].text, 'stored');
});

for (const [name, parts] of [
  ['a macro inside', { '[Content_Types].xml': types, 'word/document.xml': '<d/>', 'word/vbaProject.bin': 'x' }],
  ['a macro content type', { '[Content_Types].xml': '<Types><Override ContentType="application/vnd.ms-word.document.macroEnabled.main+xml"/></Types>', 'word/document.xml': '<d><t>x</t></d>' }],
  ['a path that leaves the archive', { '[Content_Types].xml': types, '../bad': 'never', 'word/document.xml': '<d><t>text</t></d>' }],
  ['a document type declaration', { '[Content_Types].xml': types, 'word/document.xml': '<!DOCTYPE test><d/>' }],
  ['an entity declaration', { '[Content_Types].xml': types, 'word/document.xml': '<!ENTITY a "b"><d><t>&a;</t></d>' }],
  ['a part larger than 5 MB', { '[Content_Types].xml': types, 'word/document.xml': 'x'.repeat(5 * 1024 * 1024 + 1) }],
  ['no document part', { '[Content_Types].xml': types }],
  ['no text at all', { '[Content_Types].xml': types, 'word/document.xml': '<d><p/></d>' }]
]) {
  test(`a Word file with ${name} is refused`, async () => {
    await assert.rejects(readers.parse('file.docx', archive(parts)));
  });
}

test('a sheet that is linked from outside the workbook is never followed', async () => {
  const linked = { ...workbookParts, 'xl/_rels/workbook.xml.rels': workbookParts['xl/_rels/workbook.xml.rels'].replaceAll('Target=', 'TargetMode="External" Target=') };

  await assert.rejects(readers.parse('external.xlsx', archive(linked)));
});

test('a sheet outside the folder of worksheets is refused', async () => {
  const moved = { ...workbookParts, 'xl/_rels/workbook.xml.rels': workbookParts['xl/_rels/workbook.xml.rels'].replace('worksheets/sheet1.xml', '../word/document.xml') };

  await assert.rejects(readers.parse('moved.xlsx', archive(moved)));
});

test('a changed byte in an archive is noticed', async () => {
  const bytes = archive(workbookParts);
  const directory = Buffer.from(bytes).indexOf(Buffer.from([80, 75, 1, 2]));
  bytes[directory + 16] ^= 1;

  await assert.rejects(readers.parse('test.xlsx', bytes));
});

// ---------- What is refused by its name or content ----------
for (const [name, content] of [['.env.txt', 'test'], ['noextension', 'z'], ['id_rsa.txt', '1'], ['server.pem', 'x'], ['credentials.json', '{}'], ['path/sub.txt', 'x'], ['file.xls', 'test'], ['file.doc', 'test'], ['file.xlsm', 'test'],
['file.pdf', 'sample'], ['setup.exe', 'MZ'], ['archive.zip', 'PK'], ['a.txt', 'a\0b'], ['n.txt', ''], ['z.txt', Buffer.from([0xc0, 0x81])], ['empty.txt', '   '], ['truncated.docx', 'abc'], ['large.txt', Buffer.alloc(2 ** 21 + 1, 97)]]) {
  test(`${name} is refused`, async () => {
    await assert.rejects(text(name, content), problem => problem.constructor === Error && problem.message.length > 10 && problem.message.length < 220);
  });
}

test('an older or unknown format is told apart, and each refusal says what to do', async () => {
  await assert.rejects(text('menu.xls', 'old'), /older Excel format\. Save a copy as XLSX or export the cells as CSV/);
  await assert.rejects(text('n.txt', ''), /It is empty\. Add content and try again\./);
  await assert.rejects(text('setup.exe', 'MZ'), /Only PNG, JPG, GIF, WebP, PDF, Word, Excel, PowerPoint and common text files work\./);
  await assert.rejects(text('.env', 'KEY=1'), /key or a credentials file/);
});

test('a PDF is recognised by its own first bytes', async () => {
  assert.deepEqual(await text('report.pdf', '%PDF-1.7\nbody'), { kind: 'pdf' });
});

// ---------- Pictures ----------
function picture(extension, width = 50, height = 32) {
  const bytes = Buffer.alloc(40);
  if (extension === 'png') {
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(bytes);
    bytes.write('IHDR', 12, 'latin1');
    bytes.writeUInt32BE(width, 16);
    bytes.writeUInt32BE(height, 20);
  } else if (extension === 'gif') {
    bytes.write('GIF89a', 0, 'latin1');
    bytes.writeUInt16LE(width, 6);
    bytes.writeUInt16LE(height, 8);
  } else if (extension === 'webp') {
    bytes.write('RIFF', 0, 'latin1');
    bytes.write('WEBPVP8X', 8, 'latin1');
    bytes.writeUIntLE(width - 1, 24, 3);
    bytes.writeUIntLE(height - 1, 27, 3);
  } else {
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8]).copy(bytes);
    bytes.writeUInt16BE(height, 13);
    bytes.writeUInt16BE(width, 15);
  }
  return new Uint8Array(bytes);
}

for (const extension of ['png', 'webp', 'jpeg', 'jpg', 'gif']) {
  test(`a ${extension} picture states its own size`, async () => {
    assert.deepEqual(readers.dimensions(picture(extension), extension), [50, 32]);
    assert.deepEqual(await readers.parse(`shot.${extension}`, picture(extension)), { kind: 'picture', extension, size: [50, 32] });
  });
}

test('a picture that is not what its name says, or is too large, is refused', () => {
  assert.throws(() => readers.dimensions(picture('webp'), 'gif'), /not a GIF picture/);
  assert.throws(() => readers.dimensions(picture('png', 99999, 32), 'png'), /16 megapixels/);
  assert.throws(() => readers.dimensions(picture('png', 5000, 5000), 'png'), /16 megapixels/);
  assert.throws(() => readers.dimensions(new Uint8Array(10), 'png'), /incomplete/);
});

test('a selection is kept inside the picture, and a slip of the hand is none', () => {
  assert.deepEqual(readers.cropRect({ x: 75, y: 120 }, { x: -10, y: 33 }, 100, 100), [0, 33, 75, 67]);
  assert.equal(readers.cropRect({ x: 4, y: 4 }, { x: 6, y: 12 }, 100, 100), null);
});

test('colours and a strong edge are measured from the pixels', () => {
  const data = new Uint8ClampedArray(100 * 12 * 4);
  for (let pixel = 0; pixel < 1200; pixel++)
    data.set(pixel % 100 < 38 ? [0, 0, 0, 255] : [255, 255, 255, 255], pixel * 4);

  const measured = readers.measure({ width: 100, height: 12, data });

  assert.deepEqual(measured, { colors: ['#ffffff', '#000000'], x: ['38%'], y: [] });
  assert.match(readers.describe(measured, 100, 12, 'Match the colors'), /Match the colors\.\nSelected area 100 × 12 px\.\nApproximate colors #ffffff, #000000\.\nPossible vertical edges from left 38%\./);
});

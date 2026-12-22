// Reads a file that the developer adds to a message, on this computer and inside the page: text and source files, Word,
// Excel and PowerPoint documents, pictures and PDF. Nothing here opens a path, runs a formula or a macro, follows a link
// or sends anything. The host checks again what a page hands over.
window.moesisReferenceReaders = function(sax) {
  'use strict';
  const mebibyte = 1024 * 1024;
  /** The largest file that is read at all, and how much text can go along with one message. */
  const maximumFile = 12 * mebibyte;
  const maximumCharacters = 16000;
  const maximumPdf = 8 * mebibyte;
  const maximumText = 2 * mebibyte;
  const texts = ('txt md markdown log csv tsv json jsonc jsonl yaml yml toml ini xml svg html htm css scss less diff patch sql graphql proto ' +
    'js mjs cjs jsx ts mts cts tsx vue svelte py rb php go rs java kt swift cs c h cpp hpp m sh ps1 lua r dart').split(' ');
  const pictures = ['png', 'jpg', 'jpeg', 'gif', 'webp'];
  const documents = ['docx', 'xlsx', 'pptx'];
  /** Formats people try that have a newer or plainer form. Each says what to do instead. */
  const older = {
    doc: 'This is the older Word format. Save a copy as DOCX, then try again.',
    ppt: 'This is the older PowerPoint format. Save a copy as PPTX, then try again.',
    xls: 'This is the older Excel format. Save a copy as XLSX or export the cells as CSV, then try again.',
    xlsm: 'Workbooks with macros are not read. Save a copy as XLSX without macros, then try again.',
    docm: 'Documents with macros are not read. Save a copy as DOCX without macros, then try again.',
    pptm: 'Presentations with macros are not read. Save a copy as PPTX without macros, then try again.'
  };
  /** Names under which keys and credentials are kept. They are never read. */
  const secretName = /(?:^|[._-])(?:env|secrets?|credentials?|passwords?|npmrc|netrc|id_(?:rsa|dsa|ecdsa|ed25519))(?:$|[._-])|\.(?:pem|key|pfx|p12|jks|keystore|kdbx)$/i;
  const supported = 'Only PNG, JPG, GIF, WebP, PDF, Word, Excel, PowerPoint and common text files work.';

  function fail(message) {
    throw new Error(message);
  }

  const utf = (bytes, encoding = 'utf-8') => new TextDecoder(encoding, { fatal: true }).decode(bytes);

  function decodeText(bytes) {
    if (bytes.length > maximumText)
      fail('Text files can be 2 MB at most. Export a smaller part.');
    let text;
    try {
      text = utf(bytes, bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8');
    } catch {
      fail('This text could not be decoded. Save it as UTF-8, then try again.');
    }
    if (/[\0-\x08\x0b\x0c\x0e-\x1f]/.test(text))
      fail('This file holds binary data, not text.');
    return text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  }

  // ---------- Office archives ----------
  const crcTable = Array.from({ length: 256 }, (_, start) => {
    let value = start;
    for (let bit = 0; bit < 8; bit++)
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    return value >>> 0;
  });

  function crc(bytes) {
    let value = -1;
    for (const byte of bytes)
      value = crcTable[(value ^ byte) & 255] ^ (value >>> 8);
    return (value ^ -1) >>> 0;
  }

  /**
   * Opens a ZIP archive without unpacking it. Every entry is checked against its own header before anything is read:
   * no encryption, no path that leaves the archive, no doubled name, and bounded sizes.
   */
  function archive(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const short = at => view.getUint16(at, true);
    const long = at => view.getUint32(at, true);
    const check = ok => ok || fail('This Office file is damaged, encrypted or of an unknown kind. Save a fresh copy without a password, then try again.');
    check(bytes.length >= 22 && bytes.length <= maximumFile && long(0) === 0x04034b50);
    let end = bytes.length - 22;
    while (end >= Math.max(0, bytes.length - 65557) && long(end) !== 0x06054b50)
      end--;
    check(end >= 0 && long(end) === 0x06054b50 && end + 22 + short(end + 20) === bytes.length && long(end + 4) === 0);
    let at = long(end + 16);
    const bound = at;
    const count = short(end + 10);
    let sum = 0;
    check(count === short(end + 8) && count <= 2048 && at + long(end + 12) === end);
    const entries = new Map();
    const names = new Set();
    for (let entry = 0; entry < count; entry++) {
      check(at + 46 <= end && long(at) === 0x02014b50);
      const flags = short(at + 8);
      const method = short(at + 10);
      const size = long(at + 24);
      const packed = long(at + 20);
      const length = short(at + 28);
      const offset = long(at + 42);
      check((flags & 0x2041) === 0 && [0, 8].includes(method) && length > 0 && length <= 1024 && offset + 30 <= bound && short(at + 34) === 0);
      const name = utf(bytes.subarray(at + 46, at + 46 + length));
      check(!/^[\\\/]|[\\:\0]|(?:^|\/)\.\.?(?:\/|$)/.test(name) && !names.has(name.toLowerCase()));
      names.add(name.toLowerCase());
      if (/(?:vbaProject\.bin|\/activeX\/|\/embeddings\/|\/macrosheets\/)/i.test(name))
        fail('It holds macros or embedded programs, which are not read. Save a copy without them, then try again.');
      check(long(offset) === 0x04034b50 && short(offset + 6) === flags && short(offset + 8) === method && short(offset + 26) === length);
      check(utf(bytes.subarray(offset + 30, offset + 30 + length)) === name);
      const begin = offset + 30 + length + short(offset + 28);
      sum += size;
      check(begin + packed <= bound && sum <= 48 * mebibyte && size <= 24 * mebibyte);
      entries.set(name, { method, size, begin, packed, crc: long(at + 16) });
      at += 46 + length + short(at + 30) + short(at + 32);
    }
    check(at === end);
    let extracted = 0;

    async function read(name) {
      const record = entries.get(name);
      if (!record)
        fail('A part of this document is missing. Save it again in the program that made it, then try again.');
      const { begin, method, packed, size } = record;
      check(size <= 5 * mebibyte && (extracted += size) <= 14 * mebibyte);
      let data = bytes.subarray(begin, begin + packed);
      if (method === 8) {
        if (typeof DecompressionStream !== 'function')
          fail('This version of the editor cannot unpack Office files. Update it, or export the text.');
        const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
        data = new Uint8Array(size);
        let position = 0;
        try {
          for (; ;) {
            const { done, value } = await reader.read();
            if (done)
              break;
            check(position + value.length <= size);
            data.set(value, position);
            position += value.length;
          }
          check(position === size);
        } finally {
          await reader.cancel().catch(() => undefined);
        }
      }
      check(data.length === size && crc(data) === record.crc);
      return utf(data);
    }

    return { read, has: name => entries.has(name), names: [...entries.keys()] };
  }

  // ---------- Office XML ----------
  const malformed = () => fail('This Office file could not be read. Export the text you need, then try again.');

  /** Walks one XML part. Entities and document types are refused, and depth and size are bounded. */
  function xml(text, open, characters, close) {
    if (/<!\s*(?:ENTITY|DOCTYPE)/i.test(text))
      malformed();
    const parser = sax.parser(true, { strictEntities: true, position: false });
    const stack = [];
    let count = 0;
    parser.onerror = malformed;
    parser.onopentag = tag => {
      if (++count > 130000 || stack.length >= 80)
        malformed();
      const name = tag.name.split(':').pop();
      stack.push(name);
      open?.(name, tag.attributes, stack);
    };
    parser.ontext = parser.oncdata = value => characters?.(stack.at(-1), value, stack);
    parser.onclosetag = () => {
      close?.(stack.at(-1), stack);
      stack.pop();
    };
    parser.write(text).close();
  }

  /** The visible text of a Word body or a slide. Deleted and moved text, field codes, comments and notes are left out. */
  function body(text) {
    const excluded = new Set(['del', 'moveFrom', 'instrText', 'delText', 'comment', 'notes', 'fallback', 'Fallback']);
    let out = '';
    let omitted = 0;
    xml(text, tag => {
      if (excluded.has(tag))
        omitted++;
      if (omitted)
        return;
      if (tag === 'tab')
        out += '\t';
      if (tag === 'br' || tag === 'cr')
        out += '\n';
    }, (tag, value) => {
      if (!omitted && tag === 't')
        out += value;
    }, tag => {
      if (excluded.has(tag))
        omitted--;
      if (omitted)
        return;
      if (tag === 'p' || tag === 'tr')
        out += '\n';
      if (tag === 'tc')
        out += '\t';
    });
    return out.trim();
  }

  function relationPath(folder, target) {
    const full = target.startsWith('/') ? target.slice(1) : `${folder}/${target}`;
    if (!/^(?:xl\/worksheets|ppt\/slides)\/[A-Za-z0-9_.-]+\.xml$/.test(full))
      malformed();
    return full;
  }

  /** The visible sheets of a workbook, or the slides of a presentation, in their order. Linked parts are never followed. */
  async function parts(zip, book) {
    const folder = book ? 'xl' : 'ppt';
    const file = book ? 'workbook.xml' : 'presentation.xml';
    const references = new Map();
    const pages = [];
    xml(await zip.read(`${folder}/_rels/${file}.rels`), (tag, attributes) => {
      if (tag === 'Relationship' && attributes.TargetMode !== 'External' && attributes.Type?.endsWith(book ? '/worksheet' : '/slide')) {
        if (references.has(attributes.Id))
          malformed();
        references.set(attributes.Id, relationPath(folder, attributes.Target));
      }
    });
    xml(await zip.read(`${folder}/${file}`), (tag, attributes) => {
      if (tag !== (book ? 'sheet' : 'sldId') || ['veryHidden', 'hidden'].includes(attributes.state))
        return;
      const key = Object.keys(attributes).find(name => name.endsWith(':id'));
      const path = references.get(attributes[key]);
      if (!path)
        malformed();
      if (pages.length >= 60)
        fail('It has more than 60 sheets or slides. Export the part you need, then try again.');
      pages.push({ path, title: book ? attributes.name : `Slide ${pages.length + 1}` });
    });
    return pages;
  }

  /** The cells of every visible sheet as lines of `address  value`. Hidden rows, columns and sheets are left out. */
  async function workbook(zip) {
    const shared = [];
    let value = '';
    let inShared = false;
    let strings = 0;
    if (zip.has('xl/sharedStrings.xml')) {
      xml(await zip.read('xl/sharedStrings.xml'), tag => {
        if (tag === 'si') {
          value = '';
          inShared = true;
        }
      }, (tag, text, stack) => {
        if (tag === 't' && inShared && !stack.includes('rPh'))
          value += text;
      }, tag => {
        if (tag === 'si') {
          shared.push(value);
          inShared = false;
        }
      });
    }
    const sections = [];
    for (const { path, title } of await parts(zip, true)) {
      const hiddenColumns = [];
      const lines = [];
      let sheetData = false;
      let hidden = false;
      let discard = false;
      let cell = null;
      xml(await zip.read(path), (tag, attributes) => {
        if (tag === 'col' && /^(1|true)$/.test(attributes.hidden)) {
          if (hiddenColumns.length > 512)
            malformed();
          hiddenColumns.push([Number(attributes.min), Number(attributes.max)]);
        }
        if (tag === 'sheetData')
          sheetData = true;
        if (!sheetData)
          return;
        if (tag === 'row')
          hidden = /^(1|true)$/.test(attributes.hidden);
        if (tag === 'c') {
          const match = /^([A-Z]{1,3})[1-9]\d{0,6}$/.exec(attributes.r);
          if (!match)
            malformed();
          const column = [...match[1]].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0);
          discard = hidden || hiddenColumns.some(([low, high]) => column >= low && column <= high);
          cell = { address: attributes.r, type: attributes.t, formula: false, value: '' };
        }
        if (tag === 'f' && cell)
          cell.formula = true;
      }, (tag, text, stack) => {
        if (cell && !discard && (tag === 'v' || tag === 't' && stack.includes('is') && !stack.includes('rPh')))
          cell.value += text;
      }, tag => {
        if (tag === 'sheetData')
          sheetData = false;
        if (tag !== 'c' || !cell)
          return;
        const { address, formula, type } = cell;
        let shown = cell.value;
        cell = null;
        if (discard || (!shown && !formula))
          return;
        if (type === 's' && shown) {
          if (!/^\d+$/.test(shown) || shared[Number(shown)] === undefined)
            malformed();
          shown = shared[Number(shown)];
        }
        if (type === 'b' && shown)
          shown = shown === '1' ? 'TRUE' : 'FALSE';
        if (formula)
          shown = shown ? `[cached formula result] ${shown}` : '[formula, no cached value]';
        strings += shown.length + address.length + 3;
        if (strings > 600000)
          fail('This workbook is too large to read here. Export the rows you need as CSV, then try again.');
        lines.push(`${address}  ${shown}`);
      });
      if (lines.length)
        sections.push({ title, text: lines.join('\n') });
    }
    return sections;
  }

  // ---------- Pictures ----------
  /** The width and height that a picture states in its own header. A file that is not the picture its name says is refused. */
  function dimensions(bytes, extension) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const code = (start, length) => String.fromCharCode(...bytes.subarray(start, start + length));
    const short = at => view.getUint16(at, true);
    let width = 0;
    let height = 0;
    if (bytes.length < 24)
      fail('This picture is incomplete.');
    if (extension === 'png' && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a && code(12, 4) === 'IHDR') {
      width = view.getUint32(16);
      height = view.getUint32(20);
    } else if (extension === 'gif' && /^GIF8[79]a$/.test(code(0, 6))) {
      width = short(6);
      height = short(8);
    } else if (extension === 'webp' && code(0, 4) === 'RIFF' && code(8, 4) === 'WEBP' && bytes.length >= 30) {
      const chunk = code(12, 4);
      if (chunk === 'VP8X') {
        width = 1 + short(24) + bytes[26] * 65536;
        height = 1 + short(27) + bytes[29] * 65536;
      }
      if (chunk === 'VP8 ') {
        width = short(26) & 16383;
        height = short(28) & 16383;
      }
      if (chunk === 'VP8L') {
        const bits = view.getUint32(21, true);
        width = 1 + (bits & 16383);
        height = 1 + ((bits >>> 14) & 16383);
      }
    } else if (['jpeg', 'jpg'].includes(extension) && view.getUint16(0) === 0xffd8) {
      for (let at = 2; at + 9 < bytes.length && bytes[at] === 255;) {
        const marker = bytes[at + 1];
        const length = view.getUint16(at + 2);
        if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker)) {
          width = view.getUint16(at + 7);
          height = view.getUint16(at + 5);
          break;
        }
        if (length < 2)
          break;
        at += 2 + length;
      }
    } else
      fail(`The content is not a ${extension === 'jpg' ? 'JPEG' : extension.toUpperCase()} picture.`);
    if (!width || !height || width > 8192 || height > 8192 || width * height > 16000000)
      fail('A picture can have 16 megapixels at most, and 8,192 pixels on a side.');
    return [width, height];
  }

  /** Colours and strong edges of a picture, measured from its pixels. It describes; it does not recognise what is shown. */
  function measure({ data, height, width }) {
    const buckets = new Map();
    const edges = [new Uint32Array(width), new Uint32Array(height)];
    for (let pixel = 0; pixel < width * height; pixel++) {
      const at = pixel * 4;
      if (data[at + 3] < 100)
        continue;
      const colour = [data[at], data[at + 1], data[at + 2]];
      const key = (colour[0] >> 5) * 64 + (colour[1] >> 5) * 8 + (colour[2] >> 5);
      const bucket = buckets.get(key) ?? [0, 0, 0, 0];
      for (let channel = 0; channel < 3; channel++)
        bucket[channel] += colour[channel];
      bucket[3]++;
      buckets.set(key, bucket);
      for (const direction of [0, 1]) {
        const coordinate = direction ? Math.floor(pixel / width) : pixel % width;
        const previous = at - 4 * (direction ? width : 1);
        if (coordinate && colour.some((value, channel) => Math.abs(value - data[previous + channel]) > 36))
          edges[direction][coordinate]++;
      }
    }
    const colours = [...buckets.values()].sort((left, right) => right[3] - left[3]).slice(0, 6)
      .map(bucket => '#' + bucket.slice(0, 3).map(sum => Math.round(sum / bucket[3]).toString(16).padStart(2, '0')).join(''));

    function boundaries(counts, length) {
      const peaks = [];
      for (let at = 1; at < counts.length; at++) {
        if (counts[at] < length * .26)
          continue;
        const last = peaks.at(-1);
        if (at - last < Math.max(3, counts.length * .025)) {
          if (counts[at] > counts[last])
            peaks[peaks.length - 1] = at;
        } else
          peaks.push(at);
      }
      return peaks.sort((left, right) => counts[right] - counts[left]).slice(0, 10).sort((left, right) => left - right).map(at => `${Math.round(at / counts.length * 100)}%`);
    }

    return { colors: colours, x: boundaries(edges[0], height), y: boundaries(edges[1], width) };
  }

  /** The words that go along with a picture: what it is for, its size, and what was measured. */
  function describe(measured, width, height, intent) {
    const lines = [`Use as a visual reference. ${intent}.`, `Selected area ${width} × ${height} px.`];
    if (measured.colors.length)
      lines.push(`Approximate colors ${measured.colors.join(', ')}.`);
    if (measured.x.length)
      lines.push(`Possible vertical edges from left ${measured.x.join(', ')}.`);
    if (measured.y.length)
      lines.push(`Possible horizontal edges from top ${measured.y.join(', ')}.`);
    return [...lines, 'These are pixel measurements. Preserve the project’s domain, behavior and existing permissions.'].join('\n');
  }

  /** The rectangle between two points, inside the picture. Returns null for one too small to mean a selection. */
  function cropRect(from, to, width, height) {
    const clip = (low, high, value) => Math.min(high, Math.max(low, Math.round(value)));
    const left = clip(0, width, Math.min(from.x, to.x));
    const top = clip(0, height, Math.min(from.y, to.y));
    const wide = clip(0, width, Math.max(from.x, to.x)) - left;
    const tall = clip(0, height, Math.max(from.y, to.y)) - top;
    return wide < 4 || tall < 4 ? null : [left, top, wide, tall];
  }

  // ---------- What a file is ----------
  /**
   * Decides from the name alone whether a file can be read, before any of it is. Returns its extension. A name that
   * looks like a key or a credentials file is refused whatever its type.
   */
  function identify(name, size) {
    if (typeof name !== 'string' || !name || name.length > 240 || /[\0-\x1f/\\:\u202a-\u202e\u2066-\u2069]/.test(name))
      fail('Its name cannot be used here. Rename the file, then try again.');
    if (secretName.test(name))
      fail('This looks like a key or a credentials file, so it was not read.');
    const extension = name.includes('.') ? name.toLowerCase().split('.').at(-1) : '';
    if (Object.hasOwn(older, extension))
      fail(older[extension]);
    if (![...texts, ...documents, ...pictures, 'pdf'].includes(extension))
      fail(supported);
    if (!size)
      fail('It is empty. Add content and try again.');
    if (size > (extension === 'pdf' ? maximumPdf : maximumFile))
      fail(extension === 'pdf' ? 'A PDF can be 8 MB at most.' : 'A file can be 12 MB at most.');
    return extension;
  }

  /**
   * Reads one file. A picture is only recognised here; the page draws it. A document comes back as sections of text:
   * one for a text file or a Word document, one for each visible sheet or slide.
   */
  async function parse(name, bytes) {
    const extension = identify(name, bytes.length);
    if (pictures.includes(extension))
      return { kind: 'picture', extension, size: dimensions(bytes, extension) };
    if (extension === 'pdf') {
      if (String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-')
        fail('The content is not a PDF.');
      return { kind: 'pdf' };
    }
    let sections;
    let help = '';
    // What one section of this document is called.
    const unit = extension === 'xlsx' ? 'sheet' : extension === 'pptx' ? 'slide' : 'part';
    if (texts.includes(extension))
      sections = [{ title: 'Text', text: decodeText(bytes) }];
    else {
      const zip = archive(bytes);
      if (/macroEnabled|vbaProject/i.test(await zip.read('[Content_Types].xml')))
        fail('It holds macros, which are not read. Save a copy without macros, then try again.');
      if (extension === 'xlsx') {
        sections = await workbook(zip);
        help = 'Visible cells only, as stored: a date can show as a number, and a formula shows its last saved result. Nothing is calculated here.';
      } else if (extension === 'docx') {
        sections = [{ title: 'Document', text: body(await zip.read('word/document.xml')) }];
        help = 'Body text only. Pictures, headers, footers and comments are left out.';
      } else {
        sections = [];
        for (const page of await parts(zip, false)) {
          const part = await zip.read(page.path);
          if (/<[\w:]*sld\b[^>]*\bshow\s*=\s*["'](?:0|false)["']/.test(part))
            continue;
          sections.push({ title: page.title, text: body(part) });
        }
        help = 'Slide text only. Speaker notes, pictures and layout are left out.';
      }
    }
    sections = sections.filter(section => section.text.trim());
    if (!sections.length)
      fail('No readable text was found in it. Export the text you need, or add a screenshot.');
    return { kind: 'document', sections, help, unit };
  }

  return { cropRect, crc, describe, dimensions, identify, maximumCharacters, maximumFile, measure, parse, pictures, supported };
};

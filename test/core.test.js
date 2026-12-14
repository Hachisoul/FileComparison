'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { diffLines } = require('../src/core/diff');
const { decodeText, splitLines } = require('../src/core/extract');
const { matchPairs } = require('../src/core/scan');
const { compareFolders, compareSources, compareTexts, pairDetail } = require('../src/core/compare');
const { buildCsv } = require('../src/core/csv');

function tmpFolders(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bulkcheck-'));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return { a: path.join(root, 'A'), b: path.join(root, 'B'), root };
}

test('diffLines pairs changed lines and reports added/removed', () => {
  const { rows, stats } = diffLines(['a', 'b', 'c', 'd'], ['a', 'B', 'c', 'x', 'd']);
  assert.deepEqual(stats, { modified: 1, added: 1, deleted: 0, same: 3, changed: 2 });
  const mod = rows.find((r) => r.t === 'mod');
  assert.equal(mod.l, 2);
  assert.equal(mod.lt, 'b');
  assert.equal(mod.rt, 'B');
  const add = rows.find((r) => r.t === 'add');
  assert.equal(add.r, 4);
  assert.equal(add.rt, 'x');
});

test('diffLines honours ignore options', () => {
  assert.equal(diffLines(['A  b'], ['a b'], { ignoreWhitespace: true, ignoreCase: true }).stats.changed, 0);
  assert.equal(diffLines(['A  b'], ['a b']).stats.changed, 1);
});

test('decodeText handles BOMs, UTF-16 and binary', () => {
  assert.equal(decodeText(Buffer.from('\ufeffhi', 'utf8')), 'hi');
  assert.equal(decodeText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('héllo', 'utf16le')])), 'héllo');
  assert.equal(decodeText(Buffer.from('héllo', 'utf16le')), 'héllo');
  assert.equal(decodeText(Buffer.from([0, 1, 2, 3, 0, 200, 0, 0, 7])), null);
  assert.equal(decodeText(Buffer.from([0x63, 0x61, 0x66, 0xe9])), 'café'); // windows-1252
});

test('splitLines treats CRLF and LF the same', () => {
  assert.deepEqual(splitLines('a\r\nb\r\n'), ['a', 'b']);
  assert.deepEqual(splitLines('a\nb'), ['a', 'b']);
  assert.deepEqual(splitLines(''), []);
});

test('matchPairs matches names case-insensitively and keeps unmatched files', () => {
  const pairs = matchPairs(
    [{ rel: 'Read.TXT' }, { rel: 'a.txt' }],
    [{ rel: 'read.txt' }, { rel: 'b.txt' }],
  );
  assert.equal(pairs.length, 3);
  const read = pairs.find((p) => p.key === 'read.txt');
  assert.ok(read.left && read.right);
  assert.equal(pairs.find((p) => p.key === 'a.txt').right, null);
  assert.equal(pairs.find((p) => p.key === 'b.txt').left, null);
});

test('compareFolders gives the right status for each kind of pair', async () => {
  const { a, b } = tmpFolders({
    'A/same.txt': 'one\ntwo\n',
    'B/same.txt': 'one\ntwo\n',
    'A/eol.txt': 'one\r\ntwo\r\n',
    'B/eol.txt': 'one\ntwo\n',
    'A/changed.csv': 'id,name\n1,ann\n2,bob\n',
    'B/changed.csv': 'id,name\n1,ann\n2,rob\n3,cat\n',
    'A/sub/deep.json': '{"a":1}',
    'B/sub/deep.json': '{"a":2}',
    'A/pic.png': 'x',
    'B/pic.png': 'y',
    'A/blob.bin': Buffer.from([0, 1, 2, 0, 3]),
    'B/blob.bin': Buffer.from([0, 1, 2, 0, 4]),
    'A/only-a.md': '#',
    'B/only-b.md': '#',
  });
  const res = await compareFolders(a, b, {});
  const by = Object.fromEntries(res.map((r) => [r.name, r]));
  assert.equal(by['same.txt'].status, 'identical');
  assert.equal(by['eol.txt'].status, 'identical');
  assert.equal(by['changed.csv'].status, 'different');
  assert.deepEqual([by['changed.csv'].stats.modified, by['changed.csv'].stats.added], [1, 1]);
  assert.equal(by['sub/deep.json'].status, 'different');
  assert.equal(by['pic.png'].status, 'skipped');
  assert.equal(by['blob.bin'].status, 'different');
  assert.equal(by['blob.bin'].binary, true);
  assert.equal(by['only-a.md'].status, 'only-left');
  assert.equal(by['only-b.md'].status, 'only-right');

  const flat = await compareFolders(a, b, { recursive: false });
  assert.equal(flat.some((r) => r.name.startsWith('sub/')), false);

  const det = await pairDetail(by['changed.csv'], {});
  const mod = det.rows.find((r) => r.t === 'mod');
  assert.equal(mod.lt, '2,bob');
  assert.equal(mod.rt, '2,rob');
  assert.ok(mod.hl.left.some(([t, changed]) => changed && t === 'b'));
});

test('buildCsv lists every changed line and neutralises formulas', () => {
  const csv = buildCsv({
    leftRoot: 'C:\\A',
    rightRoot: 'C:\\B',
    results: [
      { id: 0, name: 'x.txt', status: 'different', message: '1 line differs' },
      { id: 1, name: 'y.txt', status: 'identical', message: 'Files are identical' },
    ],
    details: { 0: { rows: [{ t: 'eq', l: 1, lt: 'a', r: 1, rt: 'a' }, { t: 'mod', l: 2, lt: '=SUM(1)', r: 2, rt: 'say "hi", ok' }] } },
  });
  assert.ok(csv.startsWith('\ufeff'));
  assert.ok(csv.includes(`x.txt,Different,1 line differs,Changed,2,'=SUM(1),2,"say ""hi"", ok"`));
  assert.ok(csv.includes('y.txt,Identical,Files are identical'));
});

test('compareSources compares two single files even when names differ', async () => {
  const { a, b } = tmpFolders({ 'A/old.txt': 'x\ny\n', 'B/new.txt': 'x\nz\n' });
  const res = await compareSources(
    { kind: 'files', paths: [path.join(a, 'old.txt')] },
    { kind: 'files', paths: [path.join(b, 'new.txt')] },
  );
  assert.equal(res.length, 1);
  assert.equal(res[0].name, 'old.txt ↔ new.txt');
  assert.equal(res[0].status, 'different');
  assert.equal(res[0].stats.modified, 1);
});

test('compareSources matches several files by name, and files against a folder', async () => {
  const { a, b } = tmpFolders({
    'A/one.txt': '1', 'A/two.txt': '2', 'A/three.txt': '3',
    'B/one.txt': '1', 'B/two.txt': 'changed', 'B/extra.txt': 'e',
  });
  const files = { kind: 'files', paths: ['one.txt', 'two.txt'].map((n) => path.join(a, n)) };

  const vsFiles = await compareSources(files, { kind: 'files', paths: ['one.txt', 'extra.txt'].map((n) => path.join(b, n)) });
  assert.deepEqual(vsFiles.map((r) => [r.name, r.status]), [
    ['extra.txt', 'only-right'], ['one.txt', 'identical'], ['two.txt', 'only-left'],
  ]);

  // Files vs folder: other files in the folder are ignored.
  const vsFolder = await compareSources(files, { kind: 'folder', path: b });
  assert.deepEqual(vsFolder.map((r) => [r.name, r.status]), [['one.txt', 'identical'], ['two.txt', 'different']]);
  const reverse = await compareSources({ kind: 'folder', path: a }, { kind: 'files', paths: [path.join(b, 'two.txt')] });
  assert.deepEqual(reverse.map((r) => [r.name, r.status]), [['two.txt', 'different']]);
});

test('compareTexts compares pasted text line by line', () => {
  const res = compareTexts('one\r\ntwo\nthree', 'one\nTWO\nthree\nfour\n');
  assert.deepEqual([res.stats.modified, res.stats.added, res.stats.deleted], [1, 1, 0]);
  const mod = res.rows.find((r) => r.t === 'mod');
  assert.equal(mod.lt, 'two');
  assert.equal(mod.rt, 'TWO');
  assert.equal(compareTexts('one\ntwo', 'ONE\ntwo', { ignoreCase: true }).stats.changed, 0);
  assert.equal(compareTexts('', '').rows.length, 0);
});

test('skipBlankHeader leaves out blank lines at the top and keeps real line numbers', () => {
  const left = ['', '   ', 'id,name', '1,Ann'];
  const right = ['id,name', '1,Ann', '2,Bob'];
  assert.equal(diffLines(left, right).stats.changed, 3);
  const { rows, stats } = diffLines(left, right, { skipBlankHeader: true });
  assert.deepEqual(stats, { modified: 0, added: 1, deleted: 0, same: 2, changed: 1 });
  assert.deepEqual(rows.map((r) => [r.t, r.l, r.r]), [['eq', 3, 1], ['eq', 4, 2], ['add', null, 3]]);
  // A blank line further down is still compared.
  assert.equal(diffLines(['a', '', 'b'], ['a', 'b'], { skipBlankHeader: true }).stats.changed, 1);
  assert.equal(compareTexts('\n\nx\ny', 'x\ny', { skipBlankHeader: true }).stats.changed, 0);
});

test('skipBlankHeader numbers Excel rows from the first row with data', async () => {
  const ExcelJS = require('exceljs');
  async function book(firstRow) {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Data');
    ws.getRow(firstRow).values = ['id', 'name'];
    ws.getRow(firstRow + 1).values = [1, 'Ann'];
    return Buffer.from(await wb.xlsx.writeBuffer());
  }
  const { a, b } = tmpFolders({ 'A/x.txt': '', 'B/x.txt': '' });
  fs.writeFileSync(path.join(a, 'book.xlsx'), await book(2));
  fs.writeFileSync(path.join(b, 'book.xlsx'), await book(1));
  const src = (p) => ({ kind: 'files', paths: [path.join(p, 'book.xlsx')] });
  const [off] = await compareSources(src(a), src(b), {});
  assert.equal(off.status, 'different');
  const [on] = await compareSources(src(a), src(b), { skipBlankHeader: true });
  assert.equal(on.status, 'identical');
});

test('applyVisual marks same-text PDFs that look different', () => {
  const { applyVisual } = require('../src/core/compare');
  const same = { status: 'identical', message: 'Same content' };
  applyVisual(same, { pagesA: 3, pagesB: 3, changed: [2] });
  assert.equal(same.status, 'different');
  assert.equal(same.message, 'Same text, but page 2 looks different');
  const ok = { status: 'identical', message: 'Same content' };
  applyVisual(ok, { pagesA: 3, pagesB: 3, changed: [] });
  assert.equal(ok.status, 'identical');
  assert.equal(ok.message, 'Same text and look');
  const diff = { status: 'different', message: '2 lines differ' };
  applyVisual(diff, { pagesA: 4, pagesB: 4, changed: [3, 1] });
  assert.equal(diff.message, '2 lines differ; pages 1, 3 look different');
  applyVisual(diff, { pagesA: 4, pagesB: 4, changed: [] });
  assert.equal(diff.status, 'different');
  assert.equal(diff.message, '2 lines differ; all 4 pages look the same');
  const bad = { status: 'identical', message: 'Same content' };
  applyVisual(bad, { error: 'broken' });
  assert.equal(bad.status, 'identical');
});

test('binaryDiff finds the differing places', () => {
  const { binaryDiff } = require('../src/core/binary');
  const a = Buffer.from('%PDF-1.7 hello world, this is page one....');
  const b = Buffer.from('%PDF-1.7 hello WORLD, this is page one....!!');
  const d = binaryDiff(a, b);
  assert.equal(d.identical, false);
  assert.equal(d.firstDiff, 15);
  assert.equal(d.diffBytes, 5 + 2);
  assert.equal(d.placeCount, 2);
  assert.deepEqual([d.places[0].start, d.places[0].end], [15, 20]);
  assert.equal(d.places[1].tail, true);
  assert.equal(d.places[0].rows[0].off, 0);
  assert.equal(d.places[0].rows[0].a.length, 16);
  assert.equal(binaryDiff(a, Buffer.from(a)).identical, true);
  assert.match(d.sha256A, /^[0-9a-f]{64}$/);
});

test('inlineDiff marks only the changed characters within a line', () => {
  const { inlineDiff } = require('../src/core/diff');
  const changed = (segs) => segs.filter(([, c]) => c).map(([t]) => t);

  // Text added at the end: only the new part is marked, even though it is longer than what is kept.
  let hl = inlineDiff('abc', 'abcfffg');
  assert.deepEqual(changed(hl.left), []);
  assert.deepEqual(changed(hl.right), ['fffg']);

  hl = inlineDiff('abcdefghijk', 'abc');
  assert.deepEqual(changed(hl.left), ['defghijk']);

  // Scattered edits fall back to whole words instead of stray letters.
  hl = inlineDiff('price = 100 USD', 'price = 250 EUR');
  assert.deepEqual(changed(hl.left), ['100', 'USD']);
  assert.deepEqual(changed(hl.right), ['250', 'EUR']);

  // Differences are always marked, even when the lines share nothing.
  hl = inlineDiff('hello world', 'goodbye moon');
  assert.deepEqual(changed(hl.left), ['hello', 'world']);
  assert.deepEqual(changed(hl.right), ['goodbye', 'moon']);
  hl = inlineDiff('abcdef', '');
  assert.deepEqual(changed(hl.left), ['abcdef']);
  assert.deepEqual(hl.right, []);

  // Very long lines still get their changed middle marked.
  const long = 'x'.repeat(3000);
  hl = inlineDiff(long + 'AAA' + long, long + 'BBBB' + long);
  assert.deepEqual(changed(hl.left), ['AAA']);
  assert.deepEqual(changed(hl.right), ['BBBB']);
});

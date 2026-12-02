'use strict';

const fs = require('fs/promises');
const path = require('path');
const { listFiles, matchPairs } = require('./scan');
const { extract, splitLines } = require('./extract');
const { diffLines, inlineDiff } = require('./diff');
const { classify } = require('./filetypes');

const FORMAT_NAME = { pdf: 'PDF text', docx: 'Word text', xlsx: 'Excel cells', auto: 'File' };

async function sameBytes(aPath, bPath, aSize, bSize) {
  if (aSize !== bSize) return false;
  const [a, b] = await Promise.all([fs.readFile(aPath), fs.readFile(bPath)]);
  return a.equals(b);
}

/** Compares one matched pair. Returns the summary entry (no line rows). */
async function comparePair(pair, opts = {}) {
  const base = {
    name: pair.name,
    left: pair.left ? { path: pair.left.abs, size: pair.left.size } : null,
    right: pair.right ? { path: pair.right.abs, size: pair.right.size } : null,
  };
  if (!pair.left) return { ...base, status: 'only-right', message: 'Only in B' };
  if (!pair.right) return { ...base, status: 'only-left', message: 'Only in A' };

  try {
    const type = classify(pair.left.abs);
    if (type === 'image') return { ...base, status: 'skipped', message: 'Image file (not compared)' };
    if (type === 'video') return { ...base, status: 'skipped', message: 'Video file (not compared)' };

    if (await sameBytes(pair.left.abs, pair.right.abs, pair.left.size, pair.right.size)) {
      return { ...base, status: 'identical', format: FORMAT_NAME[type] || 'File', message: 'Files are identical' };
    }

    const [l, r] = await Promise.all([extract(pair.left.abs, opts), extract(pair.right.abs, opts)]);

    if (l.kind === 'text' && r.kind === 'text') {
      const { stats, approximate } = diffLines(l.lines, r.lines, opts);
      const status = stats.changed === 0 ? 'identical' : 'different';
      let message;
      if (status === 'identical') {
        message = l.format === 'Text' ? 'Same content (only line endings, encoding or ignored differences)' : 'Same content';
      } else {
        message = stats.changed === 1 ? '1 line differs' : `${stats.changed} lines differ`;
      }
      return {
        ...base,
        status,
        format: l.format,
        stats,
        approximate,
        lineCount: { left: l.lines.length, right: r.lines.length },
        message,
      };
    }

    // At least one side is binary: we can only say whether the bytes differ.
    return {
      ...base,
      status: 'different',
      format: 'Binary',
      binary: true,
      message: 'Binary content differs (no line view for this file type)',
    };
  } catch (err) {
    return { ...base, status: 'error', message: `Could not read: ${err.message}` };
  }
}

/**
 * Compares two folders. `onProgress(done, total, entry)` is called after each pair.
 */
async function compareFolders(leftRoot, rightRoot, opts = {}, onProgress = () => {}) {
  return compareSources({ kind: 'folder', path: leftRoot }, { kind: 'folder', path: rightRoot }, opts, onProgress);
}

async function filesOf(paths) {
  return Promise.all(paths.map(async (abs) => {
    const st = await fs.stat(abs);
    return { rel: path.basename(abs), abs, size: st.size };
  }));
}

async function sourceFiles(src, opts) {
  if (src.kind === 'files') return filesOf(src.paths);
  return listFiles(src.path, { recursive: opts.recursive !== false });
}

/**
 * Builds the list of pairs for two sources. A source is
 *   { kind: 'folder', path } or { kind: 'files', paths: [...] }.
 * - One file on each side: they are compared directly, even if the names differ.
 * - Files on one side and a folder on the other: each file is matched to the
 *   same-named file in the folder; other files in the folder are ignored.
 * - Otherwise files are matched by name (and subfolder path for folders).
 */
async function buildPairs(left, right, opts = {}) {
  const [lf, rf] = await Promise.all([sourceFiles(left, opts), sourceFiles(right, opts)]);
  if (left.kind === 'files' && right.kind === 'files' && lf.length === 1 && rf.length === 1) {
    const [a] = lf;
    const [b] = rf;
    const name = a.rel.toLowerCase() === b.rel.toLowerCase() ? a.rel : `${a.rel} ↔ ${b.rel}`;
    return [{ key: name.toLowerCase(), name, left: a, right: b }];
  }
  let pairs = matchPairs(lf, rf);
  if (left.kind === 'files' && right.kind === 'folder') pairs = pairs.filter((p) => p.left);
  if (right.kind === 'files' && left.kind === 'folder') pairs = pairs.filter((p) => p.right);
  return pairs;
}

async function compareSources(left, right, opts = {}, onProgress = () => {}) {
  const pairs = await buildPairs(left, right, opts);
  const results = new Array(pairs.length);
  let next = 0;
  let done = 0;
  const workers = Math.min(4, pairs.length);
  async function worker() {
    while (next < pairs.length) {
      const idx = next++;
      const entry = await comparePair(pairs[idx], opts);
      entry.id = idx;
      results[idx] = entry;
      done++;
      onProgress(done, pairs.length, entry);
      // Let the event loop breathe between files.
      await new Promise((res) => setImmediate(res));
    }
  }
  await Promise.all(Array.from({ length: workers }, worker));
  return results;
}

/** Full line rows for one compared entry, with inline highlights on modified lines. */
async function pairDetail(entry, opts = {}) {
  if (!entry.left || !entry.right) return { rows: [], note: entry.message };
  const [l, r] = await Promise.all([extract(entry.left.path, opts), extract(entry.right.path, opts)]);
  if (l.kind !== 'text' || r.kind !== 'text') return { rows: [], note: entry.message };
  const res = diffLines(l.lines, r.lines, opts);
  for (const row of res.rows) {
    if (row.t === 'mod') row.hl = inlineDiff(row.lt, row.rt);
  }
  return res;
}

/** Compares two pasted texts. Returns { rows, stats, approximate } with inline highlights. */
function compareTexts(a, b, opts = {}) {
  const res = diffLines(splitLines(a), splitLines(b), opts);
  for (const row of res.rows) {
    if (row.t === 'mod') row.hl = inlineDiff(row.lt, row.rt);
  }
  return res;
}

function pageList(list, max = 12) {
  return list.length > max ? `${list.slice(0, max).join(', ')} and ${list.length - max} more` : list.join(', ');
}

/**
 * Adds the result of a visual (page picture) check to a compared PDF entry:
 * `visual` is { pagesA, pagesB, changed: [page numbers] } or { error }.
 * A PDF with the same text that looks different becomes 'different'.
 */
function applyVisual(entry, visual) {
  if (!entry.textStatus) {
    entry.textStatus = entry.status;
    entry.textMessage = entry.message;
  }
  const textSame = entry.textStatus === 'identical';
  let look;
  if (visual.error) {
    entry.visual = { error: String(visual.error) };
    look = `pages could not be checked visually (${entry.visual.error})`;
    entry.status = entry.textStatus;
  } else {
    const changed = (Array.isArray(visual.changed) ? visual.changed : [])
      .filter((n) => Number.isInteger(n) && n > 0)
      .sort((a, b) => a - b);
    const pagesA = Number(visual.pagesA) || 0;
    const pagesB = Number(visual.pagesB) || 0;
    entry.visual = { pagesA, pagesB, changed };
    if (!changed.length) look = pagesA === 1 ? 'the page looks the same' : `all ${pagesA} pages look the same`;
    else if (changed.length === 1) look = `page ${changed[0]} looks different`;
    else look = `pages ${pageList(changed)} look different`;
    entry.status = changed.length ? 'different' : entry.textStatus;
  }
  if (textSame) entry.message = visual.error ? `Same text, but ${look}` : (entry.visual.changed.length ? `Same text, but ${look}` : 'Same text and look');
  else entry.message = `${entry.textMessage}; ${look}`;
  return entry;
}

module.exports = { applyVisual, compareTexts, compareFolders, compareSources, buildPairs, comparePair, pairDetail };

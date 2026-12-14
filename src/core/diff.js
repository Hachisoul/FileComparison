'use strict';

const Diff = require('diff');

function normalizer({ ignoreWhitespace = false, ignoreCase = false } = {}) {
  return (s) => {
    let v = s;
    if (ignoreWhitespace) v = v.replace(/\s+/g, ' ').trim();
    if (ignoreCase) v = v.toLowerCase();
    return v;
  };
}

/**
 * Line-by-line comparison of two arrays of lines.
 * With `skipBlankHeader`, blank lines at the top of either side are left out;
 * line numbers still count them, so they match the file.
 * Returns { rows, stats } where each row is
 *   { t: 'eq'|'mod'|'del'|'add', l: leftLineNo|null, lt: leftText|null, r: rightLineNo|null, rt: rightText|null }
 */
function diffLines(left, right, opts = {}) {
  if (opts.skipBlankHeader) {
    const offL = leadingBlankLines(left);
    const offR = leadingBlankLines(right);
    if (offL || offR) {
      const res = diffLines(left.slice(offL), right.slice(offR), { ...opts, skipBlankHeader: false });
      for (const row of res.rows) {
        if (row.l != null) row.l += offL;
        if (row.r != null) row.r += offR;
      }
      return res;
    }
  }
  const norm = normalizer(opts);
  const a = left.map(norm);
  const b = right.map(norm);
  const rows = [];

  let changes = null;
  if (a.length + b.length > 0) {
    changes = Diff.diffArrays(a, b, { timeout: opts.timeoutMs || 8000 });
  } else {
    changes = [];
  }

  if (changes === undefined) {
    // Too expensive to align: compare line by line in place.
    const n = Math.max(left.length, right.length);
    for (let k = 0; k < n; k++) {
      const hasL = k < left.length;
      const hasR = k < right.length;
      let t = 'eq';
      if (hasL && hasR) t = a[k] === b[k] ? 'eq' : 'mod';
      else t = hasL ? 'del' : 'add';
      rows.push({ t, l: hasL ? k + 1 : null, lt: hasL ? left[k] : null, r: hasR ? k + 1 : null, rt: hasR ? right[k] : null });
    }
    return { rows, stats: statsOf(rows), approximate: true };
  }

  let i = 0;
  let j = 0;
  let pendDel = [];
  let pendAdd = [];
  const flush = () => {
    const n = Math.max(pendDel.length, pendAdd.length);
    for (let k = 0; k < n; k++) {
      const d = pendDel[k];
      const ad = pendAdd[k];
      if (d !== undefined && ad !== undefined) rows.push({ t: 'mod', l: d + 1, lt: left[d], r: ad + 1, rt: right[ad] });
      else if (d !== undefined) rows.push({ t: 'del', l: d + 1, lt: left[d], r: null, rt: null });
      else rows.push({ t: 'add', l: null, lt: null, r: ad + 1, rt: right[ad] });
    }
    pendDel = [];
    pendAdd = [];
  };

  for (const ch of changes) {
    const count = ch.count ?? ch.value.length;
    if (ch.removed) {
      for (let k = 0; k < count; k++) pendDel.push(i++);
    } else if (ch.added) {
      for (let k = 0; k < count; k++) pendAdd.push(j++);
    } else {
      flush();
      for (let k = 0; k < count; k++) {
        rows.push({ t: 'eq', l: i + 1, lt: left[i], r: j + 1, rt: right[j] });
        i++;
        j++;
      }
    }
  }
  flush();
  return { rows, stats: statsOf(rows), approximate: false };
}

/** Number of blank (empty or whitespace-only) lines at the top. */
function leadingBlankLines(lines) {
  let n = 0;
  while (n < lines.length && lines[n].trim() === '') n++;
  return n;
}

function statsOf(rows) {
  const s = { modified: 0, added: 0, deleted: 0, same: 0 };
  for (const r of rows) {
    if (r.t === 'mod') s.modified++;
    else if (r.t === 'add') s.added++;
    else if (r.t === 'del') s.deleted++;
    else s.same++;
  }
  s.changed = s.modified + s.added + s.deleted;
  return s;
}

/**
 * Character- or word-level highlight for a modified line pair.
 * Returns { left: [[text, changed]], right: [[text, changed]] }. Every
 * difference is always marked, however much or little the two lines share;
 * the row itself keeps its own "changed" background as well.
 *
 * Character level is tried first, because it pins down small edits exactly
 * ("abc" vs "abcfffg" marks only "fffg"). When that would scatter single
 * letters across the line, whole words are compared instead.
 */
function inlineDiff(lt, rt) {
  lt = lt ?? '';
  rt = rt ?? '';
  if (lt.length + rt.length > 4000) return prefixSuffix(lt, rt); // too long for a full diff
  if (lt.length + rt.length <= 600) {
    const chars = Diff.diffChars(lt, rt);
    if (readableChars(chars, lt, rt)) return split(chars);
  }
  return split(Diff.diffWordsWithSpace(lt, rt));
}

/** Cheap highlight for very long lines: keeps the shared start and end, marks the middle. */
function prefixSuffix(lt, rt) {
  const max = Math.min(lt.length, rt.length);
  let pre = 0;
  while (pre < max && lt[pre] === rt[pre]) pre++;
  let suf = 0;
  while (suf < max - pre && lt[lt.length - 1 - suf] === rt[rt.length - 1 - suf]) suf++;
  const side = (t) => {
    const segs = [];
    if (pre) segs.push([t.slice(0, pre), false]);
    if (t.length - pre - suf > 0) segs.push([t.slice(pre, t.length - suf), true]);
    if (suf) segs.push([t.slice(t.length - suf), false]);
    return segs;
  };
  return { left: side(lt), right: side(rt) };
}

/** True when a character diff reads as a few clear edits rather than confetti. */
function readableChars(parts, lt, rt) {
  const common = parts.reduce((n, p) => (p.added || p.removed ? n : n + p.value.length), 0);
  const chunks = parts.filter((p) => p.added || p.removed).length;
  const shorter = Math.min(lt.length, rt.length);
  const longer = Math.max(lt.length, rt.length);
  // One or two edits (text added, removed or replaced in one place) are always clear,
  // as long as most of the shorter line is kept.
  if (chunks <= 2 && common >= shorter * 0.5) return true;
  if (chunks > 8 || common < longer * 0.6) return false;
  // Stray one- or two-letter matches between edits ("1|0|0" vs "25|0") are noise:
  // whole words read better there.
  for (let k = 1; k < parts.length - 1; k++) {
    const p = parts[k];
    if (!p.added && !p.removed && p.value.length < 3) return false;
  }
  return true;
}

function split(parts) {
  const left = [];
  const right = [];
  for (const p of parts) {
    if (p.added) right.push([p.value, true]);
    else if (p.removed) left.push([p.value, true]);
    else {
      left.push([p.value, false]);
      right.push([p.value, false]);
    }
  }
  return { left, right };
}

module.exports = { diffLines, inlineDiff, statsOf };

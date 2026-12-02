'use strict';

const crypto = require('crypto');

const ROW = 16; // bytes per hex row
const JOIN = 8; // differing runs closer than this are shown as one place
const MAX_PLACES = 200; // places listed in detail
const MAX_ROWS = 6; // hex rows shown per place (start of the place)

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * Byte-by-byte comparison of two buffers, position by position (like `fc /b`).
 * Returns sizes, SHA-256 hashes, the count of differing bytes, and the places
 * (runs of differing bytes) with hex rows for each, from both files.
 */
function binaryDiff(a, b) {
  const sizeA = a.length;
  const sizeB = b.length;
  const common = Math.min(sizeA, sizeB);
  const res = {
    sizeA,
    sizeB,
    sha256A: sha256(a),
    sha256B: sha256(b),
    identical: sizeA === sizeB && a.equals(b),
    diffBytes: Math.abs(sizeA - sizeB),
    firstDiff: -1,
    places: [],
    placeCount: 0,
  };
  if (res.identical) return res;

  // Runs of differing positions within the common length, joined when close.
  let runStart = -1;
  let runEnd = -1;
  const flush = () => {
    if (runStart < 0) return;
    res.placeCount++;
    if (res.places.length < MAX_PLACES) res.places.push({ start: runStart, end: runEnd });
    runStart = -1;
  };
  for (let i = 0; i < common; i++) {
    if (a[i] === b[i]) continue;
    res.diffBytes++;
    if (res.firstDiff < 0) res.firstDiff = i;
    if (runStart >= 0 && i - runEnd <= JOIN) runEnd = i + 1;
    else {
      flush();
      runStart = i;
      runEnd = i + 1;
    }
  }
  flush();
  if (sizeA !== sizeB) {
    // The extra bytes at the end of the longer file are one more place.
    if (res.firstDiff < 0) res.firstDiff = common;
    res.placeCount++;
    if (res.places.length < MAX_PLACES) res.places.push({ start: common, end: Math.max(sizeA, sizeB), tail: true });
  }

  for (const p of res.places) {
    const first = Math.floor(p.start / ROW) * ROW;
    const last = Math.min(Math.floor((p.end - 1) / ROW) * ROW, first + (MAX_ROWS - 1) * ROW);
    p.rows = [];
    for (let off = first; off <= last; off += ROW) {
      p.rows.push({
        off,
        a: sizeA > off ? Array.from(a.subarray(off, Math.min(off + ROW, sizeA))) : [],
        b: sizeB > off ? Array.from(b.subarray(off, Math.min(off + ROW, sizeB))) : [],
      });
    }
    p.more = Math.max(0, Math.floor((p.end - 1) / ROW) * ROW - last) / ROW; // hidden rows
  }
  return res;
}

module.exports = { binaryDiff, ROW };

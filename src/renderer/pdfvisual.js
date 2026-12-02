// Visual PDF comparison: draws every page of both PDFs the way a PDF viewer
// does, compares the pictures pixel by pixel and boxes the areas that differ.
// Loaded on demand by app.js with import('./pdfvisual.js').

import * as pdfjs from '../../node_modules/pdfjs-dist/build/pdf.min.mjs';

const BASE = new URL('../../node_modules/pdfjs-dist/', import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = `${BASE}build/pdf.worker.min.mjs`;

const CHECK_WIDTH = 1000; // pixels across a page when checking for differences
const SHOW_WIDTH = 1400; // pixels across a page when showing it
const PIXEL_TOLERANCE = 40; // per colour channel, 0-255
const CELL = 6; // changed pixels are grouped in CELL x CELL squares
const CELL_MIN = 2; // a square needs this many changed pixels to count
const MERGE = 3; // squares this close together (in squares) form one area

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

async function openDoc(bytes) {
  const task = pdfjs.getDocument({
    data: bytes,
    cMapUrl: `${BASE}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${BASE}standard_fonts/`,
    wasmUrl: `${BASE}wasm/`,
    iccUrl: `${BASE}iccs/`,
    isEvalSupported: false,
    enableXfa: false,
    verbosity: 0,
  });
  return { task, doc: await task.promise };
}

/** Draws one page on a white canvas of the given size (in pixels), at `scale` pixels per point. */
async function drawPage(doc, n, scale, width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true, alpha: false });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  if (!doc || n > doc.numPages) return canvas;
  const page = await doc.getPage(n);
  const viewport = page.getViewport({ scale });
  await page.render({ canvasContext: ctx, canvas, viewport, background: '#ffffff' }).promise;
  return canvas;
}

function pixels(canvas) {
  return canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height).data;
}

/** Marks which pixels differ. Returns { mask (1 = differs), count }. */
function diffMask(a, b, width, height) {
  const mask = new Uint8Array(width * height);
  let count = 0;
  for (let i = 0, p = 0; p < mask.length; p++, i += 4) {
    if (Math.abs(a[i] - b[i]) > PIXEL_TOLERANCE
      || Math.abs(a[i + 1] - b[i + 1]) > PIXEL_TOLERANCE
      || Math.abs(a[i + 2] - b[i + 2]) > PIXEL_TOLERANCE) {
      mask[p] = 1;
      count++;
    }
  }
  return { mask, count };
}

/** Groups differing pixels into rectangles, as fractions (0-1) of the canvas size. */
function changedAreas(mask, width, height) {
  const cw = Math.ceil(width / CELL);
  const ch = Math.ceil(height / CELL);
  const counts = new Uint16Array(cw * ch);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const crow = Math.floor(y / CELL) * cw;
    for (let x = 0; x < width; x++) if (mask[row + x]) counts[crow + Math.floor(x / CELL)]++;
  }
  const hot = new Uint8Array(cw * ch);
  for (let i = 0; i < hot.length; i++) hot[i] = counts[i] >= CELL_MIN ? 1 : 0;

  // Join squares that are close to each other into one area (flood fill with a reach of MERGE).
  const seen = new Uint8Array(cw * ch);
  const boxes = [];
  for (let start = 0; start < hot.length; start++) {
    if (!hot[start] || seen[start]) continue;
    let x0 = Infinity; let y0 = Infinity; let x1 = -1; let y1 = -1;
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const c = stack.pop();
      const cx = c % cw;
      const cy = (c - cx) / cw;
      if (cx < x0) x0 = cx;
      if (cx > x1) x1 = cx;
      if (cy < y0) y0 = cy;
      if (cy > y1) y1 = cy;
      for (let dy = -MERGE; dy <= MERGE; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= ch) continue;
        for (let dx = -MERGE; dx <= MERGE; dx++) {
          const nx = cx + dx;
          if (nx < 0 || nx >= cw) continue;
          const nc = ny * cw + nx;
          if (hot[nc] && !seen[nc]) { seen[nc] = 1; stack.push(nc); }
        }
      }
    }
    const pad = 4;
    const left = Math.max(0, x0 * CELL - pad);
    const top = Math.max(0, y0 * CELL - pad);
    const right = Math.min(width, (x1 + 1) * CELL + pad);
    const bottom = Math.min(height, (y1 + 1) * CELL + pad);
    boxes.push({ x: left / width, y: top / height, w: (right - left) / width, h: (bottom - top) / height });
  }
  boxes.sort((p, q) => p.y - q.y || p.x - q.x);
  return boxes;
}

/** Size of page n in points, or null when the document has no such page. */
async function pageSize(doc, n) {
  if (!doc || n > doc.numPages) return null;
  const page = await doc.getPage(n);
  const vp = page.getViewport({ scale: 1 });
  return { w: vp.width, h: vp.height };
}

/**
 * Pixels per point and canvas size so that both pages fit, each drawn from the
 * top-left corner, `target` pixels across the wider one.
 */
function frame(sa, sb, target) {
  const w = Math.max(sa?.w || 0, sb?.w || 0);
  const h = Math.max(sa?.h || 0, sb?.h || 0);
  const scale = target / w;
  return { scale, width: Math.round(w * scale), height: Math.round(h * scale), w, h };
}

/** Checks one pair of pages. */
async function checkPage(da, db, n) {
  const [sa, sb] = await Promise.all([pageSize(da, n), pageSize(db, n)]);
  const info = { n, a: sa, b: sb, boxes: [], sizeDiffers: false };
  if (!sa || !sb) {
    info.status = sa ? 'only-a' : 'only-b';
    return info;
  }
  info.sizeDiffers = Math.abs(sa.w - sb.w) > 1 || Math.abs(sa.h - sb.h) > 1;
  const f = frame(sa, sb, CHECK_WIDTH);
  const [ca, cb] = await Promise.all([
    drawPage(da, n, f.scale, f.width, f.height),
    drawPage(db, n, f.scale, f.width, f.height),
  ]);
  const { mask, count } = diffMask(pixels(ca), pixels(cb), f.width, f.height);
  info.boxes = count ? changedAreas(mask, f.width, f.height) : [];
  info.status = info.boxes.length || info.sizeDiffers ? 'changed' : 'same';
  ca.width = 0; cb.width = 0; // free the memory now
  return info;
}

/**
 * Picture of the differences: unchanged parts faded, ink only in A in red,
 * ink only in B in green, other changes (such as colour) in orange.
 */
function differenceCanvas(ca, cb) {
  const { width, height } = ca;
  const a = pixels(ca);
  const b = pixels(cb);
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  const ctx = out.getContext('2d');
  const img = ctx.createImageData(width, height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const ar = a[i]; const ag = a[i + 1]; const ab = a[i + 2];
    const br = b[i]; const bg = b[i + 1]; const bb = b[i + 2];
    const differs = Math.abs(ar - br) > PIXEL_TOLERANCE || Math.abs(ag - bg) > PIXEL_TOLERANCE || Math.abs(ab - bb) > PIXEL_TOLERANCE;
    if (differs) {
      const la = 0.299 * ar + 0.587 * ag + 0.114 * ab;
      const lb = 0.299 * br + 0.587 * bg + 0.114 * bb;
      if (la < 200 && lb >= 200) { d[i] = 222; d[i + 1] = 38; d[i + 2] = 38; } // only in A
      else if (lb < 200 && la >= 200) { d[i] = 22; d[i + 1] = 150; d[i + 2] = 60; } // only in B
      else { d[i] = 240; d[i + 1] = 140; d[i + 2] = 0; } // changed colour
    } else {
      const l = 0.299 * br + 0.587 * bg + 0.114 * bb;
      const v = 255 - (255 - l) * 0.25; // faded
      d[i] = v; d[i + 1] = v; d[i + 2] = v;
    }
    d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

/**
 * Checks two whole PDFs without showing them (used by the bulk check).
 * Returns { pagesA, pagesB, changed: [page numbers that look different] },
 * or null when `cancelled()` became true.
 */
export async function checkPdfs(bytesA, bytesB, { onPage, cancelled } = {}) {
  const opened = await Promise.allSettled([openDoc(bytesA), openDoc(bytesB)]);
  const tasks = opened.filter((o) => o.status === 'fulfilled').map((o) => o.value.task);
  try {
    const failed = opened.find((o) => o.status === 'rejected');
    if (failed) throw failed.reason;
    const [da, db] = opened.map((o) => o.value.doc);
    const total = Math.max(da.numPages, db.numPages);
    const changed = [];
    for (let n = 1; n <= total; n++) {
      if (cancelled?.()) return null;
      const info = await checkPage(da, db, n);
      if (info.status !== 'same') changed.push(n);
      onPage?.(n, total);
    }
    return { pagesA: da.numPages, pagesB: db.numPages, changed };
  } finally {
    for (const t of tasks) t.destroy();
  }
}

/** "1, 2, 5" with a cap, for messages. */
export function pageList(list, max = 12) {
  return list.length > max ? `${list.slice(0, max).join(', ')} and ${list.length - max} more` : list.join(', ');
}

function areasText(n) {
  return n === 1 ? '1 changed area' : `${n} changed areas`;
}

/**
 * One visual comparison shown inside `container`.
 *   opts.changesOnly  show only pages that differ
 *   opts.mode         'side' (A and B side by side) or 'difference'
 *   opts.onSummary(text, { changed, done })  called as checking goes on
 */
export class VisualSession {
  constructor(container, bytesA, bytesB, opts) {
    this.container = container;
    this.bytes = [bytesA, bytesB];
    this.opts = { changesOnly: true, mode: 'side', ...opts };
    this.pages = [];
    this.rows = new Map(); // page number -> row element
    this.focus = -1;
    this.destroyed = false;
    this.tasks = [];
    this.observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const n = Number(e.target.dataset.page);
        if (e.isIntersecting) this.paint(e.target, n);
        else this.unpaint(e.target);
      }
    }, { root: container, rootMargin: '1200px 0px' });
  }

  async start() {
    const [a, b] = await Promise.all(this.bytes.map((bytes) => openDoc(bytes)));
    this.tasks = [a.task, b.task];
    if (this.destroyed) { this.destroy(); return; }
    this.da = a.doc;
    this.db = b.doc;
    this.total = Math.max(a.doc.numPages, b.doc.numPages);
    this.container.replaceChildren();
    this.list = el('div', 'vis-pages');
    this.container.append(this.list);
    this.summary();
    for (let n = 1; n <= this.total; n++) {
      if (this.destroyed) return;
      const info = await checkPage(this.da, this.db, n);
      if (this.destroyed) return;
      this.pages.push(info);
      this.addRow(info);
      this.summary();
    }
    this.done = true;
    this.summary();
  }

  changedPages() {
    return this.pages.filter((p) => p.status !== 'same');
  }

  summary() {
    const changed = this.changedPages();
    const checked = this.pages.length;
    const pagesA = this.da.numPages;
    const pagesB = this.db.numPages;
    let text;
    if (!this.done) {
      text = `Checking page ${Math.min(checked + 1, this.total)} of ${this.total}…`;
      if (changed.length) text += ` ${changed.length} different so far.`;
    } else if (!changed.length) {
      text = this.total === 1 ? 'The page looks the same.' : `All ${this.total} pages look the same.`;
    } else {
      const shown = pageList(changed.map((p) => p.n));
      text = changed.length === 1 ? `Page ${shown} looks different.` : `${changed.length} pages look different: ${shown}.`;
    }
    if (pagesA !== pagesB) text += ` A has ${pagesA} pages, B has ${pagesB}.`;
    this.opts.onSummary?.(text, { changed: changed.length, done: !!this.done });

    if (this.done && this.opts.changesOnly && !changed.length) {
      if (!this.list.querySelector('.note')) this.list.append(el('div', 'note', 'No visual differences. Switch to “Full file” to see the pages.'));
    }
  }

  statusText(info) {
    if (info.status === 'only-a') return 'Only in A';
    if (info.status === 'only-b') return 'Only in B';
    if (info.status === 'same') return 'Looks the same';
    const parts = [];
    if (info.boxes.length) parts.push(areasText(info.boxes.length));
    if (info.sizeDiffers) parts.push('page size differs');
    return parts.join(', ');
  }

  addRow(info) {
    if (this.opts.changesOnly && info.status === 'same') return;
    const row = el('section', `vis-page ${info.status === 'same' ? 'same' : 'changed'}`);
    row.dataset.page = info.n;
    const head = el('div', 'vis-page-head');
    head.append(el('b', null, `Page ${info.n}`), el('span', `vis-chip ${info.status}`, this.statusText(info)));
    row.append(head);
    const f = frame(info.a, info.b, 1);
    const ratio = `${f.w} / ${f.h}`;
    const body = el('div', `vis-body ${this.opts.mode}`);
    const sides = this.opts.mode === 'difference' && info.a && info.b ? ['diff'] : ['a', 'b'];
    for (const side of sides) {
      const cell = el('div', `vis-cell ${side}`);
      const sheet = el('div', 'vis-sheet');
      sheet.style.aspectRatio = ratio;
      const size = side === 'b' ? info.b : info.a || info.b;
      if ((side === 'a' && !info.a) || (side === 'b' && !info.b)) {
        sheet.classList.add('missing');
        sheet.append(el('div', 'vis-missing', side === 'a' ? 'No such page in A' : 'No such page in B'));
      } else if (side !== 'diff') {
        // The page itself, from the top-left corner of the shared frame.
        const paper = el('div', 'vis-paper');
        paper.style.width = `${(size.w / f.w) * 100}%`;
        paper.style.height = `${(size.h / f.h) * 100}%`;
        sheet.append(paper);
      }
      if (side !== 'diff') {
        for (const bx of info.boxes) {
          const box = el('div', 'vis-box');
          box.style.left = `${bx.x * 100}%`;
          box.style.top = `${bx.y * 100}%`;
          box.style.width = `${bx.w * 100}%`;
          box.style.height = `${bx.h * 100}%`;
          sheet.append(box);
        }
      }
      cell.append(sheet);
      body.append(cell);
    }
    if (sides.length === 1) {
      const legend = el('div', 'vis-legend');
      legend.append(el('span', 'k-a', 'Only in A'), el('span', 'k-b', 'Only in B'), el('span', 'k-c', 'Changed colour'));
      row.append(body, legend);
    } else {
      row.append(body);
    }
    this.list.append(row);
    this.rows.set(info.n, row);
    this.observer.observe(row);
  }

  async paint(row, n) {
    if (row.dataset.painted || this.destroyed) return;
    row.dataset.painted = '1';
    const info = this.pages[n - 1];
    const f = frame(info.a, info.b, SHOW_WIDTH);
    const sheets = row.querySelectorAll('.vis-sheet');
    try {
      const [ca, cb] = await Promise.all([
        drawPage(info.a ? this.da : null, n, f.scale, f.width, f.height),
        drawPage(info.b ? this.db : null, n, f.scale, f.width, f.height),
      ]);
      if (this.destroyed || !row.dataset.painted) return;
      const canvases = this.opts.mode === 'difference' && info.a && info.b ? [differenceCanvas(ca, cb)] : [ca, cb];
      canvases.forEach((c, i) => {
        if (!sheets[i] || sheets[i].classList.contains('missing')) return;
        c.className = 'vis-canvas';
        sheets[i].querySelector('.vis-canvas')?.remove();
        sheets[i].prepend(c);
      });
    } catch (err) {
      row.dataset.painted = '';
      row.append(el('div', 'note', `Could not draw this page: ${err.message}`));
    }
  }

  unpaint(row) {
    if (!row.dataset.painted) return;
    row.dataset.painted = '';
    for (const c of row.querySelectorAll('.vis-canvas')) { c.width = 0; c.remove(); }
  }

  /** Scrolls to the next (delta 1) or previous (-1) page that differs. */
  jump(delta) {
    const rows = [...this.list.querySelectorAll('.vis-page.changed')];
    if (!rows.length) return;
    let next = this.focus + delta;
    if (next >= rows.length) next = 0;
    if (next < 0) next = rows.length - 1;
    rows[this.focus]?.classList.remove('focus');
    this.focus = next;
    rows[next].classList.add('focus');
    this.container.scrollTop = rows[next].offsetTop - 8;
  }

  hasChanges() {
    return this.changedPages().length > 0;
  }

  destroy() {
    this.destroyed = true;
    this.observer.disconnect();
    for (const t of this.tasks) t.destroy();
    this.tasks = [];
  }
}

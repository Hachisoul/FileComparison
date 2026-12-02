'use strict';

const $ = (id) => document.getElementById(id);
const api = window.bulk;

const state = {
  left: null,
  right: null,
  results: [],
  filter: 'all',
  query: '',
  selected: null,
  view: 'changes', // 'changes' | 'full'
  rows: [],
  display: [],
  rendered: 0,
  totalBlocks: 0,
  blocks: [], // DOM elements that start each change block
  blockIdx: -1,
  running: false,
  mode: 'files', // 'files' | 'paste'
  pasteResult: null,
  pdfKind: 'visual', // how PDF pairs are shown: 'text' | 'visual' | 'binary'
  binPlaces: [], // Binary view: elements of each place where bytes differ
  binIdx: -1,
  visMode: 'side', // visual view: 'side' | 'difference'
  visual: null, // the running visual PDF comparison, if any
  visHasChanges: false,
};

const FILTERS = [
  ['all', 'All', null],
  ['different', 'Different', 's-different'],
  ['identical', 'Identical', 's-identical'],
  ['only', 'Missing', 's-only'],
  ['skipped', 'Skipped', ''],
  ['error', 'Errors', 's-error'],
];

const STATUS_TEXT = {
  identical: 'Identical',
  different: 'Different',
  'only-left': 'Only in A',
  'only-right': 'Only in B',
  skipped: 'Skipped',
  error: 'Error',
};

const PAGE = 3000;

// ---------- helpers ----------

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = text;
  return e;
}

function fmtSize(n) {
  if (n == null) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

let toastTimer = null;
function toast(msg, ms = 3500) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

function matchesFilter(r) {
  switch (state.filter) {
    case 'all': return true;
    case 'only': return r.status === 'only-left' || r.status === 'only-right';
    default: return r.status === state.filter;
  }
}

function countFor(key) {
  if (key === 'all') return state.results.length;
  return state.results.filter((r) => (key === 'only' ? r.status.startsWith('only') : r.status === key)).length;
}

// ---------- sides (folder or files) ----------

const EMPTY_SIDE = 'Drop a folder or files here';

function baseName(p) {
  return p.split(/[\\/]/).pop();
}

function describeSide(src) {
  if (!src) return { text: EMPTY_SIDE, title: '' };
  if (src.kind === 'folder') return { text: src.path, title: src.path, rtl: true };
  if (src.paths.length === 1) return { text: src.paths[0], title: src.paths[0], rtl: true };
  const names = src.paths.map(baseName);
  return { text: `${names.length} files: ${names.join(', ')}`, title: src.paths.join('\n') };
}

function sameSource(a, b) {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === 'folder') return a.path === b.path;
  return a.paths.length === b.paths.length && a.paths.every((p, i) => p === b.paths[i]);
}

function setSide(side, src) {
  state[side] = src || null;
  const box = side === 'left' ? $('folderA') : $('folderB');
  const label = side === 'left' ? $('pathA') : $('pathB');
  box.classList.toggle('set', !!src);
  const d = describeSide(src);
  // Paths are shown right-to-left so the end stays visible; isolate them so punctuation is not reordered.
  label.textContent = d.rtl ? `⁦${d.text}⁩` : d.text;
  label.style.direction = d.rtl ? 'rtl' : 'ltr';
  label.title = d.title;
  $('compare').disabled = !(state.left && state.right) || state.running;
}

async function pick(side, mode) {
  const src = await api.pick(side, mode);
  if (src) setSide(side, src);
}

function setupDrop(box, side) {
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  box.addEventListener('dragenter', (e) => { stop(e); box.classList.add('drop'); });
  box.addEventListener('dragover', (e) => { stop(e); box.classList.add('drop'); });
  box.addEventListener('dragleave', (e) => { stop(e); box.classList.remove('drop'); });
  box.addEventListener('drop', async (e) => {
    stop(e);
    box.classList.remove('drop');
    const paths = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
    if (!paths.length) return;
    const src = await api.sourceFromPaths(paths);
    if (src) setSide(side, src);
    else toast('Could not open what was dropped. Drop a folder or files.');
  });
}

// ---------- compare ----------

async function runCompare() {
  if (state.mode === 'paste') return runPasteCompare();
  if (!state.left || !state.right || state.running) return;
  if (sameSource(state.left, state.right)) {
    toast('A and B are the same. Pick something different for one side.');
    return;
  }
  state.running = true;
  $('compare').disabled = true;
  $('export').disabled = true;
  $('compare').textContent = 'Comparing…';
  $('progress').hidden = false;
  $('progressFill').style.width = '0%';
  $('progressText').textContent = 'Scanning folders…';
  const opts = {
    recursive: $('optRecursive').checked,
    ignoreWhitespace: $('optWs').checked,
    ignoreCase: $('optCase').checked,
    skipBlankHeader: $('optHeader').checked,
  };
  const prevName = state.selected != null ? state.results[state.selected]?.name : null;
  try {
    const results = await api.compare(state.left, state.right, opts);
    if (!results) return;
    state.results = results;
    $('export').disabled = results.length === 0;
    renderFilters();
    renderList();
    const again = prevName && results.find((r) => r.name === prevName);
    const first = again || results.find((r) => r.status === 'different') || results[0];
    if (first) select(first.id);
    else showEmpty();
    if ($('optVisual').checked) await checkPdfsVisually(results);
    if (state.results !== results) return;
    const diffCount = results.filter((r) => r.status === 'different').length;
    const missing = results.filter((r) => r.status.startsWith('only')).length;
    if (results.length === 0) toast('No files found in these folders.');
    else if (diffCount === 0 && missing === 0) toast(`All ${results.length} files match.`);
  } catch (err) {
    toast(String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 6000);
  } finally {
    state.running = false;
    $('compare').textContent = 'Compare';
    $('compare').disabled = !(state.left && state.right);
    setTimeout(() => { $('progress').hidden = true; }, 600);
  }
}

api.onProgress(({ done, total }) => {
  $('progressFill').style.width = `${total ? (done / total) * 100 : 100}%`;
  $('progressText').textContent = `${done} / ${total} files`;
});

// ---------- sidebar ----------

function renderFilters() {
  const wrap = $('filters');
  wrap.replaceChildren();
  for (const [key, label, dotCls] of FILTERS) {
    const n = countFor(key);
    if (key !== 'all' && key !== 'different' && n === 0) continue;
    const chip = el('button', `chip${state.filter === key ? ' active' : ''}`);
    if (dotCls !== null) chip.append(el('span', `dot ${dotCls}`));
    chip.append(el('span', null, label), el('b', null, String(n)));
    chip.addEventListener('click', () => {
      state.filter = key;
      renderFilters();
      renderList();
    });
    wrap.append(chip);
  }
}

function visibleResults() {
  const q = state.query.trim().toLowerCase();
  return state.results.filter((r) => matchesFilter(r) && (!q || r.name.toLowerCase().includes(q)));
}

function renderList() {
  const list = $('list');
  list.replaceChildren();
  const items = visibleResults();
  if (!state.results.length) {
    list.append(el('li', 'list-empty', 'Results will appear here.'));
    return;
  }
  if (!items.length) {
    list.append(el('li', 'list-empty', 'No files match this filter.'));
    return;
  }
  const frag = document.createDocumentFragment();
  for (const r of items) {
    const li = el('li', `item s-${r.status}${r.id === state.selected ? ' sel' : ''}`);
    li.dataset.id = r.id;
    li.setAttribute('role', 'option');
    li.append(el('span', 'dot'));
    const name = el('span', 'item-name', r.name);
    name.title = r.name;
    li.append(name);
    const counts = el('span', 'counts');
    if (r.stats && r.status === 'different') {
      if (r.stats.modified) counts.append(el('span', 'm', `±${r.stats.modified}`));
      if (r.stats.added) counts.append(el('span', 'a', `+${r.stats.added}`));
      if (r.stats.deleted) counts.append(el('span', 'd', `−${r.stats.deleted}`));
    }
    li.append(counts);
    li.append(el('span', 'item-msg', r.message));
    li.addEventListener('click', () => select(r.id));
    frag.append(li);
  }
  list.append(frag);
  updateFilePos();
}

/** "File 3 / 12" for the file shown, counted in the list as filtered now. */
function updateFilePos() {
  const box = $('dPos');
  if (state.mode !== 'files' || state.selected == null || !state.results[state.selected]) { box.hidden = true; return; }
  let items = visibleResults();
  let idx = items.findIndex((r) => r.id === state.selected);
  if (idx < 0) { items = state.results; idx = state.selected; }
  box.hidden = false;
  $('dPosText').textContent = `File ${idx + 1} / ${items.length}`;
  $('prevFile').disabled = idx <= 0;
  $('nextFile').disabled = idx >= items.length - 1;
}

function moveSelection(delta) {
  const items = visibleResults();
  if (!items.length) return;
  let idx = items.findIndex((r) => r.id === state.selected);
  idx = idx < 0 ? 0 : Math.min(items.length - 1, Math.max(0, idx + delta));
  select(items[idx].id);
}

// ---------- detail ----------

const CONTEXT = 3;
const FULL_LIMIT = 30000; // above this, "Full file" keeps long unchanged runs folded
const EXPAND_STEP = 2000;

function showEmpty() {
  $('empty').hidden = false;
  $('detailView').hidden = true;
}

const fmtNum = (n) => n.toLocaleString('en-US');
const hex2 = (v) => v.toString(16).toUpperCase().padStart(2, '0');
const hexOff = (n) => `0x${n.toString(16).toUpperCase()}`;
const asciiOf = (v) => (v >= 32 && v < 127 ? String.fromCharCode(v) : '·');

/** One side of a hex row: 16 hex bytes then their characters, differing bytes marked. */
function hexSide(bytes, other) {
  const hex = el('span', 'bin-hex');
  const txt = el('span', 'bin-txt');
  for (let i = 0; i < 16; i++) {
    if (i >= bytes.length) { hex.append(el('span', 'bin-b none', '  ')); txt.append(el('span', 'bin-c none', ' ')); continue; }
    const diff = bytes[i] !== other[i];
    hex.append(el('span', `bin-b${diff ? ' x' : ''}`, hex2(bytes[i])));
    txt.append(el('span', `bin-c${diff ? ' x' : ''}`, asciiOf(bytes[i])));
  }
  return [hex, txt];
}

/** Shows the byte-by-byte comparison of a PDF pair. */
async function showBinary(id, token) {
  clearDetail('Comparing bytes…');
  state.binPlaces = [];
  state.binIdx = -1;
  let d;
  try {
    d = await api.binaryDetail(id);
  } catch (err) {
    if (token === detailToken) clearDetail(`Could not read the files: ${err.message}`);
    return;
  }
  if (token !== detailToken) return;
  if (!d) return clearDetail('Could not read the files.');
  const box = el('div', 'bin');
  const sum = el('div', 'bin-sum');
  const add = (label, a, b, cls) => {
    sum.append(el('div', 'bin-k', label), el('div', `bin-v ${cls || ''}`, a), el('div', `bin-v ${cls || ''}`, b));
  };
  add('', 'A', 'B', 'bin-head');
  add('Size', `${fmtNum(d.sizeA)} bytes`, `${fmtNum(d.sizeB)} bytes`);
  add('SHA-256', d.sha256A, d.sha256B, `mono ${d.sha256A === d.sha256B ? 'same' : 'differs'}`);
  box.append(sum);
  let verdict;
  if (d.identical) verdict = 'The two files are exactly the same, byte for byte.';
  else {
    verdict = `Bytes differ: ${fmtNum(d.diffBytes)} byte${d.diffBytes === 1 ? '' : 's'} in ${fmtNum(d.placeCount)} place${d.placeCount === 1 ? '' : 's'}, first at byte ${fmtNum(d.firstDiff)} (${hexOff(d.firstDiff)}).`;
    if (d.sizeA !== d.sizeB) verdict += ` B is ${fmtNum(Math.abs(d.sizeB - d.sizeA))} bytes ${d.sizeB > d.sizeA ? 'larger' : 'smaller'}.`;
  }
  box.append(el('div', `bin-verdict ${d.identical ? 'same' : 'differs'}`, verdict));
  if (!d.identical) {
    box.append(el('div', 'bin-hint', 'Bytes are compared position by position. PDFs saved again (even with no visible change) usually differ in their dates, IDs and object positions, so check Text or Visual to see if the content changed.'));
    d.places.forEach((p, i) => {
      const sec = el('section', 'bin-place');
      const title = p.tail
        ? `Place ${i + 1} · extra bytes at the end of ${d.sizeA > d.sizeB ? 'A' : 'B'}: ${fmtNum(p.start)}–${fmtNum(p.end - 1)}`
        : `Place ${i + 1} · byte ${fmtNum(p.start)}${p.end - p.start > 1 ? `–${fmtNum(p.end - 1)}` : ''} (${hexOff(p.start)})`;
      sec.append(el('div', 'bin-place-head', title));
      const grid = el('div', 'bin-grid');
      grid.append(el('span', 'bin-off h', 'Offset'), el('span', 'h', 'A'), el('span', 'h', ''), el('span', 'h', 'B'), el('span', 'h', ''));
      for (const row of p.rows) {
        grid.append(el('span', 'bin-off', row.off.toString(16).toUpperCase().padStart(8, '0')), ...hexSide(row.a, row.b), ...hexSide(row.b, row.a));
      }
      sec.append(grid);
      if (p.more) sec.append(el('div', 'bin-more', `… ${fmtNum(p.more)} more row${p.more === 1 ? '' : 's'} in this place`));
      box.append(sec);
      state.binPlaces.push(sec);
    });
    if (d.placeCount > d.places.length) box.append(el('div', 'note', `Showing the first ${fmtNum(d.places.length)} of ${fmtNum(d.placeCount)} places.`));
  }
  const diff = $('diff');
  diff.classList.add('binary');
  diff.replaceChildren(box);
  diff.scrollTop = 0;
  updateNav();
}

function stopVisual() {
  if (state.visual) state.visual.destroy();
  state.visual = null;
  state.visHasChanges = false;
  $('diff').classList.remove('visual', 'binary');
  state.binPlaces = [];
}

const isPdf = (p) => typeof p === 'string' && /\.pdf$/i.test(p);

function isPdfPair(r) {
  return !!(r.left && r.right && isPdf(r.left.path) && isPdf(r.right.path) && (r.status === 'different' || r.status === 'identical'));
}

function updateKindButtons() {
  $('kindText').classList.toggle('active', state.pdfKind === 'text');
  $('kindVisual').classList.toggle('active', state.pdfKind === 'visual');
  $('kindBinary').classList.toggle('active', state.pdfKind === 'binary');
  $('visSide').classList.toggle('active', state.visMode === 'side');
  $('visDiff').classList.toggle('active', state.visMode === 'difference');
}

/** Shows the visual (page picture) comparison of a PDF pair. */
async function showVisual(r, id, token) {
  if (r.status === 'identical' && r.message === 'Files are identical') {
    return clearDetail('The two PDF files are exactly the same, byte for byte.');
  }
  clearDetail('Opening the PDFs…');
  const summary = el('span', 'vis-summary');
  $('dSub').append(summary);
  try {
    const [a, b] = await Promise.all([api.pdfBytes(id, 'left'), api.pdfBytes(id, 'right')]);
    const { VisualSession } = await import('./pdfvisual.js');
    if (token !== detailToken) return;
    if (!a || !b) return clearDetail('Could not read the PDF files.');
    $('diff').classList.add('visual');
    const session = new VisualSession($('diff'), a, b, {
      changesOnly: state.view === 'changes',
      mode: state.visMode,
      onSummary: (text, { changed }) => {
        if (state.visual !== session) return;
        summary.textContent = `· ${text}`;
        state.visHasChanges = changed > 0;
        updateNav();
      },
    });
    state.visual = session;
    await session.start();
  } catch (err) {
    if (token === detailToken) {
      stopVisual();
      clearDetail(`Could not draw the PDF pages: ${err.message}`);
    }
  }
}

function clearDetail(message) {
  state.rows = [];
  state.display = [];
  state.blocks = [];
  $('diff').replaceChildren(el('div', 'note', message));
  updateNav();
}

/** Status badge and message for the detail header. */
function headStatus(r) {
  const badge = el('span', `badge s-${r.status}`);
  badge.append(el('span', `dot s-${r.status.startsWith('only') ? 'only' : r.status}`), el('span', null, STATUS_TEXT[r.status]));
  return [badge, el('span', 'd-msg', r.message)];
}

let detailToken = 0;
async function select(id) {
  state.selected = id;
  for (const li of $('list').children) li.classList.toggle('sel', Number(li.dataset.id) === id);
  const sel = $('list').querySelector('.item.sel');
  if (sel) sel.scrollIntoView({ block: 'nearest' });

  const r = state.results[id];
  stopVisual();
  updateFilePos();
  $('empty').hidden = true;
  $('detailView').hidden = false;
  $('dName').textContent = r.name;
  const sub = $('dSub');
  sub.replaceChildren(...headStatus(r));
  if (r.format) sub.append(el('span', null, `· ${r.format}`));
  if (r.left && r.right) sub.append(el('span', null, `· ${fmtSize(r.left.size)} → ${fmtSize(r.right.size)}`));
  if (r.approximate) sub.append(el('span', null, '· very different files, lines compared in order'));

  setColPath($('dPathA'), r.left?.path);
  setColPath($('dPathB'), r.right?.path);

  const canDiff = r.left && r.right && !r.binary && (r.status === 'different' || r.status === 'identical');
  $('viewChanges').disabled = !canDiff;
  $('viewFull').disabled = !canDiff;
  const pdf = isPdfPair(r);
  $('kindSeg').hidden = !pdf;
  $('visModeSeg').hidden = !(pdf && state.pdfKind === 'visual');
  updateKindButtons();
  if (!canDiff) return clearDetail(r.message);
  const binary = pdf && state.pdfKind === 'binary';
  $('viewChanges').disabled = !canDiff || binary;
  $('viewFull').disabled = !canDiff || binary;
  if (pdf && state.pdfKind === 'visual') return showVisual(r, id, ++detailToken);
  if (binary) return showBinary(id, ++detailToken);
  if ((r.textStatus || r.status) === 'identical' && state.view === 'changes') {
    if (r.textStatus) return clearDetail('The text is the same. Switch to “Visual” to see how the pages differ, or “Full file” to view the text.');
    return clearDetail(`${r.message}. Switch to “Full file” to view the content.`);
  }

  clearDetail('Loading…');
  const token = ++detailToken;
  try {
    const det = await api.detail(id);
    if (token !== detailToken) return;
    state.rows = det?.rows || [];
    buildDisplay();
    renderDisplay(true);
  } catch (err) {
    if (token === detailToken) clearDetail(`Could not load: ${err.message}`);
  }
}

/** Builds the display list: row indices, plus { gap, from, to } for folded runs. */
function buildDisplay() {
  const rows = state.rows;
  const full = state.view === 'full';
  const context = full ? (rows.length > FULL_LIMIT ? 500 : -1) : CONTEXT;
  const out = [];
  if (context < 0) {
    for (let i = 0; i < rows.length; i++) out.push(i);
  } else {
    const keep = new Uint8Array(rows.length);
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].t !== 'eq') {
        const a = Math.max(0, i - context);
        const b = Math.min(rows.length - 1, i + context);
        for (let k = a; k <= b; k++) keep[k] = 1;
      }
    }
    let gapFrom = -1;
    for (let i = 0; i <= rows.length; i++) {
      if (i < rows.length && !keep[i]) {
        if (gapFrom < 0) gapFrom = i;
        continue;
      }
      if (gapFrom >= 0) {
        out.push({ gap: true, from: gapFrom, to: i });
        gapFrom = -1;
      }
      if (i < rows.length) out.push(i);
    }
  }
  state.display = out;
}

function setColPath(node, p) {
  node.textContent = p ? `⁦${p}⁩` : '— not present —';
  node.title = p ? `${p}\nClick to show in File Explorer` : '';
  node.onclick = p ? () => api.reveal(p) : null;
}

function appendCode(parent, segs, plain) {
  if (!segs) {
    parent.textContent = plain ?? '';
    return;
  }
  for (const [text, changed] of segs) {
    if (changed) parent.append(el('mark', null, text));
    else parent.append(document.createTextNode(text));
  }
}

function gapNode(item, pos) {
  const n = item.to - item.from;
  const g = el('div', 'gap', `⋯ ${n.toLocaleString()} unchanged line${n === 1 ? '' : 's'} hidden. Click to show${n > EXPAND_STEP ? ` ${EXPAND_STEP.toLocaleString()} more` : ''}.`);
  g.addEventListener('click', () => expandGap(pos));
  return g;
}

function expandGap(pos) {
  const item = state.display[pos];
  if (!item || !item.gap) return;
  const end = Math.min(item.to, item.from + EXPAND_STEP);
  const shown = [];
  for (let i = item.from; i < end; i++) shown.push(i);
  if (end < item.to) shown.push({ gap: true, from: end, to: item.to });
  state.display.splice(pos, 1, ...shown);
  const scroll = $('diff').scrollTop;
  renderDisplay(true, Math.max(state.rendered, pos + shown.length));
  $('diff').scrollTop = scroll;
}

/** Renders the display list. `upTo` forces rendering at least that many items. */
function renderDisplay(reset, upTo = 0) {
  const diff = $('diff');
  let table;
  if (reset) {
    state.rendered = 0;
    state.blocks = [];
    state.blockIdx = -1;
    if (!state.display.length) return clearDetail('Both files are empty.');
    table = el('div', 'diff-table');
    diff.replaceChildren(table);
  } else {
    table = diff.querySelector('.diff-table');
    table.querySelector('.more')?.remove();
  }
  const rows = state.rows;
  const frag = document.createDocumentFragment();
  const end = Math.min(state.display.length, Math.max(state.rendered + PAGE, upTo));
  for (let p = state.rendered; p < end; p++) {
    const item = state.display[p];
    if (typeof item !== 'number') {
      frag.append(gapNode(item, p));
      continue;
    }
    const row = rows[item];
    const wrap = el('div', `row ${row.t}`);
    const prev = state.display[p - 1];
    if (row.t !== 'eq' && (typeof prev !== 'number' || rows[prev].t === 'eq')) state.blocks.push(wrap);
    const cl = el('div', 'code l');
    const cr = el('div', 'code r');
    appendCode(cl, row.hl?.left, row.lt);
    appendCode(cr, row.hl?.right, row.rt);
    wrap.append(el('div', 'ln l', row.l ?? ''), cl, el('div', 'ln r', row.r ?? ''), cr);
    frag.append(wrap);
  }
  state.rendered = end;
  if (end < state.display.length) {
    const more = el('div', 'more');
    const btn = el('button', 'btn', 'Show more');
    btn.addEventListener('click', () => renderDisplay(false));
    more.append(btn);
    frag.append(more);
  }
  table.append(frag);
  state.totalBlocks = countBlocks();
  updateNav();
}

function countBlocks() {
  let n = 0;
  const rows = state.rows;
  for (let p = 0; p < state.display.length; p++) {
    const item = state.display[p];
    if (typeof item !== 'number' || rows[item].t === 'eq') continue;
    const prev = state.display[p - 1];
    if (typeof prev !== 'number' || rows[prev].t === 'eq') n++;
  }
  return n;
}

function updateNav() {
  const binary = $('diff').classList.contains('binary');
  const none = binary ? !state.binPlaces.length : state.visual ? !state.visHasChanges : (!state.totalBlocks || !state.blocks.length);
  $('prevChange').disabled = none;
  $('nextChange').disabled = none;
}

function jump(delta) {
  if (state.visual) { state.visual.jump(delta); return; }
  if ($('diff').classList.contains('binary')) {
    const places = state.binPlaces;
    if (!places.length) return;
    places[state.binIdx]?.classList.remove('focus');
    state.binIdx = (state.binIdx + delta + places.length) % places.length;
    places[state.binIdx].classList.add('focus');
    $('diff').scrollTop = places[state.binIdx].offsetTop - 8;
    return;
  }
  if (!state.blocks.length) return;
  let next = state.blockIdx + delta;
  // Render further if the next change has not been drawn yet.
  while (next >= state.blocks.length && state.rendered < state.display.length) renderDisplay(false);
  if (next >= state.blocks.length) next = 0;
  if (next < 0) next = state.blocks.length - 1;
  state.blocks[state.blockIdx]?.classList.remove('focus');
  state.blockIdx = next;
  const target = state.blocks[next];
  target.classList.add('focus');
  const diff = $('diff');
  diff.scrollTop = target.firstElementChild.offsetTop - diff.clientHeight / 3;
}

function setView(v) {
  state.view = v;
  $('viewChanges').classList.toggle('active', v === 'changes');
  $('viewFull').classList.toggle('active', v === 'full');
  if (state.mode === 'paste') { if (state.pasteResult) showPasteResult(); return; }
  if (state.selected != null) select(state.selected);
}


// ---------- paste text mode ----------

function lineCount(text) {
  if (!text) return 0;
  const n = text.split(/\r\n|\r|\n/).length;
  return /(\r\n|\r|\n)$/.test(text) ? n - 1 : n;
}

function updatePasteCounts() {
  for (const [ta, out] of [['pasteA', 'countA'], ['pasteB', 'countB']]) {
    const n = lineCount($(ta).value);
    $(out).textContent = `${n.toLocaleString()} line${n === 1 ? '' : 's'}`;
  }
  if (state.mode === 'paste') $('compare').disabled = state.running || (!$('pasteA').value && !$('pasteB').value);
}

/**
 * Bulk visual check: draws the pages of every PDF pair and compares how they
 * look, then updates each entry's status and message.
 */
async function checkPdfsVisually(results) {
  const todo = results.filter((r) => isPdfPair(r) && r.message !== 'Files are identical');
  if (!todo.length) return;
  const { checkPdfs } = await import('./pdfvisual.js');
  const runResults = state.results;
  const stale = () => state.results !== runResults;
  $('compare').textContent = 'Checking PDFs…';
  $('progress').hidden = false;
  let found = 0;
  for (let i = 0; i < todo.length; i++) {
    const r = todo[i];
    const show = (page, pages) => {
      $('progressFill').style.width = `${((i + (pages ? page / pages : 0)) / todo.length) * 100}%`;
      $('progressText').textContent = `Checking PDF pages: file ${i + 1} of ${todo.length}${pages ? `, page ${page} of ${pages}` : ''}`;
    };
    show(0, 0);
    let visual;
    try {
      const [a, b] = await Promise.all([api.pdfBytes(r.id, 'left'), api.pdfBytes(r.id, 'right')]);
      if (stale()) return;
      visual = (a && b) ? await checkPdfs(a, b, { onPage: show, cancelled: stale }) : { error: 'could not read the files' };
    } catch (err) {
      visual = { error: err.message || String(err) };
    }
    if (stale() || !visual) return;
    const updated = await api.setVisual(r.id, visual);
    if (stale() || !updated) continue;
    Object.assign(r, updated);
    if (updated.visual?.changed?.length) found++;
    renderFilters();
    renderList();
    if (state.selected === r.id && state.mode === 'files') {
      const sub = $('dSub');
      sub.querySelector('.badge')?.remove();
      sub.querySelector('.d-msg')?.remove();
      sub.prepend(...headStatus(r));
    }
  }
  $('progressFill').style.width = '100%';
  $('progressText').textContent = found
    ? `${found} of ${todo.length} PDF${todo.length === 1 ? '' : 's'} look different`
    : `All ${todo.length} PDF${todo.length === 1 ? '' : 's'} look the same`;
  await new Promise((res) => setTimeout(res, 1500));
}

function setMode(mode) {
  state.mode = mode;
  document.body.classList.toggle('paste-mode', mode === 'paste');
  $('modeFiles').classList.toggle('active', mode === 'files');
  $('modePaste').classList.toggle('active', mode === 'paste');
  if (mode === 'paste') {
    stopVisual();
    updatePasteCounts();
    if (state.pasteResult) showPasteResult();
    else $('detailView').hidden = true;
    $('pasteA').focus();
  } else {
    $('compare').disabled = !(state.left && state.right) || state.running;
    if (state.selected != null && state.results[state.selected]) select(state.selected);
    else showEmpty();
  }
}

async function runPasteCompare() {
  const a = $('pasteA').value;
  const b = $('pasteB').value;
  if (!a && !b) {
    toast('Paste some text into A and B first.');
    return;
  }
  const opts = { ignoreWhitespace: $('optWs').checked, ignoreCase: $('optCase').checked, skipBlankHeader: $('optHeader').checked };
  try {
    state.pasteResult = await api.compareText(a, b, opts);
    showPasteResult();
  } catch (err) {
    toast(`Could not compare: ${err.message}`, 6000);
  }
}

function showPasteResult() {
  const res = state.pasteResult;
  const changed = res.stats.changed;
  const status = changed === 0 ? 'identical' : 'different';
  $('detailView').hidden = false;
  $('dName').textContent = 'Pasted text';
  $('dPos').hidden = true;
  $('kindSeg').hidden = true;
  $('visModeSeg').hidden = true;
  const sub = $('dSub');
  sub.replaceChildren();
  const badge = el('span', `badge s-${status}`);
  badge.append(el('span', `dot s-${status}`), el('span', null, STATUS_TEXT[status]));
  let msg = changed === 0 ? 'Same content' : (changed === 1 ? '1 line differs' : `${changed} lines differ`);
  if (changed && (res.stats.added || res.stats.deleted)) {
    msg += ` (${res.stats.modified} changed, ${res.stats.added} added, ${res.stats.deleted} removed)`;
  }
  sub.append(badge, el('span', null, msg));
  if (res.approximate) sub.append(el('span', null, '· very different texts, lines compared in order'));
  for (const [node, label] of [[$('dPathA'), 'Text A'], [$('dPathB'), 'Text B']]) {
    node.textContent = label;
    node.title = '';
    node.onclick = null;
  }
  $('viewChanges').disabled = false;
  $('viewFull').disabled = false;
  if (changed === 0 && state.view === 'changes') {
    state.rows = res.rows;
    return clearDetail('Both texts are the same. Switch to “Full file” to view them.');
  }
  state.rows = res.rows;
  buildDisplay();
  renderDisplay(true);
}

// ---------- export ----------

async function exportCsv() {
  if (!state.results.length) return;
  $('export').disabled = true;
  try {
    const res = await api.exportCsv();
    if (res?.ok) toast(`Saved ${res.path}`, 5000);
    else if (res?.message) toast(res.message);
  } catch (err) {
    toast(`Export failed: ${err.message}`, 6000);
  } finally {
    $('export').disabled = false;
  }
}

// ---------- wiring ----------

$('folderBtnA').addEventListener('click', () => pick('left', 'folder'));
$('filesBtnA').addEventListener('click', () => pick('left', 'files'));
$('folderBtnB').addEventListener('click', () => pick('right', 'folder'));
$('filesBtnB').addEventListener('click', () => pick('right', 'files'));
setupDrop($('folderA'), 'left');
setupDrop($('folderB'), 'right');
$('swap').addEventListener('click', () => {
  if (state.mode === 'paste') return;
  const { left, right } = state;
  setSide('left', right);
  setSide('right', left);
});
$('compare').addEventListener('click', runCompare);
$('export').addEventListener('click', exportCsv);
$('viewChanges').addEventListener('click', () => setView('changes'));
$('viewFull').addEventListener('click', () => setView('full'));
function setPdfKind(kind) {
  state.pdfKind = kind;
  if (state.selected != null) select(state.selected);
}
function setVisMode(mode) {
  state.visMode = mode;
  if (state.selected != null) select(state.selected);
}
$('prevFile').addEventListener('click', () => moveSelection(-1));
$('nextFile').addEventListener('click', () => moveSelection(1));
$('kindText').addEventListener('click', () => setPdfKind('text'));
$('kindVisual').addEventListener('click', () => setPdfKind('visual'));
$('kindBinary').addEventListener('click', () => setPdfKind('binary'));
$('visSide').addEventListener('click', () => setVisMode('side'));
$('visDiff').addEventListener('click', () => setVisMode('difference'));
$('prevChange').addEventListener('click', () => jump(-1));
$('nextChange').addEventListener('click', () => jump(1));
$('search').addEventListener('input', (e) => {
  state.query = e.target.value;
  renderList();
});
for (const id of ['optWs', 'optCase', 'optHeader', 'optRecursive', 'optVisual']) {
  $(id).addEventListener('change', () => {
    if (state.mode === 'paste') { if (state.pasteResult) runPasteCompare(); }
    else if (state.results.length) runCompare();
  });
}
$('modeFiles').addEventListener('click', () => setMode('files'));
$('modePaste').addEventListener('click', () => setMode('paste'));
$('pasteA').addEventListener('input', updatePasteCounts);
$('pasteB').addEventListener('input', updatePasteCounts);
$('clearA').addEventListener('click', () => { $('pasteA').value = ''; updatePasteCounts(); $('pasteA').focus(); });
$('clearB').addEventListener('click', () => { $('pasteB').value = ''; updatePasteCounts(); $('pasteB').focus(); });

// Stop the window from navigating when something is dropped outside the boxes.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

document.addEventListener('keydown', (e) => {
  const typing = e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA';
  if (e.key === 'Enter' && e.ctrlKey) { runCompare(); return; }
  if (typing) return;
  if (state.mode === 'files' && e.key === 'ArrowDown') { e.preventDefault(); moveSelection(1); }
  else if (state.mode === 'files' && e.key === 'ArrowUp') { e.preventDefault(); moveSelection(-1); }
  else if (e.key === 'n' || e.key === 'N') jump(1);
  else if (e.key === 'p' || e.key === 'P') jump(-1);
});

api.onMenu((action) => {
  if (action === 'pick-left') pick('left', 'folder');
  else if (action === 'pick-right') pick('right', 'folder');
  else if (action === 'pick-left-files') pick('left', 'files');
  else if (action === 'pick-right-files') pick('right', 'files');
  else if (action === 'paste-mode') setMode(state.mode === 'paste' ? 'files' : 'paste');
  else if (action === 'compare') runCompare();
  else if (action === 'export' && state.mode === 'files') exportCsv();
  else if (action === 'find') window.FindBar.open();
  else if (action === 'find-next') window.FindBar.next();
  else if (action === 'find-prev') window.FindBar.prev();
});

// Find in page also counts matches in diff lines that are not on screen (folded or not loaded yet).
window.FindBar.setHiddenCounter((re) => {
  if ($('detailView').hidden || !state.rows.length || !$('diff').querySelector('.diff-table')) return 0;
  const shown = new Uint8Array(state.rows.length);
  for (let p = 0; p < state.rendered && p < state.display.length; p++) {
    const item = state.display[p];
    if (typeof item === 'number') shown[item] = 1;
  }
  let n = 0;
  const count = (t) => {
    if (!t) return;
    re.lastIndex = 0;
    while (re.exec(t)) n++;
  };
  for (let i = 0; i < state.rows.length; i++) {
    if (shown[i]) continue;
    count(state.rows[i].lt);
    count(state.rows[i].rt);
  }
  return n;
});

renderFilters();
renderList();

// Used by automated UI checks to preload folders.
window.__bulkcheckSetSides = (a, b) => { setSide('left', a); setSide('right', b); };

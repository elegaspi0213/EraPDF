// EraPDF: https://github.com/elegaspi0213/EraPDF
// SPDX-License-Identifier: AGPL-3.0-or-later
import './style.css';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import * as platform from './platform.js';

// The PDF engines are big, so they load after the page is shown (faster first load = better search ranking).
let pdfjsLib = null;
let pdfLib = null;
async function loadPdfjs() {
  if (!pdfjsLib) {
    pdfjsLib = await import('pdfjs-dist');
    pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
  }
  return pdfjsLib;
}
async function loadPdfLib() {
  return (pdfLib ??= await import('pdf-lib'));
}
// Warm both up once the page is idle, so opening and saving feel instant (and keep working offline).
const warmUp = () => { loadPdfjs().catch(() => {}); loadPdfLib().catch(() => {}); };
if ('requestIdleCallback' in window) requestIdleCallback(warmUp, { timeout: 4000 });
else setTimeout(warmUp, 1500);
const PDFJS_ASSETS = new URL('./pdfjs/', document.baseURI).href;

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const PT_TO_PX = 96 / 72; // 100% zoom = real size on screen
const ZOOMS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
const FONTS = {
  Helvetica: { css: 'Helvetica, Arial, "Liberation Sans", sans-serif', lib: 'Helvetica', asc: 0.947 },
  Times: { css: '"Times New Roman", Times, "Liberation Serif", serif', lib: 'Times-Roman', asc: 0.937 },
  Courier: { css: '"Courier New", Courier, "Liberation Mono", monospace', lib: 'Courier', asc: 0.866 },
};
const LINE_HEIGHT = 1.2;
const HIGHLIGHT_ALPHA = 0.38;
const HANDLE = 9;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const state = {
  sources: new Map(), // id -> { id, name, bytes, doc, pageCache: Map }
  pages: [], // { id, src, index, view:[x0,y0,x1,y1], baseRot, rot, annots: [] }
  assets: new Map(), // id -> { id, dataUrl, mime, nw, nh, img }
  target: null, // { name, handle?, path? } where Save writes to
  zoom: 1,
  tool: 'select',
  textColor: '#1b2233',
  inkColor: '#d4183d',
  highlightColor: '#ffd400',
  textSize: 14,
  strokeWidth: 2,
  font: 'Helvetica',
  selected: null, // { pageId, annotId }
  pending: null, // asset id waiting to be placed
  dirty: false,
  currentPage: 0,
};
const undoStack = [];
const redoStack = [];
const pageEls = new Map(); // page id -> { wrap, base, overlay, renderedKey, task }
const thumbEls = new Map(); // page id -> { li, base, overlay, renderedKey }
let drag = null;
let editor = null; // active text editor
let idSeq = 0;
const uid = (p) => `${p}${Date.now().toString(36)}${(idSeq++).toString(36)}`;

// ---------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------
const $ = (s) => document.querySelector(s);
const viewer = $('#viewer');
const pagesEl = $('#pages');
const thumbsEl = $('#thumbs');
const colorInput = $('#color');
const sizeInput = $('#size');
const fontSelect = $('#font');
const pageInput = $('#page-input');
const measureCtx = document.createElement('canvas').getContext('2d');

// ---------------------------------------------------------------------------
// Geometry. Annotations are stored in PDF user space (points, y up, page
// unrotated). These helpers map to/from on-screen CSS pixels for a page with
// its current rotation, mirroring pdf.js' PageViewport.
// ---------------------------------------------------------------------------
const mod360 = (r) => ((r % 360) + 360) % 360;
const totalRot = (pg) => mod360(pg.baseRot + pg.rot);
const scaleFor = (zoom = state.zoom) => zoom * PT_TO_PX;

function displaySize(pg, s = scaleFor()) {
  const [x0, y0, x1, y1] = pg.view;
  const w = (x1 - x0) * s;
  const h = (y1 - y0) * s;
  return totalRot(pg) % 180 === 0 ? { w, h } : { w: h, h: w };
}

function toDisplay(pg, ux, uy, s = scaleFor()) {
  const [x0, y0, x1, y1] = pg.view;
  switch (totalRot(pg)) {
    case 90: return { x: (uy - y0) * s, y: (ux - x0) * s };
    case 180: return { x: (x1 - ux) * s, y: (uy - y0) * s };
    case 270: return { x: (y1 - uy) * s, y: (x1 - ux) * s };
    default: return { x: (ux - x0) * s, y: (y1 - uy) * s };
  }
}

function toUser(pg, dx, dy, s = scaleFor()) {
  const [x0, y0, x1, y1] = pg.view;
  switch (totalRot(pg)) {
    case 90: return { x: dy / s + x0, y: dx / s + y0 };
    case 180: return { x: x1 - dx / s, y: dy / s + y0 };
    case 270: return { x: x1 - dy / s, y: y1 - dx / s };
    default: return { x: dx / s + x0, y: y1 - dy / s };
  }
}

function rotatePt(x, y, deg) {
  const r = (deg * Math.PI) / 180;
  const c = Math.round(Math.cos(r) * 1e6) / 1e6;
  const sn = Math.round(Math.sin(r) * 1e6) / 1e6;
  return { x: x * c - y * sn, y: x * sn + y * c };
}

function textMetrics(a, s) {
  const font = FONTS[a.font] || FONTS.Helvetica;
  const fs = a.size * s;
  measureCtx.font = `${fs}px ${font.css}`;
  const lines = a.text.split('\n');
  const width = Math.max(4, ...lines.map((l) => measureCtx.measureText(l).width));
  const lh = fs * LINE_HEIGHT;
  return { fs, lh, lines, width, top: -font.asc * fs, bottom: (lines.length - 1) * lh + (LINE_HEIGHT - font.asc) * fs };
}

/** Axis-aligned bounding box of an annotation in display px. */
function annotBox(pg, a, s = scaleFor()) {
  const V = totalRot(pg);
  if (a.type === 'rect') {
    const p = toDisplay(pg, a.x1, a.y1, s);
    const q = toDisplay(pg, a.x2, a.y2, s);
    return { x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), w: Math.abs(p.x - q.x), h: Math.abs(p.y - q.y) };
  }
  if (a.type === 'ink') {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [ux, uy] of a.pts) {
      const d = toDisplay(pg, ux, uy, s);
      minX = Math.min(minX, d.x); minY = Math.min(minY, d.y); maxX = Math.max(maxX, d.x); maxY = Math.max(maxY, d.y);
    }
    const pad = (a.width * s) / 2;
    return { x: minX - pad, y: minY - pad, w: maxX - minX + pad * 2, h: maxY - minY + pad * 2 };
  }
  // text & image: local box, rotated by (V - r) around the anchor
  let local;
  if (a.type === 'text') {
    const m = textMetrics(a, s);
    local = [[0, m.top], [m.width, m.top], [m.width, m.bottom], [0, m.bottom]];
  } else {
    local = [[0, -a.h * s], [a.w * s, -a.h * s], [a.w * s, 0], [0, 0]];
  }
  const o = toDisplay(pg, a.x, a.y, s);
  const pts = local.map(([x, y]) => rotatePt(x, y, V - a.r));
  const xs = pts.map((p) => p.x + o.x);
  const ys = pts.map((p) => p.y + o.y);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

function moveAnnot(pg, a, ddx, ddy) {
  const o = toUser(pg, 0, 0);
  const d = toUser(pg, ddx, ddy);
  const ux = d.x - o.x;
  const uy = d.y - o.y;
  if (a.type === 'rect') { a.x1 += ux; a.x2 += ux; a.y1 += uy; a.y2 += uy; }
  else if (a.type === 'ink') a.pts = a.pts.map(([x, y]) => [x + ux, y + uy]);
  else { a.x += ux; a.y += uy; }
}

function distToSeg(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  let t = len ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / len : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function hitTest(pg, p) {
  for (let i = pg.annots.length - 1; i >= 0; i--) {
    const a = pg.annots[i];
    const b = annotBox(pg, a);
    const pad = 4;
    if (p.x < b.x - pad || p.x > b.x + b.w + pad || p.y < b.y - pad || p.y > b.y + b.h + pad) continue;
    if (a.type === 'ink') {
      const s = scaleFor();
      const pts = a.pts.map(([x, y]) => toDisplay(pg, x, y));
      const tol = Math.max(6, (a.width * s) / 2 + 4);
      if (pts.length === 1 ? Math.hypot(p.x - pts[0].x, p.y - pts[0].y) < tol : pts.some((q, j) => j > 0 && distToSeg(p, pts[j - 1], q) < tol)) return a;
      continue;
    }
    return a;
  }
  return null;
}

function onResizeHandle(pg, a, p) {
  if (a.type !== 'image' && a.type !== 'rect') return false;
  const b = annotBox(pg, a);
  return Math.abs(p.x - (b.x + b.w)) <= HANDLE && Math.abs(p.y - (b.y + b.h)) <= HANDLE;
}

// ---------------------------------------------------------------------------
// Drawing annotations on a canvas (used by the page overlays and thumbnails)
// ---------------------------------------------------------------------------
function drawAnnot(ctx, pg, a, s) {
  const V = totalRot(pg);
  ctx.save();
  if (a.type === 'text') {
    const m = textMetrics(a, s);
    const o = toDisplay(pg, a.x, a.y, s);
    ctx.translate(o.x, o.y);
    ctx.rotate(((V - a.r) * Math.PI) / 180);
    ctx.font = `${m.fs}px ${(FONTS[a.font] || FONTS.Helvetica).css}`;
    ctx.fillStyle = a.color;
    ctx.textBaseline = 'alphabetic';
    m.lines.forEach((ln, i) => ctx.fillText(ln, 0, i * m.lh));
  } else if (a.type === 'rect') {
    const b = annotBox(pg, a, s);
    if (a.mode === 'highlight') {
      ctx.globalAlpha = HIGHLIGHT_ALPHA;
      ctx.fillStyle = a.color;
      ctx.fillRect(b.x, b.y, b.w, b.h);
    } else if (a.mode === 'whiteout') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(b.x, b.y, b.w, b.h);
    } else {
      ctx.strokeStyle = a.color;
      ctx.lineWidth = a.width * s;
      ctx.strokeRect(b.x, b.y, b.w, b.h);
    }
  } else if (a.type === 'ink') {
    ctx.strokeStyle = a.color;
    ctx.lineWidth = a.width * s;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    a.pts.forEach(([ux, uy], i) => {
      const d = toDisplay(pg, ux, uy, s);
      i ? ctx.lineTo(d.x, d.y) : ctx.moveTo(d.x, d.y);
    });
    if (a.pts.length === 1) { const d = toDisplay(pg, a.pts[0][0], a.pts[0][1], s); ctx.lineTo(d.x + 0.01, d.y); }
    ctx.stroke();
  } else if (a.type === 'image') {
    const asset = state.assets.get(a.asset);
    if (asset?.img?.complete) {
      const o = toDisplay(pg, a.x, a.y, s);
      ctx.translate(o.x, o.y);
      ctx.rotate(((V - a.r) * Math.PI) / 180);
      ctx.drawImage(asset.img, 0, -a.h * s, a.w * s, a.h * s);
    }
  }
  ctx.restore();
}

function sizeCanvas(canvas, w, h, dpr = window.devicePixelRatio || 1) {
  const W = Math.max(1, Math.floor(w * dpr));
  const H = Math.max(1, Math.floor(h * dpr));
  if (canvas.width !== W) canvas.width = W;
  if (canvas.height !== H) canvas.height = H;
  return dpr;
}

function drawOverlay(pg) {
  const el = pageEls.get(pg.id);
  if (!el) return;
  const s = scaleFor();
  const { w, h } = displaySize(pg, s);
  const dpr = sizeCanvas(el.overlay, w, h);
  const ctx = el.overlay.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  for (const a of pg.annots) if (a.id !== editor?.annotId) drawAnnot(ctx, pg, a, s);

  // live previews
  if (drag?.pageId === pg.id) {
    if (drag.mode === 'rect') drawAnnot(ctx, pg, rectFromDrag(pg, drag), s);
    if (drag.mode === 'ink' && drag.pts.length) drawAnnot(ctx, pg, { type: 'ink', pts: drag.pts, color: state.inkColor, width: state.strokeWidth }, s);
  }

  // selection
  if (state.selected?.pageId === pg.id) {
    const a = pg.annots.find((x) => x.id === state.selected.annotId);
    if (a && a.id !== editor?.annotId) {
      const b = annotBox(pg, a, s);
      ctx.save();
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(b.x - 3, b.y - 3, b.w + 6, b.h + 6);
      if (a.type === 'image' || a.type === 'rect') {
        ctx.setLineDash([]);
        ctx.fillStyle = '#fff';
        ctx.fillRect(b.x + b.w - HANDLE / 2, b.y + b.h - HANDLE / 2, HANDLE, HANDLE);
        ctx.strokeRect(b.x + b.w - HANDLE / 2, b.y + b.h - HANDLE / 2, HANDLE, HANDLE);
      }
      ctx.restore();
    }
  }
  scheduleThumbOverlay(pg.id);
}

// ---------------------------------------------------------------------------
// Loading documents
// ---------------------------------------------------------------------------
function askPassword(name, retry) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.innerHTML = `<form method="dialog"><h2>${retry ? 'Wrong password. Try again' : 'This PDF is password-protected'}</h2>
      <p style="margin:0 0 10px;color:var(--ink-2)"></p>
      <input type="password" autocomplete="off" style="width:320px;height:34px;border:1px solid var(--line);border-radius:8px;padding:0 10px" />
      <div class="dialog-actions"><span class="spacer"></span><button value="cancel" class="btn">Cancel</button><button value="ok" class="btn primary">Open</button></div></form>`;
    dlg.querySelector('p').textContent = name;
    document.body.appendChild(dlg);
    dlg.addEventListener('close', () => {
      const v = dlg.returnValue === 'ok' ? dlg.querySelector('input').value : null;
      dlg.remove();
      resolve(v);
    });
    dlg.showModal();
  });
}

async function loadSource(bytes, name, onProgress) {
  await loadPdfjs();
  const task = pdfjsLib.getDocument({
    data: bytes.slice(), // pdf.js transfers the buffer to its worker; keep our copy intact
    cMapUrl: PDFJS_ASSETS + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: PDFJS_ASSETS + 'standard_fonts/',
    iccUrl: PDFJS_ASSETS + 'iccs/',
    wasmUrl: PDFJS_ASSETS + 'wasm/',
    isEvalSupported: false,
    enableXfa: true,
  });
  let encrypted = false;
  task.onPassword = async (update, reason) => {
    encrypted = true;
    loadingPaused(true);
    const pw = await askPassword(name, reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD);
    loadingPaused(false);
    if (pw == null) task.destroy();
    else update(pw);
  };
  task.onProgress = ({ loaded, total }) => onProgress?.(total ? (loaded / total) * 0.3 : null, 'Reading file…');
  let doc;
  try {
    doc = await task.promise;
  } catch (err) {
    task.destroy();
    throw err;
  }
  const src = { id: uid('s'), name, bytes, doc, task, encrypted, pageCache: new Map() };
  const pages = [];
  let lastView = [0, 0, 612, 792];
  try {
    for (let i = 0; i < doc.numPages; i++) {
      let p = null;
      try {
        p = await doc.getPage(i + 1);
      } catch (err) {
        // A damaged page shouldn't stop the rest of the file from opening.
        console.warn(`Page ${i + 1} of "${name}" could not be read:`, err);
      }
      if (p) {
        src.pageCache.set(i, p);
        lastView = [...p.view];
        pages.push({ id: uid('p'), src: src.id, index: i, view: [...p.view], baseRot: p.rotate || 0, rot: 0, annots: [] });
      } else {
        pages.push({ id: uid('p'), src: src.id, index: i, view: [...lastView], baseRot: 0, rot: 0, annots: [], damaged: true });
      }
      if (i % 5 === 0 || i === doc.numPages - 1) {
        onProgress?.(0.3 + 0.7 * ((i + 1) / doc.numPages), `Preparing page ${i + 1} of ${doc.numPages}`);
        await new Promise((r) => setTimeout(r, 0)); // let the progress bar paint
      }
    }
  } catch (err) {
    task.destroy();
    throw err;
  }
  if (!pages.length || pages.every((pg) => pg.damaged)) {
    task.destroy();
    throw Object.assign(new Error('damaged'), { name: 'InvalidPDFException' });
  }
  state.sources.set(src.id, src);
  return pages;
}

function warnIfDamaged(pages, name) {
  if (!pages.some((pg) => pg.damaged)) return;
  showProblem({
    warn: true,
    title: 'This PDF is partly damaged',
    fileName: name,
    message: 'We opened everything we could, but parts of this file are corrupted or missing, so some pages may look blank or incomplete.',
    tips: ['Download the file again from where you got it to get a complete copy', 'Ask the sender to send it again'],
  });
}

function destroySource(src) {
  try { src.task?.destroy(); } catch { /* already gone */ }
  state.sources.delete(src.id);
}

async function getPdfPage(pg) {
  if (pg.damaged) return null;
  const src = state.sources.get(pg.src);
  if (!src) return null;
  if (!src.pageCache.has(pg.index)) src.pageCache.set(pg.index, await src.doc.getPage(pg.index + 1));
  return src.pageCache.get(pg.index);
}

async function openDocument(file) {
  if (!file) return;
  if (state.dirty && !confirm('You have unsaved changes. Open another file and discard them?')) return;
  commitEditor();
  try {
    showLoading('Opening PDF', file.name);
    const pages = await loadSource(file.bytes, file.name, setLoadingProgress);
    const keep = new Set(pages.map((p) => p.src));
    for (const src of [...state.sources.values()]) if (!keep.has(src.id)) destroySource(src);
    state.pages = pages;
    state.target = { name: file.name, handle: file.handle, path: file.path };
    state.selected = null;
    undoStack.length = redoStack.length = 0;
    document.body.classList.add('has-doc');
    state.zoom = clamp(fitZoom(), 0.5, 1.5);
    buildAll();
    viewer.scrollTop = 0;
    setDirty(false);
    $('[data-action="save"]').disabled = false;
    updateDocChip();
    warnIfDamaged(pages, file.name);
  } catch (err) {
    if (err?.name !== 'AbortException') showProblem({ ...describeOpenError(err, file), fileName: file.name });
  } finally {
    hideLoading();
  }
}

function closeDocument() {
  if (!state.pages.length) return;
  if (state.dirty && !confirm('You have unsaved changes. Close this PDF and discard them?')) return;
  commitEditor();
  cancelPlacing();
  for (const src of [...state.sources.values()]) destroySource(src);
  state.pages = [];
  state.target = null;
  state.selected = null;
  state.currentPage = 0;
  undoStack.length = redoStack.length = 0;
  pageObserver.disconnect();
  thumbObserver.disconnect();
  pageEls.clear();
  thumbEls.clear();
  pagesEl.replaceChildren();
  thumbsEl.replaceChildren();
  document.body.classList.remove('has-doc');
  $('[data-action="save"]').disabled = true;
  $('#page-count').textContent = '0';
  pageInput.value = '0';
  setTool('select');
  setDirty(false);
  updateButtons();
  updateDocChip();
}

function updateDocChip() {
  const chip = $('#doc-chip');
  const name = state.pages.length ? state.target?.name || 'Untitled.pdf' : '';
  chip.hidden = !name;
  $('#doc-name').textContent = name;
  $('#doc-name').title = name;
}

// Friendly explanations for problems, shown in a pop-up instead of a technical error.
function describeOpenError(err, file) {
  const name = err?.name || '';
  const msg = String(err?.message || '');
  const looksLikePdf = file?.bytes?.length >= 5 && String.fromCharCode(...file.bytes.subarray(0, 1024)).includes('%PDF');
  if (!file?.bytes?.length || /empty/i.test(msg)) {
    return {
      title: 'This file is empty',
      message: 'There is nothing inside this file, so there is no PDF to show. This usually happens when a download didn\u2019t finish.',
      tips: ['Download the file again and wait until it finishes', 'Ask the sender to send it again'],
    };
  }
  if (name === 'InvalidPDFException' && !looksLikePdf) {
    return {
      title: 'This isn\u2019t a PDF file',
      message: 'The file ends in .pdf, but inside it\u2019s a different kind of file (for example a Word document or a picture) that was renamed.',
      tips: ['Open it with the app it was made in, then save or export it as a PDF', 'Ask the sender for the PDF version'],
    };
  }
  if (name === 'InvalidPDFException' || /xref|corrupt|damaged|invalid/i.test(msg)) {
    return {
      title: 'This PDF is damaged',
      message: 'The file is corrupted, so it can\u2019t be opened. This usually happens when a download stops halfway or the file got damaged while it was being copied.',
      tips: ['Download the file again from where you got it', 'Ask the sender to send it again', 'If you have another copy, try that one'],
    };
  }
  if (name === 'PasswordException') {
    return {
      title: 'This PDF needs a password',
      message: 'The PDF is locked, and it can\u2019t be opened without the correct password.',
      tips: ['Ask the person who sent it for the password', 'Open it again and type the password when asked'],
    };
  }
  return {
    title: 'We couldn\u2019t open this PDF',
    message: 'Something about this file stopped it from opening. It may be damaged or use a feature EraPDF doesn\u2019t support yet.',
    tips: ['Download the file again', 'Try opening it once more', 'If it keeps happening, the file is probably damaged'],
    detail: msg,
  };
}

function showProblem({ title, message, tips = [], fileName = '', warn = false, detail = '' }) {
  const dlg = $('#problem-dialog');
  $('#problem-title').textContent = title;
  $('#problem-file').textContent = fileName;
  $('#problem-file').hidden = !fileName;
  $('#problem-message').textContent = message;
  $('#problem-tips').replaceChildren(...tips.map((t) => Object.assign(document.createElement('li'), { textContent: t })));
  $('#problem-tips-box').hidden = !tips.length;
  $('#problem-icon').classList.toggle('warn', warn);
  $('#problem-ok').textContent = warn ? 'Keep reading' : 'OK';
  if (detail) console.warn('Details:', detail);
  if (dlg.open) dlg.close();
  dlg.returnValue = '';
  dlg.addEventListener('close', () => {
    if (dlg.returnValue === 'other') $('[data-action="open"]').click();
  }, { once: true });
  dlg.showModal();
}

async function appendDocument(file) {
  if (!file) return;
  if (!state.pages.length) return openDocument(file);
  commitEditor();
  try {
    showLoading('Adding pages', file.name);
    const pages = await loadSource(file.bytes, file.name, setLoadingProgress);
    pushHistory();
    state.pages.push(...pages);
    buildAll();
    toast(`Added ${pages.length} page${pages.length === 1 ? '' : 's'} from ${file.name}`);
    warnIfDamaged(pages, file.name);
    scrollToPage(state.pages.length - pages.length);
  } catch (err) {
    if (err?.name !== 'AbortException') showProblem({ ...describeOpenError(err, file), fileName: file.name });
  } finally {
    hideLoading();
  }
}

// ---------------------------------------------------------------------------
// Viewer
// ---------------------------------------------------------------------------
const pageObserver = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      const pg = state.pages.find((p) => p.id === e.target.dataset.id);
      if (!pg) continue;
      if (e.isIntersecting) { renderPage(pg); drawOverlay(pg); }
      else releasePage(pg);
    }
  },
  { root: viewer, rootMargin: '1200px 0px' }
);

function buildViewer() {
  pageObserver.disconnect();
  for (const el of pageEls.values()) el.task?.cancel();
  pageEls.clear();
  pagesEl.replaceChildren();
  const s = scaleFor();
  state.pages.forEach((pg, i) => {
    const { w, h } = displaySize(pg, s);
    const wrap = document.createElement('div');
    wrap.className = 'page';
    wrap.dataset.id = pg.id;
    wrap.style.width = `${w}px`;
    wrap.style.height = `${h}px`;
    const base = document.createElement('canvas');
    base.className = 'base';
    const overlay = document.createElement('canvas');
    overlay.className = 'overlay';
    const label = document.createElement('span');
    label.className = 'page-label';
    label.textContent = `${i + 1}`;
    wrap.append(base, overlay, label);
    pagesEl.appendChild(wrap);
    pageEls.set(pg.id, { wrap, base, overlay, renderedKey: null, task: null });
    bindOverlay(overlay, pg.id);
    pageObserver.observe(wrap);
  });
  $('#page-count').textContent = state.pages.length;
  $('.zoom-label').textContent = `${Math.round(state.zoom * 100)}%`;
  updateCurrentPage();
}

async function renderPage(pg) {
  const el = pageEls.get(pg.id);
  if (!el) return;
  const dpr = window.devicePixelRatio || 1;
  const key = `${state.zoom}|${totalRot(pg)}|${dpr}`;
  if (el.renderedKey === key || el.renderingKey === key) return;
  el.task?.cancel();
  el.renderingKey = key;
  const s = scaleFor();
  const { w, h } = displaySize(pg, s);
  const canvas = document.createElement('canvas');
  canvas.className = 'base';
  sizeCanvas(canvas, w, h, dpr);
  try {
    const page = await getPdfPage(pg);
    if (el.renderingKey !== key) return;
    if (page) {
      const viewport = page.getViewport({ scale: s, rotation: totalRot(pg) });
      el.task = page.render({
        canvas,
        viewport,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        annotationMode: pdfjsLib.AnnotationMode.ENABLE,
        background: '#ffffff',
      });
      await el.task.promise;
    } else {
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      if (pg.damaged) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = '#8a93a6';
        ctx.textAlign = 'center';
        ctx.font = `${Math.max(12, 16 * state.zoom)}px "Segoe UI", system-ui, sans-serif`;
        ctx.fillText('This page is damaged and can\u2019t be shown.', w / 2, h / 2);
      }
    }
    if (el.renderingKey !== key || !el.wrap.isConnected) return;
    el.base.replaceWith(canvas);
    el.base = canvas;
    el.renderedKey = key;
  } catch (err) {
    if (err?.name !== 'RenderingCancelledException') console.error(err);
  } finally {
    if (el.renderingKey === key) el.renderingKey = null;
  }
}

function releasePage(pg) {
  const el = pageEls.get(pg.id);
  if (!el || !el.renderedKey) return;
  el.task?.cancel();
  el.base.width = el.base.height = 1;
  el.renderedKey = null;
}

function fitZoom() {
  if (!state.pages.length) return 1;
  const avail = viewer.clientWidth - 72; // page padding + room for a vertical scrollbar
  const widest = Math.max(...state.pages.map((pg) => displaySize(pg, 1).w));
  return Math.max(0.25, Math.min(4, avail / widest));
}

function setZoom(z, anchor) {
  z = clamp(z, 0.25, 4);
  if (Math.abs(z - state.zoom) < 1e-3 || !state.pages.length) return;
  commitEditor();
  const ratioY = (viewer.scrollTop + (anchor?.y ?? viewer.clientHeight / 2)) / pagesEl.scrollHeight;
  const ratioX = (viewer.scrollLeft + (anchor?.x ?? viewer.clientWidth / 2)) / Math.max(1, pagesEl.scrollWidth);
  state.zoom = z;
  buildViewer();
  viewer.scrollTop = ratioY * pagesEl.scrollHeight - (anchor?.y ?? viewer.clientHeight / 2);
  viewer.scrollLeft = ratioX * pagesEl.scrollWidth - (anchor?.x ?? viewer.clientWidth / 2);
}

function stepZoom(dir) {
  const z = state.zoom;
  const next = dir > 0 ? ZOOMS.find((v) => v > z + 1e-3) ?? 4 : [...ZOOMS].reverse().find((v) => v < z - 1e-3) ?? 0.25;
  setZoom(next);
}

function updateCurrentPage() {
  if (!state.pages.length) return;
  const mid = viewer.getBoundingClientRect().top + viewer.clientHeight / 3;
  let idx = 0;
  for (let i = 0; i < state.pages.length; i++) {
    const el = pageEls.get(state.pages[i].id);
    if (el && el.wrap.getBoundingClientRect().top <= mid) idx = i;
  }
  if (idx !== state.currentPage || pageInput.value !== String(idx + 1)) {
    state.currentPage = idx;
    pageInput.value = idx + 1;
    for (const [id, t] of thumbEls) t.li.classList.toggle('current', id === state.pages[idx].id);
    const cur = thumbEls.get(state.pages[idx].id)?.li;
    if (cur) {
      const r = cur.getBoundingClientRect();
      const tr = thumbsEl.getBoundingClientRect();
      if (r.top < tr.top || r.bottom > tr.bottom) cur.scrollIntoView({ block: 'nearest' });
    }
  }
}

function scrollToPage(i) {
  const pg = state.pages[clamp(i, 0, state.pages.length - 1)];
  const el = pg && pageEls.get(pg.id);
  if (el) viewer.scrollTo({ top: el.wrap.offsetTop - 16, behavior: 'auto' });
}

// ---------------------------------------------------------------------------
// Thumbnails / page operations
// ---------------------------------------------------------------------------
const thumbObserver = new IntersectionObserver(
  (entries) => {
    for (const e of entries) if (e.isIntersecting) renderThumb(state.pages.find((p) => p.id === e.target.dataset.id));
  },
  { root: thumbsEl, rootMargin: '400px 0px' }
);

const ICON = {
  left: '<svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5"/></svg>',
  right: '<svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5"/></svg>',
  del: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
};

function buildThumbs() {
  thumbObserver.disconnect();
  thumbEls.clear();
  thumbsEl.replaceChildren();
  state.pages.forEach((pg, i) => {
    const li = document.createElement('li');
    li.className = 'thumb';
    li.dataset.id = pg.id;
    li.draggable = true;
    li.innerHTML = `<div class="frame"><canvas class="t-base"></canvas><canvas class="t-overlay" style="position:absolute;inset:0;width:100%;height:100%"></canvas></div>
      <div class="ops"><button data-op="left" title="Rotate left">${ICON.left}</button><button data-op="right" title="Rotate right">${ICON.right}</button><button data-op="delete" title="Delete page">${ICON.del}</button></div>
      <span class="num">${i + 1}</span>`;
    const base = li.querySelector('.t-base');
    const s = thumbScale(pg);
    const { w, h } = displaySize(pg, s);
    base.style.width = `${w}px`;
    base.style.height = `${h}px`;
    thumbEls.set(pg.id, { li, base, overlay: li.querySelector('.t-overlay'), renderedKey: null });
    thumbsEl.appendChild(li);
    thumbObserver.observe(li);
  });
  const cur = state.pages[state.currentPage];
  if (cur) thumbEls.get(cur.id)?.li.classList.add('current');
}

const thumbScale = (pg) => 120 / Math.max(displaySize(pg, 1).w, displaySize(pg, 1).h * 0.78);

async function renderThumb(pg) {
  const t = pg && thumbEls.get(pg.id);
  if (!t) return;
  const key = `${totalRot(pg)}`;
  if (t.renderedKey === key) return;
  t.renderedKey = key;
  const s = thumbScale(pg);
  const { w, h } = displaySize(pg, s);
  const dpr = sizeCanvas(t.base, w, h);
  try {
    const page = await getPdfPage(pg);
    if (page) {
      await page.render({
        canvas: t.base,
        viewport: page.getViewport({ scale: s, rotation: totalRot(pg) }),
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        annotationMode: pdfjsLib.AnnotationMode.ENABLE,
        background: '#ffffff',
      }).promise;
    } else {
      const ctx = t.base.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, t.base.width, t.base.height);
    }
  } catch (err) {
    t.renderedKey = null;
    if (err?.name !== 'RenderingCancelledException') console.error(err);
  }
  drawThumbOverlay(pg);
}

function drawThumbOverlay(pg) {
  const t = thumbEls.get(pg.id);
  if (!t) return;
  const s = thumbScale(pg);
  const { w, h } = displaySize(pg, s);
  const dpr = sizeCanvas(t.overlay, w, h);
  const ctx = t.overlay.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  for (const a of pg.annots) drawAnnot(ctx, pg, a, s);
}

const thumbQueue = new Set();
let thumbTimer = 0;
function scheduleThumbOverlay(id) {
  thumbQueue.add(id);
  clearTimeout(thumbTimer);
  thumbTimer = setTimeout(() => {
    for (const pid of thumbQueue) { const pg = state.pages.find((p) => p.id === pid); if (pg) drawThumbOverlay(pg); }
    thumbQueue.clear();
  }, 150);
}

function buildAll() {
  buildViewer();
  buildThumbs();
  updateButtons();
}

function rotatePage(id, delta) {
  const pg = state.pages.find((p) => p.id === id);
  if (!pg) return;
  pushHistory();
  pg.rot = mod360(pg.rot + delta);
  buildAll();
}

function deletePage(id) {
  if (state.pages.length <= 1) return toast('A PDF needs at least one page.', true);
  pushHistory();
  state.pages = state.pages.filter((p) => p.id !== id);
  if (state.selected?.pageId === id) state.selected = null;
  buildAll();
}

function movePage(fromId, toIndex) {
  const from = state.pages.findIndex((p) => p.id === fromId);
  if (from < 0) return;
  if (toIndex > from) toIndex--;
  if (toIndex === from) return;
  pushHistory();
  const [pg] = state.pages.splice(from, 1);
  state.pages.splice(toIndex, 0, pg);
  buildAll();
}

function addBlankPage() {
  if (!state.pages.length) return;
  const ref = state.pages[state.currentPage] || state.pages[0];
  const [x0, y0, x1, y1] = ref.view;
  pushHistory();
  const pg = { id: uid('p'), src: null, index: 0, view: [0, 0, x1 - x0, y1 - y0], baseRot: 0, rot: totalRot(ref), annots: [] };
  state.pages.splice(state.currentPage + 1, 0, pg);
  buildAll();
  scrollToPage(state.currentPage + 1);
}

thumbsEl.addEventListener('click', (e) => {
  const li = e.target.closest('.thumb');
  if (!li) return;
  const op = e.target.closest('button')?.dataset.op;
  if (op === 'left') return rotatePage(li.dataset.id, -90);
  if (op === 'right') return rotatePage(li.dataset.id, 90);
  if (op === 'delete') return deletePage(li.dataset.id);
  scrollToPage(state.pages.findIndex((p) => p.id === li.dataset.id));
});

let dragThumbId = null;
thumbsEl.addEventListener('dragstart', (e) => {
  const li = e.target.closest('.thumb');
  if (!li) return;
  dragThumbId = li.dataset.id;
  li.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/x-erapdf-page', dragThumbId);
});
thumbsEl.addEventListener('dragend', () => {
  dragThumbId = null;
  thumbsEl.querySelectorAll('.thumb').forEach((t) => t.classList.remove('dragging', 'drag-over-before', 'drag-over-after'));
});
thumbsEl.addEventListener('dragover', (e) => {
  if (!dragThumbId) return;
  e.preventDefault();
  e.stopPropagation();
  const li = e.target.closest('.thumb');
  thumbsEl.querySelectorAll('.thumb').forEach((t) => t.classList.remove('drag-over-before', 'drag-over-after'));
  if (!li) return;
  const r = li.getBoundingClientRect();
  li.classList.add(e.clientY < r.top + r.height / 2 ? 'drag-over-before' : 'drag-over-after');
});
thumbsEl.addEventListener('drop', (e) => {
  if (!dragThumbId) return;
  e.preventDefault();
  e.stopPropagation();
  const li = e.target.closest('.thumb');
  let to = state.pages.length;
  if (li) {
    const idx = state.pages.findIndex((p) => p.id === li.dataset.id);
    const r = li.getBoundingClientRect();
    to = e.clientY < r.top + r.height / 2 ? idx : idx + 1;
  }
  movePage(dragThumbId, to);
});

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------
const snapshot = () => JSON.stringify(state.pages);

function pushHistory() {
  undoStack.push(snapshot());
  if (undoStack.length > 200) undoStack.shift();
  redoStack.length = 0;
  setDirty(true);
  updateButtons();
}

function restore(snap) {
  state.pages = JSON.parse(snap);
  if (state.selected && !findAnnot(state.selected)) state.selected = null;
  state.currentPage = Math.min(state.currentPage, state.pages.length - 1);
  buildAll();
  setDirty(true);
}

function undo() {
  commitEditor();
  if (!undoStack.length) return;
  redoStack.push(snapshot());
  restore(undoStack.pop());
}

function redo() {
  commitEditor();
  if (!redoStack.length) return;
  undoStack.push(snapshot());
  restore(redoStack.pop());
}

function findAnnot(sel) {
  const pg = state.pages.find((p) => p.id === sel?.pageId);
  const a = pg?.annots.find((x) => x.id === sel.annotId);
  return a ? { pg, a } : null;
}

// ---------------------------------------------------------------------------
// Pointer interaction on page overlays
// ---------------------------------------------------------------------------
function localPoint(e, canvas) {
  const r = canvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

function rectFromDrag(pg, d) {
  const p = toUser(pg, d.start.x, d.start.y);
  const q = toUser(pg, d.cur.x, d.cur.y);
  const mode = d.rectMode;
  return {
    type: 'rect', mode, x1: p.x, y1: p.y, x2: q.x, y2: q.y,
    color: mode === 'highlight' ? state.highlightColor : state.inkColor,
    width: state.strokeWidth,
  };
}

function select(pageId, annotId) {
  const prev = state.selected;
  state.selected = annotId ? { pageId, annotId } : null;
  if (prev) { const pg = state.pages.find((p) => p.id === prev.pageId); if (pg) drawOverlay(pg); }
  if (state.selected) { const pg = state.pages.find((p) => p.id === pageId); if (pg) drawOverlay(pg); }
  syncControls();
  updateButtons();
}

function bindOverlay(canvas, pageId) {
  const getPg = () => state.pages.find((p) => p.id === pageId);

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const pg = getPg();
    if (!pg) return;
    if (editor) { e.preventDefault(); commitEditor(); return; }
    const p = localPoint(e, canvas);

    if (state.pending) { e.preventDefault(); placeImage(pg, p); return; }

    const tool = state.tool;
    if (tool === 'select') {
      const sel = findAnnot(state.selected);
      if (sel && sel.pg.id === pg.id && onResizeHandle(pg, sel.a, p)) {
        drag = { mode: 'resize', pageId, annotId: sel.a.id, start: p, orig: JSON.stringify(sel.a), box: annotBox(pg, sel.a), pushed: false };
      } else {
        const hit = hitTest(pg, p);
        select(pageId, hit?.id);
        if (hit) drag = { mode: 'move', pageId, annotId: hit.id, last: p, pushed: false };
      }
    } else if (tool === 'text') {
      e.preventDefault();
      drag = { mode: 'text', pageId, start: p }; // editor opens on release so it keeps focus
    } else if (tool === 'highlight' || tool === 'box' || tool === 'whiteout') {
      drag = { mode: 'rect', rectMode: tool, pageId, start: p, cur: p };
    } else if (tool === 'draw') {
      const u = toUser(pg, p.x, p.y);
      drag = { mode: 'ink', pageId, pts: [[u.x, u.y]] };
    } else if (tool === 'image' || tool === 'signature') {
      startPlacementFlow(tool);
      return;
    }
    if (drag) canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener('pointermove', (e) => {
    const pg = getPg();
    if (!pg) return;
    const p = localPoint(e, canvas);
    if (!drag || drag.pageId !== pageId) {
      if (state.tool === 'select' && !state.pending) {
        const sel = findAnnot(state.selected);
        const resize = sel && sel.pg.id === pg.id && onResizeHandle(pg, sel.a, p);
        canvas.classList.toggle('hover-resize', !!resize);
        canvas.classList.toggle('hover-move', !resize && !!hitTest(pg, p));
      }
      return;
    }
    if (drag.mode === 'move') {
      const found = findAnnot({ pageId, annotId: drag.annotId });
      if (!found) return;
      const dx = p.x - drag.last.x, dy = p.y - drag.last.y;
      if (!dx && !dy) return;
      if (!drag.pushed) { pushHistory(); drag.pushed = true; }
      moveAnnot(pg, found.a, dx, dy);
      drag.last = p;
    } else if (drag.mode === 'resize') {
      const found = findAnnot({ pageId, annotId: drag.annotId });
      if (!found) return;
      if (!drag.pushed) { pushHistory(); drag.pushed = true; }
      resizeAnnot(pg, found.a, drag, p);
    } else if (drag.mode === 'rect') {
      drag.cur = p;
    } else if (drag.mode === 'ink') {
      const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ev of events) {
        const q = localPoint(ev, canvas);
        const u = toUser(pg, q.x, q.y);
        const last = drag.pts[drag.pts.length - 1];
        if (Math.hypot(u.x - last[0], u.y - last[1]) * scaleFor() >= 1.2) drag.pts.push([u.x, u.y]);
      }
    }
    drawOverlay(pg);
  });

  const finish = () => {
    const pg = getPg();
    if (!drag || drag.pageId !== pageId || !pg) return;
    const d = drag;
    drag = null;
    if (d.mode === 'text') {
      const hit = hitTest(pg, d.start);
      if (hit?.type === 'text') openTextEditor(pg, hit);
      else openTextEditor(pg, null, d.start);
      return;
    }
    if (d.mode === 'rect') {
      if (Math.abs(d.cur.x - d.start.x) > 3 && Math.abs(d.cur.y - d.start.y) > 3) {
        pushHistory();
        const a = { id: uid('a'), ...rectFromDrag(pg, d) };
        pg.annots.push(a);
      }
    } else if (d.mode === 'ink') {
      if (d.pts.length) {
        pushHistory();
        pg.annots.push({ id: uid('a'), type: 'ink', pts: simplify(d.pts, 0.35), color: state.inkColor, width: state.strokeWidth });
      }
    }
    drawOverlay(pg);
  };
  canvas.addEventListener('pointerup', finish);
  canvas.addEventListener('pointercancel', finish);

  canvas.addEventListener('dblclick', (e) => {
    if (state.tool !== 'select') return;
    const pg = getPg();
    const hit = pg && hitTest(pg, localPoint(e, canvas));
    if (hit?.type === 'text') openTextEditor(pg, hit);
  });
}

function resizeAnnot(pg, a, d, p) {
  const o = JSON.parse(d.orig);
  const b = d.box;
  if (a.type === 'image') {
    const k = Math.max(0.05, Math.max((p.x - b.x) / b.w, (p.y - b.y) / b.h));
    a.x = o.x; a.y = o.y;
    a.w = o.w * k; a.h = o.h * k;
    const nb = annotBox(pg, a);
    moveAnnot(pg, a, b.x - nb.x, b.y - nb.y); // keep top-left fixed
  } else if (a.type === 'rect') {
    const p1 = toUser(pg, b.x, b.y);
    const p2 = toUser(pg, Math.max(b.x + 4, p.x), Math.max(b.y + 4, p.y));
    a.x1 = p1.x; a.y1 = p1.y; a.x2 = p2.x; a.y2 = p2.y;
  }
}

// Ramer–Douglas–Peucker to keep freehand strokes light.
function simplify(pts, eps) {
  if (pts.length < 3) return pts;
  const seg = (p, a, b) => distToSeg({ x: p[0], y: p[1] }, { x: a[0], y: a[1] }, { x: b[0], y: b[1] });
  let max = 0, idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const dd = seg(pts[i], pts[0], pts[pts.length - 1]);
    if (dd > max) { max = dd; idx = i; }
  }
  if (max <= eps) return [pts[0], pts[pts.length - 1]];
  return [...simplify(pts.slice(0, idx + 1), eps).slice(0, -1), ...simplify(pts.slice(idx), eps)];
}

// ---------------------------------------------------------------------------
// Text editor
// ---------------------------------------------------------------------------
function openTextEditor(pg, annot, point) {
  commitEditor();
  const el = pageEls.get(pg.id);
  const s = scaleFor();
  const a = annot || { id: null, type: 'text', text: '', size: state.textSize, color: state.textColor, font: state.font };
  const font = FONTS[a.font] || FONTS.Helvetica;
  const fs = a.size * s;
  let left, top, rotation = 0;
  if (annot) {
    const o = toDisplay(pg, a.x, a.y, s);
    rotation = mod360(totalRot(pg) - a.r);
    const off = rotatePt(-1, -font.asc * fs - 1, rotation);
    left = o.x + off.x;
    top = o.y + off.y;
  } else {
    left = point.x;
    top = point.y - fs * 0.6;
  }
  const ta = document.createElement('textarea');
  ta.className = 'text-editor';
  ta.spellcheck = true;
  ta.value = a.text;
  Object.assign(ta.style, {
    left: `${left}px`, top: `${top}px`, fontSize: `${fs}px`, fontFamily: font.css, color: a.color,
    transform: rotation ? `rotate(${rotation}deg)` : '',
  });
  const autosize = () => {
    measureCtx.font = `${fs}px ${font.css}`;
    const lines = ta.value.split('\n');
    const w = Math.max(...lines.map((l) => measureCtx.measureText(l || ' ').width)) + fs;
    ta.style.width = `${Math.max(40, w)}px`;
    ta.style.height = `${lines.length * fs * LINE_HEIGHT + 4}px`;
  };
  autosize();
  ta.addEventListener('input', autosize);
  ta.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); commitEditor(!annot); }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commitEditor(); }
  });
  ta.addEventListener('blur', () => setTimeout(() => editor?.ta === ta && commitEditor(), 0));
  el.wrap.appendChild(ta);
  editor = { ta, pageId: pg.id, annotId: annot?.id ?? null, left, top, fs, font };
  drawOverlay(pg);
  requestAnimationFrame(() => { ta.focus(); if (annot) ta.select(); });
}

function commitEditor(cancel = false) {
  if (!editor) return;
  const ed = editor;
  editor = null;
  const pg = state.pages.find((p) => p.id === ed.pageId);
  const text = ed.ta.value.replace(/\s+$/, '');
  ed.ta.remove();
  if (!pg) return;
  if (ed.annotId) {
    const a = pg.annots.find((x) => x.id === ed.annotId);
    if (a && !cancel && text !== a.text) {
      pushHistory();
      if (text) a.text = text;
      else pg.annots = pg.annots.filter((x) => x.id !== a.id);
    }
  } else if (!cancel && text) {
    // baseline of the first line inside the textarea (1px border)
    const u = toUser(pg, ed.left + 1, ed.top + 1 + ed.font.asc * ed.fs);
    pushHistory();
    const a = { id: uid('a'), type: 'text', x: u.x, y: u.y, r: totalRot(pg), text, size: state.textSize, color: state.textColor, font: state.font };
    pg.annots.push(a);
    state.selected = { pageId: pg.id, annotId: a.id };
  }
  drawOverlay(pg);
  updateButtons();
}

// ---------------------------------------------------------------------------
// Images & signatures
// ---------------------------------------------------------------------------
function loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('Unsupported image'));
    img.src = src;
  });
}

async function addAsset(dataUrl, keepJpeg) {
  let img = await loadImage(dataUrl);
  const max = 2400;
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * k);
  c.height = Math.round(img.naturalHeight * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const mime = keepJpeg ? 'image/jpeg' : 'image/png';
  const url = c.toDataURL(mime, 0.92);
  img = await loadImage(url);
  const asset = { id: uid('i'), dataUrl: url, mime, nw: c.width, nh: c.height, img };
  state.assets.set(asset.id, asset);
  return asset;
}

async function startPlacementFlow(kind) {
  if (!state.pages.length) return;
  if (kind === 'image') {
    const file = await platform.pickFile($('#image-input'));
    if (!file) return setTool('select');
    try {
      const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
      const asset = await addAsset(url, /jpe?g/i.test(file.type));
      beginPlacing(asset.id, Math.min(240, asset.nw * 0.75));
    } catch (err) {
      toast(`Couldn't use that image: ${err.message}`, true);
      setTool('select');
    }
  } else {
    const url = await drawSignature();
    if (!url) return setTool('select');
    const asset = await addAsset(url, false);
    beginPlacing(asset.id, 170);
  }
}

function beginPlacing(assetId, widthPt) {
  state.pending = { assetId, widthPt };
  document.body.classList.add('placing');
  toast('Click on a page to place it. Press Esc to cancel.');
}

function cancelPlacing() {
  state.pending = null;
  document.body.classList.remove('placing');
}

function placeImage(pg, p) {
  const { assetId, widthPt } = state.pending;
  const asset = state.assets.get(assetId);
  cancelPlacing();
  const w = widthPt;
  const h = (w * asset.nh) / asset.nw;
  const s = scaleFor();
  const u = toUser(pg, p.x, p.y + h * s); // local origin is bottom-left when upright
  pushHistory();
  const a = { id: uid('a'), type: 'image', asset: assetId, x: u.x, y: u.y, r: totalRot(pg), w, h };
  pg.annots.push(a);
  setTool('select');
  select(pg.id, a.id);
}

function drawSignature() {
  const dlg = $('#sig-dialog');
  const pad = $('#sig-pad');
  const ctx = pad.getContext('2d');
  ctx.clearRect(0, 0, pad.width, pad.height);
  let drawing = false, last = null, inked = false;
  const pt = (e) => { const r = pad.getBoundingClientRect(); return { x: ((e.clientX - r.left) * pad.width) / r.width, y: ((e.clientY - r.top) * pad.height) / r.height }; };
  const down = (e) => { drawing = true; last = pt(e); pad.setPointerCapture(e.pointerId); };
  const move = (e) => {
    if (!drawing) return;
    const p = pt(e);
    ctx.strokeStyle = '#0f1a3d';
    ctx.lineWidth = 3.2;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke();
    last = p; inked = true;
  };
  const up = () => { drawing = false; };
  const clear = () => { ctx.clearRect(0, 0, pad.width, pad.height); inked = false; };
  pad.addEventListener('pointerdown', down);
  pad.addEventListener('pointermove', move);
  pad.addEventListener('pointerup', up);
  $('#sig-clear').addEventListener('click', clear);
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      pad.removeEventListener('pointerdown', down);
      pad.removeEventListener('pointermove', move);
      pad.removeEventListener('pointerup', up);
      $('#sig-clear').removeEventListener('click', clear);
      if (dlg.returnValue !== 'ok' || !inked) return resolve(null);
      resolve(trimCanvas(pad));
    }, { once: true });
    dlg.returnValue = '';
    dlg.showModal();
  });
}

function trimCanvas(c) {
  const { data, width, height } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
  let x0 = width, y0 = height, x1 = 0, y1 = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (data[(y * width + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  const pad = 6;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(width - 1, x1 + pad); y1 = Math.min(height - 1, y1 + pad);
  const out = document.createElement('canvas');
  out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
  out.getContext('2d').drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out.toDataURL('image/png');
}

// ---------------------------------------------------------------------------
// Export with pdf-lib
// ---------------------------------------------------------------------------

function encodable(font, text) {
  let out = '';
  for (const ch of text) {
    try { font.encodeText(ch); out += ch; } catch { out += ch === '\n' ? '\n' : '?'; }
  }
  return out;
}

async function rasterizePage(pg, dpi) {
  const flat = { ...pg, view: [0, 0, pg.view[2] - pg.view[0], pg.view[3] - pg.view[1]], baseRot: 0, rot: 0 };
  const s = dpi / 72;
  const { w, h } = displaySize(flat, s);
  const c = document.createElement('canvas');
  c.width = Math.round(w);
  c.height = Math.round(h);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  const page = await getPdfPage(pg);
  if (page) await page.render({ canvas: c, viewport: page.getViewport({ scale: s, rotation: 0 }), annotationMode: pdfjsLib.AnnotationMode.ENABLE, background: '#ffffff' }).promise;
  // annotations are stored relative to the original view box; shift them onto the flattened one
  const dx = pg.view[0], dy = pg.view[1];
  for (const a of pg.annots) {
    const b = JSON.parse(JSON.stringify(a));
    if (b.type === 'rect') { b.x1 -= dx; b.x2 -= dx; b.y1 -= dy; b.y2 -= dy; }
    else if (b.type === 'ink') b.pts = b.pts.map(([x, y]) => [x - dx, y - dy]);
    else { b.x -= dx; b.y -= dy; }
    drawAnnot(ctx, flat, b, s);
  }
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
  return new Uint8Array(await blob.arrayBuffer());
}

async function buildPdf({ flatten = false } = {}) {
  const { PDFDocument, rgb, degrees, BlendMode, LineCapStyle } = await loadPdfLib();
  const hexToRgb = (hex) => {
    const n = parseInt(hex.slice(1), 16);
    return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
  };
  const out = await PDFDocument.create();
  const libDocs = new Map();
  const fonts = new Map();
  const images = new Map();
  let replaced = false;

  const getLib = async (srcId) => {
    if (!libDocs.has(srcId)) {
      const src = state.sources.get(srcId);
      try {
        libDocs.set(srcId, await PDFDocument.load(src.bytes, { updateMetadata: false }));
      } catch (err) {
        if (/encrypt/i.test(err.message)) throw new Error(`"${src.name}" is encrypted. Remove its password protection before editing.`);
        throw err;
      }
    }
    return libDocs.get(srcId);
  };
  const getFont = async (name) => {
    if (!fonts.has(name)) fonts.set(name, await out.embedFont((FONTS[name] || FONTS.Helvetica).lib));
    return fonts.get(name);
  };
  const getImage = async (id) => {
    if (!images.has(id)) {
      const a = state.assets.get(id);
      const bytes = await (await fetch(a.dataUrl)).arrayBuffer();
      images.set(id, a.mime === 'image/jpeg' ? await out.embedJpg(bytes) : await out.embedPng(bytes));
    }
    return images.get(id);
  };

  // If the two PDF engines disagree about a damaged file's pages, save those pages exactly as displayed.
  const mismatched = async (pg) => {
    if (!pg.src) return false;
    const src = state.sources.get(pg.src);
    if (src.mismatch === undefined) {
      try { src.mismatch = (await getLib(pg.src)).getPageCount() !== src.doc.numPages; }
      catch (err) { if (/encrypted/i.test(err.message)) throw err; src.mismatch = true; }
    }
    return src.mismatch;
  };

  for (const pg of state.pages) {
    let page;
    const redact = flatten && pg.annots.some((a) => a.mode === 'whiteout');
    if (redact || (!pg.damaged && (await mismatched(pg)))) {
      // Redaction (or a damaged file): replace the page with a picture of it, exactly as shown.
      const jpg = await out.embedJpg(await rasterizePage(pg, redact ? 200 : 150));
      const w = pg.view[2] - pg.view[0], h = pg.view[3] - pg.view[1];
      page = out.addPage([w, h]);
      page.drawImage(jpg, { x: 0, y: 0, width: w, height: h });
      page.setRotation(degrees(totalRot(pg)));
      continue;
    }
    if (pg.src && !pg.damaged) {
      try {
        const lib = await getLib(pg.src);
        [page] = await out.copyPages(lib, [pg.index]);
        out.addPage(page);
      } catch (err) {
        if (/encrypted/i.test(err.message)) throw err;
        console.warn('Page could not be copied, saving it blank', err);
        page = out.addPage([pg.view[2] - pg.view[0], pg.view[3] - pg.view[1]]);
      }
    } else {
      page = out.addPage([pg.view[2] - pg.view[0], pg.view[3] - pg.view[1]]);
    }
    page.setRotation(degrees(totalRot(pg)));

    for (const a of pg.annots) {
      if (a.type === 'text') {
        const font = await getFont(a.font);
        const text = encodable(font, a.text);
        if (text !== a.text) replaced = true;
        page.drawText(text, { x: a.x, y: a.y, size: a.size, font, color: hexToRgb(a.color), lineHeight: a.size * LINE_HEIGHT, rotate: degrees(a.r) });
      } else if (a.type === 'rect') {
        const x = Math.min(a.x1, a.x2), y = Math.min(a.y1, a.y2), w = Math.abs(a.x2 - a.x1), h = Math.abs(a.y2 - a.y1);
        if (a.mode === 'highlight') page.drawRectangle({ x, y, width: w, height: h, color: hexToRgb(a.color), opacity: 0.45, blendMode: BlendMode.Multiply });
        else if (a.mode === 'whiteout') page.drawRectangle({ x, y, width: w, height: h, color: rgb(1, 1, 1) });
        else page.drawRectangle({ x, y, width: w, height: h, borderColor: hexToRgb(a.color), borderWidth: a.width });
      } else if (a.type === 'ink') {
        const pts = a.pts.length === 1 ? [a.pts[0], [a.pts[0][0] + 0.01, a.pts[0][1]]] : a.pts;
        const path = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)} ${(-y).toFixed(2)}`).join(' ');
        page.drawSvgPath(path, { x: 0, y: 0, borderColor: hexToRgb(a.color), borderWidth: a.width, borderLineCap: LineCapStyle.Round });
      } else if (a.type === 'image') {
        page.drawImage(await getImage(a.asset), { x: a.x, y: a.y, width: a.w, height: a.h, rotate: degrees(a.r) });
      }
    }
  }
  out.setProducer('EraPDF');
  out.setModificationDate(new Date());
  return { bytes: await out.save(), replaced };
}

async function save(saveAs = false) {
  commitEditor();
  if (!state.pages.length) return;
  try {
    let flatten = false;
    if (state.pages.some((pg) => pg.annots.some((a) => a.mode === 'whiteout'))) {
      flatten = confirm(
        'White-out only covers content — the hidden text can still be copied or extracted from the file.\n\n' +
        'OK: permanently redact (pages with white-out are saved as images, so their text is no longer selectable).\n' +
        'Cancel: keep text selectable and just cover it.'
      );
    }
    showLoading(flatten ? 'Redacting and saving' : 'Saving', state.target?.name || '');
    setLoadingProgress(null, flatten ? 'Turning pages with white-out into images…' : 'Writing your changes…');
    const { bytes, replaced } = await buildPdf({ flatten });
    hideLoading();
    const target = { ...(state.target || {}), name: suggestName(state.target?.name) };
    const res = await platform.savePdf(bytes, saveAs ? target : state.target?.path || state.target?.handle ? state.target : target, { saveAs });
    if (!res) return;
    state.target = res;
    setDirty(false);
    updateDocChip();
    toast(replaced ? 'Saved. Some characters the built-in fonts can’t show were replaced with “?”.' : `Saved ${res.name || ''}`.trim());
  } catch (err) {
    console.error(err);
    const locked = /encrypted/i.test(err?.message || '');
    showProblem({
      title: locked ? 'This PDF is locked against changes' : 'We couldn\u2019t save your PDF',
      message: locked
        ? 'This PDF is password-protected, so EraPDF can show it but can\u2019t save changes to it.'
        : 'Something went wrong while saving. Your changes are still here; nothing was lost.',
      tips: locked
        ? ['Remove the password protection in the app that created it, then open it again here']
        : ['Try saving again', 'Try Save As and choose a different folder or file name', 'Make sure the file isn\u2019t open in another program'],
      detail: err?.message || String(err),
    });
  } finally {
    hideLoading();
  }
}

function suggestName(name) {
  if (!name) return 'document.pdf';
  if (platform.isDesktop || state.target?.handle) return name;
  return name.replace(/(\.pdf)?$/i, (m) => (/-edited$/i.test(name.replace(/\.pdf$/i, '')) ? m || '.pdf' : '-edited.pdf'));
}

// ---------------------------------------------------------------------------
// UI wiring
// ---------------------------------------------------------------------------
function setTool(tool) {
  if (editor) commitEditor();
  if (state.pending && tool !== state.tool) cancelPlacing();
  state.tool = tool;
  document.body.dataset.tool = tool;
  document.querySelectorAll('.tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
  if (tool !== 'select') select(null, null);
  syncControls();
  if ((tool === 'image' || tool === 'signature') && state.pages.length) startPlacementFlow(tool);
}

function controlContext() {
  const sel = findAnnot(state.selected);
  if (sel) return { kind: sel.a.type === 'text' ? 'text' : sel.a.mode === 'highlight' ? 'highlight' : 'ink', annot: sel.a };
  if (state.tool === 'text') return { kind: 'text' };
  if (state.tool === 'highlight') return { kind: 'highlight' };
  return { kind: 'ink' };
}

function syncControls() {
  const ctx = controlContext();
  const a = ctx.annot;
  if (ctx.kind === 'text') {
    colorInput.value = a?.color ?? state.textColor;
    sizeInput.value = a?.size ?? state.textSize;
    fontSelect.value = a?.font ?? state.font;
    sizeInput.title = 'Text size (pt)';
  } else if (ctx.kind === 'highlight') {
    colorInput.value = a?.color ?? state.highlightColor;
    sizeInput.value = state.strokeWidth;
    sizeInput.title = 'Line width (pt)';
  } else {
    colorInput.value = a?.color ?? state.inkColor;
    sizeInput.value = a?.width ?? state.strokeWidth;
    sizeInput.title = 'Line width (pt)';
  }
  const noStyle = a && (a.type === 'image' || a.mode === 'whiteout');
  colorInput.disabled = !!noStyle;
  sizeInput.disabled = !!noStyle || ctx.kind === 'highlight';
  fontSelect.disabled = ctx.kind !== 'text';
}

function applyToSelection(fn) {
  const sel = findAnnot(state.selected);
  if (!sel) return;
  pushHistory();
  fn(sel.a);
  drawOverlay(sel.pg);
}

colorInput.addEventListener('input', () => {
  const ctx = controlContext();
  const v = colorInput.value;
  if (ctx.kind === 'text') state.textColor = v;
  else if (ctx.kind === 'highlight') state.highlightColor = v;
  else state.inkColor = v;
  if (editor) editor.ta.style.color = v;
});
colorInput.addEventListener('change', () => { if (findAnnot(state.selected)) applyToSelection((a) => { a.color = colorInput.value; }); });
sizeInput.addEventListener('change', () => {
  const v = clamp(Number(sizeInput.value) || 1, controlContext().kind === 'text' ? 4 : 0.5, 144);
  sizeInput.value = v;
  if (controlContext().kind === 'text') state.textSize = v; else state.strokeWidth = v;
  applyToSelection((a) => { if (a.type === 'text') a.size = v; else if ('width' in a) a.width = v; });
});
fontSelect.addEventListener('change', () => {
  state.font = fontSelect.value;
  applyToSelection((a) => { if (a.type === 'text') a.font = fontSelect.value; });
});

function deleteSelected() {
  const sel = findAnnot(state.selected);
  if (!sel) return;
  pushHistory();
  sel.pg.annots = sel.pg.annots.filter((x) => x.id !== sel.a.id);
  select(null, null);
  drawOverlay(sel.pg);
}

function updateButtons() {
  $('[data-action="undo"]').disabled = !undoStack.length;
  $('[data-action="redo"]').disabled = !redoStack.length;
  $('[data-action="delete-selected"]').disabled = !state.selected;
}

function setDirty(d) {
  state.dirty = d;
  platform.setDirty(d, state.target?.name);
}

document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action]');
  if (btn) {
    switch (btn.dataset.action) {
      case 'open': return openDocument(await platform.pickPdf($('#file-input')));
      case 'save': return save(e.shiftKey);
      case 'undo': return undo();
      case 'redo': return redo();
      case 'delete-selected': return deleteSelected();
      case 'zoom-in': return stepZoom(1);
      case 'zoom-out': return stepZoom(-1);
      case 'fit': return setZoom(fitZoom());
      case 'add-pdf': {
        const f = await platform.pickFile($('#add-input'));
        return f && appendDocument(await platform.fileToPdf(f));
      }
      case 'add-blank': return addBlankPage();
      case 'close': return closeDocument();
      case 'support': e.preventDefault(); return $('#support-dialog').showModal();
    }
  }
  const tool = e.target.closest('button[data-tool]');
  if (tool) setTool(tool.dataset.tool);
});

pageInput.addEventListener('change', () => scrollToPage((parseInt(pageInput.value, 10) || 1) - 1));
pageInput.addEventListener('keydown', (e) => e.stopPropagation());
sizeInput.addEventListener('keydown', (e) => e.stopPropagation());
viewer.addEventListener('scroll', () => requestAnimationFrame(updateCurrentPage), { passive: true });
viewer.addEventListener('wheel', (e) => {
  if (!e.ctrlKey || !state.pages.length) return;
  e.preventDefault();
  const r = viewer.getBoundingClientRect();
  setZoom(state.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1), { x: e.clientX - r.left, y: e.clientY - r.top });
}, { passive: false });

const TOOL_KEYS = { v: 'select', t: 'text', h: 'highlight', d: 'draw', r: 'box', w: 'whiteout', i: 'image', s: 'signature' };
document.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  if (mod && k === 'o' && !platform.isDesktop) { e.preventDefault(); $('[data-action="open"]').click(); return; }
  if (mod && k === 's' && !platform.isDesktop) { e.preventDefault(); if (state.pages.length) save(e.shiftKey); return; }
  if (typing) return;
  if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && k === 'y') { e.preventDefault(); redo(); return; }
  if (mod && (k === '=' || k === '+')) { e.preventDefault(); stepZoom(1); return; }
  if (mod && k === '-') { e.preventDefault(); stepZoom(-1); return; }
  if (mod && k === '0') { e.preventDefault(); setZoom(1); return; }
  if (mod || e.altKey) return;
  if (e.key === 'Delete' || e.key === 'Backspace') { if (state.selected) { e.preventDefault(); deleteSelected(); } return; }
  if (e.key === 'Escape') { if (state.pending) { cancelPlacing(); setTool('select'); } else select(null, null); return; }
  const sel = findAnnot(state.selected);
  if (sel && e.key.startsWith('Arrow')) {
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
    const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
    pushHistory();
    moveAnnot(sel.pg, sel.a, dx, dy);
    drawOverlay(sel.pg);
    return;
  }
  if (TOOL_KEYS[k] && state.pages.length) setTool(TOOL_KEYS[k]);
});

// Drag & drop: drop on the sidebar to append, anywhere else to open.
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', (e) => { if (hasFiles(e)) { dragDepth++; document.body.classList.add('drag-over'); } });
window.addEventListener('dragleave', (e) => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('drag-over'); } });
window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('drop', async (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('drag-over');
  const file = [...e.dataTransfer.files].find((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
  if (!file) return showProblem({ title: 'That\u2019s not a PDF', message: 'EraPDF opens PDF files. The file you dropped isn\u2019t one.', tips: ['Drop a file that ends in .pdf', 'Or click \u201cChoose PDF\u201d to pick one'] });
  const pdf = await platform.fileToPdf(file);
  if (e.target.closest?.('#sidebar') && state.pages.length) appendDocument(pdf);
  else openDocument(pdf);
});

window.addEventListener('beforeunload', (e) => {
  if (state.dirty && !platform.isDesktop) { e.preventDefault(); e.returnValue = ''; }
});

let resizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { for (const pg of state.pages) if (pageEls.get(pg.id)?.renderedKey) renderPage(pg); }, 200);
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

let toastTimer = 0;
function toast(msg, error = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('error', error);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), error ? Math.max(5000, msg.length * 70) : 2600);
}

let loadingTimer = 0;
function showLoading(title, fileName) {
  const el = $('#loading');
  $('#loading-title').textContent = title;
  $('#loading-file').textContent = fileName || '';
  setLoadingProgress(null, 'Reading file…');
  document.body.style.cursor = 'progress';
  clearTimeout(loadingTimer);
  // only show the overlay if the work takes longer than a moment, to avoid a flash on small files
  loadingTimer = setTimeout(() => { el.hidden = false; requestAnimationFrame(() => el.classList.add('show')); }, 120);
}

function setLoadingProgress(frac, detail) {
  const bar = $('#loading-bar');
  const track = bar.parentElement;
  if (frac == null) {
    track.classList.add('indeterminate');
  } else {
    track.classList.remove('indeterminate');
    bar.style.width = `${Math.round(Math.max(0.03, Math.min(1, frac)) * 100)}%`;
  }
  if (detail) $('#loading-detail').textContent = detail;
}

function loadingPaused(paused) {
  $('#loading').classList.toggle('paused', paused);
}

function hideLoading() {
  clearTimeout(loadingTimer);
  const el = $('#loading');
  el.classList.remove('show', 'paused');
  el.hidden = true;
  document.body.style.cursor = '';
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
document.body.dataset.tool = 'select';
syncControls();

// Every download button starts the installer download directly (no GitHub page in between).
// "latest/download/<file>" always resolves to the newest release's file.
const SETUP_URL = 'https://github.com/elegaspi0213/EraPDF/releases/latest/download/EraPDF-Setup.exe';

if (platform.isDesktop) {
  document.body.classList.add('desktop');
  document.querySelector('[data-privacy-title]').textContent = 'Offline desktop app';
  document.querySelector('[data-privacy-text]').textContent = 'Works without internet. Your files never leave this computer.';
  document.querySelector('.private-badge span').textContent = 'Offline · nothing uploaded';
  platform.desktop.onOpenFile?.((file) => openDocument(file));
  platform.desktop.onMenu?.((cmd) => {
    if (cmd === 'save') save(false);
    if (cmd === 'save-as') save(true);
    if (cmd === 'open') $('[data-action="open"]').click();
    if (cmd === 'close') closeDocument();
  });
  platform.desktop.ready?.();
} else {
  for (const id of ['#download-win', '#dl-setup', '#intro-app']) $(id).href = SETUP_URL;
  showIntroOnce();
}

// First-visit welcome pop-up. "Don't show this again" is remembered in this browser only.
function showIntroOnce() {
  const KEY = 'erapdf.hideIntro';
  let hidden = false;
  try { hidden = localStorage.getItem(KEY) === '1'; } catch { /* storage blocked: show it */ }
  if (hidden) return;
  const dlg = $('#intro-dialog');
  dlg.addEventListener('close', () => {
    if ($('#intro-dont').checked) {
      try { localStorage.setItem(KEY, '1'); } catch { /* ignore */ }
    }
  }, { once: true });
  $('#intro-app').addEventListener('click', () => setTimeout(() => dlg.close(), 300));
  dlg.showModal();
}

// Exposed for automated tests in development builds only.
if (import.meta.env.DEV || import.meta.env.VITE_TEST_HOOKS) window.__erapdf = { state, buildPdf, openDocument, closeDocument, setTool, setZoom };

// Score analysis: finds staves, systems and barlines in a PDF and lays the
// systems end to end as one horizontal strip. All geometry is stored in PDF
// points so the strip can be re-rendered at any resolution with identical
// layout (preview and export always agree).

import * as pdfjs from '../../node_modules/pdfjs-dist/build/pdf.mjs';

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  '../../node_modules/pdfjs-dist/build/pdf.worker.mjs',
  import.meta.url,
).href;

const ANALYSIS_SCALE = 3; // 216 dpi: enough to see 1pt barlines clearly
const TILE_W = 4096;

export function closePdf(pdf) {
  try { (pdf?.loadingTask || pdf)?.destroy?.(); } catch { /* already closed */ }
}

export async function openPdf(bytes) {
  // pdf.js takes ownership of the buffer it is given, so hand it a copy.
  const data = new Uint8Array(bytes.slice(0));
  const base = new URL('../../node_modules/pdfjs-dist/', import.meta.url).href;
  return pdfjs.getDocument({
    data,
    isEvalSupported: false,
    // non-embedded fonts, Asian text and JPEG2000 images in some PDFs need these
    cMapUrl: `${base}cmaps/`, cMapPacked: true,
    standardFontDataUrl: `${base}standard_fonts/`,
    wasmUrl: `${base}wasm/`,
    iccUrl: `${base}iccs/`,
  }).promise;
}

async function renderPage(pdf, pageNo, scale) {
  const page = await pdf.getPage(pageNo);
  const viewport = page.getViewport({ scale });
  if (viewport.width > 16384 || viewport.height > 16384 || viewport.width * viewport.height > 200e6) {
    throw new Error('The score is too large to render at this size. Lower the score size or choose a smaller resolution.');
  }
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  return { page, canvas, ctx, viewport };
}

function darkMask(ctx, w, h) {
  const { data } = ctx.getImageData(0, 0, w, h);
  const m = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < m.length; i++, p += 4) {
    // luminance; pdf is rendered on white so alpha is always 255
    const lum = (data[p] * 299 + data[p + 1] * 587 + data[p + 2] * 114) / 1000;
    m[i] = lum < 150 ? 1 : 0;
  }
  return m;
}

function median(a) {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
}

// ---------- staff lines and staves ----------

function findStaffLines(m, w, h) {
  const lines = [];
  let cur = null;
  const minRun = w * 0.12;
  for (let y = 0; y < h; y++) {
    let run = 0, best = 0, bestEnd = 0, count = 0;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (m[row + x]) { run++; count++; if (run > best) { best = run; bestEnd = x; } }
      else run = 0;
    }
    const isLine = best >= minRun;
    if (isLine) {
      const x0 = bestEnd - best + 1, x1 = bestEnd;
      if (cur && y === cur.y1 + 1) { cur.y1 = y; cur.x0s.push(x0); cur.x1s.push(x1); }
      else { cur = { y0: y, y1: y, x0s: [x0], x1s: [x1] }; lines.push(cur); }
    }
  }
  return lines
    .filter((l) => l.y1 - l.y0 < 8) // thick filled boxes are not staff lines
    .map((l) => ({ y: (l.y0 + l.y1) / 2, y0: l.y0, y1: l.y1, x0: Math.min(...l.x0s), x1: Math.max(...l.x1s) }));
}

function groupStaves(lines) {
  const staves = [];
  let i = 0;
  while (i + 4 < lines.length) {
    const g = lines.slice(i, i + 5);
    const gaps = [1, 2, 3, 4].map((k) => g[k].y - g[k - 1].y);
    const mean = gaps.reduce((a, b) => a + b, 0) / 4;
    const ok = mean > 4 && gaps.every((d) => Math.abs(d - mean) <= Math.max(1.5, mean * 0.2));
    const xOverlap = Math.min(...g.map((l) => l.x1)) - Math.max(...g.map((l) => l.x0));
    if (ok && xOverlap > 0) {
      staves.push({
        lines: g,
        top: g[0].y,
        bottom: g[4].y,
        space: mean,
        x0: median(g.map((l) => l.x0)),
        x1: median(g.map((l) => l.x1)),
      });
      i += 5;
    } else i++;
  }
  return staves;
}

function colDark(m, w, x, ya, yb) {
  let n = 0, t = 0;
  for (let y = Math.round(ya); y <= Math.round(yb); y++) { t++; n += m[y * w + x]; }
  return t ? n / t : 0;
}

function groupSystems(staves, m, w) {
  const systems = [];
  for (const s of staves) {
    const prev = systems[systems.length - 1];
    if (prev) {
      const last = prev.staves[prev.staves.length - 1];
      let connected = false;
      if (s.top - last.bottom < last.space * 14) {
        for (let x = Math.round(Math.min(s.x0, last.x0)) - 3; x <= Math.round(Math.max(s.x0, last.x0)) + 4 && !connected; x++) {
          if (x >= 0 && colDark(m, w, x, last.bottom, s.top) > 0.9) connected = true;
        }
      }
      if (connected) { prev.staves.push(s); continue; }
    }
    systems.push({ staves: [s] });
  }
  for (const sys of systems) {
    const f = sys.staves[0], l = sys.staves[sys.staves.length - 1];
    sys.top = f.top; sys.bottom = l.bottom; sys.space = f.space;
    sys.x0 = Math.min(...sys.staves.map((s) => s.x0));
    sys.x1 = Math.max(...sys.staves.map((s) => s.x1));
  }
  return systems;
}

// Vertical extent of everything that belongs to a system (tempo marks,
// dynamics, ledger notes), stopping at a clear horizontal gap.
function verticalBounds(sys, prev, next, m, w, h) {
  const s = sys.space;
  const xa = Math.max(0, Math.round(sys.x0 - s)), xb = Math.min(w - 1, Math.round(sys.x1));
  const rowInk = (y) => { let n = 0; const r = y * w; for (let x = xa; x <= xb; x++) n += m[r + x]; return n; };
  const gapNeeded = Math.round(s * 1.6);
  const scan = (from, dir, limit) => {
    let lastInk = from, blank = 0;
    for (let y = from; dir < 0 ? y >= limit : y <= limit; y += dir) {
      if (rowInk(y) > 0) { lastInk = y; blank = 0; }
      else if (++blank >= gapNeeded) break;
    }
    return lastInk;
  };
  const upLimit = Math.max(0, Math.round(prev ? (prev.bottom + sys.top) / 2 : sys.top - 7 * s), Math.round(sys.top - 7 * s));
  const downLimit = Math.min(h - 1, Math.round(next ? (sys.bottom + next.top) / 2 : sys.bottom + 7 * s), Math.round(sys.bottom + 7 * s));
  const top = scan(Math.round(sys.top), -1, upLimit);
  const bottom = scan(Math.round(sys.bottom), 1, downLimit);
  return { y0: Math.max(upLimit, top - Math.round(s * 0.4)), y1: Math.min(downLimit, bottom + Math.round(s * 0.4)) };
}

// Column "fingerprint" inside the staff, ignoring the staff lines themselves.
function staffColumns(sys, m, w) {
  const st = sys.staves[0];
  const s = st.space;
  const lineRows = new Set();
  for (const l of st.lines) for (let y = l.y0 - 1; y <= l.y1 + 1; y++) lineRows.add(y);
  const ya = Math.round(st.top - s), yb = Math.round(st.bottom + s);
  const rows = [];
  for (let y = ya; y <= yb; y++) if (!lineRows.has(y)) rows.push(y);
  const x0 = Math.round(sys.x0), x1 = Math.round(sys.x1);
  const cols = [];
  for (let x = x0; x <= x1; x++) {
    const bits = new Uint8Array(rows.length);
    let n = 0;
    for (let i = 0; i < rows.length; i++) { const v = m[rows[i] * w + x]; bits[i] = v; n += v; }
    cols.push({ x, bits, n });
  }
  return cols;
}

function firstInk(cols, from) {
  for (let i = Math.max(0, from); i < cols.length; i++) if (cols[i].n >= 2) return i;
  return -1;
}

function colSimilar(a, b) {
  if (a.n < 2 && b.n < 2) return true;
  let inter = 0, uni = 0;
  for (let i = 0; i < a.bits.length; i++) { inter += a.bits[i] & b.bits[i]; uni += a.bits[i] | b.bits[i]; }
  return uni === 0 || inter / uni > 0.6;
}

// Length (in columns from clef start) over which two systems look identical.
function commonPrefix(a, b) {
  const maxLen = Math.min(a.cols.length - a.clef, b.cols.length - b.clef);
  let miss = 0;
  for (let k = 0; k < maxLen; k++) {
    if (!colSimilar(a.cols[a.clef + k], b.cols[b.clef + k])) { if (++miss >= 2) return k - 1; }
    else miss = 0;
  }
  return maxLen;
}

function detectBarlines(sys, m, w) {
  const s = sys.space;
  const single = sys.staves.length === 1;
  const st = sys.staves[0];
  const hits = [];
  for (let x = Math.round(sys.x0); x <= Math.round(sys.x1) + 2; x++) {
    let ok = sys.staves.every((t) => colDark(m, w, x, t.top, t.bottom) >= 0.85);
    if (ok && single) {
      // barlines stop at the staff edge; stems and clefs carry on through it.
      // (Ties and articulations near the staff leave a gap, so they pass.)
      const above = colDark(m, w, x, st.top - 0.55 * s, st.top - 0.15 * s);
      const below = colDark(m, w, x, st.bottom + 0.15 * s, st.bottom + 0.55 * s);
      ok = above < 0.9 && below < 0.9;
    }
    if (ok) hits.push(x);
  }
  // contiguous columns form one drawn line
  const runs = [];
  for (const x of hits) {
    const r = runs[runs.length - 1];
    if (r && x === r.xb + 1) r.xb = x; else runs.push({ xa: x, xb: x });
  }
  // a stem has a notehead attached at one end; a barline stands alone
  const lineRows = new Set();
  for (const t of sys.staves) for (const l of t.lines) for (let y = l.y0 - 1; y <= l.y1 + 1; y++) lineRows.add(y);
  const boxInk = (xa, xb, ya, yb) => {
    let n = 0, t = 0;
    for (let y = Math.round(ya); y <= Math.round(yb); y++) {
      if (lineRows.has(y)) continue;
      for (let x = Math.round(xa); x <= Math.round(xb); x++) { t++; n += m[y * w + x]; }
    }
    return t ? n / t : 0;
  };
  // densest 1-space-tall window inside a box: a notehead fills it, a tie or
  // slur passing by does not
  const blob = (xa, xb, ya, yb) => {
    let best = 0;
    for (let y = Math.round(ya); y + s <= yb; y += Math.max(1, Math.round(s / 4))) best = Math.max(best, boxInk(xa, xb, y, y + s));
    return best;
  };
  // A stem has its notehead touching it: the column just beside the stem runs
  // through the head for most of a staff space. Beside a barline there is a
  // gap (ties crossing it are only a few pixels tall).
  const sideRun = (x) => {
    let best = 0, run = 0;
    for (let y = Math.round(sys.staves[0].top - 1.6 * s); y <= Math.round(sys.staves[sys.staves.length - 1].bottom + 1.6 * s); y++) {
      if (lineRows.has(y)) continue; // staff lines neither count nor break a run
      if (m[y * w + x]) { if (++run > best) best = run; } else run = 0;
    }
    return best / s;
  };
  const headScore = (r) => Math.max(sideRun(r.xa - 2), sideRun(r.xb + 2));
  const hasHead = (r) => headScore(r) >= 0.45;
  const lines = runs.filter((r) => r.xb - r.xa <= s * 0.9 && !hasHead(r));
  const groups = [];
  for (const r of lines) {
    const g = groups[groups.length - 1];
    if (g && r.xa - g.xb <= s * 1.1) g.xb = r.xb;
    else groups.push({ xa: r.xa, xb: r.xb });
  }
  return groups.filter((g) => g.xb - g.xa <= s * 2.2);
}

// Per-column measurements used later for re-spacing and note highlighting.
//  full: ink in the whole system band (staff lines excluded), in tenths of a
//        staff space. Near zero means "empty space that can be stretched".
//  head: tallest unbroken vertical run of ink near the staff, in tenths of a
//        space. Noteheads and rests make tall runs; ties, slurs and beams do not.
function columnProfiles(sys, m, w, h) {
  const s = sys.space;
  const lineRows = new Set();
  for (const t of sys.staves) for (const l of t.lines) for (let y = l.y0 - 1; y <= l.y1 + 1; y++) lineRows.add(y);
  const last = sys.staves[sys.staves.length - 1];
  const za = Math.max(0, Math.round(sys.staves[0].top - 3 * s)), zb = Math.min(h - 1, Math.round(last.bottom + 3 * s));
  const full = new Float32Array(w), head = new Float32Array(w), outer = new Float32Array(w), inStaff = new Float32Array(w);
  // rows inside the first staff: whole and half rests are short blocks here
  const sa = Math.round(sys.staves[0].top - 0.2 * s), sb = Math.round(sys.staves[0].bottom + 0.2 * s);
  // text (tempo marks, dynamics, lyrics) lives away from the staff
  const oa = sys.staves[0].top - 1.2 * s, ob = last.bottom + 1.2 * s;
  const xa = Math.max(0, Math.round(sys.x0 - s)), xb = Math.min(w - 1, Math.round(sys.x1 + 1.5 * s));
  for (let x = xa; x <= xb; x++) {
    let n = 0, o = 0;
    for (let y = sys.y0; y <= sys.y1; y++) {
      if (lineRows.has(y) || !m[y * w + x]) continue;
      n++;
      if (y < oa || y > ob) o++;
    }
    outer[x] = (o / s) * 10;
    let run = 0, best = 0;
    for (let y = za; y <= zb; y++) { if (m[y * w + x]) { if (++run > best) best = run; } else run = 0; }
    full[x] = (n / s) * 10;
    head[x] = (best / s) * 10;
    run = 0; best = 0;
    for (let y = sa; y <= sb; y++) { if (m[y * w + x]) { if (++run > best) best = run; } else run = 0; }
    inStaff[x] = (best / s) * 10;
  }
  sys.inkFull = full; sys.headRun = head; sys.inkOuter = outer; sys.staffRun = inStaff;
}

// ---------- main analysis ----------

export async function analyzeScore(pdf, onProgress = () => {}) {
  const scale = ANALYSIS_SCALE;
  const all = []; // systems from every page
  let tempoHint = null;
  for (let p = 1; p <= pdf.numPages; p++) {
    onProgress((p - 1) / pdf.numPages, `Reading page ${p} of ${pdf.numPages}`);
    const { page, canvas, ctx } = await renderPage(pdf, p, scale);
    const w = canvas.width, h = canvas.height;
    const m = darkMask(ctx, w, h);
    const staves = groupStaves(findStaffLines(m, w, h));
    const systems = groupSystems(staves, m, w);
    systems.forEach((sys, i) => {
      const b = verticalBounds(sys, systems[i - 1], systems[i + 1], m, w, h);
      sys.y0 = b.y0; sys.y1 = b.y1;
      sys.cols = staffColumns(sys, m, w);
      sys.clef = Math.max(0, firstInk(sys.cols, Math.round(sys.space * 0.3)));
      sys.bars = detectBarlines(sys, m, w);
      columnProfiles(sys, m, w, h);
      sys.page = p;
      all.push(sys);
    });
    if (!tempoHint) {
      try {
        const tc = await page.getTextContent();
        const txt = tc.items.map((it) => it.str).join(' ');
        const mm = txt.match(/=\s*(\d{2,3})\b/);
        if (mm) tempoHint = Number(mm[1]);
      } catch { /* text is optional */ }
    }
    canvas.width = canvas.height = 0;
  }
  onProgress(1, 'Laying out the score');
  if (!all.length) throw new Error('No music staves were found in this PDF. Is it a scanned photo or a blank page?');

  // Headers (clef + key) of systems after the first are identical images:
  // the longest prefix they share is the header, which we trim so the strip
  // reads as one continuous line of music.
  const rest = all.slice(1);
  for (const sys of rest) {
    const lens = rest.filter((o) => o !== sys).map((o) => commonPrefix(sys, o));
    sys.headerLen = lens.length ? median(lens) : null;
  }
  const lens = rest.map((r) => r.headerLen).filter((v) => v != null);
  const H0 = lens.length ? median(lens) : null;
  const H = H0 != null && H0 > 2 * all[0].space && H0 < 16 * all[0].space ? H0 : null;
  for (const sys of all) {
    const s = sys.space;
    let cutCol = null;
    if (sys !== all[0] && H != null && sys.headerLen >= H - 0.3 * s) {
      // header ink ends just before the shared prefix does; the music follows
      let lastHdr = Math.min(sys.cols.length - 1, sys.clef + H - 1);
      while (lastHdr > sys.clef && sys.cols[lastHdr].n < 2) lastHdr--;
      const own = firstInk(sys.cols, lastHdr + 1);
      if (own > lastHdr) cutCol = own - lastHdr > 2 ? Math.max(lastHdr + 2, own - Math.round(s * 1.1)) : lastHdr + 1;
    } else if (sys !== all[0] && rest.length === 1) {
      // only one other system: fall back to the first wide gap after the clef
      let k = sys.clef + Math.round(2.2 * s), blank = 0;
      for (; k < sys.cols.length; k++) {
        if (sys.cols[k].n < 2) { if (++blank >= Math.round(0.9 * s)) break; } else blank = 0;
      }
      const own = firstInk(sys.cols, k);
      if (own > 0) cutCol = Math.max(k - blank + 2, own - Math.round(s * 1.1));
    }
    sys.cutX = cutCol != null ? sys.cols[0].x + cutCol : null;
    // first note of the system: where the music (not the header) begins
    const hdrEnd = sys.cutX != null ? sys.cutX - sys.cols[0].x : sys.clef + Math.round(2.2 * s);
    sys.firstNoteX = sys.cols[0].x + Math.max(hdrEnd, firstInk(sys.cols, hdrEnd));
  }
  // First system also has a time signature; find the first note after it.
  {
    const sys = all[0], s = sys.space;
    const hdr = rest.find((r) => r.cutX != null);
    let from = sys.clef + (hdr ? hdr.cutX - hdr.cols[0].x - hdr.clef : Math.round(2.2 * s));
    // skip key/time signature: next gap of at least 0.8 space after some ink
    let k = firstInk(sys.cols, from), blank = 0;
    for (; k > 0 && k < sys.cols.length; k++) {
      if (sys.cols[k].n < 2) { if (++blank >= Math.round(0.8 * s)) break; } else blank = 0;
    }
    const own = k > 0 ? firstInk(sys.cols, k) : -1;
    sys.firstNoteX = sys.cols[0].x + (own > 0 ? own : sys.clef + Math.round(4 * s));
  }

  // ----- lay out the strip (in points) -----
  const toPt = (v) => v / scale;
  const above = Math.max(...all.map((sy) => sy.top - sy.y0));
  const below = Math.max(...all.map((sy) => sy.y1 - sy.top));
  const segments = [];
  const barlines = [];
  const BIN = 0.5; // points per profile bin
  const totalPt = all.reduce((a, sy, i) => a + toPt((i === all.length - 1 ? sy.x1 + sy.space * 1.2 : sy.x1 + 1) - (i === 0 ? Math.max(0, sy.x0 - sy.space * 0.6) : (sy.cutX ?? sy.x0))), 0);
  const inkFull = new Array(Math.ceil(totalPt / BIN) + 2).fill(0);
  const inkHead = new Array(inkFull.length).fill(0);
  const inkOuter = new Array(inkFull.length).fill(0);
  const inkStaff = new Array(inkFull.length).fill(0);
  let cursor = 0;
  all.forEach((sys, i) => {
    const last = i === all.length - 1;
    const sx0 = i === 0 ? Math.max(0, sys.x0 - sys.space * 0.6) : (sys.cutX ?? sys.x0);
    const sx1 = last ? sys.x1 + sys.space * 1.2 : sys.x1 + 1;
    const seg = {
      page: sys.page,
      sx: toPt(sx0), sy: toPt(sys.y0), sw: toPt(sx1 - sx0), sh: toPt(sys.y1 - sys.y0),
      dx: cursor, dy: toPt(above - (sys.top - sys.y0)),
      staffTop: toPt(sys.top), cut: sys.cutX != null,
    };
    segments.push(seg);
    const toStrip = (x) => cursor + toPt(x - sx0);
    if (i === 0) seg.startX = toStrip(sys.firstNoteX - sys.space * 0.8);
    for (const g of sys.bars) {
      const center = (g.xa + g.xb) / 2;
      // ignore lines inside the header (C-clef strokes, system brackets)
      if (center <= Math.max(sx0, sys.firstNoteX - sys.space * 0.5)) continue;
      barlines.push({ x: toStrip(center), system: i, end: g.xb >= sys.x1 - sys.space });
    }
    for (let x = Math.ceil(sx0); x < sx1; x++) {
      const b = Math.floor(toStrip(x) / BIN);
      if (b < 0 || b >= inkFull.length) continue;
      inkFull[b] = Math.max(inkFull[b], sys.inkFull[x] || 0);
      inkHead[b] = Math.max(inkHead[b], sys.headRun[x] || 0);
      inkOuter[b] = Math.max(inkOuter[b], sys.inkOuter[x] || 0);
      inkStaff[b] = Math.max(inkStaff[b], sys.staffRun[x] || 0);
    }
    cursor += seg.sw;
  });

  const staffSpace = toPt(median(all.map((sy) => sy.space)));
  return {
    version: 4,
    pages: pdf.numPages,
    systems: all.length,
    width: cursor,
    height: toPt(above + below),
    staffTop: toPt(above),
    staffHeight: staffSpace * 4,
    staffSpace,
    segments,
    startX: segments[0].startX,
    barlines: barlines.map((b) => b.x),
    tempoHint,
    headersTrimmed: segments.slice(1).every((s) => s.cut),
    ink: { bin: BIN, full: inkFull.map((v) => Math.round(v)), head: inkHead.map((v) => Math.round(v)), outer: inkOuter.map((v) => Math.round(v)), staff: inkStaff.map((v) => Math.round(v)) },
  };
}

// ---------- rendering the strip at a given resolution ----------

// Builds alpha-mask tiles (black ink, transparent paper) of the whole strip at
// `pxPerPt` resolution. Tiles are canvases at most TILE_W wide.
export async function buildStripTiles(pdf, layout, pxPerPt, onProgress = () => {}) {
  const H = Math.ceil(layout.height * pxPerPt);
  const W = Math.ceil(layout.width * pxPerPt);
  const tiles = [];
  for (let x = 0; x < W; x += TILE_W) {
    const c = document.createElement('canvas');
    c.width = Math.min(TILE_W, W - x);
    c.height = H;
    tiles.push({ x, canvas: c, ctx: c.getContext('2d', { willReadFrequently: true }) });
  }
  for (const t of tiles) { t.ctx.fillStyle = '#fff'; t.ctx.fillRect(0, 0, t.canvas.width, H); }

  const byPage = new Map();
  for (const s of layout.segments) {
    if (!byPage.has(s.page)) byPage.set(s.page, []);
    byPage.get(s.page).push(s);
  }
  let done = 0;
  for (const [pageNo, segs] of byPage) {
    onProgress(done / byPage.size, 'Rendering score');
    const { canvas } = await renderPage(pdf, pageNo, pxPerPt);
    for (const s of segs) {
      // integer pixel alignment keeps staff lines perfectly continuous
      const sx = Math.round(s.sx * pxPerPt), sw = Math.round(s.sw * pxPerPt);
      const sy = Math.round(s.sy * pxPerPt), sh = Math.round(s.sh * pxPerPt);
      const dx = Math.round(s.dx * pxPerPt);
      const dy = Math.round(layout.staffTop * pxPerPt) - (Math.round(s.staffTop * pxPerPt) - sy);
      for (const t of tiles) {
        const a = Math.max(dx, t.x), b = Math.min(dx + sw, t.x + t.canvas.width);
        if (b <= a) continue;
        t.ctx.drawImage(canvas, sx + (a - dx), sy, b - a, sh, a - t.x, dy, b - a, sh);
      }
      if (s.cut) {
        // where a later line of music joins on, wipe slivers of its bar number
        // or other marks left above/below the staff by the cut
        const sp = layout.staffSpace * pxPerPt;
        const top = Math.round(layout.staffTop * pxPerPt), bot = Math.round((layout.staffTop + layout.staffHeight) * pxPerPt);
        for (const t of tiles) {
          const a = Math.max(dx, t.x), b = Math.min(dx + Math.round(0.8 * sp), t.x + t.canvas.width);
          if (b <= a) continue;
          t.ctx.fillStyle = '#fff';
          t.ctx.fillRect(a - t.x, 0, b - a, Math.max(0, top - Math.round(0.35 * sp)));
          t.ctx.fillRect(a - t.x, bot + Math.round(0.35 * sp), b - a, H);
        }
      }
    }
    canvas.width = canvas.height = 0;
    done++;
  }
  // convert paper to transparency so any ink colour / background works
  for (const t of tiles) {
    const img = t.ctx.getImageData(0, 0, t.canvas.width, H);
    const d = img.data;
    for (let p = 0; p < d.length; p += 4) {
      const lum = (d[p] * 299 + d[p + 1] * 587 + d[p + 2] * 114) / 1000;
      d[p] = d[p + 1] = d[p + 2] = 0;
      d[p + 3] = 255 - lum;
    }
    t.ctx.putImageData(img, 0, 0);
  }
  onProgress(1, 'Score ready');
  return { tiles, width: W, height: H, pxPerPt, tinted: new Map() };
}

// Ink-coloured copy of the tiles, cached per colour.
export function tintedTiles(strip, color) {
  if (color === '#000000' || color === 'black') return strip.tiles;
  if (strip.tinted.has(color)) return strip.tinted.get(color);
  const out = strip.tiles.map((t) => {
    const c = document.createElement('canvas');
    c.width = t.canvas.width; c.height = t.canvas.height;
    const x = c.getContext('2d');
    x.drawImage(t.canvas, 0, 0);
    x.globalCompositeOperation = 'source-in';
    x.fillStyle = color;
    x.fillRect(0, 0, c.width, c.height);
    return { x: t.x, canvas: c };
  });
  strip.tinted.set(color, out);
  return out;
}

export async function firstPageThumb(pdf, width = 360) {
  const page = await pdf.getPage(1);
  const vp1 = page.getViewport({ scale: 1 });
  const { canvas } = await renderPage(pdf, 1, width / vp1.width);
  return canvas.toDataURL('image/jpeg', 0.85);
}

// Re-lays the strip according to a spacing warp (see spacing.js). Pieces with
// glyphs are copied pixel for pixel; only empty pieces are stretched, and every
// piece lands on whole pixels so no seams appear.
export function warpStrip(base, warp) {
  const k = base.pxPerPt, H = base.height;
  const plan = [];
  let cur = 0;
  for (const p of warp.pieces) {
    const sa = Math.round(p.xa * k), sb = Math.round(p.xb * k);
    const da = cur;
    const db = p.stretch ? Math.max(da, Math.round(p.yb * k)) : da + Math.max(0, sb - sa);
    if (sb > sa && db > da) plan.push({ sa, sb, da, db });
    cur = db;
  }
  const W = Math.max(1, cur);
  const tiles = [];
  for (let x = 0; x < W; x += TILE_W) {
    const c = document.createElement('canvas');
    c.width = Math.min(TILE_W, W - x); c.height = H;
    tiles.push({ x, canvas: c, ctx: c.getContext('2d') });
  }
  for (const { sa, sb, da, db } of plan) {
    const f = (db - da) / (sb - sa);
    for (const bt of base.tiles) {
      const a = Math.max(sa, bt.x), b = Math.min(sb, bt.x + bt.canvas.width);
      if (b <= a) continue;
      const ya = Math.round(da + (a - sa) * f), yb = Math.round(da + (b - sa) * f);
      if (yb <= ya) continue;
      for (const t of tiles) {
        const ia = Math.max(ya, t.x), ib = Math.min(yb, t.x + t.canvas.width);
        if (ib <= ia) continue;
        const s0 = a + ((ia - ya) / (yb - ya)) * (b - a), s1 = a + ((ib - ya) / (yb - ya)) * (b - a);
        t.ctx.drawImage(bt.canvas, s0 - bt.x, 0, s1 - s0, H, ia - t.x, 0, ib - ia, H);
      }
    }
  }
  return { tiles, width: W, height: H, pxPerPt: k, tinted: new Map() };
}

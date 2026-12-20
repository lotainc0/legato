// Even bar spacing.
//
// Printed scores give a whole-note bar far less room than a bar of eighth
// notes, so a scroll that stays in time has to keep changing speed. Here each
// bar is re-spaced so its width is proportional to how long it lasts: the
// empty space between notes is stretched or squeezed, and the notes
// themselves are never resized. The result scrolls at one constant speed and
// is still exactly in time.
//
// The re-spacing is a "warp": a list of pieces mapping original strip
// positions (points) to new ones. Glyph pieces are copied 1:1; only empty
// pieces change width.

const STRETCH_MAX_INK = 4; // tenths of a space: staff lines, ties and slurs only
const MIN_GAP = 0.35; // spaces: squeezed gaps never get narrower than this

export function identityWarp(layout) {
  return makeWarp([{ xa: 0, xb: layout.width, ya: 0, yb: layout.width, stretch: false }]);
}

function makeWarp(pieces) {
  const width = pieces.length ? pieces[pieces.length - 1].yb : 0;
  const fwd = (x) => {
    if (x <= pieces[0].xa) return x - pieces[0].xa + pieces[0].ya;
    const last = pieces[pieces.length - 1];
    if (x >= last.xb) return x - last.xb + last.yb;
    let lo = 0, hi = pieces.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (pieces[mid].xb < x) lo = mid + 1; else hi = mid; }
    const p = pieces[lo];
    return p.xb === p.xa ? p.ya : p.ya + ((x - p.xa) / (p.xb - p.xa)) * (p.yb - p.ya);
  };
  const inv = (y) => {
    if (y <= pieces[0].ya) return y - pieces[0].ya + pieces[0].xa;
    const last = pieces[pieces.length - 1];
    if (y >= last.yb) return y - last.yb + last.xb;
    let lo = 0, hi = pieces.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (pieces[mid].yb < y) lo = mid + 1; else hi = mid; }
    const p = pieces[lo];
    return p.yb === p.ya ? p.xa : p.xa + ((y - p.ya) / (p.yb - p.ya)) * (p.xb - p.xa);
  };
  return { pieces, width, fwd, inv };
}

// measures: [{ x0, x1, seconds }] in original strip points
export function evenWarp(layout, measures) {
  const ink = layout.ink;
  if (!ink || !measures.length) return identityWarp(layout);
  const bin = ink.bin, sp = layout.staffSpace;
  // Stretchable: nothing but staff lines, ties or slurs in the column, and no
  // text nearby (so words like "Swing" are never letter-spaced).
  const textNear = new Uint8Array(ink.full.length);
  const reach = Math.ceil((0.6 * sp) / bin);
  (ink.outer || []).forEach((v, b) => {
    if (v > 3) for (let k = Math.max(0, b - reach); k <= Math.min(textNear.length - 1, b + reach); k++) textNear[k] = 1;
  });
  // 0 = ink, 1 = clean gap, 2 = gap next to text
  const state = (b) => ((ink.full[b] ?? 0) <= STRETCH_MAX_INK ? (textNear[b] ? 2 : 1) : 0);

  const bars = measures.map((m) => {
    const runs = [];
    let x = m.x0;
    while (x < m.x1) {
      const b = Math.floor(x / bin);
      const st = state(b);
      let nx = Math.min(m.x1, (b + 1) * bin);
      while (nx < m.x1 && state(Math.floor(nx / bin)) === st) nx = Math.min(m.x1, nx + bin);
      const r = runs[runs.length - 1];
      if (r && r.st === st) r.xb = nx; else runs.push({ xa: x, xb: nx, st });
      x = nx;
    }
    for (const r of runs) r.gap = r.st > 0;
    const minW = runs.reduce((a, r) => a + (r.gap ? Math.min(r.xb - r.xa, MIN_GAP * sp) : r.xb - r.xa), 0);
    return { ...m, runs, minW };
  });

  // One speed (points per second) for the whole piece: the typical bar's, but
  // never slower than the densest bar needs, so every bar can be fitted exactly.
  const rates = bars.map((m) => ({ r: (m.x1 - m.x0) / m.seconds, w: m.seconds })).sort((a, b) => a.r - b.r);
  const totalW = rates.reduce((a, b) => a + b.w, 0);
  let acc = 0, rate = rates[rates.length - 1].r;
  for (const r of rates) { acc += r.w; if (acc >= totalW * 0.6) { rate = r.r; break; } }
  rate = Math.max(rate, ...bars.map((m) => m.minW / m.seconds));

  // Which gaps a bar may use, in order of preference: gaps away from text,
  // then wide gaps (word spaces), then any gap. The first set that can reach
  // the bar's target width is used.
  const sets = [
    (r) => r.st === 1,
    (r) => r.st === 1 || (r.st === 2 && r.xb - r.xa >= MIN_GAP * sp),
    (r) => r.gap,
  ];
  const len = (r) => r.xb - r.xa;
  const room = (r) => Math.max(0, len(r) - MIN_GAP * sp);

  const pieces = [];
  let y = 0;
  const push = (xa, xb, wNew, stretch) => {
    if (xb <= xa && wNew <= 0) return;
    pieces.push({ xa, xb, ya: y, yb: y + wNew, stretch });
    y += wNew;
  };
  push(0, measures[0].x0, measures[0].x0, false);

  for (const m of bars) {
    const runs = m.runs;
    const delta = rate * m.seconds - (m.x1 - m.x0);
    let use = null;
    for (const pick of sets) {
      const chosen = runs.filter(pick);
      if (!chosen.length) continue;
      const cap = delta >= 0 ? Infinity : chosen.reduce((a, r) => a + room(r), 0);
      use = pick;
      if (cap >= -delta) break;
    }
    if (!use || Math.abs(delta) < 1e-6) { for (const r of runs) push(r.xa, r.xb, len(r), false); continue; }
    const chosen = runs.filter(use);
    if (delta > 0) {
      // widen the chosen gaps by the same factor: spacing grows evenly
      const total = chosen.reduce((a, r) => a + len(r), 0);
      const f = 1 + delta / total;
      for (const r of runs) push(r.xa, r.xb, use(r) ? len(r) * f : len(r), use(r));
    } else {
      const cap = chosen.reduce((a, r) => a + room(r), 0);
      const f = cap > 0 ? Math.min(1, -delta / cap) : 0;
      for (const r of runs) push(r.xa, r.xb, use(r) ? len(r) - f * room(r) : len(r), use(r));
    }
  }
  const lastX = measures[measures.length - 1].x1;
  push(lastX, layout.width, layout.width - lastX, false);
  return makeWarp(pieces);
}

// ---------- notes (for the current-note highlight) ----------

// Onsets of notes and rests along the original strip: places where a tall
// blob of ink (a notehead or rest) begins. Returns [{ x, w }] in points.
export function findNotes(layout) {
  const ink = layout.ink;
  if (!ink) return [];
  const bin = ink.bin, sp = layout.staffSpace;
  const TALL = 6; // tenths: taller than a beam, tie or slur
  const minW = Math.max(1, Math.round((0.2 * sp) / bin));
  const notes = [];
  let i = 0;
  const n = ink.head.length;
  while (i < n) {
    if (ink.head[i] < TALL) { i++; continue; }
    let j = i;
    while (j < n && ink.head[j] >= TALL) j++;
    if (j - i >= minW) notes.push({ x: i * bin, w: (j - i) * bin });
    i = j;
  }
  // Whole and half rests (and multi-bar rests) are flat blocks in the staff,
  // about half a space tall. Beams are just as thick, but a beam always runs
  // into the stems at its ends, while a rest has clear space on both sides.
  const st = ink.staff;
  if (st) {
    const flank = Math.max(1, Math.round((0.3 * sp) / bin));
    const isBlock = (b) => st[b] >= 4 && st[b] <= 9;
    let b = 0;
    while (b < st.length) {
      if (!isBlock(b)) { b++; continue; }
      let e = b;
      while (e < st.length && isBlock(e)) e++;
      const w = (e - b) * bin;
      let clear = true;
      // a beam ends in stems (tall ink); a rest has none right beside it
      for (let k = 1; k <= flank && clear; k++) {
        if ((st[b - k] ?? 0) >= 12 || (st[e - 1 + k] ?? 0) >= 12) clear = false;
      }
      if (clear && w >= 0.7 * sp && w <= 6 * sp) notes.push({ x: b * bin, w, rest: true });
      b = e;
    }
    notes.sort((p, q) => p.x - q.x);
  }

  // a hollow note shows up as its two sides; a chord or a note with an
  // accidental as several pieces: fold anything closer than ~1.4 spaces
  const merged = [];
  for (const nt of notes) {
    const prev = merged[merged.length - 1];
    if (prev && nt.x - prev.x < 1.4 * sp) { prev.w = Math.max(prev.w, nt.x + nt.w - prev.x); prev.rest = prev.rest || nt.rest; }
    else merged.push({ ...nt });
  }
  return merged;
}

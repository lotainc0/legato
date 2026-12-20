// Everything the preview and the export need to know about where the score is
// at each moment: the spacing warp, the timeline in warped coordinates and the
// positions of the notes for the highlight. One place, so both always agree.

import { buildTimeline } from './timeline.js';
import { evenWarp, identityWarp, findNotes } from './spacing.js';

export function planScroll(layout, timing, { warp: keepWarp } = {}) {
  const base = buildTimeline(layout, timing);
  let warp = keepWarp;
  if (!warp) {
    warp = timing.spacing === 'printed' || !base.measures.length
      ? identityWarp(layout)
      : evenWarp(layout, base.measures.map((m) => ({ x0: m.x0, x1: m.x1, seconds: m.t1 - m.t0 })));
  }
  const layoutW = { ...layout, width: warp.width, startX: warp.fwd(layout.startX) };
  const timingW = { ...timing, startX: warp.fwd(timing.startX ?? layout.startX), barlines: timing.barlines.map(warp.fwd) };
  const timeline = buildTimeline(layoutW, timingW);

  // notes, minus barlines that look like notes to the detector
  const sp = layout.staffSpace;
  const start = timing.startX ?? layout.startX;
  // printed barlines, plus the final one (the end of the last bar). The start
  // of a new system is a bar edge but has no barline drawn there.
  const lastBar = base.measures[base.measures.length - 1];
  const bars = [...(timing.barlines || []), ...(lastBar ? [lastBar.x1] : [])];
  const found = findNotes(layout)
    // A barline is tall ink too. Trim it off anything that touches one (a
    // note printed right after a barline merges with it), then drop what is
    // left if it is only the barline.
    .map((n) => {
      if (n.rest) return n;
      let x0 = n.x, x1 = n.x + n.w;
      for (const b of bars) {
        if (b < x0 - 0.1 * sp || b > x1 + 0.1 * sp) continue;
        if (b - x0 < x1 - b) x0 = Math.max(x0, b + 0.25 * sp); else x1 = Math.min(x1, b - 0.25 * sp);
      }
      return { ...n, x: x0, w: x1 - x0 };
    })
    .filter((n) => n.w >= 0.5 * sp)
    .filter((n) => n.x > start - 0.5 * sp);
  // The first note or rest of a bar is always on beat 1, so it lights up as
  // the playhead crosses the barline, not when it reaches the notehead
  // (which sits a little after it). This also covers whole-bar rests, which
  // are printed in the middle of the bar.
  for (const m of base.measures) {
    const first = found.find((n) => n.x >= m.x0 && n.x < m.x1);
    if (first) first.from = m.x0 + 0.1 * sp;
  }
  // x: where the playhead triggers it; gx..gx1: the glyph to colour
  const notes = found
    .map((n) => ({ x: warp.fwd(n.from ?? n.x), gx: warp.fwd(n.x), gx1: warp.fwd(n.x + n.w), rest: !!n.rest }))
    .sort((a, b) => a.x - b.x);
  return { warp, layoutW, timeline, notes };
}

// The note the playhead is on, if any.
export function currentNote(notes, x, sp) {
  let lo = 0, hi = notes.length - 1, idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (notes[mid].x - 0.25 * sp <= x) { idx = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return idx >= 0 ? notes[idx] : null;
}

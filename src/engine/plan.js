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
  const bars = timing.barlines;
  const notes = findNotes(layout)
    .filter((n) => !(n.w < 0.6 * sp && bars.some((b) => b >= n.x - 0.3 * sp && b <= n.x + n.w + 0.3 * sp)))
    .filter((n) => n.x > (timing.startX ?? layout.startX) - 0.5 * sp)
    .map((n) => ({ x: warp.fwd(n.x), x1: warp.fwd(n.x + n.w) }));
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

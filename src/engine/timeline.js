// Turns barline positions + tempo into a position-over-time curve.
//
// Every barline is pinned to the exact moment its downbeat happens, so a
// wide measure scrolls faster than a narrow one and the music stays in time
// with the player. Between barlines a monotone cubic spline keeps the speed
// changing smoothly (no jolt at each barline).

export const NOTE_VALUES = [
  { id: 'eighth', label: 'Eighth', quarters: 0.5 },
  { id: 'quarter', label: 'Quarter', quarters: 1 },
  { id: 'dotted-quarter', label: 'Dotted quarter', quarters: 1.5 },
  { id: 'half', label: 'Half', quarters: 2 },
  { id: 'dotted-half', label: 'Dotted half', quarters: 3 },
  { id: 'whole', label: 'Whole', quarters: 4 },
];
export const quartersOf = (id) => (NOTE_VALUES.find((n) => n.id === id) || NOTE_VALUES[1]).quarters;

export function defaultTiming(layout) {
  return {
    mode: 'measures', // 'measures' (in time with the music) | 'steady' (constant speed)
    spacing: 'even', // 'even': every bar re-spaced to its length in time | 'printed': as on the page
    bpm: layout.tempoHint && layout.tempoHint >= 30 && layout.tempoHint <= 320 ? layout.tempoHint : 100,
    unit: 'quarter',
    num: 4,
    den: 4,
    leadIn: 2,
    tail: 2,
    startX: layout.startX,
    barlines: [...layout.barlines],
    overrides: {}, // measure index -> { beats?, bpm?, unit? }
  };
}

function measureSeconds(beats, den, bpm, unit) {
  const quarters = beats * (4 / den);
  return (quarters / quartersOf(unit)) * (60 / bpm);
}

export function buildTimeline(layout, timing) {
  const startX = timing.startX ?? layout.startX;
  const bars = [...timing.barlines].filter((b) => b > startX + 0.5).sort((a, b) => a - b);
  if (!bars.length) bars.push(layout.width);
  const X = [startX, ...bars];
  const T = [Math.max(0, timing.leadIn)];
  const measures = [];
  let bpm = timing.bpm, unit = timing.unit;
  for (let i = 0; i < X.length - 1; i++) {
    const ov = timing.overrides?.[i] || {};
    if (ov.bpm) bpm = ov.bpm;
    if (ov.unit) unit = ov.unit;
    const beats = ov.beats ?? timing.num;
    const d = measureSeconds(beats, timing.den, bpm, unit);
    measures.push({ index: i, x0: X[i], x1: X[i + 1], t0: T[i], t1: T[i] + d, beats, bpm, unit });
    T.push(T[i] + d);
  }

  let px = X, pt = T;
  if (timing.mode === 'steady') { px = [X[0], X[X.length - 1]]; pt = [T[0], T[T.length - 1]]; }

  // Fritsch–Carlson monotone cubic tangents
  const n = px.length;
  const d = [];
  for (let i = 0; i < n - 1; i++) d.push((px[i + 1] - px[i]) / (pt[i + 1] - pt[i]));
  const mt = new Array(n);
  mt[0] = d[0]; mt[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) mt[i] = 0;
    else {
      const w1 = 2 * (pt[i + 1] - pt[i]) + (pt[i] - pt[i - 1]);
      const w2 = (pt[i + 1] - pt[i]) + 2 * (pt[i] - pt[i - 1]);
      mt[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]); // weighted harmonic mean
    }
  }

  const tStart = pt[0], tEnd = pt[n - 1];
  const musicEnd = T[T.length - 1];
  const duration = musicEnd + Math.max(0, timing.tail);

  function xAt(t) {
    if (t <= tStart) return px[0] - mt[0] * (tStart - t);
    if (t >= tEnd) return px[n - 1] + mt[n - 1] * (t - tEnd);
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (pt[mid] <= t) lo = mid; else hi = mid; }
    const h = pt[hi] - pt[lo];
    const s = (t - pt[lo]) / h;
    const s2 = s * s, s3 = s2 * s;
    return (2 * s3 - 3 * s2 + 1) * px[lo] + (s3 - 2 * s2 + s) * h * mt[lo]
      + (-2 * s3 + 3 * s2) * px[hi] + (s3 - s2) * h * mt[hi];
  }
  function tAt(x) {
    let lo = -60, hi = duration + 60;
    for (let k = 0; k < 60; k++) { const mid = (lo + hi) / 2; if (xAt(mid) < x) lo = mid; else hi = mid; }
    return (lo + hi) / 2;
  }
  function measureAt(t) {
    for (const m of measures) if (t < m.t1) return t >= m.t0 ? m : null;
    return null;
  }
  return { measures, xAt, tAt, measureAt, duration, musicStart: T[0], musicEnd };
}

// Scale every tempo so the music (first downbeat to last barline) lasts `seconds`.
export function fitTimingToLength(layout, timing, seconds) {
  const cur = buildTimeline(layout, timing);
  const len = cur.musicEnd - cur.musicStart;
  if (!(seconds > 0) || !(len > 0)) return timing;
  const f = len / seconds;
  const overrides = {};
  for (const [k, v] of Object.entries(timing.overrides || {})) overrides[k] = v.bpm ? { ...v, bpm: round2(v.bpm * f) } : v;
  return { ...timing, bpm: round2(timing.bpm * f), overrides };
}
const round2 = (v) => Math.round(v * 100) / 100;

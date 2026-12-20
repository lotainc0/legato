import { openPdf, analyzeScore, buildStripTiles, warpStrip } from './engine/score.js';
import { defaultTiming } from './engine/timeline.js';
import { planScroll } from './engine/plan.js';
import { defaultLook, outputSize, drawFrame, scoreScale } from './engine/render.js';
import { exportVideo } from './engine/export.js';
const q = new URLSearchParams(location.search);
// set with LEGATO_SELFTEST_PDF and LEGATO_SELFTEST_OUT (see package.json)
const OUT = q.get('out');
const PDF = q.get('pdf');

function speedStats(tl) {
  const v = [];
  for (let t = tl.musicStart + 0.05; t < tl.musicEnd - 0.05; t += 1 / 60) v.push((tl.xAt(t + 1 / 60) - tl.xAt(t)) * 60);
  v.sort((a, b) => a - b);
  const p = (f) => v[Math.floor(f * (v.length - 1))];
  return `speed pt/s min ${p(0).toFixed(1)} p5 ${p(0.05).toFixed(1)} median ${p(0.5).toFixed(1)} p95 ${p(0.95).toFixed(1)} max ${p(1).toFixed(1)} (max/min ${(p(1) / p(0)).toFixed(2)}, p95/p5 ${(p(0.95) / p(0.05)).toFixed(2)})`;
}

export async function run() {
  const log = [];
  try {
    const pdf = await openPdf(await legato.selftest.readFile(PDF));
    const L = await analyzeScore(pdf);
    const timing = { ...defaultTiming(L), unit: 'half', leadIn: 1.5 };
    const printed = planScroll(L, { ...timing, spacing: 'printed' });
    const even = planScroll(L, timing);
    log.push(`bars ${L.barlines.length} measures ${even.timeline.measures.length} duration ${even.timeline.duration.toFixed(2)} musicEnd ${even.timeline.musicEnd.toFixed(2)} (printed musicEnd ${printed.timeline.musicEnd.toFixed(2)})`);
    log.push('PRINTED ' + speedStats(printed.timeline));
    log.push('EVEN    ' + speedStats(even.timeline));
    log.push(`width printed ${L.width.toFixed(0)}pt even ${even.warp.width.toFixed(0)}pt notes ${even.notes.length}`);
    // sync check: every barline still lands on its downbeat
    let maxErr = 0;
    for (const m of even.timeline.measures) maxErr = Math.max(maxErr, Math.abs(even.timeline.xAt(m.t0) - m.x0));
    log.push('max barline position error at its downbeat (pt): ' + maxErr.toFixed(4));
    let prev = -Infinity, bad = 0; for (let t = 0; t < even.timeline.duration; t += 1 / 120) { const x = even.timeline.xAt(t); if (x < prev) bad++; prev = x; }
    log.push('nonmonotonic steps: ' + bad);
    if (q.get('frames')) {
      // frames with the playhead 40% into chosen bars (1-based), stacked
      const bars = q.get('frames').split(',');
      const W = 1080, H = 1920, look = defaultLook();
      const st = warpStrip(await buildStripTiles(pdf, L, scoreScale(L, look, W, H)), even.warp);
      const one = document.createElement('canvas'); one.width = W; one.height = H;
      const sheet = document.createElement('canvas'); sheet.width = 540; sheet.height = bars.length * 170;
      const sx = sheet.getContext('2d');
      bars.forEach((b, i) => {
        const [bn, fr] = b.split(':');
        const m = even.timeline.measures[Number(bn) - 1];
        const t = m.t0 + Number(fr ?? 0.4) * (m.t1 - m.t0);
        drawFrame(one.getContext('2d'), W, H, t, { layout: even.layoutW, strip: st, timeline: even.timeline, look, notes: even.notes });
        sx.drawImage(one, 0, 640, W, 340, 0, i * 170, 540, 170);
        sx.fillStyle = 'red'; sx.font = '20px sans-serif'; sx.fillText('bar ' + b, 6, i * 170 + 22);
      });
      const blob = await new Promise((res) => sheet.toBlob(res, 'image/png'));
      await legato.selftest.writeFile(OUT + '/frames.png', await blob.arrayBuffer());
    } else if (q.get('strip')) {
      const st = warpStrip(await buildStripTiles(pdf, L, 2), even.warp);
      const c = document.createElement('canvas'); c.width = 3000; c.height = Math.ceil(st.width / 3000) * (st.height + 16);
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
      for (let r = 0; r * 3000 < st.width; r++) {
        for (const t of st.tiles) x.drawImage(t.canvas, t.x - r * 3000, r * (st.height + 16));
        x.fillStyle = 'rgba(220,0,0,.6)';
        for (const n of even.notes) { const nx = n.x * 2 - r * 3000; if (nx >= 0 && nx < 3000) x.fillRect(nx, r * (st.height + 16) + st.height + 2, Math.max(2, (n.x1 - n.x) * 2), 6); }
      }
      const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
      await legato.selftest.writeFile(OUT + '/strip-even.png', await blob.arrayBuffer());
    } else {
      const look = { ...defaultLook(), showTitle: true, title: 'Caravan', subtitle: 'for alto sax' };
      const fmt = q.get('fmt') || 'reel';
      const { w, h } = outputSize(fmt, '1080');
      const chunks = []; let size = 0;
      const sink = { write: async (pos, d) => { chunks.push([pos, d]); size = Math.max(size, pos + d.length); } };
      const t0 = performance.now();
      const r = await exportVideo({ sink, pdf, layout: L, plan: even, look, width: w, height: h, fps: 60, audio: null });
      log.push(`export ${w}x${h} codec ${r.codec} bytes ${size} in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
      const file = new Uint8Array(size); for (const [p, d] of chunks) file.set(d, p);
      await legato.selftest.writeFile(OUT + '/test-even.mp4', file.buffer);
    }
    log.push('ok');
  } catch (e) { log.push('ERROR ' + (e.stack || e)); }
  await legato.selftest.writeFile(OUT + '/selftest.log', log.join('\n'));
  await legato.selftest.done(0);
}

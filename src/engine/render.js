// Draws one video frame. The same function drives the live preview and the
// export, so what you see is exactly what you get.

import { tintedTiles } from './score.js';
import { currentNote } from './plan.js';

export const THEMES = {
  studio: { label: 'Studio', bg: '#141416', ink: '#16130f', ribbon: '#fbf9f4', accent: '#d9963a' },
  paper: { label: 'Paper', bg: '#fbf9f4', ink: '#16130f', ribbon: null, accent: '#c27a22' },
  night: { label: 'Night', bg: '#111214', ink: '#ece6da', ribbon: null, accent: '#e3a54a' },
  green: { label: 'Green', bg: '#00b140', ink: '#111111', ribbon: '#ffffff', accent: '#d9963a' },
};

export const FORMATS = {
  reel: { label: 'Reel', hint: '9:16', w: 1080, h: 1920 },
  youtube: { label: 'YouTube', hint: '16:9', w: 1920, h: 1080 },
  square: { label: 'Square', hint: '1:1', w: 1080, h: 1080 },
  portrait: { label: 'Feed', hint: '4:5', w: 1080, h: 1350 },
};

export function defaultLook() {
  return {
    theme: 'studio',
    size: 1, // relative score size
    position: 0.42, // vertical centre of the score, 0 = top, 1 = bottom
    playhead: true,
    playheadPos: 0.3, // where "now" sits across the frame
    dimPlayed: false,
    fade: true,
    showTitle: false,
    title: '',
    subtitle: '',
    highlight: true, // colour the note under the playhead
    highlightColor: 'gold', // 'gold' = the theme's gold, or any #rrggbb
  };
}

// pinned colours for the current-note highlight
export const HIGHLIGHT_PRESETS = [
  { id: 'gold', label: 'Gold' },
  { id: '#e8603c', label: 'Coral' },
  { id: '#e0457b', label: 'Rose' },
  { id: '#8b5cf6', label: 'Violet' },
  { id: '#2f80ed', label: 'Blue' },
  { id: '#14a37f', label: 'Green' },
];
export const highlightHex = (look) => {
  const theme = THEMES[look.theme] || THEMES.studio;
  return !look.highlightColor || look.highlightColor === 'gold' ? theme.accent : look.highlightColor;
};

export function outputSize(format, quality) {
  const f = FORMATS[format] || FORMATS.reel;
  const k = quality === '4k' ? 2 : quality === '720' ? 2 / 3 : 1;
  const even = (v) => Math.round((v * k) / 2) * 2;
  return { w: even(f.w), h: even(f.h) };
}

// pixels per PDF point for a frame of size W x H
export function scoreScale(layout, look, W, H) {
  const staffPx = look.size * 0.085 * Math.min(W, H);
  return staffPx / layout.staffHeight;
}

export function frameGeometry(layout, look, W, H) {
  const k = scoreScale(layout, look, W, H);
  const bandH = layout.height * k;
  const staffPx = layout.staffHeight * k;
  const pad = staffPx * 0.55;
  const cy = look.position * H;
  const bandY = Math.max(pad, Math.min(H - bandH - pad, cy - bandH / 2));
  return { k, bandH, bandY, pad, staffPx, P: look.playheadPos * W };
}

function hexA(hex, a) {
  const v = parseInt(hex.slice(1), 16);
  return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${a})`;
}

export function drawFrame(ctx, W, H, t, scene) {
  const { layout, strip, timeline, look } = scene;
  const theme = THEMES[look.theme] || THEMES.studio;
  const g = frameGeometry(layout, look, W, H);
  const scale = g.k / strip.pxPerPt;

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = theme.bg;
  ctx.fillRect(0, 0, W, H);

  const surface = theme.ribbon || theme.bg;
  const r0 = g.bandY - g.pad, r1 = g.bandY + g.bandH + g.pad;
  if (theme.ribbon) {
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.35)';
    ctx.shadowBlur = g.staffPx * 0.6;
    ctx.shadowOffsetY = g.staffPx * 0.12;
    ctx.fillStyle = theme.ribbon;
    ctx.fillRect(-20, r0, W + 40, r1 - r0);
    ctx.restore();
  }

  // the score
  const x = timeline.xAt(t);
  const offset = g.P - x * g.k;
  const tiles = tintedTiles(strip, theme.ink);
  // Tiles are first laid side by side at whole-pixel positions on one canvas,
  // then that canvas is placed at the exact sub-pixel offset. Drawing tiles
  // directly at fractional offsets would leave a hairline seam between them.
  const srcW = Math.ceil(W / scale) + 3;
  const s0 = Math.floor(-offset / scale) - 1;
  if (!strip.view || strip.view.width < srcW || strip.view.height !== strip.height) {
    strip.view = document.createElement('canvas');
    strip.view.width = srcW; strip.view.height = strip.height;
  }
  const view = strip.view, vctx = view.getContext('2d');
  vctx.clearRect(0, 0, view.width, view.height);
  for (const tile of tiles) {
    if (tile.x + tile.canvas.width < s0 || tile.x > s0 + srcW) continue;
    vctx.drawImage(tile.canvas, tile.x - s0, 0);
  }
  const drawTiles = (alpha) => {
    ctx.globalAlpha = alpha;
    ctx.drawImage(view, 0, 0, srcW, strip.height, offset + s0 * scale, g.bandY, srcW * scale, strip.height * scale);
    ctx.globalAlpha = 1;
  };
  // the note under the playhead, between the first downbeat and the end
  const sp = layout.staffSpace;
  const note = look.highlight && scene.notes?.length && t >= timeline.musicStart - 0.05 && t <= timeline.musicEnd + 0.05
    ? currentNote(scene.notes, x, sp) : null;
  const hl = highlightHex(look);
  let win = null;
  if (note) {
    const xa = note.gx - 0.3 * sp, xb = note.gx1 + 0.3 * sp;
    win = { xa, xb, da: offset + xa * g.k, dw: (xb - xa) * g.k };
    // a soft glow behind the note
    const top = g.bandY + (layout.staffTop - 1.2 * sp) * g.k, hgt = (layout.staffHeight + 2.4 * sp) * g.k;
    const rr = Math.min(win.dw / 2, sp * g.k * 0.9);
    ctx.save();
    ctx.fillStyle = hexA(hl, theme.ribbon || look.theme === 'paper' ? 0.13 : 0.2);
    ctx.beginPath(); ctx.roundRect(win.da, top, win.dw, hgt, rr); ctx.fill();
    ctx.restore();
  }

  if (look.dimPlayed) {
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, g.P, H); ctx.clip(); drawTiles(0.32); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.rect(g.P, 0, W - g.P, H); ctx.clip(); drawTiles(1); ctx.restore();
  } else drawTiles(1);

  // recolour the note itself (the staff lines through it keep their colour)
  if (win) {
    const k = strip.pxPerPt;
    const sa = Math.max(0, Math.floor(win.xa * k) - s0), sb = Math.min(srcW, Math.ceil(win.xb * k) - s0);
    if (sb > sa) {
      if (!strip.hl || strip.hl.width < sb - sa || strip.hl.height !== strip.height) {
        strip.hl = document.createElement('canvas');
        strip.hl.width = Math.max(sb - sa, 64); strip.hl.height = strip.height;
      }
      const hc = strip.hl.getContext('2d', { willReadFrequently: true });
      hc.globalCompositeOperation = 'source-over';
      hc.clearRect(0, 0, strip.hl.width, strip.hl.height);
      hc.drawImage(view, sa, 0, sb - sa, strip.height, 0, 0, sb - sa, strip.height);
      tintAttached(hc, sb - sa, strip.height, layout, k, hl);
      const dx = offset + (s0 + sa) * scale, dw = (sb - sa) * scale;
      ctx.save();
      ctx.beginPath();
      const lineY = (i) => g.bandY + (layout.staffTop + i * sp) * g.k;
      const half = Math.max(0.6, 0.09 * sp * g.k);
      let yPrev = g.bandY;
      for (let i = 0; i < 5; i++) { ctx.rect(dx, yPrev, dw, lineY(i) - half - yPrev); yPrev = lineY(i) + half; }
      ctx.rect(dx, yPrev, dw, g.bandY + g.bandH - yPrev);
      ctx.clip();
      ctx.drawImage(strip.hl, 0, 0, sb - sa, strip.height, dx, g.bandY, dw, strip.height * scale);
      ctx.restore();
    }
  }

  // soft edges so notes glide in and out instead of being cut
  if (look.fade) {
    const fw = W * 0.07;
    let gr = ctx.createLinearGradient(0, 0, fw, 0);
    gr.addColorStop(0, hexA(surface, 1)); gr.addColorStop(1, hexA(surface, 0));
    ctx.fillStyle = gr; ctx.fillRect(0, r0, fw, r1 - r0);
    gr = ctx.createLinearGradient(W - fw, 0, W, 0);
    gr.addColorStop(0, hexA(surface, 0)); gr.addColorStop(1, hexA(surface, 1));
    ctx.fillStyle = gr; ctx.fillRect(W - fw, r0, fw, r1 - r0);
  }

  if (look.playhead) {
    const lw = Math.max(2, g.staffPx * 0.04);
    const y0 = g.bandY - g.pad * 0.55, y1 = g.bandY + g.bandH + g.pad * 0.55;
    const glow = ctx.createLinearGradient(g.P - g.staffPx * 0.5, 0, g.P + g.staffPx * 0.5, 0);
    glow.addColorStop(0, hexA(theme.accent, 0));
    glow.addColorStop(0.5, hexA(theme.accent, 0.16));
    glow.addColorStop(1, hexA(theme.accent, 0));
    ctx.fillStyle = glow;
    ctx.fillRect(g.P - g.staffPx * 0.5, y0, g.staffPx, y1 - y0);
    ctx.strokeStyle = hexA(theme.accent, 0.95);
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(g.P, y0); ctx.lineTo(g.P, y1); ctx.stroke();
  }

  if (look.showTitle && (look.title || look.subtitle)) {
    const base = Math.min(W, H);
    const tSize = base * 0.052, sSize = base * 0.026;
    const blockH = tSize * 1.1 + (look.subtitle ? sSize * 1.6 : 0);
    const room = r0 - W * 0.06;
    const above = room > blockH + base * 0.04;
    let y = above ? r0 - base * 0.045 - blockH : r1 + base * 0.05;
    const textColor = theme.ribbon && theme.bg === '#00b140' ? '#ffffff' : (look.theme === 'paper' ? theme.ink : '#f3eee4');
    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    if (look.title) { ctx.font = `${tSize}px "Instrument Serif", Georgia, serif`; ctx.fillText(look.title, W / 2, y); y += tSize * 1.1 + sSize * 0.6; }
    if (look.subtitle) { ctx.globalAlpha = 0.72; ctx.font = `500 ${sSize}px "Instrument Sans", system-ui, sans-serif`; ctx.fillText(look.subtitle, W / 2, y); ctx.globalAlpha = 1; }
  }

  // fade in from / out to the background
  if (look.fade && scene.fadeInOut !== false) {
    const fin = Math.min(1, t / 0.35), fout = Math.min(1, (timeline.duration - t) / 0.6);
    const a = 1 - Math.max(0, Math.min(fin, fout));
    if (a > 0.001) { ctx.fillStyle = hexA(theme.bg, a); ctx.fillRect(0, 0, W, H); }
  }
  ctx.restore();
}

// Colours only the ink that belongs to the note: everything inside the staff
// in the window, plus whatever is joined to it (stems, flags, ledger notes on
// a stem). Text above or below, like a tempo mark, is not joined and stays as
// it is. Staff lines are skipped so they don't join everything together.
function tintAttached(hc, w, h, layout, k, color) {
  const img = hc.getImageData(0, 0, w, h);
  const d = img.data;
  const sp = layout.staffSpace * k;
  const top = layout.staffTop * k, bot = (layout.staffTop + layout.staffHeight) * k;
  const isLine = new Uint8Array(h);
  for (let i = 0; i < 5; i++) {
    const y = top + i * sp;
    for (let r = Math.floor(y - 0.12 * sp); r <= Math.ceil(y + 0.12 * sp); r++) if (r >= 0 && r < h) isLine[r] = 1;
  }
  const ink = (i) => d[i * 4 + 3] > 60;
  const seen = new Uint8Array(w * h);
  const stack = [];
  const ya = Math.max(0, Math.floor(top - 0.6 * sp)), yb = Math.min(h - 1, Math.ceil(bot + 0.6 * sp));
  for (let y = ya; y <= yb; y++) {
    if (isLine[y]) continue;
    for (let x = 0; x < w; x++) { const i = y * w + x; if (ink(i)) { seen[i] = 1; stack.push(i); } }
  }
  while (stack.length) {
    const i = stack.pop();
    const x = i % w, y = (i - x) / w;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      let nx = x + dx, ny = y + dy;
      // step across staff-line rows vertically, never along them
      while (dy && ny >= 0 && ny < h && isLine[ny]) ny += dy;
      if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
      if (dx && isLine[ny]) continue;
      const j = ny * w + nx;
      if (!seen[j] && ink(j)) { seen[j] = 1; stack.push(j); }
    }
  }
  const v = parseInt(color.slice(1), 16);
  const r = (v >> 16) & 255, g = (v >> 8) & 255, b = v & 255;
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    if (seen[i]) { d[p] = r; d[p + 1] = g; d[p + 2] = b; } else d[p + 3] = 0;
  }
  hc.putImageData(img, 0, 0);
}

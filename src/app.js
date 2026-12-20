import { openPdf, closePdf, analyzeScore, buildStripTiles, warpStrip, firstPageThumb, tintedTiles } from './engine/score.js';
import { planScroll } from './engine/plan.js';
import { buildTimeline, defaultTiming, NOTE_VALUES, fitTimingToLength } from './engine/timeline.js';
import { drawFrame, defaultLook, THEMES, FORMATS, HIGHLIGHT_PRESETS, highlightHex, outputSize } from './engine/render.js';
import { exportVideo, ExportCancelled } from './engine/export.js';

const api = window.legato;
const LAYOUT_VERSION = 4;
const PREVIEW_PX_PER_PT = 5;

// ---------- small helpers ----------
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const icon = (id, cls = '') => `<svg class="i ${cls}"><use href="#i-${id}"/></svg>`;
function fmtTime(s, frac = false) {
  s = Math.max(0, s || 0);
  const m = Math.floor(s / 60), r = s - m * 60;
  return frac ? `${m}:${r.toFixed(1).padStart(4, '0')}` : `${m}:${String(Math.floor(r)).padStart(2, '0')}`;
}
function fmtDate(ts) {
  const d = new Date(ts), now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return sameDay ? `Today, ${t}` : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${t}`;
}
const fmtBytes = (b) => (b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(0.1, b / 1e6).toFixed(1)} MB`);
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

function toast(msg, { action, onAction, error = false, ms = 4200 } = {}) {
  const el = document.createElement('div');
  el.className = `toast${error ? ' error' : ''}`;
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button class="btn">${esc(action)}</button>` : ''}`;
  const close = () => { el.classList.add('out'); setTimeout(() => el.remove(), 220); };
  if (action) el.querySelector('button').onclick = () => { onAction?.(); close(); };
  $('#toasts').append(el);
  setTimeout(close, ms);
  return close;
}
const fail = (err) => { console.error(err); toast(err?.message || String(err), { error: true, ms: 7000 }); };

// ---------- app state ----------
const S = {
  view: 'home',
  projects: [],
  library: [],
  settings: null,
  ed: null, // editor state when a score is open
  loadSeq: 0, // bumps on every navigation so slow loads know they are stale
  pendingDeletes: new Map(),
};

async function refreshLists() {
  [S.projects, S.library] = await Promise.all([api.projects.list(), api.library.list()]);
  renderSidebar();
}

function exportDirLabel(dir) {
  if (!dir) return 'Movies › Legato';
  const parts = dir.split('/').filter(Boolean);
  return parts.slice(-2).join(' › ');
}

function renderSidebar() {
  $$('.nav-item').forEach((b) => b.classList.toggle('active',
    (b.dataset.nav === 'home' && S.view === 'home') || (b.dataset.nav === 'library' && S.view === 'library')));
  const live = S.library.filter((v) => !S.pendingDeletes.has(v.id));
  const badge = $('#lib-count');
  badge.hidden = !live.length;
  badge.textContent = live.length;
  const list = $('#side-scores');
  const projects = S.projects.filter((p) => !S.pendingDeletes.has(p.id));
  list.innerHTML = projects.length
    ? projects.map((p) => `<button class="side-score${S.ed?.project.id === p.id && S.view === 'editor' ? ' active' : ''}" data-open="${esc(p.id)}">${icon('score', 'i-sm')}<span>${esc(p.name)}</span></button>`).join('')
    : '<div class="side-empty">Scores you open appear here.</div>';
  $('#export-dir-label').textContent = exportDirLabel(S.settings?.exportDir);
}

async function go(view) {
  S.loadSeq++;
  if (S.view === 'editor' && view !== 'editor') closeEditor();
  S.view = view;
  if (view === 'home') renderHome();
  if (view === 'library') renderLibrary();
  renderSidebar();
}

// ---------- home ----------
function renderHome() {
  const projects = S.projects.filter((p) => !S.pendingDeletes.has(p.id));
  $('#view').innerHTML = `
    <div class="drag-strip"></div>
    <div class="page"><div class="page-inner">
      <h1 class="home-title">Scores that glide, in time with the music.</h1>
      <p class="home-sub">Drop in a PDF score. Legato lays it out as one continuous line, scrolls it bar by bar at the tempo you set, and records a smooth video for Reels, YouTube or anywhere else.</p>
      <div class="dropzone" id="dropzone" role="button" tabindex="0">
        <div class="dropzone-icon">${icon('upload', 'i-lg')}</div>
        <div><h2>Open a PDF score</h2><p>Drag it here, or click to choose a file. Exported from MuseScore, Finale, Sibelius, Dorico or LilyPond.</p></div>
        <span class="btn btn-primary btn-lg">Choose PDF</span>
      </div>
      <div class="section-head"><h3>Your scores</h3></div>
      ${projects.length ? `<div class="score-grid">${projects.map((p) => `
        <div class="score-card" role="button" tabindex="0" data-open="${esc(p.id)}">
          <div class="score-thumb"><img src="media://projects/${encodeURIComponent(p.id)}/thumb.jpg?v=${p.createdAt}" alt=""></div>
          <div class="score-name">${esc(p.name)}</div>
          <div class="score-meta">Edited ${esc(fmtDate(p.updatedAt))}</div>
          <button class="card-del" data-del-project="${esc(p.id)}" title="Delete score" aria-label="Delete ${esc(p.name)}">${icon('trash', 'i-sm')}</button>
        </div>`).join('')}</div>`
      : `<div class="empty"><span>No scores yet. Open a PDF above to make your first video.</span></div>`}
    </div></div>`;
  const dz = $('#dropzone');
  dz.onclick = () => choosePdf();
  dz.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choosePdf(); } };
}

async function choosePdf() {
  try {
    const f = await api.choosePdf();
    if (f) await createProject(f.name, f.data);
  } catch (e) { fail(e); }
}

async function createProject(name, data) {
  const dz = $('#dropzone');
  if (dz) { dz.classList.add('busy'); dz.querySelector('h2').textContent = 'Reading the score…'; }
  try {
    const pdf = await openPdf(data); // validate before saving anything
    const project = await api.projects.create(name, data);
    try { await api.projects.thumb(project.id, await firstPageThumb(pdf, 420)); } catch { /* thumbnail is optional */ }
    closePdf(pdf);
    await refreshLists();
    await openProject(project.id);
  } catch (e) {
    if (dz) { dz.classList.remove('busy'); dz.querySelector('h2').textContent = 'Open a PDF score'; }
    fail(/Invalid PDF|PDF header/i.test(e.message) ? new Error('That file could not be read as a PDF.') : e);
  }
}

// ---------- deleting with undo ----------
function scheduleDelete(kind, id, label) {
  if (S.pendingDeletes.has(id)) return;
  const timer = setTimeout(async () => {
    S.pendingDeletes.delete(id);
    try { await (kind === 'video' ? api.library.trash(id) : api.projects.trash(id)); } catch (e) { fail(e); }
    await refreshLists();
    if (S.view === 'library') renderLibrary();
  }, 6000);
  S.pendingDeletes.set(id, { kind, timer });
  renderSidebar();
  toast(`${label} moved to Trash`, {
    action: 'Undo', ms: 6000,
    onAction: () => {
      clearTimeout(timer); S.pendingDeletes.delete(id);
      renderSidebar();
      if (S.view === 'library') renderLibrary();
      if (S.view === 'home') renderHome();
    },
  });
}
api.onFlush(async () => {
  await saveNow();
  await Promise.all([...S.pendingDeletes].map(([id, { kind, timer }]) => {
    clearTimeout(timer);
    S.pendingDeletes.delete(id);
    return (kind === 'video' ? api.library.trash(id) : api.projects.trash(id)).catch(() => {});
  }));
});
window.addEventListener('beforeunload', () => {
  for (const [id, { kind, timer }] of S.pendingDeletes) {
    clearTimeout(timer);
    (kind === 'video' ? api.library.trash(id) : api.projects.trash(id)).catch(() => {});
  }
});

// ---------- library ----------
function videoMeta(v) {
  const f = FORMATS[v.format];
  return [f ? f.label : `${v.width}×${v.height}`, `${v.height >= 2000 || v.width >= 2000 ? '4K' : `${Math.min(v.width, v.height)}p`}`, `${v.fps} fps`].join(' · ');
}

function renderLibrary() {
  const vids = S.library.filter((v) => !S.pendingDeletes.has(v.id));
  $('#view').innerHTML = `
    <div class="drag-strip"></div>
    <div class="page"><div class="page-inner">
      <div class="lib-head">
        <div>
          <h1>Library</h1>
          <p>Every video you make is kept here. A copy is also saved to <button data-action="reveal-export-dir">${esc(exportDirLabel(S.settings?.exportDir))}</button> · <button data-action="change-export-dir">Change folder</button></p>
        </div>
        <button class="btn btn-primary" data-nav="home">${icon('plus', 'i-sm')}New video</button>
      </div>
      ${vids.length ? `<div class="video-grid">${vids.map((v) => `
        <div class="video-card" data-video="${esc(v.id)}">
          <button class="video-media" data-play="${esc(v.id)}" aria-label="Play ${esc(v.title)}">
            <img src="media://library/${encodeURIComponent(v.id)}/thumb.jpg" alt="">
            <span class="dur">${fmtTime(v.duration)}</span>
          </button>
          <div class="video-body">
            <div class="video-text">
              <div class="video-title">${esc(v.title)}</div>
              <div class="video-meta">${esc(videoMeta(v))} · ${esc(fmtDate(v.createdAt))}</div>
            </div>
            <div class="video-actions">
              <button class="btn btn-ghost btn-icon" data-reveal="${esc(v.id)}" title="Show in Finder" aria-label="Show in Finder">${icon('finder', 'i-sm')}</button>
              <button class="btn btn-ghost btn-icon" data-saveas="${esc(v.id)}" title="Save a copy…" aria-label="Save a copy">${icon('copy', 'i-sm')}</button>
              <button class="btn btn-ghost btn-icon btn-danger" data-del-video="${esc(v.id)}" title="Delete video" aria-label="Delete video">${icon('trash', 'i-sm')}</button>
            </div>
          </div>
        </div>`).join('')}</div>`
      : `<div class="empty"><span>No videos yet. Open a score, set the tempo, and press Export.</span><button class="btn btn-primary" data-nav="home">Make a video</button></div>`}
    </div></div>`;

  // hover to preview
  $$('.video-media').forEach((el) => {
    let v = null;
    el.onmouseenter = () => {
      if (!v) {
        v = document.createElement('video');
        v.src = `media://library/${encodeURIComponent(el.dataset.play)}/video.mp4`;
        v.muted = true; v.loop = true; v.playsInline = true;
        el.insertBefore(v, el.querySelector('.dur'));
      }
      v.currentTime = 0;
      v.play().then(() => el.classList.add('playing')).catch(() => {});
    };
    el.onmouseleave = () => { el.classList.remove('playing'); v?.pause(); };
  });
}

function openPlayer(id) {
  const v = S.library.find((x) => x.id === id);
  if (!v) return;
  const close = modal(`
    <div class="modal wide player">
      <div class="player-head"><h2>${esc(v.title)}</h2>
        <div style="display:flex;gap:6px">
          <button class="btn" data-m="reveal">${icon('finder', 'i-sm')}Show in Finder</button>
          <button class="btn btn-ghost btn-icon" data-m="close" aria-label="Close">${icon('x')}</button>
        </div>
      </div>
      <video src="media://library/${encodeURIComponent(v.id)}/video.mp4" controls autoplay></video>
      <p class="help" style="margin-top:10px">${esc(videoMeta(v))} · ${fmtTime(v.duration)} · ${esc(fmtBytes(v.bytes || 0))}</p>
    </div>`, {
    reveal: () => api.library.reveal(v.id).catch(fail),
  });
  return close;
}

function modal(html, handlers = {}, { dismissable = true } = {}) {
  const root = $('#modal-root');
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = html;
  root.append(back);
  const close = () => {
    back.querySelectorAll('video').forEach((v) => v.pause());
    back.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  const onKey = (e) => { if (e.key === 'Escape' && dismissable) { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  back.addEventListener('click', (e) => {
    if (e.target === back && dismissable) return close();
    const b = e.target.closest('[data-m]');
    if (!b) return;
    if (b.dataset.m === 'close') return close();
    handlers[b.dataset.m]?.(close);
  });
  setTimeout(() => back.querySelector('[data-m="close"], .btn-primary')?.focus(), 30);
  return close;
}

// ---------- global events ----------
document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-nav],[data-open],[data-del-project],[data-del-video],[data-play],[data-reveal],[data-saveas],[data-action]');
  if (!t) return;
  e.preventDefault();
  try {
    if (t.dataset.delProject) {
      e.stopPropagation();
      const p = S.projects.find((x) => x.id === t.dataset.delProject);
      if (S.ed?.project.id === t.dataset.delProject) await go('home');
      scheduleDelete('project', t.dataset.delProject, `“${p?.name || 'Score'}”`);
      if (S.view === 'home') renderHome();
    } else if (t.dataset.delVideo) {
      const card = t.closest('.video-card');
      card?.classList.add('leaving');
      const v = S.library.find((x) => x.id === t.dataset.delVideo);
      setTimeout(() => { scheduleDelete('video', t.dataset.delVideo, `“${v?.title || 'Video'}”`); renderLibrary(); }, 200);
    } else if (t.dataset.nav) await go(t.dataset.nav);
    else if (t.dataset.open) await openProject(t.dataset.open);
    else if (t.dataset.play) openPlayer(t.dataset.play);
    else if (t.dataset.reveal) await api.library.reveal(t.dataset.reveal);
    else if (t.dataset.saveas) { const p = await api.library.saveAs(t.dataset.saveas); if (p) toast('Copy saved'); }
    else if (t.dataset.action === 'reveal-export-dir') await api.settings.revealExportDir();
    else if (t.dataset.action === 'change-export-dir') {
      S.settings = await api.settings.chooseExportDir();
      renderSidebar();
      if (S.view === 'library') renderLibrary();
      toast(`Videos will now also save to ${exportDirLabel(S.settings.exportDir)}`);
    }
  } catch (err) { fail(err); }
});
document.addEventListener('keydown', (e) => {
  const card = e.target.closest?.('.score-card');
  if (card && (e.key === 'Enter' || e.key === ' ') && e.target === card) { e.preventDefault(); openProject(card.dataset.open); }
});

// missing thumbnails just stay blank
document.addEventListener('error', (e) => { if (e.target instanceof HTMLImageElement) e.target.style.visibility = 'hidden'; }, true);

// drag a PDF anywhere onto the window
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; $('#drop-veil').hidden = false; });
window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#drop-veil').hidden = true; } });
window.addEventListener('drop', async (e) => {
  e.preventDefault(); dragDepth = 0; $('#drop-veil').hidden = true;
  const files = [...(e.dataTransfer?.files || [])];
  const pdf = files.find((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
  const audio = files.find((f) => /^audio\//.test(f.type) || /\.(mp3|m4a|wav|aiff?|flac|ogg|aac)$/i.test(f.name));
  if (pdf) {
    if (S.view !== 'home') await go('home');
    await createProject(pdf.name.replace(/\.pdf$/i, ''), await pdf.arrayBuffer());
  } else if (audio && S.ed) {
    await setAudio({ name: audio.name, ext: `.${audio.name.split('.').pop()}`, data: await audio.arrayBuffer() });
  } else if (files.length) toast(S.ed ? 'Drop a PDF score, or an audio file to add a track.' : 'Drop a PDF score to start.', { error: true });
});

// ======================================================================
// Editor
// ======================================================================

function closeEditor() {
  const ed = S.ed;
  if (!ed) return;
  ed.cancelTap?.();
  stopPlayback();
  saveNow();
  cancelAnimationFrame(ed.raf);
  ed.ro?.disconnect();
  closePdf(ed.pdf);
  ed.audioCtx?.close();
  S.ed = null;
}

async function openProject(id) {
  if (S.pendingDeletes.has(id)) return;
  if (S.view === 'editor' && S.ed?.project.id === id) return;
  closeEditor();
  const token = ++S.loadSeq;
  const stale = () => token !== S.loadSeq;
  S.view = 'editor';
  renderSidebar();
  $('#view').innerHTML = `<div class="drag-strip"></div><div class="stage-busy" style="height:100%"><div style="display:grid;justify-items:center;gap:14px"><div class="spinner"></div><span id="busy-label">Opening score…</span></div></div>`;
  try {
    const { project, pdf: bytes, audio } = await api.projects.open(id);
    if (stale()) return;
    const pdf = await openPdf(bytes);
    let layout = project.layout;
    if (!layout || layout.version !== LAYOUT_VERSION) {
      layout = await analyzeScore(pdf, (p, label) => { const l = $('#busy-label'); if (l && !stale()) l.textContent = label; });
    }
    if (stale()) { closePdf(pdf); return; }
    const st = project.settings || {};
    const ed = {
      project: { ...project, layout },
      pdf, layout,
      timing: normalizeTiming({ ...defaultTiming(layout), ...(st.timing || {}) }),
      look: { ...defaultLook(), title: project.name, ...(st.look || {}) },
      format: st.format || 'reel',
      quality: st.quality || '1080',
      fps: st.fps || 60,
      safe: false,
      audio: null,
      audioOffset: st.audioOffset ?? null,
      t: 0, playing: false,
      selMeasure: null, selBar: null,
      tlScroll: 0,
    };
    $('#busy-label') && ($('#busy-label').textContent = 'Preparing preview…');
    ed.base = await buildStripTiles(pdf, layout, PREVIEW_PX_PER_PT);
    if (stale()) { closePdf(pdf); return; }
    if (audio && project.audio) {
      try { await loadAudio(ed, project.audio.name, audio, false); } catch { toast('The saved audio track could not be loaded.', { error: true }); }
    }
    if (stale()) { closePdf(pdf); ed.audioCtx?.close(); return; }
    S.ed = ed;
    rebuildTimeline();
    renderSidebar();
    renderEditor();
    if (!project.layout) saveNow();
    if (layout.barlines.length === 0) toast('No barlines were found, so the score will scroll at a steady speed.', { ms: 7000 });
  } catch (e) {
    if (stale()) return;
    fail(e);
    S.ed = null;
    go('home');
  }
}

// barlines sit strictly after the start marker, in order, one per bar
function normalizeTiming(t) {
  t.barlines = [...new Set(t.barlines)].filter((b) => b > t.startX + 0.5).sort((a, b) => a - b);
  return t;
}

// Rebuilds spacing + timeline. While a barline is being dragged the spacing is
// kept as it was (rewarp=false) and redone once on release.
function rebuildTimeline({ rewarp = true } = {}) {
  const ed = S.ed;
  const timing = { ...ed.timing };
  if (ed.audio && ed.audioOffset != null) timing.leadIn = ed.audioOffset;
  if (!ed.layout.barlines.length && !timing.barlines.length) timing.mode = 'steady';
  const prevWarp = ed.plan?.warp;
  ed.plan = planScroll(ed.layout, timing, rewarp || !prevWarp ? {} : { warp: prevWarp });
  ed.timeline = ed.plan.timeline;
  if (ed.plan.warp !== prevWarp) {
    ed.strip = warpStrip(ed.base, ed.plan.warp);
    ed.tlTiles = tintedTiles(ed.strip, '#d9d3c7');
    if ($('#tl-spacer')) drawTimelineSize();
  }
  ed.t = clamp(ed.t, 0, ed.timeline.duration);
}
// original strip position <-> spaced position (what is on screen)
const fwd = (x) => S.ed.plan.warp.fwd(x);
const inv = (y) => S.ed.plan.warp.inv(y);

const saveSoon = debounce(() => saveNow(), 500);
async function saveNow() {
  const ed = S.ed;
  if (!ed) return;
  const p = {
    ...ed.project,
    name: ed.project.name,
    layout: ed.layout,
    settings: { timing: ed.timing, look: ed.look, format: ed.format, quality: ed.quality, fps: ed.fps, audioOffset: ed.audioOffset },
  };
  try {
    const saved = await api.projects.save(p);
    if (saved && S.ed === ed) {
      ed.project = { ...ed.project, updatedAt: saved.updatedAt };
      const s = $('#save-state'); if (s) { s.textContent = 'Saved'; s.style.opacity = 1; setTimeout(() => (s.style.opacity = 0), 1400); }
      const i = S.projects.findIndex((x) => x.id === saved.id);
      if (i >= 0) { S.projects[i] = saved; renderSidebar(); }
    }
  } catch (e) { fail(e); }
}
function changed({ timeline = true } = {}) {
  if (timeline) rebuildTimeline();
  saveSoon();
  drawAll();
}

function renderEditor() {
  const ed = S.ed;
  $('#view').innerHTML = `
    <div class="editor">
      <div class="ed-main">
        <div class="ed-top">
          <button class="btn btn-ghost btn-icon" data-nav="home" title="Back" aria-label="Back">${icon('back')}</button>
          <input class="title-input" id="title" value="${esc(ed.project.name)}" spellcheck="false" aria-label="Score name">
          <span class="save-state" id="save-state" style="opacity:0"></span>
          <div class="spacer"></div>
        </div>
        <div class="stage" id="stage">
          <div class="stage-frame" id="frame"><canvas id="preview"></canvas><div class="safe" id="safe"></div></div>
          <div class="stage-tools"><button class="chip" id="safe-btn" title="Show where Instagram's buttons and caption cover the video">${icon('safe', 'i-sm')}Safe zones</button></div>
        </div>
        <div class="transport">
          <button class="play-btn" id="play" aria-label="Play">${icon('play')}</button>
          <div class="time" id="time"></div>
          <input class="range" id="scrub" type="range" min="0" max="1000" step="1" value="0" aria-label="Position">
          <div class="bar-readout" id="bar-readout"></div>
        </div>
        <div class="tl" id="tl">
          <div class="tl-head"><b>Bars</b><span id="tl-info"></span>
            <div class="tl-actions">
              <button class="btn" id="tl-add" title="Add a barline at the playhead">Add barline</button>
              <button class="btn" id="tl-remove" disabled title="Remove the selected barline">Remove</button>
              <button class="btn" id="tl-reset" title="Go back to the barlines Legato found">Reset</button>
            </div>
          </div>
          <div class="tl-scroll" id="tl-scroll"><div class="tl-spacer" id="tl-spacer"></div></div>
          <canvas id="tl-canvas"></canvas>
        </div>
      </div>
      <aside class="inspector">
        <div class="insp-scroll" id="insp"></div>
        <div class="insp-foot">
          <button class="btn btn-primary btn-lg" id="export">${icon('export')}Export video</button>
          <div class="export-meta" id="export-meta"></div>
        </div>
      </aside>
    </div>`;
  renderInspector();
  wireEditor();
  sizeStage();
  drawAll();
}

function renderInspector() {
  const ed = S.ed;
  ed.cancelTap?.();
  const T = ed.timing, L = ed.look;
  const sel = ed.selMeasure != null ? ed.timeline.measures[ed.selMeasure] : null;
  const ov = sel ? (T.overrides[sel.index] || {}) : {};
  const audioLocked = !!ed.audio;
  const musicLen = ed.timeline.musicEnd - ed.timeline.musicStart;
  const fill = (v, a, b) => `--fill:${((v - a) / (b - a)) * 100}%`;
  $('#insp').innerHTML = `
    <section class="insp-sec">
      <h4>Format</h4>
      <div class="row"><div class="seg tall" data-seg="format">${Object.entries(FORMATS).map(([k, f]) => `<button class="${ed.format === k ? 'on' : ''}" data-v="${k}">${f.label}<small>${f.hint}</small></button>`).join('')}</div></div>
      <div class="row row-2">
        <div><label class="field-label" for="quality">Resolution</label>
          <select class="select" id="quality"><option value="720"${ed.quality === '720' ? ' selected' : ''}>720p</option><option value="1080"${ed.quality === '1080' ? ' selected' : ''}>1080p</option><option value="4k"${ed.quality === '4k' ? ' selected' : ''}>4K</option></select></div>
        <div><label class="field-label" for="fps">Frame rate</label>
          <select class="select" id="fps"><option value="30"${ed.fps === 30 ? ' selected' : ''}>30 fps</option><option value="60"${ed.fps === 60 ? ' selected' : ''}>60 fps</option></select></div>
      </div>
    </section>

    <section class="insp-sec">
      <h4>Tempo <span class="note">${ed.timeline.measures.length} bars · ${fmtTime(musicLen, true)}</span></h4>
      <div class="row"><label class="field-label">Bar spacing</label><div class="seg" data-seg="spacing">
        <button class="${T.spacing !== 'printed' ? 'on' : ''}" data-v="even">Even</button>
        <button class="${T.spacing === 'printed' ? 'on' : ''}" data-v="printed">As printed</button>
      </div>
      <p class="help">${T.spacing !== 'printed'
        ? 'Every bar gets room in proportion to how long it lasts, so the score glides at one steady speed and stays exactly in time. Notes are moved, never resized.'
        : 'Bars keep their printed widths.'}</p></div>
      ${T.spacing === 'printed' ? `<div class="row"><div class="seg" data-seg="mode">
        <button class="${T.mode === 'measures' ? 'on' : ''}" data-v="measures">In time, bar by bar</button>
        <button class="${T.mode === 'steady' ? 'on' : ''}" data-v="steady">Steady speed</button>
      </div>
      <p class="help">${T.mode === 'measures' ? 'Stays in time, but the speed changes with each bar’s printed width.' : 'One speed for the whole score, so bars can drift ahead of or behind the music.'}</p></div>` : ''}
      <div class="row row-2">
        <div><label class="field-label" for="unit">Beat note</label>
          <select class="select" id="unit">${NOTE_VALUES.map((n) => `<option value="${n.id}"${T.unit === n.id ? ' selected' : ''}>${n.label}</option>`).join('')}</select></div>
        <div><label class="field-label" for="bpm">Tempo</label>
          <div style="display:flex;gap:6px"><div class="input-wrap" style="flex:1"><input class="input" id="bpm" type="number" min="20" max="400" step="1" value="${T.bpm}"><span class="suffix">bpm</span></div>
          <button class="btn btn-icon" id="tap" title="Tap along with the beat to find the tempo" aria-label="Tap tempo">${icon('tap', 'i-sm')}</button></div></div>
      </div>
      ${ed.layout.tempoHint ? `<p class="help" style="margin:-4px 0 12px">The score says <b>= ${ed.layout.tempoHint}</b>. Check which note gets the beat.</p>` : ''}
      <div class="row row-2">
        <div><label class="field-label" for="num">Time signature</label>
          <div style="display:flex;align-items:center;gap:6px"><input class="input" id="num" type="number" min="1" max="32" value="${T.num}" aria-label="Beats per bar"><span style="color:var(--faint)">/</span>
          <select class="select" id="den" aria-label="Beat note">${[2, 4, 8, 16].map((d) => `<option${T.den === d ? ' selected' : ''}>${d}</option>`).join('')}</select></div></div>
        <div><label class="field-label" for="fit">Fit music to</label>
          <div class="input-wrap"><input class="input" id="fit" placeholder="${fmtTime(musicLen)}" title="Type a length like 1:32 and press Enter to set the tempo from your recording's length"><span class="suffix">m:ss</span></div></div>
      </div>
      <div class="row row-2">
        <div><label class="field-label" for="lead">Lead-in</label><div class="input-wrap"><input class="input" id="lead" type="number" min="0" max="30" step="0.1" value="${audioLocked ? (ed.audioOffset ?? 0).toFixed(2) : T.leadIn}" ${audioLocked ? 'disabled title="Set by the downbeat in your audio track"' : ''}><span class="suffix">sec</span></div></div>
        <div><label class="field-label" for="tail">Ending</label><div class="input-wrap"><input class="input" id="tail" type="number" min="0" max="30" step="0.1" value="${T.tail}"><span class="suffix">sec</span></div></div>
      </div>
    </section>

    ${sel ? `<section class="insp-sec">
      <h4>Bar ${sel.index + 1} <span class="note">${fmtTime(sel.t0, true)} – ${fmtTime(sel.t1, true)}</span></h4>
      <div class="measure-card">
        <div class="row row-2">
          <div><label class="field-label" for="m-beats">Beats in this bar</label><input class="input" id="m-beats" type="number" min="0.25" max="256" step="0.25" value="${ov.beats ?? ''}" placeholder="${T.num}"></div>
          <div><label class="field-label" for="m-bpm">Tempo from here</label><div class="input-wrap"><input class="input" id="m-bpm" type="number" min="20" max="400" value="${ov.bpm ?? ''}" placeholder="${sel.bpm}"><span class="suffix">bpm</span></div></div>
        </div>
        <p class="help">Use beats for pickup bars or a multi-bar rest (8 bars of 4/4 = 32). A tempo change lasts until the next one.</p>
        ${ov.beats != null || ov.bpm != null ? '<button class="btn btn-ghost" id="m-reset" style="margin-top:8px">Clear changes to this bar</button>' : ''}
      </div>
    </section>` : ''}

    <section class="insp-sec">
      <h4>Audio <span class="note">optional</span></h4>
      ${ed.audio ? `<div class="audio-card">
        <div class="audio-name">${icon('music', 'i-sm')}<span title="${esc(ed.audio.name)}">${esc(ed.audio.name)}</span>
          <button class="btn btn-ghost btn-icon" id="audio-remove" title="Remove track" aria-label="Remove track">${icon('x', 'i-sm')}</button></div>
        <canvas class="wave" id="wave" title="Click where the first downbeat of the score happens"></canvas>
        <div class="row row-2" style="margin-top:10px;align-items:end">
          <div><label class="field-label" for="downbeat">First downbeat at</label><div class="input-wrap"><input class="input" id="downbeat" type="number" min="0" step="0.01" value="${(ed.audioOffset ?? 0).toFixed(2)}"><span class="suffix">sec</span></div></div>
          <button class="btn" id="tap-downbeat" title="Plays the track. Press this button (or D) exactly on the first downbeat.">${icon('tap', 'i-sm')}Tap downbeat</button>
        </div>
        <p class="help">Click the waveform or tap along to mark where bar 1 begins. The video starts with the track, so it stays in sync.</p>
      </div>` : `<button class="btn" id="audio-add" style="width:100%">${icon('music', 'i-sm')}Add backing track or recording</button>
      <p class="help">Adds the sound to the video and lets you line bar 1 up with the recording.</p>`}
    </section>

    <section class="insp-sec">
      <h4>Look</h4>
      <div class="row themes">${Object.entries(THEMES).map(([k, th]) => `
        <button class="theme-btn${L.theme === k ? ' on' : ''}" data-theme="${k}"><div class="theme-sw" style="background:${th.bg}"><i style="background:${th.ribbon || 'transparent'};color:${th.ink}"></i></div>${th.label}</button>`).join('')}</div>
      <div class="slider-row" style="margin-top:16px"><label for="size">Score size</label><output id="size-o">${Math.round(L.size * 100)}%</output>
        <input class="range" id="size" type="range" min="0.5" max="2" step="0.01" value="${L.size}" style="${fill(L.size, 0.5, 2)}"></div>
      <div class="slider-row"><label for="pos">Height in frame</label><output id="pos-o">${Math.round((1 - L.position) * 100)}%</output>
        <input class="range" id="pos" type="range" min="0" max="1" step="0.005" value="${L.position}" style="${fill(L.position, 0, 1)}"></div>
      <div class="slider-row"><label for="ph">Playhead position</label><output id="ph-o">${Math.round(L.playheadPos * 100)}%</output>
        <input class="range" id="ph" type="range" min="0.08" max="0.6" step="0.005" value="${L.playheadPos}" style="${fill(L.playheadPos, 0.08, 0.6)}"></div>
      <label class="switch"><span>Show playhead line</span><input type="checkbox" id="sw-playhead"${L.playhead ? ' checked' : ''}></label>
      <label class="switch"><span>Dim what has been played</span><input type="checkbox" id="sw-dim"${L.dimPlayed ? ' checked' : ''}></label>
      <label class="switch"><span>Soft edges and fades</span><input type="checkbox" id="sw-fade"${L.fade ? ' checked' : ''}></label>
      <label class="switch"><span>Show title</span><input type="checkbox" id="sw-title"${L.showTitle ? ' checked' : ''}></label>
      ${L.showTitle ? `<div class="row" style="margin-top:8px"><input class="input" id="t-title" value="${esc(L.title)}" placeholder="Title"><input class="input" id="t-sub" value="${esc(L.subtitle)}" placeholder="Subtitle, e.g. alto sax cover"></div>` : ''}
    </section>

    <section class="insp-sec">
      <h4>Note highlight</h4>
      <label class="switch"><span>Highlight the note being played</span><input type="checkbox" id="sw-hl"${L.highlight ? ' checked' : ''}></label>
      ${L.highlight ? `<div class="swatches" role="radiogroup" aria-label="Highlight colour">
        ${HIGHLIGHT_PRESETS.map((c) => swatch(c.id, c.label, L, false)).join('')}
        ${(S.settings?.customColors || []).map((hex) => swatch(hex, hex, L, true)).join('')}
        <label class="swatch swatch-add" title="Pick any colour">
          <input type="color" id="hl-custom" value="${esc(highlightHex(L))}" aria-label="Custom colour">${icon('plus', 'i-sm')}
        </label>
      </div>
      <p class="help">Pick any colour with +. It is saved here for next time. Right-click a saved colour to remove it.</p>` : ''}
    </section>`;
  updateExportMeta();
  wireInspector();
  drawWave();
}

function swatch(id, label, L, custom) {
  const hex = id === 'gold' ? highlightHex({ ...L, highlightColor: 'gold' }) : id;
  const on = (L.highlightColor || 'gold') === id;
  return `<button class="swatch${on ? ' on' : ''}" data-color="${esc(id)}"${custom ? ' data-custom="1"' : ''} role="radio" aria-checked="${on}" title="${esc(label)}" style="--c:${esc(hex)}"></button>`;
}

function updateExportMeta() {
  const ed = S.ed;
  const { w, h } = outputSize(ed.format, ed.quality);
  const el = $('#export-meta');
  if (el) el.textContent = `${w} × ${h} · ${ed.fps} fps · ${fmtTime(ed.timeline.duration)}${ed.audio ? ' · with audio' : ''}`;
}

function wireInspector() {
  const ed = S.ed;
  const T = ed.timing, L = ed.look;
  const on = (id, ev, fn) => { const el = $(`#${id}`); if (el) el.addEventListener(ev, fn); };
  const num = (el, a, b) => { const v = parseFloat(el.value); return Number.isFinite(v) ? clamp(v, a, b) : null; };

  $$('[data-seg]').forEach((seg) => seg.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]'); if (!b) return;
    if (seg.dataset.seg === 'format') { ed.format = b.dataset.v; sizeStage(); }
    if (seg.dataset.seg === 'mode') T.mode = b.dataset.v;
    if (seg.dataset.seg === 'spacing') { T.spacing = b.dataset.v; if (T.spacing === 'even') T.mode = 'measures'; }
    changed(); renderInspector();
  }));
  on('quality', 'change', (e) => { ed.quality = e.target.value; changed({ timeline: false }); updateExportMeta(); });
  on('fps', 'change', (e) => { ed.fps = Number(e.target.value); changed({ timeline: false }); updateExportMeta(); });
  on('unit', 'change', (e) => { T.unit = e.target.value; changed(); refreshTempoNote(); });
  on('bpm', 'input', (e) => { const v = num(e.target, 20, 400); if (v) { T.bpm = v; changed(); refreshTempoNote(); } });
  on('bpm', 'change', (e) => { e.target.value = T.bpm; });
  on('num', 'input', (e) => { const v = num(e.target, 1, 32); if (v) { T.num = Math.round(v); changed(); refreshTempoNote(); } });
  on('den', 'change', (e) => { T.den = Number(e.target.value); changed(); refreshTempoNote(); });
  on('lead', 'input', (e) => { const v = num(e.target, 0, 30); if (v != null) { T.leadIn = v; changed(); updateExportMeta(); } });
  on('tail', 'input', (e) => { const v = num(e.target, 0, 30); if (v != null) { T.tail = v; changed(); updateExportMeta(); } });
  on('fit', 'keydown', (e) => {
    if (e.key !== 'Enter') return;
    const m = e.target.value.trim().match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/);
    if (!m) { toast('Type the length as minutes:seconds, for example 1:32', { error: true }); return; }
    const secs = (Number(m[1] || 0) * 60) + Number(m[2]);
    ed.timing = fitTimingToLength(ed.layout, T, secs);
    changed(); renderInspector();
    toast(`Tempo set to ${ed.timing.bpm} bpm so the music lasts ${fmtTime(secs)}`);
  });
  // tap tempo
  let taps = [];
  on('tap', 'click', () => {
    const now = performance.now();
    taps = taps.filter((x) => now - x < 2500);
    taps.push(now);
    if (taps.length >= 3) {
      const iv = []; for (let i = 1; i < taps.length; i++) iv.push(taps[i] - taps[i - 1]);
      const avg = iv.slice(-8).reduce((a, b) => a + b, 0) / Math.min(8, iv.length);
      T.bpm = Math.round(60000 / avg);
      $('#bpm').value = T.bpm;
      changed(); refreshTempoNote();
    }
  });
  // selected bar
  const setOv = (key, v) => {
    const i = ed.selMeasure; const cur = { ...(T.overrides[i] || {}) };
    if (v == null) delete cur[key]; else cur[key] = v;
    if (Object.keys(cur).length) T.overrides[i] = cur; else delete T.overrides[i];
    changed(); refreshTempoNote();
  };
  on('m-beats', 'input', (e) => setOv('beats', e.target.value === '' ? null : num(e.target, 0.25, 256)));
  on('m-bpm', 'input', (e) => setOv('bpm', e.target.value === '' ? null : num(e.target, 20, 400)));
  on('m-reset', 'click', () => { delete T.overrides[ed.selMeasure]; changed(); renderInspector(); });
  // audio
  on('audio-add', 'click', async () => { try { const a = await api.chooseAudio(); if (a) await setAudio(a); } catch (err) { fail(err); } });
  on('audio-remove', 'click', async () => {
    stopPlayback();
    ed.audio = null; ed.audioOffset = null;
    try { ed.project.audio = null; await api.projects.setAudio(ed.project.id, null); } catch (err) { fail(err); }
    changed(); renderInspector();
  });
  on('downbeat', 'input', (e) => { const v = num(e.target, 0, ed.audio?.buffer.duration ?? 600); if (v != null) { ed.audioOffset = v; changed(); drawWave(); } });
  on('tap-downbeat', 'click', () => tapDownbeat());
  const wave = $('#wave');
  if (wave) {
    let dragging = false;
    const setFrom = (e) => {
      const r = wave.getBoundingClientRect();
      const span = waveSpan();
      ed.audioOffset = Math.round(clamp(span[0] + ((e.clientX - r.left) / r.width) * (span[1] - span[0]), 0, ed.audio.buffer.duration) * 100) / 100;
      $('#downbeat').value = ed.audioOffset.toFixed(2);
      $('#lead') && ($('#lead').value = ed.audioOffset.toFixed(2));
      changed(); drawWave();
    };
    wave.addEventListener('pointerdown', (e) => { dragging = true; wave.setPointerCapture(e.pointerId); setFrom(e); });
    wave.addEventListener('pointermove', (e) => { if (dragging) setFrom(e); });
    wave.addEventListener('pointerup', () => { dragging = false; });
  }
  // look
  $$('[data-theme]').forEach((b) => b.addEventListener('click', () => { L.theme = b.dataset.theme; changed({ timeline: false }); $$('[data-theme]').forEach((x) => x.classList.toggle('on', x === b)); }));
  const slider = (id, key, fmt, inv = false) => on(id, 'input', (e) => {
    L[key] = Number(e.target.value);
    const a = Number(e.target.min), b = Number(e.target.max);
    e.target.style.setProperty('--fill', `${((L[key] - a) / (b - a)) * 100}%`);
    $(`#${id}-o`).textContent = fmt(inv ? 1 - L[key] : L[key]);
    changed({ timeline: false });
  });
  slider('size', 'size', (v) => `${Math.round(v * 100)}%`);
  slider('pos', 'position', (v) => `${Math.round(v * 100)}%`, true);
  slider('ph', 'playheadPos', (v) => `${Math.round(v * 100)}%`);
  const sw = (id, key, rerender = false) => on(id, 'change', (e) => { L[key] = e.target.checked; changed({ timeline: false }); if (rerender) renderInspector(); });
  sw('sw-playhead', 'playhead'); sw('sw-dim', 'dimPlayed'); sw('sw-fade', 'fade'); sw('sw-title', 'showTitle', true);
  on('t-title', 'input', (e) => { L.title = e.target.value; changed({ timeline: false }); });
  on('sw-hl', 'change', (e) => { L.highlight = e.target.checked; changed({ timeline: false }); renderInspector(); });
  $$('.swatch[data-color]').forEach((b) => {
    b.addEventListener('click', () => {
      L.highlightColor = b.dataset.color;
      $$('.swatch[data-color]').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', x === b); });
      changed({ timeline: false });
    });
    if (b.dataset.custom) b.addEventListener('contextmenu', async (e) => {
      e.preventDefault();
      const list = (S.settings.customColors || []).filter((c) => c !== b.dataset.color);
      S.settings = await api.settings.update({ customColors: list });
      if (L.highlightColor === b.dataset.color) { L.highlightColor = 'gold'; changed({ timeline: false }); }
      renderInspector();
    });
  });
  on('hl-custom', 'input', (e) => { L.highlightColor = e.target.value; changed({ timeline: false }); });
  on('hl-custom', 'change', async (e) => {
    const hex = e.target.value.toLowerCase();
    const list = S.settings.customColors || [];
    if (!list.includes(hex) && !HIGHLIGHT_PRESETS.some((p) => p.id === hex)) {
      S.settings = await api.settings.update({ customColors: [...list, hex].slice(-10) });
    }
    L.highlightColor = hex;
    changed({ timeline: false });
    renderInspector();
  });
  on('t-sub', 'input', (e) => { L.subtitle = e.target.value; changed({ timeline: false }); });
}

function refreshTempoNote() {
  const ed = S.ed;
  const len = ed.timeline.musicEnd - ed.timeline.musicStart;
  const sec = $$('.insp-sec')[1];
  if (sec) sec.querySelector('h4 .note').textContent = `${ed.timeline.measures.length} bars · ${fmtTime(len, true)}`;
  const fit = $('#fit'); if (fit) fit.placeholder = fmtTime(len);
  updateExportMeta();
}

// ---------- audio ----------
async function loadAudio(ed, name, data, save = true) {
  ed.audioCtx ??= new AudioContext();
  let buffer;
  try { buffer = await ed.audioCtx.decodeAudioData(data.slice(0)); }
  catch { throw new Error(`“${name}” could not be read as audio. Try an MP3, M4A or WAV file.`); }
  ed.audio = { name, buffer, peaks: null };
  if (ed.audioOffset == null || ed.audioOffset > buffer.duration) ed.audioOffset = guessDownbeat(buffer);
  if (save) {
    const file = await api.projects.setAudio(ed.project.id, { ext: `.${name.split('.').pop()}`, data });
    ed.project.audio = { name, file };
  }
}
async function setAudio(a) {
  const ed = S.ed;
  if (!ed) return;
  stopPlayback();
  try {
    ed.audioOffset = null;
    await loadAudio(ed, a.name, a.data);
    changed(); renderInspector();
    toast(`Bar 1 placed at ${ed.audioOffset.toFixed(2)} s, where the sound starts. Adjust it under Audio if needed.`, { ms: 6500 });
  } catch (e) { fail(e); }
}
// first moment the track gets clearly louder than its quiet start
function guessDownbeat(buf) {
  const d = buf.getChannelData(0), sr = buf.sampleRate, win = Math.round(sr * 0.01);
  let peak = 0; for (let i = 0; i < d.length; i += 64) peak = Math.max(peak, Math.abs(d[i]));
  const thr = peak * 0.18;
  for (let i = 0; i < d.length; i += win) {
    let m = 0; for (let j = i; j < Math.min(d.length, i + win); j++) m = Math.max(m, Math.abs(d[j]));
    if (m > thr) return Math.round((i / sr) * 100) / 100;
  }
  return 0;
}
function waveSpan() {
  const ed = S.ed;
  const dur = ed.audio.buffer.duration;
  const span = Math.min(dur, 20);
  const c = clamp((ed.audioOffset ?? 0) - span * 0.25, 0, Math.max(0, dur - span));
  return [c, c + span];
}
function drawWave() {
  const ed = S.ed, c = $('#wave');
  if (!c || !ed?.audio) return;
  const dpr = devicePixelRatio || 1;
  const w = c.clientWidth, h = c.clientHeight;
  c.width = w * dpr; c.height = h * dpr;
  const x = c.getContext('2d');
  x.scale(dpr, dpr);
  const buf = ed.audio.buffer, d = buf.getChannelData(0), sr = buf.sampleRate;
  const [a, b] = waveSpan();
  x.fillStyle = 'rgba(255,255,255,0.36)';
  for (let px = 0; px < w; px++) {
    const i0 = Math.floor((a + (px / w) * (b - a)) * sr), i1 = Math.floor((a + ((px + 1) / w) * (b - a)) * sr);
    let m = 0; for (let i = i0; i < i1; i += 4) m = Math.max(m, Math.abs(d[i] || 0));
    const hh = Math.max(1, m * (h - 8));
    x.fillRect(px, (h - hh) / 2, 1, hh);
  }
  const ox = ((ed.audioOffset - a) / (b - a)) * w;
  x.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent');
  x.fillRect(ox - 1, 0, 2, h);
  x.beginPath(); x.moveTo(ox - 5, 0); x.lineTo(ox + 5, 0); x.lineTo(ox, 6); x.fill();
  x.fillStyle = 'rgba(255,255,255,0.55)'; x.font = '10px Instrument Sans';
  x.fillText(`${a.toFixed(0)}s`, 4, h - 4);
  x.textAlign = 'right'; x.fillText(`${b.toFixed(0)}s`, w - 4, h - 4);
}
function tapDownbeat() {
  const ed = S.ed;
  if (!ed.audio) return;
  stopPlayback();
  const ac = ed.audioCtx;
  const startAt = Math.max(0, ed.audioOffset - 3);
  const src = ac.createBufferSource();
  src.buffer = ed.audio.buffer; src.connect(ac.destination);
  const t0 = ac.currentTime + 0.05;
  src.start(t0, startAt);
  const btn = $('#tap-downbeat');
  btn.innerHTML = `${icon('tap', 'i-sm')}Tap now`;
  btn.classList.add('btn-primary');
  let done = false;
  const finish = (mark) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    ed.cancelTap = null;
    try { src.stop(); } catch { /* stopped */ }
    document.removeEventListener('keydown', onKey, true);
    btn.removeEventListener('click', onTap, true);
    if (mark != null && S.ed === ed) { ed.audioOffset = Math.round(clamp(mark, 0, ed.audio.buffer.duration) * 100) / 100; changed(); }
    if (S.ed === ed) renderInspector();
  };
  // output latency so the mark lands where it was heard, not where it was played
  const lat = (ac.outputLatency || 0) + (ac.baseLatency || 0);
  const onTap = (e) => { e.preventDefault(); e.stopImmediatePropagation(); finish(startAt + (ac.currentTime - t0) - lat); };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); finish(null); }
    else if (e.key === 'd' || e.key === 'D' || e.key === ' ') onTap(e);
  };
  btn.addEventListener('click', onTap, true);
  document.addEventListener('keydown', onKey, true);
  const timer = setTimeout(() => finish(null), 12000);
  ed.cancelTap = () => finish(null);
}

// ---------- playback ----------
function startPlayback() {
  const ed = S.ed;
  if (ed.t >= ed.timeline.duration - 0.05) ed.t = 0;
  ed.playing = true;
  if (ed.audio) {
    ed.audioCtx.resume();
    const src = ed.audioCtx.createBufferSource();
    src.buffer = ed.audio.buffer;
    src.connect(ed.audioCtx.destination);
    const when = ed.audioCtx.currentTime + 0.03;
    if (ed.t < ed.audio.buffer.duration) src.start(when, ed.t);
    ed.src = src;
    ed.clock = { audio: true, base: when - ed.t };
  } else {
    ed.clock = { audio: false, base: performance.now() / 1000 - ed.t };
  }
  setPlayIcon();
  tick();
}
function stopPlayback() {
  const ed = S.ed;
  if (!ed) return;
  ed.playing = false;
  try { ed.src?.stop(); } catch { /* not started */ }
  ed.src = null;
  cancelAnimationFrame(ed.raf);
  setPlayIcon();
}
function setPlayIcon() {
  const b = $('#play');
  if (b) { b.innerHTML = icon(S.ed?.playing ? 'pause' : 'play'); b.setAttribute('aria-label', S.ed?.playing ? 'Pause' : 'Play'); }
}
function tick() {
  const ed = S.ed;
  if (!ed?.playing) return;
  const now = ed.clock.audio ? ed.audioCtx.currentTime - (ed.audioCtx.outputLatency || 0) : performance.now() / 1000;
  ed.t = Math.max(0, now - ed.clock.base);
  if (ed.t >= ed.timeline.duration) { ed.t = ed.timeline.duration; stopPlayback(); }
  followPlayhead();
  drawAll();
  ed.raf = requestAnimationFrame(tick);
}
function seek(t) {
  const ed = S.ed;
  const was = ed.playing;
  if (was) stopPlayback();
  ed.t = clamp(t, 0, ed.timeline.duration);
  if (was) startPlayback(); else drawAll();
}

// ---------- drawing ----------
function sizeStage() {
  const ed = S.ed, stage = $('#stage'), frame = $('#frame');
  if (!stage) return;
  const { w, h } = outputSize(ed.format, '1080');
  const aw = stage.clientWidth - 44, ah = stage.clientHeight - 44;
  const s = Math.min(aw / w, ah / h);
  const cw = Math.max(80, Math.floor(w * s)), ch = Math.max(80, Math.floor(h * s));
  frame.style.width = `${cw}px`; frame.style.height = `${ch}px`;
  const c = $('#preview'), dpr = devicePixelRatio || 1;
  c.width = Math.round(cw * dpr); c.height = Math.round(ch * dpr);
  // Instagram covers the bottom ~20% and the right edge with its buttons
  $('#safe').innerHTML = ed.format === 'reel' || ed.format === 'portrait'
    ? `<div style="left:0;right:0;top:0;height:11%;border-top:0;border-left:0;border-right:0"><span>Top bar</span></div>
       <div style="left:0;right:0;bottom:0;height:22%;border-bottom:0;border-left:0;border-right:0"><span>Caption and buttons</span></div>
       <div style="right:0;bottom:22%;width:15%;height:38%;border-right:0"><span style="bottom:4px">Icons</span></div>`
    : `<div style="left:0;right:0;bottom:0;height:12%;border-bottom:0;border-left:0;border-right:0"><span>Player controls</span></div>`;
  $('#safe-btn').hidden = false;
  drawTimelineSize();
}

function drawAll() {
  const ed = S.ed;
  if (!ed || !$('#preview')) return;
  const c = $('#preview');
  const ctx = c.getContext('2d', { alpha: false });
  // while paused the preview skips the start/end fade so the frame is never blank
  drawFrame(ctx, c.width, c.height, ed.t, { layout: ed.plan.layoutW, strip: ed.strip, timeline: ed.timeline, look: ed.look, notes: ed.plan.notes, fadeInOut: ed.playing });
  const dur = ed.timeline.duration;
  $('#time').innerHTML = `<b>${fmtTime(ed.t)}</b> / ${fmtTime(dur)}`;
  const sc = $('#scrub');
  if (document.activeElement !== sc || ed.playing) sc.value = Math.round((ed.t / dur) * 1000);
  sc.style.setProperty('--fill', `${(ed.t / dur) * 100}%`);
  const m = ed.timeline.measureAt(ed.t);
  $('#bar-readout').innerHTML = m ? `Bar <b>${m.index + 1}</b> / ${ed.timeline.measures.length}` : (ed.t < ed.timeline.musicStart ? 'Lead-in' : 'End');
  drawTimeline();
}

// ---------- bar timeline (overview strip with draggable barlines) ----------
const TL = { pad: 24, top: 22, h: 0 };
function tlZoom() { return TL.h / S.ed.layout.height; }
function drawTimelineSize() {
  const ed = S.ed, sc = $('#tl-scroll'), c = $('#tl-canvas');
  if (!sc || !c) return;
  const w = sc.clientWidth, h = sc.clientHeight;
  TL.h = Math.max(40, h - TL.top - 18);
  const dpr = devicePixelRatio || 1;
  c.width = w * dpr; c.height = h * dpr; c.style.width = `${w}px`; c.style.height = `${h}px`;
  $('#tl-spacer').style.width = `${ed.plan.warp.width * tlZoom() + TL.pad * 2}px`;
  $('#tl-info').textContent = `${ed.timing.barlines.length} barlines · drag to adjust, double-click to add`;
}
function stripToScreen(x) { return TL.pad + x * tlZoom() - $('#tl-scroll').scrollLeft; }
function screenToStrip(px) { return (px + $('#tl-scroll').scrollLeft - TL.pad) / tlZoom(); }
function drawTimeline() {
  const ed = S.ed, c = $('#tl-canvas'), sc = $('#tl-scroll');
  if (!c || !sc) return;
  const dpr = devicePixelRatio || 1, w = c.width / dpr, h = c.height / dpr;
  const x = c.getContext('2d');
  x.setTransform(dpr, 0, 0, dpr, 0, 0);
  x.clearRect(0, 0, w, h);
  const z = tlZoom(), s = z / ed.strip.pxPerPt;
  const off = TL.pad - sc.scrollLeft;
  // selected bar
  if (ed.selMeasure != null) {
    const m = ed.timeline.measures[ed.selMeasure];
    if (m) { x.fillStyle = 'rgba(217,150,58,0.12)'; x.fillRect(off + m.x0 * z, TL.top - 4, (m.x1 - m.x0) * z, TL.h + 8); }
  }
  for (const t of ed.tlTiles) {
    const dx = off + t.x * s, dw = t.canvas.width * s;
    if (dx > w || dx + dw < 0) continue;
    x.drawImage(t.canvas, dx, TL.top, dw, ed.strip.height * s);
  }
  const accent = '#d9963a';
  // start marker
  const sx = off + fwd(ed.timing.startX) * z;
  x.fillStyle = '#7fd1a8';
  x.fillRect(sx - 1, TL.top - 6, 2, TL.h + 12);
  x.beginPath(); x.moveTo(sx, TL.top - 14); x.lineTo(sx + 9, TL.top - 10); x.lineTo(sx, TL.top - 6); x.fill();
  // barlines
  x.font = '500 10.5px Instrument Sans';
  x.textAlign = 'center';
  ed.timing.barlines.forEach((b, i) => {
    const bx = off + fwd(b) * z;
    if (bx < -20 || bx > w + 20) return;
    const sel = ed.selBar === i;
    x.fillStyle = sel ? '#fff' : accent;
    x.globalAlpha = sel ? 1 : 0.85;
    x.fillRect(bx - (sel ? 1.5 : 1), TL.top - 6, sel ? 3 : 2, TL.h + 12);
    x.globalAlpha = 1;
    x.fillStyle = sel ? '#fff' : 'rgba(255,255,255,0.55)';
    x.fillText(String(i + 1), bx, TL.top - 9);
  });
  // playhead
  const px = off + ed.timeline.xAt(ed.t) * z;
  x.fillStyle = '#ffffff';
  x.fillRect(px - 1, 6, 2, h - 10);
  x.beginPath(); x.arc(px, 6, 4, 0, Math.PI * 2); x.fill();
}
function followPlayhead() {
  const ed = S.ed, sc = $('#tl-scroll');
  if (!sc || ed.tlDragging) return;
  const px = stripToScreen(ed.timeline.xAt(ed.t));
  const w = sc.clientWidth;
  if (px > w * 0.8 || px < 0) sc.scrollLeft = Math.max(0, sc.scrollLeft + px - w * 0.3);
}

function setBars(bars, keepSel) {
  const ed = S.ed;
  ed.timing.barlines = bars;
  normalizeTiming(ed.timing);
  if (!keepSel) ed.selBar = null;
  changed();
  drawTimelineSize();
  renderInspectorSoon();
}
const renderInspectorSoon = debounce(() => S.ed && renderInspector(), 120);

// keep per-bar settings attached to the right bar when bars are added/removed
function shiftOverrides(fromIndex, delta) {
  const T = S.ed.timing, next = {};
  for (const [k, v] of Object.entries(T.overrides)) {
    const i = Number(k);
    if (delta < 0 && i === fromIndex) continue;
    next[i >= fromIndex ? i + delta : i] = v;
  }
  T.overrides = next;
}
// xs is a position in the original (printed) strip
function addBarAt(xs) {
  const ed = S.ed, bars = ed.timing.barlines;
  if (xs <= ed.timing.startX + 1 || xs >= ed.layout.width) return;
  if (bars.some((b) => Math.abs(b - xs) < 3)) { toast('There is already a barline there.'); return; }
  const idx = bars.filter((b) => b < xs).length;
  shiftOverrides(idx + 1, 1);
  if (ed.selMeasure != null && ed.selMeasure > idx) ed.selMeasure++;
  const next = [...bars, xs];
  ed.selBar = idx;
  setBars(next, true);
  $('#tl-remove').disabled = false;
}
function removeSelectedBar() {
  const ed = S.ed;
  if (ed.selBar == null) return;
  const i = ed.selBar;
  shiftOverrides(i + 1, -1);
  const next = ed.timing.barlines.filter((_, k) => k !== i);
  ed.selMeasure = null;
  setBars(next);
  $('#tl-remove').disabled = true;
  toast(`Barline ${i + 1} removed`);
}

function wireEditor() {
  const ed = S.ed;
  $('#title').addEventListener('input', (e) => {
    const old = ed.project.name;
    ed.project.name = e.target.value.trim() || 'Untitled';
    if (ed.look.title === old || !ed.look.title) ed.look.title = ed.project.name;
    saveSoon(); drawAll();
  });
  $('#title').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
  $('#play').onclick = () => (ed.playing ? stopPlayback() : startPlayback());
  $('#scrub').addEventListener('input', (e) => seek((Number(e.target.value) / 1000) * ed.timeline.duration));
  $('#safe-btn').onclick = () => { ed.safe = !ed.safe; $('#safe').classList.toggle('on', ed.safe); $('#safe-btn').classList.toggle('on', ed.safe); };
  $('#export').onclick = () => startExport();
  $('#tl-add').onclick = () => addBarAt(inv(ed.timeline.xAt(ed.t)));
  $('#tl-remove').onclick = () => removeSelectedBar();
  $('#tl-reset').onclick = () => {
    const prev = { bars: [...ed.timing.barlines], start: ed.timing.startX, ov: { ...ed.timing.overrides } };
    ed.timing.startX = ed.layout.startX;
    ed.timing.overrides = {};
    ed.selMeasure = null;
    setBars([...ed.layout.barlines]);
    toast('Barlines reset to the ones Legato found', {
      action: 'Undo', onAction: () => { if (S.ed !== ed) return; ed.timing.startX = prev.start; ed.timing.overrides = prev.ov; setBars(prev.bars); },
    });
  };

  const sc = $('#tl-scroll');
  sc.addEventListener('scroll', () => drawTimeline());
  sc.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { sc.scrollLeft += e.deltaY; e.preventDefault(); }
  }, { passive: false });
  const hit = (px) => {
    const z = tlZoom();
    let best = null, bd = 7;
    ed.timing.barlines.forEach((b, i) => { const d = Math.abs(TL.pad + fwd(b) * z - sc.scrollLeft - px); if (d < bd) { bd = d; best = { kind: 'bar', i }; } });
    const ds = Math.abs(TL.pad + fwd(ed.timing.startX) * z - sc.scrollLeft - px);
    if (ds < Math.min(bd, 8)) best = { kind: 'start' };
    return best;
  };
  let drag = null;
  sc.addEventListener('pointermove', (e) => {
    const r = sc.getBoundingClientRect();
    if (!drag) { sc.classList.toggle('grab', !!hit(e.clientX - r.left)); return; }
    const xs = inv(screenToStrip(e.clientX - r.left));
    const T = ed.timing;
    if (drag.kind === 'bar') {
      const lo = (drag.i > 0 ? T.barlines[drag.i - 1] : T.startX) + 2;
      const hi = (drag.i < T.barlines.length - 1 ? T.barlines[drag.i + 1] : ed.layout.width) - 2;
      T.barlines[drag.i] = clamp(xs, lo, hi);
    } else {
      T.startX = clamp(xs, 0, (T.barlines[0] ?? ed.layout.width) - 2);
    }
    drag.moved = true;
    rebuildTimeline({ rewarp: false });
    drawAll();
  });
  sc.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const r = sc.getBoundingClientRect();
    if (e.clientY - r.top > sc.clientHeight) return; // native scrollbar
    const px = e.clientX - r.left;
    const h = hit(px);
    if (h) {
      drag = { ...h, moved: false };
      ed.tlDragging = true;
      sc.setPointerCapture(e.pointerId);
      ed.selBar = h.kind === 'bar' ? h.i : null;
      $('#tl-remove').disabled = ed.selBar == null;
      drawTimeline();
      return;
    }
    ed.selBar = null;
    $('#tl-remove').disabled = true;
    const xs = screenToStrip(px);
    const mi = ed.timeline.measures.findIndex((m) => xs >= m.x0 && xs < m.x1);
    ed.selMeasure = mi >= 0 ? mi : null;
    seek(xs < fwd(ed.timing.startX) ? ed.timeline.tAt(xs) : (mi >= 0 ? ed.timeline.measures[mi].t0 : ed.timeline.tAt(xs)));
    renderInspector();
  });
  const endDrag = () => {
    if (!drag) return;
    ed.tlDragging = false;
    if (drag.moved) { changed(); renderInspectorSoon(); }
    drag = null;
  };
  sc.addEventListener('pointerup', endDrag);
  sc.addEventListener('pointercancel', endDrag);
  sc.addEventListener('dblclick', (e) => {
    const r = sc.getBoundingClientRect();
    if (hit(e.clientX - r.left)) return;
    addBarAt(inv(screenToStrip(e.clientX - r.left)));
  });

  ed.ro = new ResizeObserver(() => { sizeStage(); drawAll(); drawWave(); });
  ed.ro.observe($('#stage'));
  ed.ro.observe($('#tl'));
}

// editor keyboard shortcuts
document.addEventListener('keydown', (e) => {
  const ed = S.ed;
  if (!ed || S.view !== 'editor' || $('.modal-back')) return;
  const typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName) && document.activeElement.type !== 'range' && document.activeElement.type !== 'checkbox';
  if (typing) return;
  if (e.key === ' ') { e.preventDefault(); ed.playing ? stopPlayback() : startPlayback(); }
  else if ((e.key === 'Backspace' || e.key === 'Delete') && ed.selBar != null) { e.preventDefault(); removeSelectedBar(); }
  else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    e.preventDefault();
    // bar starts, plus the very end, are the stops
    const stops = [...ed.timeline.measures.map((m) => m.t0), ed.timeline.musicEnd];
    const eps = 0.005;
    const target = e.key === 'ArrowRight'
      ? stops.find((t) => t > ed.t + eps) ?? ed.timeline.duration
      : [...stops].reverse().find((t) => t < ed.t - eps) ?? 0;
    seek(target);
  } else if (e.key === 'Home') { e.preventDefault(); seek(0); }
  else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'e') { e.preventDefault(); startExport(); }
});

// ---------- export ----------
async function startExport() {
  const ed = S.ed;
  if (!ed || ed.exporting) return;
  stopPlayback();
  ed.exporting = true;
  const { w, h } = outputSize(ed.format, ed.quality);
  const ac = new AbortController();
  let closeModal = modal(`
    <div class="modal" role="dialog" aria-label="Exporting video">
      <h2>Recording your video</h2>
      <p id="x-label">Getting ready…</p>
      <div class="progress"><div id="x-bar"></div></div>
      <div class="progress-meta"><span id="x-frames">${w} × ${h} · ${ed.fps} fps</span><span id="x-eta"></span></div>
      <div class="modal-actions"><button class="btn" data-m="cancel">Cancel</button></div>
    </div>`, {
    cancel: () => {
      ac.abort();
      const b = $('.modal [data-m="cancel"]');
      if (b) { b.disabled = true; b.textContent = 'Cancelling…'; }
    },
  }, { dismissable: false });
  let fileId = null;
  try {
    const look = { ...ed.look };
    fileId = await api.exportFile.begin();
    const sink = { write: (position, data) => api.exportFile.write(fileId, position, data) };
    const res = await exportVideo({ sink,
      pdf: ed.pdf, layout: ed.layout, plan: ed.plan, look, width: w, height: h, fps: ed.fps,
      audio: ed.audio?.buffer || null, signal: ac.signal,
      onProgress: ({ p, label, frame, total, eta }) => {
        const bar = $('#x-bar'); if (!bar) return;
        bar.style.width = `${(p * 100).toFixed(1)}%`;
        $('#x-label').textContent = label;
        if (frame) $('#x-frames').textContent = `Frame ${frame.toLocaleString()} of ${total.toLocaleString()}`;
        $('#x-eta').textContent = eta != null ? `About ${Math.max(1, Math.round(eta))} s left` : '';
      },
    });
    $('#x-label') && ($('#x-label').textContent = 'Saving…');
    $('.modal [data-m="cancel"]')?.setAttribute('disabled', '');
    const item = await api.library.add(fileId, res.thumb, {
      title: ed.project.name, projectId: ed.project.id, format: ed.format, width: w, height: h, fps: ed.fps,
      duration: ed.timeline.duration, theme: ed.look.theme, audio: res.audio,
    });
    fileId = null; // now owned by the library
    closeModal();
    try { await refreshLists(); } catch { /* the list refreshes next time */ }
    closeModal = modal(`
      <div class="modal wide" role="dialog" aria-label="Video ready">
        <h2>Your video is ready</h2>
        <p>${esc(ed.project.name)} · ${w} × ${h} · ${fmtTime(ed.timeline.duration)}${res.audio ? ' · with audio' : ''}</p>
        <video class="done-video" src="media://library/${encodeURIComponent(item.id)}/video.mp4" controls autoplay muted></video>
        <div class="done-path">${item.exportPath ? `${icon('check', 'i-sm')}Saved to ${esc(item.exportPath.replace(/^\/Users\/[^/]+/, '~'))} and to your Library` : `Kept in your Library. The copy on your computer could not be saved: ${esc(item.exportError || 'unknown error')}`}</div>
        <div class="modal-actions">
          <button class="btn" data-m="reveal">${icon('finder', 'i-sm')}Show in Finder</button>
          <button class="btn" data-m="library">Open Library</button>
          <button class="btn btn-primary" data-m="close">Done</button>
        </div>
      </div>`, {
      reveal: () => api.library.reveal(item.id).catch(fail),
      library: (close) => { close(); go('library'); },
    });
  } catch (e) {
    if (fileId) api.exportFile.abort(fileId).catch(() => {});
    closeModal();
    if (e instanceof ExportCancelled || e?.name === 'ExportCancelled') toast('Export cancelled');
    else fail(e);
  } finally {
    ed.exporting = false;
  }
}

// ---------- boot ----------
async function boot() {
  if (location.search.includes('selftest')) {
    const m = await import('./selftest.js');
    return m.run();
  }
  await document.fonts.ready;
  if (location.search.includes('tour')) window.__tour = { S, go, openProject, createProject, startExport, seek, renderInspector, drawAll };
  try {
    S.settings = await api.settings.get();
    await refreshLists();
  } catch (e) { fail(e); }
  go('home');
  checkForUpdate();
}

async function checkForUpdate() {
  try {
    const u = await api.checkUpdate();
    if (!u?.newer || !u.url) return;
    const b = $('#update-banner');
    b.innerHTML = `<b>Legato ${esc(u.latest)} is ready</b><span>Click to download. You have ${esc(u.current)}.</span>`;
    b.hidden = false;
    b.onclick = () => api.openDownload(u.url).catch(fail);
  } catch { /* offline: try again next launch */ }
}
window.addEventListener('resize', () => { if (S.view === 'editor') drawWave(); });
boot();

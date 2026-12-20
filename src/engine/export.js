// Frame-by-frame export: every frame is drawn at its exact timestamp and
// encoded, so the video is perfectly smooth no matter how fast the computer is.

import {
  Output, Mp4OutputFormat, StreamTarget, CanvasSource, AudioBufferSource,
  getFirstEncodableVideoCodec, getFirstEncodableAudioCodec,
} from '../../node_modules/mediabunny/dist/bundles/mediabunny.mjs';
import { buildStripTiles, warpStrip } from './score.js';
import { drawFrame, scoreScale } from './render.js';

export class ExportCancelled extends Error {
  constructor() { super('Export cancelled'); this.name = 'ExportCancelled'; }
}

// `sink` receives the file: { write(position, Uint8Array) } — the app streams it to disk.
// `plan` comes from planScroll(): spacing warp, timeline and note positions.
export async function exportVideo({ pdf, layout, plan, look, width: W, height: H, fps, audio, onProgress, signal, sink }) {
  const { timeline } = plan;
  const report = (p, label, extra = {}) => onProgress?.({ p, label, ...extra });
  report(0, 'Rendering the score in high resolution');
  const k = scoreScale(layout, look, W, H);
  const base = await buildStripTiles(pdf, layout, k);
  const strip = warpStrip(base, plan.warp);
  for (const t of base.tiles) t.canvas.width = 0; // free the unspaced copy
  if (signal?.aborted) throw new ExportCancelled();

  const videoCodec = await getFirstEncodableVideoCodec(['avc', 'hevc'], { width: W, height: H });
  if (!videoCodec) throw new Error('This computer cannot encode MP4 video at this size. Try a smaller size such as 1080p.');
  const bitrate = Math.min(80e6, Math.round(W * H * fps * 0.12));

  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { alpha: false });

  const total = Math.ceil(timeline.duration * fps);
  let pending = Promise.resolve();
  const writable = new WritableStream({
    write(chunk) {
      // copy: the encoder may reuse its buffer after this returns
      pending = sink.write(chunk.position, chunk.data.slice());
      return pending;
    },
  });
  // 'reserve' keeps the index at the front of the file (plays instantly when
  // uploaded) while the frames stream straight to disk.
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: 'reserve' }),
    target: new StreamTarget(writable, { chunked: true, chunkSize: 8 * 2 ** 20 }),
  });
  const video = new CanvasSource(canvas, { codec: videoCodec, bitrate, keyFrameInterval: 2, latencyMode: 'quality' });
  output.addVideoTrack(video, { frameRate: fps, maximumPacketCount: total + 4 });

  let audioSrc = null;
  if (audio) {
    const ac = await getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: Math.min(2, audio.numberOfChannels), sampleRate: audio.sampleRate });
    if (ac) {
      audioSrc = new AudioBufferSource({ codec: ac, bitrate: 192e3 });
      const len = Math.min(audio.duration, timeline.duration);
      output.addAudioTrack(audioSrc, { maximumPacketCount: Math.ceil((len * audio.sampleRate) / 960) + 64 });
    }
  }
  output.setMetadataTags({ title: look.title || 'Score', comment: 'Made with Legato' });
  await output.start();

  const scene = { layout: plan.layoutW, strip, timeline, look, notes: plan.notes };
  const started = performance.now();

  // audio is fed in one-second pieces alongside the frames so both tracks stay interleaved
  let audioFed = 0;
  const audioLen = audio ? Math.min(audio.duration, timeline.duration) : 0;
  const feedAudio = async (until) => {
    while (audioSrc && audioFed < Math.min(until, audioLen)) {
      const end = Math.min(audioLen, audioFed + 1);
      await audioSrc.add(sliceAudio(audio, audioFed, end));
      audioFed = end;
    }
  };

  try {
    for (let i = 0; i < total; i++) {
      if (signal?.aborted) throw new ExportCancelled();
      const t = i / fps;
      drawFrame(ctx, W, H, t, scene);
      await video.add(t, 1 / fps, i % (fps * 2) === 0 ? { keyFrame: true } : undefined);
      await feedAudio(t + 1);
      if (i % 6 === 0 || i === total - 1) {
        const el = (performance.now() - started) / 1000;
        const done = (i + 1) / total;
        report(0.03 + done * 0.95, 'Recording frames', { frame: i + 1, total, eta: done > 0.02 ? (el / done) * (1 - done) : null });
      }
    }
    await feedAudio(Infinity);
    report(0.99, 'Finishing the file');
    await output.finalize();
    await pending;
  } catch (err) {
    try { await output.cancel(); } catch { /* already closed */ }
    throw err;
  }

  // thumbnail one second into the music
  const tw = 480, th = Math.round((H / W) * tw);
  const tc = document.createElement('canvas');
  tc.width = tw; tc.height = th;
  drawFrame(ctx, W, H, Math.min(timeline.duration - 0.7, timeline.musicStart + 1.5), scene);
  tc.getContext('2d').drawImage(canvas, 0, 0, tw, th);
  const thumb = tc.toDataURL('image/jpeg', 0.82);
  canvas.width = canvas.height = 0;
  report(1, 'Done');
  return { thumb, codec: videoCodec, audio: !!audioSrc };
}

function sliceAudio(buf, t0, t1) {
  const sr = buf.sampleRate;
  const a = Math.floor(t0 * sr), b = Math.min(buf.length, Math.floor(t1 * sr));
  const ch = Math.min(2, buf.numberOfChannels);
  const out = new AudioBuffer({ length: Math.max(1, b - a), numberOfChannels: ch, sampleRate: sr });
  for (let c = 0; c < ch; c++) out.copyToChannel(buf.getChannelData(c).subarray(a, b), c);
  return out;
}

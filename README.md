# Legato

Turns a PDF score into a smooth, side-scrolling video for Instagram Reels, YouTube or anywhere else.

## Using it

1. Open Legato and drop a PDF score on the window (or click **Choose PDF**).
2. Legato finds every line of music and every barline, and joins the lines into one long strip.
3. Set the tempo: pick which note gets the beat and the BPM (the score's own marking is shown as a hint). Use **Tap** to tap the tempo, or type a length in **Fit music to** (for example `1:32`) to match a recording.
4. Optional: **Add backing track or recording**. Click the waveform where bar 1 starts (or press **Tap downbeat** and tap on beat 1). The video then starts with the track and stays in sync.
5. Pick a format (Reel 9:16, YouTube 16:9, Square, Feed 4:5) and a look (Studio, Paper, Night, Green screen).
6. Press **Export video**. The video is saved to `Movies/Legato` and kept in the in-app **Library**.

### Smooth and in time
- **Bar spacing: Even** (the default) re-spaces every bar so its width matches how long it lasts. A whole-note bar gets as much room as a busy bar of the same length, so the score glides at one constant speed and every barline still passes the playhead exactly on its downbeat. Only the empty space between notes is stretched or squeezed; notes and text keep their shape. Choose **As printed** to keep the page's own spacing.
- **Note highlight** colours the note under the playhead. Gold by default; pick another pinned colour or any colour with **+** (saved for next time, right-click to remove).

### Making it exact
- **Bar by bar** mode pins every barline to the moment its downbeat happens, so each bar takes exactly its beats. Wide bars move a little faster than narrow ones, so the music under the playhead is always the music being played.
- The **Bars** strip under the preview shows every barline Legato found. Drag one to move it, double-click to add one, select one and press Delete to remove it. The green flag is where bar 1 starts.
- Click a bar to select it. You can then give it a different number of beats (pickup bars, multi-bar rests) or a tempo change from that bar on.

### Keyboard
Space play/pause · ← → previous/next bar · Home back to start · ⌘E export · Delete removes the selected barline

### Deleting videos
In the Library, the trash icon removes a video. You get 6 seconds to undo, and after that it goes to the macOS Trash (recoverable). The copy in `Movies/Legato` is not touched.

## Sending it to someone else

Send `dist/Legato-1.0.0-universal.dmg` (works on Apple Silicon and Intel Macs, macOS 12 or newer).

The app is not signed with a paid Apple developer certificate, so the first time it is opened macOS will block it:
1. Open the .dmg and drag **Legato** into **Applications**.
2. Double-click Legato. macOS says it cannot be verified. Click **Done** (not Move to Trash).
3. Open **System Settings → Privacy & Security**, scroll down, and click **Open Anyway** next to the Legato message. Confirm with your password.
4. From then on it opens normally.

## Updates

On launch Legato checks GitHub for a newer release and shows a "Legato x.y is ready" banner in the sidebar with a download link. Set the repository in `package.json` → `legato.updateRepo` (for example `yourname/legato`), then publish each new version as a GitHub release with the `.dmg` attached (`npm run dist` builds it). Installing still means opening the new .dmg and replacing the app: fully automatic updates on macOS need an Apple Developer ID certificate.

## Development

```bash
npm install
npm start            # run the app
LEGATO_SELFTEST_PDF=/path/to/score.pdf LEGATO_SELFTEST_OUT=/tmp npm run selftest   # analyse + export test
npm run dist         # build dist/*.dmg and *.zip (universal Mac)
```

Code map: `main.js` (window, files, library), `preload.js` (bridge), `src/app.js` (all screens), `src/engine/score.js` (staff and barline detection, strip), `src/engine/timeline.js` (tempo to scroll position), `src/engine/render.js` (draws one frame, shared by preview and export), `src/engine/export.js` (frame-by-frame H.264/AAC MP4 encoding with WebCodecs via mediabunny).

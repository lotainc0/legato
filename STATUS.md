# Status

Updated 2026-12-19 (v1.1.0).

## Done (v1.0.0)
- PDF to continuous strip: staff, system and barline detection; repeated clef/key headers trimmed. On the test score (Caravan, alto sax, 2 pages) it found all 10 systems and all 60 barlines, checked bar by bar against the PDF.
- Bar-by-bar timing (monotone cubic, no speed jolts) or steady speed; tempo hint read from the PDF text; tap tempo; fit to length; per-bar beats and tempo changes; editable barlines.
- Optional audio track with downbeat marking (waveform click or tap), muxed into the MP4.
- Export: frame-by-frame H.264 + AAC MP4, 720p/1080p/4K, 30/60 fps, streamed to disk, index at the front of the file. Reel 1080x1920 60 fps of a 55 s piece encodes in about 14 s on an M-series Mac.
- Library of exported versions with hover preview, Show in Finder, Save a copy, and delete with 6 s undo (then macOS Trash). Copy also saved to Movies/Legato (folder changeable).
- Universal macOS build (dmg + zip), unsigned.

## Done (v1.1.0)
- Even bar spacing (default): each bar is re-spaced so its width matches its length in time, by stretching or squeezing only empty columns; notes are never resized and text is protected. On Caravan the scroll speed is exactly constant (min = max = 130 pt/s, measured every frame), versus a 6x swing with printed spacing, and every barline still lands on its downbeat (error 0.0000 pt). "As printed" remains as an option.
- Current-note highlight (default on): the note under the playhead is recoloured with a soft glow. Gold by default, 5 more pinned colours, any custom colour via +, saved custom colours (right-click to remove).
- Update check: on launch the app asks GitHub for the latest release of `package.json` → `legato.updateRepo` and shows a download banner. Repo: github.com/lotainc0/legato (public), release v1.1.0 published with the .dmg and .zip. Verified: the packaged app reads the release (up to date at 1.1.0), and a build faked as 1.0.0 shows the "Legato 1.1.0 is ready" banner.

## Done (v1.1.1)
- Highlight now catches whole and half rests (flat blocks in the staff with clear space either side), lights each bar's first note or rest from its barline (beat 1) instead of when the playhead reaches the notehead, no longer treats the thick final barline as a note, and colours only ink joined to the note (tempo text is left alone). Checked on Caravan frames: bars 2, 3, 10, 16, 31, 45, 54, 59, 60.
- Selftest: `LEGATO_FRAMES=10,31:0.05` renders frames with the playhead at a fraction of those bars into `<out>/frames.png`.

## Not verified
- Scores with several staves per system (piano, ensemble), scanned PDFs, and repeats/D.S. (repeats are not unrolled: the strip plays the page in written order).
- The Intel half of the universal build (only run on Apple Silicon).
- Real backing tracks (tested with a generated click track).

## Next ideas
- Score editing inside the app (owner's idea; the brother writes his own scores by ear). Repeats/codas not needed for now (owner, 2026-12-19).

## Waiting on owner
- Feedback from the owner's brother after a real Reel.
- Whether to buy an Apple Developer ID ($99/yr) for silent auto-updates and no Gatekeeper warning.

# Agents

Read STATUS.md first and keep it current with every change.

- Run `LEGATO_SELFTEST_PDF=<score.pdf> LEGATO_SELFTEST_OUT=<dir> npm run selftest` after touching `src/engine/*`: it analyses the PDF, measures scroll speed (printed vs even), checks barlines hit their downbeats, and exports a Reel. Log: `<dir>/selftest.log`.
- Releases: bump `version` in package.json, `npm run dist`, then `gh release create v<version>` with the .dmg and .zip. Installed apps find it through `legato.updateRepo`.
- Preview and export share `drawFrame` in `src/engine/render.js`; keep them shared.
- All strip geometry is stored in PDF points so the preview and the export never disagree. Do not store pixel values in `layout`.
- If barline detection changes, bump `LAYOUT_VERSION` in `src/app.js` so saved projects are re-analysed.
- Test-only IPC (`selftest:*`) exists only when `LEGATO_SELFTEST` is set; keep it that way.

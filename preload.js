const { contextBridge, ipcRenderer } = require('electron');

const call = async (name, ...args) => {
  const r = await ipcRenderer.invoke(name, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

contextBridge.exposeInMainWorld('legato', {
  platform: process.platform,
  choosePdf: () => call('pdf:choose'),
  chooseAudio: () => call('audio:choose'),
  checkUpdate: () => call('app:checkUpdate'),
  openDownload: (url) => call('app:openDownload', url),
  projects: {
    list: () => call('projects:list'),
    create: (name, pdf) => call('projects:create', { name, pdf }),
    open: (id) => call('projects:open', id),
    save: (p) => call('projects:save', p),
    thumb: (id, dataUrl) => call('projects:thumb', id, dataUrl),
    setAudio: (id, audio) => call('projects:setAudio', id, audio),
    trash: (id) => call('projects:trash', id),
  },
  onFlush: (fn) => ipcRenderer.on('app:flush', async () => { try { await fn(); } finally { ipcRenderer.send('app:flushed'); } }),
  exportFile: {
    begin: () => call('export:begin'),
    write: (id, position, data) => call('export:write', id, position, data),
    abort: (id) => call('export:abort', id),
  },
  library: {
    list: () => call('library:list'),
    add: (id, thumb, meta) => call('library:add', { id, thumb, meta }),
    trash: (id) => call('library:trash', id),
    reveal: (id) => call('library:reveal', id),
    saveAs: (id) => call('library:saveAs', id),
  },
  settings: {
    get: () => call('settings:get'),
    chooseExportDir: () => call('settings:chooseExportDir'),
    update: (patch) => call('settings:update', patch),
    revealExportDir: () => call('settings:revealExportDir'),
  },
  selftest: {
    readFile: (p) => call('selftest:readFile', p),
    writeFile: (p, d) => call('selftest:writeFile', p, d),
    done: (code) => call('selftest:done', code),
  },
});

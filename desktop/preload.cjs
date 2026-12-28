const { contextBridge, ipcRenderer } = require('electron');

const call = (name) => (...args) => ipcRenderer.invoke(name, ...args);

contextBridge.exposeInMainWorld('desktop', {
  store: { list: call('list'), read: call('read'), write: call('write'), remove: call('remove') },
  info: call('info'),
  recallKey: call('recall-key'),
  rememberKey: call('remember-key'),
  forgetKey: call('forget-key'),
  setLook: call('set-look'),
  chooseFolder: call('choose-folder'),
  openFolder: call('open-folder'),
  exportFile: call('export-file'),
  importFile: call('import-file'),
  onCommand: (fn) => ipcRenderer.on('command', (_e, name) => fn(name)),
  // 閉じる前に、書きかけの文章を保存し終えるまで待ってもらう。
  onClosing: (fn) => ipcRenderer.on('closing', async () => ipcRenderer.send('ready-to-close', await fn())),
});

import { app, BrowserWindow, Menu, dialog, ipcMain, net, protocol, safeStorage, session, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FolderStore } from './store.js';

const PAGES = path.join(import.meta.dirname, '../app');
const ORIGIN = 'meguri://app';

// 動作確認用に、設定と日記の置き場所を丸ごと差し替えられるようにしておく。
if (process.env.MEGURI_USER_DATA) app.setPath('userData', path.resolve(process.env.MEGURI_USER_DATA));

if (process.platform === 'linux') {
  // Wayland（GNOME など）で日本語入力を使うため。
  app.commandLine.appendSwitch('enable-wayland-ime');
  app.commandLine.appendSwitch('wayland-text-input-version', '3');
}

// オフライン専用。Chromium 自身が裏で行う通信（スペルチェック辞書の取得など）も含めて、
// 名前解決の段階で全部失敗させる。
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
app.commandLine.appendSwitch('no-proxy-server');

protocol.registerSchemesAsPrivileged([{ scheme: 'meguri', privileges: { standard: true, secure: true } }]);

let win = null;
let store = null;
let config = {};
let quitting = false;

const configFile = () => path.join(app.getPath('userData'), 'config.json');

function loadConfig() {
  try {
    config = JSON.parse(fs.readFileSync(configFile(), 'utf8'));
  } catch {
    config = {};
  }
  store = new FolderStore(config.dir || path.join(app.getPath('userData'), 'diary'));
}

function saveConfig(changes) {
  config = { ...config, ...changes };
  fs.mkdirSync(path.dirname(configFile()), { recursive: true });
  fs.writeFileSync(configFile(), JSON.stringify(config, null, 2), { mode: 0o600 });
}

// 鍵の記憶には OS のキーチェーンを使う。Linux でキーリングがないと実質平文になるので使わない。
function canRemember() {
  if (!safeStorage.isEncryptionAvailable()) return false;
  return process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text';
}

const handlers = {
  list: () => store.list(),
  read: (name) => store.read(name),
  write: (name, raw) => store.write(name, String(raw)),
  remove: (name) => store.remove(name),

  info: () => ({
    dir: store.dir,
    canRemember: canRemember(),
    remembered: Boolean(config.key),
    look: config.look ?? {},
    version: app.getVersion(),
  }),

  'recall-key'() {
    if (!config.key || !canRemember()) return null;
    try {
      return safeStorage.decryptString(Buffer.from(config.key, 'base64'));
    } catch {
      return null; // 読めなければパスワードを聞けばよい
    }
  },
  'remember-key'(key) {
    if (canRemember()) saveConfig({ key: safeStorage.encryptString(key).toString('base64') });
  },
  'forget-key': () => saveConfig({ key: undefined }),
  'set-look': (look) => saveConfig({ look: { font: String(look.font), size: String(look.size) } }),

  // 戻り値: null = 変更なし / 'moved' = 日記ごと引っ越した / 'switched' = 別の日記（または空）に切り替えた
  async 'choose-folder'() {
    const picked = await dialog.showOpenDialog(win, {
      title: '日記の保存先', buttonLabel: 'ここにする', properties: ['openDirectory', 'createDirectory'],
    });
    const dir = picked.filePaths[0];
    if (picked.canceled || path.resolve(dir) === path.resolve(store.dir)) return null;

    const next = new FolderStore(dir);
    let result = 'switched';
    if ((await next.read('vault.json')) === null) {
      if (fs.readdirSync(dir).some((f) => !f.startsWith('.'))) return 'not-empty';
      const vault = await store.read('vault.json');
      if (vault !== null) {
        // 元のフォルダは念のため残す。vault.json は、日記を全部写し終えてから置く。
        for (const [name, raw] of await store.list()) await next.write(name, raw);
        await next.write('vault.json', vault);
        result = 'moved';
      }
    }
    store = next;
    saveConfig({ dir, ...(result === 'switched' ? { key: undefined } : {}) });
    return result;
  },
  async 'open-folder'() {
    fs.mkdirSync(store.dir, { recursive: true });
    await shell.openPath(store.dir);
  },

  async 'export-file'(text) {
    const picked = await dialog.showSaveDialog(win, {
      title: '日記を書き出す（暗号化されません）',
      defaultPath: path.join(app.getPath('documents'), 'meguri-export.md'),
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (picked.canceled) return false;
    fs.writeFileSync(picked.filePath, String(text), { mode: 0o600 });
    return true;
  },
  async 'import-file'() {
    const picked = await dialog.showOpenDialog(win, {
      title: '日記を取り込む', filters: [{ name: 'テキスト', extensions: ['md', 'txt'] }], properties: ['openFile'],
    });
    return picked.canceled ? null : fs.readFileSync(picked.filePaths[0], 'utf8');
  },
};

function buildMenu() {
  const mac = process.platform === 'darwin';
  const cmd = (label, accelerator, name) => ({ label, accelerator, click: () => win?.webContents.send('command', name) });
  const line = { type: 'separator' };
  const settings = cmd('設定…', 'CmdOrCtrl+,', 'settings');
  const lock = cmd('鍵をかける', 'CmdOrCtrl+L', 'lock');
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    mac
      ? {
        label: app.name,
        submenu: [
          { role: 'about', label: 'Meguri について' }, line, settings, lock, line,
          { role: 'hide', label: 'Meguri を隠す' }, { role: 'hideOthers', label: 'ほかを隠す' }, line,
          { role: 'quit', label: 'Meguri を終了' },
        ],
      }
      : { label: 'ファイル', submenu: [settings, lock, line, { role: 'quit', label: '終了' }] },
    {
      label: '編集',
      submenu: [
        { role: 'undo', label: '取り消す' }, { role: 'redo', label: 'やり直す' }, line,
        { role: 'cut', label: '切り取り' }, { role: 'copy', label: 'コピー' }, { role: 'paste', label: '貼り付け' },
        { role: 'selectAll', label: 'すべて選択' }, line, cmd('検索', 'CmdOrCtrl+F', 'search'),
      ],
    },
    {
      label: 'ページ',
      submenu: [
        cmd('今日', 'CmdOrCtrl+T', 'today'), cmd('前の日', 'CmdOrCtrl+[', 'prev'), cmd('次の日', 'CmdOrCtrl+]', 'next'), line,
        { role: 'togglefullscreen', label: 'フルスクリーン' },
      ],
    },
    ...(mac ? [{ role: 'windowMenu', label: 'ウインドウ' }] : []),
  ]));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1020, height: 780, minWidth: 720, minHeight: 520,
    title: 'Meguri',
    icon: process.platform === 'darwin' ? undefined : path.join(PAGES, 'icon.png'),
    webPreferences: { preload: path.join(import.meta.dirname, 'preload.cjs'), spellcheck: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  let ready = false;
  win.on('close', (e) => {
    if (ready || win.webContents.isCrashed()) return;
    e.preventDefault();
    win.webContents.send('closing');
  });
  const onReady = async (_e, saved) => {
    if (!saved) {
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning', message: '保存できていない文章があります',
        detail: '保存先のフォルダを確認してください。このまま閉じると、直前に書いた分は失われます。',
        buttons: ['戻る', '保存せずに閉じる'], defaultId: 0, cancelId: 0,
      });
      if (response === 0) {
        quitting = false;
        return;
      }
    }
    ready = true;
    if (quitting) app.quit();
    else win.close();
  };
  ipcMain.on('ready-to-close', onReady);
  win.on('closed', () => {
    ipcMain.off('ready-to-close', onReady);
    win = null;
  });
  win.loadURL(`${ORIGIN}/index.html`);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore();
    win?.focus();
  });
  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

  // ここで await すると、Electron の起動がこのファイルの読み込み完了を待って固まる。
  app.whenReady().then(start);
}

function start() {
  loadConfig();

  protocol.handle('meguri', (req) => {
    const file = path.join(PAGES, path.normalize(decodeURIComponent(new URL(req.url).pathname)));
    if (!file.startsWith(PAGES + path.sep)) return new Response(null, { status: 404 });
    return net.fetch(pathToFileURL(file).href);
  });
  // 画面から外部への通信も、種類を問わず止める。
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_details, done) => done({ cancel: true }),
  );
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, done) => done(false));
  session.defaultSession.setSpellCheckerEnabled(false);

  for (const [name, fn] of Object.entries(handlers)) ipcMain.handle(name, (_e, ...args) => fn(...args));
  buildMenu();
  createWindow();
  app.on('activate', () => { if (!win) createWindow(); });
}

// 日記フォルダの読み書き。暗号化は画面側（app/vault.js）で済んでいて、ここは暗号文だけを扱う。

import fs from 'node:fs/promises';
import path from 'node:path';

const NAME = /^(vault|entries\/(\d{4})\/\2-\d{2}-\d{2})\.json$/;

export class FolderStore {
  constructor(dir) { this.dir = dir; }

  file(name) {
    if (typeof name !== 'string' || !NAME.test(name)) throw new Error('bad file name');
    return path.join(this.dir, name);
  }

  async list() {
    const out = new Map();
    const root = path.join(this.dir, 'entries');
    const years = await fs.readdir(root).catch(ignoreMissing([]));
    for (const year of years.filter((y) => /^\d{4}$/.test(y))) {
      const names = (await fs.readdir(path.join(root, year))).map((f) => `entries/${year}/${f}`).filter((n) => NAME.test(n));
      for (const [i, raw] of (await Promise.all(names.map((n) => this.read(n)))).entries()) {
        if (raw !== null) out.set(names[i], raw);
      }
    }
    return out;
  }

  read(name) { return fs.readFile(this.file(name), 'utf8').catch(ignoreMissing(null)); }

  // 書き込み途中で落ちても元のファイルが壊れないよう、別名で書いてから置き換える。
  async write(name, raw) {
    const file = this.file(name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = path.join(path.dirname(file), `.${path.basename(file)}.tmp`);
    const handle = await fs.open(tmp, 'w', 0o600);
    try {
      await handle.writeFile(raw);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tmp, file);
  }

  remove(name) { return fs.rm(this.file(name), { force: true }); }
}

const ignoreMissing = (value) => (e) => {
  if (e.code === 'ENOENT') return value;
  throw e;
};

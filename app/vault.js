// 日記の暗号化と読み書き。ファイルの読み書きは store として外から渡す。
//
//   vault.json                      パスワードで包んだデータ鍵
//   entries/2026/2026-12-28.json    1日分の日記（AES-256-GCM）
//
// store は { list(), read(name), write(name, raw), remove(name) }。すべて非同期で、中身は文字列。

import { isValidDate } from './dates.js';

export const META = 'vault.json';
export const MERGE_MARK = '――― 別の場所で書いた分 ―――';
const ITERATIONS = 600_000;
const ENTRY_NAME = /^entries\/(\d{4})\/(\1-\d{2}-\d{2})\.json$/;

const utf8 = new TextEncoder();
const subtle = globalThis.crypto.subtle;
const random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));

export class VaultError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export const fromBase64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export const entryName = (date) => {
  if (!isValidDate(date)) throw new VaultError('bad-date');
  return `entries/${date.slice(0, 4)}/${date}.json`;
};
export function entryDate(name) {
  const date = ENTRY_NAME.exec(name)?.[2];
  return date && isValidDate(date) ? date : null;
}

const importKey = (raw) => subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

// aad に日付などを入れておくと、別の日のファイルとすり替えられたときに気づける。
async function seal(key, bytes, aad) {
  const iv = random(12);
  const data = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8.encode(aad) }, key, bytes);
  return { iv: toBase64(iv), data: toBase64(new Uint8Array(data)) };
}
async function unseal(key, box, aad) {
  const params = { name: 'AES-GCM', iv: fromBase64(box.iv), additionalData: utf8.encode(aad) };
  return new Uint8Array(await subtle.decrypt(params, key, fromBase64(box.data)));
}

async function passwordKey(password, { salt, iterations }) {
  const base = await subtle.importKey('raw', utf8.encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: fromBase64(salt), iterations },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

export function mergeTexts(theirs, mine) {
  if (mine.includes(theirs)) return mine;
  if (theirs.includes(mine)) return theirs;
  return `${theirs}\n\n${MERGE_MARK}\n${mine}`;
}

export class Vault {
  constructor(store) {
    this.store = store;
    this.queue = Promise.resolve();
    this.#clear();
  }

  #clear() {
    this.key = null;
    this.rawKey = null;
    this.entries = new Map(); // date -> { text, updatedAt }
    this.seen = new Map(); // date -> 最後に読み書きしたファイルの中身
    this.unreadable = [];
  }

  get isOpen() { return this.key !== null; }

  // 保存と読み直しが混ざらないよう、1つずつ順番に行う。
  exclusive(job) {
    const run = this.queue.then(job);
    this.queue = run.catch(() => {});
    return run;
  }

  async exists() { return (await this.store.read(META)) !== null; }

  async create(password) {
    if (await this.exists()) throw new VaultError('already-exists');
    await this.#useKey(random(32));
    await this.setPassword(password);
  }

  // 日記本体はデータ鍵で暗号化してあるので、パスワード変更は鍵を包み直すだけで済む。
  async setPassword(password) {
    if (!this.isOpen) throw new VaultError('locked');
    if (!password) throw new VaultError('empty-password');
    const kdf = { name: 'PBKDF2-SHA256', iterations: ITERATIONS, salt: toBase64(random(16)) };
    const key = await seal(await passwordKey(password, kdf), this.rawKey, 'meguri-key');
    const check = await seal(this.key, utf8.encode('ok'), 'meguri-check');
    await this.store.write(META, JSON.stringify({ format: 'meguri', version: 1, kdf, key, check }, null, 2));
  }

  static parseMeta(raw) {
    try {
      const meta = JSON.parse(raw);
      if (meta.format === 'meguri' && meta.version === 1) return meta;
    } catch { /* 下で投げる */ }
    throw new VaultError('bad-vault');
  }

  async unlock(password) {
    const meta = Vault.parseMeta(await this.store.read(META));
    const wrapping = await passwordKey(password, meta.kdf);
    let raw;
    try {
      raw = await unseal(wrapping, meta.key, 'meguri-key');
    } catch {
      throw new VaultError('wrong-password');
    }
    await this.#useKey(raw);
    await this.refresh();
  }

  // 「この端末では自動で開く」用。鍵がこの日記のものか確かめてから使う。
  async unlockWithKey(raw) {
    const meta = await this.store.read(META);
    await this.#useKey(raw);
    if (!(await this.owns(meta))) {
      this.#clear();
      throw new VaultError('wrong-key');
    }
    await this.refresh();
  }

  // この vault.json は、いま開いている日記と同じ鍵のものか。
  async owns(rawMeta) {
    try {
      await unseal(this.key, Vault.parseMeta(rawMeta).check, 'meguri-check');
      return true;
    } catch {
      return false;
    }
  }

  async #useKey(raw) {
    this.rawKey = raw;
    this.key = await importKey(raw);
  }

  lock() { return this.exclusive(() => this.#clear()); }

  async sealText(text, label) { return seal(this.key, utf8.encode(text), label); }
  async unsealText(box, label) { return new TextDecoder().decode(await unseal(this.key, box, label)); }

  async decode(date, raw) {
    const entry = JSON.parse(await this.unsealText(JSON.parse(raw), date));
    return { text: String(entry.text), updatedAt: String(entry.updatedAt) };
  }

  // 保存先を読み直す。フォルダを外から差し替えた場合の変更もここで拾う。
  refresh() { return this.exclusive(() => this.reload()); }

  // exclusive の中から呼ぶ版。
  async reload() {
    if (!this.isOpen) throw new VaultError('locked');
    const files = await this.store.list();
    const found = new Set();
    this.unreadable = [];
    await Promise.all([...files].map(async ([name, raw]) => {
      const date = entryDate(name);
      if (!date) return;
      found.add(date);
      if (raw === this.seen.get(date)) return;
      try {
        this.entries.set(date, await this.decode(date, raw));
        this.seen.set(date, raw);
      } catch {
        this.unreadable.push(date);
        this.entries.delete(date);
        this.seen.delete(date);
      }
    }));
    for (const date of [...this.entries.keys()]) if (!found.has(date)) this.#forget(date);
  }

  #forget(date) {
    this.entries.delete(date);
    this.seen.delete(date);
  }

  save(date, text) { return this.exclusive(() => this.#save(date, text)); }

  // 前回見たときからファイルが変わっていたら（別のPCからコピーした等）両方の文章を残す。
  async #save(date, text) {
    if (!this.isOpen) throw new VaultError('locked');
    const name = entryName(date);
    const raw = await this.store.read(name);
    let merged = false;
    if (raw !== null && raw !== this.seen.get(date)) {
      let theirs;
      try {
        theirs = (await this.decode(date, raw)).text;
      } catch {
        throw new VaultError('unreadable-entry'); // 読めないファイルは上書きしない
      }
      const both = mergeTexts(theirs, text);
      merged = both !== text;
      text = both;
    }
    if (!text.trim()) {
      await this.store.remove(name);
      this.#forget(date);
      return { entry: null, merged };
    }
    const entry = { text, updatedAt: new Date().toISOString() };
    const out = JSON.stringify(await this.sealText(JSON.stringify(entry), date));
    await this.store.write(name, out);
    this.entries.set(date, entry);
    this.seen.set(date, out);
    return { entry, merged };
  }

  // 書き出し・取り込みは「# 2026-12-28」を見出しにした普通のテキスト（Markdown）。
  exportText() {
    return [...this.entries]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([date, { text }]) => `# ${date}\n\n${text.replace(/^(\\*# \d{4}-\d{2}-\d{2}\s*)$/gm, '\\$1')}\n`)
      .join('\n');
  }

  async importText(source) {
    const parsed = new Map();
    let date = null;
    for (const line of source.replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const head = /^# (\d{4}-\d{2}-\d{2})\s*$/.exec(line)?.[1];
      if (head && isValidDate(head)) {
        date = head;
        if (!parsed.has(date)) parsed.set(date, []);
      } else if (date) {
        parsed.get(date).push(line.replace(/^\\(\\*# \d{4}-\d{2}-\d{2}\s*)$/, '$1'));
      }
    }
    let count = 0;
    for (const [day, lines] of parsed) {
      const text = lines.join('\n').replace(/^\n+|\s+$/g, '');
      const old = this.entries.get(day)?.text ?? '';
      if (!text || old.includes(text)) continue;
      await this.save(day, old ? `${old}\n\n${text}` : text);
      count++;
    }
    return count;
  }
}

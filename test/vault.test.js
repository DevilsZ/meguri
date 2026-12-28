import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault, MERGE_MARK, entryName } from '../app/vault.js';
import { FolderStore } from '../desktop/store.js';

async function fresh(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meguri-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const v = new Vault(new FolderStore(dir));
  await v.create('ひみつ');
  return v;
}
async function reopen(v, password = 'ひみつ') {
  const w = new Vault(new FolderStore(v.store.dir));
  await w.unlock(password);
  return w;
}

test('書いて、開き直して、読める', async (t) => {
  const v = await fresh(t);
  await v.save('2025-12-28', '大掃除をした。');
  assert.equal((await reopen(v)).entries.get('2025-12-28').text, '大掃除をした。');
});

test('ファイルに平文が残らない', async (t) => {
  const v = await fresh(t);
  await v.save('2025-12-28', 'secret-text');
  const files = fs.readdirSync(v.store.dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  assert.equal(files.length, 2);
  for (const f of files) assert.ok(!fs.readFileSync(path.join(f.parentPath, f.name), 'utf8').includes('secret-text'));
});

test('違うパスワードでは開かない', async (t) => {
  const v = await fresh(t);
  await assert.rejects(reopen(v, 'ちがう'), { code: 'wrong-password' });
});

test('既存の日記を作り直しで上書きしない', async (t) => {
  const v = await fresh(t);
  await assert.rejects(new Vault(v.store).create('x'), { code: 'already-exists' });
});

test('パスワードを変えても日記は読める', async (t) => {
  const v = await fresh(t);
  await v.save('2025-01-01', '初詣');
  await v.setPassword('new');
  await assert.rejects(reopen(v), { code: 'wrong-password' });
  assert.equal((await reopen(v, 'new')).entries.get('2025-01-01').text, '初詣');
});

test('記憶した鍵で開ける。別の日記の鍵では開かない', async (t) => {
  const v = await fresh(t);
  const w = new Vault(v.store);
  await w.unlockWithKey(v.rawKey);
  const other = new Vault(v.store);
  await assert.rejects(other.unlockWithKey((await fresh(t)).rawKey), { code: 'wrong-key' });
  assert.equal(other.isOpen, false);
});

test('空にすると日記が消える', async (t) => {
  const v = await fresh(t);
  await v.save('2025-01-01', 'a');
  assert.equal((await v.save('2025-01-01', ' \n')).entry, null);
  assert.equal((await reopen(v)).entries.size, 0);
});

test('続けて保存しても最後の文章が残る', async (t) => {
  const v = await fresh(t);
  await Promise.all(['あ', 'あい', 'あいう'].map((s) => v.save('2025-01-01', s)));
  assert.equal((await reopen(v)).entries.get('2025-01-01').text, 'あいう');
});

test('知らないうちに変わったファイルは上書きせず両方残す', async (t) => {
  const a = await fresh(t);
  await a.save('2025-01-01', '元の文');
  const b = await reopen(a);
  await b.save('2025-01-01', 'Bで書いた');
  const { entry, merged } = await a.save('2025-01-01', 'Aで書いた');
  assert.ok(merged);
  assert.equal(entry.text, `Bで書いた\n\n${MERGE_MARK}\nAで書いた`);
  assert.equal((await a.save('2025-01-01', '整えた')).merged, false);
});

test('フォルダの追加・削除を refresh で拾う', async (t) => {
  const a = await fresh(t);
  await a.save('2025-01-01', 'x');
  const b = await reopen(a);
  await b.save('2025-01-02', 'y');
  await b.save('2025-01-01', '');
  await a.refresh();
  assert.deepEqual([...a.entries.keys()], ['2025-01-02']);
});

test('壊れたファイルは知らせ、上書きしない', async (t) => {
  const v = await fresh(t);
  await v.save('2025-01-01', 'x');
  const file = v.store.file(entryName('2025-01-01'));
  fs.writeFileSync(file, 'broken');
  await v.refresh();
  assert.deepEqual(v.unreadable, ['2025-01-01']);
  await assert.rejects(v.save('2025-01-01', '新しい'), { code: 'unreadable-entry' });
  assert.equal(fs.readFileSync(file, 'utf8'), 'broken');
});

test('別の日のファイルにすり替えても読まない', async (t) => {
  const v = await fresh(t);
  await v.save('2025-01-01', 'x');
  fs.copyFileSync(v.store.file(entryName('2025-01-01')), v.store.file(entryName('2025-01-02')));
  assert.deepEqual((await reopen(v)).unreadable, ['2025-01-02']);
});

test('書き出して取り込むと元に戻る。二度取り込んでも増えない', async (t) => {
  const v = await fresh(t);
  const tricky = '一行目\n# 2020-01-01\n\\# 2020-01-02\n\n終わり';
  await v.save('2025-01-01', tricky);
  await v.save('2024-01-01', '去年');
  const text = v.exportText();
  const w = await fresh(t);
  assert.equal(await w.importText(text), 2);
  assert.equal(w.entries.get('2025-01-01').text, tricky);
  assert.equal(w.entries.size, 2);
  assert.equal(await w.importText(text), 0);
});

test('不正な日付・ファイル名を使わせない', async (t) => {
  const v = await fresh(t);
  await assert.rejects(v.save('../../x', 'a'), { code: 'bad-date' });
  assert.throws(() => v.store.file('../config.json'));
});

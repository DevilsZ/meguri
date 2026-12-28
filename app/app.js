import * as D from './dates.js';
import { Vault, fromBase64, toBase64 } from './vault.js';

const { desktop } = window;
const $ = (id) => document.getElementById(id);
const vault = new Vault(desktop.store);

const SAVE_DELAY = 600;
const OLDEST_SELECTABLE = 80; // 「過去の年に書き足す」で選べる年数

let info = {};
let today = D.today();
let page = null; // { m, d }
let month = 1; // カレンダーに出ている月
let drafts = new Map(); // date -> まだ保存していない文章
let saveTimer = null;
let opened = new Set(); // 編集中として開いている過去の日付

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
const inkClass = (years) => `ink${Math.min(Math.max(years, 0), 4)}`;
const pageOf = (date) => { const [, m, d] = D.parse(date); return { m, d }; };
const snippet = (text, n = 60) => { const s = text.replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n)}…` : s; };
const longDate = (date) => { const [y, m, d] = D.parse(date); return `${y}年${m}月${d}日（${D.weekday(date)}）`; };

/* ---- 入口 ---- */

async function showGate() {
  info = await desktop.info();
  const exists = await vault.exists();
  $('book').hidden = true;
  $('gate').hidden = false;
  $('gate-title').textContent = exists ? 'おかえりなさい' : '日記をはじめる';
  $('gate-lead').textContent = exists
    ? ''
    : '日記はこのパスワードで暗号化して、このPCの中にだけ保存します。忘れると誰にも読めなくなるので、控えておいてください。';
  $('gate-lead').hidden = exists;
  $('gate-again-row').hidden = exists;
  $('gate-again').required = !exists;
  $('gate-remember-row').hidden = !info.canRemember;
  $('gate-remember').checked = info.remembered;
  $('gate-submit').textContent = exists ? '日記を開く' : 'はじめる';
  $('gate-dir').textContent = info.dir;
  $('gate-error').textContent = '';
  $('gate-form').dataset.mode = exists ? 'unlock' : 'create';
  $('gate-form').reset();
  $('gate-remember').checked = info.remembered;
  $('gate-pass').focus();
}

$('gate-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const password = $('gate-pass').value;
  const creating = $('gate-form').dataset.mode === 'create';
  if (creating && password !== $('gate-again').value) {
    $('gate-error').textContent = '2つのパスワードが違います。';
    return;
  }
  $('gate-submit').disabled = true;
  try {
    await (creating ? vault.create(password) : vault.unlock(password));
    await setRemember($('gate-remember').checked);
    openBook();
  } catch (err) {
    $('gate-error').textContent = explain(err);
    $('gate-pass').select();
  } finally {
    $('gate-submit').disabled = false;
  }
});

$('gate-folder').addEventListener('click', async () => {
  const result = await desktop.chooseFolder();
  if (result) await showGate();
  if (result === 'not-empty') $('gate-error').textContent = explain({ code: 'not-empty' });
});

function explain(err) {
  const messages = {
    'wrong-password': 'パスワードが違います。',
    'bad-vault': '保存先の vault.json を読めません。バックアップがあれば戻してください。',
    'already-exists': 'このフォルダにはすでに日記があります。アプリを開き直してください。',
    'unreadable-entry': 'この日のファイルが壊れているため、上書きせずに止めました。',
    'not-empty': 'そのフォルダには別のファイルがあります。空のフォルダか、日記のフォルダを選んでください。',
  };
  if (!messages[err.code]) console.error(err);
  return messages[err.code] ?? '保存先のフォルダを読み書きできません。設定の「保存先」を確認してください。';
}

async function setRemember(on) {
  await (on ? desktop.rememberKey(toBase64(vault.rawKey)) : desktop.forgetKey());
}

async function lock() {
  if (!vault.isOpen || !(await flush())) return;
  await vault.lock();
  if ($('settings').open) $('settings').close();
  // 画面に残った文章も消しておく。
  $('years').replaceChildren();
  $('results-list').replaceChildren();
  $('search').value = '';
  await showGate();
}

/* ---- 保存 ---- */

function edit(date, text) {
  drafts.set(date, text);
  setStatus('');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, SAVE_DELAY);
}

// 書きかけをすべて保存する。全部保存できたら true。
async function flush() {
  clearTimeout(saveTimer);
  let ok = true;
  for (const [date, text] of [...drafts]) {
    try {
      const { entry, merged } = await vault.save(date, text);
      if (drafts.get(date) !== text) continue; // 保存中に書き足された分は次の回で
      drafts.delete(date);
      if (merged) {
        const area = document.querySelector(`textarea[data-date="${date}"]`);
        if (area) { area.value = entry.text; fit(area); }
      }
      setStatus('保存しました');
    } catch (err) {
      ok = false;
      setStatus(`保存できていません。${explain(err)}`, true);
      clearTimeout(saveTimer);
      saveTimer = setTimeout(flush, 5000);
    }
  }
  renderDays();
  return ok && drafts.size === 0;
}

function setStatus(text, bad = false) {
  $('status').textContent = text;
  $('status').classList.toggle('bad', bad);
}

desktop.onClosing(async () => (vault.isOpen ? (await flush()) || flush() : true));

/* ---- ページ ---- */

function openBook() {
  $('gate').hidden = true;
  $('book').hidden = false;
  $('gate-form').reset();
  today = D.today();
  goTo(pageOf(today), { focus: true });
}

function goTo(next, { focus = false, open = null } = {}) {
  flush();
  page = next;
  month = next.m;
  opened = new Set(open ? [open] : []);
  setStatus('');
  $('results').hidden = true;
  $('page').hidden = false;
  render();
  $('page').scrollTop = 0;
  if (focus) $('years').querySelector('.now textarea')?.focus();
}

const textOf = (date) => drafts.get(date) ?? vault.entries.get(date)?.text ?? '';

function render() {
  renderDays();
  const [thisYear] = D.parse(today);
  $('page-date').textContent = `${page.m}月${page.d}日`;
  $('notice').hidden = vault.unreadable.length === 0;
  $('notice').textContent = `読めない日記ファイルがあります（${vault.unreadable.sort().join('、')}）。バックアップがあれば戻してください。`;

  const written = [...vault.entries.keys()].map((s) => D.parse(s)[0]);
  const firstYear = Math.min(thisYear, ...written);
  const rows = [];
  let past = 0;
  for (let y = thisYear; y >= firstYear || [...opened].some((s) => D.parse(s)[0] <= y); y--) {
    const date = D.key(y, page.m, page.d);
    if (!D.isValidDate(date)) {
      if (y === thisYear) rows.push(yearRow(date, el('p', { className: 'none', textContent: '今年は2月29日がありません。' }), false));
      continue;
    }
    if (date > today) {
      if (y === thisYear) rows.push(yearRow(date, el('p', { className: 'none', textContent: 'まだ来ていない日です。' })));
    } else if (y === thisYear || opened.has(date)) {
      rows.push(yearRow(date, editor(date)));
      if (y !== thisYear) past++;
    } else if (textOf(date)) {
      rows.push(yearRow(date, el('p', { className: 'text', textContent: textOf(date) }), true, true));
      past++;
    } else {
      const near = D.nearest(date, (s) => vault.entries.has(s));
      if (near) { rows.push(yearRow(date, nearby(near))); past++; }
    }
  }
  if (past === 0) {
    rows.push(el('p', { className: 'first', textContent: `来年の${page.m}月${page.d}日にこのページを開くと、今年の日記がここに並びます。` }));
  }
  $('years').replaceChildren(...rows);
  $('years').querySelectorAll('textarea').forEach(fit);
  renderYearSelect(thisYear);
}

function yearRow(date, body, real = true, editable = false) {
  const [y] = D.parse(date);
  const diff = D.parse(today)[0] - y;
  const isToday = date === today;
  const when = el('div', { className: 'when' },
    el('strong', { textContent: isToday ? '今日' : D.ago(diff) }),
    el('span', { textContent: real ? `${y}年 ${D.weekday(date)}曜` : `${y}年` }));
  if (editable) {
    const button = el('button', { className: 'link edit', textContent: '書き直す', ariaLabel: `${longDate(date)}を書き直す` });
    button.addEventListener('click', () => openPast(date));
    when.append(button);
  }
  return el('section', { className: `year ${inkClass(diff)}${diff === 0 ? ' now' : ''}`, ariaLabel: longDate(date) }, when, el('div', {}, body));
}

function editor(date) {
  const area = el('textarea', {
    value: textOf(date), rows: 1, spellcheck: false, ariaLabel: `${longDate(date)}の日記`,
    placeholder: date === today ? '今日はどんな日でしたか' : 'この日のことを書く',
  });
  area.dataset.date = date;
  area.addEventListener('input', () => { fit(area); edit(date, area.value); });
  area.addEventListener('blur', () => { if (drafts.size) flush(); });
  return area;
}

function nearby(date) {
  const [, m, d] = D.parse(date);
  const button = el('button', { className: 'near' },
    el('b', { textContent: `近くの日：${m}月${d}日（${D.weekday(date)}）` }),
    el('span', { textContent: snippet(vault.entries.get(date).text) }));
  button.addEventListener('click', () => goTo(pageOf(date)));
  return button;
}

function openPast(date) {
  opened.add(date);
  render();
  const area = document.querySelector(`textarea[data-date="${date}"]`);
  area.focus();
  area.setSelectionRange(area.value.length, area.value.length);
}

// 文章の長さに合わせて入力欄を伸ばす。
function fit(area) {
  const top = $('page').scrollTop;
  area.style.height = 'auto';
  area.style.height = `${area.scrollHeight}px`;
  $('page').scrollTop = top;
}

function renderYearSelect(thisYear) {
  const options = [el('option', { value: '', textContent: '年を選ぶ' })];
  for (let y = thisYear - 1; y >= thisYear - OLDEST_SELECTABLE; y--) {
    const date = D.key(y, page.m, page.d);
    if (D.isValidDate(date) && date < today && !textOf(date) && !opened.has(date)) {
      options.push(el('option', { value: date, textContent: `${y}年（${D.ago(thisYear - y)}）` }));
    }
  }
  $('year-select').replaceChildren(...options);
}
$('year-select').addEventListener('change', (e) => { if (e.target.value) openPast(e.target.value); });

/* ---- カレンダー ---- */

function renderDays() {
  if (!page) return;
  const [thisYear, tm, td] = D.parse(today);
  const years = new Map(); // 日 -> 書いた年の一覧
  for (const date of vault.entries.keys()) {
    const [y, m, d] = D.parse(date);
    if (m === month) years.set(d, [...(years.get(d) ?? []), y]);
  }
  $('month-name').textContent = `${month}月`;
  $('days').replaceChildren(...Array.from({ length: D.daysInMonth(month) }, (_, i) => {
    const d = i + 1;
    const wrote = years.get(d) ?? [];
    const marks = el('span', { className: 'marks' });
    for (const n of new Set(wrote.map((y) => Math.min(Math.max(thisYear - y, 0), 4)))) {
      const mark = el('i', { className: `ink${n}` });
      mark.style.gridColumn = n + 1;
      marks.append(mark);
    }
    const button = el('button', { ariaLabel: `${month}月${d}日${wrote.length ? `、${wrote.length}年分の日記` : ''}` }, String(d), marks);
    if (month === tm && d === td) button.className = 'today';
    if (month === page.m && d === page.d) button.setAttribute('aria-current', 'date');
    button.addEventListener('click', () => goTo({ m: month, d }));
    return button;
  }));
}

const turnMonth = (n) => { month = ((month - 1 + n + 12) % 12) + 1; renderDays(); };
const goToday = () => { today = D.today(); $('search').value = ''; goTo(pageOf(today), { focus: true }); };
const turnDay = (n) => { $('search').value = ''; goTo(D.movePage(page, n)); };
$('month-prev').addEventListener('click', () => turnMonth(-1));
$('month-next').addEventListener('click', () => turnMonth(1));
$('day-prev').addEventListener('click', () => turnDay(-1));
$('day-next').addEventListener('click', () => turnDay(1));
$('go-today').addEventListener('click', goToday);

/* ---- 検索 ---- */

async function search() {
  const query = $('search').value.trim();
  if (!query) { closeResults(); return; }
  await flush();
  const words = query.normalize('NFKC').toLowerCase().split(/\s+/);
  const hits = [...vault.entries]
    .filter(([, { text }]) => { const t = text.normalize('NFKC').toLowerCase(); return words.every((w) => t.includes(w)); })
    .sort(([a], [b]) => (a < b ? 1 : -1));
  const [thisYear] = D.parse(today);
  $('results-title').textContent = hits.length ? `「${query}」の日記 ${hits.length}件` : `「${query}」は見つかりませんでした`;
  $('results-list').replaceChildren(...hits.map(([date, { text }]) => {
    const button = el('button', { className: inkClass(thisYear - D.parse(date)[0]) },
      el('span', { textContent: longDate(date) }), el('span', {}, ...highlight(text, words[0])));
    button.addEventListener('click', () => goTo(pageOf(date)));
    return el('li', {}, button);
  }));
  $('page').hidden = true;
  $('results').hidden = false;
}

function highlight(text, word) {
  const flat = text.replace(/\s+/g, ' ');
  const at = flat.toLowerCase().indexOf(word);
  if (at < 0) return [snippet(flat, 90)];
  const from = Math.max(0, at - 24);
  const end = at + word.length;
  return [(from ? '…' : '') + flat.slice(from, at), el('mark', { textContent: flat.slice(at, end) }), snippet(`${flat.slice(end)} `, 60)];
}

function closeResults() {
  $('search').value = '';
  if ($('results').hidden) return;
  $('results').hidden = true;
  $('page').hidden = false;
  render();
}
$('search').addEventListener('input', (e) => { if (!e.isComposing) search(); });
$('search').addEventListener('compositionend', search);
$('results-close').addEventListener('click', closeResults);

/* ---- 設定 ---- */

function applyLook({ font = 'mincho', size = '17' } = {}) {
  document.documentElement.style.setProperty('--body', `var(--${font === 'gothic' ? 'gothic' : 'mincho'})`);
  document.documentElement.style.setProperty('--size', `${Number(size) || 17}px`);
  $('look-font').value = font;
  $('look-size').value = size;
}

async function openSettings() {
  if (!vault.isOpen || $('settings').open) return;
  info = await desktop.info();
  $('set-remember').checked = info.remembered;
  $('set-remember').disabled = !info.canRemember;
  $('remember-hint').hidden = info.canRemember;
  $('set-dir').textContent = info.dir;
  $('version').textContent = `Meguri ${info.version}`;
  $('settings-message').textContent = '';
  $('settings').showModal();
}

// ボタンの処理をまとめて包み、結果や失敗を設定画面の下に出す。
const action = (id, event, fn) => $(id).addEventListener(event, async (e) => {
  e.preventDefault();
  try {
    $('settings-message').textContent = (await fn()) ?? '';
  } catch (err) {
    $('settings-message').textContent = explain(err);
  }
});

for (const id of ['look-font', 'look-size']) {
  $(id).addEventListener('change', () => {
    const look = { font: $('look-font').value, size: $('look-size').value };
    applyLook(look);
    desktop.setLook(look);
    document.querySelectorAll('#years textarea').forEach(fit);
  });
}
$('set-remember').addEventListener('change', (e) => setRemember(e.target.checked));
action('password-form', 'submit', async () => {
  if ($('new-pass').value !== $('new-pass-again').value) return '2つのパスワードが違います。';
  await vault.setPassword($('new-pass').value);
  $('password-form').reset();
  return 'パスワードを変えました。';
});
action('open-folder', 'click', () => desktop.openFolder());
action('move-folder', 'click', async () => {
  if (!(await flush())) return '保存できていない文章があるため、保存先を変えられません。';
  const result = await desktop.chooseFolder();
  if (result === 'not-empty') return explain({ code: 'not-empty' });
  if (result === 'switched') { await lock(); return ''; }
  if (result === 'moved') {
    $('set-dir').textContent = (await desktop.info()).dir;
    return '日記を新しい保存先にコピーしました。元のフォルダは残してあります。';
  }
  return '';
});
action('do-export', 'click', async () => {
  await flush();
  return (await desktop.exportFile(vault.exportText())) ? `${vault.entries.size}日分を書き出しました。` : '';
});
action('do-import', 'click', async () => {
  await flush();
  const text = await desktop.importFile();
  if (text === null) return '';
  const count = await vault.importText(text);
  render();
  return count ? `${count}日分を取り込みました。` : '新しく取り込む日記はありませんでした。';
});
$('open-settings').addEventListener('click', openSettings);
$('do-lock').addEventListener('click', lock);

/* ---- 全体 ---- */

desktop.onCommand((name) => {
  if (!vault.isOpen || (name !== 'settings' && $('settings').open)) return;
  ({
    settings: openSettings, lock, today: goToday,
    prev: () => turnDay(-1), next: () => turnDay(1), search: () => $('search').focus(),
  })[name]();
});

// ウィンドウに戻ってきたとき：日付が変わっていれば今日のページへ、フォルダが変わっていれば読み直す。
window.addEventListener('focus', async () => {
  if (!vault.isOpen || !(await flush())) return;
  const wasToday = JSON.stringify(page) === JSON.stringify(pageOf(today));
  const newDay = D.today() !== today;
  const before = [...vault.entries].map(([k, v]) => k + v.updatedAt).join();
  try {
    await vault.refresh();
  } catch (err) {
    setStatus(explain(err), true);
    return;
  }
  if (drafts.size) return;
  if (newDay && wasToday) goToday();
  else if (newDay || before !== [...vault.entries].map(([k, v]) => k + v.updatedAt).join()) {
    today = D.today();
    if ($('results').hidden) render();
  }
});

info = await desktop.info();
applyLook(info.look);
const key = await desktop.recallKey();
try {
  if (!key) throw null;
  await vault.unlockWithKey(fromBase64(key));
  openBook();
} catch {
  await showGate();
}

// 日付の計算。文字列は常に端末の現地時間の YYYY-MM-DD。

const pad = (n, w = 2) => String(n).padStart(w, '0');
export const key = (y, m, d) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
export const parse = (s) => s.split('-').map(Number);
// 夏時間などの影響を受けないよう、日数の計算は UTC で行う。
const utc = (y, m, d) => {
  const t = new Date(0);
  t.setUTCFullYear(y, m - 1, d);
  return t;
};

export function isValidDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = parse(s);
  const t = utc(y, m, d);
  return y > 0 && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

export const today = (now = new Date()) => key(now.getFullYear(), now.getMonth() + 1, now.getDate());

export function addDays(s, n) {
  const [y, m, d] = parse(s);
  const t = utc(y, m, d + n);
  return key(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

export const weekday = (s) => '日月火水木金土'[utc(...parse(s)).getUTCDay()];

// 連用日記のページは年を持たない「月-日」。2月29日も1ページとして数える。
export const daysInMonth = (m) => [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];

export function movePage({ m, d }, n) {
  const [, mm, dd] = parse(addDays(key(2024, m, d), n)); // 2024年はうるう年
  return { m: mm, d: dd };
}

export function ago(years) {
  return ['今年', '去年', 'おととし'][years] ?? `${years}年前`;
}

// その日に書いていない年のために、前後 range 日以内でいちばん近い日記を探す。
export function nearest(date, has, range = 3) {
  for (let i = 1; i <= range; i++) {
    for (const n of [-i, i]) {
      const s = addDays(date, n);
      if (has(s)) return s;
    }
  }
  return null;
}

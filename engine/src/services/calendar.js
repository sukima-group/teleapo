// v129：会社の休業（会社スケジュール）の時間は、SIM で発信しない。
// ・休業の時間は、v126 以降のサーバー（GAS v129）の会社スケジュールから読む（cal_lock：休業の日と時間・名称だけ。人の名前・メモは来ない）
// ・読めないとき（GAS が止まっている・古い版）は、前に読んだ分を使う。一度も読めていなければ、止めない（発信の仕事を止めないため）
// ・祝日の発信は、既定では止めない（介護施設など、祝日も開いている先があるため）。管理画面の「設定 → 休業日」で止められる
import { gasPost } from './gas.js';
import { jstDate, minutesOfDayJst, addDaysYmd } from '../util.js';

const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 届いた日ごとの休業の時間を、形を確かめて整える（変な値は捨てる） */
export function cleanDays(days) {
  const out = {};
  if (!days || typeof days !== 'object') return out;
  for (const [k, v] of Object.entries(days)) {
    if (!DAY_RE.test(k) || !v || !Array.isArray(v.c)) continue;
    const c = v.c.map((r) => (Array.isArray(r) ? [Math.round(Number(r[0])), Math.round(Number(r[1]))] : null))
      .filter((r) => r && Number.isFinite(r[0]) && Number.isFinite(r[1]) && r[0] >= 0 && r[1] <= 1440 && r[1] > r[0]);
    if (!c.length) continue;
    out[k] = { t: String(v.t || '休業').slice(0, 60), c };
    if (Object.keys(out).length >= 400) break;
  }
  return out;
}

/** 日本の祝日（GAS の plJpHolidays_・アプリの x129Hols と同じ決め方） */
const HOL_CACHE = new Map();
function dowOf(k) { const [y, m, d] = k.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); }
function addK(k, n) { const [y, m, d] = k.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1, d + n)); return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`; }
export function jpHolidays(y) {
  if (HOL_CACHE.has(y)) return HOL_CACHE.get(y);
  const h = {};
  const P = (m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const nthMon = (m, n) => P(m, 1 + ((8 - dowOf(P(m, 1))) % 7) + (n - 1) * 7);
  const k = y - 1980;
  h[P(1, 1)] = '元日'; h[nthMon(1, 2)] = '成人の日'; h[P(2, 11)] = '建国記念の日'; if (y >= 2020) h[P(2, 23)] = '天皇誕生日';
  h[P(3, Math.floor(20.8431 + 0.242194 * k - Math.floor(k / 4)))] = '春分の日';
  h[P(4, 29)] = '昭和の日'; h[P(5, 3)] = '憲法記念日'; h[P(5, 4)] = 'みどりの日'; h[P(5, 5)] = 'こどもの日';
  h[nthMon(7, 3)] = '海の日'; h[P(8, 11)] = '山の日'; h[nthMon(9, 3)] = '敬老の日';
  h[P(9, Math.floor(23.2488 + 0.242194 * k - Math.floor(k / 4)))] = '秋分の日';
  h[nthMon(10, 2)] = 'スポーツの日'; h[P(11, 3)] = '文化の日'; h[P(11, 23)] = '勤労感謝の日';
  for (const d of Object.keys(h).sort()) { if (dowOf(d) !== 0) continue; let x = addK(d, 1); while (h[x]) x = addK(x, 1); h[x] = '振替休日'; }
  for (const d of Object.keys(h).sort()) { const x = addK(d, 2), mid = addK(d, 1); if (h[x] && !h[mid] && dowOf(mid) !== 0) h[mid] = '国民の休日'; }
  HOL_CACHE.set(y, h);
  return h;
}
export function jpHoliday(ymd) { const y = Number(String(ymd).slice(0, 4)); return y >= 2000 ? (jpHolidays(y)[ymd] || '') : ''; }

export class Calendar {
  constructor(ctx) {
    this.ctx = ctx;
    this.cache = null;          // { v, from, to, days, at }
    this.last = { at: 0, ok: null, message: '' };
    this.fetch = (...a) => fetch(...a);
    this.busy = null;
  }

  async load() {
    try { const c = await this.ctx.settings.get('calendarCache'); this.cache = c && c.at ? { ...c, days: cleanDays(c.days) } : null; } catch { this.cache = null; }
  }

  /** GAS から読み直す（同時に呼ばれても1回だけ） */
  async refresh(fetchImpl) {
    if (this.busy) return this.busy;
    this.busy = (async () => {
      const cal = await this.ctx.settings.get('calendar');
      const gas = await this.ctx.settings.get('gas');
      if (!cal.enabled || !cal.fromGas) return { ok: false, skipped: 'off', message: '会社スケジュールから読まない設定です' };
      if (!gas.url) return { ok: false, skipped: 'no_url', message: 'GAS の URL が入っていません（設定 → v126 のドライブ）' };
      try {
        const r = await gasPost(gas.url, { type: 'cal_lock' }, 20000, fetchImpl || this.fetch);
        if (r?.status !== 'ok' || !r.cal || typeof r.cal.days !== 'object') {
          throw new Error(r?.status === 'ok' ? 'サーバー（GAS）が v129 より前の版です（休業の時間を渡せません）' : (r?.message || '休業の時間を読めませんでした'));
        }
        const next = { v: String(r.cal.v || '').slice(0, 40), from: String(r.cal.from || ''), to: String(r.cal.to || ''), days: cleanDays(r.cal.days), at: Date.now() };
        if (!this.cache || this.cache.v !== next.v || Date.now() - (this.cache.at || 0) > 6 * 3600000) await this.ctx.settings.set('calendarCache', next, 'system:calendar');
        this.cache = next;
        this.last = { at: Date.now(), ok: true, message: '' };
        return { ok: true, count: Object.keys(next.days).length };
      } catch (e) {
        this.last = { at: Date.now(), ok: false, message: String(e.message || e).slice(0, 200) };
        return { ok: false, message: this.last.message };
      }
    })();
    try { return await this.busy; } finally { this.busy = null; }
  }

  /** いま発信してよいか。{ ok } か { ok:false, code:'pacing_closed', message, until } */
  async check(now = new Date()) {
    const cal = await this.ctx.settings.get('calendar');
    if (!cal.enabled) return { ok: true };
    const ymd = jstDate(now), mins = minutesOfDayJst(now);
    const d = this.cache?.days?.[ymd];
    if (d) {
      for (const [s, e] of d.c) {
        if (mins < s || mins >= e) continue;
        const allDay = s === 0 && e >= 1440;
        return {
          ok: false, code: 'pacing_closed', until: e >= 1440 ? null : hm(e),
          message: allDay ? `きょうは会社の休業日（${d.t}）のため、発信できません`
            : `いまは会社の休業の時間（${d.t}：${s === 0 ? '' : hm(s)}〜${e >= 1440 ? '' : hm(e)}）のため、発信できません${e < 1440 ? `。${hm(e)} から発信できます` : ''}`,
        };
      }
    }
    if (cal.blockHolidays) {
      const h = jpHoliday(ymd);
      if (h) return { ok: false, code: 'pacing_closed', until: null, message: `きょうは祝日（${h}）のため、発信しない設定です（管理画面の「設定 → 休業日」）` };
    }
    return { ok: true };
  }

  /** 管理画面に出す：きょうから days 日の休業の日・祝日・読み込みの状態 */
  async overview(days = 60, now = new Date()) {
    const cal = await this.ctx.settings.get('calendar');
    const today = jstDate(now), out = [];
    for (let i = 0; i < days; i++) {
      const k = addDaysYmd(today, i), d = this.cache?.days?.[k], h = jpHoliday(k);
      if (!d && !h) continue;
      out.push({ date: k, title: d?.t || '', closed: d ? d.c.map(([s, e]) => `${hm(s)}〜${e >= 1440 ? '24:00' : hm(e)}`) : [], allDay: !!d && d.c.some(([s, e]) => s === 0 && e >= 1440), holiday: h });
    }
    const st = await this.check(now);
    return {
      settings: cal, now: st, days: out,
      source: { v: this.cache?.v || '', at: this.cache?.at || 0, from: this.cache?.from || '', to: this.cache?.to || '', count: Object.keys(this.cache?.days || {}).length },
      last: this.last,
    };
  }
}

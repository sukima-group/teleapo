// v129：会社の休業（会社スケジュール）の時間は、SIM で発信しない。休業の時間は GAS（cal_lock）から読む。データはすべて架空
import test from 'node:test';
import assert from 'node:assert/strict';
import { startEngine, fullSetup } from './helpers.js';
import { Calendar, cleanDays, jpHoliday } from '../src/services/calendar.js';
import { jstDate } from '../src/util.js';

const T = (iso) => new Date(iso);
/** GAS（v129）の cal_lock のまね */
function fakeGas(days, { v = 'v1', status = 'ok', noCal = false } = {}) {
  const calls = [];
  const f = async (url, opt) => {
    calls.push({ url, body: JSON.parse(opt.body) });
    const out = noCal ? { status, gasVersion: 'v128' } : { status, handled: true, cal: { v, from: '2026-12-19', to: '2027-04-19', days } };
    return new Response(JSON.stringify(out), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  f.calls = calls;
  return f;
}
const DAYS = {
  '2027-02-10': { t: '研修のため休業', c: [[0, 1440]] },
  '2027-02-11': { t: '研修のため休業', c: [[0, 1440]] },
  '2027-02-15': { t: '棚卸しのため休業', c: [[0, 1440]] },
  '2027-02-16': { t: '棚卸しのため休業', c: [[0, 780]] },
};

test('休業の時間の形の点検・祝日の計算', () => {
  const d = cleanDays({ '2027-02-16': { t: 'x', c: [[0, 780], [780, 2000], ['a', 1], [500, 400]] }, 'bad': { c: [[0, 1440]] }, '2027-02-17': { t: 'y', c: [] }, '2027-02-18': null });
  assert.deepEqual(Object.keys(d), ['2027-02-16']);
  assert.deepEqual(d['2027-02-16'].c, [[0, 780]]);
  assert.deepEqual(['2027-01-01', '2027-01-11', '2027-03-21', '2027-03-22', '2027-09-20', '2027-09-23', '2026-11-23', '2027-01-12'].map(jpHoliday),
    ['元日', '成人の日', '春分の日', '振替休日', '敬老の日', '秋分の日', '勤労感謝の日', '']);
});

test('GAS から休業の時間を読み、休業の日・休業の時間は止める（休業明けの日は 13:00 から）', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const cal = E.ctx.calendar;
  assert.equal((await cal.check(T('2027-02-10T10:00:00+09:00'))).ok, true, 'まだ読んでいないときは止めない');
  const g = fakeGas(DAYS);
  const r = await cal.refresh(g);
  assert.equal(r.ok, true);
  assert.equal(r.count, 4);
  assert.equal(g.calls[0].body.type, 'cal_lock');
  assert.match(g.calls[0].url, /^https:\/\/script\.google\.com\/macros\/s\//);
  const a = await cal.check(T('2027-02-10T10:00:00+09:00'));
  assert.equal(a.ok, false);
  assert.equal(a.code, 'pacing_closed');
  assert.match(a.message, /きょうは会社の休業日（研修のため休業）/);
  const b = await cal.check(T('2027-02-16T09:30:00+09:00'));
  assert.equal(b.ok, false);
  assert.match(b.message, /13:00 から発信できます/);
  assert.equal(b.until, '13:00');
  assert.equal((await cal.check(T('2027-02-16T13:00:00+09:00'))).ok, true);
  assert.equal((await cal.check(T('2027-02-17T10:00:00+09:00'))).ok, true);
  assert.equal((await cal.check(T('2027-01-11T10:00:00+09:00'))).ok, true, '祝日は、既定では止めない');
  await E.ctx.settings.set('calendar', { blockHolidays: true });
  const h = await cal.check(T('2027-01-11T10:00:00+09:00'));
  assert.equal(h.ok, false);
  assert.match(h.message, /祝日（成人の日）/);
  await E.ctx.settings.set('calendar', { blockHolidays: false, enabled: false });
  assert.equal((await cal.check(T('2027-02-10T10:00:00+09:00'))).ok, true, '「休業の時間は発信しない」を外せば止めない');
  await E.ctx.settings.set('calendar', { enabled: true });

  // 読めないとき（古い版・止まっている）は、前に読めた分を使う
  const r2 = await cal.refresh(fakeGas({}, { noCal: true }));
  assert.equal(r2.ok, false);
  assert.match(r2.message, /v129 より前の版/);
  assert.equal((await cal.check(T('2027-02-10T10:00:00+09:00'))).ok, false);
  const r3 = await cal.refresh(async () => { throw new Error('つながりません'); });
  assert.equal(r3.ok, false);
  assert.equal((await cal.check(T('2027-02-11T10:00:00+09:00'))).ok, false);

  // 再起動しても、最後に読めた分を使う
  const again = new Calendar(E.ctx);
  E.ctx.settings.cache = null;
  await again.load();
  assert.equal((await again.check(T('2027-02-10T12:00:00+09:00'))).ok, false);
  assert.equal((await again.check(T('2027-02-16T14:00:00+09:00'))).ok, true);

  // GAS とのつなぎを切っている（読まない設定）
  await E.ctx.settings.set('calendar', { fromGas: false });
  assert.equal((await cal.refresh(fakeGas(DAYS))).skipped, 'off');
});

test('休業の時間に、アプリから発信すると断る（pacing_closed）→ 休業でなくなれば発信できる', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const { con, ag, dev } = await fullSetup(E.base);
  t.after(() => dev.close?.());
  await con.put('/api/settings/pacing', { minGapSec: 0, windowOn: false });   // 夜に動かしても発信できるように
  const today = jstDate(new Date());
  await E.ctx.calendar.refresh(fakeGas({ [today]: { t: 'テスト休業', c: [[0, 1440]] } }, { v: 'today' }));
  await assert.rejects(() => ag.post('/api/agent/dial', { to: '0312340099' }), (e) => e.status === 409 && e.code === 'pacing_closed' && /テスト休業/.test(e.message));
  await E.ctx.calendar.refresh(fakeGas({}, { v: 'none' }));
  const c = await ag.post('/api/agent/dial', { to: '0312340099' });
  assert.ok(c.callId);
});

test('管理画面：休業日の一覧・今すぐ読み直す・設定の点検（読み直す間は 5〜120 分）・控えは設定の一覧に出さない', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const { con } = await fullSetup(E.base);
  E.ctx.calendar.fetch = fakeGas(DAYS, { v: 'v-console' });
  const r = await con.post('/api/calendar/refresh');
  assert.equal(r.result.ok, true);
  assert.equal(r.overview.source.v, 'v-console');
  assert.equal(r.overview.source.count, 4);
  const o = await con.get('/api/calendar');
  assert.ok(o.settings.enabled === true && o.settings.blockHolidays === false);
  assert.ok(Array.isArray(o.days));
  const s = await con.put('/api/settings/calendar', { refreshMin: 1, blockHolidays: true, extra: 'x' });
  assert.equal(s.settings.calendar.refreshMin, 5);
  assert.equal(s.settings.calendar.blockHolidays, true);
  assert.equal(s.settings.calendar.extra, undefined);
  assert.equal(s.settings.calendarCache, undefined);
  const all = await con.get('/api/settings');
  assert.equal(all.settings.calendarCache, undefined);
  await con.put('/api/settings/calendarCache', { days: { '2027-03-03': { t: 'x', c: [[0, 1440]] } } });
  assert.equal((await E.ctx.calendar.check(T('2027-03-03T10:00:00+09:00'))).ok, true, '画面から控えは変えられない');
});

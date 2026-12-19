// SIM 回線を守るペースの確認：会社の休業の時間（v129）・同じ SIM での最短の間・1時間・1日の上限・発信してよい時間
import { conflict } from '../http.js';
import { jstParts, jstDate, jstDayStart, parseHM } from '../util.js';

const DOW = ['日', '月', '火', '水', '木', '金', '土'];

export async function checkPacing(ctx, { deviceId, slot, now = new Date() }) {
  // v129：会社の休業の時間（会社スケジュール）は、発信しない（ペースの設定とは別に止める）
  if (ctx.calendar) {
    const c = await ctx.calendar.check(now);
    if (!c.ok) throw conflict(c.code, c.message, { until: c.until });
  }
  const p = await ctx.settings.get('pacing');
  if (!p.enabled) return { ok: true };
  if (p.windowOn) {
    const jp = jstParts(now);
    const mins = jp.h * 60 + jp.min;
    const s = parseHM(p.windowStart) ?? 0;
    const e = parseHM(p.windowEnd) ?? 24 * 60;
    const days = Array.isArray(p.days) && p.days.length ? p.days : [0, 1, 2, 3, 4, 5, 6];
    if (!days.includes(jp.dow)) {
      throw conflict('pacing_window', `${DOW[jp.dow]}曜日は発信しない設定です（管理画面の「設定 → 発信のペース」）`);
    }
    if (mins < s || mins >= e) {
      throw conflict('pacing_window', `発信してよい時間（${p.windowStart}〜${p.windowEnd}）の外です`);
    }
  }
  const lineArgs = [deviceId, Number(slot) || 0];
  const lastQ = await ctx.db.one(
    `select extract(epoch from (now() - max(requested_at)))::float8 as ago from calls
      where direction = 'out' and device_id = $1 and coalesce(sim_slot, 0) = $2 and state <> 'failed'`, lineArgs);
  if (lastQ?.ago !== null && lastQ?.ago !== undefined && lastQ.ago < p.minGapSec) {
    const wait = Math.ceil(p.minGapSec - lastQ.ago);
    throw conflict('pacing_gap', `同じ SIM の発信の間が短すぎます（あと ${wait} 秒）`, { retryAfterSec: wait });
  }
  const hourQ = await ctx.db.one(
    `select count(*)::int as n from calls where direction = 'out' and device_id = $1 and coalesce(sim_slot, 0) = $2 and state <> 'failed'
        and requested_at > now() - interval '1 hour'`, lineArgs);
  if (hourQ.n >= p.maxPerHour) {
    throw conflict('pacing_hour', `この SIM の1時間あたりの発信が上限（${p.maxPerHour}件）に達しました。少し時間をおいてください`);
  }
  const dayStart = jstDayStart(jstDate(now));
  const dayQ = await ctx.db.one(
    `select count(*)::int as n from calls where direction = 'out' and device_id = $1 and coalesce(sim_slot, 0) = $2 and state <> 'failed'
        and requested_at >= $3`, [...lineArgs, dayStart]);
  if (dayQ.n >= p.maxPerDay) {
    throw conflict('pacing_day', `この SIM のきょうの発信が上限（${p.maxPerDay}件）に達しました`);
  }
  return { ok: true, hour: hourQ.n, day: dayQ.n, limits: { hour: p.maxPerHour, day: p.maxPerDay } };
}

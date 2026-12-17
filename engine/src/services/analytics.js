// 分析：端末から届いた正確な通話の記録（呼び出しの秒・会話の秒・つながったか）で集計する
import { normPhone, phoneRegion, phoneKind, wilson, round, jstDate, jstDayStart, addDaysYmd, jstParts, parseHM } from '../util.js';

const JST = `'Asia/Tokyo'`;

function range(f = {}) {
  const today = jstDate();
  const from = f.from ? (String(f.from).length === 10 ? jstDayStart(f.from) : new Date(f.from)) : jstDayStart(today);
  const to = f.to ? (String(f.to).length === 10 ? jstDayStart(addDaysYmd(f.to, 1)) : new Date(f.to)) : jstDayStart(addDaysYmd(today, 1));
  return { from, to };
}
function where(f, vals) {
  const { from, to } = range(f);
  vals.push(from, to);
  const w = [`c.direction = 'out'`, `c.state <> 'failed'`, `c.requested_at >= $${vals.length - 1}`, `c.requested_at < $${vals.length}`];
  if (f.agentId) { vals.push(Number(f.agentId)); w.push(`c.agent_id = $${vals.length}`); }
  if (f.deviceId) { vals.push(Number(f.deviceId)); w.push(`c.device_id = $${vals.length}`); }
  if (f.project) { vals.push(String(f.project)); w.push(`c.project = $${vals.length}`); }
  if (f.pref) { vals.push(String(f.pref)); w.push(`c.pref = $${vals.length}`); }
  return w.join(' and ');
}
const METRICS = (talk) => `
  count(*)::int as calls,
  count(*) filter (where c.answered)::int as answered,
  count(*) filter (where c.answered and c.talk_sec >= ${Number(talk) || 20})::int as conv,
  count(*) filter (where c.disposition = 'appo')::int as appo,
  count(*) filter (where c.disposition = 'cb')::int as cb,
  count(*) filter (where c.end_reason = 'fast_fail')::int as fast_fail,
  count(*) filter (where c.end_reason = 'no_answer')::int as no_answer,
  avg(c.ring_sec) filter (where c.ring_sec is not null)::float8 as avg_ring,
  avg(c.talk_sec) filter (where c.answered)::float8 as avg_talk,
  coalesce(sum(c.talk_sec) filter (where c.answered), 0)::int as total_talk,
  avg(c.acw_sec) filter (where c.acw_sec is not null)::float8 as avg_acw,
  count(distinct date_trunc('hour', c.requested_at))::int as active_hours`;

function shape(r) {
  if (!r) return null;
  const calls = r.calls || 0;
  return {
    calls, answered: r.answered || 0, conv: r.conv || 0, appo: r.appo || 0, cb: r.cb || 0, fastFail: r.fast_fail || 0, noAnswer: r.no_answer || 0,
    answerRate: calls ? round(r.answered / calls * 100, 1) : 0,
    convRate: calls ? round(r.conv / calls * 100, 1) : 0,
    appoRate: calls ? round(r.appo / calls * 100, 2) : 0,
    appoPerConv: r.conv ? round(r.appo / r.conv * 100, 1) : 0,
    avgRing: r.avg_ring !== null && r.avg_ring !== undefined ? round(r.avg_ring, 1) : null,
    avgTalk: r.avg_talk !== null && r.avg_talk !== undefined ? round(r.avg_talk, 1) : null,
    totalTalk: r.total_talk || 0,
    avgAcw: r.avg_acw !== null && r.avg_acw !== undefined ? round(r.avg_acw, 1) : null,
    activeHours: r.active_hours || 0,
    callsPerHour: r.active_hours ? round(calls / r.active_hours, 1) : 0,
  };
}

export class Analytics {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; }
  async talkTh() { return (await this.ctx.settings.get('call')).talkThresholdSec || 20; }

  async summary(f = {}) {
    const vals = []; const w = where(f, vals);
    const r = await this.db.one(`select ${METRICS(await this.talkTh())}, count(distinct c.to_number)::int as uniq from calls c where ${w}`, vals);
    const byResult = await this.db.many(`select coalesce(c.disposition_label, '（未記録）') as label, count(*)::int as n from calls c where ${w} group by 1 order by 2 desc`, vals);
    const { from, to } = range(f);
    return { from, to, ...shape(r), uniqueNumbers: r.uniq || 0, byResult, talkThresholdSec: await this.talkTh() };
  }

  async byAgent(f = {}) {
    const vals = []; const w = where(f, vals);
    const rows = await this.db.many(`select c.agent_id, a.name, ${METRICS(await this.talkTh())} from calls c left join agents a on a.id = c.agent_id where ${w} group by c.agent_id, a.name order by count(*) desc`, vals);
    return rows.map((r) => ({ agentId: r.agent_id, name: r.name || '（未割り当て）', ...shape(r) }));
  }

  async hourly(f = {}) {
    const vals = []; const w = where(f, vals);
    const rows = await this.db.many(`select extract(hour from (c.requested_at at time zone ${JST}))::int as h, ${METRICS(await this.talkTh())} from calls c where ${w} group by 1 order by 1`, vals);
    const m = Object.fromEntries(rows.map((r) => [r.h, shape(r)]));
    return Array.from({ length: 24 }, (_, h) => ({ h, ...(m[h] || shape({ calls: 0 })) }));
  }

  async daily(f = {}) {
    const vals = []; const w = where({ from: f.from || addDaysYmd(jstDate(), -29), to: f.to, agentId: f.agentId, project: f.project }, vals);
    const rows = await this.db.many(`select to_char(c.requested_at at time zone ${JST}, 'YYYY-MM-DD') as d, ${METRICS(await this.talkTh())} from calls c where ${w} group by 1 order by 1`, vals);
    return rows.map((r) => ({ d: r.d, ...shape(r) }));
  }

  /** 曜日 × 時間帯の「つながる割合」（下限つき）。少ない件数の枠は、全体に寄せて見せる */
  async heatmap(f = {}) {
    const vals = []; const w = where({ ...f, from: f.from || addDaysYmd(jstDate(), -89) }, vals);
    const rows = await this.db.many(
      `select extract(isodow from (c.requested_at at time zone ${JST}))::int as dow, extract(hour from (c.requested_at at time zone ${JST}))::int as h,
              count(*)::int as n, count(*) filter (where c.answered)::int as a, count(*) filter (where c.disposition = 'appo')::int as appo
         from calls c where ${w} group by 1, 2`, vals);
    const tot = rows.reduce((t, r) => ({ n: t.n + r.n, a: t.a + r.a }), { n: 0, a: 0 });
    const p0 = tot.n ? tot.a / tot.n : 0;
    const K = 8;
    return {
      overall: round(p0 * 100, 1), total: tot.n,
      cells: rows.map((r) => ({ dow: r.dow, h: r.h, n: r.n, answered: r.a, appo: r.appo, rate: round(r.a / r.n * 100, 1), smooth: round((r.a + K * p0) / (r.n + K) * 100, 1), lo: round(wilson(r.a, r.n).lo * 100, 1) })),
    };
  }

  async segments(f = {}, by = 'region') {
    const col = { region: 'c.region', pref: 'c.pref', kind: 'c.number_kind', project: 'c.project' }[by] || 'c.region';
    const vals = []; const w = where({ ...f, from: f.from || addDaysYmd(jstDate(), -29) }, vals);
    const rows = await this.db.many(`select coalesce(${col}, '（不明）') as k, ${METRICS(await this.talkTh())} from calls c where ${w} group by 1 order by count(*) desc limit 60`, vals);
    return rows.map((r) => ({ key: r.k, ...shape(r) }));
  }

  /** SIM 回線ごとの健康状態：きょうの応答の割合を、ふだん（過去7日）とくらべる */
  async lines() {
    const h = await this.ctx.settings.get('health');
    const p = await this.ctx.settings.get('pacing');
    const today = jstDayStart(jstDate());
    const week = jstDayStart(addDaysYmd(jstDate(), -7));
    const rows = await this.db.many(
      `select c.device_id, coalesce(c.sim_slot, 0) as slot, d.name as device_name, d.sims, a.name as agent_name,
              count(*) filter (where c.requested_at >= $1)::int as n_today,
              count(*) filter (where c.requested_at >= $1 and c.answered)::int as a_today,
              count(*) filter (where c.requested_at >= $1 and c.end_reason = 'fast_fail')::int as ff_today,
              count(*) filter (where c.requested_at < $1)::int as n_week,
              count(*) filter (where c.requested_at < $1 and c.answered)::int as a_week,
              count(*) filter (where c.requested_at < $1 and c.end_reason = 'fast_fail')::int as ff_week,
              count(*) filter (where c.requested_at > now() - interval '1 hour')::int as n_hour
         from calls c join devices d on d.id = c.device_id left join agents a on a.id = d.agent_id
        where c.direction = 'out' and c.state <> 'failed' and c.requested_at >= $2 and not d.revoked
        group by c.device_id, coalesce(c.sim_slot, 0), d.name, d.sims, a.name order by d.name`, [today, week]);
    return rows.map((r) => {
      const sim = (r.sims || []).find((s) => Number(s.slot) === Number(r.slot)) || {};
      const label = `${r.device_name || '端末'}${(r.sims || []).length > 1 ? ` SIM${Number(r.slot) + 1}` : ''}${sim.number ? `（${sim.number.slice(0, 3)}-…-${sim.number.slice(-4)}）` : ''}${r.agent_name ? `・${r.agent_name}` : ''}`;
      const rateT = r.n_today ? r.a_today / r.n_today : null;
      const rateW = r.n_week ? r.a_week / r.n_week : null;
      const ffT = r.n_today ? r.ff_today / r.n_today : null;
      const alerts = [];
      let score = 100;
      if (r.n_today >= h.minCalls && rateW !== null && r.n_week >= h.minCalls * 2) {
        const drop = rateW > 0 ? (rateW - rateT) / rateW * 100 : 0;
        // ふだんの割合より、統計的にも明らかに低いときだけ知らせる（件数が少ない日のぶれで騒がない）
        const ciT = wilson(r.a_today, r.n_today);
        if (drop >= h.dropAlertPct && ciT.hi < rateW) {
          score -= Math.min(50, Math.round(drop));
          alerts.push({ level: 'error', text: `きょうの応答の割合が ${round(rateT * 100)}%（ふだん ${round(rateW * 100)}%）。番号が迷惑電話として表示されている・リストの質が落ちている、などが考えられます。発信の数を抑え、リストと時間帯を見直してください` });
        }
      }
      if (r.n_today >= h.minCalls && ffT !== null && ffT * 100 >= h.fastFailAlertPct) {
        score -= 25;
        alerts.push({ level: 'warn', text: `すぐ切れる通話（呼び出し ${3}秒未満）が ${round(ffT * 100)}%。電波・番号の誤り・着信の拒否が多い可能性があります` });
      }
      const dayPct = p.maxPerDay ? r.n_today / p.maxPerDay : 0;
      if (dayPct >= 0.9) { score -= 10; alerts.push({ level: 'info', text: `きょうの発信がペースの上限（${p.maxPerDay}件）の ${round(dayPct * 100)}% に達しました` }); }
      return {
        deviceId: r.device_id, slot: r.slot, label, number: sim.number || '',
        today: { calls: r.n_today, answered: r.a_today, rate: rateT === null ? null : round(rateT * 100, 1), fastFail: r.ff_today, lastHour: r.n_hour },
        week: { calls: r.n_week, answered: r.a_week, rate: rateW === null ? null : round(rateW * 100, 1), fastFail: r.ff_week },
        score: Math.max(0, score), alerts,
      };
    });
  }

  /**
   * つながりやすい時間帯（曜日×時間）。番号（地域・携帯/固定）や都道府県・案件で絞り、
   * 過去90日の記録から「少ない件数は全体に寄せた割合」で並べる。発信してよい時間・曜日だけを出す。
   */
  async bestTime({ number, pref, project, kind } = {}) {
    const n = normPhone(number);
    const vals = [];
    const w = [`c.direction = 'out'`, `c.state <> 'failed'`, `c.requested_at > now() - interval '90 days'`];
    const seg = [];
    if (pref) { vals.push(pref); w.push(`c.pref = $${vals.length}`); seg.push(pref); }
    else if (n) {
      const k = phoneKind(n);
      vals.push(k); w.push(`c.number_kind = $${vals.length}`);
      if (k === 'fixed') { vals.push(phoneRegion(n)); w.push(`c.region = $${vals.length}`); seg.push(phoneRegion(n)); } else seg.push(k === 'mobile' ? '携帯' : k);
    } else if (kind) { vals.push(kind); w.push(`c.number_kind = $${vals.length}`); seg.push(kind); }
    if (project) { vals.push(project); w.push(`c.project = $${vals.length}`); seg.push(project); }
    const rows = await this.db.many(
      `select extract(isodow from (c.requested_at at time zone ${JST}))::int as dow, extract(hour from (c.requested_at at time zone ${JST}))::int as h,
              count(*)::int as n, count(*) filter (where c.answered)::int as a from calls c where ${w.join(' and ')} group by 1, 2`, vals);
    const all = await this.db.one(`select count(*)::int as n, count(*) filter (where answered)::int as a from calls where direction = 'out' and state <> 'failed' and requested_at > now() - interval '90 days'`);
    const pAll = all.n ? all.a / all.n : 0.3;
    const segN = rows.reduce((t, r) => t + r.n, 0), segA = rows.reduce((t, r) => t + r.a, 0);
    const p0 = (segA + 20 * pAll) / (segN + 20);
    const K = 8;
    const pace = await this.ctx.settings.get('pacing');
    const ws = parseHM(pace.windowStart) ?? 0, we = parseHM(pace.windowEnd) ?? 1440;
    const days = (pace.days && pace.days.length ? pace.days : [0, 1, 2, 3, 4, 5, 6]);
    const slots = [];
    for (let dow = 1; dow <= 7; dow++) {
      const jsDow = dow % 7;
      if (pace.windowOn && !days.includes(jsDow)) continue;
      for (let h = 0; h < 24; h++) {
        if (pace.windowOn && (h * 60 + 59 < ws || h * 60 >= we)) continue;
        const r = rows.find((x) => x.dow === dow && x.h === h) || { n: 0, a: 0 };
        slots.push({ dow: jsDow, h, n: r.n, answered: r.a, rate: round((r.a + K * p0) / (r.n + K) * 100, 1), lift: p0 ? round(((r.a + K * p0) / (r.n + K) / p0 - 1) * 100, 0) : 0 });
      }
    }
    slots.sort((a, b) => b.rate - a.rate || b.n - a.n);
    // これからの7日で、いちばんつながりやすい枠（近い順に3つ）
    const top = slots.slice(0, 6);
    const now = new Date();
    const next = [];
    for (let i = 0; i < 8 && next.length < 3; i++) {
      const ymd = addDaysYmd(jstDate(now), i);
      const dayStart = jstDayStart(ymd);
      const dow = jstParts(dayStart).dow;
      for (const s of top.filter((x) => x.dow === dow).sort((a, b) => a.h - b.h)) {
        const at = new Date(dayStart.getTime() + s.h * 3600000);
        if (at.getTime() + 50 * 60000 < now.getTime()) continue;
        next.push({ at, ymd, h: s.h, rate: s.rate });
        if (next.length >= 3) break;
      }
    }
    return { segment: seg.join('・') || '全体', samples: segN, baseRate: round(p0 * 100, 1), top: top.slice(0, 5), next };
  }
}

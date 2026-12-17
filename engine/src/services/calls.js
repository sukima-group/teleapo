// 通話：発信の受付 → 端末へ指示 → 端末からの知らせ（発信・通話中・終話）→ 結果の記録
import { bad, notFound, conflict, forbidden } from '../http.js';
import { newUid, normPhone, phoneKind, phoneRegion, prefOf, clampStr, maskPhone, dialBlock } from '../util.js';
import { checkPacing } from './pacing.js';

const FINAL = new Set(['ended', 'failed', 'canceled']);
const ORDER = { sent: 1, ringing: 2, dialing: 2, offhook: 3, ended: 9, failed: 9, canceled: 9 };

export const RESULT_LABELS = { appo: 'アポ獲得', cb: '再架電', absent: '不在', refused: '断り', wrong: '不通', other: 'その他', ng: 'NG' };

export class Calls {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; }

  // ───── 発信 ─────
  async dial(agent, { to, lead = {}, clientRef, slot, deviceId, source = 'pwa', auto = false, bringFront = false } = {}) {
    const num = normPhone(to);
    if (!num) throw bad('bad_number', '電話番号の形が正しくありません');
    const blocked = dialBlock(num);
    if (blocked) throw bad('blocked_number', blocked);
    const dnc = await this.db.one('select reason from dnc where phone = $1', [num]);
    if (dnc) throw conflict('dnc', `この番号は架電禁止（NG）に入っています${dnc.reason ? `：${dnc.reason}` : ''}`);
    const device = await this.ctx.devices.pickForAgent(agent, deviceId || agent.settings?.deviceId);
    if (device.busy_call_id) {
      const busy = await this.db.one('select uid, state, requested_at from calls where id = $1', [device.busy_call_id]);
      if (busy && !FINAL.has(busy.state)) {
        const ageSec = (Date.now() - new Date(busy.requested_at).getTime()) / 1000;
        throw conflict('device_busy', 'このスマホは、いま別の通話中です。通話が終わってからもう一度押してください', { callId: busy.uid, ageSec: Math.round(ageSec) });
      }
    }
    const sims = device.sims || [];
    const useSlot = Number.isInteger(Number(slot)) && slot !== null && slot !== undefined && slot !== '' ? Number(slot)
      : (Number.isInteger(device.default_slot) ? device.default_slot : (sims[0]?.slot ?? 0));
    const sim = sims.find((s) => Number(s.slot) === useSlot) || null;
    await checkPacing(this.ctx, { deviceId: device.id, slot: useSlot });

    const L = sanitizeLead(lead);
    const uid = newUid('K');
    const call = await this.db.tx(async (t) => {
      const c = await t.one(
        `insert into calls (uid, direction, agent_id, device_id, to_number, from_number, sim_slot, line_number, lead, project, pref, region, number_kind, state, source, client_ref, auto)
         values ($1, 'out', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'sent', $13, $14, $15) returning *`,
        [uid, agent.id, device.id, num, sim?.number || null, useSlot, sim?.number || null, JSON.stringify(L), L.project || null,
          L.pref || null, phoneRegion(num), phoneKind(num), clampStr(source, 20), clientRef ? clampStr(String(clientRef), 60) : null, !!auto],
      );
      await t.query('update devices set busy_call_id = $2 where id = $1', [device.id, c.id]);
      await t.query(`insert into call_events (call_id, type, data) values ($1, 'requested', $2)`, [c.id, JSON.stringify({ source, auto: !!auto, slot: useSlot })]);
      return c;
    });
    const s = await this.ctx.settings.get('call');
    await this.ctx.devices.command(device.id, 'dial', { callId: uid, to: num, slot: useSlot, simHandle: sim?.handle || null, label: L.co || '', bringFront: !!bringFront }, (s.dialAckTimeoutSec || 12) * 1000);
    this.ctx.live?.callChanged(call.id);
    return { callId: uid, deviceId: device.id, deviceName: device.name, slot: useSlot, line: sim?.number || '', state: 'sent' };
  }

  async hangup(agent, uid) {
    const c = await this.byUid(uid);
    if (agent && c.agent_id !== agent.id) throw forbidden('ほかの人の通話です');
    if (FINAL.has(c.state)) return { state: c.state };
    await this.ctx.devices.command(c.device_id, 'hangup', { callId: c.uid }, 10000);
    await this.event(c.id, 'hangup_requested', {});
    return { state: c.state, requested: true };
  }

  /** 結果（アポ獲得・不在 など）。v126 のアプリが架電結果をサーバー（GAS）へ送るとき、同じ内容をここにも送る */
  async dispose(agent, { callId, clientRef, result, label, memo, acwSec, project }) {
    let c = null;
    if (callId) c = await this.db.one('select * from calls where uid = $1', [String(callId)]);
    if (!c && clientRef) c = await this.db.one('select * from calls where client_ref = $1 and agent_id = $2 order by id desc limit 1', [String(clientRef), agent.id]);
    if (!c) throw notFound('通話が見つかりません');
    if (c.agent_id !== agent.id) throw forbidden('ほかの人の通話です');
    const res = clampStr(String(result || ''), 20);
    const lab = clampStr(String(label || RESULT_LABELS[res] || res), 30);
    const r = await this.db.one(
      `update calls set disposition = $2, disposition_label = $3, memo = $4, acw_sec = coalesce($5, acw_sec), disposed_at = now(),
         project = coalesce(project, $6) where id = $1 returning *`,
      [c.id, res, lab, memo ? clampStr(memo, 2000) : null, Number.isFinite(Number(acwSec)) && acwSec !== null ? Math.max(0, Math.round(Number(acwSec))) : null, project ? clampStr(project, 60) : null],
    );
    await this.event(c.id, 'disposed', { result: res, label: lab });
    this.ctx.live?.callChanged(c.id);
    this.ctx.jobs?.webhook('call.disposed', await this.publicCall(r));
    return this.publicCall(r);
  }

  // ───── 端末からの知らせ ─────
  async deviceEvents(device, events = [], sentAt) {
    // 端末の時計のずれを直す（送った時刻とサーバーの時刻の差）
    const skew = Number.isFinite(Number(sentAt)) ? Date.now() - Number(sentAt) : 0;
    const fix = (t) => (Number.isFinite(Number(t)) && Number(t) > 0 ? new Date(Number(t) + skew) : null);
    const acks = [];
    for (const ev of events.slice(0, 200)) {
      try {
        await this.deviceEvent(device, ev, fix);
        if (ev.eid) acks.push(String(ev.eid));
      } catch (e) {
        this.ctx.log.warn?.('[calls] device event failed', ev?.type, e.message);
        // 内容の誤りで処理できない知らせも、受け取ったことにする（端末が送り直し続けないように）
        if (ev?.eid) acks.push(String(ev.eid));
      }
    }
    return { acks };
  }

  async deviceEvent(device, ev, fix) {
    const type = String(ev.type || '');
    switch (type) {
      case 'ack':
        await this.ctx.devices.ack(device.id, ev.cmd, { ok: ev.ok !== false, error: ev.error || null });
        if (ev.ok === false && ev.callId) await this.failByUid(ev.callId, ev.reason || 'device_error', ev.error || '発信アプリで発信できませんでした', device.id);
        return;
      case 'status':
        await this.ctx.devices.status(device, ev);
        return;
      case 'call.dialing':
        return this.advance(device, ev.callId, 'dialing', { dial_at: fix(ev.at) || new Date() }, ev);
      case 'call.offhook':
        return this.advance(device, ev.callId, 'offhook', { offhook_at: fix(ev.at) || new Date() }, ev);
      case 'call.ended':
        return this.ended(device, ev, fix);
      case 'call.failed':
        return this.failByUid(ev.callId, ev.reason || 'device_error', ev.message || '発信できませんでした', device.id);
      case 'call.incoming':
        return this.incoming(device, ev, fix);
      case 'call.incoming.answered':
        return this.incomingAnswered(device, ev, fix);
      case 'call.incoming.ended':
        return this.incomingEnded(device, ev, fix);
      case 'call.external':
        return this.external(device, ev, fix);
      case 'sms.status':
        return this.ctx.sms.markStatus(ev.smsId, ev.status, ev.error, device.id);
      case 'log':
        this.ctx.live?.deviceLog(device.id, ev);
        return;
      default:
        this.ctx.log.warn?.('[calls] unknown device event', type);
    }
  }

  async advance(device, uid, state, fields, ev) {
    const c = await this.db.one('select * from calls where uid = $1 and device_id = $2', [String(uid || ''), device.id]);
    if (!c) return;
    await this.event(c.id, state, compactEv(ev));
    if (FINAL.has(c.state) || ORDER[state] <= (ORDER[c.state] || 0)) return;
    const sets = ['state = $2']; const vals = [c.id, state];
    for (const [k, v] of Object.entries(fields)) { vals.push(v); sets.push(`${k} = coalesce(${k}, $${vals.length})`); }
    await this.db.query(`update calls set ${sets.join(', ')} where id = $1`, vals);
    this.ctx.live?.callChanged(c.id);
  }

  async ended(device, ev, fix) {
    const c = await this.db.one('select * from calls where uid = $1 and device_id = $2', [String(ev.callId || ''), device.id]);
    if (!c) return;
    await this.event(c.id, 'ended', compactEv(ev));
    if (c.state === 'ended') return; // 2回目の知らせは記録だけ
    const s = await this.ctx.settings.get('call');
    let talk = clampInt(ev.talkSec, 0, 6 * 3600);
    let ring = clampInt(ev.ringSec, 0, 600);
    let answered = typeof ev.answered === 'boolean' ? ev.answered : (talk === null ? null : talk > 0);
    let reason = 'normal';
    if (ev.logMatched === false && talk === null) {
      // 端末の通話履歴が読めなかった（許可がない等）：会話の秒数は分からない
      answered = null; ring = null; reason = 'unknown';
    } else if (!answered) reason = (ring !== null && ring < (s.shortFailSec || 3)) ? 'fast_fail' : 'no_answer';
    const r = await this.db.one(
      `update calls set state = 'ended', ended_at = coalesce($2, now()), dial_at = coalesce(dial_at, $3), offhook_at = coalesce(offhook_at, $4),
         talk_sec = $5, ring_sec = $6, answered = $7, end_reason = $8,
         line_number = coalesce(line_number, $9), meta = meta || $10::jsonb
       where id = $1 returning *`,
      [c.id, fix(ev.endAt || ev.at), fix(ev.dialAt), fix(ev.offhookAt), talk, ring, answered, reason,
        normPhone(ev.lineNumber) || null, JSON.stringify({ callLogId: ev.callLogId ?? null, logMatched: ev.logMatched ?? null, totalSec: clampInt(ev.totalSec, 0, 6 * 3600) })],
    );
    await this.db.query('update devices set busy_call_id = null where id = $1 and busy_call_id = $2', [device.id, c.id]);
    this.ctx.live?.callChanged(c.id);
    this.ctx.jobs?.webhook('call.ended', await this.publicCall(r));
    // 録音が先に届いていたら、つなぐ
    await this.ctx.recordings?.linkPending(r).catch(() => {});
  }

  async failByUid(uid, reason, message, deviceId) {
    const c = await this.db.one('select * from calls where uid = $1', [String(uid || '')]);
    if (!c || FINAL.has(c.state)) return;
    if (deviceId && c.device_id !== deviceId) return;
    await this.db.query(`update calls set state = 'failed', end_reason = $2, ended_at = now(), meta = meta || $3::jsonb where id = $1`,
      [c.id, clampStr(reason, 40), JSON.stringify({ failMessage: clampStr(message, 200) })]);
    await this.db.query('update devices set busy_call_id = null where busy_call_id = $1', [c.id]);
    await this.event(c.id, 'failed', { reason, message });
    this.ctx.live?.callChanged(c.id);
  }

  async incoming(device, ev, fix) {
    const num = normPhone(ev.number);
    const ref = `in:${device.id}:${clampStr(String(ev.localId || ev.eid || Date.now()), 40)}`;
    const ex = await this.db.one('select * from calls where client_ref = $1', [ref]);
    if (ex) return;
    const hist = num ? await this.lookup(num, { limit: 3 }) : [];
    const lead = hist.find((h) => h.lead && (h.lead.co || h.lead.pe))?.lead || {};
    const c = await this.db.one(
      `insert into calls (uid, direction, agent_id, device_id, from_number, to_number, sim_slot, lead, region, number_kind, state, requested_at, dial_at, source, client_ref)
       values ($1, 'in', $2, $3, $4, null, $5, $6, $7, $8, 'ringing', coalesce($9, now()), coalesce($9, now()), 'device', $10) returning *`,
      [newUid('K'), device.agent_id, device.id, num || null, Number(ev.slot) || 0, JSON.stringify(sanitizeLead(lead)), num ? phoneRegion(num) : null, num ? phoneKind(num) : null, fix(ev.at), ref],
    );
    await this.event(c.id, 'incoming', compactEv(ev));
    // 折り返しの電話：相手の情報（前にかけたときの記録）を、アポインターの画面と管理者の画面に出す
    const pop = { callId: c.uid, number: num, numberMasked: maskPhone(num), lead, history: hist.slice(0, 3), at: c.requested_at };
    if (device.agent_id) this.ctx.hub.publish(`agent:${device.agent_id}`, 'incoming', pop);
    this.ctx.hub.publish('live', 'incoming', { ...pop, agentId: device.agent_id });
    this.ctx.live?.callChanged(c.id);
    return pop;
  }

  async incomingAnswered(device, ev, fix) {
    const ref = `in:${device.id}:${clampStr(String(ev.localId || ''), 40)}`;
    const c = await this.db.one('select * from calls where client_ref = $1', [ref]);
    if (!c || c.state !== 'ringing') return;
    await this.db.query(`update calls set state = 'offhook', offhook_at = coalesce($2, now()) where id = $1`, [c.id, fix(ev.at)]);
    await this.event(c.id, 'answered', compactEv(ev));
    this.ctx.live?.callChanged(c.id);
  }

  async incomingEnded(device, ev, fix) {
    const ref = `in:${device.id}:${clampStr(String(ev.localId || ''), 40)}`;
    const c = await this.db.one('select * from calls where client_ref = $1', [ref]);
    if (!c || c.state === 'ended') return;
    const talk = clampInt(ev.talkSec, 0, 6 * 3600) ?? 0;
    await this.db.query(`update calls set state = 'ended', ended_at = coalesce($2, now()), talk_sec = $3, ring_sec = $4, answered = $5, end_reason = $6 where id = $1`,
      [c.id, fix(ev.at), talk, clampInt(ev.ringSec, 0, 600), talk > 0 || !!ev.answered, talk > 0 || ev.answered ? 'normal' : 'missed']);
    await this.event(c.id, 'ended', compactEv(ev));
    this.ctx.live?.callChanged(c.id);
  }

  /** このシステムを通さずに、電話アプリから直接かけた通話（設定で記録するときだけ） */
  async external(device, ev, fix) {
    const num = normPhone(ev.number);
    if (!num) return;
    const ref = `ext:${device.id}:${clampStr(String(ev.localId || ev.callLogId || ev.eid || ''), 40)}`;
    const ex = await this.db.one('select id from calls where client_ref = $1', [ref]);
    if (ex) return;
    const talk = clampInt(ev.talkSec, 0, 6 * 3600) ?? 0;
    const ring = clampInt(ev.ringSec, 0, 600);
    const s = await this.ctx.settings.get('call');
    const reason = talk > 0 ? 'normal' : (ring !== null && ring < (s.shortFailSec || 3) ? 'fast_fail' : 'no_answer');
    const c = await this.db.one(
      `insert into calls (uid, direction, agent_id, device_id, to_number, sim_slot, line_number, region, number_kind, state, requested_at, dial_at, ended_at,
         talk_sec, ring_sec, answered, end_reason, source, client_ref)
       values ($1, 'out', $2, $3, $4, $5, $6, $7, $8, 'ended', coalesce($9, now()), coalesce($9, now()), coalesce($10, now()), $11, $12, $13, $14, 'external', $15) returning *`,
      [newUid('K'), device.agent_id, device.id, num, Number(ev.slot) || 0, normPhone(ev.lineNumber) || null, phoneRegion(num), phoneKind(num), fix(ev.dialAt), fix(ev.endAt),
        talk, ring, talk > 0, reason, ref],
    );
    await this.event(c.id, 'external', compactEv(ev));
    this.ctx.live?.callChanged(c.id);
  }

  // ───── 見る ─────
  async byUid(uid) {
    const c = await this.db.one('select * from calls where uid = $1', [String(uid || '')]);
    if (!c) throw notFound('通話が見つかりません');
    return c;
  }
  async detail(uid) {
    const c = await this.byUid(uid);
    const events = await this.db.many('select at, type, data from call_events where call_id = $1 order by id', [c.id]);
    const rec = c.recording_id ? await this.db.one('select uid, file_name, size, mime, recorded_at, gas_status, ai_status, ai from recordings where id = $1', [c.recording_id]) : null;
    const agent = c.agent_id ? await this.db.one('select id, name, pin from agents where id = $1', [c.agent_id]) : null;
    const device = c.device_id ? await this.db.one('select id, name, model from devices where id = $1', [c.device_id]) : null;
    return { ...(await this.publicCall(c)), events, recording: rec, agent, device };
  }

  async list(f = {}) {
    const where = []; const vals = [];
    const p = (v) => { vals.push(v); return `$${vals.length}`; };
    if (f.from) where.push(`c.requested_at >= ${p(new Date(f.from))}`);
    if (f.to) where.push(`c.requested_at < ${p(new Date(f.to))}`);
    if (f.agentId) where.push(`c.agent_id = ${p(Number(f.agentId))}`);
    if (f.deviceId) where.push(`c.device_id = ${p(Number(f.deviceId))}`);
    if (f.direction === 'in' || f.direction === 'out') where.push(`c.direction = ${p(f.direction)}`);
    if (f.answered === 'true' || f.answered === true) where.push('c.answered = true');
    if (f.answered === 'false' || f.answered === false) where.push('c.answered = false');
    if (f.result) where.push(`c.disposition = ${p(String(f.result))}`);
    if (f.state) where.push(`c.state = ${p(String(f.state))}`);
    if (f.number) {
      const n = String(f.number).replace(/\D/g, '');
      if (n) { const k = p(`%${n}%`); where.push(`(c.to_number like ${k} or c.from_number like ${k})`); }
    }
    if (f.q) { const k = p(`%${String(f.q).slice(0, 50)}%`); where.push(`(c.lead->>'co' ilike ${k} or c.lead->>'pe' ilike ${k} or c.memo ilike ${k})`); }
    if (f.hasRecording === true || f.hasRecording === 'true') where.push('c.recording_id is not null');
    if (f.before) where.push(`c.id < ${p(Number(f.before))}`);
    const lim = Math.min(1000, Math.max(1, Number(f.limit) || 100));
    vals.push(lim);
    const rows = await this.db.many(
      `select c.*, a.name as agent_name, d.name as device_name from calls c left join agents a on a.id = c.agent_id left join devices d on d.id = c.device_id
        ${where.length ? 'where ' + where.join(' and ') : ''} order by c.id desc limit $${vals.length}`, vals);
    return Promise.all(rows.map((r) => this.publicCall(r)));
  }

  /** 番号の前の記録（折り返しの着信・同じ先への重複の確認） */
  async lookup(number, { limit = 5 } = {}) {
    const n = normPhone(number);
    if (!n) return [];
    const rows = await this.db.many(
      `select c.*, a.name as agent_name from calls c left join agents a on a.id = c.agent_id
        where (c.to_number = $1 or c.from_number = $1) order by c.id desc limit $2`, [n, Math.min(20, limit)]);
    return rows.map((r) => ({
      callId: r.uid, direction: r.direction, at: r.requested_at, agent: r.agent_name, answered: r.answered, talkSec: r.talk_sec,
      result: r.disposition, resultLabel: r.disposition_label, memo: r.memo ? clampStr(r.memo, 120) : '', lead: r.lead,
    }));
  }

  async publicCall(c) {
    return {
      id: c.uid, direction: c.direction, agentId: c.agent_id, agentName: c.agent_name, deviceId: c.device_id, deviceName: c.device_name,
      to: c.to_number, from: c.from_number, slot: c.sim_slot, line: c.line_number, lead: c.lead || {}, project: c.project, pref: c.pref, region: c.region,
      kind: c.number_kind, state: c.state, requestedAt: c.requested_at, dialAt: c.dial_at, offhookAt: c.offhook_at, endedAt: c.ended_at,
      ringSec: c.ring_sec, talkSec: c.talk_sec, answered: c.answered, endReason: c.end_reason, result: c.disposition, resultLabel: c.disposition_label,
      memo: c.memo, acwSec: c.acw_sec, source: c.source, auto: c.auto, recording: !!c.recording_id, clientRef: c.client_ref,
      failMessage: c.meta?.failMessage || null,
    };
  }

  async event(callId, type, data) {
    await this.db.query('insert into call_events (call_id, type, data) values ($1, $2, $3)', [callId, type, JSON.stringify(data || {})]);
  }

  // ───── 見回り（タイマー） ─────
  async sweepTimeouts() {
    const s = await this.ctx.settings.get('call');
    // 指示を送ったのに、端末が発信を始めない
    const stuck = await this.db.many(
      `select uid from calls where state = 'sent' and requested_at < now() - ($1 || ' seconds')::interval limit 100`, [String((s.dialAckTimeoutSec || 12) + 3)]);
    for (const r of stuck) await this.failByUid(r.uid, 'device_timeout', '発信アプリから返事がありませんでした');
    // 終わりの知らせが来ない（端末の電源が切れた など）
    const long = await this.db.many(
      `select id, uid, device_id from calls where (state in ('dialing','offhook') and requested_at < now() - ($1 || ' minutes')::interval)
          or (state = 'ringing' and requested_at < now() - interval '10 minutes') limit 100`, [String(s.maxCallMin || 120)]);
    for (const r of long) {
      await this.db.query(`update calls set state = 'ended', end_reason = 'lost', ended_at = now() where id = $1`, [r.id]);
      await this.db.query('update devices set busy_call_id = null where busy_call_id = $1', [r.id]);
      await this.event(r.id, 'lost', {});
    }
    await this.ctx.devices.sweepCommands();
  }
}

export function sanitizeLead(l = {}) {
  const o = {};
  const str = (k, n) => { if (l[k] !== undefined && l[k] !== null && String(l[k]).trim() !== '') o[k] = clampStr(String(l[k]).trim(), n); };
  str('co', 80); str('pe', 40); str('ad', 120); str('project', 60); str('list', 60); str('src', 20); str('lid', 40); str('industry', 40);
  o.pref = prefOf(l.pref || l.ad || '') || undefined;
  if (o.project === undefined && l.proj) o.project = clampStr(String(l.proj), 60);
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

function clampInt(v, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(lo, Math.min(hi, Math.round(n)));
}
function compactEv(ev) {
  const o = {};
  for (const k of ['eid', 'at', 'talkSec', 'ringSec', 'answered', 'slot', 'reason', 'message', 'callLogId', 'logMatched', 'localId']) if (ev?.[k] !== undefined) o[k] = ev[k];
  return o;
}

// SMS：端末の SIM から送る（通話のあとのお礼・資料の URL・日時の確認など）
import { bad, conflict, forbidden } from '../http.js';
import { newUid, normPhone, phoneKind, clampStr, jstDate, jstDayStart } from '../util.js';

export const SMS_MAX = 660;

export function renderTemplate(body, vars = {}) {
  return String(body || '').replace(/\{([^{}]{1,10})\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m));
}

export class Sms {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; }

  async send(agent, { to, body, template, vars, callId, slot } = {}) {
    const s = await this.ctx.settings.get('sms');
    if (!s.enabled) throw forbidden('SMS は管理者が止めています');
    const num = normPhone(to);
    if (!num) throw bad('bad_number', '電話番号の形が正しくありません');
    if (phoneKind(num) !== 'mobile') throw bad('not_mobile', 'SMS は携帯電話の番号（070・080・090）にだけ送れます');
    const dnc = await this.db.one('select 1 from dnc where phone = $1', [num]);
    if (dnc) throw conflict('dnc', 'この番号は架電禁止（NG）に入っています');
    let text = body;
    if (!text && template) {
      const t = (s.templates || []).find((x) => x.id === template);
      if (!t) throw bad('bad_template', 'ひな形が見つかりません');
      text = t.body;
    }
    text = renderTemplate(text, { 自分: agent.name, ...(vars || {}) }).trim();
    if (!text) throw bad('empty', '本文を入れてください');
    if (/\{[^{}]{1,10}\}/.test(text)) throw bad('unfilled', '本文に、まだ埋めていない {…} があります');
    if (text.length > SMS_MAX) throw bad('too_long', `本文は ${SMS_MAX} 文字までです（いま ${text.length} 文字）`);
    const device = await this.ctx.devices.pickForAgent(agent);
    const today = await this.db.one(`select count(*)::int as n from sms where device_id = $1 and created_at >= $2 and status <> 'failed'`, [device.id, jstDayStart(jstDate())]);
    if (today.n >= (s.dailyLimitPerDevice || 60)) throw conflict('sms_limit', `このスマホのきょうの SMS が上限（${s.dailyLimitPerDevice}通）に達しました`);
    let call = null;
    if (callId) call = await this.db.one('select id from calls where uid = $1 and agent_id = $2', [String(callId), agent.id]);
    const uid = newUid('S');
    const useSlot = Number.isInteger(Number(slot)) && slot !== null && slot !== undefined && slot !== '' ? Number(slot) : (device.default_slot ?? 0);
    const row = await this.db.one(
      `insert into sms (uid, agent_id, device_id, call_id, to_number, body, template, sim_slot) values ($1, $2, $3, $4, $5, $6, $7, $8) returning *`,
      [uid, agent.id, device.id, call?.id || null, num, text, template ? clampStr(template, 30) : null, useSlot],
    );
    const sim = (device.sims || []).find((x) => Number(x.slot) === useSlot);
    await this.ctx.devices.command(device.id, 'sms', { smsId: uid, to: num, body: text, slot: useSlot, subId: sim?.subId ?? null }, 60000);
    this.ctx.hub.publish(`agent:${agent.id}`, 'sms', this.pub(row));
    return this.pub(row);
  }

  async markStatus(uid, status, error, deviceId) {
    const st = ['sent', 'delivered', 'failed'].includes(status) ? status : null;
    if (!st) return;
    const r = await this.db.one('select * from sms where uid = $1', [String(uid || '')]);
    if (!r || (deviceId && r.device_id !== deviceId)) return;
    if (r.status === 'delivered' && st !== 'delivered') return;
    const col = st === 'sent' ? ', sent_at = coalesce(sent_at, now())' : st === 'delivered' ? ', delivered_at = coalesce(delivered_at, now())' : '';
    const row = await this.db.one(`update sms set status = $2, error = $3 ${col} where id = $1 returning *`, [r.id, st, error ? clampStr(error, 200) : null]);
    if (row.agent_id) this.ctx.hub.publish(`agent:${row.agent_id}`, 'sms', this.pub(row));
    this.ctx.hub.publish('live', 'sms', this.pub(row));
  }

  async list({ limit = 100, agentId } = {}) {
    const lim = Math.min(500, Number(limit) || 100);
    const rows = agentId
      ? await this.db.many('select s.*, a.name as agent_name from sms s left join agents a on a.id = s.agent_id where s.agent_id = $1 order by s.id desc limit $2', [Number(agentId), lim])
      : await this.db.many('select s.*, a.name as agent_name from sms s left join agents a on a.id = s.agent_id order by s.id desc limit $1', [lim]);
    return rows.map((r) => this.pub(r));
  }

  pub(r) {
    return { id: r.uid, to: r.to_number, body: r.body, template: r.template, status: r.status, error: r.error, createdAt: r.created_at, sentAt: r.sent_at, deliveredAt: r.delivered_at, agentName: r.agent_name };
  }
}

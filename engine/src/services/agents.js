// アポインター（v126 の名簿と同じ人。PIN で対応づける）
import { bad, notFound } from '../http.js';
import { clampStr } from '../util.js';

export const PRESENCE = {
  offline: 'オフライン',
  available: '待機',
  dialing: '発信中',
  talking: '通話中',
  ringing: '着信中',
  acw: '後処理',
  break: '休憩',
  meeting: '面談・研修',
};

export class Agents {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; }

  async list({ includeRetired = false } = {}) {
    return this.db.many(
      `select a.*, (select count(*)::int from devices d where d.agent_id = a.id and not d.revoked) as device_count,
              (select count(*)::int from sessions s where s.agent_id = a.id and s.kind = 'agent' and not s.revoked) as app_links
         from agents a ${includeRetired ? '' : "where a.status = 'active'"} order by a.status, a.name`,
    );
  }
  async get(id) {
    const a = await this.db.one('select * from agents where id = $1', [Number(id)]);
    if (!a) throw notFound('アポインターが見つかりません');
    return a;
  }
  async byPin(pin) {
    return this.db.one(`select * from agents where pin = $1 and status = 'active'`, [String(pin)]);
  }
  async create({ name, pin, email, team }) {
    const nm = clampStr(String(name || '').trim(), 40);
    if (!nm) throw bad('bad_name', '名前を入れてください');
    const p = normPin(pin);
    if (p) {
      const dup = await this.byPin(p);
      if (dup) throw bad('dup_pin', `PIN ${p} は ${dup.name} さんが使っています`);
    }
    return this.db.one('insert into agents (name, pin, email, team) values ($1, $2, $3, $4) returning *',
      [nm, p || null, email ? clampStr(email, 120) : null, team ? clampStr(team, 40) : null]);
  }
  async update(id, patch) {
    const a = await this.get(id);
    const name = patch.name !== undefined ? clampStr(String(patch.name).trim(), 40) : a.name;
    const pin = patch.pin !== undefined ? (normPin(patch.pin) || null) : a.pin;
    if (pin && pin !== a.pin) {
      const dup = await this.byPin(pin);
      if (dup && dup.id !== a.id) throw bad('dup_pin', `PIN ${pin} は ${dup.name} さんが使っています`);
    }
    const email = patch.email !== undefined ? (patch.email ? clampStr(patch.email, 120) : null) : a.email;
    const team = patch.team !== undefined ? (patch.team ? clampStr(patch.team, 40) : null) : a.team;
    const status = patch.status === 'retired' || patch.status === 'active' ? patch.status : a.status;
    const settings = patch.settings ? { ...a.settings, ...patch.settings } : a.settings;
    const r = await this.db.one(
      'update agents set name=$2, pin=$3, email=$4, team=$5, status=$6, settings=$7 where id=$1 returning *',
      [a.id, name, pin, email, team, status, JSON.stringify(settings)],
    );
    if (status === 'retired' && a.status !== 'retired') {
      // 退職：アプリの接続を切り、端末の割り当てを外す（通話の記録は残す）
      await this.ctx.auth.revokeAgentSessions(a.id);
      await this.db.query('update devices set agent_id = null where agent_id = $1', [a.id]);
    }
    return r;
  }

  async setPresence(agentId, state, note) {
    if (!PRESENCE[state]) throw bad('bad_state', '状態が正しくありません');
    const cur = await this.db.one('select presence from agents where id = $1', [agentId]);
    if (!cur) return;
    await this.db.query('update agents set presence = $2, presence_at = now(), presence_note = $3 where id = $1', [agentId, state, note ? clampStr(note, 60) : null]);
    if (cur.presence !== state) {
      await this.db.query('insert into presence_log (agent_id, state) values ($1, $2)', [agentId, state]);
    }
    this.ctx.live?.agentChanged(agentId);
  }

  /** v126 の名簿（PIN・氏名）をまとめて取り込む。すでにある PIN は名前だけ合わせる */
  async importRoster(rows) {
    let created = 0, updated = 0;
    for (const r of rows || []) {
      const pin = normPin(r.pin); const name = clampStr(String(r.name || r.nm || '').trim(), 40);
      if (!pin || !name) continue;
      const ex = await this.db.one('select * from agents where pin = $1', [pin]);
      if (ex) {
        if (ex.name !== name) { await this.db.query('update agents set name = $2 where id = $1', [ex.id, name]); updated++; }
      } else {
        await this.db.query('insert into agents (name, pin) values ($1, $2)', [name, pin]);
        created++;
      }
    }
    return { created, updated };
  }
}

export function normPin(p) {
  const s = String(p ?? '').replace(/\D/g, '');
  if (!s) return '';
  return s.length < 3 ? s.padStart(3, '0') : s.slice(0, 6);
}

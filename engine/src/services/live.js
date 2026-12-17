// ライブ（管理者のリアルタイムの画面）：だれが・いま何をしているか・きょうの数字・知らせ
import { jstDate, jstDayStart, maskPhone } from '../util.js';
import { PRESENCE } from './agents.js';

const ACTIVE = ['sent', 'dialing', 'offhook', 'ringing'];

export class Live {
  constructor(ctx) {
    this.ctx = ctx; this.db = ctx.db; this.hub = ctx.hub;
    this.pending = new Map(); // agentId -> timer（まとめて送る）
    this.devLogs = new Map(); // deviceId -> 最近のログ
  }

  async agentRows(agentIds) {
    const dayStart = jstDayStart(jstDate());
    const agents = agentIds
      ? await this.db.many(`select * from agents where status = 'active' and id = any($1::bigint[]) order by name`, [agentIds])
      : await this.db.many(`select * from agents where status = 'active' order by name`);
    if (!agents.length) return [];
    const ids = agents.map((a) => a.id);
    const devices = await this.db.many('select * from devices where agent_id = any($1::bigint[]) and not revoked order by last_seen_at desc nulls last', [ids]);
    const stats = await this.db.many(
      `select agent_id, count(*) filter (where direction = 'out' and state <> 'failed')::int as calls,
              count(*) filter (where direction = 'out' and answered)::int as answered,
              coalesce(sum(talk_sec) filter (where answered), 0)::int as talk_sec,
              count(*) filter (where disposition = 'appo')::int as appo,
              count(*) filter (where direction = 'in')::int as incoming,
              max(requested_at) as last_at
         from calls where requested_at >= $1 and agent_id = any($2::bigint[]) group by agent_id`, [dayStart, ids]);
    const cur = await this.db.many(
      `select distinct on (c.agent_id) c.* from calls c where c.agent_id = any($1::bigint[]) and c.requested_at > now() - interval '3 hours'
        order by c.agent_id, c.id desc`, [ids]);
    const s = Object.fromEntries(stats.map((r) => [r.agent_id, r]));
    const c = Object.fromEntries(cur.map((r) => [r.agent_id, r]));
    return agents.map((a) => {
      const devs = devices.filter((d) => d.agent_id === a.id).map((d) => this.pubDevice(d));
      const call = c[a.id] || null;
      return {
        id: a.id, name: a.name, pin: a.pin, team: a.team,
        presence: a.presence, presenceAt: a.presence_at, presenceNote: a.presence_note,
        state: deriveState(a, call, devs),
        call: call ? pubLiveCall(call) : null,
        devices: devs,
        today: s[a.id] ? { calls: s[a.id].calls, answered: s[a.id].answered, talkSec: s[a.id].talk_sec, appo: s[a.id].appo, incoming: s[a.id].incoming, lastAt: s[a.id].last_at } : { calls: 0, answered: 0, talkSec: 0, appo: 0, incoming: 0, lastAt: null },
      };
    });
  }

  pubDevice(d) {
    return {
      id: d.id, name: d.name, model: d.model, online: !!d.online && this.ctx.devices.isConnected(d.id), lastSeenAt: d.last_seen_at,
      battery: d.battery, charging: d.charging, signal: d.signal, network: d.network, sims: d.sims, defaultSlot: d.default_slot,
      appVersion: d.app_version, appVersionCode: d.app_version_code, perms: d.perms, rec: d.rec, busy: !!d.busy_call_id, agentId: d.agent_id,
    };
  }

  async snapshot() {
    const agents = await this.agentRows(null);
    const team = agents.reduce((t, a) => {
      t.calls += a.today.calls; t.answered += a.today.answered; t.talkSec += a.today.talkSec; t.appo += a.today.appo;
      t.states[a.state.key] = (t.states[a.state.key] || 0) + 1;
      return t;
    }, { calls: 0, answered: 0, talkSec: 0, appo: 0, states: {} });
    const recent = await this.db.many(
      `select c.*, a.name as agent_name from calls c left join agents a on a.id = c.agent_id order by c.requested_at desc, c.id desc limit 25`);
    const hourly = await this.db.many(
      `select extract(hour from (requested_at at time zone 'Asia/Tokyo'))::int as h, count(*) filter (where direction='out' and state <> 'failed')::int as calls,
              count(*) filter (where answered and direction='out')::int as answered, count(*) filter (where disposition='appo')::int as appo
         from calls where requested_at >= $1 group by 1 order by 1`, [jstDayStart(jstDate())]);
    const alerts = await this.alerts(agents);
    const unassigned = (await this.db.many('select * from devices where agent_id is null and not revoked')).map((d) => this.pubDevice(d));
    return { at: new Date().toISOString(), agents, team, recent: recent.map(pubLiveCall), hourly, alerts, unassigned, presenceLabels: PRESENCE };
  }

  async alerts(agents) {
    const out = [];
    for (const a of agents) {
      for (const d of a.devices) {
        if (d.online && typeof d.battery === 'number' && d.battery <= 20 && !d.charging) out.push({ level: 'warn', kind: 'battery', agentId: a.id, text: `${a.name}さんのスマホの電池が ${d.battery}% です（充電してください）` });
        if (d.perms && Object.values(d.perms).some((v) => v === false)) out.push({ level: 'warn', kind: 'perms', agentId: a.id, text: `${a.name}さんの発信アプリに、まだ許可していない項目があります` });
        if (d.rec && d.rec.sync && d.rec.ok === false) out.push({ level: 'warn', kind: 'rec', agentId: a.id, text: `${a.name}さんのスマホの録音が見つかりません（${d.rec.message || '自動録音の設定をご確認ください'}）` });
      }
      if (['available', 'dialing', 'talking', 'acw'].includes(a.presence) && a.devices.length && !a.devices.some((d) => d.online)) {
        out.push({ level: 'error', kind: 'offline', agentId: a.id, text: `${a.name}さんは稼働中ですが、発信アプリがつながっていません` });
      }
      if (a.state.key === 'acw' && a.state.sinceSec > 180) out.push({ level: 'info', kind: 'acw', agentId: a.id, text: `${a.name}さんの後処理が ${Math.floor(a.state.sinceSec / 60)} 分を超えています` });
    }
    try {
      const lines = await this.ctx.analytics.lines();
      for (const l of lines) for (const al of l.alerts) out.push({ level: al.level, kind: 'line', text: `${l.label}：${al.text}` });
    } catch { /* 集計に失敗しても画面は出す */ }
    const missing = await this.db.one(
      `select count(*)::int as n from calls c join devices d on d.id = c.device_id where c.answered and c.talk_sec >= 30 and c.recording_id is null
         and c.ended_at between now() - interval '3 hours' and now() - interval '10 minutes' and coalesce((d.config->>'recordingSync')::boolean, true)`);
    if (missing.n > 0) out.push({ level: 'warn', kind: 'rec_missing', text: `会話になった通話のうち ${missing.n} 件の録音が、まだ届いていません（3時間以内）` });
    // v126 のドライブ（GAS）へ録音を送っていないとき：v126 の「録音の集計・届いていない録音」の表示に入らない
    try {
      const gas = await this.ctx.settings.get('gas');
      if (!gas.enabled || !gas.relayRecordings) {
        const r = await this.db.one(`select count(*)::int as n from recordings where deleted_at is null and created_at > now() - interval '7 days'`);
        if (r.n > 0) out.push({ level: 'info', kind: 'gas_relay_off', text: '録音を v126 のドライブへ送る設定が OFF です。v126 の録音の集計・「届いていない録音」の表示に入りません（設定 → v126 との連携）' });
      }
      const g = await this.db.one(`select count(*) filter (where gas_status = 'failed')::int as failed, count(*) filter (where gas_status = 'retrying')::int as retrying
          from recordings where deleted_at is null and created_at > now() - interval '2 days'`);
      if (g.failed + g.retrying > 0) out.push({ level: g.failed ? 'error' : 'warn', kind: 'gas_relay_fail', text: `v126 のドライブへの録音の送信が ${g.failed + g.retrying} 件、うまくいっていません（設定 → v126 との連携 → 「つながるか試す」。名簿の PIN が v126 と同じかも確かめてください）` });
    } catch { /* 何もしない */ }
    // 録音の保存先（パソコンの外付け HDD）
    try {
      const pcs = await this.db.many('select name, last_seen_at, status from archivers where not revoked');
      if (pcs.length) {
        const p = await this.db.one(`select count(*)::int as n from recordings where archived_at is null and deleted_at is null and storage_key is not null and created_at < now() - interval '90 minutes'`);
        const seen = Math.max(...pcs.map((x) => (x.last_seen_at ? new Date(x.last_seen_at).getTime() : 0)));
        const ago = seen ? Math.round((Date.now() - seen) / 60000) : null;
        if (p.n > 0) out.push({ level: 'warn', kind: 'archive_pending', text: `パソコン（外付け HDD）にまだ保存できていない録音が ${p.n} 件あります${ago !== null ? `（パソコンからの最後の連絡：${ago}分前）` : ''}。パソコンの電源と、外付け HDD のつなぎを確かめてください` });
        for (const x of pcs) {
          const st = x.status || {};
          if (st.folderOk === false) out.push({ level: 'error', kind: 'archive_folder', text: `${x.name}：保存先のフォルダ（${st.folder || ''}）が見つかりません。外付け HDD がつながっているか確かめてください` });
          else if (typeof st.freeBytes === 'number' && st.freeBytes < 5 * 1024 ** 3) out.push({ level: 'warn', kind: 'archive_space', text: `${x.name}：外付け HDD の空きが ${(st.freeBytes / 1024 ** 3).toFixed(1)}GB です。古い録音を移すか、HDD を替えてください` });
          if (st.lastError) out.push({ level: 'warn', kind: 'archive_error', text: `${x.name}：録音の保存でエラー（${st.lastError}）` });
        }
      }
    } catch { /* 何もしない */ }
    return out;
  }

  // ───── 変化を知らせる ─────
  callChanged(callId) {
    this.db.one('select c.*, a.name as agent_name from calls c left join agents a on a.id = c.agent_id where c.id = $1', [callId]).then((c) => {
      if (!c) return;
      const pub = pubLiveCall(c);
      this.hub.publish('live', 'call', pub);
      if (c.agent_id) {
        this.hub.publish(`agent:${c.agent_id}`, 'call', { ...pub, to: c.to_number, from: c.from_number, lead: c.lead });
        this.agentChanged(c.agent_id);
      }
    }).catch((e) => this.ctx.log.warn?.('[live] call', e.message));
  }
  deviceChanged(deviceId) {
    this.db.one('select * from devices where id = $1', [deviceId]).then((d) => {
      if (!d) return;
      const pub = this.pubDevice(d);
      this.hub.publish('live', 'device', pub);
      if (d.agent_id) { this.hub.publish(`agent:${d.agent_id}`, 'device', pub); this.agentChanged(d.agent_id); }
    }).catch((e) => this.ctx.log.warn?.('[live] device', e.message));
  }
  agentChanged(agentId) {
    if (this.pending.has(agentId)) return;
    const t = setTimeout(async () => {
      this.pending.delete(agentId);
      try {
        const [row] = await this.agentRows([agentId]);
        if (row) { this.hub.publish('live', 'agent', row); this.hub.publish(`agent:${agentId}`, 'me', row); }
      } catch (e) { this.ctx.log.warn?.('[live] agent', e.message); }
    }, 120);
    t.unref?.();
    this.pending.set(agentId, t);
  }
  deviceLog(deviceId, ev) {
    const arr = this.devLogs.get(deviceId) || [];
    arr.push({ at: Date.now(), level: String(ev.level || 'info').slice(0, 8), msg: String(ev.msg || '').slice(0, 300) });
    while (arr.length > 200) arr.shift();
    this.devLogs.set(deviceId, arr);
    if (ev.level === 'error') this.hub.publish('live', 'devlog', { deviceId, ...arr[arr.length - 1] });
  }
  logsOf(deviceId) { return this.devLogs.get(Number(deviceId)) || []; }
}

export function deriveState(agent, call, devices) {
  const now = Date.now();
  if (call && ACTIVE.includes(call.state)) {
    const since = new Date(call.dial_at || call.requested_at).getTime();
    if (call.direction === 'in') return call.state === 'ringing'
      ? { key: 'ringing', label: '着信中', sinceSec: Math.round((now - since) / 1000) }
      : { key: 'talking', label: '着信・通話中', sinceSec: Math.round((now - since) / 1000) };
    return { key: call.state === 'sent' ? 'dialing' : 'talking', label: call.state === 'sent' ? '発信中' : '通話中（呼出・会話）', sinceSec: Math.round((now - since) / 1000) };
  }
  if (call && call.state === 'ended' && !call.disposed_at && call.direction === 'out' && call.ended_at && now - new Date(call.ended_at).getTime() < 15 * 60000 && call.source !== 'external') {
    return { key: 'acw', label: '後処理', sinceSec: Math.round((now - new Date(call.ended_at).getTime()) / 1000) };
  }
  const online = devices.some((d) => d.online);
  const p = agent.presence || 'offline';
  if (p === 'break' || p === 'meeting') return { key: p, label: PRESENCE[p], sinceSec: agent.presence_at ? Math.round((now - new Date(agent.presence_at).getTime()) / 1000) : 0 };
  if (p === 'offline' && !online) return { key: 'offline', label: 'オフライン', sinceSec: 0 };
  return { key: 'available', label: online ? '待機' : '待機（発信アプリ未接続）', sinceSec: agent.presence_at ? Math.round((now - new Date(agent.presence_at).getTime()) / 1000) : 0 };
}

export function pubLiveCall(c) {
  return {
    id: c.uid, agentId: c.agent_id, agentName: c.agent_name, deviceId: c.device_id, direction: c.direction, state: c.state,
    number: maskPhone(c.direction === 'in' ? c.from_number : c.to_number), co: c.lead?.co || '', project: c.project || c.lead?.project || '',
    requestedAt: c.requested_at, dialAt: c.dial_at, endedAt: c.ended_at, ringSec: c.ring_sec, talkSec: c.talk_sec, answered: c.answered,
    endReason: c.end_reason, result: c.disposition, resultLabel: c.disposition_label, recording: !!c.recording_id, source: c.source, slot: c.sim_slot,
    failMessage: c.meta?.failMessage || null,
  };
}

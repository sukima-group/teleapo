// 端末（発信アプリを入れたスマホ）：つなぐ・状態・指示を届ける
import { bad, notFound, conflict } from '../http.js';
import { newUid, clampStr, normPhone } from '../util.js';
import { audit } from './audit.js';

export class Devices {
  constructor(ctx) {
    this.ctx = ctx; this.db = ctx.db; this.hub = ctx.hub;
    this.offlineTimers = new Map();
  }

  async list() {
    return this.db.many(`select d.*, a.name as agent_name, a.pin as agent_pin from devices d left join agents a on a.id = d.agent_id
                          where not d.revoked order by d.online desc, d.last_seen_at desc nulls last`);
  }
  async get(id) {
    const d = await this.db.one('select d.*, a.name as agent_name from devices d left join agents a on a.id = d.agent_id where d.id = $1', [Number(id)]);
    if (!d) throw notFound('端末が見つかりません');
    return d;
  }

  /** 発信アプリをつなぐ（接続コードで）。新しい端末を作り、端末用のトークンを返す */
  async pair({ code, info = {}, ip }) {
    const agentId = await this.ctx.auth.useLinkCode(code, 'device');
    const agent = await this.ctx.agents.get(agentId);
    const d = await this.db.one(
      `insert into devices (agent_id, name, model, os, app_version, app_version_code, sims, last_seen_at)
       values ($1, $2, $3, $4, $5, $6, $7, now()) returning *`,
      [agentId, clampStr(info.name || `${agent.name}さんのスマホ`, 40), clampStr(info.model || '', 60), clampStr(info.os || '', 40),
        clampStr(info.appVersion || '', 20), Number(info.appVersionCode) || null, JSON.stringify(sanitizeSims(info.sims))],
    );
    const token = await this.ctx.auth.issueDeviceToken(d.id);
    await audit(this.db, { actor: `agent:${agentId}`, action: 'device.pair', target: `device:${d.id}`, detail: { model: d.model }, ip });
    this.ctx.live?.deviceChanged(d.id);
    return { token, device: d, agent: { id: agent.id, name: agent.name } };
  }

  async update(id, patch, by) {
    const d = await this.get(id);
    const name = patch.name !== undefined ? clampStr(String(patch.name), 40) : d.name;
    const agentId = patch.agentId !== undefined ? (patch.agentId ? Number(patch.agentId) : null) : d.agent_id;
    if (agentId) await this.ctx.agents.get(agentId);
    const defaultSlot = patch.defaultSlot !== undefined ? (patch.defaultSlot === null ? null : Number(patch.defaultSlot)) : d.default_slot;
    let sims = d.sims || [];
    if (Array.isArray(patch.simLabels)) {
      // 端末からは番号が読めないことが多い。管理者が回線の番号・名前を入れられるようにする
      sims = sims.map((s) => {
        const p = patch.simLabels.find((x) => Number(x.slot) === Number(s.slot));
        if (!p) return s;
        return { ...s, label: clampStr(p.label ?? s.label ?? '', 30), number: normPhone(p.number) || s.number || '' };
      });
    }
    const config = patch.config ? { ...d.config, ...sanitizeConfig(patch.config) } : d.config;
    const r = await this.db.one('update devices set name=$2, agent_id=$3, default_slot=$4, sims=$5, config=$6 where id=$1 returning *',
      [d.id, name, agentId, defaultSlot, JSON.stringify(sims), JSON.stringify(config)]);
    await audit(this.db, { actor: by, action: 'device.update', target: `device:${d.id}`, detail: patch });
    if (patch.config) await this.pushConfig(d.id);
    this.ctx.live?.deviceChanged(d.id);
    return r;
  }

  async revoke(id, by) {
    const d = await this.get(id);
    await this.db.query('update devices set revoked = true, online = false where id = $1', [d.id]);
    await this.ctx.auth.revokeDeviceSessions(d.id);
    this.hub.publish(`device:${d.id}`, 'revoked', { message: '管理者が接続を解除しました' });
    for (const c of this.hub.connsOf(`device:${d.id}`)) c.close?.();
    await audit(this.db, { actor: by, action: 'device.revoke', target: `device:${d.id}` });
    this.ctx.live?.deviceChanged(d.id);
  }

  /** 端末の状態（電池・電波・SIM・権限・録音の設定）を受け取る */
  async status(device, s = {}) {
    const sims = s.sims ? sanitizeSims(s.sims, device.sims) : device.sims;
    await this.db.query(
      `update devices set last_seen_at = now(), online = true,
         battery = coalesce($2, battery), charging = coalesce($3, charging), signal = coalesce($4, signal), network = coalesce($5, network),
         sims = $6, perms = coalesce($7, perms), rec = coalesce($8, rec), app_version = coalesce($9, app_version),
         app_version_code = coalesce($10, app_version_code), model = coalesce($11, model), os = coalesce($12, os)
       where id = $1`,
      [device.id, numOrNull(s.battery), typeof s.charging === 'boolean' ? s.charging : null, numOrNull(s.signal), s.network ? clampStr(s.network, 20) : null,
        JSON.stringify(sims), s.perms ? JSON.stringify(s.perms) : null, s.rec ? JSON.stringify(s.rec) : null,
        s.appVersion ? clampStr(s.appVersion, 20) : null, numOrNull(s.appVersionCode), s.model ? clampStr(s.model, 60) : null, s.os ? clampStr(s.os, 40) : null],
    );
    this.ctx.live?.deviceChanged(device.id);
  }

  // ───── つながっている間の扱い ─────
  async onStreamOpen(device, conn) {
    // 同じ端末の古い接続は閉じる（指示が2回届かないように）
    for (const c of this.hub.connsOf(`device:${device.id}`)) if (c !== conn) c.close?.();
    this.hub.join(conn, `device:${device.id}`);
    const t = this.offlineTimers.get(device.id);
    if (t) { clearTimeout(t); this.offlineTimers.delete(device.id); }
    await this.db.query('update devices set online = true, last_seen_at = now() where id = $1', [device.id]);
    await this.pushConfig(device.id, conn);
    await this.deliverPending(device.id);
    this.ctx.live?.deviceChanged(device.id);
  }
  onStreamClose(deviceId) {
    // 電波の切り替わりなどで一瞬切れることがある。少し待ってから「オフライン」にする
    const t = setTimeout(async () => {
      this.offlineTimers.delete(deviceId);
      if (this.hub.count(`device:${deviceId}`) > 0) return;
      try {
        await this.db.query('update devices set online = false where id = $1', [deviceId]);
        this.ctx.live?.deviceChanged(deviceId);
      } catch { /* 終了中など */ }
    }, this.ctx.cfg.testMode ? 300 : 15000);
    t.unref?.();
    this.offlineTimers.set(deviceId, t);
  }
  isConnected(deviceId) { return this.hub.count(`device:${deviceId}`) > 0; }

  async effectiveConfig(deviceId) {
    const d = await this.get(deviceId);
    const s = await this.ctx.settings.all();
    return {
      ...s.device,
      ...(d.config || {}),
      defaultSlot: d.default_slot,
      deviceName: d.name,
      agent: d.agent_id ? { id: d.agent_id, name: d.agent_name } : null,
      smsEnabled: !!s.sms.enabled,
      serverTime: Date.now(),
      latestApp: await this.ctx.releases?.latestInfo().catch(() => null),
    };
  }
  async pushConfig(deviceId, conn) {
    const cfg = await this.effectiveConfig(deviceId);
    if (conn) this.hub.send(conn, 'config', cfg);
    else this.hub.publish(`device:${deviceId}`, 'config', cfg);
  }

  /** 指示を送る。つながっていなければ、期限まで待たせて、つながったときに届ける */
  async command(deviceId, type, payload = {}, ttlMs = 15000) {
    const uid = newUid('C');
    const cmd = await this.db.one(
      `insert into commands (uid, device_id, type, payload, expires_at) values ($1, $2, $3, $4, now() + ($5 || ' milliseconds')::interval) returning *`,
      [uid, deviceId, type, JSON.stringify(payload), String(ttlMs)],
    );
    if (this.isConnected(deviceId)) await this.deliver(cmd);
    return cmd;
  }
  async deliver(cmd) {
    const n = this.hub.publish(`device:${cmd.device_id}`, 'command', { cmd: cmd.uid, type: cmd.type, ...cmd.payload, expiresInMs: Math.max(0, new Date(cmd.expires_at).getTime() - Date.now()) });
    if (n > 0) await this.db.query('update commands set delivered_at = coalesce(delivered_at, now()) where id = $1', [cmd.id]);
    return n > 0;
  }
  async deliverPending(deviceId) {
    const rows = await this.db.many('select * from commands where device_id = $1 and acked_at is null order by id', [deviceId]);
    for (const c of rows) {
      if (new Date(c.expires_at).getTime() <= Date.now()) {
        await this.expire(c);
        continue;
      }
      // 一度届けた指示は、端末が受け取りを知らせていなくても、2回目は送らない（発信が2回にならないように）
      if (c.delivered_at && c.type === 'dial') continue;
      await this.deliver(c);
    }
  }
  async expire(c) {
    await this.db.query(`update commands set acked_at = now(), result = '{"expired":true}'::jsonb where id = $1 and acked_at is null`, [c.id]);
    if (c.type === 'dial' && c.payload?.callId) await this.ctx.calls.failByUid(c.payload.callId, 'device_unreachable', '発信アプリに届きませんでした（電波・電源をご確認ください）');
    if (c.type === 'sms' && c.payload?.smsId) await this.ctx.sms.markStatus(c.payload.smsId, 'failed', '発信アプリに届きませんでした');
  }
  async ack(deviceId, cmdUid, result) {
    await this.db.query('update commands set acked_at = coalesce(acked_at, now()), result = $3 where uid = $1 and device_id = $2', [String(cmdUid), deviceId, JSON.stringify(result || {})]);
  }
  async sweepCommands() {
    const rows = await this.db.many('select * from commands where acked_at is null and expires_at < now() limit 200');
    for (const c of rows) await this.expire(c);
  }

  /** アポインターが使える端末（つながっているもの・最後に使ったもの優先） */
  async pickForAgent(agent, preferredId) {
    const list = await this.db.many('select * from devices where agent_id = $1 and not revoked order by last_seen_at desc nulls last', [agent.id]);
    if (!list.length) throw conflict('no_device', '発信アプリがつながっていません。スマホに「川嶋 SIM発信」を入れて、接続コードでつないでください');
    const pref = preferredId ? list.find((d) => d.id === Number(preferredId)) : null;
    const online = list.filter((d) => this.isConnected(d.id));
    const d = (pref && this.isConnected(pref.id)) ? pref : online[0];
    if (!d) throw conflict('device_offline', '発信アプリが今つながっていません（スマホの電源・電波・アプリが動いているかをご確認ください）', { deviceId: list[0].id });
    return d;
  }
}

function numOrNull(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }

export function sanitizeSims(sims, prev = []) {
  if (!Array.isArray(sims)) return prev || [];
  return sims.slice(0, 4).map((s, i) => {
    const old = (prev || []).find((p) => Number(p.slot) === Number(s.slot ?? i)) || {};
    return {
      slot: Number(s.slot ?? i),
      carrier: clampStr(s.carrier || old.carrier || '', 30),
      // 端末から番号が読めたときだけ上書き。管理者が入れた番号・名前は残す
      number: normPhone(s.number) || old.number || '',
      label: old.label || clampStr(s.label || '', 30),
      subId: s.subId ?? old.subId ?? null,
      handle: s.handle ? clampStr(s.handle, 120) : (old.handle || null),
    };
  });
}

function sanitizeConfig(c) {
  const out = {};
  for (const k of ['recordingSync', 'logExternal', 'returnToApp', 'incomingPopup']) if (typeof c[k] === 'boolean') out[k] = c[k];
  return out;
}

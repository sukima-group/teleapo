// 管理画面（ブラウザー）からの API。ログインはクッキー（km_sess）。
import { bad, readJson, setCookie, sendFileRange, notFound, HttpError } from '../http.js';
import { COOKIE, consoleUser, qrSvg, engineUrl } from './common.js';
import { Settings, DEFAULTS } from '../services/settings.js';
import { audit, listAudit } from '../services/audit.js';
import { normPhone, clampStr, jstDate, fmtPhone } from '../util.js';
import { gasPing } from '../services/gas.js';
import { requirePerm, can } from '../services/auth.js';
import { generateSigningKey } from '../services/releases.js';

export function registerConsole(r, ctx) {
  const rl = ctx.rate;

  // ───── はじめの設定・ログイン ─────
  r.get('/api/setup/status', async () => ({ needed: await ctx.auth.needsSetup(), orgName: (await ctx.settings.get('org')).name }));
  r.post('/api/setup', async (req, res, { ip }) => {
    const lim = rl.hit(`setup:${ip}`, 10, 15 * 60000);
    if (!lim.ok) throw new HttpError(429, 'rate', 'しばらく待ってから、もう一度お試しください');
    const b = await readJson(req);
    const u = await ctx.auth.setup(b);
    await audit(ctx.db, { actor: `user:${u.id}`, action: 'setup.owner', target: u.email, ip });
    const { token } = await ctx.auth.login({ email: b.email, password: b.password, ip, ua: req.headers['user-agent'] });
    setCookie(res, COOKIE, token, { secure: ctx.cfg.secureCookies, maxAge: 14 * 86400 });
    return { ok: true, user: u };
  });
  r.post('/api/auth/login', async (req, res, { ip }) => {
    const b = await readJson(req);
    const k1 = rl.hit(`login-ip:${ip}`, 30, 15 * 60000);
    const k2 = rl.hit(`login-em:${String(b.email || '').toLowerCase()}`, 10, 15 * 60000);
    if (!k1.ok || !k2.ok) throw new HttpError(429, 'rate', 'ログインの失敗が続いたため、15分ほど待ってください');
    try {
      const { token, user } = await ctx.auth.login({ ...b, ip, ua: req.headers['user-agent'] });
      rl.reset(`login-em:${String(b.email || '').toLowerCase()}`);
      setCookie(res, COOKIE, token, { secure: ctx.cfg.secureCookies, maxAge: 14 * 86400 });
      await audit(ctx.db, { actor: `user:${user.id}`, action: 'login', ip });
      return { ok: true, user };
    } catch (e) {
      if (e.code === 'bad_login' || e.code === 'bad_totp') await audit(ctx.db, { actor: `ip:${ip}`, action: 'login.fail', target: String(b.email || '').slice(0, 80), ip });
      throw e;
    }
  });
  r.post('/api/auth/logout', async (req, res) => {
    const token = (req.headers.cookie || '').match(/km_sess=([^;]+)/)?.[1];
    if (token) await ctx.auth.logout(decodeURIComponent(token));
    setCookie(res, COOKIE, '', { secure: ctx.cfg.secureCookies, maxAge: 0 });
    return { ok: true };
  });
  r.get('/api/auth/me', async (req) => ({ user: await consoleUser(ctx, req) }));
  r.post('/api/auth/password', async (req, res, { ip }) => {
    const u = await consoleUser(ctx, req);
    await ctx.auth.changePassword(u.id, await readJson(req));
    await audit(ctx.db, { actor: `user:${u.id}`, action: 'password.change', ip });
    setCookie(res, COOKIE, '', { secure: ctx.cfg.secureCookies, maxAge: 0 });
    return { ok: true, relogin: true };
  });
  r.post('/api/auth/totp/begin', async (req) => {
    const u = await consoleUser(ctx, req);
    const t = await ctx.auth.totpBegin(u.id);
    return { secret: t.secret, uri: t.uri, qr: qrSvg(t.uri) };
  });
  r.post('/api/auth/totp/confirm', async (req, res, { ip }) => {
    const u = await consoleUser(ctx, req);
    await ctx.auth.totpConfirm(u.id, (await readJson(req)).code);
    await audit(ctx.db, { actor: `user:${u.id}`, action: 'totp.on', ip });
    return { ok: true };
  });
  r.post('/api/auth/totp/disable', async (req, res, { ip }) => {
    const u = await consoleUser(ctx, req);
    await ctx.auth.totpDisable(u.id, (await readJson(req)).password);
    await audit(ctx.db, { actor: `user:${u.id}`, action: 'totp.off', ip });
    return { ok: true };
  });

  // ───── ライブ ─────
  r.get('/api/live/snapshot', async (req) => { await consoleUser(ctx, req, 'live:read'); return ctx.live.snapshot(); });
  r.get('/api/live/stream', async (req, res) => {
    const u = await consoleUser(ctx, req, 'live:read');
    // 文字起こし・ささやき（coach）は、聞いてよい役割（所有者・管理者・SV）にだけ流す
    ctx.hub.open(req, res, { channels: can(u.role, 'live:coach') ? ['live', 'coach'] : ['live'], kind: 'console', meta: { userId: u.id } });
    return undefined;
  });
  // 文字で聞く・ささやく
  r.get('/api/live/coach-alerts', async (req) => {
    await consoleUser(ctx, req, 'live:coach');
    return { alerts: ctx.coach.recentAlerts() };
  });
  r.get('/api/live/coach/:id', async (req, res, { params }) => {
    await consoleUser(ctx, req, 'live:coach');
    const a = await ctx.agents.get(params.id);
    return { agent: { id: a.id, name: a.name }, ...ctx.coach.view(a.id) };
  });
  r.post('/api/live/coach/:id/whisper', async (req, res, { params, ip }) => {
    const u = await consoleUser(ctx, req, 'live:coach');
    const lim = rl.hit(`whisper:${u.id}`, 30, 60000);
    if (!lim.ok) throw new HttpError(429, 'rate', 'ささやきが多すぎます。少し待ってください');
    const a = await ctx.agents.get(params.id);
    const b = await readJson(req);
    const w = ctx.coach.whisper(u, a, b.text);
    await audit(ctx.db, { actor: `user:${u.id}`, action: 'live.whisper', target: `agent:${a.id}`, detail: { text: w.text, delivered: w.delivered }, ip });
    return { whisper: w };
  });

  // ───── アポインター ─────
  r.get('/api/agents', async (req, res, { query }) => { await consoleUser(ctx, req, 'calls:read'); return { agents: await ctx.agents.list({ includeRetired: query.all === '1' }) }; });
  r.post('/api/agents', async (req, res, { ip }) => {
    const u = await consoleUser(ctx, req, 'agents:write');
    const a = await ctx.agents.create(await readJson(req));
    await audit(ctx.db, { actor: `user:${u.id}`, action: 'agent.create', target: `agent:${a.id}`, detail: { name: a.name, pin: a.pin }, ip });
    return { agent: a };
  });
  r.patch('/api/agents/:id', async (req, res, { params, ip }) => {
    const u = await consoleUser(ctx, req, 'agents:write');
    const b = await readJson(req);
    const a = await ctx.agents.update(params.id, b);
    await audit(ctx.db, { actor: `user:${u.id}`, action: 'agent.update', target: `agent:${a.id}`, detail: b, ip });
    ctx.live.agentChanged(a.id);
    return { agent: a };
  });
  r.post('/api/agents/import', async (req, res, { ip }) => {
    const u = await consoleUser(ctx, req, 'agents:write');
    const b = await readJson(req);
    const out = await ctx.agents.importRoster(b.rows || []);
    await audit(ctx.db, { actor: `user:${u.id}`, action: 'agent.import', detail: out, ip });
    return out;
  });
  /** 接続コード（アプリ用・発信アプリ用）を発行し、リンクと QR を返す */
  r.post('/api/agents/:id/link', async (req, res, { params, ip }) => {
    const u = await consoleUser(ctx, req, 'agents:write');
    const b = await readJson(req);
    const purpose = b.purpose === 'device' ? 'device' : 'agent';
    const a = await ctx.agents.get(params.id);
    const { code, expiresInMin } = await ctx.auth.issueLinkCode(a.id, purpose, `user:${u.id}`);
    const base = engineUrl(ctx, req);
    const pwa = (await ctx.settings.get('pwa')).url;
    let link;
    if (purpose === 'agent') link = `${pwa}#km127=${encodeURIComponent(base)}&kmc=${code}`;
    else link = `${base}/pair?c=${code}`;
    await audit(ctx.db, { actor: `user:${u.id}`, action: `link.issue.${purpose}`, target: `agent:${a.id}`, ip });
    return { code, purpose, link, qr: qrSvg(link), expiresInMin, agent: { id: a.id, name: a.name } };
  });

  // ───── 端末 ─────
  r.get('/api/devices', async (req) => {
    await consoleUser(ctx, req, 'calls:read');
    const list = await ctx.devices.list();
    return { devices: list.map((d) => ({ ...ctx.live.pubDevice(d), agentName: d.agent_name, agentPin: d.agent_pin, os: d.os, config: d.config, createdAt: d.created_at })) };
  });
  r.patch('/api/devices/:id', async (req, res, { params }) => {
    const u = await consoleUser(ctx, req, 'devices:write');
    const d = await ctx.devices.update(params.id, await readJson(req), `user:${u.id}`);
    return { device: ctx.live.pubDevice(d) };
  });
  r.delete('/api/devices/:id', async (req, res, { params }) => {
    const u = await consoleUser(ctx, req, 'devices:write');
    await ctx.devices.revoke(params.id, `user:${u.id}`);
    return { ok: true };
  });
  r.post('/api/devices/:id/ping', async (req, res, { params }) => {
    await consoleUser(ctx, req, 'devices:write');
    const d = await ctx.devices.get(params.id);
    const c = await ctx.devices.command(d.id, 'ping', { at: Date.now() }, 10000);
    return { sent: ctx.devices.isConnected(d.id), cmd: c.uid };
  });
  r.post('/api/devices/:id/test-call', async (req, res, { params, ip }) => {
    const u = await consoleUser(ctx, req, 'devices:write');
    const d = await ctx.devices.get(params.id);
    if (!d.agent_id) throw bad('no_agent', '先に、この端末をアポインターに割り当ててください');
    const b = await readJson(req);
    const agent = await ctx.agents.get(d.agent_id);
    const r2 = await ctx.calls.dial(agent, { to: b.to, deviceId: d.id, slot: b.slot, source: 'console-test', lead: { co: '（テスト発信）' } });
    await audit(ctx.db, { actor: `user:${u.id}`, action: 'device.test_call', target: `device:${d.id}`, detail: { to: normPhone(b.to) }, ip });
    return r2;
  });
  r.get('/api/devices/:id/logs', async (req, res, { params }) => { await consoleUser(ctx, req, 'devices:write'); return { logs: ctx.live.logsOf(params.id) }; });

  // ───── 通話 ─────
  r.get('/api/calls', async (req, res, { query }) => { await consoleUser(ctx, req, 'calls:read'); return { calls: await ctx.calls.list(query) }; });
  r.get('/api/calls/:uid', async (req, res, { params }) => { await consoleUser(ctx, req, 'calls:read'); return { call: await ctx.calls.detail(params.uid) }; });
  r.get('/api/export/calls.csv', async (req, res, { query, ip }) => {
    const u = await consoleUser(ctx, req, 'calls:read');
    const rows = await ctx.calls.list({ ...query, limit: 1000 });
    await audit(ctx.db, { actor: `user:${u.id}`, action: 'export.calls', detail: { n: rows.length, ...query }, ip });
    const head = ['通話ID', '日時', '向き', 'アポインター', '端末', 'SIM', '相手の番号', '会社名', '担当者', '案件', '都道府県', '地域', '状態', 'つながった', '呼出秒', '会話秒', '終わり方', '結果', 'メモ', '録音'];
    const esc = (v) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const fmt = (d) => (d ? new Date(d).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' }) : '');
    const lines = [head.join(',')].concat(rows.map((c) => [c.id, fmt(c.requestedAt), c.direction === 'in' ? '着信' : '発信', c.agentName, c.deviceName, c.slot !== null && c.slot !== undefined ? `SIM${c.slot + 1}` : '',
      fmtPhone(c.direction === 'in' ? c.from : c.to), c.lead?.co, c.lead?.pe, c.project, c.pref, c.region, STATE_LABEL[c.state] || c.state, c.answered === null || c.answered === undefined ? '' : (c.answered ? 'はい' : 'いいえ'),
      c.ringSec, c.talkSec, END_REASON[c.endReason] || c.endReason || '', c.resultLabel, c.memo, c.recording ? 'あり' : ''].map(esc).join(',')));
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="calls-${jstDate()}.csv"`, 'Cache-Control': 'no-store' });
    res.end('\uFEFF' + lines.join('\r\n'));
    return undefined;
  });
  r.get('/api/recordings/:uid/audio', async (req, res, { params, ip }) => {
    const u = await consoleUser(ctx, req, 'recordings:read');
    const f = await ctx.recordings.open(params.uid, u, ip);
    sendFileRange(req, res, f.file, f.mime, { 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(f.name)}` });
    return undefined;
  });

  // ───── 分析 ─────
  r.get('/api/analytics/summary', async (req, res, { query }) => { await consoleUser(ctx, req, 'analytics:read'); return ctx.analytics.summary(query); });
  r.get('/api/analytics/agents', async (req, res, { query }) => { await consoleUser(ctx, req, 'analytics:read'); return { rows: await ctx.analytics.byAgent(query) }; });
  r.get('/api/analytics/hourly', async (req, res, { query }) => { await consoleUser(ctx, req, 'analytics:read'); return { rows: await ctx.analytics.hourly(query) }; });
  r.get('/api/analytics/daily', async (req, res, { query }) => { await consoleUser(ctx, req, 'analytics:read'); return { rows: await ctx.analytics.daily(query) }; });
  r.get('/api/analytics/heatmap', async (req, res, { query }) => { await consoleUser(ctx, req, 'analytics:read'); return ctx.analytics.heatmap(query); });
  r.get('/api/analytics/segments', async (req, res, { query }) => { await consoleUser(ctx, req, 'analytics:read'); return { rows: await ctx.analytics.segments(query, query.by) }; });
  r.get('/api/analytics/lines', async (req) => { await consoleUser(ctx, req, 'analytics:read'); return { rows: await ctx.analytics.lines() }; });
  r.get('/api/analytics/best-time', async (req, res, { query }) => { await consoleUser(ctx, req, 'analytics:read'); return ctx.analytics.bestTime(query); });

  // ───── SMS・架電禁止 ─────
  r.get('/api/sms', async (req, res, { query }) => { await consoleUser(ctx, req, 'calls:read'); return { sms: await ctx.sms.list(query) }; });
  r.get('/api/dnc', async (req) => { await consoleUser(ctx, req, 'calls:read'); return { rows: await ctx.db.many('select * from dnc order by created_at desc limit 2000') }; });
  r.post('/api/dnc', async (req, res, { ip }) => {
    const u = await consoleUser(ctx, req, 'dnc:write');
    const b = await readJson(req);
    const nums = (Array.isArray(b.phones) ? b.phones : String(b.phones || b.phone || '').split(/[\s,、]+/)).map(normPhone).filter(Boolean).slice(0, 5000);
    if (!nums.length) throw bad('no_numbers', '電話番号を入れてください');
    for (const n of nums) await ctx.db.query('insert into dnc (phone, reason, created_by) values ($1, $2, $3) on conflict (phone) do update set reason = excluded.reason', [n, b.reason ? clampStr(b.reason, 100) : null, `user:${u.id}`]);
    await audit(ctx.db, { actor: `user:${u.id}`, action: 'dnc.add', detail: { n: nums.length }, ip });
    return { added: nums.length };
  });
  r.delete('/api/dnc/:phone', async (req, res, { params, ip }) => {
    const u = await consoleUser(ctx, req, 'dnc:write');
    await ctx.db.query('delete from dnc where phone = $1', [normPhone(params.phone)]);
    await audit(ctx.db, { actor: `user:${u.id}`, action: 'dnc.remove', target: normPhone(params.phone), ip });
    return { ok: true };
  });

  // ───── 設定 ─────
  r.get('/api/settings', async (req) => { await consoleUser(ctx, req, 'calls:read'); return { settings: Settings.redact(await ctx.settings.all()) }; });
  r.put('/api/settings/:key', async (req, res, { params, ip }) => {
    const u = await consoleUser(ctx, req, 'settings:write');
    const key = params.key;
    if (!(key in DEFAULTS)) throw bad('unknown', '設定の名前が正しくありません');
    const v = validateSetting(key, await readJson(req));
    if (key === 'webhooks') {
      // 画面には秘密の値を「••••」で出している。そのまま戻ってきたら、前の値を使う
      const prev = (await ctx.settings.get('webhooks')).list || [];
      v.list = v.list.map((w) => (w.secret === '••••' ? { ...w, secret: prev.find((p) => p.url === w.url)?.secret || '' } : w));
    }
    await ctx.settings.set(key, v, `user:${u.id}`);
    const logged = { ...v }; if (logged.apiKey) logged.apiKey = '（変更）';
    await audit(ctx.db, { actor: `user:${u.id}`, action: `settings.${key}`, detail: logged, ip });
    if (key === 'device' || key === 'sms') for (const d of await ctx.db.many('select id from devices where not revoked')) await ctx.devices.pushConfig(d.id).catch(() => {});
    return { settings: Settings.redact(await ctx.settings.all()) };
  });
  // v129：会社の休業の時間（会社スケジュールから）
  r.get('/api/calendar', async (req) => { await consoleUser(ctx, req, 'calls:read'); return ctx.calendar.overview(60); });
  r.post('/api/calendar/refresh', async (req, res, { ip }) => {
    const u = await consoleUser(ctx, req, 'settings:write');
    const result = await ctx.calendar.refresh();
    await audit(ctx.db, { actor: `user:${u.id}`, action: 'calendar.refresh', detail: { ok: !!result.ok, count: result.count || 0 }, ip });
    return { result, overview: await ctx.calendar.overview(60) };
  });
  r.post('/api/settings/gas/test', async (req) => {
    await consoleUser(ctx, req, 'settings:write');
    const gas = await ctx.settings.get('gas');
    try { return await gasPing(gas.url); } catch (e) { return { ok: false, message: e.message }; }
  });

  // ───── 利用者（管理画面のアカウント） ─────
  r.get('/api/users', async (req) => {
    await consoleUser(ctx, req, 'users:write');
    return { users: await ctx.db.many('select id, email, name, role, disabled, (totp_secret is not null) as totp, last_login_at, created_at from users order by id') };
  });
  r.post('/api/users', async (req, res, { ip }) => {
    const u = await consoleUser(ctx, req, 'users:write');
    const b = await readJson(req);
    if (b.role === 'owner' && u.role !== 'owner') throw bad('role', '「所有者」を作れるのは所有者だけです');
    const nu = await ctx.auth.createUser(b);
    await audit(ctx.db, { actor: `user:${u.id}`, action: 'user.create', target: `user:${nu.id}`, detail: { email: nu.email, role: nu.role }, ip });
    return { user: nu };
  });
  r.patch('/api/users/:id', async (req, res, { params, ip }) => {
    const u = await consoleUser(ctx, req, 'users:write');
    const b = await readJson(req);
    const target = await ctx.db.one('select * from users where id = $1', [Number(params.id)]);
    if (!target) throw notFound();
    if (target.role === 'owner' && u.role !== 'owner') throw bad('role', '所有者は、所有者だけが変えられます');
    if (target.id === u.id && (b.disabled || (b.role && b.role !== u.role))) throw bad('self', '自分の役割・停止は変えられません');
    const role = b.role && ['owner', 'admin', 'supervisor', 'viewer'].includes(b.role) ? b.role : target.role;
    if (role === 'owner' && u.role !== 'owner') throw bad('role', '「所有者」にできるのは所有者だけです');
    const disabled = typeof b.disabled === 'boolean' ? b.disabled : target.disabled;
    await ctx.db.query('update users set role = $2, disabled = $3 where id = $1', [target.id, role, disabled]);
    if (disabled) await ctx.db.query(`update sessions set revoked = true where user_id = $1`, [target.id]);
    if (b.resetTotp) await ctx.db.query('update users set totp_secret = null, totp_pending = null where id = $1', [target.id]);
    await audit(ctx.db, { actor: `user:${u.id}`, action: 'user.update', target: `user:${target.id}`, detail: { role, disabled, resetTotp: !!b.resetTotp }, ip });
    return { ok: true };
  });

  r.get('/api/audit', async (req, res, { query }) => { await consoleUser(ctx, req, 'audit:read'); return { rows: await listAudit(ctx.db, query) }; });

  // ───── 発信アプリの配布 ─────
  r.get('/api/releases', async (req) => { await consoleUser(ctx, req, 'calls:read'); return { releases: await ctx.releases.list() }; });
  r.post('/api/releases', async (req, res, { query, ip }) => {
    const u = await consoleUser(ctx, req, 'settings:write');
    const rel = await ctx.releases.upload(req, { versionCode: query.versionCode, versionName: query.versionName, notes: query.notes, source: 'console' });
    await audit(ctx.db, { actor: `user:${u.id}`, action: 'release.upload', detail: rel, ip });
    return { release: rel };
  });

  /** 発信アプリの署名の鍵を作る（所有者だけ。はじめの1回。エンジンには残さない） */
  r.post('/api/releases/signing-key', async (req, res, { ip }) => {
    const u = await consoleUser(ctx, req, 'settings:write');
    if (u.role !== 'owner') throw new HttpError(403, 'forbidden', '署名の鍵は、所有者だけが作れます');
    const lim = ctx.rate.hit(`keygen:${u.id}`, 5, 3600000);
    if (!lim.ok) throw new HttpError(429, 'rate', 'しばらく待ってから、もう一度お試しください');
    const k = generateSigningKey();
    await audit(ctx.db, { actor: `user:${u.id}`, action: 'release.signing_key', detail: { sha256: k.sha256 }, ip });
    return k;
  });

  // ───── システムの状態 ─────
  r.get('/api/system', async (req) => {
    const u = await consoleUser(ctx, req);
    requirePerm(u, 'calls:read');
    const usage = ctx.storage.usage();
    const counts = await ctx.db.one(`select (select count(*)::int from calls) as calls, (select count(*)::int from recordings where deleted_at is null) as recordings,
      (select count(*)::int from devices where not revoked) as devices, (select count(*)::int from agents where status = 'active') as agents`);
    return {
      version: ctx.version, db: ctx.db.kind, dataDir: ctx.cfg.dataDir,
      // Railway では、Postgres か Volume が無いと、再デプロイでデータが消える
      persistent: ctx.db.kind === 'postgres' || !!process.env.RAILWAY_VOLUME_MOUNT_PATH || (!process.env.RAILWAY_ENVIRONMENT && !!process.env.DATA_DIR),
      volume: !!process.env.RAILWAY_VOLUME_MOUNT_PATH, writable: ctx.storage.writable(),
      storage: usage, counts, jobs: await ctx.jobs.stats(), connections: ctx.hub.conns.size, publicUrl: engineUrl(ctx, req), uptimeSec: Math.round(process.uptime()),
    };
  });
}

const STATE_LABEL = { sent: '発信の指示', dialing: '発信中', ringing: '着信中', offhook: '通話中', ended: '終了', failed: '失敗', canceled: '取り消し' };
const END_REASON = { normal: '通常', no_answer: '応答なし', fast_fail: 'すぐ切れた', lost: '終わりの知らせなし', unknown: '不明（履歴なし）', device_timeout: '端末の返事なし', device_unreachable: '端末に届かず', device_error: '端末で失敗', not_started: '発信が始まらず', missed: '不在着信' };

function validateSetting(key, v) {
  // 送られてきた項目だけを確かめて返す（送られていない項目は、今の値のまま）
  const o = v && typeof v === 'object' ? v : {};
  const out = {};
  const has = (k) => o[k] !== undefined && o[k] !== null;
  const num = (k, lo, hi) => { if (!has(k)) return; const n = Number(o[k]); if (!Number.isFinite(n)) throw bad('bad_value', `${k} は数字で入れてください`); out[k] = Math.max(lo, Math.min(hi, n)); };
  const boo = (k) => { if (has(k)) out[k] = !!o[k]; };
  const hm = (k) => { if (!has(k)) return; const s = String(o[k]); if (!/^\d{1,2}:\d{2}$/.test(s)) throw bad('bad_value', '時刻は 9:00 の形で入れてください'); out[k] = s.padStart(5, '0'); };
  switch (key) {
    case 'pacing':
      boo('enabled'); num('minGapSec', 0, 600); num('maxPerHour', 1, 1000); num('maxPerDay', 1, 5000); boo('windowOn'); hm('windowStart'); hm('windowEnd');
      if (Array.isArray(o.days)) out.days = [...new Set(o.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
      return out;
    case 'calendar': boo('enabled'); boo('fromGas'); boo('blockHolidays'); num('refreshMin', 5, 120); return out;   // v129
    case 'calendarCache': return out;   // v129：画面からは変えない
    case 'call': num('talkThresholdSec', 1, 600); num('dialAckTimeoutSec', 5, 60); num('maxCallMin', 10, 600); num('shortFailSec', 0, 30); return out;
    case 'device': boo('recordingSync'); boo('logExternal'); boo('returnToApp'); boo('incomingPopup'); return out;
    case 'recordings': num('retentionDays', 1, 3650); return out;
    case 'coach':
      if (has('alertWords')) {
        if (!Array.isArray(o.alertWords)) throw bad('bad_words', 'キーワードは一覧で入れてください');
        const w = [...new Set(o.alertWords.map((x) => String(x || '').replace(/\s+/g, ' ').trim()).filter((x) => x))];
        if (w.length > 40 || w.some((x) => x.length > 20)) throw bad('bad_words', 'キーワードは40個まで・1つ20文字までです');
        out.alertWords = w;
      }
      return out;
    case 'archive':
      num('keepDaysAfter', 0, 365);
      if (has('folder')) {
        const f = String(o.folder).trim();
        if (!/^([A-Za-z]:\\|\\\\)[^<>"|?*\u0000-\u001f]*$/.test(f) || f.length > 200) throw bad('bad_folder', '保存先は E:\\フォルダ名 のように、ドライブから入れてください');
        out.folder = f.replace(/\\+$/, '');
      }
      return out;
    case 'gas':
      boo('enabled'); boo('relayRecordings');
      if (has('url')) {
        const url = String(o.url).trim();
        if (url && !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) throw bad('bad_url', 'GAS の URL は https://script.google.com/macros/s/…/exec の形で入れてください');
        out.url = url;
      }
      return out;
    case 'ai':
      boo('enabled'); boo('keepTranscript'); num('dailyLimit', 0, 5000); num('minTalkSec', 0, 3600);
      if (has('provider')) out.provider = ['gemini', 'mock'].includes(o.provider) ? o.provider : 'gemini';
      if (has('model')) out.model = clampStr(String(o.model).replace(/[^\w.-]/g, ''), 60) || 'gemini-3.8-flash';
      if (typeof o.apiKey === 'string' && o.apiKey !== '') out.apiKey = o.apiKey === '-' ? '' : clampStr(o.apiKey.trim(), 200);
      return out;
    case 'sms':
      boo('enabled'); num('dailyLimitPerDevice', 0, 1000);
      if (Array.isArray(o.templates)) {
        out.templates = o.templates.slice(0, 20).map((t, i) => ({ id: clampStr(String(t.id || `t${i + 1}`).replace(/[^\w-]/g, ''), 20) || `t${i + 1}`, name: clampStr(t.name || 'ひな形', 40), body: clampStr(t.body || '', 660) })).filter((t) => t.body);
      }
      return out;
    case 'health': num('dropAlertPct', 5, 95); num('fastFailAlertPct', 5, 95); num('minCalls', 3, 500); return out;
    case 'webhooks':
      return { list: Array.isArray(o.list) ? o.list.slice(0, 10).filter((w) => /^https:\/\//.test(w.url || '')).map((w) => ({ url: clampStr(w.url, 300), secret: clampStr(w.secret || '', 100), events: Array.isArray(w.events) ? w.events.slice(0, 10).map((e) => clampStr(e, 30)) : [] })) : [] };
    case 'org':
      if (has('name')) out.name = clampStr(String(o.name).trim(), 60) || DEFAULTS.org.name;
      if (has('systemName')) out.systemName = clampStr(String(o.systemName).trim(), 60) || DEFAULTS.org.systemName;
      return out;
    case 'pwa': {
      const url = String(o.url || '').trim();
      if (!/^https:\/\//.test(url)) throw bad('bad_url', 'アプリの URL は https:// から入れてください');
      return { url };
    }
    default: return out;
  }
}

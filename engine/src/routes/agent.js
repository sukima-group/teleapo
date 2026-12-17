// アポインターのアプリ（v126 の index.html。スマホ・パソコン）からの API。トークンは「Bearer ag_…」。
import { bad, readJson, sendFileRange, HttpError, conflict } from '../http.js';
import { agentAuth, engineUrl } from './common.js';
import { audit } from '../services/audit.js';
import { normPin } from '../services/agents.js';
import { jstDate } from '../util.js';

export function registerAgent(r, ctx) {
  const rl = ctx.rate;

  /** 管理者からもらった接続コードで、このアプリをエンジンにつなぐ */
  r.post('/api/agent/link', async (req, res, { ip }) => {
    const lim = rl.hit(`link:${ip}`, 20, 15 * 60000);
    if (!lim.ok) throw new HttpError(429, 'rate', 'しばらく待ってから、もう一度お試しください');
    const b = await readJson(req);
    // まず確かめるだけ（コードは使わない）。人の取り違えでコードが無駄にならないように
    const peekId = await ctx.auth.peekLinkCode(b.code, 'agent');
    const peek = await ctx.agents.get(peekId);
    if (peek.status !== 'active') throw conflict('retired', 'このアカウントは退職の手続きが済んでいます');
    const org0 = await ctx.settings.get('org');
    // dryRun：つなぐ前の確認（アプリは、ここで返る名前・番号を自分のログインと見くらべる。PIN はエンジンへ送らない）
    if (b.dryRun) {
      return { preview: true, agent: { id: peek.id, name: peek.name, pin: peek.pin }, engine: { url: engineUrl(ctx, req), name: org0.systemName, org: org0.name || '', version: ctx.version } };
    }
    // 古い版のアプリ（PIN を送ってくる）：ログインしている人と、コードの人が違うときはつながない
    if (b.pin && peek.pin && normPin(b.pin) !== peek.pin) {
      throw conflict('pin_mismatch', `この接続コードは ${peek.name} さん用です。ご自分のコードをもらってください`);
    }
    const agentId = await ctx.auth.useLinkCode(b.code, 'agent');
    const agent = await ctx.agents.get(agentId);
    const token = await ctx.auth.issueAgentToken(agent.id, { label: String(b.client || 'pwa').slice(0, 30), ip, ua: req.headers['user-agent'] });
    await audit(ctx.db, { actor: `agent:${agent.id}`, action: 'agent.link', detail: { client: b.client || 'pwa' }, ip });
    const org = await ctx.settings.get('org');
    return { token, agent: { id: agent.id, name: agent.name, pin: agent.pin }, engine: { url: engineUrl(ctx, req), name: org.systemName, version: ctx.version } };
  });

  r.get('/api/agent/me', async (req) => {
    const a = await agentAuth(ctx, req);
    const [row] = await ctx.live.agentRows([a.id]);
    const s = await ctx.settings.all();
    return {
      agent: { id: a.id, name: a.name, pin: a.pin },
      me: row || null,
      sms: { enabled: s.sms.enabled, templates: s.sms.templates.map((t) => ({ id: t.id, name: t.name, body: t.body })) },
      pacing: { windowOn: s.pacing.windowOn, windowStart: s.pacing.windowStart, windowEnd: s.pacing.windowEnd, days: s.pacing.days },
      engine: { version: ctx.version, name: s.org.systemName },
    };
  });

  r.post('/api/agent/ticket', async (req) => {
    const a = await agentAuth(ctx, req);
    return { ticket: ctx.hub.ticket({ agentId: a.id }) };
  });
  r.get('/api/agent/stream', async (req, res, { query }) => {
    const t = ctx.hub.redeem(query.ticket);
    if (!t) throw new HttpError(401, 'bad_ticket', '入場券が正しくないか、期限が切れています');
    const a = await ctx.agents.get(t.agentId);
    if (a.status !== 'active') throw new HttpError(403, 'retired', '退職の手続きが済んでいます');
    const conn = ctx.hub.open(req, res, { channels: [`agent:${a.id}`], kind: 'agent', meta: { agentId: a.id } });
    const [row] = await ctx.live.agentRows([a.id]);
    ctx.hub.send(conn, 'me', row || {});
    return undefined;
  });

  r.post('/api/agent/dial', async (req) => {
    const a = await agentAuth(ctx, req);
    const b = await readJson(req);
    const lim = rl.hit(`dial:${a.id}`, 40, 60000);
    if (!lim.ok) throw new HttpError(429, 'rate', '発信の操作が多すぎます。少し待ってください');
    return ctx.calls.dial(a, { to: b.to, lead: b.lead || {}, clientRef: b.clientRef, slot: b.slot, deviceId: b.deviceId, source: b.source === 'pc' ? 'pwa-pc' : 'pwa', auto: !!b.auto, bringFront: !!b.local });
  });
  r.post('/api/agent/hangup', async (req) => {
    const a = await agentAuth(ctx, req);
    const b = await readJson(req);
    return ctx.calls.hangup(a, b.callId);
  });
  r.post('/api/agent/dispose', async (req) => {
    const a = await agentAuth(ctx, req);
    const b = await readJson(req);
    return { call: await ctx.calls.dispose(a, b) };
  });
  /** 文字起こし（スピーカー通話）の文字を、SV の画面へ流す（エンジンには残さない） */
  r.post('/api/agent/live/transcript', async (req) => {
    const a = await agentAuth(ctx, req);
    const lim = rl.hit(`tx:${a.id}`, 240, 60000);
    if (!lim.ok) throw new HttpError(429, 'rate', '文字起こしの送りが多すぎます');
    return ctx.coach.transcript(a, await readJson(req));
  });
  /** SV のささやきを見た（「了解」） */
  r.post('/api/agent/whisper/ack', async (req) => {
    const a = await agentAuth(ctx, req);
    const b = await readJson(req);
    return ctx.coach.ack(a, b.id);
  });
  r.post('/api/agent/presence', async (req) => {
    const a = await agentAuth(ctx, req);
    const b = await readJson(req);
    await ctx.agents.setPresence(a.id, String(b.state || ''), b.note);
    return { ok: true };
  });
  r.get('/api/agent/call/:uid', async (req, res, { params }) => {
    const a = await agentAuth(ctx, req);
    const c = await ctx.calls.byUid(params.uid);
    if (c.agent_id !== a.id) throw new HttpError(403, 'forbidden', 'ほかの人の通話です');
    return { call: await ctx.calls.publicCall(c) };
  });
  r.get('/api/agent/lookup', async (req, res, { query }) => {
    await agentAuth(ctx, req);
    return { history: await ctx.calls.lookup(query.number, { limit: 5 }) };
  });
  r.get('/api/agent/best-time', async (req, res, { query }) => {
    await agentAuth(ctx, req);
    return ctx.analytics.bestTime({ number: query.number, pref: query.pref, project: query.project });
  });
  r.get('/api/agent/stats', async (req) => {
    const a = await agentAuth(ctx, req);
    return ctx.analytics.summary({ agentId: a.id, from: jstDate(), to: jstDate() });
  });
  r.post('/api/agent/sms', async (req) => {
    const a = await agentAuth(ctx, req);
    const lim = rl.hit(`sms:${a.id}`, 10, 60000);
    if (!lim.ok) throw new HttpError(429, 'rate', 'SMS の操作が多すぎます。少し待ってください');
    return { sms: await ctx.sms.send(a, await readJson(req)) };
  });
  /** 本人のスマホの発信アプリをつなぐためのコード（10分だけ有効） */
  r.post('/api/agent/device-code', async (req, res, { ip }) => {
    const a = await agentAuth(ctx, req);
    const lim = rl.hit(`devcode:${a.id}`, 10, 60 * 60000);
    if (!lim.ok) throw new HttpError(429, 'rate', '発行が多すぎます。少し待ってください');
    const { code } = await ctx.auth.issueLinkCode(a.id, 'device', `agent:${a.id}`, 10);
    const base = engineUrl(ctx, req);
    await audit(ctx.db, { actor: `agent:${a.id}`, action: 'link.issue.device.self', ip });
    return {
      code, expiresInMin: 10,
      pairUrl: `${base}/pair?c=${code}`,
      intent: `intent://pair?e=${encodeURIComponent(base)}&c=${code}#Intent;scheme=kmdialer;package=jp.sukima.kmdialer;S.browser_fallback_url=${encodeURIComponent(`${base}/pair?c=${code}`)};end`,
      apk: `${base}/app/latest.apk`,
    };
  });
  r.get('/api/agent/recordings/:uid/audio', async (req, res, { params }) => {
    const a = await agentAuth(ctx, req);
    const f = await ctx.recordings.openForAgent(params.uid, a);
    sendFileRange(req, res, f.file, f.mime);
    return undefined;
  });
}

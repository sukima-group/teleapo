// 発信アプリ（Android）からの API。トークンは「Bearer dv_…」。
import { readJson, HttpError, bad } from '../http.js';
import { deviceAuth } from './common.js';

export function registerDevice(r, ctx) {
  const rl = ctx.rate;

  r.post('/api/device/pair', async (req, res, { ip }) => {
    const lim = rl.hit(`pair:${ip}`, 20, 15 * 60000);
    if (!lim.ok) throw new HttpError(429, 'rate', 'しばらく待ってから、もう一度お試しください');
    const b = await readJson(req);
    const out = await ctx.devices.pair({ code: b.code, info: b.info || {}, ip });
    return { token: out.token, deviceId: out.device.id, agent: out.agent, config: await ctx.devices.effectiveConfig(out.device.id) };
  });

  r.get('/api/device/me', async (req) => {
    const d = await deviceAuth(ctx, req);
    return { deviceId: d.id, config: await ctx.devices.effectiveConfig(d.id) };
  });

  /** 指示を受け取る通り道（つなぎっぱなし） */
  r.get('/api/device/stream', async (req, res) => {
    const d = await deviceAuth(ctx, req);
    const conn = ctx.hub.open(req, res, { channels: [], kind: 'device', meta: { deviceId: d.id }, onClose: () => ctx.devices.onStreamClose(d.id) });
    await ctx.devices.onStreamOpen(d, conn);
    return undefined;
  });

  /** 端末からの知らせ（まとめて送れる）。受け取った知らせの eid を返す */
  r.post('/api/device/events', async (req) => {
    const d = await deviceAuth(ctx, req);
    const lim = rl.hit(`devev:${d.id}`, 600, 60000);
    if (!lim.ok) throw new HttpError(429, 'rate', '知らせが多すぎます');
    const b = await readJson(req, 1024 * 1024);
    if (!Array.isArray(b.events)) throw bad('bad_events', 'events がありません');
    await ctx.db.query('update devices set last_seen_at = now() where id = $1', [d.id]);
    return ctx.calls.deviceEvents(d, b.events, b.sentAt);
  });

  /** 録音のファイル（本文がそのままファイル） */
  r.put('/api/device/recordings', async (req, res, { query }) => {
    const d = await deviceAuth(ctx, req);
    return ctx.recordings.upload(d, req, query);
  });
}

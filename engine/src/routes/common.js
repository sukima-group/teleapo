// 入口ごとのログインの確認
import { parseCookies, unauthorized, forbidden, HttpError } from '../http.js';
import { can } from '../services/auth.js';
import qrcode from 'qrcode-generator';

export const COOKIE = 'km_sess';

export async function consoleUser(ctx, req, perm) {
  const token = parseCookies(req)[COOKIE];
  const u = token ? await ctx.auth.consoleUser(token) : null;
  if (!u) throw unauthorized();
  if (perm && !can(u.role, perm)) throw forbidden();
  // 書きかえの操作は、この画面からの要求だけ受け付ける（ほかのサイトからの送りつけを防ぐ）
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    if (req.headers['x-km-client'] !== 'console') throw forbidden('不正な要求です（X-KM-Client）');
    const origin = req.headers.origin;
    if (origin) {
      const host = req.headers['x-forwarded-host'] || req.headers.host;
      try { if (new URL(origin).host !== host) throw forbidden('不正な要求です（Origin）'); } catch (e) { if (e instanceof HttpError) throw e; throw forbidden('不正な要求です（Origin）'); }
    }
  }
  return u;
}

export function bearer(req) {
  const h = String(req.headers.authorization || '');
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : '';
}

export async function agentAuth(ctx, req) {
  const a = await ctx.auth.agentFromToken(bearer(req));
  if (!a) throw new HttpError(401, 'agent_unlinked', 'SIM発信エンジンとの接続が切れています。管理者に接続コードをもらって、つなぎ直してください');
  return a;
}

export async function deviceAuth(ctx, req) {
  const d = await ctx.auth.deviceFromToken(bearer(req));
  if (!d) throw new HttpError(401, 'device_unpaired', 'この端末の接続は解除されています。接続コードで、つなぎ直してください');
  return d;
}

export function qrSvg(text) {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  return q.createSvgTag({ cellSize: 4, margin: 3, scalable: true });
}

export function engineUrl(ctx, req) {
  if (ctx.cfg.publicUrl) return ctx.cfg.publicUrl;
  const proto = req.headers['x-forwarded-proto'] || (req.socket.encrypted ? 'https' : 'http');
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `${proto}://${host}`;
}

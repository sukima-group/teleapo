// HTTP の土台：小さなルーター・本文の読み取り・返事・クッキー・CORS・静的ファイル・回数制限
import fs from 'node:fs';
import path from 'node:path';

export class HttpError extends Error {
  constructor(status, code, message, extra) {
    super(message || code);
    this.status = status; this.code = code; this.extra = extra;
  }
}
export const bad = (code, msg, extra) => new HttpError(400, code, msg, extra);
export const unauthorized = (msg = 'ログインが必要です') => new HttpError(401, 'unauthorized', msg);
export const forbidden = (msg = 'この操作の権限がありません') => new HttpError(403, 'forbidden', msg);
export const notFound = (msg = '見つかりません') => new HttpError(404, 'not_found', msg);
export const conflict = (code, msg, extra) => new HttpError(409, code, msg, extra);

export class Router {
  constructor() { this.routes = []; }
  add(method, pattern, ...handlers) {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/\/:([A-Za-z_]+)/g, (_, k) => { keys.push(k); return '/([^/]+)'; }) + '/?$');
    this.routes.push({ method, re, keys, handlers });
  }
  get(p, ...h) { this.add('GET', p, ...h); }
  post(p, ...h) { this.add('POST', p, ...h); }
  put(p, ...h) { this.add('PUT', p, ...h); }
  patch(p, ...h) { this.add('PATCH', p, ...h); }
  delete(p, ...h) { this.add('DELETE', p, ...h); }
  match(method, pathname) {
    let allow = false;
    for (const r of this.routes) {
      const m = pathname.match(r.re);
      if (!m) continue;
      if (r.method !== method && !(method === 'HEAD' && r.method === 'GET')) { allow = true; continue; }
      const params = {};
      r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
      return { route: r, params };
    }
    return allow ? { methodNotAllowed: true } : null;
  }
}

export function clientIp(req, trustProxy) {
  if (trustProxy) {
    const xf = req.headers['x-forwarded-for'];
    if (xf) return String(xf).split(',')[0].trim();
  }
  return req.socket?.remoteAddress || '';
}

export function parseCookies(req) {
  const out = {};
  const h = req.headers.cookie;
  if (!h) return out;
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}

export function setCookie(res, name, value, opts = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${opts.path || '/'}`, 'HttpOnly', `SameSite=${opts.sameSite || 'Strict'}`];
  if (opts.maxAge !== undefined) parts.push(`Max-Age=${Math.floor(opts.maxAge)}`);
  if (opts.secure) parts.push('Secure');
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prev ? [].concat(prev, parts.join('; ')) : parts.join('; '));
}

export async function readJson(req, limit = 256 * 1024) {
  const ct = String(req.headers['content-type'] || '');
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  if (!/json|text\/plain/.test(ct) && ct) {
    // 端末やブラウザーの sendBeacon は text/plain で JSON を送ることがある
  }
  try { return JSON.parse(buf.toString('utf8')); } catch { throw bad('invalid_json', 'JSON の形が正しくありません'); }
}

export function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0; let done = false;
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > limit) { done = true; reject(new HttpError(413, 'too_large', '大きすぎます')); req.resume(); return; }
      chunks.push(c);
    });
    req.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
    req.on('error', (e) => { if (!done) { done = true; reject(e); } });
  });
}

export function sendJson(res, status, obj, headers = {}) {
  if (res.headersSent) return;
  const body = JSON.stringify(obj ?? {});
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}

export function securityHeaders(res, { https, csp } = {}) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (https) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  if (csp) res.setHeader('Content-Security-Policy', csp);
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
  '.apk': 'application/vnd.android.package-archive', '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
};
export function mimeOf(p) { return MIME[path.extname(p).toLowerCase()] || 'application/octet-stream'; }

/** 静的ファイル（root の中だけ） */
export function serveStatic(req, res, root, rel, { maxAge = 0, immutable = false } = {}) {
  const safe = path.normalize(rel).replace(/^(\.\.(\/|\\|$))+/, '');
  const file = path.join(root, safe);
  if (!file.startsWith(root)) return false;
  let st;
  try { st = fs.statSync(file); } catch { return false; }
  if (!st.isFile()) return false;
  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  if (req.headers['if-none-match'] === etag) { res.writeHead(304); res.end(); return true; }
  res.writeHead(200, {
    'Content-Type': mimeOf(file), 'Content-Length': st.size, ETag: etag,
    'Cache-Control': immutable ? `public, max-age=${maxAge}, immutable` : (maxAge ? `public, max-age=${maxAge}` : 'no-cache'),
  });
  if (req.method === 'HEAD') { res.end(); return true; }
  fs.createReadStream(file).pipe(res);
  return true;
}

/** ファイルを Range 付きで返す（録音の再生用） */
export function sendFileRange(req, res, file, mime, extraHeaders = {}) {
  let st;
  try { st = fs.statSync(file); } catch { throw notFound('ファイルがありません'); }
  const size = st.size;
  const range = req.headers.range;
  const base = { 'Content-Type': mime || mimeOf(file), 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store', ...extraHeaders };
  if (range) {
    const m = String(range).match(/bytes=(\d*)-(\d*)/);
    if (m) {
      let start = m[1] === '' ? size - Number(m[2]) : Number(m[1]);
      let end = m[1] !== '' && m[2] !== '' ? Number(m[2]) : size - 1;
      if (Number.isNaN(start) || start < 0) start = 0;
      if (end >= size) end = size - 1;
      if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); res.end(); return; }
      res.writeHead(206, { ...base, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file, { start, end }).pipe(res);
      return;
    }
  }
  res.writeHead(200, { ...base, 'Content-Length': size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

/** 回数制限（固定窓）。key ごとに windowMs の間 max 回まで */
export class RateLimiter {
  constructor() { this.m = new Map(); }
  hit(key, max, windowMs) {
    const now = Date.now();
    let e = this.m.get(key);
    if (!e || e.reset <= now) { e = { n: 0, reset: now + windowMs }; this.m.set(key, e); }
    e.n++;
    if (this.m.size > 50000) this.sweep(now);
    return { ok: e.n <= max, remaining: Math.max(0, max - e.n), retryAfter: Math.ceil((e.reset - now) / 1000) };
  }
  reset(key) { this.m.delete(key); }
  sweep(now = Date.now()) { for (const [k, e] of this.m) if (e.reset <= now) this.m.delete(k); }
}

export function cors(req, res, allowedOrigins) {
  const origin = req.headers.origin;
  if (!origin) return false;
  const ok = allowedOrigins.includes('*') || allowedOrigins.includes(origin);
  if (!ok) return false;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-KM-Client');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Max-Age', '600');
  // Chrome のローカルネットワーク保護（Private Network Access）への返事
  if (req.headers['access-control-request-private-network']) res.setHeader('Access-Control-Allow-Private-Network', 'true');
  return true;
}

// エンジン本体：部品をつなぎ、HTTP の入口を作る
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { Hub } from './hub.js';
import { Router, RateLimiter, HttpError, sendJson, securityHeaders, serveStatic, cors, clientIp } from './http.js';
import { Settings } from './services/settings.js';
import { Auth } from './services/auth.js';
import { Agents } from './services/agents.js';
import { Devices } from './services/devices.js';
import { Calls } from './services/calls.js';
import { Storage } from './services/storage.js';
import { Recordings } from './services/recordings.js';
import { Sms } from './services/sms.js';
import { Releases } from './services/releases.js';
import { Jobs } from './services/jobs.js';
import { Live } from './services/live.js';
import { Analytics } from './services/analytics.js';
import { Coach } from './services/coach.js';
import { Archive } from './services/archive.js';
import { Calendar } from './services/calendar.js';
import { registerArchive } from './routes/archive.js';
import { registerPublic } from './routes/public.js';
import { registerConsole } from './routes/console.js';
import { registerAgent } from './routes/agent.js';
import { registerDevice } from './routes/device.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const PUBLIC = path.join(ROOT, 'public');
const VENDOR = {
  'preact.mjs': path.join(ROOT, 'node_modules/preact/dist/preact.mjs'),
  'hooks.mjs': path.join(ROOT, 'node_modules/preact/hooks/dist/hooks.mjs'),
  'htm.mjs': path.join(ROOT, 'node_modules/htm/dist/htm.mjs'),
  'qrcode.mjs': path.join(ROOT, 'node_modules/qrcode-generator/dist/qrcode.mjs'),
};
export const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version; } catch { return '0.0.0'; } })();

const CONSOLE_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";

export async function createApp(cfg, { log = console } = {}) {
  if (!cfg.setupCode) {
    cfg.setupCode = crypto.randomBytes(5).toString('hex').toUpperCase();
    cfg.generatedSetupCode = true;
  }
  const db = await openDb(cfg, log);
  const hub = new Hub({ log, heartbeatMs: cfg.testMode ? 1000 : 20000 });
  const ctx = { cfg, db, hub, log, version: VERSION, rate: new RateLimiter() };
  ctx.settings = new Settings(db);
  ctx.storage = new Storage(cfg.dataDir);
  ctx.auth = new Auth(ctx);
  ctx.agents = new Agents(ctx);
  ctx.devices = new Devices(ctx);
  ctx.calls = new Calls(ctx);
  ctx.recordings = new Recordings(ctx);
  ctx.sms = new Sms(ctx);
  ctx.releases = new Releases(ctx);
  ctx.jobs = new Jobs(ctx);
  ctx.analytics = new Analytics(ctx);
  ctx.live = new Live(ctx);
  ctx.coach = new Coach(ctx);
  ctx.archive = new Archive(ctx);
  ctx.calendar = new Calendar(ctx);   // v129：会社の休業の時間
  await ctx.settings.load();
  await ctx.calendar.load();

  const router = new Router();
  registerPublic(router, ctx);
  registerConsole(router, ctx);
  registerAgent(router, ctx);
  registerDevice(router, ctx);
  registerArchive(router, ctx);

  const https = !!cfg.secureCookies;
  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const pathname = url.pathname;
    const ip = clientIp(req, cfg.trustProxy);
    try {
      const isApi = pathname.startsWith('/api/');
      securityHeaders(res, { https, csp: isApi ? "default-src 'none'; frame-ancestors 'none'" : CONSOLE_CSP });
      // アポインターのアプリ（GitHub Pages）からの呼び出しだけ、別のサイトからを許す
      if (pathname.startsWith('/api/agent/')) {
        cors(req, res, cfg.allowedOrigins);
        if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
      }
      const m = router.match(req.method, pathname);
      if (m?.methodNotAllowed) throw new HttpError(405, 'method', 'この方法では呼べません');
      if (m) {
        const query = Object.fromEntries(url.searchParams.entries());
        let out;
        for (const h of m.route.handlers) out = await h(req, res, { params: m.params, query, ip, ctx, url });
        if (out !== undefined && !res.headersSent) sendJson(res, 200, out);
        return;
      }
      if (isApi) throw new HttpError(404, 'not_found', 'この API はありません');
      // 管理画面（1ページのアプリ）
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (pathname.startsWith('/vendor/')) {
          const name = pathname.slice('/vendor/'.length);
          const f = VENDOR[name];
          if (f && name === 'hooks.mjs') {
            // preact/hooks は「preact」という名前で読み込む。ブラウザーでは import map を使わず（CSP のため）、ここで場所に書きかえる
            const body = fs.readFileSync(f, 'utf8').replace(/from\s*"preact"/g, 'from"/vendor/preact.mjs"').replace(/from\s*'preact'/g, "from'/vendor/preact.mjs'");
            res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=86400' });
            res.end(body);
            return;
          }
          if (f && serveStatic(req, res, path.dirname(f), path.basename(f), { maxAge: 86400 })) return;
          throw new HttpError(404, 'not_found', '見つかりません');
        }
        if (pathname !== '/' && serveStatic(req, res, PUBLIC, pathname.slice(1), { maxAge: pathname.startsWith('/assets/') ? 3600 : 0 })) return;
        if (serveStatic(req, res, PUBLIC, 'index.html')) return;
      }
      throw new HttpError(404, 'not_found', '見つかりません');
    } catch (e) {
      if (e instanceof HttpError) {
        if (e.status === 429 && e.extra?.retryAfter) res.setHeader('Retry-After', String(e.extra.retryAfter));
        return sendJson(res, e.status, { error: { code: e.code, message: e.message, ...(e.extra || {}) } });
      }
      log.error?.('[http] error', req.method, pathname, e);
      return sendJson(res, 500, { error: { code: 'server_error', message: 'サーバーで問題が起きました。少し待ってから、もう一度お試しください' } });
    }
  }

  const server = http.createServer((req, res) => { handle(req, res); });
  server.keepAliveTimeout = 75000;
  server.headersTimeout = 80000;
  server.requestTimeout = 0; // SSE と大きなファイルのため、全体の時間制限はかけない

  // うしろで回す見回り
  const timers = [];
  function startWorkers() {
    if (!cfg.workersEnabled) return;
    const every = (ms, fn) => { const t = setInterval(() => fn().catch((e) => log.warn?.('[worker]', e.message)), ms); t.unref?.(); timers.push(t); };
    every(cfg.testMode ? 500 : 4000, () => ctx.calls.sweepTimeouts());
    every(cfg.testMode ? 500 : 15000, () => ctx.jobs.tick(5));
    every(60 * 60000, async () => { await ctx.recordings.retention(); ctx.rate.sweep(); await db.query(`delete from sessions where revoked and created_at < now() - interval '30 days'`); });
    // v129：会社の休業の時間を、GAS から読み直す（テストでは、外へつながない）
    if (!cfg.testMode) {
      const calTick = async () => { const s = await ctx.settings.get('calendar'); const min = Math.max(5, Number(s.refreshMin) || 10); if (Date.now() - (ctx.calendar.last.at || 0) >= min * 60000 - 5000) await ctx.calendar.refresh(); };
      const first = setTimeout(() => ctx.calendar.refresh().catch(() => {}), 5000); first.unref?.(); timers.push(first);
      every(60000, calTick);
    }
  }

  async function close() {
    for (const t of timers) clearInterval(t);
    ctx.coach.stop();
    hub.closeAll();
    const closed = new Promise((r) => server.close(() => r()));
    // 待機中（keep-alive）の接続は、すぐ閉じる。動いている要求は、終わるまで少し待つ
    server.closeIdleConnections?.();
    const force = setTimeout(() => server.closeAllConnections?.(), cfg.testMode ? 200 : 3000);
    force.unref?.();
    await closed;
    clearTimeout(force);
    await db.close();
  }

  return { server, ctx, startWorkers, close };
}

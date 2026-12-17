// ログインのいらない入口：動作の確認・発信アプリの配布・端末をつなぐ案内のページ・CI からの APK の受け取り・読み取り専用の API
import { HttpError, sendFileRange } from '../http.js';
import { engineUrl } from './common.js';
import { audit } from '../services/audit.js';
import { normCode, safeEqual } from '../util.js';

const safeEqualHeader = (h, k) => !!h && !!k && safeEqual(String(h), String(k));

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function registerPublic(r, ctx) {
  r.get('/healthz', async () => {
    await ctx.db.one('select 1 as ok');
    return { ok: true, version: ctx.version, db: ctx.db.kind, time: new Date().toISOString() };
  });

  r.get('/app/latest.json', async (req, res) => ({ latest: await ctx.releases.latestInfo() }));
  r.get('/app/latest.apk', async (req, res) => {
    const f = await ctx.releases.file();
    sendFileRange(req, res, f.file, 'application/vnd.android.package-archive', { 'Content-Disposition': `attachment; filename="${f.name}"` });
    return undefined;
  });

  /** 端末をつなぐ案内（QR を読むと、ここが開く） */
  r.get('/pair', async (req, res, { query }) => {
    const code = normCode(query.c).slice(0, 12);
    const base = engineUrl(ctx, req);
    const latest = await ctx.releases.latestInfo().catch(() => null);
    const intent = `intent://pair?e=${encodeURIComponent(base)}&c=${code}#Intent;scheme=kmdialer;package=jp.sukima.kmdialer;S.browser_fallback_url=${encodeURIComponent(`${base}/app/latest.apk`)};end`;
    const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>発信アプリをつなぐ｜川嶋メソッド</title><meta name="robots" content="noindex">
<style>body{font-family:-apple-system,"Hiragino Kaku Gothic ProN","Noto Sans JP",sans-serif;margin:0;background:#eef2ff;color:#0f172a}
main{max-width:480px;margin:0 auto;padding:22px 18px 40px}h1{font-size:20px;margin:6px 0 4px;color:#1e1b4b}p{line-height:1.8;font-size:15px;color:#334155}
.code{font:800 34px/1.2 ui-monospace,Menlo,monospace;letter-spacing:4px;text-align:center;background:#fff;border:2px dashed #6366f1;border-radius:14px;padding:16px;margin:14px 0;color:#312e81}
a.btn{display:block;text-align:center;text-decoration:none;font-weight:800;font-size:17px;border-radius:14px;padding:16px;margin:12px 0}
.go{background:#059669;color:#fff;box-shadow:0 6px 18px rgba(5,150,105,.3)}.dl{background:#fff;color:#1e1b4b;border:2px solid #c7d2fe}
ol{padding-left:20px;line-height:1.9;font-size:14.5px;color:#334155}small{color:#64748b}</style></head><body><main>
<div style="font-size:13px;color:#4f46e5;font-weight:800">川嶋メソッド SIM発信エンジン</div>
<h1>📲 発信アプリをつなぐ</h1>
<p>このスマホの SIM（携帯の番号）で発信するためのアプリ「川嶋 SIM発信」を、このエンジンにつなぎます。</p>
${code ? `<div class="code">${esc(code.replace(/(.{4})(.{4})/, '$1-$2'))}</div>` : ''}
${code ? `<a class="btn go" href="${esc(intent)}">発信アプリでつなぐ</a>` : ''}
<a class="btn dl" href="/app/latest.apk">⬇️ 発信アプリを入れる${latest ? `（${esc(latest.versionName)}）` : ''}</a>
<ol><li>まだアプリが無いときは「発信アプリを入れる」→ ダウンロードしたファイルを開く →「この提供元のアプリを許可」→「インストール」。</li>
<li>入れたら、このページに戻って「発信アプリでつなぐ」を押します。</li>
<li>うまく開かないときは、アプリを開いて、上の 8 文字の接続コードを打ちます。</li></ol>
<small>接続コードは一度だけ使えます。期限が切れたら、管理者に新しいコードをもらってください。</small>
</main></body></html>`;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'" });
    res.end(html);
    return undefined;
  });

  /** GitHub Actions から、作った APK を届ける（X-Release-Key が要る） */
  r.put('/api/release/apk', async (req, res, { query, ip }) => {
    const key = ctx.cfg.releaseKey;
    if (!key || !safeEqualHeader(req.headers['x-release-key'], key)) throw new HttpError(401, 'bad_key', 'キーが違います');
    const rel = await ctx.releases.upload(req, { versionCode: query.versionCode, versionName: query.versionName, notes: query.notes, source: 'ci' });
    await audit(ctx.db, { actor: 'ci', action: 'release.upload', detail: rel, ip });
    return { release: rel };
  });

  // ───── 読み取り専用の API（X-Api-Key）。GAS の夜の処理や、ほかの仕組みから通話の記録を読むため ─────
  const apiAuth = (req) => {
    if (!ctx.cfg.apiKey || !safeEqualHeader(req.headers['x-api-key'], ctx.cfg.apiKey)) throw new HttpError(401, 'bad_key', 'API キーが違います');
  };
  r.get('/api/v1/calls', async (req, res, { query }) => { apiAuth(req); return { calls: await ctx.calls.list({ ...query, limit: Math.min(1000, Number(query.limit) || 500) }) }; });
  r.get('/api/v1/summary', async (req, res, { query }) => { apiAuth(req); return { summary: await ctx.analytics.summary(query), agents: await ctx.analytics.byAgent(query) }; });
}

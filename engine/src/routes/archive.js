// 録音をパソコン（外付け HDD）へ保存する：パソコンからの API（Bearer pc_…）・管理画面の API・パソコン用の設定ファイル
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, sendFileRange, HttpError } from '../http.js';
import { consoleUser, bearer, engineUrl } from './common.js';
import { audit } from '../services/audit.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SETUP_TPL = path.join(here, '..', 'pc', 'kawashima-rec-setup.cmd');

async function pcAuth(ctx, req) {
  const pc = await ctx.archive.auth(bearer(req));
  if (!pc) throw new HttpError(401, 'pc_unlinked', 'このパソコンのつなぎは解除されています。管理画面で「パソコンをつなぐ」のコードを出して、設定をやり直してください');
  return pc;
}

export function registerArchive(r, ctx) {
  const rl = ctx.rate;

  // ───── パソコン（録音の保存） ─────
  r.post('/api/pc/link', async (req, res, { ip }) => {
    const lim = rl.hit(`pclink:${ip}`, 10, 15 * 60000);
    if (!lim.ok) throw new HttpError(429, 'rate', 'しばらく待ってから、もう一度お試しください');
    const b = await readJson(req);
    const out = await ctx.archive.link(b.code, b.name);
    await audit(ctx.db, { actor: `pc:${out.id}`, action: 'archive.link', detail: { name: out.name }, ip });
    const s = await ctx.settings.get('archive');
    return { token: out.token, name: out.name, folder: s.folder, engine: { url: engineUrl(ctx, req), version: ctx.version } };
  });
  r.post('/api/pc/heartbeat', async (req, res, { ip }) => {
    const pc = await pcAuth(ctx, req);
    return ctx.archive.heartbeat(pc, await readJson(req), ip);
  });
  r.get('/api/pc/pending', async (req, res, { query }) => {
    await pcAuth(ctx, req);
    return { recordings: await ctx.archive.pending(query.limit) };
  });
  r.get('/api/pc/recordings/:uid/audio', async (req, res, { params }) => {
    await pcAuth(ctx, req);
    const f = await ctx.archive.open(params.uid);
    sendFileRange(req, res, f.file, f.mime);
    return undefined;
  });
  r.post('/api/pc/recordings/:uid/done', async (req, res, { params }) => {
    const pc = await pcAuth(ctx, req);
    return ctx.archive.done(pc, params.uid, await readJson(req));
  });
  r.get('/api/pc/calls', async (req, res, { query }) => {
    await pcAuth(ctx, req);
    return ctx.archive.calls(query.after, query.limit);
  });
  r.post('/api/pc/unlink', async (req, res, { ip }) => {
    const pc = await pcAuth(ctx, req);
    await ctx.archive.revoke(pc.id);
    await audit(ctx.db, { actor: `pc:${pc.id}`, action: 'archive.unlink', detail: { name: pc.name, by: 'pc' }, ip });
    return { ok: true };
  });

  // ───── 管理画面 ─────
  r.get('/api/archive/status', async (req) => {
    await consoleUser(ctx, req, 'calls:read');
    return { ...(await ctx.archive.status()), settings: await ctx.settings.get('archive') };
  });
  r.post('/api/archive/code', async (req, res, { ip }) => {
    const u = await consoleUser(ctx, req, 'settings:write');
    const lim = rl.hit(`pccode:${u.id}`, 10, 60 * 60000);
    if (!lim.ok) throw new HttpError(429, 'rate', '発行が多すぎます。少し待ってください');
    const c = await ctx.archive.issueCode(`user:${u.id}`);
    await audit(ctx.db, { actor: `user:${u.id}`, action: 'archive.code', ip });
    return { ...c, setupUrl: `${engineUrl(ctx, req)}/archive/setup.cmd` };
  });
  r.delete('/api/archive/pcs/:id', async (req, res, { params, ip }) => {
    const u = await consoleUser(ctx, req, 'settings:write');
    const pc = await ctx.archive.revoke(params.id);
    await audit(ctx.db, { actor: `user:${u.id}`, action: 'archive.unlink', target: `pc:${pc.id}`, detail: { name: pc.name }, ip });
    return { ok: true };
  });

  // ───── パソコン用の設定ファイル（Windows）。鍵は入っていない（エンジンの場所と、保存先のフォルダだけ） ─────
  r.get('/archive/setup.cmd', async (req, res) => {
    const s = await ctx.settings.get('archive');
    const q = (v) => String(v || '').replace(/'/g, "''").replace(/[\r\n]/g, '');
    const body = fs.readFileSync(SETUP_TPL, 'utf8')
      .replace(/\r\n/g, '\n')
      .replace('{{ENGINE_URL}}', () => q(engineUrl(ctx, req))) // 関数で入れる（$ などの文字を、そのまま入れるため）
      .replace('{{FOLDER}}', () => q(s.folder))
      .replace('{{VERSION}}', () => q(ctx.version))
      .replace(/\n/g, '\r\n'); // cmd は CRLF で読む
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="kawashima-rec-setup.cmd"',
      'Cache-Control': 'no-store',
    });
    res.end(Buffer.from(body, 'utf8'));
    return undefined;
  });
}

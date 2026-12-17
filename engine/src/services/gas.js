// v126 のサーバー（Google Apps Script）とのつなぎ。
// 録音を、これまでと同じドライブの保存先へ送る（rec_upload_session → PUT → rec_upload_complete）。
// v126 の AI 分析（通話のAI分析・きょうの振り返り）は、ドライブの録音を読むため、そのまま動き続ける。
import fs from 'node:fs';

export async function gasPost(url, payload, timeoutMs = 60000, fetchImpl = fetch) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    // GAS は POST のあと 302 で googleusercontent.com に送り、そこを GET で読むと返事が取れる（fetch はそのとおりに動く）
    const res = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload), redirect: 'follow', signal: ac.signal });
    const text = await res.text();
    try { return JSON.parse(text); } catch { return { status: 'error', message: `GAS の返事が JSON ではありません（HTTP ${res.status}）: ${text.slice(0, 120)}` }; }
  } finally { clearTimeout(t); }
}

export async function relayRecordingToGas(ctx, rec, fetchImpl = fetch) {
  const gas = await ctx.settings.get('gas');
  if (!gas.enabled || !gas.url) return { skipped: 'disabled' };
  const agent = rec.agent_id ? await ctx.db.one('select * from agents where id = $1', [rec.agent_id]) : null;
  if (!agent?.pin) return { skipped: 'no_pin', message: 'アポインターの PIN が未設定のため、ドライブへは送れません' };
  if (!rec.storage_key || !ctx.storage.exists(rec.storage_key)) return { skipped: 'no_file' };
  const lastModified = rec.recorded_at ? new Date(rec.recorded_at).getTime() : Date.now();
  const base = { pin: agent.pin, fileName: rec.file_name, size: Number(rec.size), mimeType: rec.mime || 'audio/mp4', lastModified, appVersion: 'engine-v127' };
  const ses = await gasPost(gas.url, { type: 'rec_upload_session', ...base, origin: ctx.cfg.publicUrl || '' }, 60000, fetchImpl);
  if (ses?.status !== 'ok' || !ses.result) throw new Error(ses?.message || '一時URLを取得できませんでした');
  if (ses.result.skip) return { ok: true, skipped: 'already', message: ses.result.message || 'すでに保存済み' };
  const body = fs.readFileSync(ctx.storage.pathOf(rec.storage_key));
  const put = await fetchImpl(ses.result.uploadUrl, { method: 'PUT', headers: { 'Content-Type': ses.result.mimeType || rec.mime || 'audio/mp4' }, body });
  if (!put.ok) throw new Error(`ドライブへの送信に失敗しました（HTTP ${put.status}）`);
  let fileId = '';
  try { fileId = (await put.json()).id || ''; } catch { /* 返事が読めないときは GAS 側で探す */ }
  const done = await gasPost(gas.url, { type: 'rec_upload_complete', ...base, fileId }, 60000, fetchImpl);
  const r = done?.result || {};
  if (done?.status !== 'ok' || r.ok === false) throw new Error(r.message || done?.message || 'ドライブ上で確認できませんでした');
  return { ok: true, path: ses.result.path || '', fileId };
}

export async function gasPing(url, fetchImpl = fetch) {
  const r = await gasPost(url, { type: 'ping' }, 20000, fetchImpl);
  return { ok: r?.status === 'ok', version: r?.gasVersion || r?.version || '', message: r?.message || '' };
}

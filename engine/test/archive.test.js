// 録音をパソコン（外付け HDD）へ保存する：つなぐ・新しい録音を取る・中身を確かめて保存済みにする・架電ログ・エンジンから消す・守り
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startEngine, fullSetup, ConsoleClient, until } from './helpers.js';
import { archiveName, safeName } from '../src/services/archive.js';

const AUDIO = (n = 4096, fill = 7) => Buffer.concat([Buffer.from([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]), Buffer.alloc(n, fill)]);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

/** パソコンの「録音の保存」のまね（Windows の PowerShell と同じ手順） */
class PcSim {
  constructor(base, token) { this.base = base; this.token = token; }
  static async link(base, code, name = '事務所のパソコン') {
    const res = await fetch(`${base}/api/pc/link`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name }) });
    const j = await res.json();
    if (!res.ok) throw Object.assign(new Error(j.error?.message), { status: res.status, code: j.error?.code });
    return Object.assign(new PcSim(base, j.token), { link: j });
  }
  async req(method, p, body, raw = false) {
    const res = await fetch(this.base + p, { method, headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (raw) return res;
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(j.error?.message || `HTTP ${res.status}`), { status: res.status, code: j.error?.code });
    return j;
  }
}

/** 発信 → 終話 → 録音を送る → 結果を入れる */
async function callWithRecording(E, { ag, dev }, { to = '0312340001', co = 'ケアホームあおぞら', result = 'appo', label = 'アポ', audio = AUDIO() } = {}) {
  const a = await ag.post('/api/agent/dial', { to, lead: { co, pe: '施設長' } });
  await until(async () => (await E.ctx.db.one('select state from calls where uid = $1', [a.callId])).state === 'ended', 6000);
  const up = await dev.uploadRecording(audio, { callId: a.callId, fileName: `通話録音 ${to}.m4a` });
  if (result) await ag.post('/api/agent/dispose', { callId: a.callId, result, label });
  return { callId: a.callId, rec: up };
}

test('ファイルの名前：日付・時刻・会社名・番号・結果・会話。Windows で使えない文字は除く', () => {
  const n = archiveName({ requested_at: '2026-12-18T05:30:15Z', agent_pin: '101', agent_name: '山田花子', lead: { co: 'ケア/ホーム:あおぞら?' }, to_number: '0312345678', direction: 'out', disposition_label: 'アポ', talk_sec: 83, file_name: 'x.m4a' });
  assert.equal(n.dir, '2026-12/2026-12-18/101_山田花子');
  assert.equal(n.file, '20261218_143015_ケアホームあおぞら_03-1234-5678_アポ_会話1分23秒.m4a');
  assert.equal(safeName('a<b>c|d*e"f. . '), 'abcdef');
  const inc = archiveName({ requested_at: '2026-12-18T00:00:00Z', agent_name: '山田花子', direction: 'in', from_number: '09011112222', talk_sec: 5, mime: 'audio/amr' });
  assert.equal(inc.file, '20261218_090000_090-1111-2222_着信_会話5秒.amr');
});

test('パソコンをつなぐ → 新しい録音を取る → 中身を確かめて保存済み → 架電ログ → エンジンから消す', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const S = await fullSetup(E.base);
  const { con } = S;
  S.dev.scenario = { answered: true, ringMs: 20, talkMs: 30, talkSec: 83, ringSec: 7 };
  await con.put('/api/settings/pacing', { minGapSec: 0, windowOn: false });   // 夜に動かしても発信できるように

  // 管理画面：コードを出す（15分・1回だけ）
  const c = await con.post('/api/archive/code');
  assert.match(c.code, /^[A-Z2-9]{8}$/);
  assert.equal(c.expiresInMin, 15);
  assert.match(c.setupUrl, /\/archive\/setup\.cmd$/);

  // パソコン：つなぐ（小文字で打っても通る）。同じコードは2回使えない
  const pc = await PcSim.link(E.base, c.code.toLowerCase());
  assert.match(pc.token, /^pc_/);
  assert.equal(pc.link.folder, 'E:\\a_アポインター音声\\ｈ_架電ログ');
  await assert.rejects(PcSim.link(E.base, c.code), (e) => e.status === 400 && e.code === 'bad_code');

  // 通話（録音つき）。結果を入れるまでは取りにこない
  const audio = AUDIO(6000, 9);
  const a = await callWithRecording(E, S, { result: null, audio });
  assert.deepEqual((await pc.req('GET', '/api/pc/pending')).recordings, []);
  await S.ag.post('/api/agent/dispose', { callId: a.callId, result: 'appo', label: 'アポ' });
  const list = (await pc.req('GET', '/api/pc/pending')).recordings;
  assert.equal(list.length, 1);
  const r = list[0];
  assert.equal(r.size, audio.length);
  assert.equal(r.sha256, sha(audio));
  assert.match(r.dir, /^\d{4}-\d{2}\/\d{4}-\d{2}-\d{2}\/101_山田花子$/);
  assert.match(r.file, /^\d{8}_\d{6}_ケアホームあおぞら_03-1234-0001_アポ_会話1分23秒\.m4a$/);
  assert.equal(r.call.agentName, '山田花子');
  assert.equal(r.call.result, 'アポ');

  // ダウンロード（途中から読むのにも対応）→ 中身が同じ
  const res = await pc.req('GET', `/api/pc/recordings/${r.uid}/audio`, undefined, true);
  assert.equal(res.status, 200);
  const got = Buffer.from(await res.arrayBuffer());
  assert.equal(sha(got), r.sha256);

  // 中身が違うと、保存済みにしない
  await assert.rejects(pc.req('POST', `/api/pc/recordings/${r.uid}/done`, { sha256: '0'.repeat(64), size: got.length, path: 'x' }), (e) => e.code === 'sha_mismatch');
  await assert.rejects(pc.req('POST', `/api/pc/recordings/${r.uid}/done`, { sha256: r.sha256, size: got.length - 1, path: 'x' }), (e) => e.code === 'size_mismatch');
  const savedPath = `E:\\a_アポインター音声\\ｈ_架電ログ\\${r.dir.replace(/\//g, '\\')}\\${r.file}`;
  assert.deepEqual(await pc.req('POST', `/api/pc/recordings/${r.uid}/done`, { sha256: r.sha256, size: got.length, path: savedPath }), { ok: true });
  assert.deepEqual((await pc.req('GET', '/api/pc/pending')).recordings, []);

  // 架電ログ：結果の入った通話から。番号（seq）で続きを取る
  const calls = await pc.req('GET', '/api/pc/calls?after=0');
  assert.equal(calls.calls.length, 1);
  assert.equal(calls.calls[0].result, 'アポ');
  assert.equal(calls.calls[0].talkSec, 83);
  assert.equal(calls.calls[0].recording, true);
  assert.equal(calls.calls[0].endLabel, '通常');
  assert.equal(calls.next, calls.calls[0].seq);
  assert.deepEqual((await pc.req('GET', `/api/pc/calls?after=${calls.next}`)).calls, []);

  // 知らせ（フォルダ・空き）→ 管理画面に出る
  await pc.req('POST', '/api/pc/heartbeat', { folder: 'E:\\a_アポインター音声\\ｈ_架電ログ', folderOk: true, freeBytes: 812 * 1024 ** 3, totalBytes: 2000 * 1024 ** 3, version: '1.0.0', saved: 1 });
  const st = await con.get('/api/archive/status');
  assert.equal(st.pcs.length, 1);
  assert.equal(st.pcs[0].name, '事務所のパソコン');
  assert.equal(st.pcs[0].status.folderOk, true);
  assert.equal(st.pending.count, 0);
  assert.equal(st.archivedToday, 1);
  assert.equal(st.settings.keepDaysAfter, 7);

  // 保存できた録音は、保存後の日数でエンジンから消す（まだの録音は、消さない）
  const b = await callWithRecording(E, S, { to: '0312340002', co: 'ひまわり苑', label: '断り', result: 'ng' });
  await E.ctx.db.query("update recordings set archived_at = now() - interval '8 days' where uid = $1", [r.uid]);
  await E.ctx.recordings.retention();
  const rowA = await E.ctx.db.one('select deleted_at, archive_path from recordings where uid = $1', [r.uid]);
  const rowB = await E.ctx.db.one('select r.deleted_at from recordings r join calls c on c.id = r.call_id where c.uid = $1', [b.callId]);
  assert.ok(rowA.deleted_at);
  assert.equal(rowA.archive_path, savedPath);
  assert.equal(rowB.deleted_at, null);
  // 消えた録音を管理画面で開くと、保存先を知らせる
  await assert.rejects(con.get(`/api/recordings/${r.uid}/audio`), (e) => e.status === 404 && /パソコンに保存済み/.test(e.message) && e.message.includes('ｈ_架電ログ'));
});

test('架電ログ：まだ動いている通話・結果を待っている通話の手前で止める（取りこぼさない）。待ちは30分まで', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const S = await fullSetup(E.base);
  S.dev.scenario = { answered: false, ringMs: 20, talkMs: 20, talkSec: 0, ringSec: 20 };
  await S.con.put('/api/settings/pacing', { minGapSec: 0, windowOn: false });
  const pc = await PcSim.link(E.base, (await S.con.post('/api/archive/code')).code);
  const c1 = await S.ag.post('/api/agent/dial', { to: '0312340011' });
  await until(async () => (await E.ctx.db.one('select state from calls where uid = $1', [c1.callId])).state === 'ended', 6000);
  const c2 = await S.ag.post('/api/agent/dial', { to: '0312340012' });
  await until(async () => (await E.ctx.db.one('select state from calls where uid = $1', [c2.callId])).state === 'ended', 6000);
  await S.ag.post('/api/agent/dispose', { callId: c2.callId, result: 'absent', label: '不在' });
  // 1件目は結果がまだ（30分たっていない）→ 2件目に結果が入っていても、1件目の手前で止まる
  let r = await pc.req('GET', '/api/pc/calls?after=0');
  assert.equal(r.calls.length, 0);
  assert.equal(r.next, 0);
  // 30分たった → 結果なしのまま出る（2件目も続けて）
  await E.ctx.db.query("update calls set ended_at = now() - interval '31 minutes' where uid = $1", [c1.callId]);
  r = await pc.req('GET', '/api/pc/calls?after=0');
  assert.deepEqual(r.calls.map((c) => [c.number, c.result, c.answered]), [['03-1234-0011', '', false], ['03-1234-0012', '不在', false]]);
  assert.equal(r.calls[0].endLabel, '応答なし');
});

test('守り：コードの期限・トークン・解除・役割・閲覧のみ・設定ファイル（鍵は入れない）・保存先の形', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const S = await fullSetup(E.base);
  const { con } = S;

  // コードの期限切れ
  const c = await con.post('/api/archive/code');
  await E.ctx.db.query("update archive_codes set expires_at = now() - interval '1 minute'");
  await assert.rejects(PcSim.link(E.base, c.code), (e) => e.code === 'bad_code');
  // トークンが無い・違う・アポインターのトークン → 401
  for (const auth of [undefined, 'Bearer pc_wrong', `Bearer ${S.ag.token}`]) {
    const res = await fetch(`${E.base}/api/pc/pending`, { headers: auth ? { Authorization: auth } : {} });
    assert.equal(res.status, 401);
  }
  // 解除（管理画面）→ そのパソコンは使えない
  const pc = await PcSim.link(E.base, (await con.post('/api/archive/code')).code);
  const id = (await con.get('/api/archive/status')).pcs[0].id;
  await con.del(`/api/archive/pcs/${id}`);
  await assert.rejects(pc.req('GET', '/api/pc/pending'), (e) => e.status === 401 && e.code === 'pc_unlinked');
  // パソコンから自分で解除
  const pc2 = await PcSim.link(E.base, (await con.post('/api/archive/code')).code, '2台目');
  assert.deepEqual(await pc2.req('POST', '/api/pc/unlink', {}), { ok: true });
  await assert.rejects(pc2.req('GET', '/api/pc/pending'), (e) => e.status === 401);
  // 監査ログ
  const acts = (await E.ctx.db.many("select action from audit where action like 'archive.%' order by id")).map((x) => x.action);
  assert.deepEqual(acts, ['archive.code', 'archive.code', 'archive.link', 'archive.unlink', 'archive.code', 'archive.link', 'archive.unlink']);

  // 閲覧のみ：状態は見られるが、コードは出せない・解除できない
  await con.post('/api/users', { email: 'viewer@example.com', name: '閲覧', role: 'viewer', password: 'Viewer-pass-1234' });
  const vw = new ConsoleClient(E.base);
  await vw.post('/api/auth/login', { email: 'viewer@example.com', password: 'Viewer-pass-1234' });
  assert.ok(Array.isArray((await vw.get('/api/archive/status')).pcs));
  await assert.rejects(vw.post('/api/archive/code'), (e) => e.status === 403);

  // 保存先の形：ドライブから。変えると、設定ファイルにも入る
  await assert.rejects(con.put('/api/settings/archive', { folder: '/tmp/x' }), (e) => e.status === 400);
  await con.put('/api/settings/archive', { folder: 'F:\\録音\\架電ログ\\', keepDaysAfter: 3 });
  assert.deepEqual(await E.ctx.settings.get('archive'), { folder: 'F:\\録音\\架電ログ', keepDaysAfter: 3 });
  const res = await fetch(`${E.base}/archive/setup.cmd`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /kawashima-rec-setup\.cmd/);
  const body = await res.text();
  assert.ok(body.startsWith('@echo off\r\n'), 'cmd は CRLF・BOM なし');
  assert.ok(!body.includes('\n') || body.split('\n').every((l, i, arr) => i === arr.length - 1 || l.endsWith('\r')));
  assert.ok(body.includes(`$KM_ENGINE = '${E.base}'`));
  assert.ok(body.includes("$KM_FOLDER = 'F:\\録音\\架電ログ'"));
  assert.ok(!/\{\{(ENGINE_URL|FOLDER|VERSION)\}\}/.test(body));
  assert.ok(!/pc_[A-Za-z0-9_-]{20,}/.test(body), '鍵（トークン）は入れない');
  assert.equal(body.indexOf('#KMPS#'), body.lastIndexOf('#KMPS#'), 'PowerShell の部分の印は1つだけ');
  // 「'」を含む保存先も、PowerShell の文字として正しく入る
  await con.put('/api/settings/archive', { folder: "E:\\O'Neil\\録音" });
  const body2 = await (await fetch(`${E.base}/archive/setup.cmd`)).text();
  assert.ok(body2.includes("$KM_FOLDER = 'E:\\O''Neil\\録音'"));
});

test('ライブの知らせ：保存できていない録音・フォルダが見つからない・空きが少ない', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const S = await fullSetup(E.base);
  S.dev.scenario = { answered: true, ringMs: 20, talkMs: 30, talkSec: 40, ringSec: 5 };
  await S.con.put('/api/settings/pacing', { minGapSec: 0, windowOn: false });
  const pc = await PcSim.link(E.base, (await S.con.post('/api/archive/code')).code, '事務所');
  await callWithRecording(E, S);
  await E.ctx.db.query("update recordings set created_at = now() - interval '2 hours'");
  await pc.req('POST', '/api/pc/heartbeat', { folder: 'E:\\a', folderOk: false, freeBytes: 0 });
  let al = (await S.con.get('/api/live/snapshot')).alerts.map((a) => a.kind);
  assert.ok(al.includes('archive_pending'));
  assert.ok(al.includes('archive_folder'));
  await pc.req('POST', '/api/pc/heartbeat', { folder: 'E:\\a', folderOk: true, freeBytes: 2 * 1024 ** 3, lastError: '録音一覧の CSV に書けません' });
  al = (await S.con.get('/api/live/snapshot')).alerts.map((a) => a.kind);
  assert.ok(al.includes('archive_space'));
  assert.ok(al.includes('archive_error'));
  assert.ok(!al.includes('archive_folder'));
});

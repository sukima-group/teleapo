// ペース・架電禁止・録音・SMS・折り返しの着信・配布・GAS への転送・AI・分析
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startEngine, fullSetup, until, sleep } from './helpers.js';
import { jstDayStart, jstDate } from '../src/util.js';

const AUDIO = (n = 4096) => Buffer.concat([Buffer.from([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]), Buffer.alloc(n, 7)]);

test('SIM を守るペース：最短の間・1時間の上限・発信してよい時間', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const { con, ag, dev } = await fullSetup(E.base);
  dev.scenario = { answered: false, ringMs: 20, talkMs: 20, talkSec: 0, ringSec: 20 };
  await con.put('/api/settings/pacing', { windowOn: false, minGapSec: 30, maxPerHour: 3, maxPerDay: 100 });
  const a = await ag.post('/api/agent/dial', { to: '0312340001' });
  await until(async () => (await con.get(`/api/calls/${a.callId}`)).call.state === 'ended');
  await assert.rejects(ag.post('/api/agent/dial', { to: '0312340002' }), (e) => e.code === 'pacing_gap' && e.body.error.retryAfterSec > 0);
  await con.put('/api/settings/pacing', { minGapSec: 0 });
  for (const n of ['0312340003', '0312340004']) {
    const r = await ag.post('/api/agent/dial', { to: n });
    await until(async () => (await con.get(`/api/calls/${r.callId}`)).call.state === 'ended');
  }
  await assert.rejects(ag.post('/api/agent/dial', { to: '0312340005' }), (e) => e.code === 'pacing_hour');
  // 時間帯：いまが含まれない窓にする
  const now = new Date(Date.now() + 9 * 3600000);
  const h = (now.getUTCHours() + 2) % 24;
  await con.put('/api/settings/pacing', { maxPerHour: 100, windowOn: true, windowStart: `${String(h).padStart(2, '0')}:00`, windowEnd: `${String(h).padStart(2, '0')}:30`, days: [0, 1, 2, 3, 4, 5, 6] });
  await assert.rejects(ag.post('/api/agent/dial', { to: '0312340006' }), (e) => e.code === 'pacing_window');
  dev.close();
});

test('架電禁止（NG）の番号・国際電話・有料の番号には発信しない。番号の形が違うものも断る', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const { con, ag, dev } = await fullSetup(E.base);
  await con.put('/api/settings/pacing', { windowOn: false, minGapSec: 0 });
  await con.post('/api/dnc', { phones: '03-9999-0000, 090-1111-2222', reason: '先方から架電禁止の依頼' });
  await assert.rejects(ag.post('/api/agent/dial', { to: '0399990000' }), (e) => e.code === 'dnc');
  await assert.rejects(ag.post('/api/agent/dial', { to: '12345' }), (e) => e.code === 'bad_number');
  // 国際電話・ナビダイヤル・ダイヤルQ2 は、SIM から発信しない（料金の事故・不正な発信を防ぐ）
  for (const to of ['0570-000-123', '010-44-2079', '0990-123-456', '001-010-1234', '0180-99-1234']) {
    await assert.rejects(ag.post('/api/agent/dial', { to }), (e) => e.code === 'blocked_number' || e.code === 'bad_number', to);
  }
  await assert.rejects(ag.post('/api/agent/dial', { to: '+1 212 555 1234' }), (e) => e.code === 'bad_number');
  await assert.rejects(ag.post('/api/agent/dial', { to: '**21*0312345678#' }), (e) => e.code === 'bad_number' || e.code === 'blocked_number');
  const list = await con.get('/api/dnc');
  assert.equal(list.rows.length, 2);
  await con.del('/api/dnc/0399990000');
  const ok = await ag.post('/api/agent/dial', { to: '+81 3-9999-0000' });
  assert.equal(ok.state, 'sent');
  dev.close();
});

test('録音：通話につながる・同じファイルは2回保存しない・再生は権限と監査ログつき', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const { con, ag, dev } = await fullSetup(E.base);
  await con.put('/api/settings/pacing', { windowOn: false, minGapSec: 0 });
  await ag.listen();
  dev.scenario = { answered: true, ringMs: 30, talkMs: 30, talkSec: 64, ringSec: 7 };
  const a = await ag.post('/api/agent/dial', { to: '0312121212' });
  await ag.waitFor('call', (c) => c.id === a.callId && c.state === 'ended');
  // 端末が通話を特定して送る
  const up = await dev.uploadRecording(AUDIO(), { callId: a.callId, fileName: '通話録音 0312121212_261217_101530.m4a' });
  assert.equal(up.callId, a.callId);
  const dup = await dev.uploadRecording(AUDIO(), { callId: a.callId, fileName: '通話録音 0312121212_261217_101530.m4a' });
  assert.equal(dup.duplicate, true);
  const d = await con.get(`/api/calls/${a.callId}`);
  assert.equal(d.call.recording.file_name, '通話録音 0312121212_261217_101530.m4a');
  const recUid = d.call.recording.uid;
  const res = await con.req('GET', `/api/recordings/${recUid}/audio`, undefined, { raw: true, headers: { Range: 'bytes=0-99' } });
  assert.equal(res.status, 206);
  assert.equal((await res.arrayBuffer()).byteLength, 100);
  const audit = await con.get('/api/audit');
  assert.ok(audit.rows.some((r) => r.action === 'recording.play'));
  // 通話 ID なしでも、時刻から通話を探してつなぐ
  const b = await ag.post('/api/agent/dial', { to: '0312121213' });
  await ag.waitFor('call', (c) => c.id === b.callId && c.state === 'ended');
  const up2 = await dev.uploadRecording(AUDIO(5000), { fileName: '通話録音 0312121213.m4a', recordedAt: Date.now() - 2000 });
  assert.equal(up2.callId, b.callId);
  // 音声でないもの
  await assert.rejects(dev.uploadRecording(Buffer.from('hello'), { mime: 'text/html' }), (e) => e.status === 400);
  dev.close(); ag.close();
});

test('SMS：端末の SIM から送り、送った・届いたが返ってくる。携帯以外・未入力の差し込みは断る', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const { con, ag, dev } = await fullSetup(E.base);
  await ag.listen();
  const s = await ag.post('/api/agent/sms', { to: '090-1234-5678', template: 'thanks', vars: { 会社名: 'ケアホーム青空', 担当者: '山田', URL: 'https://example.com/doc' } });
  assert.match(s.sms.body, /ケアホーム青空 山田様/);
  assert.match(s.sms.body, /山田花子です/);
  const cmd = await dev.waitFor('command', (c) => c.type === 'sms');
  assert.equal(cmd.to, '09012345678');
  await ag.waitFor('sms', (x) => x.id === s.sms.id && x.status === 'delivered');
  await assert.rejects(ag.post('/api/agent/sms', { to: '0312345678', body: 'test' }), (e) => e.code === 'not_mobile');
  await assert.rejects(ag.post('/api/agent/sms', { to: '09012345678', template: 'confirm', vars: {} }), (e) => e.code === 'unfilled');
  const list = await con.get('/api/sms');
  assert.equal(list.sms[0].status, 'delivered');
  dev.close(); ag.close();
});

test('折り返しの着信：前にかけた相手なら、会社名と前回の結果をアプリと管理画面に出す', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const { con, ag, dev } = await fullSetup(E.base);
  await con.put('/api/settings/pacing', { windowOn: false, minGapSec: 0 });
  await ag.listen();
  dev.scenario = { answered: false, ringMs: 20, talkMs: 20, talkSec: 0, ringSec: 25 };
  const a = await ag.post('/api/agent/dial', { to: '0455556666', lead: { co: 'ひまわり苑', pe: '事務長' } });
  await ag.waitFor('call', (c) => c.id === a.callId && c.state === 'ended');
  await ag.post('/api/agent/dispose', { callId: a.callId, result: 'absent' });
  await dev.send([{ type: 'call.incoming', localId: 'in-1', number: '045-555-6666', at: Date.now() }]);
  const pop = await ag.waitFor('incoming');
  assert.equal(pop.lead.co, 'ひまわり苑');
  assert.equal(pop.history[0].resultLabel, '不在');
  const ringing = await until(async () => { const r = await con.get('/api/calls?direction=in'); return r.calls[0]?.state === 'ringing' ? r.calls[0] : null; });
  assert.equal(ringing.lead.co, 'ひまわり苑');
  const live1 = await con.get('/api/live/snapshot');
  assert.equal(live1.agents[0].state.key, 'ringing');
  await dev.send([{ type: 'call.incoming.answered', localId: 'in-1', at: Date.now() }]);
  await until(async () => (await con.get('/api/calls?direction=in')).calls[0]?.state === 'offhook');
  await dev.send([{ type: 'call.incoming.ended', localId: 'in-1', talkSec: 95, ringSec: 4, at: Date.now() }]);
  const calls = await until(async () => { const r = await con.get('/api/calls?direction=in'); return r.calls[0]?.state === 'ended' ? r.calls : null; });
  assert.equal(calls[0].talkSec, 95);
  assert.equal(calls[0].answered, true);
  dev.close(); ag.close();
});

test('発信アプリの配布：CI のキーで APK を置き、端末に新しい版を知らせる。キーが違えば断る', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const { dev } = await fullSetup(E.base);
  const apk = Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(5000, 1)]);
  const bad = await fetch(`${E.base}/api/release/apk?versionCode=2&versionName=1.0.2`, { method: 'PUT', headers: { 'X-Release-Key': 'wrong' }, body: apk });
  assert.equal(bad.status, 401);
  const cfgWait = dev.waitFor('config', (c) => c.latestApp?.versionCode === 2);
  const ok = await fetch(`${E.base}/api/release/apk?versionCode=2&versionName=1.0.2`, { method: 'PUT', headers: { 'X-Release-Key': 'rel-key-123' }, body: apk });
  assert.equal(ok.status, 200);
  await cfgWait;
  const dl = await fetch(`${E.base}/app/latest.apk`);
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.equal((await dl.arrayBuffer()).byteLength, apk.length);
  const notApk = await fetch(`${E.base}/api/release/apk?versionCode=3`, { method: 'PUT', headers: { 'X-Release-Key': 'rel-key-123' }, body: Buffer.alloc(3000, 65) });
  assert.equal(notApk.status, 400);
  const page = await (await fetch(`${E.base}/pair?c=ABCD2345`)).text();
  assert.match(page, /ABCD-2345/);
  assert.match(page, /intent:\/\/pair/);
  dev.close();
});

test('v126 のドライブ（GAS）へ録音を転送：一時URL → PUT → 完了の3段（GAS のまねで確かめる）', async (t) => {
  const calls = [];
  const gas = http.createServer((req, res) => {
    let body = []; req.on('data', (c) => body.push(c)); req.on('end', () => {
      body = Buffer.concat(body);
      if (req.method === 'POST' && req.url.startsWith('/macros/s/TEST/exec')) {
        const j = JSON.parse(body.toString());
        calls.push(j.type);
        res.setHeader('Content-Type', 'application/json');
        if (j.type === 'rec_upload_session') return res.end(JSON.stringify({ status: 'ok', result: { uploadUrl: `http://127.0.0.1:${gas.address().port}/upload`, mimeType: 'audio/mp4', path: '2026-12/17' } }));
        if (j.type === 'rec_upload_complete') return res.end(JSON.stringify({ status: 'ok', result: { ok: true, verified: true } }));
        return res.end(JSON.stringify({ status: 'ok' }));
      }
      if (req.method === 'PUT' && req.url === '/upload') { calls.push(`PUT:${body.length}`); res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ id: 'drive-file-1' })); }
      res.statusCode = 404; res.end();
    });
  });
  await new Promise((r) => gas.listen(0, '127.0.0.1', r));
  t.after(() => gas.close());
  const E = await startEngine();
  t.after(() => E.stop());
  const { con, ag, dev } = await fullSetup(E.base);
  await con.put('/api/settings/pacing', { windowOn: false, minGapSec: 0 });
  // 管理画面の入力では script.google.com の URL しか受け付けない。テストではじかに設定する
  await E.ctx.settings.set('gas', { enabled: true, relayRecordings: true, url: `http://127.0.0.1:${gas.address().port}/macros/s/TEST/exec` });
  await assert.rejects(con.put('/api/settings/gas', { enabled: true, url: 'https://evil.example.com/x' }), (e) => e.code === 'bad_url');
  dev.scenario = { answered: true, ringMs: 20, talkMs: 20, talkSec: 33, ringSec: 3 };
  const a = await ag.post('/api/agent/dial', { to: '0312344321' });
  await until(async () => (await con.get(`/api/calls/${a.callId}`)).call.state === 'ended');
  await dev.uploadRecording(AUDIO(2048), { callId: a.callId, fileName: '通話録音 0312344321.m4a' });
  const rec = await until(async () => { const d = await con.get(`/api/calls/${a.callId}`); return d.call.recording?.gas_status === 'done' ? d.call.recording : null; }, 8000);
  assert.equal(rec.gas_status, 'done');
  assert.deepEqual(calls.slice(0, 3), ['rec_upload_session', `PUT:${2048 + 12}`, 'rec_upload_complete']);
  dev.close();
});

test('AI の要約（まねの AI）：録音が届くと分析し、通話の詳しい画面に出る', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const { con, ag, dev } = await fullSetup(E.base);
  await con.put('/api/settings/pacing', { windowOn: false, minGapSec: 0 });
  await con.put('/api/settings/ai', { enabled: true, provider: 'mock', apiKey: 'dummy-key-1234', minTalkSec: 10 });
  const s = await con.get('/api/settings');
  assert.equal(s.settings.ai.apiKeySet, true);
  assert.equal(s.settings.ai.apiKeyTail, '1234');
  assert.equal(s.settings.ai.apiKey, undefined);
  dev.scenario = { answered: true, ringMs: 20, talkMs: 20, talkSec: 90, ringSec: 3 };
  const a = await ag.post('/api/agent/dial', { to: '0312349999' });
  await until(async () => (await con.get(`/api/calls/${a.callId}`)).call.state === 'ended');
  await dev.uploadRecording(AUDIO(30000), { callId: a.callId });
  const rec = await until(async () => { const d = await con.get(`/api/calls/${a.callId}`); return d.call.recording?.ai_status === 'done' ? d.call.recording : null; }, 8000);
  assert.equal(rec.ai.conversation, true);
  dev.close();
});

test('分析：時間帯・曜日×時間・回線の健康・つながりやすい時間・CSV・外部 API', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const { con, ag, dev, agent } = await fullSetup(E.base);
  await con.put('/api/settings/pacing', { windowOn: false, minGapSec: 0 });
  // 過去の通話をまとめて入れる（7日分：ふだんは 40% つながる）
  const db = E.ctx.db;
  for (let d = 1; d <= 7; d++) {
    for (let i = 0; i < 20; i++) {
      await db.query(`insert into calls (uid, direction, agent_id, device_id, to_number, sim_slot, state, requested_at, answered, talk_sec, ring_sec, end_reason, region, number_kind, pref)
        values ($1, 'out', $2, $3, $4, 0, 'ended', now() - ($5 || ' days')::interval - ($6 || ' minutes')::interval, $7, $8, 10, $9, '東京23区', 'fixed', '東京都')`,
      [`Kpast${d}-${i}`, agent.id, dev.deviceId, `03000${d}${String(i).padStart(4, '0')}`, String(d), String(i * 3), i % 5 < 2, i % 5 < 2 ? 60 : 0, i % 5 < 2 ? 'normal' : 'no_answer']);
    }
  }
  // きょうは 20件中 1件しかつながらない（番号が迷惑電話あつかいされたかも）
  for (let i = 0; i < 20; i++) {
    await db.query(`insert into calls (uid, direction, agent_id, device_id, to_number, sim_slot, state, requested_at, answered, talk_sec, ring_sec, end_reason, region, number_kind)
      values ($1, 'out', $2, $3, $4, 0, 'ended', greatest(now() - ($5 || ' seconds')::interval, $9::timestamptz), $6, $7, 2, $8, '東京23区', 'fixed')`,
    [`Ktoday-${i}`, agent.id, dev.deviceId, `0399${String(i).padStart(6, '0')}`, String(i), i === 0, i === 0 ? 30 : 0, i === 0 ? 'normal' : 'fast_fail', jstDayStart(jstDate())]);
  }
  const lines = await con.get('/api/analytics/lines');
  assert.equal(lines.rows.length, 1);
  assert.ok(lines.rows[0].score < 60);
  assert.ok(lines.rows[0].alerts.some((a) => a.level === 'error'));
  const hourly = await con.get('/api/analytics/hourly');
  assert.equal(hourly.rows.length, 24);
  const heat = await con.get('/api/analytics/heatmap');
  assert.ok(heat.total >= 140);
  const best = await con.get('/api/analytics/best-time?number=0312345678');
  assert.equal(best.segment, '東京23区');
  assert.ok(best.top.length > 0);
  const agents = await con.get('/api/analytics/agents?from=2020-01-01');
  assert.equal(agents.rows[0].calls, 160);
  const live = await con.get('/api/live/snapshot');
  assert.ok(live.alerts.some((a) => a.kind === 'line'));
  const csv = await con.req('GET', '/api/export/calls.csv?from=2020-01-01', undefined, { raw: true });
  const bytes = Buffer.from(await csv.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.match(bytes.toString('utf8'), /通話ID,日時/);
  assert.match(bytes.toString('utf8'), /,終了,/);
  const v1 = await fetch(`${E.base}/api/v1/summary?from=2020-01-01`, { headers: { 'X-Api-Key': 'api-key-123' } });
  assert.equal(v1.status, 200);
  const v1bad = await fetch(`${E.base}/api/v1/summary`, { headers: { 'X-Api-Key': 'nope' } });
  assert.equal(v1bad.status, 401);
  dev.close();
});

test('通話履歴が読めない端末（許可なし）では、会話の秒数を「不明」として記録する（0秒にしない）', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const { con, ag, dev } = await fullSetup(E.base);
  await con.put('/api/settings/pacing', { windowOn: false, minGapSec: 0 });
  await ag.listen();
  dev.scenario = { answered: true, ringMs: 20, talkMs: 20, talkSec: 0, ringSec: 0, noAck: true };
  const a = await ag.post('/api/agent/dial', { to: '0312340099' });
  await dev.waitFor('command', (c) => c.callId === a.callId);
  await dev.send([{ type: 'call.dialing', callId: a.callId, at: Date.now() }, { type: 'call.ended', callId: a.callId, logMatched: false, totalSec: 74, endAt: Date.now() }]);
  const e = await ag.waitFor('call', (c) => c.id === a.callId && c.state === 'ended');
  assert.equal(e.answered, null);
  assert.equal(e.talkSec, null);
  assert.equal(e.endReason, 'unknown');
  const sum = await con.get('/api/analytics/summary');
  assert.equal(sum.calls, 1);
  assert.equal(sum.answered, 0);
  dev.close(); ag.close();
});

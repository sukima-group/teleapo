// 発信から終話・結果の記録までの流れ（端末のまねを使う）
import test from 'node:test';
import assert from 'node:assert/strict';
import { startEngine, fullSetup, AgentClient, sleep, until } from './helpers.js';
import { DeviceSim } from './sim/device-sim.js';

test('発信 → 端末が SIM で発信 → 終話 → 正確な通話秒がアポインターのアプリに届く', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  // 発信の時間帯の制限は、このテストでは外す（夜中に動かしても通るように）
  const { con, ag, dev } = await fullSetup(E.base);
  await con.put('/api/settings/pacing', { windowOn: false, minGapSec: 0 });
  await ag.listen();
  dev.scenario = { answered: true, ringMs: 80, talkMs: 120, talkSec: 75, ringSec: 11 };

  const r = await ag.post('/api/agent/dial', { to: '03-1234-5678', lead: { co: 'ケアホーム青空', pe: '施設長', ad: '東京都新宿区1-2-3', project: '特定技能 介護' }, clientRef: 'cx-1' });
  assert.equal(r.state, 'sent');
  assert.match(r.callId, /^K/);
  const cmd = await dev.waitFor('command', (c) => c.type === 'dial');
  assert.equal(cmd.to, '0312345678');
  assert.equal(cmd.callId, r.callId);
  assert.equal(cmd.slot, 0);

  const ended = await ag.waitFor('call', (c) => c.id === r.callId && c.state === 'ended');
  assert.equal(ended.talkSec, 75);
  assert.equal(ended.ringSec, 11);
  assert.equal(ended.answered, true);
  assert.equal(ended.endReason, 'normal');

  const res = await ag.post('/api/agent/dispose', { callId: r.callId, result: 'appo', memo: '施設長と話せた。12/20 14時 訪問', acwSec: 48 });
  assert.equal(res.call.result, 'appo');
  assert.equal(res.call.resultLabel, 'アポ獲得');

  const detail = await con.get(`/api/calls/${r.callId}`);
  assert.equal(detail.call.pref, '東京都');
  assert.equal(detail.call.region, '東京23区');
  assert.equal(detail.call.project, '特定技能 介護');
  assert.ok(detail.call.events.some((e) => e.type === 'dialing'));
  assert.ok(detail.call.events.some((e) => e.type === 'ended'));

  const sum = await con.get('/api/analytics/summary');
  assert.equal(sum.calls, 1);
  assert.equal(sum.answered, 1);
  assert.equal(sum.appo, 1);
  assert.equal(sum.avgTalk, 75);
  dev.close(); ag.close();
});

test('つながらなかった通話（呼び出しのみ）は answered=false・応答なし。すぐ切れたものは fast_fail', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const { con, ag, dev } = await fullSetup(E.base);
  await con.put('/api/settings/pacing', { windowOn: false, minGapSec: 0 });
  await ag.listen();
  dev.scenario = { answered: false, ringMs: 50, talkMs: 50, talkSec: 0, ringSec: 32 };
  const a = await ag.post('/api/agent/dial', { to: '0452223333' });
  const e1 = await ag.waitFor('call', (c) => c.id === a.callId && c.state === 'ended');
  assert.equal(e1.answered, false);
  assert.equal(e1.endReason, 'no_answer');
  dev.scenario = { answered: false, ringMs: 50, talkMs: 50, talkSec: 0, ringSec: 1 };
  const b = await ag.post('/api/agent/dial', { to: '0452223334' });
  const e2 = await ag.waitFor('call', (c) => c.id === b.callId && c.state === 'ended');
  assert.equal(e2.endReason, 'fast_fail');
  const sum = await con.get('/api/analytics/summary');
  assert.equal(sum.calls, 2);
  assert.equal(sum.answered, 0);
  assert.equal(sum.fastFail, 1);
  assert.equal(sum.noAnswer, 1);
  dev.close(); ag.close();
});

test('端末が通話中なら2つ目の発信は断る（device_busy）。終話のあとは発信できる', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const { con, ag, dev } = await fullSetup(E.base);
  await con.put('/api/settings/pacing', { windowOn: false, minGapSec: 0 });
  await ag.listen();
  dev.scenario = { answered: true, ringMs: 100, talkMs: 600, talkSec: 30, ringSec: 5 };
  const a = await ag.post('/api/agent/dial', { to: '0612345678' });
  await dev.waitFor('command', (c) => c.callId === a.callId);
  await assert.rejects(ag.post('/api/agent/dial', { to: '0612345679' }), (e) => e.code === 'device_busy');
  await ag.waitFor('call', (c) => c.id === a.callId && c.state === 'ended');
  const b = await ag.post('/api/agent/dial', { to: '0612345679' });
  assert.equal(b.state, 'sent');
  dev.close(); ag.close();
});

test('終話ボタン（パソコンから）：端末へ hangup が届き、通話が終わる', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const { con, ag, dev } = await fullSetup(E.base);
  await con.put('/api/settings/pacing', { windowOn: false, minGapSec: 0 });
  await ag.listen();
  dev.scenario = { answered: true, ringMs: 100, talkMs: 5000, talkSec: 12, ringSec: 4 };
  const a = await ag.post('/api/agent/dial', { to: '0312340000', source: 'pc' });
  await ag.waitFor('call', (c) => c.id === a.callId && c.state === 'offhook');
  const h = await ag.post('/api/agent/hangup', { callId: a.callId });
  assert.equal(h.requested, true);
  await dev.waitFor('command', (c) => c.type === 'hangup' && c.callId === a.callId);
  const e = await ag.waitFor('call', (c) => c.id === a.callId && c.state === 'ended');
  assert.equal(e.talkSec, 12);
  dev.close(); ag.close();
});

test('発信アプリがつながっていない／返事がない／発信に失敗したとき', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const { con, ag, dev } = await fullSetup(E.base);
  await con.put('/api/settings/pacing', { windowOn: false, minGapSec: 0 });
  await con.put('/api/settings/call', { dialAckTimeoutSec: 5 });
  await ag.listen();
  // 失敗の知らせ
  dev.scenario = { ...dev.scenario, fail: 'no_permission' };
  const a = await ag.post('/api/agent/dial', { to: '0311112222' });
  const fa = await ag.waitFor('call', (c) => c.id === a.callId && c.state === 'failed');
  assert.match(fa.failMessage, /発信できませんでした/);
  // 返事がない（タイムアウト）
  dev.scenario = { ...dev.scenario, fail: null, noAck: true };
  const b = await ag.post('/api/agent/dial', { to: '0311113333' });
  const fb = await ag.waitFor('call', (c) => c.id === b.callId && c.state === 'failed', 15000);
  assert.ok(fb.failMessage);
  // 切れている
  dev.close();
  await until(async () => !E.ctx.devices.isConnected(dev.deviceId));
  await assert.rejects(ag.post('/api/agent/dial', { to: '0311114444' }), (e) => e.code === 'device_offline');
  ag.close();
});

test('アポインターのアプリは、ほかの人のコードではつながらない（PIN の確認）・期限切れ・使い回しは断る', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const { con } = await fullSetup(E.base);
  const { agent: b } = await con.post('/api/agents', { name: '佐藤一郎', pin: '112' });
  const l = await con.post(`/api/agents/${b.id}/link`, { purpose: 'agent' });
  await assert.rejects(AgentClient.link(E.base, l.code, '101'), (e) => e.code === 'pin_mismatch');
  // 取り違えでは、コードは使ったことにならない（本人はそのまま使える）
  const pv = await fetch(`${E.base}/api/agent/link`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: l.code, dryRun: true }) }).then((r) => r.json());
  assert.equal(pv.preview, true);
  assert.equal(pv.agent.name, '佐藤一郎');
  assert.equal(pv.agent.pin, '112');
  assert.ok(!pv.token, '確認だけではトークンを出さない');
  const l2 = await con.post(`/api/agents/${b.id}/link`, { purpose: 'agent' });
  const okFirst = await AgentClient.link(E.base, l.code, '112');
  assert.equal(okFirst.agent.name, '佐藤一郎');
  // PIN を送らない新しいアプリのつなぎ方（確認 → つなぐ）
  const ok = await AgentClient.link(E.base, l2.code);
  assert.equal(ok.agent.name, '佐藤一郎');
  await assert.rejects(AgentClient.link(E.base, l2.code, '112'), (e) => e.code === 'used_code');
  await assert.rejects(AgentClient.link(E.base, 'ZZZZ9999', '112'), (e) => e.code === 'bad_code');
  // 端末用のコードでアプリはつながらない
  const l3 = await con.post(`/api/agents/${b.id}/link`, { purpose: 'device' });
  await assert.rejects(AgentClient.link(E.base, l3.code, '112'), (e) => e.code === 'bad_code');
  // 退職にすると、アプリの接続が切れる
  await con.patch(`/api/agents/${b.id}`, { status: 'retired' });
  await assert.rejects(ok.get('/api/agent/me'), (e) => e.status === 401 || e.status === 403);
});

test('端末の接続を解除すると、指示の通り道が閉じ、トークンも使えなくなる', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const { con, dev } = await fullSetup(E.base);
  const revoked = dev.waitFor('revoked');
  await con.del(`/api/devices/${dev.deviceId}`);
  await revoked;
  await assert.rejects(dev.send([{ type: 'status', battery: 50 }]), (e) => e.status === 401);
  await assert.rejects(DeviceSim.prototype.connect.call(Object.assign(new DeviceSim({ base: E.base, token: dev.token }), {})), /HTTP 401/);
});

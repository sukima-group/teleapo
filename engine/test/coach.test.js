// 文字で聞く・ささやく（SV のモニタリング）：文字起こしが SV にだけ流れる・ささやきがアプリに届く・了解が SV に返る・役割・上限
import test from 'node:test';
import assert from 'node:assert/strict';
import { startEngine, fullSetup, ConsoleClient, until, sleep } from './helpers.js';
import { openSse } from './sim/sse.js';

/** 管理画面のライブの通り道（クッキーで開く） */
function liveStream(base, cookie) {
  const s = { events: [] };
  return new Promise((resolve, reject) => {
    s.conn = openSse(`${base}/api/live/stream`, {
      headers: { Cookie: cookie },
      onOpen: () => resolve(s),
      onError: reject,
      onEvent: (ev, data) => s.events.push({ ev, data }),
    });
  });
}

test('文字で聞く：アプリの文字起こしが、SV の画面へその場で流れる（エンジンには残さない）', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const { con, agent, ag } = await fullSetup(E.base);
  const live = await liveStream(E.base, con.cookie);
  t.after(() => live.conn.close());

  // はじめは、何もない
  let v = await con.get(`/api/live/coach/${agent.id}`);
  assert.equal(v.transcript, null);
  assert.equal(v.appOpen, false);

  // 新しい通話のはじめ（reset）＋確定した行＋途中の文字
  await ag.post('/api/agent/live/transcript', { reset: true, callUid: 'K-1', lines: [{ t: 3, text: 'お世話になっております、川嶋メソッドの山田です' }], interim: 'ご担当の' });
  await until(() => live.events.some((e) => e.ev === 'tx' && e.data.agentId === agent.id && e.data.reset));
  const tx1 = live.events.find((e) => e.ev === 'tx').data;
  assert.equal(tx1.add.length, 1);
  assert.equal(tx1.add[0].t, 3);
  assert.equal(tx1.interim, 'ご担当の');

  // 続き：前の行に足される。制御文字・長すぎる文字は整える
  await ag.post('/api/agent/live/transcript', { callUid: 'K-1', lines: [{ t: 9, text: '  介護の\u0007人材の件で\n\nお電話しました  ' }, { t: 10, text: '' }, { t: 11, text: 'あ'.repeat(500) }], interim: '' });
  v = await con.get(`/api/live/coach/${agent.id}`);
  assert.equal(v.transcript.lines.length, 3);
  assert.equal(v.transcript.lines[1].text, '介護の人材の件で お電話しました');
  assert.equal(v.transcript.lines[2].text.length, 300);
  assert.equal(v.transcript.callUid, 'K-1');

  // 別の通話になったら、前の文字は消える
  await ag.post('/api/agent/live/transcript', { callUid: 'K-2', lines: [{ t: 1, text: 'もしもし' }] });
  v = await con.get(`/api/live/coach/${agent.id}`);
  assert.deepEqual(v.transcript.lines.map((l) => l.text), ['もしもし']);

  // エンジンには残さない（データベースに文字起こしの行は無い）・30分たつと消える
  const dbHit = await E.ctx.db.one("select count(*)::int as n from audit where detail::text like '%もしもし%'");
  assert.equal(dbHit.n, 0);
  E.ctx.coach.sweep(Date.now() + 31 * 60000);
  v = await con.get(`/api/live/coach/${agent.id}`);
  assert.equal(v.transcript, null);
});

test('ささやく：SV の文字がアプリに届き、「了解」が SV に返る。監査ログに残る', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const { con, agent, ag } = await fullSetup(E.base);
  const live = await liveStream(E.base, con.cookie);
  t.after(() => live.conn.close());

  // アプリが開いていない：届かない（0）
  const r0 = await con.post(`/api/live/coach/${agent.id}/whisper`, { text: '日程は2択で' });
  assert.equal(r0.whisper.delivered, 0);

  // アプリを開く → 届く
  await ag.listen();
  t.after(() => ag.close());
  assert.equal((await con.get(`/api/live/coach/${agent.id}`)).appOpen, true);
  const r1 = await con.post(`/api/live/coach/${agent.id}/whisper`, { text: '  決裁者を確認して  ' });
  assert.equal(r1.whisper.delivered, 1);
  assert.equal(r1.whisper.text, '決裁者を確認して');
  assert.equal(r1.whisper.from, '市川');
  const got = await ag.waitFor('whisper', (d) => d.id === r1.whisper.id);
  assert.equal(got.text, '決裁者を確認して');
  assert.equal(got.from, '市川');
  assert.ok(!('fromId' in got), 'アプリには、SV の番号を送らない');

  // 了解 → SV の画面に既読
  assert.deepEqual(await ag.post('/api/agent/whisper/ack', { id: r1.whisper.id }), { ok: true });
  await until(() => live.events.some((e) => e.ev === 'whisperAck' && e.data.id === r1.whisper.id));
  const v = await con.get(`/api/live/coach/${agent.id}`);
  assert.equal(v.whispers.length, 2);
  assert.ok(v.whispers[1].ackAt);
  assert.equal(v.whispers[0].ackAt, null);
  // 知らない id の了解は、何もしない
  assert.deepEqual(await ag.post('/api/agent/whisper/ack', { id: 'nope' }), { ok: false });

  // 監査ログ
  const rows = await E.ctx.db.many("select action, target, detail from audit where action = 'live.whisper' order by id");
  assert.equal(rows.length, 2);
  assert.equal(rows[1].target, `agent:${agent.id}`);
  const det = typeof rows[1].detail === 'string' ? JSON.parse(rows[1].detail) : rows[1].detail;
  assert.equal(det.text, '決裁者を確認して');
  assert.equal(det.delivered, 1);

  // 空の文字・長すぎる文字
  await assert.rejects(con.post(`/api/live/coach/${agent.id}/whisper`, { text: '   ' }), (e) => e.status === 400);
  const long = await con.post(`/api/live/coach/${agent.id}/whisper`, { text: 'い'.repeat(300) });
  assert.equal(long.whisper.text.length, 140);
});

test('聞く・ささやくの守り：閲覧のみの人には流さない・アプリのトークンが要る・ほかのサイトからは呼べない・多すぎは止める', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const { con, agent, ag } = await fullSetup(E.base);

  // 閲覧のみ（viewer）：聞けない・ささやけない・ライブの通り道に文字起こしが流れない
  await con.post('/api/users', { email: 'viewer@example.com', name: '閲覧', role: 'viewer', password: 'Viewer-pass-1234' });
  const vw = new ConsoleClient(E.base);
  await vw.post('/api/auth/login', { email: 'viewer@example.com', password: 'Viewer-pass-1234' });
  await assert.rejects(vw.get(`/api/live/coach/${agent.id}`), (e) => e.status === 403);
  await assert.rejects(vw.post(`/api/live/coach/${agent.id}/whisper`, { text: 'x' }), (e) => e.status === 403);
  const vLive = await liveStream(E.base, vw.cookie);
  const oLive = await liveStream(E.base, con.cookie);
  t.after(() => { vLive.conn.close(); oLive.conn.close(); });
  await ag.post('/api/agent/live/transcript', { reset: true, lines: [{ t: 1, text: '個人の名前を含む会話' }] });
  await until(() => oLive.events.some((e) => e.ev === 'tx'));
  await sleep(150);
  assert.equal(vLive.events.filter((e) => e.ev === 'tx').length, 0);

  // SV（supervisor）は聞ける
  await con.post('/api/users', { email: 'sv@example.com', name: 'SV', role: 'supervisor', password: 'Super-pass-1234' });
  const sv = new ConsoleClient(E.base);
  await sv.post('/api/auth/login', { email: 'sv@example.com', password: 'Super-pass-1234' });
  assert.equal((await sv.get(`/api/live/coach/${agent.id}`)).transcript.lines.length, 1);

  // アプリのトークンが無い・違う
  for (const auth of [undefined, 'Bearer ag_wrong']) {
    const res = await fetch(`${E.base}/api/agent/live/transcript`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : {}) }, body: JSON.stringify({ lines: [{ t: 1, text: 'x' }] }) });
    assert.equal(res.status, 401);
  }
  // 管理画面の書きかえは、この画面からだけ（X-KM-Client が無いと断る）
  const res2 = await fetch(`${E.base}/api/live/coach/${agent.id}/whisper`, { method: 'POST', headers: { Cookie: con.cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'x' }) });
  assert.equal(res2.status, 403);
  // アプリ（GitHub Pages）から呼べる（CORS）
  const pre = await fetch(`${E.base}/api/agent/live/transcript`, { method: 'OPTIONS', headers: { Origin: 'https://sukima-group.github.io', 'Access-Control-Request-Method': 'POST' } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), 'https://sukima-group.github.io');

  // 多すぎ：ささやきは1人1分30回まで
  let limited = false;
  for (let i = 0; i < 32; i++) {
    try { await con.post(`/api/live/coach/${agent.id}/whisper`, { text: `メモ${i}` }); } catch (e) { if (e.status === 429) { limited = true; break; } throw e; }
  }
  assert.ok(limited);
  // いないアポインター
  await assert.rejects(sv.get('/api/live/coach/99999'), (e) => e.status === 404);
});

test('キーワードの知らせ：文字起こしに「責任者」などが出たら、SV にだけ知らせる（同じ言葉は1分に1回・言葉は変えられる）', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const { con, agent, ag } = await fullSetup(E.base);
  const live = await liveStream(E.base, con.cookie);
  t.after(() => live.conn.close());
  const alerts = () => live.events.filter((e) => e.ev === 'txAlert').map((e) => e.data);

  // 全角・空白のちがいも、そろえて見る（「責任者」「消費者 センター」）
  await ag.post('/api/agent/live/transcript', { reset: true, lines: [{ t: 40, text: 'ちょっと責任者を出してもらえます？' }, { t: 52, text: '消費者 センターに言いますよ' }, { t: 60, text: 'お忙しいところすみません' }] });
  await until(() => alerts().length === 2);
  assert.deepEqual(alerts().map((a) => [a.word, a.t, a.agentName]), [['責任者', 40, '山田花子'], ['消費者センター', 52, '山田花子']]);
  assert.equal(alerts()[0].text, 'ちょっと責任者を出してもらえます？');
  // 同じ人・同じ言葉は1分に1回
  await ag.post('/api/agent/live/transcript', { lines: [{ t: 70, text: 'だから責任者だって' }] });
  await sleep(200);
  assert.equal(alerts().length, 2);
  // あとから開いた SV の画面にも出る（最近の知らせ）
  const r = await con.get('/api/live/coach-alerts');
  assert.deepEqual(r.alerts.map((a) => a.word), ['消費者センター', '責任者']);

  // 閲覧のみの人には流さない・読めない
  await con.post('/api/users', { email: 'viewer2@example.com', name: '閲覧', role: 'viewer', password: 'Viewer-pass-1234' });
  const vw = new ConsoleClient(E.base);
  await vw.post('/api/auth/login', { email: 'viewer2@example.com', password: 'Viewer-pass-1234' });
  await assert.rejects(vw.get('/api/live/coach-alerts'), (e) => e.status === 403);

  // 言葉を変える（空白を整え、重ねない）→ すぐ効く。多すぎ・長すぎは断る
  await con.put('/api/settings/coach', { alertWords: [' 解約 ', '解約', '返金'] });
  assert.deepEqual((await E.ctx.settings.get('coach')).alertWords, ['解約', '返金']);
  E.ctx.coach.words.at = 0;
  await ag.post('/api/agent/live/transcript', { lines: [{ t: 90, text: '前の会社、解約したいんだけど' }, { t: 95, text: '責任者は' }] });
  await until(() => alerts().some((a) => a.word === '解約'));
  assert.ok(!alerts().some((a) => a.t === 95), '外した言葉では知らせない');
  await assert.rejects(con.put('/api/settings/coach', { alertWords: ['あ'.repeat(21)] }), (e) => e.status === 400);
  await assert.rejects(con.put('/api/settings/coach', { alertWords: Array.from({ length: 41 }, (_, i) => `w${i}`) }), (e) => e.status === 400);
  await assert.rejects(con.put('/api/settings/coach', { alertWords: '責任者' }), (e) => e.status === 400);
});

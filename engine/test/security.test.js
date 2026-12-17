// 守り：初回設定・ログイン・二段階認証・権限・CSRF・CORS・回数制限
import test from 'node:test';
import assert from 'node:assert/strict';
import { startEngine, ConsoleClient, fullSetup } from './helpers.js';
import { totpAt } from '../src/util.js';

test('初回設定はコードが要り、2回はできない。弱いパスワードは断る', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const c = new ConsoleClient(E.base);
  assert.equal((await c.get('/api/setup/status')).needed, true);
  await assert.rejects(c.post('/api/setup', { code: 'WRONG', email: 'a@b.co', name: 'x', password: 'Abcdefg12345' }), (e) => e.code === 'bad_code');
  await assert.rejects(c.post('/api/setup', { code: 'SETUP-TEST', email: 'a@b.co', name: 'x', password: 'short1' }), (e) => e.code === 'weak_password');
  await c.setupOwner();
  assert.equal((await c.get('/api/setup/status')).needed, false);
  await assert.rejects(new ConsoleClient(E.base).post('/api/setup', { code: 'SETUP-TEST', email: 'z@b.co', name: 'z', password: 'Abcdefg12345' }), (e) => e.code === 'already_setup');
});

test('ログイン・ログアウト・二段階認証（TOTP）', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const c = new ConsoleClient(E.base);
  await c.setupOwner();
  const b = await c.post('/api/auth/totp/begin');
  assert.match(b.uri, /^otpauth:\/\/totp\//);
  assert.match(b.qr, /<svg/);
  await assert.rejects(c.post('/api/auth/totp/confirm', { code: '000000' }), (e) => e.code === 'bad_totp');
  await c.post('/api/auth/totp/confirm', { code: totpAt(b.secret) });
  await c.post('/api/auth/logout');
  await assert.rejects(c.get('/api/auth/me'), (e) => e.status === 401);
  const c2 = new ConsoleClient(E.base);
  await assert.rejects(c2.post('/api/auth/login', { email: 'owner@example.com', password: 'Owner-pass-1234' }), (e) => e.code === 'totp_required');
  await assert.rejects(c2.post('/api/auth/login', { email: 'owner@example.com', password: 'Owner-pass-1234', totp: '123456' }), (e) => e.code === 'bad_totp');
  const ok = await c2.post('/api/auth/login', { email: 'owner@example.com', password: 'Owner-pass-1234', totp: totpAt(b.secret) });
  assert.equal(ok.user.totp, true);
  await assert.rejects(new ConsoleClient(E.base).post('/api/auth/login', { email: 'owner@example.com', password: 'nope-nope-123' }), (e) => e.code === 'bad_login');
});

test('役割：閲覧者は録音・設定・端末の操作ができない', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const { con, dev } = await fullSetup(E.base);
  await con.post('/api/users', { email: 'viewer@example.com', name: '閲覧', role: 'viewer', password: 'Viewer-pass-123' });
  const v = new ConsoleClient(E.base);
  await v.post('/api/auth/login', { email: 'viewer@example.com', password: 'Viewer-pass-123' });
  assert.ok((await v.get('/api/live/snapshot')).agents);
  await assert.rejects(v.put('/api/settings/pacing', { maxPerHour: 1 }), (e) => e.status === 403);
  await assert.rejects(v.del(`/api/devices/${dev.deviceId}`), (e) => e.status === 403);
  await assert.rejects(v.get('/api/users'), (e) => e.status === 403);
  await assert.rejects(v.get('/api/audit'), (e) => e.status === 403);
  dev.close();
});

test('CSRF：管理画面の書きかえは、合図のヘッダーと同じ Origin のときだけ', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const c = new ConsoleClient(E.base);
  await c.setupOwner();
  const noHeader = await fetch(`${E.base}/api/agents`, { method: 'POST', headers: { Cookie: c.cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'x' }) });
  assert.equal(noHeader.status, 403);
  const evil = await fetch(`${E.base}/api/agents`, { method: 'POST', headers: { Cookie: c.cookie, 'Content-Type': 'application/json', 'X-KM-Client': 'console', Origin: 'https://evil.example.com' }, body: JSON.stringify({ name: 'x' }) });
  assert.equal(evil.status, 403);
});

test('CORS：アポインターの API は、決めたサイト（GitHub Pages）からだけ', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const ok = await fetch(`${E.base}/api/agent/me`, { method: 'OPTIONS', headers: { Origin: 'https://sukima-group.github.io', 'Access-Control-Request-Method': 'GET' } });
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://sukima-group.github.io');
  const ng = await fetch(`${E.base}/api/agent/me`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example.com', 'Access-Control-Request-Method': 'GET' } });
  assert.equal(ng.headers.get('access-control-allow-origin'), null);
  const noTok = await fetch(`${E.base}/api/agent/me`);
  assert.equal(noTok.status, 401);
  // 管理画面の API には CORS を付けない
  const con = await fetch(`${E.base}/api/live/snapshot`, { headers: { Origin: 'https://sukima-group.github.io' } });
  assert.equal(con.headers.get('access-control-allow-origin'), null);
});

test('ログインの失敗が続くと、しばらく受け付けない', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const c = new ConsoleClient(E.base);
  await c.setupOwner();
  let last;
  for (let i = 0; i < 12; i++) {
    try { await new ConsoleClient(E.base).post('/api/auth/login', { email: 'owner@example.com', password: `wrong-pass-${i}` }); } catch (e) { last = e; }
  }
  assert.equal(last.status, 429);
});

test('セキュリティのヘッダー（管理画面の CSP・フレーム禁止）', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const r = await fetch(`${E.base}/`);
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});

test('発信アプリの署名の鍵：所有者だけが作れ、Java（Android のビルド）で読める PKCS#12・エンジンには残さない', async (t) => {
  const E = await startEngine();
  t.after(() => E.stop());
  const con = new ConsoleClient(E.base);
  await con.setupOwner();
  await con.post('/api/users', { email: 'admin2@example.com', name: '管理', role: 'admin', password: 'Admin-pass-1234' });
  const adm = new ConsoleClient(E.base);
  await adm.post('/api/auth/login', { email: 'admin2@example.com', password: 'Admin-pass-1234' });
  await assert.rejects(adm.post('/api/releases/signing-key', {}), (e) => e.status === 403);
  const k = await con.post('/api/releases/signing-key', {});
  assert.equal(k.alias, 'kmdialer');
  assert.ok(k.password.length >= 20);
  assert.match(k.sha256, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  const forge = (await import('node-forge')).default;
  const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(Buffer.from(k.keystoreB64, 'base64').toString('binary')), k.password);
  const bags = p12.getBags({ friendlyName: 'kmdialer' }).friendlyName;
  assert.ok(bags.some((b) => b.key || b.type === forge.pki.oids.pkcs8ShroudedKeyBag), '鍵がある');
  assert.ok(bags.some((b) => b.cert), '証明書がある');
  // 監査ログには、指紋だけ（鍵・パスワードは残さない）
  const au = await con.get('/api/audit');
  const row = au.rows.find((r) => r.action === 'release.signing_key');
  assert.ok(row);
  assert.ok(!JSON.stringify(row).includes(k.password));
  assert.ok(!JSON.stringify(row).includes(k.keystoreB64.slice(0, 40)));
});

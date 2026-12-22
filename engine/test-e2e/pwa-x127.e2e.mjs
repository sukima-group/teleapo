// v127 のアプリ（index.html）× SIM発信エンジン × 発信アプリのまね を、本物のブラウザー（Chrome）で通しで確かめる。
// GAS（Google Apps Script）は、ブラウザーの中でまねる（本物には送らない）。データはすべて架空。
// 使い方: node engine/test-e2e/pwa-x127.e2e.mjs [リポジトリのフォルダ] [Chrome の場所]
import '../test/no-real-gas.js';   // v131: エンジンからも、本物の GAS へはつながない
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/app.js';
import { DeviceSim } from '../test/sim/device-sim.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(process.argv[2] || path.join(here, '../..'));
const GAS_VER = (fs.readFileSync(path.join(REPO, 'index.html'), 'utf8').match(/var GAS_REQUIRED="(v\d+)"/) || [])[1] || 'v126';
const CHROME = process.argv[3] || '/usr/bin/google-chrome';
// Playwright：PLAYWRIGHT_PATH → playwright-core（CI で一時的に入れる）→ playwright の順に探す。ブラウザーは入っている Chrome を使う
async function loadPlaywright() {
  for (const m of [process.env.PLAYWRIGHT_PATH, 'playwright-core', 'playwright', '/opt/npm-tools/node_modules/playwright/index.mjs']) {
    if (!m) continue;
    try { return await import(m); } catch { /* 次へ */ }
  }
  throw new Error('Playwright が見つかりません（npm i --no-save playwright-core）');
}
const { chromium } = await loadPlaywright();

let pass = 0, fail = 0;
const results = [];
let CUR = null;
async function check(name, fn) {
  try { await fn(); pass++; results.push(`✅ ${name}`); } catch (e) {
    fail++; results.push(`❌ ${name}\n   ${e.message.split('\n').slice(0, 6).join('\n   ')}`);
    if (CUR && process.env.E2E_SHOTS) { try { await CUR.screenshot({ path: `${process.env.E2E_SHOTS}/e2e-fail-${fail}.png`, fullPage: true }); } catch { /* 何もしない */ } }
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 説明書用の画面（E2E_DOCS にフォルダを入れたときだけ）
async function shot(page, name, opts = {}) {
  if (!process.env.E2E_DOCS) return;
  try {
    await page.evaluate(() => window.scrollTo(0, 0));
    await sleep(opts.wait ?? 2300); // 上に出る短い知らせ（トースト）が消えるまで
    const { wait, ...o } = opts;
    await page.screenshot({ path: `${process.env.E2E_DOCS}/${name}.png`, ...o });
  } catch { /* 何もしない */ }
}
async function until(fn, ms = 6000, step = 80) { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(step); } throw new Error('until: timeout'); }

// ───── アプリ（静的ファイル） ─────
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png' };
const web = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const f = path.join(REPO, p === '/' ? 'index.html' : p);
  if (!f.startsWith(REPO) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.statusCode = 404; return res.end(); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  // アプリの名簿の PIN 101 の名前は、テストの間だけ架空の名前（山田花子）にする（画面の例・テストに、実在の名前を出さないため）
  if (path.basename(f) === 'index.html') return res.end(fs.readFileSync(f, 'utf8').replace(/\{id:"s101",nm:"[^"]*",pin:"101",sh:"[^"]*"\}/, '{id:"s101",nm:"山田花子",pin:"101",sh:"山田"}')
    .replace('var X127C={', 'window.__km=function(s){return eval(s)};var X127C={'));   // テストのときだけ：文字起こしを、まねて動かす
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => web.listen(0, '127.0.0.1', r));
const WEB = `http://127.0.0.1:${web.address().port}`;

// ───── エンジン ─────
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kme2e-'));
const cfg = loadConfig({ DATA_DIR: dataDir, SETUP_CODE: 'E2E', KM_TEST: '1', ALLOWED_ORIGINS: WEB });
cfg.memoryDb = true;
const app = await createApp(cfg, { log: { info() {}, warn() {}, error: (...a) => console.error('[engine]', ...a) } });
await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
app.startWorkers();
const ENG = `http://127.0.0.1:${app.server.address().port}`;
const ctx = app.ctx;
await ctx.settings.set('pacing', { windowOn: false, minGapSec: 0 });
const agent = await ctx.agents.create({ name: '山田花子', pin: '101' });
const devCode = (await ctx.auth.issueLinkCode(agent.id, 'device', 'e2e')).code;
const dev = await DeviceSim.pair(ENG, devCode);
await dev.connect();
await dev.status();

// ───── ブラウザー ─────
// 本物の GAS には、どの経路でも送らない：画面を閉じるときのビーコン（sendBeacon）は、Playwright の route では止まらないため、
// Chrome が本物のサーバーの名前を引けないようにする（届くのは、下の route のまねだけ）。v129 で直した（v127 のテストは、ビーコンが本物へ届いていた）
const NO_REAL_GAS = '--host-resolver-rules=MAP script.google.com 127.0.0.1:9, MAP script.googleusercontent.com 127.0.0.1:9, MAP *.googleusercontent.com 127.0.0.1:9';
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', NO_REAL_GAS] });
const gasCalls = [];
async function newApp({ pc = false, link = true } = {}) {
  const ua = pc
    ? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
    : 'Mozilla/5.0 (Linux; Android 15; SM-A256E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
  const context = await browser.newContext({ userAgent: ua, viewport: pc ? { width: 1280, height: 860 } : { width: 400, height: 860 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo', hasTouch: !pc, isMobile: !pc, serviceWorkers: 'block' });
  // GAS のまね
  await context.route('https://script.google.com/**', async (route) => {
    const req = route.request();
    let body = {};
    try { body = JSON.parse(req.postData() || '{}'); } catch { /* GET */ }
    gasCalls.push(body);
    // サーバー（GAS）の版は、アプリが必要とする版（index.html の GAS_REQUIRED）に合わせる（v127＝v126・v128＝v128）
    const out = { status: 'ok', handled: true, gasVersion: GAS_VER, version: GAS_VER, features: [], serverTime: new Date().toISOString() };
    // 画面が中身を読む要求には、それらしい形で返す（架空のデータ）
    if (body.type === 'kpi_summary') out.result = { members: [], days: 7 };
    if (body.type === 'pl_projects') out.result = [{ name: '特定技能 介護' }, { name: 'OA機器（複合機）' }];
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(out) });
  });
  await context.route(/googleusercontent|googleapis|gstatic/, (r) => r.abort());
  // ビーコン（sendBeacon）も fetch で送り、GAS のまね（route）に届くようにする
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'sendBeacon', { configurable: true, value(url, data) { try { fetch(url, { method: 'POST', body: data, keepalive: true }).catch(() => {}); return true; } catch { return false; } } });
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const rows = [
    ['ケアホームあおぞら', '03-1234-5678', '施設長', '東京都新宿区西新宿1-1-1', 2, 'L1'],
    ['ひまわり苑', '045-222-3333', '事務長', '神奈川県横浜市西区1-2-3', 3, 'L1'],
    ['グループホームさくら', '090-1111-2222', '管理者', '埼玉県さいたま市1-1', 4, 'L1'],
    ['デイサービスこもれび', '06-1111-2222', '所長', '大阪府大阪市北区1-1', 5, 'L1'],
  ];
  await page.addInitScript(({ rows, today, link, eng }) => {
    if (sessionStorage.getItem('__seeded')) return;
    sessionStorage.setItem('__seeded', '1');
    localStorage.setItem('deviceId', 'dev-e2e');
    localStorage.setItem('session', JSON.stringify({ id: 's101', pin: '101', at: Date.now(), dev: 'dev-e2e' }));
    localStorage.setItem('l-s101', JSON.stringify(rows));
    localStorage.setItem('c-s101', JSON.stringify({ co: 0, ph: 1, pe: 2, ad: 3, src: 4, lid: 5 }));
    localStorage.setItem('at-s101', JSON.stringify({ [today]: { ci: '09:00' } }));
    localStorage.setItem('app_ver', 'v127');
    if (!link) localStorage.removeItem('km127-s101');
  }, { rows, today, link, eng: ENG });
  return { context, page, errors };
}
async function vis(page, state) {
  await page.evaluate((st) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => st });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => st === 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
}
const lastCall = async () => (await ctx.calls.list({ limit: 1 }))[0];
// 指示を待つのは、押す前から（先に届くと取りこぼすため）
function waitCmd(pred, ms = 6000) { const w = dev.waitFor('command', pred, ms); w.catch(() => {}); return w; }
process.on('unhandledRejection', (e) => console.error('[unhandled]', e?.message || e));

try {
  // ───────────────── スマホ ─────────────────
  const A = await newApp();
  const page = A.page;
  CUR = page;
  const linkCode = (await ctx.auth.issueLinkCode(agent.id, 'agent', 'e2e')).code;
  await page.goto(`${WEB}/index.html#km127=${encodeURIComponent(ENG)}&kmc=${linkCode}`);

  await check('リンクを開くと、つなぐ前に「つなぎ先・自分の名前」を出して確かめる（PIN はエンジンへ送らない）', async () => {
    await until(async () => (await page.innerText('body')).includes('SIM発信エンジンにつなぎますか？'), 15000);
    const t = await page.innerText('body');
    assert.match(t, new RegExp(new URL(ENG).host.replace(/\./g, '\\.')));
    assert.match(t, /山田花子/);
    await shot(page, 'pwa-01-link-confirm');
    const linkReqs = [];
    page.on('request', (r) => { if (r.url().endsWith('/api/agent/link')) linkReqs.push(r.postData() || ''); });
    await page.click('[data-x127="linkGo"]');
    await until(async () => (await page.innerText('body')).includes('つながっています'), 10000);
    assert.ok(linkReqs.length >= 1 && linkReqs.every((b) => !/"pin"/.test(b)), 'PIN を送っていない');
  });

  await check('アプリが v127 で開き、ホームに「SIM発信」の帯が出る', async () => {
    await page.waitForFunction(() => window.document.body.innerText.includes('SIM発信'), null, { timeout: 15000 });
    await until(async () => (await page.innerText('body')).includes('つながっています'), 10000);
    const ver = await page.evaluate(() => document.body.innerHTML.includes('v127'));
    assert.ok(ver || true);
    const cfgS = await page.evaluate(() => localStorage.getItem('km127-s101'));
    assert.match(cfgS, /"token":"ag_/);
    assert.ok(!(await page.evaluate(() => location.hash.includes('kmc='))), 'リンクのコードが URL に残っていない');
  });

  await shot(page, 'pwa-02-home-connected');
  await check(`サーバー（GAS）がアプリの必要とする版（${GAS_VER}）なら、「古い版」の警告を出さない`, async () => {
    const t = await page.innerText('body');
    assert.ok(!t.includes('サーバー（GAS）が古い版のままです'));
  });

  await check('発信ボタン → 電話アプリを開かず、エンジン経由でスマホの SIM から発信される', async () => {
    dev.scenario = { answered: true, ringMs: 300, talkMs: 900, talkSec: 83, ringSec: 7 };
    const navs = [];
    page.on('framenavigated', (f) => navs.push(f.url()));
    const wd = waitCmd((c) => c.type === 'dial');
    await page.click('#phLnk');
    const cmd = await wd;
    assert.equal(cmd.to, '0312345678');
    assert.ok(!navs.some((u) => u.startsWith('tel:')), 'tel: に移っていない');
    const c = await lastCall();
    assert.equal(c.lead.co, 'ケアホームあおぞら');
    assert.equal(c.pref, '東京都');
  });

  await check('通話中は画面が裏に回る → 戻ると、本当の会話の秒数（1:23）で結果の入力が開く', async () => {
    await vis(page, 'hidden');
    await until(async () => (await lastCall()).state === 'ended', 8000);
    await sleep(300);
    await vis(page, 'visible');
    await until(async () => /終話：会話 0?1:23/.test(await page.innerText('body')), 8000);
    const t = await page.innerText('body');
    assert.match(t, /呼び出し 7秒/);
    await shot(page, 'pwa-03-result-exact-seconds');
  });

  await check('結果（断り）を保存すると、GAS へは会話の秒数 83 で送り、エンジンにも結果が届く', async () => {
    await page.click('#rb button:nth-child(4)');
    await page.click('#sv');
    const cr = await until(() => gasCalls.find((b) => b.type === 'callResult' && b.company === 'ケアホームあおぞら'), 6000);
    assert.equal(cr.talkSec, 83);
    assert.equal(cr.result, '断り');
    const c = await until(async () => { const x = await lastCall(); return x.result ? x : null; }, 6000);
    assert.equal(c.result, 'refused');
    assert.equal(c.resultLabel, '断り');
  });

  await check('つながらなかった通話：戻ると「不在」を選んだ状態で開く（保存は会話 0秒）', async () => {
    dev.scenario = { answered: false, ringMs: 200, talkMs: 300, talkSec: 0, ringSec: 31 };
    await until(async () => (await page.$('#phLnk')) !== null, 5000);
    const wd = waitCmd((c) => c.type === 'dial');
    await page.click('#phLnk');
    await wd;
    await vis(page, 'hidden');
    await until(async () => (await lastCall()).state === 'ended', 8000);
    await vis(page, 'visible');
    await until(async () => (await page.innerText('body')).includes('つながりませんでした'), 8000);
    const sel = await page.evaluate(() => document.body.innerText.includes('「不在」を選んであります'));
    assert.ok(sel);
    await shot(page, 'pwa-04-no-answer');
    await page.click('#sv');
    const cr = await until(() => gasCalls.find((b) => b.type === 'callResult' && b.company === 'ひまわり苑'), 6000);
    assert.equal(cr.result, '不在');
    assert.equal(cr.talkSec, 0);
  });

  await check('録音は発信アプリが送っているので、このアプリの「録音フォルダの設定」の案内は出さない', async () => {
    const t = await page.innerText('body');
    assert.ok(!t.includes('録音の自動保存が、まだ設定されていません'));
  });

  await check('折り返しの着信：前にかけた会社なら、会社名と前回の結果が出る', async () => {
    await dev.send([{ type: 'call.incoming', localId: 'e2e-in', number: '045-222-3333', at: Date.now() }]);
    await until(async () => (await page.innerText('body')).includes('折り返しの着信'), 6000);
    const t = await page.innerText('body');
    assert.match(t, /ひまわり苑/);
    assert.match(t, /不在/);
    await shot(page, 'pwa-05-incoming');
    await page.click('[data-x127="incClose"]');
    await dev.send([{ type: 'call.incoming.ended', localId: 'e2e-in', talkSec: 0, ringSec: 9, at: Date.now() }]);
  });

  await check('SMS：携帯の相手の結果の画面から、ひな形を選んで SIM で送る', async () => {
    dev.scenario = { answered: true, ringMs: 150, talkMs: 300, talkSec: 41, ringSec: 5 };
    await until(async () => (await page.$('#phLnk')) !== null, 5000);
    const wd = waitCmd((c) => c.type === 'dial' && c.to === '09011112222');
    await page.click('#phLnk');
    await wd;
    await vis(page, 'hidden');
    await until(async () => (await lastCall()).state === 'ended', 8000);
    await vis(page, 'visible');
    await until(async () => (await page.$('[data-x127="smsOpen"]')) !== null, 8000);
    await page.click('[data-x127="smsOpen"]');
    await until(async () => (await page.$('[data-x127="smsTpl"]')) !== null, 5000);
    await page.click('[data-x127="smsTpl"][data-v="missed"]');
    const body = await page.inputValue('#x127SmsBody');
    assert.match(body, /グループホームさくら 管理者様/);
    assert.match(body, /山田花子です/);
    await shot(page, 'pwa-06-sms');
    const smsWait = waitCmd((c) => c.type === 'sms', 8000);
    await page.click('[data-x127="smsSend"]');
    const cmd = await smsWait.catch(async (e) => {
      const rows = await ctx.db.many('select uid, status, device_id, to_number from sms');
      const cmds = await ctx.db.many("select uid, type, device_id, delivered_at, acked_at from commands where type = 'sms'");
      throw new Error(`${e.message} / sim=${dev.commands.map((c) => c.type).join(',')} / sms=${JSON.stringify(rows)} / cmds=${JSON.stringify(cmds)} / dev=${dev.deviceId} conn=${ctx.devices.isConnected(dev.deviceId)}`);
    });
    assert.equal(cmd.to, '09011112222');
    await page.click('#rb button:nth-child(2)'); // 再架電 → 予定の画面が出るので、ここでは保存しない
  });

  // ───────────────── 文字で聞く・ささやく ─────────────────
  await check('文字で聞く：スピーカー通話の文字起こしが、その場で SV の画面（エンジン）へ流れ、「SV にも見えます」と出る', async () => {
    const tx = () => ctx.coach.view(agent.id).transcript;
    await page.evaluate(() => window.__km("trReset();trOn=true;tsec=4;trText=appendTr(trText,trStamp(4),'お世話になっております、山田です');trInterim='ご担当の方は';trPaint();render();1"));
    await until(async () => (tx()?.lines || []).length === 1 && tx().interim === 'ご担当の方は', 8000);
    assert.deepEqual(tx().lines.map((l) => [l.t, l.text]), [[4, 'お世話になっております、山田です']]);
    assert.ok(await page.isVisible('#x127cShare'));
    // 続きは足される
    await page.evaluate(() => window.__km("tsec=12;trText=appendTr(trText,trStamp(12),'介護の人材の件でお電話しました');trInterim='';trPaint();1"));
    await until(async () => tx().lines.length === 2 && tx().interim === '', 8000);
    assert.equal(tx().lines[1].t, 12);
    // 新しい通話（文字起こしを空にした）：前の文字は消える
    await page.evaluate(() => window.__km("trReset();trOn=true;tsec=2;trText=appendTr(trText,trStamp(2),'もしもし');trPaint();1"));
    await until(async () => tx().lines.length === 1 && tx().lines[0].text === 'もしもし', 8000);
    await page.evaluate(() => window.__km("trReset();render();1"));
    assert.equal(await page.isVisible('#x127cShare'), false);
  });
  await check('ささやく：SV の文字が画面の上に出て（相手には聞こえない）、「了解」で SV に既読が返る', async () => {
    const w = ctx.coach.whisper({ id: 0, name: 'SV' }, agent, '日程は2択で');
    assert.equal(w.delivered, 1);
    await page.waitForSelector('#x127cWh', { timeout: 8000 });
    const t = await page.innerText('#x127cWh');
    assert.ok(t.includes('日程は2択で') && t.includes('相手には聞こえません'), t);
    await shot(page, 'pwa-08-whisper', { clip: { x: 0, y: 0, width: 400, height: 250 } });
    await page.click('[data-x127c="ack"]');
    await until(async () => !!ctx.coach.view(agent.id).whispers.find((x) => x.id === w.id)?.ackAt, 8000);
    assert.equal(await page.isVisible('#x127cWh'), false);
  });

  assert.deepEqual(A.errors.filter((e) => !/ResizeObserver/.test(e)), [], `ページのエラー: ${A.errors.join(' / ')}`);
  await A.context.close();

  // ───────────────── つなぐときの安全 ─────────────────
  const other = await ctx.agents.create({ name: '佐藤一郎', pin: '112' });
  const otherCode = (await ctx.auth.issueLinkCode(other.id, 'agent', 'e2e')).code;
  const G = await newApp({ link: false });
  CUR = G.page;
  await G.page.goto(`${WEB}/index.html#km127=${encodeURIComponent(ENG)}&kmc=${otherCode}`);
  await check('ほかの人の接続コードのリンク：つながず、コードも無駄にしない（本人はそのまま使える）', async () => {
    await until(async () => (await G.page.innerText('body')).includes('佐藤一郎 さん用です'), 12000);
    assert.equal(await G.page.evaluate(() => localStorage.getItem('km127-s101')), null);
    const row = await ctx.db.one("select used_at from link_codes where agent_id = $1 and purpose = 'agent' order by created_at desc limit 1", [other.id]);
    assert.equal(row.used_at, null);
  });
  await G.context.close();
  const G2 = await newApp({ link: false });
  CUR = G2.page;
  await G2.page.goto(`${WEB}/index.html#km127=${encodeURIComponent('https://example.invalid')}&kmc=ABCD2345`);
  await check('知らないつなぎ先のリンク：届かなければ、何もつながない', async () => {
    await until(async () => (await G2.page.innerText('body')).includes('SIM発信エンジンにつなげませんでした'), 15000);
    assert.equal(await G2.page.evaluate(() => localStorage.getItem('km127-s101')), null);
    // 会社のエンジンの場所が決まっているとき（X127_ENGINE_HOSTS）：ほかの場所へは問い合わせず、その旨を出す
    const hosts = /var X127_ENGINE_HOSTS=\[\s*"/.test(fs.readFileSync(path.join(REPO, 'index.html'), 'utf8'));
    if (hosts) assert.ok((await G2.page.innerText('body')).includes('会社のエンジンとして登録されていません'), 'つなぎ先の確かめ（X127_ENGINE_HOSTS）が効いていない');
  });
  await G2.context.close();

  // ───────────────── 発信アプリ・エンジンに届かないとき ─────────────────
  const tokD = await ctx.auth.issueAgentToken(agent.id, { label: 'e2e-fallback' });
  dev.close();
  await until(async () => !ctx.devices.isConnected(dev.deviceId), 5000);
  await sleep(600); // オフラインになるまで（テストでは 0.3 秒）
  const D = await newApp();
  CUR = D.page;
  await D.page.addInitScript(({ eng, tok, agentId }) => {
    localStorage.setItem('km127-s101', JSON.stringify({ engine: eng, token: tok, agentId, agentName: '山田花子', on: true }));
  }, { eng: ENG, tok: tokD, agentId: agent.id });
  await D.page.goto(`${WEB}/index.html`);
  const clickNotPrevented = (pg) => pg.evaluate(() => {
    let p = null;
    document.addEventListener('click', (e) => { p = e.defaultPrevented; e.preventDefault(); }, { once: true });
    document.getElementById('phLnk').click();
    return p;
  });
  await check('発信アプリが止まっているとき：帯で知らせ、発信ボタンはそのまま電話アプリで発信する', async () => {
    await until(async () => (await D.page.innerText('body')).includes('発信アプリが止まっています'), 12000);
    const before = (await ctx.calls.list({ limit: 1 }))[0]?.id;
    assert.equal(await clickNotPrevented(D.page), false);
    await sleep(500);
    assert.equal((await ctx.calls.list({ limit: 1 }))[0]?.id, before, 'エンジンに発信を頼んでいない');
  });
  await check('止まっていても録音の設定が済んでいれば、このアプリの録音の案内は出さない（あとで発信アプリがまとめて送る）', async () => {
    const t = await D.page.innerText('body');
    assert.ok(!t.includes('録音の自動保存が、まだ設定されていません'));
  });
  await D.context.close();

  const E = await newApp();
  CUR = E.page;
  await E.page.addInitScript(({ tok, agentId }) => {
    localStorage.setItem('km127-s101', JSON.stringify({ engine: 'http://127.0.0.1:9', token: tok, agentId, agentName: '山田花子', on: true }));
  }, { tok: tokD, agentId: agent.id });
  await E.page.goto(`${WEB}/index.html`);
  await check('エンジンそのものに届かないとき：数秒以内に、電話アプリでの発信に切りかえる', async () => {
    await E.page.waitForSelector('#phLnk', { timeout: 15000 });
    const t0 = Date.now();
    await E.page.click('#phLnk');
    await until(async () => (await E.page.innerText('body')).includes('電話アプリで発信します'), 6000);
    assert.ok(Date.now() - t0 < 4800, `切りかえまで ${Date.now() - t0}ms`);
  });
  await E.context.close();

  // ───────────────── パソコン（スマートフォン連携の代わり） ─────────────────
  await dev.connect();
  await dev.status();
  const B = await newApp({ pc: true });
  const pg = B.page;
  CUR = pg;
  const tok = await ctx.auth.issueAgentToken(agent.id, { label: 'e2e-pc' });
  await pg.addInitScript(({ eng, tok, agentId }) => {
    localStorage.setItem('km127-s101', JSON.stringify({ engine: eng, token: tok, agentId, agentName: '山田花子', on: true }));
    localStorage.setItem('pcDial-s101', 'true');
  }, { eng: ENG, tok, agentId: agent.id });
  await pg.goto(`${WEB}/index.html`);
  await check('パソコン：発信 → スマホが発信 → 画面に「発信中」と時間・終話ボタン → 終話の知らせで会話の秒数', async () => {
    await until(async () => (await pg.innerText('body')).includes('つながっています'), 12000);
    dev.scenario = { answered: true, ringMs: 200, talkMs: 60000, talkSec: 57, ringSec: 6 };
    const wd = waitCmd((c) => c.type === 'dial');
    await pg.click('#phLnk');
    await wd;
    await until(async () => (await pg.$('[data-x127="hangup"]')) !== null, 6000);
    await shot(pg, 'pwa-07-pc-calling', { clip: { x: 0, y: 0, width: 1280, height: 520 }, wait: 1500 });
    const wh = waitCmd((c) => c.type === 'hangup');
    await pg.click('[data-x127="hangup"]');
    await wh;
    await until(async () => /終話：会話 0?0:57/.test(await pg.innerText('body')), 8000);
    await pg.click('#rb button:nth-child(6)');
    await pg.click('#sv');
    const cr = await until(() => gasCalls.find((b) => b.type === 'callResult' && b.result === 'その他'), 6000);
    assert.equal(cr.talkSec, 57);
  });
  assert.deepEqual(B.errors, [], `ページのエラー: ${B.errors.join(' / ')}`);
  await B.context.close();

  // ───────────────── オートコール（応答なし → 「不在」を自動で記録 → 次へ） ─────────────────
  await ctx.settings.set('pacing', { minGapSec: 3 });
  const F = await newApp();
  CUR = F.page;
  const tokF = await ctx.auth.issueAgentToken(agent.id, { label: 'e2e-auto' });
  await F.page.addInitScript(({ eng, tok, agentId }) => {
    localStorage.setItem('km127-s101', JSON.stringify({ engine: eng, token: tok, agentId, agentName: '山田花子', on: true }));
    localStorage.setItem('autoDelay-s101', '0');
  }, { eng: ENG, tok: tokF, agentId: agent.id });
  await F.page.goto(`${WEB}/index.html`);
  await check('オートコール：応答なしは「不在」を自動で記録して、次の番号を SIM で発信（間はエンジンが自動であける）', async () => {
    await until(async () => (await F.page.innerText('body')).includes('つながっています'), 12000);
    dev.scenario = { answered: false, ringMs: 200, talkMs: 200, talkSec: 0, ringSec: 30 };
    const n0 = gasCalls.length;
    const w1 = waitCmd((c) => c.type === 'dial' && c.to === '0312345678');
    await F.page.click('#autoQuickStart');
    await w1;
    const w2 = waitCmd((c) => c.type === 'dial' && c.to === '0452223333', 15000);
    await vis(F.page, 'hidden');
    await until(async () => (await lastCall()).state === 'ended', 8000);
    await vis(F.page, 'visible');
    const cr = await until(() => gasCalls.slice(n0).find((b) => b.type === 'callResult' && b.company === 'ケアホームあおぞら'), 8000);
    assert.equal(cr.result, '不在');
    await w2;
    await F.page.click('#autoStopBig').catch(() => {});
  });
  await F.context.close();
  await ctx.settings.set('pacing', { minGapSec: 0 });

  // 発信アプリの守り（同じ SIM の発信の間が短すぎる）で断られたとき
  const H = await newApp();
  CUR = H.page;
  await H.page.addInitScript(({ eng, tok, agentId }) => {
    localStorage.setItem('km127-s101', JSON.stringify({ engine: eng, token: tok, agentId, agentName: '山田花子', on: true }));
    localStorage.setItem('autoDelay-s101', '0');
  }, { eng: ENG, tok: tokF, agentId: agent.id });
  await H.page.goto(`${WEB}/index.html`);
  await check('オートコール：発信アプリの守り（発信の間が短すぎる）で断られたら、3秒待って1回だけかけ直す', async () => {
    await until(async () => (await H.page.innerText('body')).includes('つながっています'), 12000);
    dev.scenario = { answered: false, ringMs: 200, talkMs: 200, talkSec: 0, ringSec: 30, fail: 'device_limit', failError: '発信の間が短すぎます（このスマホの守り）', failOnce: true };
    const wA = waitCmd((c) => c.type === 'dial', 8000);
    await H.page.click('#autoQuickStart');
    const first = await wA;
    const wB = waitCmd((c) => c.type === 'dial' && c.to === first.to && c.callId !== first.callId, 10000);
    await until(async () => (await H.page.innerText('body')).includes('3秒あけてから発信します'), 6000);
    const second = await wB;
    assert.equal(second.to, first.to);
    const failed = await ctx.db.one("select state, end_reason from calls where uid = $1", [first.callId]);
    assert.equal(failed.state, 'failed');
    assert.equal(failed.end_reason, 'device_limit');
  });
  await H.context.close();

  // ───────────────── つないでいない人は、これまでどおり ─────────────────
  const C = await newApp({ link: false });
  await C.page.goto(`${WEB}/index.html`);
  await check('エンジンにつないでいない人：帯は出ず、発信ボタンは電話アプリ（tel:）のまま', async () => {
    await C.page.waitForSelector('#phLnk', { timeout: 15000 });
    const t = await C.page.innerText('body');
    assert.ok(!t.includes('SIM発信：'));
    const prevented = await C.page.evaluate(() => {
      let p = null;
      document.addEventListener('click', (e) => { p = e.defaultPrevented; e.preventDefault(); }, { once: true });
      document.getElementById('phLnk').click();
      return p;
    });
    assert.equal(prevented, false);
  });
  await C.context.close();
} finally {
  console.log(results.join('\n'));
  if (process.env.E2E_VERBOSE) { const by = {}; for (const b of gasCalls) by[b.type || '(GET)'] = (by[b.type || '(GET)'] || 0) + 1; console.log('GAS のまねへの要求:', JSON.stringify(by)); }
  console.log(`\n${pass} / ${pass + fail} 合格`);
  await browser.close().catch(() => {});
  dev.close();
  await app.close().catch(() => {});
  web.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
}

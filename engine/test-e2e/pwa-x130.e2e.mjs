// v130 のアプリ（index.html）：アポの録音を部長へ（アプリが録音を並べる・この通話の録音・部長へ送る・並ばないときの理由と直し方・ホームの知らせ）を、
// 本物のブラウザー（Chrome）で確かめる。スマホの録音のフォルダは、ブラウザーの中でまねる（本物のフォルダは使わない）。
// GAS（Google Apps Script）も、ブラウザーの中でまねる（本物には送らない）。時計は 2026-12-21 17:30（日本時間）。データはすべて架空。
// 使い方: node engine/test-e2e/pwa-x130.e2e.mjs [リポジトリのフォルダ] [Chrome の場所]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(process.argv[2] || path.join(here, '../..'));
const HTML = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
const GAS_VER = (HTML.match(/var GAS_REQUIRED="(v\d+)"/) || [])[1] || 'v130';
const APP_VER = (HTML.match(/var APP_VERSION="(v\d+)"/) || [])[1] || 'v130';
const CHROME = process.argv[3] || '/usr/bin/google-chrome';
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
    fail++; results.push(`❌ ${name}\n   ${String(e.message).split('\n').slice(0, 6).join('\n   ')}`);
    if (CUR && process.env.E2E_SHOTS) { try { await CUR.screenshot({ path: `${process.env.E2E_SHOTS}/x130-fail-${fail}.png`, fullPage: true }); } catch { /* 何もしない */ } }
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function shot(page, name) {
  if (!process.env.E2E_DOCS) return;
  try { await sleep(1500); await page.screenshot({ path: `${process.env.E2E_DOCS}/${name}.png`, fullPage: true }); } catch { /* 何もしない */ }
}
async function until(fn, ms = 8000, step = 80) { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(step); } throw new Error('until: timeout'); }

// ───── 架空の録音（Galaxy の名前：通話録音 電話番号_年月日_時分秒） ─────
const NOW = new Date('2026-12-21T17:30:00+09:00');
const T = (iso) => Date.parse(iso);
const REC = (ph, ymd, hms, size, iso) => ({ kind: 'file', name: `通話録音 ${ph}_${ymd}_${hms}.m4a`, size, lm: T(iso) });
const APO = REC('0311112222', '261221', '171000', 1258291, '2026-12-21T17:16:00+09:00');      // アポの通話（電話番号が同じ）
const OTHER = REC('0333334444', '261221', '165000', 300000, '2026-12-21T16:52:00+09:00');     // きょうの、ほかの通話
const YEST = REC('0355556666', '261220', '170000', 200000, '2026-12-20T17:02:00+09:00');      // きのう
const OLD = REC('0377778888', '261218', '174000', 210000, '2026-12-18T17:41:00+09:00');       // 先週（金曜）
// サーバー（会社のドライブへ保存済み）の録音：スマホから消えた分（「保存できたらスマホから消す」方式）
const SAVED_ONLY = { name: '通話録音 0366667777_261221_150000.m4a', size: 250000, at: T('2026-12-21T15:03:00+09:00'), stamp: T('2026-12-21T15:00:00+09:00'), sent: false };

// ───── アプリ（静的ファイル） ─────
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png' };
const web = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const f = path.join(REPO, p === '/' ? 'index.html' : p);
  if (!f.startsWith(REPO) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.statusCode = 404; return res.end(); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  if (path.basename(f) === 'index.html') return res.end(HTML.replace(/\{id:"s101",nm:"[^"]*",pin:"101",sh:"[^"]*"\}/, '{id:"s101",nm:"山田花子",pin:"101",sh:"山田"}')
    .replace('var X127C={', 'window.__km=function(s){return eval(s)};var X127C={'));
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => web.listen(0, '127.0.0.1', r));
const WEB = `http://127.0.0.1:${web.address().port}`;

// 本物の GAS には、どの経路でも送らない（ビーコンも、Chrome が本物のサーバーの名前を引けないようにする）
const NO_REAL_GAS = '--host-resolver-rules=MAP script.google.com 127.0.0.1:9, MAP script.googleusercontent.com 127.0.0.1:9, MAP *.googleusercontent.com 127.0.0.1:9';
// プロキシの設定（環境変数）があっても使わない：上の名前の決まりが、いつも効くように（v130）
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--no-proxy-server', NO_REAL_GAS] });
const gasCalls = [];
const SRV = { list: [SAVED_ONLY], send: (b) => ({ ok: true, sent: true, attached: b.size <= 20 * 1048576, marked: true, at: '12/21 17:31' }), old: false, auto: true, apo: {}, adminAuto: true };
async function newApp() {
  const context = await browser.newContext({ userAgent: 'Mozilla/5.0 (Linux; Android 15; SM-A256E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
    viewport: { width: 400, height: 860 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo', hasTouch: true, isMobile: true, serviceWorkers: 'block' });
  await context.clock.install({ time: NOW });
  await context.route('https://script.google.com/**', async (route) => {
    let body = {};
    try { body = JSON.parse(route.request().postData() || '{}'); } catch { /* GET */ }
    gasCalls.push(body);
    let out = { status: 'ok', handled: true, gasVersion: GAS_VER, version: GAS_VER, features: [], serverTime: new Date().toISOString() };
    // サーバー v129 は、知らない要求に handled: false だけを返す（result なし）
    if ((body.type === 'apo_rec_list' || body.type === 'apo_rec_send') && SRV.old) out = { status: 'ok', handled: false, type: body.type, gasVersion: 'v129' };
    else if (body.type === 'apo_rec_list') {
      const apos = {};
      (body.apoIds || []).forEach((id) => { if (SRV.apo[id]) apos[id] = { at: SRV.apo[id].at, auto: SRV.apo[id].auto }; });
      out.result = { ok: true, items: body.onlyApos ? [] : SRV.list, sentToday: 0, limit: 40, now: Date.now(), auto: SRV.auto, apo: SRV.apo[body.apoId] || null, apos };
    }
    else if (body.type === 'apo_rec_admin') {
      if (body.action === 'auto') { SRV.adminAuto = body.on !== false; out.result = { ok: true, auto: SRV.adminAuto }; }
      else out.result = { ok: true, auto: SRV.adminAuto, days: body.days || 1, counts: { total: 4, auto: 1, app: 1, gmail: 0, wait: 1, none: 1, sent: 2 },
        items: [{ apoId: 'a1', at: T('2026-12-21T16:10:00+09:00'), who: 'テスト一郎', company: 'テスト未送付社', state: 'none', sentAt: '', url: '' },
          { apoId: 'a2', at: T('2026-12-21T16:40:00+09:00'), who: 'テスト二郎', company: 'テスト待ち社', state: 'wait', sentAt: '', url: '' },
          { apoId: 'a3', at: T('2026-12-21T15:00:00+09:00'), who: 'テスト三郎', company: 'テスト自動社', state: 'auto', sentAt: '12/21 15:04', url: 'https://drive.google.com/file/d/AAAAAAAAAAAAAAAAAAAAAAAA/view' },
          { apoId: 'a4', at: T('2026-12-21T14:00:00+09:00'), who: 'テスト四郎', company: 'テストアプリ社', state: 'app', sentAt: '12/21 14:20', url: 'https://drive.google.com/file/d/BBBBBBBBBBBBBBBBBBBBBBBB/view' }] };
    }
    else if (body.type === 'apo_rec_send') out.result = SRV.send(body);
    if (body.type === 'rec_upload_session') out.result = { ok: true, skip: true, message: 'すでに保存済みです' };
    if (body.type === 'appointment') Object.assign(out, { saved: true, apoId: body.apoId });
    if (body.type === 'kpi_summary') out.result = { members: [], days: 7 };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(out) });
  });
  await context.route(/googleusercontent|googleapis|gstatic/, (r) => r.abort());
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'sendBeacon', { configurable: true, value(url, data) { try { fetch(url, { method: 'POST', body: data, keepalive: true }).catch(() => {}); return true; } catch { return false; } } });
    // スマホの録音のフォルダのまね（File System Access のフォルダ）
    window.__mkDir = function mk(name, entries) {
      return {
        kind: 'directory', name,
        async *values() { for (const e of entries) yield e.kind === 'directory' ? mk(e.name, e.entries) : { kind: 'file', name: e.name, async getFile() { return new File([new Uint8Array(e.size)], e.name, { type: 'audio/mp4', lastModified: e.lm }); } }; },
        async getDirectoryHandle(n) { const e = entries.find((x) => x.kind === 'directory' && x.name === n); if (!e) throw new DOMException('not found', 'NotFoundError'); return mk(e.name, e.entries); },
        async queryPermission() { return 'granted'; }, async requestPermission() { return 'granted'; },
      };
    };
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  if (process.env.E2E_NET) page.on('requestfailed', (r) => { if (/script\.google/.test(r.url())) console.log('requestfailed', r.method(), r.url().slice(0, 80), r.failure() && r.failure().errorText, (r.postData() || '').slice(0, 120)); });
  await page.addInitScript(({ appVer }) => {
    if (sessionStorage.getItem('__seeded')) return;
    sessionStorage.setItem('__seeded', '1');
    localStorage.setItem('deviceId', 'dev-e2e');
    localStorage.setItem('session', JSON.stringify({ id: 's101', pin: '101', at: Date.now(), dev: 'dev-e2e' }));
    localStorage.setItem('l-s101', JSON.stringify([['テスト介護センター', '03-1111-2222', '施設長', '東京都新宿区1-1-1', 2, 'L1']]));
    localStorage.setItem('c-s101', JSON.stringify({ co: 0, ph: 1, pe: 2, ad: 3, src: 4, lid: 5 }));
    localStorage.setItem('app_ver', appVer);
  }, { appVer: APP_VER });
  return { context, page, errors };
}
const km = (page, s) => page.evaluate((x) => window.__km(x), s);
const body = (page) => page.innerText('body');
// スマホのフォルダをつなぐ（まね）：root の中身・覚えている場所（sub）・方式
async function connect(page, entries, { sub = '', mode = 'copy', rootName = 'Call', clear = false } = {}) {
  await page.evaluate(({ entries, sub, mode, rootName, clear }) => window.__km(`(function(){
    if(${JSON.stringify(clear)}){localStorage.removeItem("ra-"+U.pin+"-sent");localStorage.removeItem("x130sent-"+U.id)}
    RA.supported=true;RA.pin=U.pin;RA.loaded=true;RA.mode=${JSON.stringify(mode)};sv(raKey()+"-mode",RA.mode);sv(raKey()+"-m121",{at:1});
    if(${JSON.stringify(sub)})sv(raKey()+"-sub",${JSON.stringify(sub)});else localStorage.removeItem(raKey()+"-sub");
    RA.handle=window.__mkDir(${JSON.stringify(rootName)},${JSON.stringify(entries)});RA.folderName=${JSON.stringify(rootName)};RA.perm="granted";RA.dir119=null;RA.dir119root=null;
    try{X123.rec.ensured=null;X123.rec.digAt=0}catch(e){}
    return true})()`), { entries, sub, mode, rootName, clear });
}
async function openApoRec(page, T) {
  await km(page, `(function(){apoRecTarget=${JSON.stringify(T)};recUpDone=null;V="apoRec";render();return true})()`);
}

try {
  const A = await newApp();
  const page = A.page;
  CUR = page;
  await page.goto(`${WEB}/index.html`);
  await page.waitForFunction(() => typeof window.__km === 'function', null, { timeout: 15000 });
  await until(async () => (await km(page, 'typeof U==="object"&&U&&U.pin')) === '101', 15000);

  await check(`アプリ ${APP_VER}・サーバー ${GAS_VER}：部品 x130 がある`, async () => {
    assert.ok(Number(APP_VER.slice(1)) >= 130);
    assert.equal(await km(page, 'typeof x130Panel+"|"+typeof x130Send+"|"+typeof x130TodoBanner'), 'function|function|function');
    assert.equal(await km(page, 'x130PhoneIn("通話録音 0311112222_261221_171000.m4a")+"|"+x130PhoneIn("通話録音 +81 90-1234-5678_261221_171000.m4a")+"|"+x130PhoneIn("Voice 001.m4a")'), '0311112222|09012345678|');
  });

  await check('アポを送ると、録音の画面へ。この通話の電話番号・アポID を渡し、ホームの「まだ送っていない」に入る', async () => {
    await connect(page, [OLD, YEST, OTHER, APO]);
    await km(page, `(function(){X118.cfg=X118.cfg||{};X118.cfg.apoMail=true;
      var ck={};apoChecks().forEach(function(c){ck[c.key]=c.must||"YES"});
      af=afBlank({project:"テスト案件",company:"テスト介護センター",person:"山田",phone:"03-1111-2222",meetingDate:"2026-12-24",meetingTime:"10:00",checks:ck});
      V="appo";render();sendAppo(true);return true})()`);
    await until(async () => (await km(page, 'V')) === 'apoRec', 6000);
    const t = await km(page, 'JSON.stringify(apoRecTarget)');
    const o = JSON.parse(t);
    assert.equal(o.company, 'テスト介護センター');
    assert.equal(o.phone, '03-1111-2222');
    assert.match(o.apoId, /^\d{13}$/);
    const todo = JSON.parse(await km(page, 'JSON.stringify(x130TodoLoad())'));
    assert.equal(todo.length, 1);
    assert.equal(todo[0].apoId, o.apoId);
    const ap = gasCalls.filter((b) => b.type === 'appointment');
    assert.equal(ap.length, 1);
    assert.equal(String(ap[0].apoId), o.apoId);
  });

  await check('録音の画面：きのう・きょうの録音を並べ、電話番号が同じ録音を「この通話の録音」にする（先週の録音は出さない）', async () => {
    await until(async () => (await page.locator('.x130Item').count()) >= 4, 8000);
    const t = await body(page);
    assert.match(t, /この通話の録音を、部長へ送る/);
    assert.match(t, /★ この通話の録音（電話番号が同じ）/);
    const first = await page.locator('.x130Item').first().innerText();
    assert.match(first, /17:10 の通話・末尾 2222/);
    assert.match(first, /1\.2MB・スマホにある/);
    assert.match(t, /きのう 17:00 の通話・末尾 6666/);
    assert.match(t, /15:00 の通話・末尾 7777/);
    assert.match(t, /ドライブに保存済み（スマホの画面には出ません）/);
    assert.ok(!/末尾 8888/.test(t), '先週の録音は出さない');
    assert.ok(!(await page.locator('#x130Diag').count()), 'きょうの録音があるときは、直し方を出さない');
    await shot(page, 'x130-01-list');
  });

  await check('「部長へ送る」：まだドライブに無い録音は先に保存 → 部長へ送る → 送りました・ホームの知らせから消える', async () => {
    const n0 = gasCalls.length;
    await page.locator('.x130Item').first().locator('button[data-x130="send"]').click();
    await until(async () => (await page.locator('#x130Done').count()) === 1, 8000);
    const calls = gasCalls.slice(n0);
    const up = calls.find((b) => b.type === 'rec_upload_session');
    const sd = calls.find((b) => b.type === 'apo_rec_send');
    assert.ok(up && up.fileName === APO.name && up.size === APO.size, 'スマホの録音を先に保存する');
    assert.ok(sd && sd.name === APO.name && sd.size === APO.size && sd.pin === '101' && sd.phone === '03-1111-2222' && /^\d{13}$/.test(sd.apoId) && sd.again === false, JSON.stringify(sd));
    assert.ok(calls.indexOf(up) < calls.indexOf(sd), '保存してから送る');
    const t = await body(page);
    assert.match(t, /✅ 部長へ送りました（12\/21 17:31）/);
    assert.match(t, /録音のファイルを、メールに付けました/);
    assert.match(await page.locator('.x130Item').first().innerText(), /✅ 部長へ送った/);
    assert.equal(await km(page, 'x130TodoLoad().length'), 0);
    assert.equal(await km(page, '!!(raLedger()[' + JSON.stringify(APO.name + '|' + APO.size) + ']||{}).done'), true);
    await shot(page, 'x130-02-sent');
  });

  await check('ドライブに保存済みの録音（スマホから消えた分）は、保存しないで、そのまま送る', async () => {
    const n0 = gasCalls.length;
    const item = page.locator('.x130Item', { hasText: '末尾 7777' });
    await item.locator('button[data-x130="send"]').click();
    await until(async () => /✅ 部長へ送った/.test(await item.innerText()), 8000);
    const calls = gasCalls.slice(n0);
    assert.equal(calls.filter((b) => b.type === 'rec_upload_session').length, 0);
    assert.equal(calls.filter((b) => b.type === 'apo_rec_send' && b.name === SAVED_ONLY.name).length, 1);
  });

  await check('ドライブで見つからない（notfound）ときは、スマホから送り直してから、もう一度送る', async () => {
    let first = true;
    SRV.send = (b) => { if (b.name === OTHER.name && first) { first = false; return { ok: false, code: 'notfound', message: '会社のドライブで、この録音が見つかりませんでした' }; } return { ok: true, sent: true, attached: true, at: '12/21 17:33' }; };
    await km(page, `(function(){var m=raLedger();m[${JSON.stringify(OTHER.name + '|' + OTHER.size)}]={t:Date.now(),done:true,del:false,lm:0};raLedgerSave(m);X130.at=0;x130Scan();return true})()`);
    await until(async () => (await km(page, 'X130.busy?0:X130.list.length')) >= 4, 6000);
    const n0 = gasCalls.length;
    const item = page.locator('.x130Item', { hasText: '末尾 4444' });
    await item.locator('button[data-x130="send"]').click();
    await until(async () => /✅ 部長へ送った/.test(await item.innerText()), 8000);
    const calls = gasCalls.slice(n0).map((b) => b.type).filter((x) => x === 'apo_rec_send' || x === 'rec_upload_session');
    assert.deepEqual(calls, ['apo_rec_send', 'rec_upload_session', 'apo_rec_send']);
    SRV.send = (b) => ({ ok: true, sent: true, attached: true, marked: true, at: '12/21 17:34' });
  });

  await check('送った録音を、もう一度送るときは確かめてから（again）', async () => {
    const n0 = gasCalls.length;
    await page.locator('.x130Item').first().locator('button[data-x130="send"]').click();
    await until(async () => gasCalls.slice(n0).some((b) => b.type === 'apo_rec_send'), 6000);
    const sd = gasCalls.slice(n0).find((b) => b.type === 'apo_rec_send');
    assert.equal(sd.again, true);
  });

  await check('ホーム：部長へ、まだ送っていないアポの録音 →「送る」で録音の画面・「送った」で消す', async () => {
    await km(page, `(function(){x130TodoAdd({company:"テスト商事",at:Date.now()-3600000,phone:"03-5555-6666",apoId:"1766300000001"},false);x130TodoAdd({company:"テスト工業",at:Date.now()-7200000,phone:"",apoId:"1766300000002"},false);V="home";render();return true})()`);
    await until(async () => (await page.locator('#x130Todo').count()) === 1, 6000);
    let t = await page.locator('#x130Todo').innerText();
    assert.match(t, /部長へ、まだ送っていないアポの録音：2件/);
    assert.match(t, /テスト商事（12\/21 16:30）/);
    await shot(page, 'x130-03-home');
    await page.locator('#x130Todo button[data-x130="todoOff"]').nth(1).click();   // テスト工業：Gmail で送った
    await until(async () => (await km(page, 'x130TodoLoad().length')) === 1, 4000);
    await page.locator('#x130Todo button[data-x130="todoGo"]').first().click();
    await until(async () => (await km(page, 'V')) === 'apoRec', 4000);
    assert.equal(await km(page, 'apoRecTarget.company'), 'テスト商事');
    await until(async () => (await km(page, 'X130.busy?0:X130.at')) > 0, 6000);
    t = await body(page);
    assert.match(t, /この通話の録音を、部長へ送る/);
  });

  await check('きょうの録音が無いスマホ：いちばん新しい録音の日と、直し方（自動録音・保存先）を出す。管理者の診断にも残す', async () => {
    SRV.list = [];
    await connect(page, [OLD], { clear: true });
    await openApoRec(page, { company: 'テスト物産', at: Date.now(), phone: '03-9999-0000', apoId: '1766300000003' });
    await until(async () => (await page.locator('#x130Diag').count()) === 1, 8000);
    const t = await page.locator('#x130Diag').innerText();
    assert.match(t, /このスマホの「Call」に、きょうの録音がありません。いちばん新しい録音は 12月18日 17:40 です/);
    assert.match(t, /通話の自動録音/);
    assert.match(t, /録音のフォルダを選び直す/);
    assert.match(t, /ボイスレコーダー/);
    assert.equal(await page.locator('#x130PickBox').getAttribute('open'), '');
    const ev = await km(page, '(X120.rec.ev||[]).join("／")');
    assert.match(ev, /v130 アポの録音：きょうの候補 スマホ 0件・保存済み 0件・最新の録音 12\/18 17:40・tel/);
    await shot(page, 'x130-04-none');
  });

  await check('録音の保存先が変わったとき（「Call」→「Recordings/Call」）：アプリが探し直して、きょうの録音を並べる', async () => {
    SRV.list = [];
    await connect(page, [
      { kind: 'directory', name: 'Call', entries: [OLD] },
      { kind: 'directory', name: 'Recordings', entries: [{ kind: 'directory', name: 'Call', entries: [YEST, APO] }] },
    ], { sub: 'Call', rootName: 'Galaxy A25 5G' });
    await openApoRec(page, { company: 'テスト介護センター', at: Date.now(), phone: '03-1111-2222', apoId: '1766300000004' });
    await until(async () => (await km(page, 'X130.busy?0:X130.at')) > 0 && (await page.locator('.x130Item').count()) >= 2, 10000);
    const first = await page.locator('.x130Item').first().innerText();
    assert.match(first, /★ この通話の録音（電話番号が同じ）/);
    assert.match(first, /17:10 の通話・末尾 2222/);
    assert.equal(await page.locator('#x130Diag').count(), 0);
    assert.equal(await km(page, 'ld(raKey()+"-sub")'), 'Recordings/Call');
    assert.match(await km(page, '(X120.rec.ev||[]).join("／")'), /場所を探し直した/);
  });

  await check('「保存できたらスマホから消す」方式：保存済みの録音から送れる・「スマホにも残す方式にする」', async () => {
    SRV.list = [SAVED_ONLY];
    await connect(page, [OLD], { mode: 'move' });
    await km(page, `(function(){var m=raLedger();m[${JSON.stringify('通話録音 0311112222_261221_171000.m4a|1258291')}]={t:Date.now(),done:true,del:true,lm:${APO.lm}};raLedgerSave(m);return true})()`);
    await openApoRec(page, { company: 'テスト介護センター', at: Date.now(), phone: '03-1111-2222', apoId: '1766300000005' });
    await until(async () => (await km(page, 'X130.busy?0:X130.at')) > 0 && (await page.locator('.x130Item').count()) >= 2, 8000);
    const t = await body(page);
    assert.match(await page.locator('.x130Item').first().innerText(), /17:10 の通話・末尾 2222[\s\S]*ドライブに保存済み（スマホの画面には出ません）/);
    assert.match(t, /保存できたらスマホから消す」方式です/);
    await page.locator('button[data-x130="keep"]').click();
    assert.equal(await km(page, 'RA.mode'), 'copy');
    assert.equal(await km(page, 'ld(raKey()+"-mode")'), 'copy');
  });

  await check('フォルダがつながっていない：保存済みの録音は並べる・きょうの録音が無ければ「録音のフォルダをつなぐ」', async () => {
    SRV.list = [];
    await km(page, '(function(){RA.handle=null;RA.perm="";localStorage.removeItem(raKey()+"-sent");return true})()');
    await openApoRec(page, { company: 'テスト建設', at: Date.now(), phone: '', apoId: '1766300000006' });
    await until(async () => (await page.locator('#x130Diag').count()) === 1, 8000);
    const t = await page.locator('#x130Diag').innerText();
    assert.match(t, /録音のフォルダが、まだアプリにつながっていません/);
    assert.equal(await page.locator('#x130Diag button[data-ra="connect"]').count(), 1);
  });

  await check('Zoom Phone でかける端末：スマホに録音が残らないことを知らせる', async () => {
    await km(page, '(function(){X112.rules=X112.rules||{};X112.rules.zoom={on:true};X115.dial="zoom";return true})()');
    await openApoRec(page, { company: 'テスト運輸', at: Date.now(), phone: '', apoId: '1766300000007' });
    await until(async () => (await page.locator('#x130Diag').count()) === 1, 8000);
    assert.match(await page.locator('#x130Diag').innerText(), /この端末は「Zoom Phone」でかける設定です。スマホには、通話の録音が残りません/);
    await km(page, '(function(){X115.dial="tel";X112.rules.zoom={on:false};return true})()');
  });

  await check('端末の画面から選んだ録音も、保存して、そのまま部長へ送る', async () => {
    SRV.list = [];
    await openApoRec(page, { company: 'テスト食品', at: Date.now(), phone: '03-1212-3434', apoId: '1766300000008' });
    await until(async () => (await km(page, 'X130.busy?0:X130.at')) > 0, 8000);
    const n0 = gasCalls.length;
    await page.setInputFiles('#x130Pick', [{ name: '通話録音 0312123434_261221_172000.m4a', mimeType: 'audio/mp4', buffer: Buffer.alloc(4096) }]);
    await until(async () => (await page.locator('#x130Done').count()) === 1, 8000);
    const calls = gasCalls.slice(n0);
    assert.ok(calls.some((b) => b.type === 'rec_upload_session' && b.fileName === '通話録音 0312123434_261221_172000.m4a' && b.size === 4096));
    assert.ok(calls.some((b) => b.type === 'apo_rec_send' && b.name === '通話録音 0312123434_261221_172000.m4a' && b.apoId === '1766300000008'));
    assert.match(await page.locator('.x130Item').first().innerText(), /17:20 の通話・末尾 3434[\s\S]*✅ 部長へ送った/);
  });

  await check('サーバーがまだ古い（v129）とき：Gmail で送る方法を出す', async () => {
    SRV.old = true;
    await connect(page, [APO]);
    await km(page, `(function(){localStorage.removeItem(raKey()+"-sent");localStorage.removeItem("x130sent-s101");return true})()`);
    await openApoRec(page, { company: 'テスト電機', at: Date.now(), phone: '03-1111-2222', apoId: '1766300000009' });
    await until(async () => (await km(page, 'X130.busy?0:X130.at')) > 0 && (await page.locator('.x130Item').count()) >= 1, 8000);
    await page.locator('.x130Item').first().locator('button[data-x130="send"]').click();
    await until(async () => (await page.locator('#x130Err').count()) === 1, 8000);
    const t = await page.locator('#x130Err').innerText();
    assert.match(t, /サーバーが、まだ新しくなっていません（v130）/);
    assert.match(t, /「ボイスレコーダー」→ 左上の ≡ →「通話録音」→ 録音を長押し →「共有」→ Gmail/);
    SRV.old = false;
  });

  await check('アポの入力：録音の案内は「このあと送れます（Gmail は いりません）」', async () => {
    await km(page, '(function(){af=afBlank();V="appo";render();return true})()');
    await until(async () => (await body(page)).includes('アポの録音は、このあと送れます'), 6000);
    const t = await body(page);
    assert.match(t, /「部長へ送る」を押すと、録音を付けたメールが下記へ届きます（Gmail は いりません）/);
    assert.match(t, /Gmail などで、もう録音を送った人だけ、チェックを入れてください/);
  });

  await check('きょうの録音が 300件あっても、この通話の録音（電話番号が同じ・朝の通話）を見つけて一番上に', async () => {
    SRV.list = [];
    const many = [];
    for (let i = 0; i < 300; i++) {
      const hh = String(9 + Math.floor(i / 40)).padStart(2, '0'), mm = String(i % 40).padStart(2, '0');
      many.push(REC('0' + String(500000000 + i), '261221', `${hh}${mm}00`, 100000 + i, `2026-12-21T${hh}:${mm}:30+09:00`));
    }
    const target = REC('0311112222', '261221', '091530', 777777, '2026-12-21T09:16:00+09:00');
    await connect(page, many.concat([target]), { clear: true });
    await openApoRec(page, { company: 'テスト多数', at: Date.now(), phone: '03-1111-2222', apoId: '1766300000010' });
    await until(async () => (await km(page, 'X130.busy?0:X130.at')) > 0 && (await page.locator('.x130Item').count()) >= 8, 20000);
    const first = await page.locator('.x130Item').first().innerText();
    assert.match(first, /★ この通話の録音（電話番号が同じ）/);
    assert.match(first, /09:15 の通話・末尾 2222/);
    assert.equal(await page.locator('.x130Item').count(), 8);
    assert.match(await body(page), /ほかの録音も見る（全部で 120件）/);
    await page.click('button[data-x130="more"]');
    assert.equal(await page.locator('.x130Item').count(), 30);
  });

  await check('自動で届いたアポ：録音の画面に「自動で部長へ届いています」・その録音に印・ホームの知らせから消える', async () => {
    SRV.list = [];
    await connect(page, [OTHER, APO], { clear: true });
    const T1 = { company: 'テスト自動センター', at: Date.now(), phone: '03-1111-2222', apoId: '1766300000020' };
    await km(page, `x130TodoAdd(${JSON.stringify(T1)},false)`);
    SRV.apo[T1.apoId] = { at: '12/21 17:32', name: APO.name, size: APO.size, auto: true, attached: true };
    await openApoRec(page, T1);
    await until(async () => (await page.locator('#x130Done').count()) === 1, 8000);
    const t = await page.locator('#x130Done').innerText();
    assert.match(t, /✅ この通話の録音は、自動で部長へ届いています（12\/21 17:32）/);
    assert.match(t, /電話番号が同じ録音を、システムが見つけて送りました/);
    assert.match(await page.locator('.x130Item', { hasText: '末尾 2222' }).innerText(), /✅ 部長へ送った/);
    assert.equal(await page.locator('#x130AutoNote').count(), 0);
    assert.equal(await km(page, `x130TodoLoad().filter(function(t){return t.apoId==="1766300000020"}).length`), 0);
    await shot(page, 'x130-05-auto');
  });

  await check('自動で送るのを待つ：録音がもうドライブにあるのに、まだ送っていない → 8秒後にもう一度確かめて「自動で届いています」', async () => {
    SRV.list = [{ name: APO.name, size: APO.size, at: T('2026-12-21T17:12:00+09:00'), stamp: T('2026-12-21T17:10:00+09:00'), sent: false }];
    const T2 = { company: 'テスト待ちセンター', at: Date.now(), phone: '03-1111-2222', apoId: '1766300000021' };
    delete SRV.apo[T2.apoId];
    await connect(page, [APO], { clear: true });
    await openApoRec(page, T2);
    await until(async () => (await km(page, 'X130.busy?0:X130.at')) > 0 && (await page.locator('#x130AutoNote').count()) === 1, 8000);
    assert.match(await page.locator('#x130AutoNote').innerText(), /同じ電話番号の録音が会社のドライブに入ると、自動で部長へ届きます/);
    const n0 = gasCalls.filter((b) => b.type === 'apo_rec_list').length;
    SRV.apo[T2.apoId] = { at: '12/21 17:33', name: APO.name, size: APO.size, auto: true, attached: true };
    await until(async () => (await page.locator('#x130Done').count()) === 1, 14000, 200);
    assert.ok(gasCalls.filter((b) => b.type === 'apo_rec_list').length > n0);
    assert.match(await page.locator('#x130Done').innerText(), /自動で部長へ届いています（12\/21 17:33）/);
  });

  await check('ホーム：自動で届いていたアポは、知らせから消す（サーバーに確かめる）', async () => {
    await km(page, `(function(){localStorage.removeItem("x130todo-s101");x130TodoAdd({company:"テスト届いた社",at:Date.now()-600000,phone:"03-2222-3333",apoId:"1766300000030"},false);x130TodoAdd({company:"テストまだ社",at:Date.now()-300000,phone:"03-4444-5555",apoId:"1766300000031"},false);X130.todoAt=0;return true})()`);
    SRV.apo['1766300000030'] = { at: '12/21 17:25', name: 'x.m4a', size: 1, auto: true, attached: true };
    await km(page, '(function(){V="home";render();return true})()');
    await until(async () => (await km(page, 'x130TodoLoad().length')) === 1, 8000);
    const call = gasCalls.filter((b) => b.type === 'apo_rec_list' && b.onlyApos).pop();
    assert.ok(call && call.apoIds.includes('1766300000030') && call.apoIds.includes('1766300000031'));
    await until(async () => /まだ送っていないアポの録音：1件/.test(await page.locator('#x130Todo').innerText()), 6000);
    assert.match(await page.locator('#x130Todo').innerText(), /テストまだ社/);
  });

  await check('管理者：アポの録音（部長へ）のカード（まだ・待っている・自動・アプリ・▶ 聞く）と、自動で送るの入切', async () => {
    await km(page, '(function(){U="admin";admTok="t-e2e";X130A.st=null;x130AdmLoad();return true})()');
    await until(async () => (await km(page, '!!X130A.st')), 6000);
    await km(page, '(function(){V="admin";render();return true})()');
    await until(async () => (await page.locator('#x130Adm').count()) === 1, 6000);
    let t = await page.locator('#x130Adm').innerText();
    assert.match(t, /きょうのアポ 4件：部長へ届いた 2件（自動 1・アプリ 1・Gmail 0）・録音を待っている 1件・まだ 1件/);
    assert.match(t, /まだ\s*テスト未送付社 テスト一郎・16:10/);
    assert.match(t, /自動\s*テスト自動社 テスト三郎・15:00→12\/21 15:04/);
    assert.equal(await page.locator('#x130Adm a', { hasText: '▶ 聞く' }).count(), 2);
    assert.match(t, /自動で部長へ送る：入/);
    await shot(page, 'x130-06-admin');
    // 管理画面は、ほかのカード（まねの返事）の読み込みで、何度も描き直される。ボタンは、クリックの知らせを直接送って押す
    await page.locator('#x130Adm button[data-x130="admAuto"]').dispatchEvent('click');
    await until(async () => gasCalls.some((b) => b.type === 'apo_rec_admin' && b.action === 'auto' && b.on === false), 6000);
    await until(async () => /自動で部長へ送る：切/.test(await page.locator('#x130Adm').innerText()), 6000);
    await page.locator('#x130Adm button[data-x130="admDays"][data-v="7"]').dispatchEvent('click');
    await until(async () => gasCalls.some((b) => b.type === 'apo_rec_admin' && b.days === 7), 6000);
    const adm = gasCalls.filter((b) => b.type === 'apo_rec_admin');
    assert.ok(adm.every((b) => b.adminToken === 't-e2e'), '管理者の要求には、管理者のログインを付ける');
    await km(page, '(function(){U=null;admTok="";return true})()');
  });

  await check('画面のエラーが出ていない', async () => {
    assert.deepEqual(A.errors, []);
  });
  await A.context.close();
} finally {
  await browser.close();
  web.close();
}
console.log(results.join('\n'));
console.log(`\n${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);

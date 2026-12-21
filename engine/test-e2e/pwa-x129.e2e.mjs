// v129 のアプリ（index.html）：会社の休業・不在（シフト登録不可）・一部だけ登録できる日（例：15:00 から）・祝日を、本物のブラウザー（Chrome）で確かめる。
// GAS（Google Apps Script）は、ブラウザーの中でまねる（本物には送らない）。時計は 2026-12-20 10:00（日本時間）から動かす。データはすべて架空。
// 使い方: node engine/test-e2e/pwa-x129.e2e.mjs [リポジトリのフォルダ] [Chrome の場所]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(process.argv[2] || path.join(here, '../..'));
const HTML = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
const GAS_VER = (HTML.match(/var GAS_REQUIRED="(v\d+)"/) || [])[1] || 'v129';
const APP_VER = (HTML.match(/var APP_VERSION="(v\d+)"/) || [])[1] || 'v129';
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
    if (CUR && process.env.E2E_SHOTS) { try { await CUR.screenshot({ path: `${process.env.E2E_SHOTS}/x129-fail-${fail}.png`, fullPage: true }); } catch { /* 何もしない */ } }
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 説明書用の画面（E2E_DOCS にフォルダを入れたときだけ）
async function shot(page, name) {
  if (!process.env.E2E_DOCS) return;
  try { await sleep(2400); await page.screenshot({ path: `${process.env.E2E_DOCS}/${name}.png`, fullPage: true }); } catch { /* 何もしない */ }
}
async function until(fn, ms = 6000, step = 80) { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(step); } throw new Error('until: timeout'); }

// ───── サーバー（GAS v129）が渡す会社スケジュール（架空） ─────
const lk = {};
const full = (t, w = '休業') => ({ t, w, o: [] });
['2026-12-22', '2026-12-23'].forEach((k) => { lk[k] = full('研修のため休業'); });
['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'].forEach((k) => { lk[k] = full('年末年始休業'); });
lk['2027-01-04'] = { t: '年末年始休業', w: '休業', o: ['13:00-22:00'] };
lk['2027-01-14'] = full('テストA・テストB 不在', '不在');
lk['2027-01-15'] = full('テストA・テストB 不在', '不在');
const CAL = {
  v: 'e2e-v129',
  days: [
    { id: 'C1', kind: '休業', title: '研修のため休業', from: '2026-12-22', to: '2026-12-23', lock: true, memo: '終日休業です', ft: '', tt: '' },
    { id: 'C2', kind: '休業', title: '年末年始休業', from: '2026-12-29', to: '2027-01-04', lock: true, memo: '1月4日（月）は 13:00 から営業します', ft: '', tt: '13:00' },
  ],
  sv: [],
  ab: [
    { id: 'C3', name: 'テストA・テストB', from: '2027-01-14', to: '2027-01-14', ft: '', tt: '', memo: '終日不在' },
    { id: 'C4', name: 'テストA・テストB', from: '2027-01-15', to: '2027-01-15', ft: '', tt: '', memo: '終日不在' },
  ],
  lk,
};

// ───── アプリ（静的ファイル） ─────
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png' };
const web = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const f = path.join(REPO, p === '/' ? 'index.html' : p);
  if (!f.startsWith(REPO) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.statusCode = 404; return res.end(); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  // 名簿の PIN 101 の名前は、テストの間だけ架空の名前にする。テストのときだけ、アプリの中の値を読む口を足す
  if (path.basename(f) === 'index.html') return res.end(HTML.replace(/\{id:"s101",nm:"[^"]*",pin:"101",sh:"[^"]*"\}/, '{id:"s101",nm:"山田花子",pin:"101",sh:"山田"}')
    .replace('var X127C={', 'window.__km=function(s){return eval(s)};var X127C={'));
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => web.listen(0, '127.0.0.1', r));
const WEB = `http://127.0.0.1:${web.address().port}`;

// ───── ブラウザー ─────
// 本物の GAS には、どの経路でも送らない：画面を閉じるときのビーコン（sendBeacon）は、Playwright の route では止まらないため、
// Chrome が本物のサーバーの名前を引けないようにする（届くのは、下の route のまねだけ）。v129 で直した（v127 のテストは、ビーコンが本物へ届いていた）
const NO_REAL_GAS = '--host-resolver-rules=MAP script.google.com 127.0.0.1:9, MAP script.googleusercontent.com 127.0.0.1:9, MAP *.googleusercontent.com 127.0.0.1:9';
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--no-proxy-server', NO_REAL_GAS] });   // v130: プロキシの設定があっても使わない（名前の決まりが、いつも効く）
const gasCalls = [];
const NOW = new Date('2026-12-20T10:00:00+09:00');
async function newApp() {
  const context = await browser.newContext({ userAgent: 'Mozilla/5.0 (Linux; Android 15; SM-A256E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
    viewport: { width: 400, height: 860 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo', hasTouch: true, isMobile: true, serviceWorkers: 'block' });
  await context.clock.install({ time: NOW });
  await context.route('https://script.google.com/**', async (route) => {
    let body = {};
    try { body = JSON.parse(route.request().postData() || '{}'); } catch { /* GET */ }
    gasCalls.push(body);
    const out = { status: 'ok', handled: true, gasVersion: GAS_VER, version: GAS_VER, features: [], serverTime: new Date().toISOString() };
    if (['fetch_state', 'cal_get', 'shift_status', 'status_update'].includes(body.type)) out.cal = CAL;
    if (body.type === 'shift_status') out.history = [{ month: '2026-12', mode: '申請', status: '受付', appliedAt: '2026-11-25 10:00', days: { '2026-12-21': { start: '09:30', end: '18:00' }, '2026-12-22': { start: '09:30', end: '18:00' } } }];
    if (body.type === 'shift_apply' || body.type === 'shift_modify') {
      Object.assign(out, { saved: true, requestId: body.requestId, month: body.month, pin: body.pin, name: '山田花子', days: body.days, closedAdjusted: [], trimmedAdjusted: [], errors: [], notify: { status: '送信済' } });
    }
    if (body.type === 'kpi_summary') out.result = { members: [], days: 7 };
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
  await page.addInitScript(({ appVer }) => {
    if (sessionStorage.getItem('__seeded')) return;
    sessionStorage.setItem('__seeded', '1');
    localStorage.setItem('deviceId', 'dev-e2e');
    localStorage.setItem('session', JSON.stringify({ id: 's101', pin: '101', at: Date.now(), dev: 'dev-e2e' }));
    localStorage.setItem('l-s101', JSON.stringify([['テスト介護センター', '03-1234-5678', '施設長', '東京都新宿区1-1-1', 2, 'L1']]));
    localStorage.setItem('c-s101', JSON.stringify({ co: 0, ph: 1, pe: 2, ad: 3, src: 4, lid: 5 }));
    localStorage.setItem('app_ver', appVer);
  }, { appVer: APP_VER });
  return { context, page, errors };
}
const km = (page, s) => page.evaluate((x) => window.__km(x), s);
const body = (page) => page.innerText('body');
const cell = (page, k) => page.locator(`[data-shday="${k}"]`);

try {
  const A = await newApp();
  const page = A.page;
  CUR = page;
  await page.goto(`${WEB}/index.html`);
  await page.waitForFunction(() => typeof window.__km === 'function', null, { timeout: 15000 });
  await until(async () => (await km(page, 'X112.cal&&X112.cal.v')) === 'e2e-v129', 15000);

  await check(`アプリ ${APP_VER}・サーバー ${GAS_VER}：日ごとのまとめ（lk）を読む`, async () => {
    const r = await km(page, 'JSON.stringify([x112Closed("2026-12-22"),x112Closed("2027-01-04"),x112Closed("2027-01-14"),x129Day("2027-01-04").o,x112Closed("2027-01-05")])');
    assert.deepEqual(JSON.parse(r), ['研修のため休業', '', 'テストA・テストB 不在', [[780, 1320]], '']);
  });

  await check('ホーム：年末年始は「最後の日は 13:00 から」・研修の休業・不在（シフト登録不可）を知らせる', async () => {
    await until(async () => (await body(page)).includes('年末年始休業'), 8000);
    const t = await body(page);
    assert.match(t, /12\/29（火）〜1\/4（月） は 年末年始休業（会社の休業）です。1\/4（月） は 13:00 から、出勤を登録できます/);
    assert.match(t, /12\/22（火）〜12\/23（水） は 研修のため休業（会社の休業）です/);
    assert.match(t, /1\/14（木）・1\/15（金） は テストA・テストB 不在のため、シフト（出勤）を登録できません/);
    assert.ok(t.indexOf('年末年始休業') < t.indexOf('テストA・テストB 不在のため'), '休業のあとに不在（日付の順）');
    await shot(page, 'x129-01-home');
  });

  await check('シフトの画面（12月）：休業の日は選べない・登録済みの 12/22 の出勤を知らせる', async () => {
    await page.click('#msh');
    await until(async () => (await body(page)).includes('シフト申請'), 8000);
    await until(async () => (await cell(page, '2026-12-22').getAttribute('data-closed')) === '研修のため休業', 8000);
    const t = await body(page);
    assert.match(t, /12\/29（火）〜1\/4（月）　年末年始休業（会社の休業）/);
    assert.match(t, /1\/4（月） は 13:00 から、出勤を登録できます/);
    assert.match(t, /登録できない日・時間に、登録済みの出勤が 1日あります/);
    for (const k of ['2026-12-23', '2026-12-29', '2026-12-31']) assert.equal(await cell(page, k).getAttribute('data-closed'), k === '2026-12-23' ? '研修のため休業' : '年末年始休業');
    assert.equal(await cell(page, '2026-12-21').getAttribute('data-closed'), null);
    assert.match(t, /不在の日（登録できません）/);
    assert.match(t, /一部だけ（例 15時〜）/);
    await shot(page, 'x129-02-shift-dec');
  });

  await check('休業の日（12/22）を押しても、入力の画面は開かず「休業日です」', async () => {
    await cell(page, '2026-12-22').click();
    await until(async () => (await body(page)).includes('は会社の休業日（研修のため休業）です'), 4000);
    assert.equal(await km(page, 'showShiftDay===null'), true);
  });

  await check('1月：1/1〜1/3 は休業・1/14 と 1/15 は不在・1/4 は「13:00〜」・成人の日（1/11）は赤い日付', async () => {
    await page.click('#shNext');
    await until(async () => (await cell(page, '2027-01-04').count()) === 1, 4000);
    for (const k of ['2027-01-01', '2027-01-03']) assert.equal(await cell(page, k).getAttribute('data-why'), '休業');
    for (const k of ['2027-01-14', '2027-01-15']) { assert.equal(await cell(page, k).getAttribute('data-why'), '不在'); assert.match(await cell(page, k).innerText(), /不在/); }
    assert.equal(await cell(page, '2027-01-04').getAttribute('data-part'), '13:00〜22:00');
    assert.match(await cell(page, '2027-01-04').innerText(), /13:00〜/);
    assert.equal(await cell(page, '2027-01-04').getAttribute('data-closed'), null);
    assert.match(await cell(page, '2027-01-11').getAttribute('aria-label'), /成人の日/);
    const col = await cell(page, '2027-01-11').evaluate((el) => getComputedStyle(el).color);
    assert.equal(col, 'rgb(239, 68, 68)');
    const t = await body(page);
    assert.match(t, /1\/14（木）・1\/15（金）　テストA・テストB 不在/);
    await shot(page, 'x129-03-shift-jan');
  });

  await check('不在の日（1/14）を押すと「テストA・テストB 不在のため、登録できません」', async () => {
    await cell(page, '2027-01-14').click();
    await until(async () => (await body(page)).includes('は テストA・テストB 不在のため、シフトは登録できません'), 4000);
    assert.equal(await km(page, 'showShiftDay===null'), true);
  });

  await check('1/4 を押すと：13:00〜18:00 で開き、時刻の選択肢は 13:00 から（9:30 は選べない）', async () => {
    await cell(page, '2027-01-04').click();
    await until(async () => (await page.locator('#sdStart').count()) === 1, 4000);
    const opts = await page.locator('#sdStart option').evaluateAll((os) => os.map((o) => o.value));
    assert.equal(opts[0], '13:00');
    assert.ok(!opts.includes('09:30'));
    const ends = await page.locator('#sdEnd option').evaluateAll((os) => os.map((o) => o.value));
    assert.equal(ends[0], '13:15');
    assert.equal(ends[ends.length - 1], '22:00');
    assert.equal(await page.locator('#sdStart').inputValue(), '13:00');
    assert.equal(await page.locator('#sdEnd').inputValue(), '18:00');
    assert.match(await body(page), /この日は 13:00〜22:00 の間だけ、出勤を登録できます/);
    await shot(page, 'x129-04-day-0105');
  });

  await check('クイック設定は、登録できる時間に合わせた選択肢だけ（13:00〜18:00・13:00〜22:00。9:30 からのものは出さない）', async () => {
    const pre = await page.locator('[data-sdpre]').evaluateAll((bs) => bs.map((b) => b.getAttribute('data-sdpre') + '=' + b.textContent.trim()));
    assert.deepEqual(pre, ['13:00|18:00=13:00〜18:00', '13:00|22:00=13:00〜22:00（この日の最後まで）']);
  });

  await check('（古い選択肢が残っていても）9:30〜12:30 は 13:00 からに直して知らせる', async () => {
    await km(page, 'showShiftDay.start="09:30";showShiftDay.end="12:30";x129PresetFit();render()');
    await until(async () => (await page.locator('#sdStart').inputValue()) === '13:00', 3000);
    assert.match(await body(page), /13:00〜22:00 の間だけ登録できます/);
  });

  await check('クイック設定「13:00〜18:00」→ 登録', async () => {
    await page.click('[data-sdpre="13:00|18:00"]');
    await until(async () => (await page.locator('#sdEnd').inputValue()) === '18:00', 3000);
    assert.equal(await page.locator('#sdStart').inputValue(), '13:00');
    await page.click('#sdSave');
    await until(async () => (await km(page, 'showShiftDay===null')) === true, 3000);
    assert.equal(await km(page, 'JSON.stringify(shiftDays["2027-01-04"])'), JSON.stringify({ start: '13:00', end: '18:00', breaks: [] }));
  });

  await check('一括入力「平日 9:30〜18:00」：休業・不在の日は入れない・1/4 は 13:00〜18:00 に合わせる', async () => {
    await page.click('[data-shtmpl="weekday_full"]');
    await sleep(300);
    const d = JSON.parse(await km(page, 'JSON.stringify(shiftDays)'));
    for (const k of ['2027-01-01', '2027-01-03', '2027-01-14', '2027-01-15']) assert.ok(!d[k] || d[k] === 'off', `${k} は入れない: ${JSON.stringify(d[k])}`);
    assert.equal(d['2027-01-04'].start, '13:00');
    assert.equal(d['2027-01-04'].end, '18:00');
    assert.equal(d['2027-01-05'].start, '09:30');
    assert.equal(d['2027-01-11'].start, '09:30');   // 祝日は知らせるだけ（登録はできる）
  });

  await check('申請すると、サーバーへは「休業・不在の日なし・1/4 は 13:00 から」で送る', async () => {
    gasCalls.length = 0;
    await page.click('#shApply');
    await until(async () => (await page.locator('#cfYes').count()) === 1, 3000);
    await page.click('#cfYes');
    const req = await until(async () => gasCalls.find((c) => c.type === 'shift_apply' || c.type === 'shift_modify'), 8000);
    assert.equal(req.month, '2027-01');
    for (const k of ['2027-01-01', '2027-01-03', '2027-01-14', '2027-01-15']) assert.ok(!req.days[k] || req.days[k] === 'off', k);
    assert.equal(req.days['2027-01-04'].start, '13:00');
  });

  await check('サーバーが時間を合わせた日（trimmedAdjusted）は、下書きにも合わせて知らせる', async () => {
    await km(page, 'x112ShiftAdjusted({month:"2027-01",closedAdjusted:[],trimmedAdjusted:[{date:"2027-01-06",title:"テスト",before:"09:30〜18:00",after:"10:00〜18:00"}],days:{"2027-01-06":{start:"10:00",end:"18:00"}}})');
    assert.equal(await km(page, 'shiftDays["2027-01-06"].start'), '10:00');
    await until(async () => (await body(page)).includes('1/6（水） は 10:00〜18:00 にしました'), 5000);
  });

  await check('古い下書き（1/4 9:30〜18:00・1/14 出勤）は、画面を開いたときに直す', async () => {
    await km(page, 'shiftDays["2027-01-04"]={start:"09:30",end:"18:00"};shiftDays["2027-01-14"]={start:"09:30",end:"18:00"};x112ShiftClean(true)');
    assert.equal(await km(page, 'shiftDays["2027-01-04"].start'), '13:00');
    assert.equal(await km(page, 'shiftDays["2027-01-14"]===undefined'), true);
  });

  await check('サーバーが v128 のまま（lk なし）なら、これまでどおり（v112 の休業日だけ）', async () => {
    const r = await km(page, 'var keep=X112.cal;X112.cal={v:"old",days:[{from:"2026-12-22",to:"2026-12-23",lock:true,title:"休業"},{from:"2026-12-29",to:"2027-01-04",lock:true,title:"年末年始"}],sv:[]};var o=JSON.stringify([x112Closed("2026-12-22"),x112Closed("2027-01-04"),x129Day("2027-01-04"),x112Closed("2027-01-14")]);X112.cal=keep;o');
    assert.deepEqual(JSON.parse(r), ['休業', '年末年始', null, '']);
  });

  await check('祝日の計算（2027年：成人の日 1/11・春分の日 3/21・振替休日 3/22・敬老の日 9/20・秋分の日 9/23）', async () => {
    const r = JSON.parse(await km(page, 'JSON.stringify(["2027-01-11","2027-03-21","2027-03-22","2027-09-20","2027-09-23","2027-01-12","2026-11-03","2026-11-23"].map(x129Hol))'));
    assert.deepEqual(r, ['成人の日', '春分の日', '振替休日', '敬老の日', '秋分の日', '', '文化の日', '勤労感謝の日']);
  });

  await check('管理者の会社スケジュール：休業に時刻・SV不在に「シフト登録 不可」・ご依頼で登録した印', async () => {
    const h = await km(page, `(function(){var k={adm:X112.adm,form:X112.form};
      X112.adm={items:[{id:"C129-02",kind:"休業",title:"年末年始休業",from:"2026-12-29",to:"2027-01-04",ft:"",tt:"13:00",lock:true,state:"予定",by:"システム（v129）"},
        {id:"C129-03",kind:"SV不在",title:"不在",from:"2027-01-14",to:"2027-01-14",ft:"",tt:"",target:"テストA・テストB",lock:true,state:"予定",by:"システム（v129）"}],
        conflicts:{},svNames:[],seed:{at:"2026-12-20 10:00",added:["C129-01","C129-02","C129-03","C129-04"],skipped:[],replaced:[{title:"冬期休暇"}]}};
      X112.form={id:"",kind:"休業",title:"",from:"",to:"",ft:"",tt:"",target:"",lock:true,contact:"",memo:""};
      var a=x112AdminCards();X112.form={id:"",kind:"SV不在",title:"",from:"2027-01-14",to:"2027-01-14",ft:"",tt:"",target:"SV",lock:false,contact:"",memo:""};
      var b=x112AdminCards();X112.adm=k.adm;X112.form=k.form;return a+"@@"+b})()`);
    const [a, b] = h.split('@@');
    assert.match(a, /12\/29（火） 〜 1\/4（月） 13:00/);
    assert.match(a, /data-x112f="ft"/);
    assert.match(a, /data-x112f="tt"/);
    assert.match(a, /最後の日：この時刻まで/);
    assert.match(a, /ご依頼で登録/);
    assert.match(a, /ご依頼の予定 4件を登録しました/);
    assert.match(a, /テストA・テストBさん.*シフト登録不可/s);
    assert.match(b, /この間は、シフト（出勤）を登録できないようにする/);
  });

  await check('管理者の月次シフト表：休業・不在・一部だけの印', async () => {
    const r = await km(page, 'x129AdmLock({t:"年末年始休業",w:"休業",o:[]},0)+"|"+x129AdmLock({t:"テストA・テストB 不在",w:"不在",o:[]},1)+"|"+x129AdmLock({t:"年末年始休業",w:"休業",o:["13:00-22:00"]},2)');
    assert.match(r, /🏢 年末年始休業/);
    assert.match(r, /🔕 テストA・テストB 不在（シフト不可）.*出勤が入っています/);
    assert.match(r, /⏰ 13:00〜22:00 のみ/);
  });

  await check('ホーム：休業の最後の日（1/4）は「本日は 13:00 から営業です」→ 13:00 を過ぎたら出さない', async () => {
    await page.clock.setFixedTime(new Date('2027-01-04T10:00:00+09:00'));
    const before = await km(page, 'x129HomeTimed(X112.cal.days[1],"2027-01-04",true)');
    assert.match(before, /本日は 13:00 から営業です/);
    await page.clock.setFixedTime(new Date('2027-01-04T13:05:00+09:00'));
    assert.equal(await km(page, 'x129HomeTimed(X112.cal.days[1],"2027-01-04",true)'), '');
    assert.equal(await km(page, 'x129HomeTimed(X112.cal.days[1],"2026-12-30",true)'), null);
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

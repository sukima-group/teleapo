// 管理画面の「👂 聞く・💬 ささやく」（ライブ）と「💾 録音の保存先」「🗓 会社の休業日」（設定）を、本物のブラウザー（Chrome）で確かめる。
//   node test-e2e/console-coach.e2e.mjs [Chrome の場所]
// 架空のデータだけを使う（実在の名前は使わない）。E2E_DOCS にフォルダを入れると、説明書用の画面を残す
import assert from 'node:assert/strict';
import { startEngine, fullSetup, until, sleep } from '../test/helpers.js';

const CHROME = process.argv[2] || '/usr/bin/google-chrome';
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
async function check(name, fn) {
  try { await fn(); pass++; results.push(`✅ ${name}`); } catch (e) { fail++; results.push(`❌ ${name}\n   ${String(e.message).split('\n').slice(0, 6).join('\n   ')}`); }
}

const E = await startEngine();
const { con, agent, ag } = await fullSetup(E.base);
await ag.listen();
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--no-proxy-server', '--host-resolver-rules=MAP script.google.com 127.0.0.1:9'] });   // v129: 本物の GAS へは送らない（v130: プロキシの設定があっても使わない）
const errors = [];
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${E.base}/`);
  await page.fill('input[type=email]', 'owner@example.com');
  await page.fill('input[type=password]', 'Owner-pass-1234');
  await page.keyboard.press('Enter');

  await check('ライブのアポインターのカードに「👂 聞く・💬 ささやく」が出る', async () => {
    await page.waitForSelector(`[data-coach="${agent.id}"]`, { timeout: 15000 });
  });

  await check('文字起こしが届くと、カードに「📝 文字起こし中」が出て、開いた画面に会話が流れる', async () => {
    await ag.post('/api/agent/live/transcript', { reset: true, lines: [{ t: 3, text: 'お世話になっております、川嶋メソッドの山田です' }], interim: '' });
    await page.waitForSelector('.agent .coachrow .badge', { timeout: 8000 });
    assert.ok((await page.innerText('.agent .coachrow')).includes('文字起こし中'));
    await page.click(`[data-coach="${agent.id}"]`);
    await page.waitForSelector('#coachTx', { timeout: 8000 });
    await until(async () => (await page.innerText('#coachTx')).includes('川嶋メソッドの山田です'), 8000);
    // 開いているあいだに届いた行・途中の文字も、そのまま流れる
    await ag.post('/api/agent/live/transcript', { lines: [{ t: 9, text: '介護の人材の件で、お電話しました' }], interim: 'ご担当の' });
    await until(async () => { const t = await page.innerText('#coachTx'); return t.includes('お電話しました') && t.includes('ご担当の'); }, 8000);
    assert.ok((await page.innerText('#coachTx')).includes('0:09'));
  });

  await check('ささやく：打った文字がアプリに届き、「了解」で ✅ が付く', async () => {
    await page.click('text=日程は2択で');
    assert.equal(await page.inputValue('#coachIn'), '日程は2択で');
    await page.fill('#coachIn', '日程は2択で（来週の火曜か木曜）');
    await page.click('#coachSend');
    const got = await ag.waitFor('whisper', (d) => d.text === '日程は2択で（来週の火曜か木曜）', 8000);
    await until(async () => (await page.innerText('.modal')).includes('📨 届いた'), 8000);
    if (process.env.E2E_DOCS) { await sleep(300); await page.locator('.modal').screenshot({ path: `${process.env.E2E_DOCS}/console-06-coach.png` }); }
    await ag.post('/api/agent/whisper/ack', { id: got.id });
    await until(async () => (await page.innerText('.modal')).includes('✅ 了解'), 8000);
    assert.equal(await page.inputValue('#coachIn'), '');
  });

  await check('Enter でも送れる。アプリが閉じているときは「届きませんでした」と出る', async () => {
    ag.close();
    await until(async () => E.ctx.hub.count(`agent:${agent.id}`) === 0, 8000);
    await page.fill('#coachIn', 'ゆっくり・はっきり');
    await page.press('#coachIn', 'Enter');
    await until(async () => (await page.innerText('.modal')).includes('届きませんでした'), 8000);
  });

  await check('閉じると、ライブの画面に戻る。ページのエラーが無い', async () => {
    await page.click('.modal button:has-text("閉じる")');
    await until(async () => (await page.$('#coachTx')) === null, 5000);
    assert.deepEqual(errors, []);
  });

  await check('通話のキーワード：「責任者」が出たら、ライブに 🚨 の知らせ →「👂 聞く」で開ける', async () => {
    await ag.post('/api/agent/live/transcript', { lines: [{ t: 30, text: '責任者の方に代わってもらえますか' }] });
    await page.waitForSelector('#kwAlerts', { timeout: 8000 });
    const t = await page.innerText('#kwAlerts');
    assert.ok(t.includes('責任者') && t.includes('山田花子') && t.includes('代わってもらえますか'), t);
    if (process.env.E2E_DOCS) { await sleep(200); await page.locator('#kwAlerts').screenshot({ path: `${process.env.E2E_DOCS}/console-08-keyword.png` }); }
    await page.click(`[data-kwlisten="${agent.id}"]`);
    await page.waitForSelector('#coachTx', { timeout: 8000 });
    await page.click('.modal button:has-text("閉じる")');
    await until(async () => (await page.$('#coachTx')) === null, 5000);
  });

  // ───────────────── 録音の保存先（パソコンの外付け HDD） ─────────────────
  await check('設定：「💾 録音の保存先」に、保存先のフォルダ（初期）と、設定ファイルのダウンロードが出る', async () => {
    await page.goto(`${E.base}/#/settings`);
    await page.waitForSelector('#archiveCard', { timeout: 10000 });
    assert.equal(await page.inputValue('#archFolder'), 'E:\\a_アポインター音声\\ｈ_架電ログ');
    assert.equal(await page.getAttribute('#archiveCard a[download]', 'href'), '/archive/setup.cmd');
    assert.ok((await page.innerText('#archiveCard')).includes('まだパソコンをつないでいません'));
    assert.ok((await page.inputValue('#coachWords')).includes('責任者'), '通話のキーワードの知らせの言葉も出る');
  });
  let pcToken = null;
  await check('「🔗 パソコンをつなぐ」→ コードが出る → パソコンがつなぐ → 名前・フォルダ OK・空きが出る', async () => {
    await page.click('#archCode');
    await page.waitForSelector('#archCodeVal', { timeout: 8000 });
    const code = (await page.innerText('#archCodeVal')).trim();
    assert.match(code, /^[A-Z2-9]{8}$/);
    const r = await fetch(`${E.base}/api/pc/link`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: '事務所のパソコン' }) }).then((x) => x.json());
    pcToken = r.token;
    await fetch(`${E.base}/api/pc/heartbeat`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${pcToken}` }, body: JSON.stringify({ folder: r.folder, folderOk: true, freeBytes: 812 * 1024 ** 3, version: '1.0.0' }) });
    await page.goto(`${E.base}/#/live`); await page.goto(`${E.base}/#/settings`);
    await until(async () => (await page.innerText('#archiveCard')).includes('事務所のパソコン'), 8000);
    const t = await page.innerText('#archiveCard');
    assert.ok(t.includes('フォルダ OK') && t.includes('空き 812.0GB'), t);
    if (process.env.E2E_DOCS) { await sleep(300); await page.locator('#archiveCard').screenshot({ path: `${process.env.E2E_DOCS}/console-07-archive.png` }); }
  });
  await check('保存先のフォルダを変えて保存できる。解除すると、そのパソコンは使えなくなる', async () => {
    await page.fill('#archFolder', 'F:\\録音\\架電ログ');
    await page.click('#archiveCard button:has-text("保存")');
    await until(async () => (await E.ctx.settings.get('archive')).folder === 'F:\\録音\\架電ログ', 8000);
    await page.click('#archiveCard button:has-text("解除")');
    await page.click('#archiveCard button:has-text("本当に解除")');
    await until(async () => (await page.innerText('#archiveCard')).includes('まだパソコンをつないでいません'), 8000);
    const res = await fetch(`${E.base}/api/pc/pending`, { headers: { Authorization: `Bearer ${pcToken}` } });
    assert.equal(res.status, 401);
    assert.deepEqual(errors, []);
  });
  // ───────────────── v129：会社の休業日（SIM で発信しない） ─────────────────
  await check('設定：「🗓 会社の休業日」→ 今すぐ読み直す → GAS（まね）の休業の日・時間が一覧に出る', async () => {
    const day = (n) => new Date(Date.now() + 9 * 3600000 + n * 86400000).toISOString().slice(0, 10);
    const days = { [day(3)]: { t: 'テスト休業', c: [[0, 1440]] }, [day(5)]: { t: 'テスト年始', c: [[0, 900]] } };
    E.ctx.calendar.fetch = async () => new Response(JSON.stringify({ status: 'ok', handled: true, cal: { v: 'e2e', from: day(-1), to: day(120), days } }), { headers: { 'Content-Type': 'application/json' } });
    await page.goto(`${E.base}/#/live`); await page.goto(`${E.base}/#/settings`);
    await page.waitForSelector('#calCard', { timeout: 10000 });
    await until(async () => (await page.innerText('#calCard')).includes('まだ読めていません'), 8000);   // カードの中身（設定の読み込み）が出るまで待つ（v131）
    await page.click('#calReload');
    // 祝日だけの一覧は、読み直す前から出ている。読み直しが終わって、休業の日が入るまで待つ
    await until(async () => (await page.innerText('#calCard')).includes('テスト休業'), 8000);
    const t = await page.innerText('#calDays');
    assert.ok(t.includes('テスト休業') && t.includes('終日') && t.includes('テスト年始') && t.includes('00:00〜15:00'), t);
    assert.ok((await page.innerText('#calSrc')).includes('休業の日 2日'));
    assert.ok((await page.innerText('#calNow')).includes('いまは発信できます'));
    if (process.env.E2E_DOCS) { await sleep(300); await page.locator('#calForm').screenshot({ path: `${process.env.E2E_DOCS}/console-09-closures.png` }); }
    await page.click('#calCard label:has-text("祝日も発信しない") input');
    await page.click('#calForm button:has-text("保存")');
    await until(async () => (await E.ctx.settings.get('calendar')).blockHolidays === true, 8000);
    assert.deepEqual(errors, []);
  });
  await context.close();
} finally {
  for (const r of results) console.log(r);
  console.log(`\n${pass} / ${pass + fail} 合格`);
  await browser.close().catch(() => {});
  await E.stop().catch(() => {});
  process.exit(fail ? 1 : 0);
}

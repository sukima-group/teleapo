// 管理画面（ライブ）の「👂 聞く・💬 ささやく」を、本物のブラウザー（Chrome）で確かめる。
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
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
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
  await context.close();
} finally {
  for (const r of results) console.log(r);
  console.log(`\n${pass} / ${pass + fail} 合格`);
  await browser.close().catch(() => {});
  await E.stop().catch(() => {});
  process.exit(fail ? 1 : 0);
}

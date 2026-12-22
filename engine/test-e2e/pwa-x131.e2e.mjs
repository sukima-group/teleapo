// v131 のアプリ（index.html）：ほかの人の数字を見せない・きょうの自分・つらい電話の記録・SV に相談と返事・ひと休み（オートコールを止める）・
// お手本の通話・本人の確認・管理者（返事・声をかける目安・クロス集計・設定）を、本物のブラウザー（Chrome）で確かめる。
// GAS（Google Apps Script）は、ブラウザーの中でまねる（本物には送らない）。時計は 2026-12-22 15:00（日本時間）。データはすべて架空。
// 使い方: node engine/test-e2e/pwa-x131.e2e.mjs [リポジトリのフォルダ] [Chrome の場所]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(process.argv[2] || path.join(here, '../..'));
const HTML = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
const GAS_VER = (HTML.match(/var GAS_REQUIRED="(v\d+)"/) || [])[1] || 'v131';
const APP_VER = (HTML.match(/var APP_VERSION="(v\d+)"/) || [])[1] || 'v131';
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
    if (CUR && process.env.E2E_SHOTS) { try { await CUR.screenshot({ path: `${process.env.E2E_SHOTS}/x131-fail-${fail}.png`, fullPage: true }); } catch { /* 何もしない */ } }
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 説明の画像（E2E_DOCS を付けたときだけ）。撮る間は、画面の描き直しを止める
async function shot(page, name, sel) {
  if (!process.env.E2E_DOCS) return;
  const file = `${process.env.E2E_DOCS}/${name}.png`;
  try {
    await page.evaluate(() => window.__km('(function(){toast=null;lastSaved=null;render();window.__r0=render;render=function(){};return true})()'));
    await sleep(500);
    if (sel) { const l = page.locator(sel).first(); await l.scrollIntoViewIfNeeded(); await l.screenshot({ path: file, timeout: 8000 }); } else await page.screenshot({ path: file });
  } catch (e) { results.push(`   （画像 ${name} は撮れませんでした：${String(e.message).split('\n')[0]}）`); } finally {
    await page.evaluate(() => window.__km('(function(){render=window.__r0;render();return true})()'));
  }
}
async function until(fn, ms = 8000, step = 80) { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(step); } throw new Error('until: timeout ' + String(fn).slice(0, 140)); }

const NOW = new Date('2026-12-22T15:00:00+09:00');
const T = (iso) => Date.parse(iso);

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

// 本物の GAS には、どの経路でも送らない
const NO_REAL_GAS = '--host-resolver-rules=MAP script.google.com 127.0.0.1:9, MAP script.googleusercontent.com 127.0.0.1:9, MAP *.googleusercontent.com 127.0.0.1:9';
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--no-proxy-server', NO_REAL_GAS] });

// ───── お手本の通話の音（WAV・3分20秒。まねのサーバーが2回に分けて渡す） ─────
function wav(sec) {
  const sr = 8000, n = sr * sec, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 6) * 3000), 44 + i * 2);
  return b;
}
const AUDIO = wav(200), CHUNK = 3 * 1024 * 1024;

// ───── GAS のまね ─────
const ROSTER = [{ pin: '101', name: '山田花子' }, { pin: '103', name: 'テスト二郎' }, { pin: '114', name: 'テスト三郎' }];
const CFG = () => ({ care: true, mail: true, restOn: true, restRefuse: 6, restMin: 90, calm: [], policyOn: false, policy: '', policyAt: 0 });
const SRV = {
  old: false, selfFail: false, offline: false, care: [], notices: [], nt: '', cfg: CFG(), models: [], self: { mode: 'watch' }, said: [], calls: [],
  // 前の版（v128〜v130）のサーバーが返していた「いまの1位」。アプリは、これを取りに行かない
  rank: { v128: true, team: 'テストチーム', top: [{ name: 'テスト二郎', pin: '103', resultCount: 87 }], me: { name: '山田花子', pin: '101', resultCount: 9 } },
};
const caseOf = (c) => ({ id: c.id, at: c.at, kind: c.kind, cls: c.cls, clsName: c.clsName, text: c.text, company: c.company, want: c.want, state: c.state, reply: c.reply, replyAt: c.replyAt || 0 });
const CLS = { voice: 'どなり声・ひどい言葉', threat: 'おどし', persist: 'しつこい・長く引きとめられた', sexual: '性的なことば', insult: '人格を傷つける言葉・差別', other: 'そのほか', talk: 'トークのこと', feel: '気持ち・体調のこと', shift: 'シフト・休みのこと', list: 'リスト・案件のこと' };
const WANT = { app: 'アプリに返事がほしい', call: '電話で話したい', none: '聞いてほしいだけ（返事はいらない）' };
let clockNow = NOW.getTime();
function gas(b) {
  const base = { status: 'ok', handled: true, gasVersion: GAS_VER, version: GAS_VER, features: [], serverTime: new Date(clockNow).toISOString() };
  const R = (result) => ({ ...base, result });
  const V131 = ['care_add', 'care_mine', 'notice_get', 'care_admin', 'cross_tab', 'self_admin', 'v131_cfg', 'model_list', 'model_get', 'model_admin'];
  if (SRV.old && V131.includes(b.type)) return { status: 'ok', handled: false, type: b.type, gasVersion: 'v130' };
  switch (b.type) {
    case 'fetch_state': {
      if (SRV.selfFail) return { status: 'error', handled: true, code: 'self_auth', type: b.type, message: '暗証番号の確認ができませんでした。もう一度ログインしてください' };
      if (SRV.old) return base;
      const pub = SRV.models.filter((m) => m.on);
      return { ...base, v131: { v: 131, cfg: { care: SRV.cfg.care, restOn: SRV.cfg.restOn, restRefuse: SRV.cfg.restRefuse, restMin: SRV.cfg.restMin, calm: SRV.cfg.calm.includes(b.pin) }, ...(SRV.cfg.policyOn ? { policy: { text: SRV.cfg.policy, at: 1 } } : {}), ...(pub.length ? { model: { n: pub.length, at: clockNow } } : {}) } };
    }
    case 'fetch_rank': return R(SRV.rank);
    case 'status_update': return { ...base, nt: SRV.nt };
    case 'auth_status': return { status: 'ok', registered: true, deleted: false };
    case 'auth_check': return { status: 'ok', ok: true };
    case 'care_add': {
      const c = { id: 'CR' + (SRV.care.length + 1), at: clockNow, pin: b.pin, name: '山田花子', kind: b.kind, cls: b.cls, clsName: CLS[b.cls], text: b.text, company: b.company || '', phone: b.phone || '', num: b.num === 'ng' ? 'もうかけない（NG リスト）' : 'そのまま', want: b.want, wantName: WANT[b.want], state: '未対応', reply: '' };
      SRV.care.unshift(c); return R({ ok: true, id: c.id, at: c.at, mail: true });
    }
    case 'care_mine': return R({ ok: true, items: SRV.care.filter((c) => c.pin === b.pin).map(caseOf) });
    case 'notice_get': return R({ ok: true, notices: SRV.notices.filter((n) => !n.read) });
    case 'notice_read': SRV.notices.forEach((n) => { if (n.id === b.id || (b.ids || []).includes(n.id)) n.read = true; }); return R({ ok: true });
    case 'model_list': return R({ ok: true, items: SRV.models.filter((m) => m.on).map((m) => ({ id: m.id, title: m.title, point: m.point, scene: m.sceneName, size: AUDIO.length, at: clockNow, mine: false, heard: !!m.heardN })) });
    case 'model_get': {
      const m = SRV.models.find((x) => x.id === b.id); if (!m) return R({ ok: false, code: 'gone', message: 'このお手本は、もう公開されていません。一覧を読み直してください' });
      const off = Number(b.offset) || 0, n = Math.min(CHUNK, AUDIO.length - off); if (!off && b.pin) m.heardN = (m.heardN || 0) + 1;
      return R({ ok: true, id: m.id, offset: off, n, size: AUDIO.length, eof: off + n >= AUDIO.length, mime: 'audio/wav', b64: AUDIO.subarray(off, off + n).toString('base64') });
    }
    // ここから管理者
    case 'care_admin': {
      if (b.action === 'list') return R({ ok: true, now: clockNow, open: SRV.care.filter((c) => c.state !== '対応済'), closed: SRV.care.filter((c) => c.state === '対応済'), months: { '2026-12': { hard: SRV.care.filter((c) => c.kind === 'hard').length, ask: SRV.care.filter((c) => c.kind === 'ask').length, cls: {} } }, cfg: SRV.cfg, draft: '■ 会社の方針\nつらい電話から、働く人を守ります。\n\n■ 電話を切って大丈夫です\n・どなり声が続くとき', hard: {}, ask: {}, want: WANT, roster: ROSTER });
      if (b.action === 'reply') { const c = SRV.care.find((x) => x.id === b.id); c.reply = b.text; c.replyAt = clockNow; c.state = b.done ? '対応済' : '対応中'; const id = 'NT' + (SRV.notices.length + 1); SRV.notices.push({ id, kind: '相談の返事', title: '相談に、返事が届きました', body: 'アプリの「これまで・返事」で読めます', ref: 'care:' + c.id, at: '12/22 15:00' }); SRV.nt = id; return R({ ok: true, id: c.id }); }
      if (b.action === 'state') { SRV.care.find((x) => x.id === b.id).state = b.state; return R({ ok: true }); }
      if (b.action === 'rec') return R({ ok: true, found: true, url: 'https://drive.google.com/file/d/AAAAAAAAAAAAAAAAAAAAAAAAAAAA/view', name: '通話録音.m4a', message: '' });
      if (b.action === 'say') { const id = 'NT' + (SRV.notices.length + 1); SRV.notices.push({ id, kind: 'ひとこと', title: 'SV から、ひとこと', body: b.text, ref: 'say', at: '12/22 15:01' }); SRV.nt = id; SRV.said.push(b); return R({ ok: true, id }); }
      if (b.action === 'board') return R({ ok: true, at: clockNow, today: '2026-12-22', restRefuse: 6, people: [
        { pin: '101', name: '山田花子', today: { n: 9, contacts: 9, appo: 0, first: '13:00', last: '14:55', cph: 6 }, base: 12, lastDay: '2026-12-21', sig: [{ k: 'ask', t: '✋ 相談が 1件、返事を待っています' }, { k: 'streak', t: 'お断りが 7件 続きました（13:40〜14:55）' }], good: [], w: 100.6, said: null },
        { pin: '103', name: 'テスト二郎', today: { n: 87, contacts: 30, appo: 2, first: '9:00', last: '14:58', cph: 15 }, base: 14, lastDay: '2026-12-21', sig: [], good: ['🎯 きょう、アポが 2件 取れました'], w: 0, said: null },
        { pin: '114', name: 'テスト三郎', today: null, base: null, lastDay: '2026-12-18', sig: [], good: [], w: 0, said: null }] });
      return R({ ok: false, message: '?' });
    }
    case 'cross_tab': {
      const cols = b.col === 'result' ? ['アポ', '断り', '不在'] : ['9時台', '10時台', '11時台'], rows = b.row === 'dow' ? ['月', '火'] : ['9時台', '10時台'];
      const cells = rows.map((r, i) => cols.map((c, j) => (i === 1 && j === 0 ? null : [12 + i * 10 + j, 6 + i, j === 0 ? 1 : 0, 300 + i * 60])));
      const sum = (L) => L.filter(Boolean).reduce((a, x) => a.map((v, k) => v + x[k]), [0, 0, 0, 0]);
      return R({ ok: true, rows: rows.map((k, i) => ({ k, t: sum(cells[i]) })), cols: cols.map((k, j) => ({ k, t: sum(cells.map((r) => r[j])) })), cells, total: sum(cells.flat()), from: '2026-11-23', to: '2026-12-22', row: b.row, col: b.col, dims: { hour: '時間帯', result: '結果', dow: '曜日', project: '案件' }, at: clockNow, capped: false, projects: ['テスト案件'] });
    }
    case 'self_admin': {
      if (b.action === 'set') SRV.self.mode = b.mode;
      return R({ ok: true, mode: SRV.self.mode, manual: b.action === 'set', auto: false, since: clockNow - 3600000, at: clockNow, ready: false, waited: false, bad: SRV.self.mode === 'strict' ? [] : ['テスト三郎'], now: clockNow,
        people: [{ pin: '101', name: '山田花子', ok: clockNow - 60000, no: 0, ng: 0, unset: 0, app: 'v131' }, { pin: '103', name: 'テスト二郎', ok: 0, no: 0, ng: 0, unset: clockNow, app: '' }, { pin: '114', name: 'テスト三郎', ok: 0, no: clockNow - 60000, ng: 0, unset: 0, app: 'v130' }] });
    }
    case 'v131_cfg': { if (b.action === 'set') { SRV.cfg = { ...SRV.cfg, ...b.values, restRefuse: Number(b.values.restRefuse), restMin: Number(b.values.restMin) }; } return R({ ok: true, cfg: SRV.cfg, draft: '' }); }
    case 'model_admin': {
      const SC = { open: '受付・はじめの一言', talk: '担当者との会話', answer: '質問への答え方', objection: '断られたあと', close: '日時を決めるところ', all: '通話の全体' };
      if (b.action === 'list') return R({ ok: true, now: clockNow, scenes: SC, max: 30, items: SRV.models.map((m) => ({ ...m, size: AUDIO.length, at: clockNow, heard: m.heardN ? [{ name: '山田花子', n: m.heardN, at: clockNow }] : [] })) });
      if (b.action === 'add') { if (!b.title) return R({ ok: false, code: 'title', message: '題を入れてください' }); if (b.agreed !== true) return R({ ok: false, code: 'consent', message: '話している本人の了解をもらってから、登録してください' }); SRV.models.push({ id: 'MD' + (SRV.models.length + 1), title: b.title, point: b.point, scene: b.scene, sceneName: SC[b.scene], on: b.on !== false, who: (ROSTER.find((r) => r.pin === b.who) || {}).name || '', pin: b.who }); return R({ ok: true, id: 'MD1' }); }
      if (b.action === 'set') { Object.assign(SRV.models.find((m) => m.id === b.id), b.on === undefined ? {} : { on: b.on }, b.title ? { title: b.title, point: b.point } : {}); return R({ ok: true }); }
      if (b.action === 'del') { SRV.models = SRV.models.filter((m) => m.id !== b.id); return R({ ok: true }); }
      return R({ ok: false });
    }
    case 'apo_rec_admin': return R({ ok: true, auto: true, days: 1, counts: { total: 1, auto: 1, app: 0, gmail: 0, wait: 0, none: 0, sent: 1 }, items: [{ apoId: 'a3', at: clockNow - 3600000, who: 'テスト二郎', company: 'テスト自動社', state: 'auto', sentAt: '12/22 14:04', url: 'https://drive.google.com/file/d/BBBBBBBBBBBBBBBBBBBBBBBBBBBB/view' }] });
    case 'kpi_summary': return R({ members: [], days: 7 });
    default: return base;
  }
}
// 前の5日の架電（本人）と、きょうの架電
const hist = [];
const call = (d, m, r, s, extra = {}) => { const hh = String(Math.floor(m / 60)).padStart(2, '0'), mm = String(m % 60).padStart(2, '0'), id = T(`${d}T${hh}:${mm}:20+09:00`); return { id, at: id, u: 's101', co: `テスト${d.slice(-2)}-${m}`, pe: '', ph: '03-' + String(1000 + (m % 1000)) + '-' + d.slice(-2) + '10', r, dur: `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`, s, ck: '0/9', bs: 'なし', bsArr: [], endStep: '', out: '', memo: '', d, tm: `${hh}:${mm}`, i: 0, ...extra }; };
const today = [[785, 'cb', 95], [795, 'absent', 0], [805, 'refused', 40], [815, 'refused', 35], [825, 'absent', 0], [835, 'refused', 20], [845, 'refused', 50], [855, 'refused', 31], [870, 'refused', 22], [890, 'refused', 45]].map(([m, r, s]) => call('2026-12-22', m, r, s));
const DAYS = ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21'];
DAYS.forEach((d) => { for (let i = 0; i < 24; i++) hist.push(call(d, 780 + i * 10, i % 3 ? 'absent' : 'refused', i % 3 ? 0 : 40)); });
const HIST = today.concat(hist).sort((a, b) => b.id - a.id);
const ATT = { '2026-12-22': { ci: '13:00' } }; DAYS.forEach((d) => { ATT[d] = { ci: '13:00', co: '17:00' }; });

async function newApp({ mobile = true, seed = {} } = {}) {
  const context = await browser.newContext(mobile ? { userAgent: 'Mozilla/5.0 (Linux; Android 15; SM-A256E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
    viewport: { width: 400, height: 860 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo', hasTouch: true, isMobile: true, serviceWorkers: 'block' }
    : { viewport: { width: 1040, height: 900 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo', serviceWorkers: 'block' });
  await context.clock.install({ time: new Date(clockNow) });
  await context.route('https://script.google.com/**', async (route) => {
    let body = {};
    try { body = JSON.parse(route.request().postData() || '{}'); } catch { /* GET */ }
    SRV.calls.push(body);
    if (SRV.offline) return route.abort();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(gas(body)) });
  });
  await context.route(/googleapis|gstatic/, (r) => r.abort());
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'sendBeacon', { configurable: true, value(url, data) { try { fetch(url, { method: 'POST', body: data, keepalive: true }).catch(() => {}); return true; } catch { return false; } } });
  });
  const page = await context.newPage();
  const errors = [], tels = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  await page.addInitScript(({ appVer, H, A, S }) => {
    // 電話アプリは開かない（tel: を押したことだけ、数える）
    window.__tels = [];
    document.addEventListener('click', (e) => { const a = e.target && e.target.closest && e.target.closest('a[href^="tel:"]'); if (a) { window.__tels.push(a.getAttribute('href')); e.preventDefault(); } }, true);
    if (sessionStorage.getItem('__seeded')) return;
    sessionStorage.setItem('__seeded', '1');
    const put = (k, v) => localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
    put('deviceId', 'dev-e2e'); put('app_ver', appVer);
    put('session', { id: 's101', pin: '101', at: Date.now(), dev: 'dev-e2e' });
    put('authHash-101', JSON.stringify('hash-e2e'));
    put('l-s101', Array.from({ length: 12 }, (_, i) => [`テスト介護センター${i + 1}`, `03-1111-${2200 + i}`, '施設長', '東京都新宿区1-1-1', i + 2, 'L1']));
    put('c-s101', { co: 0, ph: 1, pe: 2, ad: 3, src: 4, lid: 5 });
    put('h-s101', H); put('at-s101', A);
    Object.keys(S).forEach((k) => put(k, S[k]));
  }, { appVer: APP_VER, H: HIST, A: ATT, S: seed });
  await page.goto(`${WEB}/index.html`);
  await page.waitForFunction(() => typeof window.__km === 'function', null, { timeout: 15000 });
  return { context, page, errors, tels };
}
const km = (page, s) => page.evaluate((x) => window.__km(x), s);
const text = (page, sel = 'body') => page.locator(sel).first().innerText();
// 画面は、同期などで何度も描き直される。ボタンは、クリックの知らせを直接送って押す
const tap = (page, sel) => page.locator(sel).first().dispatchEvent('click');
const typesOf = () => SRV.calls.map((c) => c.type);
const resync = async (page) => { await km(page, '(function(){syncState.lastAuto=0;loadFromGAS(U,function(){render()},{auto:true});return true})()'); await sleep(300); };

try {
  const A = await newApp();
  const page = A.page;
  CUR = page;
  await until(async () => (await km(page, 'typeof U==="object"&&U&&U.pin')) === '101', 15000);
  await until(async () => km(page, '!!X131.cfg'), 15000);
  await km(page, '(function(){try{rwClose(true)}catch(e){}V="home";render();return true})()');

  await check(`アプリ ${APP_VER}・サーバー ${GAS_VER}：部品 x131 がある・「いまの1位」の部品は無い`, async () => {
    assert.ok(Number(APP_VER.slice(1)) >= 131);
    assert.equal(await km(page, 'typeof x131HomeStrip+"|"+typeof x131Rest+"|"+typeof x131CareCard'), 'function|function|function');
    assert.equal(await km(page, 'typeof X128+"|"+typeof fetchMyRank+"|"+typeof showRank+"|"+typeof CONFIG.RANK_TEAM'), 'undefined|undefined|undefined|undefined');
  });

  await check('ほかの人の名前・架電数・順位が、アポインターのどの画面にも出ない（取りにも行かない）', async () => {
    for (const v of ['home', 'list', 'call', 'history', 'cblist', 'appolist', 'stats', 'shift', 'pl', 'meeting', 'appo', 'home']) {
      await km(page, `(function(){V=${JSON.stringify(v)};render();return true})()`); await sleep(250);
      const t = await text(page);
      assert.deepEqual([v, t.match(/1位|2位|順位|ランキング|87件|テスト二郎|テスト三郎/g) || []], [v, []]);
    }
    assert.ok(!typesOf().includes('fetch_rank'));
    assert.equal(await page.locator('#myRankBtn').count(), 0);
  });

  await check('🌱 きょうの自分：少ない日は、くらべた言葉も数も出さない。できたことは出す', async () => {
    const t = await text(page, '#x131Self');
    assert.match(t, /架電 10件・お話しできた 8件/);
    assert.match(t, /1件ずつ、ていねいに進めれば大丈夫です/);
    assert.match(t, /30秒以上お話しできた電話 6件/);
    assert.ok(!/ゆっくり|遅|足りない|いつもの自分：|⚠/.test(t), t);
    await shot(page, 'x131-01-self', '#x131Self');
  });

  await check('🌱 きょうの自分：いつもと同じ・多い日は、いつもの自分とくらべて出す（ほかの人とは、くらべない）', async () => {
    const calc = (n) => km(page, `(function(){var h0=hist,k0=X131.sk;hist=h0.filter(function(c){return c.d!=="2026-12-22"});for(var i=0;i<${n};i++)hist.unshift({id:1766380000000+i,d:"2026-12-22",tm:(13+Math.floor(i*5/60))+":"+("0"+(i*5%60)).slice(-2),r:i%3?"absent":"refused",s:i%3?0:20,co:"x"+i,ph:"03"+i});X131.sk="";var r=x131Self();hist=h0;X131.sk="";return JSON.stringify(r)})()`).then(JSON.parse);
    const same = await calc(12), up = await calc(20);
    assert.equal(same.tone, 'same'); assert.match(same.msg, /同じくらい/); assert.equal(same.usual.n, 13);
    assert.equal(up.tone, 'up'); assert.match(up.msg, /よいペース/);
  });

  await check('目標の文：急がせる言い方をやめた（あと何件・このあと1時間に何件で届くか）', async () => {
    await km(page, '(function(){dailyTarget=30;render();return true})()');
    await until(async () => (await page.locator('#x131Goal').count()) === 1);
    assert.match(await text(page, '#x131Goal'), /目標まで あと 20件（このあと、1時間に [\d.]+件で届きます）/);
    assert.ok(!/ペースアップが必要/.test(await text(page)));
    await km(page, '(function(){dailyTarget=0;render();return true})()');
  });

  await check('本人のデータを受け取る要求に、暗証番号の確認（ah）が付く', async () => {
    const f = SRV.calls.filter((c) => c.type === 'fetch_state');
    assert.ok(f.length >= 1 && f.every((c) => c.ah === 'hash-e2e' && c.appVersion === APP_VER), JSON.stringify(f.slice(0, 2)));
  });

  await check('☕ お断りが続くと、ひと休みをすすめる。いっしょに出る「1時間のコール数」の注意は、やさしい言い方になる', async () => {
    await until(async () => (await page.locator('#x131Hint').count()) === 1);
    assert.match(await text(page, '#x131Hint'), /お断りが 7件 続きました。ひと息いれませんか？/);
    assert.match(await text(page, '#x131Hint'), /お断りは、あなたの評価ではありません/);
    const pace = await km(page, '(function(){var f=x131Pace0;x131Pace0=function(){return "<div>⚠️ 1時間のコール数が、目安の 12コールを下回っています</div>"};var h=x122PaceBanner("home");x131Pace0=f;return h})()');
    assert.match(pace, /🌿 いまは、ゆっくりのペースです/); assert.ok(!/下回って/.test(pace));
    await shot(page, 'x131-02-hint', '#x131Hint');
  });

  await check('☕ 3分休む → 秒読み・オートコールは止まる・管理者には「ひと休み」・終わると、すすめは消える', async () => {
    await km(page, '(function(){AUTO_MODE=true;AUTO_DIAL_DELAY=10;startAutoDialCountdown();return true})()');
    assert.ok(await km(page, 'autoDialEndAt>0'));
    await tap(page, '#x131Hint button[data-v="3"]');
    await until(async () => (await page.locator('#x131Rest').count()) === 1);
    assert.equal(await km(page, 'autoDialEndAt'), 0);
    assert.equal(await km(page, 'currentStatus()'), 'ひと休み');
    await until(() => SRV.calls.some((c) => c.type === 'status_update' && c.status === 'ひと休み'));
    await shot(page, 'x131-03-rest');
    await km(page, '(function(){startAutoDialCountdown();chainDialNext();return true})()');
    assert.equal(await km(page, 'autoDialEndAt'), 0, '休んでいる間は、次の発信をはじめない');
    assert.deepEqual(await page.evaluate(() => window.__tels), []);
    await A.context.clock.fastForward(181000); clockNow += 181000;
    await until(async () => /おつかれさま/.test(await text(page, '#x131Left')));
    await tap(page, '[data-x131="restEnd"]');
    await until(async () => (await page.locator('#x131Rest').count()) === 0);
    assert.ok(await km(page, 'autoDialEndAt>0'), 'オートコールは、続きから');
    assert.equal(await page.locator('#x131Hint').count(), 0);
    await km(page, '(function(){AUTO_MODE=false;cancelAutoDial();render();return true})()');
  });

  await check('☕ 「この電話のあと、3分休む」：保存しても、次の発信をしないで休む（応答なしで自動で進むときも）', async () => {
    await km(page, '(function(){localStorage.removeItem(x131RestKey());AUTO_MODE=true;AUTO_DIAL_DELAY=0;ci=0;setCallCtx(ctxOf(0));V="call";selRes=null;render();return true})()');
    await until(async () => (await page.locator('#x131CallHint').count()) === 1);
    await tap(page, '#x131CallHint [data-x131="after"]');
    await until(async () => /この電話を保存したら、3分休みます/.test(await text(page, '#x131After')));
    await km(page, '(function(){selRes="absent";saveCall();return true})()');
    await until(async () => (await page.locator('#x131Rest').count()) === 1);
    assert.deepEqual(await page.evaluate(() => window.__tels), [], '次の番号へ発信していない');
    await km(page, '(function(){AUTO_MODE=false;x131RestEnd();X131.restAfter=3;AUTO_MODE=true;AUTO_DIAL_DELAY=10;V="home";startAutoDialCountdown();return true})()');
    await until(async () => (await page.locator('#x131Rest').count()) === 1);
    assert.equal(await km(page, 'X131.restAfter'), 0);
    await km(page, '(function(){AUTO_MODE=false;x131RestEnd();cancelAutoDial();render();return true})()');
  });

  await check('😣 つらい電話：種類を選ばないと送れない・ひどい言葉は「もうかけない」がはじめから入る・電波が無くても書いた内容は残る', async () => {
    await tap(page, '#x131Strip [data-v="hard"]');
    await until(async () => (await page.locator('#x131Cls').count()) === 1);
    await tap(page, '[data-x131="send"]');
    await until(async () => /1つ選んでください/.test(await text(page, '#x131View')));
    await tap(page, '#x131Cls [data-v="persist"]'); assert.equal(await km(page, 'X131.F.ng'), false);
    await tap(page, '#x131Cls [data-v="voice"]'); assert.equal(await km(page, 'X131.F.ng'), true);
    await page.fill('#x131View textarea', '10分くらい、どなられた');
    await page.evaluate(() => document.activeElement.blur());
    await shot(page, 'x131-04-hard');
    SRV.offline = true;
    await tap(page, '[data-x131="send"]');
    await until(async () => /送れませんでした/.test(await text(page, '#x131View')), 12000);
    assert.equal(await page.locator('#x131View textarea').inputValue(), '10分くらい、どなられた');
    SRV.offline = false;
  });

  await check('😣 つらい電話：送ると SV に届き、番号は NG リストへ。休む案内と、会社の外の相談先が出る', async () => {
    await tap(page, '[data-x131="send"]');
    await until(async () => /SV に伝えました/.test(await text(page, '#x131View')), 12000);
    const c = SRV.calls.filter((x) => x.type === 'care_add').pop();
    assert.equal(c.kind, 'hard'); assert.equal(c.cls, 'voice'); assert.equal(c.num, 'ng'); assert.equal(c.ah, 'hash-e2e'); assert.ok(c.phone);
    assert.equal(await km(page, `!!isNG(${JSON.stringify(c.phone)})`), true);
    assert.match(await text(page, '#x131View'), /5分休む/); assert.match(await text(page, '#x131View'), /こころの耳/);
    await shot(page, 'x131-05-hard-sent');
    await tap(page, '[data-x131="close"]');
    await until(async () => (await page.locator('#x131View').count()) === 0);
  });

  await check('架電の画面：どなり声の言葉がメモや文字起こしにあると「つらい電話でしたか？」。残すと、結果は「断り」・メモに印', async () => {
    await km(page, '(function(){ci=1;setCallCtx(ctxOf(1));V="call";selRes=null;CT125.memo="";trText="";render();return true})()');
    assert.equal(await page.locator('#x131Rough').count(), 0);
    for (const [w, hit] of [['ふざけるな、と言われた', true], ['二度と土下座しろと', true], ['家に行くから切ります', false], ['確認しね、と方言で', false], ['会社まで行くぞ', true]]) assert.equal(await km(page, `(function(){CT125.memo=${JSON.stringify(w)};return x131Rough()})()`), hit, w);
    await km(page, '(function(){CT125.memo="ふざけるな、と言われた";render();return true})()');
    await until(async () => (await page.locator('#x131Rough').count()) === 1);
    await tap(page, '#x131Rough');
    await until(async () => (await page.locator('#x131View').count()) === 1);
    assert.match(await text(page, '#x131View select'), /いまの電話　テスト介護センター2/);
    await tap(page, '#x131Cls [data-v="threat"]'); await tap(page, '[data-x131="send"]');
    await until(async () => /SV に伝えました/.test(await text(page, '#x131View')), 12000);
    await tap(page, '[data-x131="close"]');
    assert.equal(await km(page, 'selRes'), 'refused'); assert.match(await km(page, 'CT125.memo'), /つらい電話の記録あり/);
    await km(page, '(function(){saveCall();return true})()');
    await until(async () => (await km(page, 'V')) === 'home');
    assert.match(await km(page, 'hist[0].memo'), /つらい電話の記録あり/);
  });

  await check('架電の画面で書いている・休んでいる時間は、通話の時間に入れない。ほかの電話を残したときは、いまの電話に印を付けない', async () => {
    await km(page, '(function(){ci=2;setCallCtx(ctxOf(2));V="call";selRes=null;CT125.memo="";clearInterval(tref);tsec=40;X125.acwFrom=Date.now();tref=setInterval(function(){tsec++},1000);render();return true})()');
    const n0 = SRV.care.length;
    await tap(page, '[data-x131="open"][data-v="hard"]');
    await until(async () => (await page.locator('#x131Cls').count()) === 1);
    await A.context.clock.fastForward(60000); clockNow += 60000;
    await km(page, '(function(){X131.F.call="1";X131.F.cls="other";render();return true})()');
    await tap(page, '[data-x131="send"]');
    await until(async () => /SV に伝えました/.test(await text(page, '#x131View')), 12000);
    assert.equal(SRV.care.length, n0 + 1); assert.notEqual(SRV.care[0].company, 'テスト介護センター3');
    assert.equal(await km(page, 'selRes'), null); assert.equal(await km(page, 'CT125.memo'), '');
    await tap(page, '#x131View [data-x131="rest"][data-v="5"]');
    await until(async () => (await page.locator('#x131Rest').count()) === 1);
    await A.context.clock.fastForward(301000); clockNow += 301000;
    await tap(page, '[data-x131="restEnd"]');
    await until(async () => (await page.locator('#x131Rest').count()) === 0);
    const sec = await km(page, 'tsec'), acw = await km(page, 'Math.round((Date.now()-X125.acwFrom)/1000)');
    assert.ok(sec >= 40 && sec <= 46, `通話の秒 ${sec}`); assert.ok(acw <= 8, `記録の秒 ${acw}`);
    SRV.care.shift();
    await km(page, '(function(){clearInterval(tref);clearCallCtx();V="home";render();return true})()');
  });

  await check('✋ SV に相談：書いている間は、オートコールの秒読みが止まり、閉じると続きから', async () => {
    await km(page, '(function(){AUTO_MODE=true;AUTO_DIAL_DELAY=10;startAutoDialCountdown();return true})()');
    await tap(page, '#x131Strip [data-v="ask"]');
    await until(async () => (await page.locator('#x131Cls').count()) === 1);
    assert.ok(await km(page, 'autoDialPausedRemain>0'));
    await A.context.clock.fastForward(60000); clockNow += 60000; await sleep(300);
    assert.ok(await km(page, 'autoDialPausedRemain>0'), '1分書いていても、発信しない'); assert.deepEqual(await page.evaluate(() => window.__tels), []);
    await tap(page, '#x131Cls [data-v="feel"]');
    await until(async () => /0120-565-455/.test(await text(page, '#x131View')));
    await page.fill('#x131View textarea', 'お断りが続くと、あせってしまいます');
    await shot(page, 'x131-06-ask');
    await tap(page, '[data-x131="send"]');
    await until(async () => /返事は、このアプリのホームに届きます/.test(await text(page, '#x131View')), 12000);
    await tap(page, '[data-x131="close"]');
    assert.ok(await km(page, 'autoDialPausedRemain===0&&autoDialEndAt>0'));
    await km(page, '(function(){AUTO_MODE=false;cancelAutoDial();render();return true})()');
    assert.equal(SRV.care[0].text, 'お断りが続くと、あせってしまいます');
  });

  await check('書いている間・休んでいる間は、新しい版の自動更新で読み込み直さない', async () => {
    await km(page, '(function(){V="home";render();return true})()');
    await tap(page, '#x131Strip [data-v="ask"]'); assert.equal(await km(page, 'x121UpdSafe()'), false);
    await tap(page, '[data-x131="close"]');
    await km(page, '(function(){x131Rest(3,"t");return true})()'); assert.equal(await km(page, 'x121UpdSafe()'), false);
    await km(page, '(function(){x131RestEnd();return true})()');
  });

  // ───── 管理者 ─────
  const B = await newApp({ mobile: false });
  const adm = B.page;
  await km(adm, '(function(){U="admin";admTok="t-e2e";V="admin";admLoadTop();render();return true})()');
  await check('管理者：相談・つらい電話のカードが自分で開き、内容・会社名・返事の希望が出る。録音をさがせる', async () => {
    CUR = adm;
    await until(async () => (await adm.locator('.x131Op').count()) === 3, 15000);
    const t = await text(adm, '#x131CareCard');
    assert.match(t, /お断りが続くと、あせってしまいます/); assert.match(t, /アプリに返事がほしい/); assert.match(t, /どなり声・ひどい言葉/);
    await tap(adm, '#x131CareCard [data-x131="rec"]');
    await until(async () => (await adm.locator('#x131CareCard a', { hasText: '▶ 録音を聞く' }).count()) === 1);
    assert.ok(SRV.calls.filter((c) => c.type === 'care_admin').every((c) => c.adminToken === 't-e2e'));
    await shot(adm, 'x131-07-admin-care', '#x131CareCard');
  });

  await check('管理者が返事を送る → 本人のアプリに、2分以内に届く（返事の中身は、開いて読む）', async () => {
    CUR = adm;
    const id = SRV.care.find((c) => c.kind === 'ask').id;
    await tap(adm, `[data-x131="tpl"][data-v^="${id}|"]`);
    await until(async () => (await km(adm, `X131.A.reply[${JSON.stringify(id)}]||""`)).length > 10);
    await tap(adm, `[data-x131="reply"][data-v="${id}"]`);
    await until(() => SRV.care.find((c) => c.id === id).state === '対応中');
    CUR = page;
    await A.context.clock.fastForward(125000); clockNow += 125000;
    await km(page, '(function(){sendHeartbeat(true);return true})()');
    await until(async () => (await page.locator('.x131Note').count()) === 1, 12000);
    assert.match(await text(page, '.x131Note'), /相談に、返事が届きました/);
    assert.ok(!/ありがとうございます/.test(await text(page, '.x131Note')), '返事の中身は、まだ出さない');
    await tap(page, '[data-x131="readList"]');
    await until(async () => (await page.locator('.x131Rep').count()) === 1, 12000);
    assert.match(await text(page, '.x131Rep'), /相談してくれて、ありがとうございます/);
    await tap(page, '[data-x131="close"]');
    assert.equal(await page.locator('.x131Note').count(), 0);
    await A.context.setOffline(true);   // 電波が無いとき：そのことを知らせる（「まだありません」とは出さない）
    await tap(page, '#x131Strip [data-v="list"]');
    await until(async () => /いまは電波がありません/.test(await text(page, '#x131View')));
    await tap(page, '[data-x131="close"]');
    await A.context.setOffline(false);
  });

  await check('管理者：声をかける目安（いつもとの差。順位は無い）→ ひとこと → 本人のホームへ → 読みました', async () => {
    CUR = adm;
    await tap(adm, '#x131CareCard [data-x131="board"]');
    await until(async () => (await adm.locator('.x131Bd').count()) === 2, 12000);
    const t = await text(adm, '#x131CareCard');
    assert.match(t, /お断りが 7件 続きました/); assert.match(t, /👏 🎯 きょう、アポが 2件 取れました/); assert.match(t, /いまは、とくにない人：テスト三郎/); assert.ok(!/\d位|順位/.test(t));
    await shot(adm, 'x131-08-admin-board', '#x131CareCard');
    await tap(adm, '.x131Bd[data-pin="101"] [data-x131="sayTo"]');
    await until(async () => (await adm.locator('.x131Say').count()) === 1);
    await tap(adm, '.x131Say [data-x131="sayTpl"][data-v="101|0"]');
    await until(async () => (await km(adm, 'String(X131.A.say["101"]||"")')).length > 5);
    await tap(adm, '.x131Say [data-x131="say"]');
    await until(() => SRV.said.length === 1);
    CUR = page;
    await A.context.clock.fastForward(125000); clockNow += 125000;
    await km(page, '(function(){sendHeartbeat(true);return true})()');
    await until(async () => (await page.locator('.x131Note[data-kind="ひとこと"]').count()) === 1, 12000);
    assert.match(await text(page, '.x131Note'), /少し休んでから再開で大丈夫です/);
    await shot(page, 'x131-09-say', '.x131Note');
    await tap(page, '.x131Note [data-x131="read"]');
    await until(async () => (await page.locator('.x131Note').count()) === 0);
    assert.ok(SRV.calls.some((c) => c.type === 'notice_read'));
  });

  await check('管理者：クロス集計（よく使う組み合わせ・指標を変える・もとの件数が少ないマスは、うすい字・CSV）', async () => {
    CUR = adm;
    await km(adm, '(function(){X117.adm.open.x131=true;render();return true})()');
    await until(async () => (await adm.locator('#x131CrossCard [data-x131="pre"]').count()) >= 5);
    await tap(adm, '#x131CrossCard [data-x131="pre"][data-v="1"]');
    await until(async () => (await adm.locator('#x131Tab').count()) === 1, 12000);
    assert.match(await text(adm, '#x131Tab'), /時間帯 ＼ 結果/);
    await shot(adm, 'x131-10-cross', '#x131CrossCard');
    await tap(adm, '#x131CrossCard [data-x131="met"][data-v="hit"]');
    await until(async () => /50%/.test(await text(adm, '#x131Tab')));
    await km(adm, '(function(){X131.A.X.row="hour";X131.A.X.col="hour";x131Cross();return true})()');
    await until(async () => /ちがう項目を選んでください/.test(await text(adm, '#x131CrossCard')));
    const [dl] = await Promise.all([adm.waitForEvent('download'), tap(adm, '[data-x131="csv"]')]);
    const csv = fs.readFileSync(await dl.path(), 'utf8');
    assert.match(csv, /^\ufeff"時間帯＼結果（つながった割合）","アポ","断り","不在","計"/); assert.match(csv, /"9時台","50%"/);
  });

  await check('🎧 お手本の通話：アポの録音から足す（本人の了解が要る）→ 本人のアプリで聞ける。だれの通話かは出ない', async () => {
    CUR = adm;
    await until(async () => (await adm.locator('[data-x131="mdFrom"]').count()) === 1, 12000);
    await tap(adm, '[data-x131="mdFrom"]');
    await until(async () => (await adm.locator('#x131MdForm').count()) === 1, 12000);
    assert.match(await text(adm, '#x131MdForm'), /テスト二郎・テスト自動社/);
    await km(adm, '(function(){var F=X131.A.M.form;F.title="断られたあと、もう一度質問に戻れた通話";F.point="0:40 から";F.scene="objection";F.who="103";render();return true})()');
    await tap(adm, '[data-x131="mdAdd"]');
    await until(async () => /⚠️ 話している本人の了解/.test(await text(adm, '#x131ModelCard')), 12000);
    await tap(adm, '#x131MdForm input[data-x117f="v131.A.M.form.agreed"]');
    await until(async () => km(adm, 'X131.A.M.form.agreed===true'));
    await tap(adm, '[data-x131="mdAdd"]');
    await until(async () => (await adm.locator('.x131MdA').count()) === 1, 12000);
    CUR = page;
    await resync(page);
    await until(async () => (await page.locator('#x131ModelBtn').count()) === 1, 12000);
    assert.match(await text(page, '#x131ModelBtn'), /1件[\s\S]*新しい/);
    await tap(page, '#x131ModelBtn');
    await until(async () => (await page.locator('.x131Md').count()) === 1, 12000);
    assert.ok(!/テスト二郎|テスト自動社|drive/.test(await page.locator('#x131View').innerHTML()));
    await tap(page, '[data-x131="mplay"]');
    await until(async () => (await page.locator('.x131Pl').count()) === 1, 20000);
    assert.ok(SRV.calls.filter((c) => c.type === 'model_get' && c.pin === '101').length >= 2, '分けて受け取る');
    await until(async () => km(page, 'X131.M.au.duration>199&&X131.M.au.currentTime>0.2'), 12000);
    const ct = await km(page, 'X131.M.au.currentTime');
    await km(page, '(function(){render();render();return true})()'); await sleep(700);
    assert.ok(await km(page, `!X131.M.au.paused&&X131.M.au.currentTime>${ct}`), '画面を描き直しても、止まらない');
    await tap(page, '[data-x131="fwd10"]'); assert.ok((await km(page, 'X131.M.au.currentTime')) >= 10);
    await tap(page, '[data-x131="rate"]'); assert.equal(await km(page, 'X131.M.au.playbackRate'), 1.25);
    await shot(page, 'x131-11-model');
    await tap(page, '[data-x131="close"]');
    await until(async () => km(page, 'X131.M.au.paused'));
    assert.ok(!/新しい/.test(await text(page, '#x131ModelBtn')));
  });

  await check('🛡 会社の方針：公開するまで、本人の画面に出ない → 下書き → 公開 → 本人の画面で読める', async () => {
    CUR = adm;
    assert.ok(!/会社の方針/.test(await text(page, '#x131Strip')));
    await km(adm, '(function(){X117.adm.open.s131=true;render();return true})()');
    await until(async () => /まだ公開していません/.test(await text(adm, '#x131SetCard')), 12000);
    await tap(adm, '[data-x131="draft"]');
    await until(async () => /会社の方針/.test(await adm.locator('#x131SetCard textarea').inputValue()));
    await tap(adm, '#x131SetCard input[data-x117f="v131.A.E.calm.101"]');   // 本物のチェックボックスと入力欄で変える
    await until(async () => km(adm, 'X131.A.E.calm["101"]===true'));
    await adm.evaluate(() => { const e = document.querySelector('#x131SetCard input[data-x117f="v131.A.E.restRefuse"]'); e.focus(); e.select(); });   // 入力中は、画面を作り直さない
    await adm.keyboard.type('8'); await sleep(900);
    assert.equal(await km(adm, 'X131.A.E.restRefuse'), '8');
    await adm.evaluate(() => document.activeElement.blur());
    await shot(adm, 'x131-12-settings', '#x131SetCard');
    await tap(adm, '[data-x131="pub"]');
    await until(async () => /公開しています/.test(await text(adm, '#x131SetCard')), 12000);
    assert.deepEqual([SRV.cfg.policyOn, SRV.cfg.calm, SRV.cfg.restRefuse], [true, ['101'], 8]);
    CUR = page;
    await resync(page);
    await until(async () => /会社の方針/.test(await text(page, '#x131Strip')), 12000);
    assert.equal(await km(page, 'X131.cfg.calm'), true);
    await tap(page, '#x131Strip [data-v="policy"]');
    await until(async () => /働く人を守ります/.test(await text(page, '#x131Pol')));
    await tap(page, '[data-x131="close"]');
  });

  await check('🔐 本人の確認：管理者が「必須」にする。確認できない端末は「もう一度ログイン」（端末のデータは残る）', async () => {
    CUR = adm;
    assert.match(await text(adm, '#x131SetCard'), /前の版のアプリ（v130）/); assert.match(await text(adm, '#x131SetCard'), /✅ 確認できています/);
    await tap(adm, '[data-x131="self"][data-v="strict"]');
    await until(async () => SRV.self.mode === 'strict' && /いま：必須/.test(await text(adm, '#x131SetCard')), 12000);
    CUR = page;
    const n = await km(page, 'hist.length+"|"+rows.length');
    SRV.selfFail = true; await resync(page);
    await until(async () => (await page.locator('#x131Relog').count()) === 1, 12000);
    assert.match(await text(page, '#x131Relog'), /端末に入っている架電の記録・リストは消えません/);
    assert.equal(await km(page, 'hist.length+"|"+rows.length'), n);
    SRV.selfFail = false; await resync(page);
    await until(async () => (await page.locator('#x131Relog').count()) === 0, 12000);
    SRV.selfFail = true; await resync(page); await until(async () => (await page.locator('#x131Relog').count()) === 1, 12000);
    await tap(page, '[data-x131="relog"]');
    await until(async () => (await km(page, 'V')) === 'login');
    assert.ok(await page.evaluate(() => JSON.parse(localStorage.getItem('h-s101')).length > 100));
    SRV.selfFail = false;
  });

  await check('サーバーがまだ v130 のとき：つらい電話などは出さない・ほかの画面は、これまでどおり動く', async () => {
    SRV.old = true; SRV.calls.length = 0;
    const C = await newApp({ seed: {} });
    CUR = C.page;
    await until(async () => (await km(C.page, 'typeof U==="object"&&U&&U.pin')) === '101', 15000);
    await sleep(1200);
    assert.equal(await C.page.locator('#x131Strip').count(), 0); assert.equal(await C.page.locator('#x131Self').count(), 1);
    assert.ok(!/テスト二郎|1位|87件/.test(await text(C.page))); assert.ok(!typesOf().includes('fetch_rank'));
    assert.deepEqual(C.errors, []);
    await C.context.close(); SRV.old = false;
  });

  await check('画面のエラーが出ていない（アポインター・管理者）', async () => {
    assert.deepEqual(A.errors, []); assert.deepEqual(B.errors, []);
  });
  await A.context.close(); await B.context.close();
} finally {
  await browser.close();
  web.close();
}
console.log(results.join('\n'));
console.log(`\n${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);

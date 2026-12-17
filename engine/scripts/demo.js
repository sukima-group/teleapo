// デモ：架空のデータでエンジンを起こし、端末のまねで通話を流す（画面の確認・説明用）。
// 使い方: node scripts/demo.js --port 8790
// ログイン：demo@example.com / Demo-pass-2026（すべて架空のデータです）
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/app.js';
import { DeviceSim } from '../test/sim/device-sim.js';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? [...a, [v.slice(2), arr[i + 1]]] : a), []));
const port = Number(args.port || 8790);
const dataDir = args.data || fs.mkdtempSync(path.join(os.tmpdir(), 'kmdemo-'));
const cfg = loadConfig({ DATA_DIR: dataDir, SETUP_CODE: 'DEMO-SETUP', KM_TEST: '0', ALLOWED_ORIGINS: '*' });
const quiet = { info() {}, warn() {}, error: console.error };
const app = await createApp(cfg, { log: quiet });
await new Promise((r) => app.server.listen(port, '127.0.0.1', r));
app.startWorkers();
const base = `http://127.0.0.1:${port}`;
const ctx = app.ctx;
const db = ctx.db;

// 所有者
await ctx.auth.createUser({ email: 'demo@example.com', name: 'デモ管理者', password: 'Demo-pass-2026', role: 'owner' });
await ctx.settings.set('pacing', { windowOn: false, minGapSec: 0, maxPerHour: 500 });

const NAMES = [['山田花子', '201'], ['佐藤一郎', '202'], ['鈴木美咲', '203'], ['高橋健', '204'], ['伊藤さくら', '205']];
const COS = ['ケアホームあおぞら', 'ひまわり苑', 'グループホームさくら', 'デイサービスこもれび', '特別養護老人ホーム緑風', '介護付き有料老人ホーム陽だまり', '小規模多機能ホームつばさ', 'ショートステイかえで', '訪問介護ステーション若葉', 'サービス付き高齢者向け住宅いずみ'];
const PREFS = ['東京都', '神奈川県', '埼玉県', '千葉県', '大阪府', '愛知県', '福岡県', '北海道'];
const PROJECTS = ['特定技能 介護', '特定技能 介護', 'OA機器（複合機）', '特定技能 外食'];
const AREA = { 東京都: '03', 神奈川県: '045', 埼玉県: '048', 千葉県: '043', 大阪府: '06', 愛知県: '052', 福岡県: '092', 北海道: '011' };
const rnd = (n) => Math.floor(Math.random() * n);
const pick = (a) => a[rnd(a.length)];

const agents = [];
for (const [name, pin] of NAMES) agents.push(await ctx.agents.create({ name, pin, team: pin < '204' ? '第1課' : '第3課' }));

// 過去30日の通話（分析の画面のため。時間帯・曜日・地域でつながりやすさに差をつける）
const devs = [];
for (const a of agents) {
  const d = await db.one(`insert into devices (agent_id, name, model, os, app_version, app_version_code, sims, default_slot, battery, charging, signal, network, perms, rec, last_seen_at)
    values ($1, $2, 'samsung SM-A256E', 'Android 15 (API 35)', '1.0.101', 101, $3, 0, $4, false, 3, '4G', $5, $6, now()) returning *`,
  [a.id, `${a.name}さんのGalaxy`, JSON.stringify([{ slot: 0, carrier: 'Y!mobile', number: `080${String(10000000 + rnd(89999999))}`, label: 'Y!mobile' }]), 40 + rnd(60),
    JSON.stringify({ call: true, phoneState: true, callLog: true, audio: true, sms: true, endCall: true, notify: true, battery: true, overlay: true }), JSON.stringify({ sync: true, ok: true, folder: 'Recordings/Call' })]);
  devs.push(d);
}
let n = 0;
for (let day = 29; day >= 0; day--) {
  for (const [ai, a] of agents.entries()) {
    const calls = day === 0 ? 15 + rnd(10) : 40 + rnd(40);
    for (let i = 0; i < calls; i++) {
      const hour = 9 + rnd(9);
      const pref = pick(PREFS);
      const hourBoost = (hour === 10 || hour === 14 || hour === 15) ? 0.15 : (hour === 12 ? -0.15 : 0);
      const pAns = Math.max(0.05, 0.32 + hourBoost + (pref === '北海道' ? 0.1 : 0) + (ai === 0 ? 0.05 : 0));
      const answered = Math.random() < pAns;
      const talk = answered ? 15 + rnd(240) : 0;
      const ring = answered ? 3 + rnd(15) : (Math.random() < 0.15 ? rnd(2) : 15 + rnd(30));
      const appo = answered && talk > 90 && Math.random() < 0.18;
      const res = !answered ? (ring < 3 ? 'wrong' : 'absent') : appo ? 'appo' : pick(['cb', 'refused', 'refused', 'absent', 'other']);
      const label = { appo: 'アポ獲得', cb: '再架電', absent: '不在', refused: '断り', wrong: '不通', other: 'その他' }[res];
      const minutes = rnd(60);
      const co = pick(COS);
      const num = `${AREA[pref]}${String(1000000 + rnd(8999999)).slice(0, 10 - AREA[pref].length)}`;
      await db.query(`insert into calls (uid, direction, agent_id, device_id, to_number, sim_slot, line_number, lead, project, pref, region, number_kind, state, requested_at, dial_at, ended_at,
          ring_sec, talk_sec, answered, end_reason, disposition, disposition_label, disposed_at, acw_sec, source)
        values ($1, 'out', $2, $3, $4, 0, null, $5, $6, $7, $8, 'fixed', 'ended',
          (date_trunc('day', now() at time zone 'Asia/Tokyo') - ($9 || ' days')::interval + ($10 || ' hours')::interval + ($11 || ' minutes')::interval) at time zone 'Asia/Tokyo',
          (date_trunc('day', now() at time zone 'Asia/Tokyo') - ($9 || ' days')::interval + ($10 || ' hours')::interval + ($11 || ' minutes')::interval) at time zone 'Asia/Tokyo',
          (date_trunc('day', now() at time zone 'Asia/Tokyo') - ($9 || ' days')::interval + ($10 || ' hours')::interval + ($11 || ' minutes')::interval) at time zone 'Asia/Tokyo' + ($12 || ' seconds')::interval,
          $13, $14, $15, $16, $17, $18, now(), $19, 'pwa')`,
      [`Kdemo${++n}`, a.id, devs[ai].id, num, JSON.stringify({ co, pe: pick(['施設長', '事務長', '人事のご担当', '受付']), ad: `${pref}○○市1-2-3` }), pick(PROJECTS), pref,
        { 東京都: '東京23区', 神奈川県: '関東', 埼玉県: '関東', 千葉県: '関東', 大阪府: '大阪', 愛知県: '東海・中部', 福岡県: '九州・沖縄', 北海道: '北海道・東北北部' }[pref],
        String(day), String(hour), String(minutes), String(ring + talk), ring, talk, answered, answered ? 'normal' : (ring < 3 ? 'fast_fail' : 'no_answer'), res, label, 20 + rnd(90)]);
    }
  }
}
await db.query(`delete from calls where requested_at > now()`);
console.log(`[demo] 過去30日の通話 ${n}件を入れました`);

// 実際につながっている端末（まね）で、いま動いている様子をつくる
const sims = [];
for (const a of agents.slice(0, 3)) {
  const { code } = await ctx.auth.issueLinkCode(a.id, 'device', 'demo');
  const sim = await DeviceSim.pair(base, code, { model: 'samsung SM-A256E', sims: [{ slot: 0, carrier: 'Y!mobile', number: '' }] });
  await sim.connect();
  await sim.status({ battery: 30 + rnd(60) });
  sims.push({ a, sim });
}
for (const a of agents) await ctx.agents.setPresence(a.id, 'available');
await ctx.agents.setPresence(agents[4].id, 'break', '昼休憩');

// 1人は通話中・1人は後処理中にする
sims[0].sim.scenario = { answered: true, ringMs: 200, talkMs: 600000, talkSec: 600, ringSec: 6 };
await ctx.calls.dial(sims[0].a, { to: '0312345678', lead: { co: 'ケアホームあおぞら', pe: '施設長', ad: '東京都新宿区西新宿1-1-1', project: '特定技能 介護' }, source: 'pwa' });
sims[1].sim.scenario = { answered: true, ringMs: 50, talkMs: 100, talkSec: 134, ringSec: 8 };
const c2 = await ctx.calls.dial(sims[1].a, { to: '0452223333', lead: { co: 'ひまわり苑', pe: '事務長', ad: '神奈川県横浜市西区1-2-3', project: '特定技能 介護' }, source: 'pwa' });
await new Promise((r) => setTimeout(r, 800));
// 録音（中身は無音の見本）
const silent = Buffer.concat([Buffer.from([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]), Buffer.alloc(40000, 0)]);
await sims[1].sim.uploadRecording(silent, { callId: c2.callId, fileName: '通話録音 0452223333_261217_143015.m4a' });
await db.query(`update recordings set ai = $1, ai_status = 'done', ai_at = now() where call_id = (select id from calls where uid = $2)`, [JSON.stringify({ conversation: true, counterpart: '担当者', outcome: '再架電の約束', summary: '事務長と会話。外国人の採用は検討中で、来月の理事会で方針を決めるとのこと。資料の送付を了承いただいた。', needs: ['夜勤の人手不足', '日本語での記録業務'], objections: ['いまは理事会の前で決められない'], nextAction: '来月第2週に再架電し、理事会の結果を伺う', goodPoint: '人手不足の具体的な場面を聞き出せた', improvePoint: '再架電の日時を、その場で確定させたい', sentiment: '前向き' }), c2.callId]);
// 折り返しの着信
setTimeout(() => sims[2].sim.send([{ type: 'call.incoming', localId: 'demo-in', number: '0452223333', at: Date.now() }]).catch(() => {}), 1500);
console.log(`[demo] ${base} で動いています（demo@example.com / Demo-pass-2026）`);

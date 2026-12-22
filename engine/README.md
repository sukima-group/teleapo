# SIM発信エンジン（engine/）

川嶋メソッド v127 の、スマホの SIM で発信する「SIM発信」のサーバーです。Node.js 22・ビルドなし（管理画面も Preact をそのまま配信）。
全体の説明は [../README.md](../README.md)、設計図は [../docs/v127/ARCHITECTURE.md](../docs/v127/ARCHITECTURE.md)、入れ方は [../docs/v127/SETUP.md](../docs/v127/SETUP.md)。

## 動かす

```sh
npm ci
npm start                          # PORT=8787・DATA_DIR=./.data（Postgres が無ければ PGlite）
node scripts/demo.js --port 8790   # 架空のデータ・端末のまねつき（demo@example.com / Demo-pass-2026）
npm test                           # 自動テスト（38件）
npm i --no-save playwright-core@1 && node test-e2e/pwa-x127.e2e.mjs .. /usr/bin/google-chrome   # アプリとの通しのテスト（21件）
node test-e2e/pwa-x129.e2e.mjs .. /usr/bin/google-chrome   # アプリの休業日・不在の日・一部だけの日（20件）
node test-e2e/pwa-x130.e2e.mjs .. /usr/bin/google-chrome   # アプリのアポの録音を部長へ（22件）
node test-e2e/pwa-x131.e2e.mjs .. /usr/bin/google-chrome   # アプリの、ほかの人の数字を見せない・相談・ひと休み・お手本・集計（24件）
node test/sim/device-sim.js --engine http://localhost:8787 --code ABCD2345   # 発信アプリのまね（実機が無いとき）
```

## 会社の休業日（v129）

管理者の画面（アプリ）の「🗓 会社スケジュール」で「休業（シフト登録不可）」にした日と時間は、エンジンが発信を断ります（`pacing_closed`。アプリはオートコールも止めます）。
休業の日と時間は、GAS（v129）の `cal_lock` から読みます（10分ごと。人の名前・メモ・SV不在は受け取りません）。読めないときは、前に読めた分を使います（一度も読めていなければ止めません）。
管理画面の「設定 → 🗓 会社の休業日」で、止める・止めない・祝日も止める（はじめは止めない）を変えられ、これから60日の休業の日を確かめられます。

## 環境変数

| 名前 | 初期 | 意味 |
|---|---|---|
| `PORT` | 8787（Docker は 8080・Railway は自動） | 待ち受け |
| `DATABASE_URL` | — | Postgres。無ければ `DATA_DIR/pgdata` に PGlite |
| `DATA_DIR` | `./.data`（Docker は `/data`） | 録音・APK・（PGlite の DB） |
| `SETUP_CODE` | 起動のたびに作ってログに出す | 管理画面のはじめの設定 |
| `ALLOWED_ORIGINS` | `https://sukima-group.github.io` | アプリ（PWA）の Origin（カンマ区切り） |
| `RELEASE_KEY` | — | GitHub Actions が APK を置く鍵（`X-Release-Key`） |
| `API_KEY` | — | 読み取りの API（`X-Api-Key`） |
| `PUBLIC_URL` | Railway の Public Domain | ペアリングのリンク・QR に入る URL |
| `MAX_UPLOAD_MB` | 200 | 録音・APK の大きさの上限 |
| `RAILWAY_RUN_UID` | — | Railway で Volume を付けるときは `0` |

## 中身

```
server.js            起動・終了（SIGTERM）・置き場の確認
src/app.js           部品をつなぐ・管理画面の配信（CSP）・定期の仕事
src/config.js        環境変数
src/db.js            Postgres / PGlite・移行（src/migrations.js）
src/http.js          小さなルーター・JSON・静的ファイル・Range・回数の制限・CORS・クッキー
src/hub.js           SSE（端末・アプリ・ライブの画面）
src/routes/          console（管理画面）/ agent（アプリ）/ device（発信アプリ）/ public（healthz・pair・APK・API v1）
src/services/        auth・agents・devices・calls・pacing・recordings・storage・sms・releases・gas・ai・jobs・live・analytics・settings・audit
public/              管理画面（assets/app.js・pages/*.js・lib.js・style.css）
test/                自動テスト・発信アプリのまね（test/sim）
test-e2e/            アプリ（../index.html）× エンジン × 発信アプリのまね を Chrome で
scripts/demo.js      架空のデータで動かす
Dockerfile           Railway 用（node:22-slim・USER node・/data）
```

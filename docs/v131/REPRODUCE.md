# 同じシステムを、もう一度作る手順（v131）

2026年12月22日｜スキマグループ合同会社

このリポジトリだけで、同じシステム（アプリ・サーバー・SIM発信エンジン・発信アプリ）を作り直せます。
**会社ごとの値（名簿・メール・フォルダ・報酬）は、公開していません。** 下の「伏せてある値」を入れてください。

## 部品と順番

| 順 | 部品 | 置き場 | 作り方 |
|---|---|---|---|
| 1 | サーバー（GAS） | Google Apps Script | `gas-code.txt` を1つのファイルに貼る → 伏せてある値を入れる → `setupSheets` を1回実行 → ウェブアプリとしてデプロイ（実行：自分・アクセス：全員） |
| 2 | アプリ（PWA） | GitHub Pages など、https の静的な置き場 | `index.html`・`sw.js`・`manifest.json`・`icon-*.png` を置く。`index.html` の `CONFIG.GAS_URL` を、1 のアドレスに変える |
| 3 | SIM発信エンジン | Railway（Docker） | [docs/v127/SETUP.md](../v127/SETUP.md) の1〜3。`engine/Dockerfile` を使う |
| 4 | 発信アプリ（Android） | GitHub Actions が作る | [docs/v127/SETUP.md](../v127/SETUP.md) の4〜6。署名の鍵は Secrets に入れる（リポジトリに置かない） |

版をそろえること：アプリの `GAS_REQUIRED` と、サーバーの `GAS_VERSION` が同じ版（v131）。ちがうと、アプリの上に「サーバーの版が古い」と出ます。
新しくするときは、**サーバー → アプリ** の順にします。

## 伏せてある値（`gas-code.txt` の `…_HERE`）

| 名前 | 入れるもの |
|---|---|
| `REC_AUTOSAVE_FOLDER_NOW_HERE`（3か所） | 録音の自動保存先のフォルダの番号（Google ドライブ） |
| `REC_AUTOSAVE_FOLDER_ID_HERE` | 前の保存先のフォルダの番号（無ければ、そのままでよい） |
| `STAFF…_EMAIL_HERE`（4か所） | 名簿の人のメール（無ければ、そのままでよい。空として扱う） |
| `APPO_LEDGER_SHEET_ID_HERE` | アポ台帳のスプレッドシートの番号 |
| `PAY121_SEED_HERE`・`PAY122_SEED_HERE` | 報酬の初期値（配列）。無ければ、管理画面で入れる |
| `AI124_RUBRIC_SEED_HERE` | 通話の AI 分析の物差し（配列）。無ければ、管理画面で入れる |
| `CAL129_SEED_HERE` | 会社スケジュールの初期値（配列）。無ければ、管理画面で入れる |

あわせて `CONFIG` の `SHEET_ID`（業務のスプレッドシート）・`ADMIN_SHEET_ID`（管理者用）・`ROSTER`（名簿）・`NOTIFY`（メールの宛先）を、自分の会社のものに変えます。
AI の鍵（Gemini）は、コードに書かず、スクリプト プロパティにだけ置きます。

## 同じものができたかを確かめる

```sh
# サーバー：エディタで v131SelfTest を実行 → 17件すべて合格（版ごとに v112SelfTest〜 もある）
# アプリ・エンジン：このリポジトリで（GitHub Actions も、変えるたびに同じものを動かす）
cd engine && npm ci && npm test                                                   # エンジン 38件
npm i --no-save playwright-core@1
node test-e2e/pwa-x127.e2e.mjs .. /usr/bin/google-chrome                          # アプリ × エンジン × 発信アプリのまね 21件
node test-e2e/pwa-x129.e2e.mjs .. /usr/bin/google-chrome                          # 休業日・シフト 20件
node test-e2e/pwa-x130.e2e.mjs .. /usr/bin/google-chrome                          # アポの録音を部長へ 22件
node test-e2e/pwa-x131.e2e.mjs .. /usr/bin/google-chrome                          # ほかの人の数字を見せない・相談・ひと休み・お手本・集計 24件
node test-e2e/console-coach.e2e.mjs /usr/bin/google-chrome                        # 管理画面（聞く・ささやく） 10件
```

テストは、本物のサーバー・本物の電話へは、どの経路でもつなぎません（データはすべて架空）。

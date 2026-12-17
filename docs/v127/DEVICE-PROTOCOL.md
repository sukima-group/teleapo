# エンジンと発信アプリ・アプリの約束（API）

保守する人向けです。SIM発信エンジン（`engine/`）と、発信アプリ「川嶋 SIM発信」（`android/`）・アプリ（`index.html` の x127）が、何をどう送り合うかを書きます。
全体の形は [ARCHITECTURE.md](ARCHITECTURE.md) を見てください。

- やり取りはすべて HTTPS・JSON（録音・APK のファイルだけは、本文がそのままファイル）。
- 返事のエラーは `{"error": {"code": "…", "message": "日本語の説明"}}`。`code` で分けて処理します（例：`pacing_gap`・`device_offline`）。
- 時刻はミリ秒（UNIX 時間）。端末の時計のずれは、送ったときの時刻（`sentAt`）でエンジンが直します。

## 1. 発信アプリ（端末）

### つなぐ

`POST /api/device/pair`（トークンなし・回数の制限あり）

```json
{ "code": "ABCD2345", "info": { "model": "samsung SM-A256E", "os": "Android 15 (API 35)", "appVersion": "1.0.101", "appVersionCode": 101,
  "sims": [{ "slot": 0, "subId": 1, "carrier": "Y!mobile", "number": "08012345678", "handle": "…" }] } }
```

返事：`{ "token": "dv_…", "deviceId": 12, "agent": { "id": 3, "name": "山田花子" }, "config": { … } }`

- 接続コードは、管理画面（アポインター → 端末用コード）か、アプリの「📲 発信アプリとつなぐ」（本人が10分有効のコードを出す）で作ります。1回だけ・期限つき。
- アプリは、**つなぐ前に、つなぎ先（エンジンの場所）を画面に出して、本人が「つなぐ」を押したときだけ**つなぎます。ビルドのときに `KM_ENGINE_HOSTS` を入れておくと、その場所にしかつなぎません。
- リンク：`kmdialer://pair?e=<エンジンの URL>&c=<コード>`（エンジンの `/pair?c=…` のページ・QR から開く）。

以後の要求は `Authorization: Bearer dv_…`。401 が返ったら、端末はつなぎ直しの画面に戻ります（管理者が解除した・トークンの期限）。

### 指示を受け取る（SSE）

`GET /api/device/stream`（`Accept: text/event-stream`）。切れたら少しずつ間をあけて、つなぎ直します。20秒ごとに `: ping`。

| event | data | 端末がすること |
|---|---|---|
| `config` | 設定（下の表） | 保存する。`latestApp` が新しければ「新しい版があります」と知らせる |
| `command` | `{ "cmd": "C…", "type": "dial", … , "expiresInMs": 14000 }` | 下の「指示」 |
| `revoked` | `{ "message": "…" }` | トークンを消し、つなぎ直しの画面にする |

`config` の主な中身：`recordingSync`・`logExternal`・`returnToApp`・`incomingPopup`・`defaultSlot`・`deviceName`・`agent`・`smsEnabled`・`serverTime`・`latestApp { versionCode, versionName, url, sha256 }`。

### 指示（command）

| type | 中身 | 端末がすること |
|---|---|---|
| `dial` | `callId`・`to`（数字だけ）・`slot`・`simHandle`・`label`・`bringFront` | 番号の決まり（国内の番号だけ・0570/0990/0180/国際は不可）と端末の上限を確かめ、選んだ SIM で `placeCall`。`ack` を返す |
| `hangup` | `callId` | その通話を切る（`endCall`）。`ack` |
| `sms` | `smsId`・`to`・`body`・`slot`・`subId` | 携帯の番号だけ。分割して送り、`sms.status`（sent → delivered / failed） |
| `ping` | — | `ack`（管理画面の「接続の確認」） |

- 期限（`expiresInMs`）を過ぎた指示はしません。つなぎ直したときに届く、まだ受け取っていない指示のうち、**一度届けた `dial` は、もう届けません**（発信が2回にならないように）。
- 知らない `type` は `ack {ok:false}`（「この版のアプリは対応していません」）。

### 知らせる（events）

`POST /api/device/events`

```json
{ "sentAt": 1766000000000, "events": [ { "eid": "e123", "type": "call.ended", "at": 1766000000000, "callId": "K…", "talkSec": 83, "ringSec": 7, "answered": true, "logMatched": true } ] }
```

返事：`{ "acked": ["e123"] }`。返ってきた `eid` だけを端末の控えから消します（届かなかったものは、あとで送り直す。同じ `eid` は2回処理しない）。

| type | 主な中身 | いつ |
|---|---|---|
| `ack` | `cmd`・`ok`・（失敗なら）`reason`・`error`・`callId` | 指示を受け取った／できなかった |
| `status` | `battery`・`charging`・`signal`・`network`・`sims`・`perms`・`rec`・`appVersion`・`model`・`os` | つないだとき・60秒ごと・変わったとき |
| `call.dialing` | `callId`・`slot` | 発信した |
| `call.offhook` | `callId` | 通話が始まった（呼出・会話） |
| `call.ended` | `callId`・`dialAt`・`offhookAt`・`endAt`・`talkSec`・`ringSec`・`answered`・`callLogId`・`logMatched` | 終わった。秒数は通話履歴から（番号の下9けたと時刻で見つける）。見つからなければ `logMatched:false`（エンジンは「不明」にする） |
| `call.failed` | `callId`・`reason`・`error` | 発信できなかった（許可なし・SIM なし・始まらない） |
| `call.incoming` | `localId`・`number`・`slot` | 着信した（折り返しの表示に使う） |
| `call.incoming.answered` | `localId` | 着信に出た |
| `call.incoming.ended` | `localId`・`talkSec`・`ringSec` | 着信が終わった（出なければ不在着信） |
| `call.external` | `number`・`talkSec`・`ringSec`・`dialAt`・`endAt` | このシステムを通さずにかけた通話（設定で ON のときだけ） |
| `sms.status` | `smsId`・`status`・`error` | SMS を送った・届いた・失敗 |
| `log` | `level`・`text` | 端末の記録（管理画面の「記録」で見られる） |

`rec`（録音の状態）：`{ "sync": true, "ok": true, "folder": "Recordings/Call", "lastFoundAt": …, "lastUploadAt": …, "pending": 0, "message": "…" }`

### 録音を送る

`PUT /api/device/recordings?fileName=<元の名前>&size=<バイト>&recordedAt=<ms>&callId=<通話 ID（分かれば）>`（本文＝ファイル・`Content-Type: audio/mp4` など）

- 同じ端末・同じ名前・同じ大きさのファイルは、2回保存しません（返事は前の録音）。
- `callId` が無いときは、録音の日時・番号（ファイル名の番号）で、近い通話につなぎます。
- 大きさの上限は `MAX_UPLOAD_MB`（初期200MB）。音声でないファイルは断ります。

## 2. アプリ（index.html の x127）

トークンは `Authorization: Bearer ag_…`。呼べるのは `ALLOWED_ORIGINS`（初期 `https://sukima-group.github.io`）のページからだけ。

| 要求 | 中身 | 返事・メモ |
|---|---|---|
| `POST /api/agent/link` | `{code, dryRun:true}` | **確かめるだけ**（コードは使わない）：`{preview, agent{id,name,pin}, engine{url,name,org}}`。アプリは PIN を自分のログインと見くらべ、つなぎ先を画面に出す |
| `POST /api/agent/link` | `{code, client}` | つなぐ：`{token, agent, engine}`。**PIN は送らない**（古い版は `pin` を送り、違えば `pin_mismatch`。コードは使ったことにならない） |
| `GET /api/agent/me` | — | 自分・端末・SMS のひな形・発信してよい時間 |
| `POST /api/agent/ticket` → `GET /api/agent/stream?ticket=…` | — | SSE（EventSource はヘッダーを付けられないため、60秒の入場券）。event：`me`・`call`・`device`・`incoming`・`sms` |
| `POST /api/agent/dial` | `{to, lead{co,pe,ph,ad,src,lid}, clientRef, auto, source, local}` | `{callId, state, slot, line}`。断る：`bad_number`・`blocked_number`・`dnc`・`no_device`・`device_offline`・`device_busy`・`pacing_gap`（`retryAfterSec`）・`pacing_hour`・`pacing_day`・`pacing_window` |
| `POST /api/agent/hangup` | `{callId}` | 端末へ終話の指示 |
| `POST /api/agent/dispose` | `{callId か clientRef, result, label, memo, acwSec, project}` | 結果（アポ・再架電・不在・断り・不通・その他・NG） |
| `POST /api/agent/presence` | `{state}` | 待機・休憩・オフライン など（勤怠の出勤・休憩・退勤から） |
| `GET /api/agent/lookup?number=` | — | その番号の前の通話 |
| `GET /api/agent/best-time?number=` | — | つながりやすい時間 |
| `POST /api/agent/sms` | `{to, body か template, vars, callId}` | 携帯だけ・{…} が残っていれば断る・1日の上限 |
| `POST /api/agent/device-code` | — | 本人用の端末の接続コード（10分）と、発信アプリを開くリンク（intent） |

アプリは、エンジンに届かない・発信アプリが止まっているときは、これまでどおり電話アプリ（tel:）で発信します（4秒で切りかえ）。

## 3. 外部の連携

- `GET /api/v1/calls?from=&to=&limit=`・`GET /api/v1/summary?from=&to=`：ヘッダー `X-Api-Key`（環境変数 `API_KEY`）。読み取りだけ。
- Webhook（設定 → Webhook）：`call.ended`・`call.disposed` などを POST。本文の HMAC-SHA256 を `X-KM-Signature: sha256=…` に付けます（設定した秘密の文字列で）。届かなければやり直します。
- `PUT /api/release/apk?versionCode=&versionName=`：ヘッダー `X-Release-Key`（環境変数 `RELEASE_KEY`）。GitHub Actions が APK を置きます。

## 4. 版

| 部品 | 版 |
|---|---|
| アプリ（index.html） | `APP_VERSION = "v127"`、必要な GAS は `v126`（`GAS_REQUIRED`） |
| エンジン | `1.0.0`（`/healthz` で見られる） |
| 発信アプリ | `1.0.<実行番号+100>`（GitHub Actions が付ける） |

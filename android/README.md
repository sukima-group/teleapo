# 発信アプリ「川嶋 SIM発信」（android/）

スマホの SIM で発信し、通話の状態・通話履歴（本当の秒数）・録音・着信・SMS を SIM発信エンジンへ知らせる Android アプリです。
Java・追加の部品なし（AndroidX も使わない）。Android 8.0（API 26）以上・Android 15（API 35）向け。パッケージ名 `jp.sukima.kmdialer`。

## 作り方

ふつうは **GitHub Actions「発信アプリ（APK）を作る」** が作ります（`.github/workflows/android-apk.yml`）。
署名の鍵は**リポジトリに置きません**（公開のため）。GitHub の Secrets に入れます（作り方は [../docs/v127/SETUP.md](../docs/v127/SETUP.md) の4）。

| Secrets / Variables | 意味 |
|---|---|
| `KMDIALER_KEYSTORE_B64`・`KMDIALER_KEYSTORE_PASSWORD`（必須） | 署名の鍵（PKCS#12・別名 `kmdialer`）。エンジンの管理画面「端末・SIM → 署名の鍵を作る」で作る |
| `ENGINE_URL`・`ENGINE_RELEASE_KEY` | できた APK をエンジンへ届け、各スマホに「新しい版があります」と知らせる |
| `KM_ENGINE_HOSTS`（Variable） | つないでよいエンジンの場所（カンマ区切り・`*.example.com` も可）。入れると、ほかのエンジンにはつながらない |

手元で作るとき（Android SDK 35・Gradle 8.10・JDK 17）：

```sh
gradle -p android assembleDebug          # 署名なしで試す（.debug）
gradle -p android testDebugUnitTest      # 番号の決まり（Guard）のテスト
KM_KEYSTORE=/path/release.p12 KM_KEYSTORE_PASSWORD=… gradle -p android assembleRelease
```

## 中身（app/src/main/java/jp/sukima/kmdialer/）

| ファイル | 役目 |
|---|---|
| `MainActivity` | 画面（つなぐ・許可・SIM・録音・更新・テスト発信・記録）。つなぐ前に、つなぎ先を見せて確かめる |
| `EngineService` | 常に動くサービス（通知つき）。エンジンからの指示（SSE）・端末の状態（60秒ごと）・通話の状態の受け取り |
| `CallTracker` | 発信（SIM を選んで `placeCall`）・終話・通話の状態・通話履歴の照合・着信 |
| `Guard` | このスマホを守る決まり（国内の番号だけ・0570/0990/0180/国際は不可・回数の上限・つないでよいエンジン） |
| `RecordingSync` | Galaxy の録音（Recordings/Call）を探して送る（終話の 5・20・60・180秒後と、48時間分を定期的に） |
| `SmsHelper` | SMS（分割・送った/届いた） |
| `EventQueue` | エンジンへの知らせの控え（届くまで送り直す・同じものは2回処理されない） |
| `ReturnToApp` | 通話のあと、川嶋メソッドのアプリに戻す |
| `DeviceStatus`・`Sims`・`Net`・`Prefs`・`AppLog`・`BootReceiver` | 端末の状態・SIM・通信・設定・記録・再起動のあと動かす |

エンジンとの約束は [../docs/v127/DEVICE-PROTOCOL.md](../docs/v127/DEVICE-PROTOCOL.md)。

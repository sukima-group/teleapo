package jp.sukima.kmdialer;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * アプリの画面（1枚）。部品は追加なし・コードで組み立てる。
 * つなぐ（接続コード）→ 許可 → SIM の選択 → 録音 → 動作の確認、の順に上から並べる。
 */
public class MainActivity extends Activity {
    private static final int REQ_PERMS = 10;
    private static final int NAVY = 0xFF1E1B4B, INDIGO = 0xFF4F46E5, GREEN = 0xFF059669, RED = 0xFFDC2626, AMBER = 0xFFB45309, GRAY = 0xFF64748B, BG = 0xFFEEF2FF;

    private Prefs prefs;
    private LinearLayout root;
    private TextView logView;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final Runnable tick = new Runnable() { @Override public void run() { refreshStatusOnly(); ui.postDelayed(this, 2000); } };
    private TextView statusChip;
    private String pendingEngine, pendingCode;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        BuildInfo.init(this);
        prefs = new Prefs(this);
        EngineService.createChannels(this);
        ScrollView sv = new ScrollView(this);
        sv.setBackgroundColor(BG);
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        int p = dp(14);
        root.setPadding(p, dp(18), p, dp(40));
        sv.addView(root);
        setContentView(sv);
        handleIntent(getIntent());
        render();
        if (prefs.paired() && !EngineService.isRunning()) EngineService.start(this);
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleIntent(intent);
        render();
    }

    @Override protected void onResume() {
        super.onResume();
        render();
        ui.postDelayed(tick, 2000);
        AppLog.setListener(line -> ui.post(this::refreshLog));
    }

    @Override protected void onPause() {
        super.onPause();
        ui.removeCallbacks(tick);
        AppLog.setListener(null);
    }

    /** 「kmdialer://pair?e=エンジンのURL&c=接続コード」で開かれたとき */
    private void handleIntent(Intent i) {
        if (i == null || i.getData() == null) return;
        Uri u = i.getData();
        if (!"kmdialer".equals(u.getScheme())) return;
        pendingEngine = u.getQueryParameter("e");
        pendingCode = u.getQueryParameter("c");
        // リンクで開いても、勝手にはつながない。つなぎ先を見せて、本人が「つなぐ」を押したときだけ
        if (pendingEngine != null && pendingCode != null && !prefs.paired()) {
            ui.post(() -> confirmPair(pendingEngine, pendingCode));
        }
    }

    // ───── 画面 ─────
    private void render() {
        root.removeAllViews();
        TextView h = text("川嶋 SIM発信", 22, true, NAVY);
        root.addView(h);
        root.addView(text("このスマホの SIM（携帯の番号）で、川嶋メソッドのアプリから発信します。v" + BuildInfo.versionName(), 13, false, GRAY));
        statusChip = text("", 14, true, Color.WHITE);
        statusChip.setPadding(dp(12), dp(8), dp(12), dp(8));
        root.addView(statusChip, lp(dp(10)));
        refreshStatusOnly();

        if (!prefs.paired()) renderPairing(); else renderPaired();
        renderPermissions();
        if (prefs.paired()) {
            renderSims();
            renderRecording();
            renderUpdate();
        }
        renderTestCall();
        renderLog();
    }

    private void refreshStatusOnly() {
        if (statusChip == null) return;
        boolean paired = prefs.paired();
        String st = paired ? EngineService.state() : "まだエンジンにつないでいません";
        boolean ok = paired && st.startsWith("接続中");
        statusChip.setText((ok ? "● " : "○ ") + st);
        statusChip.setBackground(round(ok ? GREEN : (paired ? AMBER : GRAY), 10));
    }

    private void renderPairing() {
        LinearLayout c = card("① エンジンにつなぐ");
        c.addView(text("管理者からもらった「接続コード」（8文字）を入れて、「つなぐ」を押します。QR を読んで開いたときは、自動でつながります。", 14, false, 0xFF334155));
        EditText url = edit("エンジンの URL（https://…）", prefs.engineUrl().isEmpty() ? (pendingEngine != null ? pendingEngine : "https://") : prefs.engineUrl(), InputType.TYPE_TEXT_VARIATION_URI);
        EditText code = edit("接続コード（例：ABCD-2345）", pendingCode != null ? pendingCode : "", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS);
        c.addView(url, lp(dp(8)));
        c.addView(code, lp(dp(8)));
        Button go = button("つなぐ", GREEN, v -> confirmPair(url.getText().toString(), code.getText().toString()));
        c.addView(go, lp(dp(10)));
    }

    private void renderPaired() {
        LinearLayout c = card("① エンジン");
        c.addView(text((prefs.agentName().isEmpty() ? "" : prefs.agentName() + " さんの端末として、") + "つながっています。", 15, true, NAVY));
        c.addView(text(prefs.engineUrl(), 12, false, GRAY));
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.addView(button("つなぎ直す", INDIGO, v -> { EngineService.stop(this); EngineService.start(this); toastLog("つなぎ直しています…"); }), weight());
        row.addView(button("接続を解除", RED, v -> confirm("この端末の接続を解除しますか？（もう一度つなぐには、新しい接続コードが要ります）", () -> {
            EngineService.stop(this);
            prefs.clearPairing();
            EventQueue.get(this).clear();
            render();
        })), weight());
        c.addView(row, lp(dp(10)));
    }

    private void renderPermissions() {
        LinearLayout c = card("② 許可（はじめに1回）");
        JSONObject p = DeviceStatus.perms(this);
        addPerm(c, "電話の発信", p.optBoolean("call"), "SIM から発信するため");
        addPerm(c, "通話の状態", p.optBoolean("phoneState"), "発信中・通話中・終話を知るため");
        addPerm(c, "通話履歴", p.optBoolean("callLog"), "会話の秒数を正確に読むため");
        addPerm(c, "録音のファイル（音声）", p.optBoolean("audio"), "Galaxy の自動録音を送るため");
        addPerm(c, "SMS の送信", p.optBoolean("sms"), "お礼・資料の案内の SMS");
        if (p.has("endCall")) addPerm(c, "通話の操作", p.optBoolean("endCall"), "パソコンの「終話」ボタンで切るため");
        if (p.has("notify")) addPerm(c, "通知", p.optBoolean("notify"), "接続中の表示・新しい版のお知らせ");
        boolean allRuntime = p.optBoolean("call") && p.optBoolean("phoneState") && p.optBoolean("callLog") && p.optBoolean("audio") && p.optBoolean("sms");
        if (!allRuntime || (p.has("endCall") && !p.optBoolean("endCall")) || (p.has("notify") && !p.optBoolean("notify"))) {
            c.addView(button("まとめて許可する", GREEN, v -> requestRuntimePerms()), lp(dp(8)));
        }
        addPerm(c, "電池の最適化から外す", p.optBoolean("battery"), "画面を消しても、つながったままにするため");
        if (!p.optBoolean("battery")) c.addView(button("電池の最適化から外す", INDIGO, v -> askBattery()), lp(dp(6)));
        addPerm(c, "他のアプリの上に表示", p.optBoolean("overlay"), "パソコンからの発信・通話のあと画面に戻すため");
        if (!p.optBoolean("overlay")) c.addView(button("「他のアプリの上に表示」を許可する", INDIGO, v -> askOverlay()), lp(dp(6)));
    }

    private void addPerm(LinearLayout c, String label, boolean ok, String why) {
        TextView t = text((ok ? "✅ " : "⚠️ ") + label + "　", 15, true, ok ? GREEN : AMBER);
        c.addView(t, lp(dp(6)));
        c.addView(text(why, 12, false, GRAY));
    }

    private void renderSims() {
        LinearLayout c = card("③ 発信に使う SIM");
        List<Sims.Sim> sims = Sims.list(this);
        if (sims.isEmpty()) { c.addView(text("SIM が見つかりません（「通話の状態」を許可すると表示されます）", 14, false, AMBER)); return; }
        c.addView(text("ふだん使う SIM を選びます。管理画面で回線ごとに決めたときは、そちらが優先されます。", 13, false, GRAY));
        RadioGroup g = new RadioGroup(this);
        int local = prefs.localSlot();
        for (Sims.Sim s : sims) {
            RadioButton rb = new RadioButton(this);
            rb.setId(View.generateViewId());
            rb.setText("SIM" + (s.slot + 1) + "：" + (s.carrier.isEmpty() ? "（名前なし）" : s.carrier) + (s.number.isEmpty() ? "" : "　" + s.number));
            rb.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            rb.setChecked(local == s.slot || (local < 0 && s == sims.get(0)));
            final int slot = s.slot;
            rb.setOnClickListener(v -> { prefs.setLocalSlot(slot); toastLog("SIM" + (slot + 1) + " を使います"); });
            g.addView(rb);
        }
        c.addView(g, lp(dp(6)));
    }

    private void renderRecording() {
        LinearLayout c = card("④ 通話の録音");
        EngineService s = EngineService.instance();
        JSONObject st = s != null ? s.recording().status() : new RecordingSync(this).status();
        boolean ok = st.optBoolean("ok");
        c.addView(text(ok ? "✅ 録音を自動で送っています" : "⚠️ " + st.optString("message", "録音の状態を確かめてください"), 15, true, ok ? GREEN : AMBER));
        c.addView(text("電話アプリ → 右上の「︙」→「設定」→「通話を録音」→「通話の自動録音」を ON（すべての通話）にしておきます。録音は通話のあと自動で送ります（アプリを閉じていても送ります）。", 13, false, 0xFF334155));
        long last = st.optLong("lastUploadAt", 0);
        if (last > 0) c.addView(text("最後に送った時刻：" + new java.text.SimpleDateFormat("M/d HH:mm", java.util.Locale.JAPAN).format(new java.util.Date(last)), 12, false, GRAY));
        c.addView(button("今すぐ探して送る", INDIGO, v -> { EngineService es = EngineService.instance(); if (es != null) { es.recording().sweep(); toastLog("録音を探しています…"); } }), lp(dp(8)));
    }

    private void renderUpdate() {
        JSONObject latest = prefs.config().optJSONObject("latestApp");
        if (latest == null || latest.optLong("versionCode", 0) <= BuildInfo.versionCode()) return;
        LinearLayout c = card("新しい版があります（" + latest.optString("versionName") + "）");
        c.addView(text("押すとダウンロードが始まります。ダウンロードしたファイルを開いて「更新」を押してください（つないだ状態はそのまま残ります）。", 13, false, 0xFF334155));
        String url = latest.optString("url", prefs.engineUrl() + "/app/latest.apk");
        if (url.startsWith("/")) url = prefs.engineUrl() + url;
        final String u = url.isEmpty() ? prefs.engineUrl() + "/app/latest.apk" : url;
        c.addView(button("新しい版を入れる", GREEN, v -> startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(u)))), lp(dp(8)));
    }

    private void renderTestCall() {
        LinearLayout c = card("⑤ 動作の確認");
        c.addView(text("自分の携帯などに1回かけて、発信できるか・通話が記録されるかを確かめます。", 13, false, 0xFF334155));
        EditText num = edit("かける番号（例：09012345678）", "", InputType.TYPE_CLASS_PHONE);
        c.addView(num, lp(dp(8)));
        c.addView(button("この番号にテスト発信", INDIGO, v -> {
            String n = Sims.digits(num.getText().toString());
            if (n.length() < 10) { toastLog("番号を正しく入れてください"); return; }
            if (checkSelfPermission(Manifest.permission.CALL_PHONE) != PackageManager.PERMISSION_GRANTED) { requestRuntimePerms(); return; }
            EngineService es = EngineService.instance();
            JSONObject cmd = new JSONObject();
            CallTracker.put(cmd, "cmd", "local-test");
            CallTracker.put(cmd, "callId", "local-test-" + System.currentTimeMillis());
            CallTracker.put(cmd, "to", n);
            CallTracker.put(cmd, "expiresInMs", 10000);
            if (es != null) es.calls().dial(cmd);
            else startActivity(new Intent(Intent.ACTION_CALL, Uri.fromParts("tel", n, null)));
        }), lp(dp(8)));
    }

    private void renderLog() {
        LinearLayout c = card("最近の記録");
        logView = text("", 11, false, 0xFF334155);
        logView.setTypeface(Typeface.MONOSPACE);
        c.addView(logView);
        refreshLog();
    }

    private void refreshLog() {
        if (logView == null) return;
        List<String> l = AppLog.recent(40);
        StringBuilder sb = new StringBuilder();
        for (int i = l.size() - 1; i >= 0; i--) sb.append(l.get(i)).append('\n');
        logView.setText(sb.length() == 0 ? "（まだありません）" : sb.toString());
    }

    // ───── つなぐ ─────
    /** つなぐ前に、つなぎ先を見せて確かめる（なりすましのエンジンに、このスマホの発信・SMS を使わせないため） */
    private void confirmPair(String engineRaw, String codeRaw) {
        String engine = engineRaw == null ? "" : engineRaw.trim().replaceAll("/+$", "");
        if (!engine.startsWith("https://") || engine.length() < 12) { toastLog("エンジンの URL は https:// から入れてください"); return; }
        String host = Guard.hostOf(engine);
        if (!Guard.engineAllowed(this, engine)) {
            new AlertDialog.Builder(this)
                    .setTitle("このエンジンには、つなげません")
                    .setMessage("つなぎ先：" + host + "\n\nこのアプリは、会社のエンジン（" + String.join("・", Guard.allowedHosts(this)) + "）にだけ、つなぎます。リンクの送り主を、会社の管理者に確認してください。")
                    .setPositiveButton("閉じる", null)
                    .show();
            AppLog.w("登録されていないエンジンへの接続を断りました：" + host);
            return;
        }
        new AlertDialog.Builder(this)
                .setTitle("このエンジンにつなぎますか？")
                .setMessage("つなぎ先：" + host + "\n\nつなぐと、このエンジンからの指示で、このスマホの SIM から電話の発信・SMS の送信をします。\n会社の管理者から届いたリンク・QR のときだけ、「つなぐ」を押してください。")
                .setPositiveButton("つなぐ", (d, w) -> pair(engine, codeRaw))
                .setNegativeButton("やめる", (d, w) -> toastLog("つなぎませんでした"))
                .show();
    }

    private void pair(String engineRaw, String codeRaw) {
        String engine = engineRaw == null ? "" : engineRaw.trim().replaceAll("/+$", "");
        String code = codeRaw == null ? "" : codeRaw.trim().toUpperCase().replaceAll("[^A-Z0-9]", "");
        if (!engine.startsWith("https://") || engine.length() < 12) { toastLog("エンジンの URL は https:// から入れてください"); return; }
        if (code.length() < 6) { toastLog("接続コードを入れてください"); return; }
        toastLog("つないでいます…");
        new Thread(() -> {
            try {
                JSONObject info = new JSONObject();
                info.put("model", Build.MANUFACTURER + " " + Build.MODEL);
                info.put("os", "Android " + Build.VERSION.RELEASE);
                info.put("appVersion", BuildInfo.versionName());
                info.put("appVersionCode", BuildInfo.versionCode());
                info.put("sims", Sims.toJson(Sims.list(this)));
                JSONObject body = new JSONObject();
                body.put("code", code);
                body.put("info", info);
                Net.Res r = Net.postJson(engine + "/api/device/pair", null, body);
                if (!r.ok()) { ui.post(() -> toastLog("つなげませんでした：" + r.message())); return; }
                JSONObject j = r.json();
                JSONObject agent = j.optJSONObject("agent");
                prefs.savePairing(engine, j.getString("token"), j.optLong("deviceId"), agent != null ? agent.optString("name") : "");
                JSONObject cfg = j.optJSONObject("config");
                if (cfg != null) prefs.saveConfig(cfg);
                ui.post(() -> {
                    pendingCode = null;
                    toastLog("つながりました。");
                    EngineService.start(this);
                    render();
                    requestRuntimePerms();
                });
            } catch (Exception e) {
                ui.post(() -> toastLog("つなげませんでした：" + e.getMessage()));
            }
        }).start();
    }

    // ───── 許可 ─────
    private void requestRuntimePerms() {
        List<String> want = new ArrayList<>();
        want.add(Manifest.permission.CALL_PHONE);
        want.add(Manifest.permission.READ_PHONE_STATE);
        want.add(Manifest.permission.READ_CALL_LOG);
        want.add(Manifest.permission.READ_PHONE_NUMBERS);
        want.add(Manifest.permission.SEND_SMS);
        if (Build.VERSION.SDK_INT >= 28) want.add(Manifest.permission.ANSWER_PHONE_CALLS);
        if (Build.VERSION.SDK_INT >= 33) { want.add(Manifest.permission.READ_MEDIA_AUDIO); want.add(Manifest.permission.POST_NOTIFICATIONS); }
        else want.add(Manifest.permission.READ_EXTERNAL_STORAGE);
        List<String> missing = new ArrayList<>();
        for (String w : want) if (checkSelfPermission(w) != PackageManager.PERMISSION_GRANTED) missing.add(w);
        if (missing.isEmpty()) { toastLog("必要な許可は、そろっています"); return; }
        requestPermissions(missing.toArray(new String[0]), REQ_PERMS);
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        render();
        EngineService s = EngineService.instance();
        if (s != null) s.sendStatus();
    }

    private void askBattery() {
        try {
            PowerManager pm = getSystemService(PowerManager.class);
            if (pm != null && pm.isIgnoringBatteryOptimizations(getPackageName())) { toastLog("すでに外れています"); return; }
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()));
            startActivity(i);
        } catch (Exception e) {
            startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
        }
    }

    private void askOverlay() {
        startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName())));
    }

    // ───── 部品 ─────
    private LinearLayout card(String title) {
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        c.setPadding(dp(14), dp(12), dp(14), dp(14));
        c.setBackground(round(Color.WHITE, 16));
        c.addView(text(title, 17, true, NAVY));
        root.addView(c, lp(dp(12)));
        return c;
    }

    private TextView text(String s, int sp, boolean bold, int color) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        t.setLineSpacing(0, 1.25f);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }

    private Button button(String label, int color, View.OnClickListener l) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextColor(Color.WHITE);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setBackground(round(color, 12));
        b.setPadding(dp(10), dp(12), dp(10), dp(12));
        b.setOnClickListener(l);
        return b;
    }

    private EditText edit(String hint, String value, int type) {
        EditText e = new EditText(this);
        e.setHint(hint);
        e.setText(value);
        e.setInputType(type);
        e.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        e.setSingleLine(true);
        e.setBackground(round(0xFFF8FAFC, 10));
        e.setPadding(dp(12), dp(12), dp(12), dp(12));
        return e;
    }

    private GradientDrawable round(int color, int radiusDp) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(color);
        g.setCornerRadius(dp(radiusDp));
        return g;
    }

    private LinearLayout.LayoutParams lp(int top) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        p.topMargin = top;
        return p;
    }

    private LinearLayout.LayoutParams weight() {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        p.setMargins(dp(3), 0, dp(3), 0);
        return p;
    }

    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }

    private void toastLog(String s) {
        AppLog.i(s);
        android.widget.Toast.makeText(this, s, android.widget.Toast.LENGTH_SHORT).show();
        refreshStatusOnly();
    }

    private void confirm(String msg, Runnable yes) {
        new AlertDialog.Builder(this).setMessage(msg).setPositiveButton("はい", (d, w) -> yes.run()).setNegativeButton("やめる", null).show();
    }
}

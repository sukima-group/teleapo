package jp.sukima.kmdialer;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.CallLog;
import android.telecom.TelecomManager;
import android.telephony.TelephonyManager;

import org.json.JSONObject;

import java.util.UUID;

/**
 * 発信と通話の見張り。
 * - エンジンの指示（dial）で、選んだ SIM からそのまま発信する（電話アプリのボタンを押す必要がない）
 * - 通話の状態（発信中・通話中・終話）を知らせる
 * - 終話のあと、端末の通話履歴（CallLog）から「会話の秒数」を読み、呼び出しの秒数と、つながったかを正確に出す
 * - 折り返しの着信・電話アプリから直接かけた通話も見分ける
 */
public final class CallTracker {
    public static final class Active {
        public String callId;      // エンジンの通話 ID（指示で発信したとき）
        public String localId;     // 端末で作る ID（着信・直接の発信）
        public String number = "";
        public int slot = -1;
        public long dialAt;
        public long offhookAt;
        public long idleAt;
        public boolean incoming;
        public boolean external;
        public boolean bringFront;
        public boolean ended;
        public boolean sentIncoming;
    }

    private final Context ctx;
    private final EventQueue queue;
    private final Prefs prefs;
    private final Handler main = new Handler(Looper.getMainLooper());
    private String lastState = TelephonyManager.EXTRA_STATE_IDLE;
    private Active active;
    private Listener listener;

    public interface Listener {
        void onCallChanged(Active a, String phase);
        void onAnsweredCallEnded(Active a, long talkSec);
    }

    public CallTracker(Context c, EventQueue q, Listener l) {
        ctx = c.getApplicationContext();
        queue = q;
        prefs = new Prefs(ctx);
        listener = l;
    }

    public synchronized Active current() { return active; }

    private boolean has(String p) { return ctx.checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED; }

    // ───── 発信の指示 ─────
    @SuppressLint("MissingPermission")
    public synchronized void dial(JSONObject cmd) {
        String cmdId = cmd.optString("cmd");
        String callId = cmd.optString("callId");
        String number = Sims.digits(cmd.optString("to"));
        if (cmd.optLong("expiresInMs", 1) <= 0) { ack(cmdId, callId, false, "expired", "指示の期限が切れていたため、発信しませんでした"); return; }
        if (active != null && !active.ended) { ack(cmdId, callId, false, "busy", "この端末は通話中です"); return; }
        if (!lastState.equals(TelephonyManager.EXTRA_STATE_IDLE)) { ack(cmdId, callId, false, "busy", "この端末は通話中です"); return; }
        String bad = Guard.dialProblem(number);
        if (bad != null) { ack(cmdId, callId, false, "blocked_number", bad); return; }
        if (!has(Manifest.permission.CALL_PHONE)) { ack(cmdId, callId, false, "no_permission", "「電話の発信」が許可されていません（アプリを開いて許可してください）"); return; }
        String cap = Guard.take(ctx, "dial");
        if (cap != null) { ack(cmdId, callId, false, "device_limit", cap); return; }

        Sims.Sim sim = Sims.pick(ctx, cmd.optInt("slot", -1), cmd.optString("simHandle", ""));
        Active a = new Active();
        a.callId = callId;
        a.number = number;
        a.slot = sim != null ? sim.slot : cmd.optInt("slot", 0);
        a.dialAt = System.currentTimeMillis();
        a.bringFront = cmd.optBoolean("bringFront", false);
        active = a;
        try {
            Uri uri = Uri.fromParts("tel", number, null);
            TelecomManager tm = ctx.getSystemService(TelecomManager.class);
            Bundle extras = new Bundle();
            if (sim != null && sim.handle != null) extras.putParcelable(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, sim.handle);
            boolean placed = false;
            if (tm != null) {
                try { tm.placeCall(uri, extras); placed = true; } catch (SecurityException se) { AppLog.w("placeCall が断られました: " + se.getMessage()); }
            }
            if (!placed) {
                Intent i = new Intent(Intent.ACTION_CALL, uri);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                if (sim != null && sim.handle != null) i.putExtra(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, sim.handle);
                ctx.startActivity(i);
            }
            AppLog.i("発信：" + mask(number) + "（SIM" + (a.slot + 1) + "）");
            ack(cmdId, callId, true, null, null);
            JSONObject ev = ev("call.dialing");
            put(ev, "callId", callId);
            put(ev, "at", a.dialAt);
            put(ev, "slot", a.slot);
            queue.add(ev);
            if (listener != null) listener.onCallChanged(a, "dialing");
            // 10秒たっても通話が始まらなければ、発信できなかったと知らせる
            main.postDelayed(() -> watchdog(a), 10000);
        } catch (Exception e) {
            active = null;
            AppLog.e("発信できませんでした", e);
            ack(cmdId, callId, false, "dial_error", "発信できませんでした：" + e.getMessage());
        }
    }

    @SuppressLint("MissingPermission")
    private void watchdog(Active a) {
        synchronized (this) {
            if (a != active || a.offhookAt > 0 || a.ended) return;
            boolean inCall = false;
            try {
                TelecomManager tm = ctx.getSystemService(TelecomManager.class);
                if (tm != null && has(Manifest.permission.READ_PHONE_STATE)) inCall = tm.isInCall();
            } catch (Exception ignored) { }
            if (inCall) return;
            a.ended = true;
            active = null;
            JSONObject ev = ev("call.failed");
            put(ev, "callId", a.callId);
            put(ev, "reason", "not_started");
            put(ev, "message", "発信が始まりませんでした（電波・SIM・「電話の発信」の許可をご確認ください）");
            queue.add(ev);
            AppLog.w("発信が始まりませんでした：" + mask(a.number));
            if (listener != null) listener.onCallChanged(a, "failed");
        }
    }

    @SuppressLint("MissingPermission")
    @SuppressWarnings("deprecation")
    public synchronized void hangup(JSONObject cmd) {
        String cmdId = cmd.optString("cmd");
        String callId = cmd.optString("callId");
        boolean ok = false;
        String err = null;
        try {
            if (Build.VERSION.SDK_INT >= 28 && has(Manifest.permission.ANSWER_PHONE_CALLS)) {
                TelecomManager tm = ctx.getSystemService(TelecomManager.class);
                ok = tm != null && tm.endCall();
                if (!ok) err = "電話を切れませんでした（端末の電話アプリで切ってください）";
            } else {
                err = "「通話の操作」が許可されていません";
            }
        } catch (Exception e) {
            err = e.getMessage();
        }
        JSONObject ev = ev("ack");
        put(ev, "cmd", cmdId);
        put(ev, "ok", ok);
        if (err != null) put(ev, "error", err);
        put(ev, "callIdRef", callId);
        queue.add(ev);
    }

    // ───── 電話の状態の変化（PHONE_STATE の知らせから） ─────
    public synchronized void onPhoneState(String state, String incomingNumber) {
        if (state == null) return;
        long now = System.currentTimeMillis();
        if (state.equals(lastState)) {
            // 番号つきの2回目の知らせ（着信の番号が後から届く）
            if (TelephonyManager.EXTRA_STATE_RINGING.equals(state) && active != null && active.incoming && active.number.isEmpty() && incomingNumber != null && !incomingNumber.isEmpty()) {
                active.number = Sims.digits(incomingNumber);
                sendIncoming(active);
            }
            return;
        }
        String prev = lastState;
        lastState = state;
        if (TelephonyManager.EXTRA_STATE_RINGING.equals(state)) {
            if (active == null || active.ended) {
                Active a = new Active();
                a.incoming = true;
                a.localId = UUID.randomUUID().toString();
                a.dialAt = now;
                a.number = Sims.digits(incomingNumber);
                active = a;
                if (!a.number.isEmpty()) sendIncoming(a);
                if (listener != null) listener.onCallChanged(a, "ringing");
            }
        } else if (TelephonyManager.EXTRA_STATE_OFFHOOK.equals(state)) {
            if (active != null && !active.ended) {
                if (active.offhookAt == 0) {
                    active.offhookAt = now;
                    if (active.callId != null) {
                        JSONObject ev = ev("call.offhook");
                        put(ev, "callId", active.callId);
                        put(ev, "at", now);
                        queue.add(ev);
                    } else if (active.incoming) {
                        JSONObject ev = ev("call.incoming.answered");
                        put(ev, "localId", active.localId);
                        put(ev, "at", now);
                        queue.add(ev);
                    }
                    if (listener != null) listener.onCallChanged(active, "offhook");
                }
            } else if (TelephonyManager.EXTRA_STATE_IDLE.equals(prev)) {
                // このアプリを通さずにかけた電話
                Active a = new Active();
                a.external = true;
                a.localId = UUID.randomUUID().toString();
                a.dialAt = now;
                a.offhookAt = now;
                active = a;
            }
        } else if (TelephonyManager.EXTRA_STATE_IDLE.equals(state)) {
            Active a = active;
            if (a != null && !a.ended) {
                a.ended = true;
                a.idleAt = now;
                active = null;
                // 通話履歴が書かれるのを少し待ってから読む
                main.postDelayed(() -> finish(a, 0), 1200);
            }
        }
    }

    private void sendIncoming(Active a) {
        if (a.sentIncoming) return;
        a.sentIncoming = true;
        JSONObject ev = ev("call.incoming");
        put(ev, "localId", a.localId);
        put(ev, "number", a.number);
        put(ev, "at", a.dialAt);
        queue.add(ev);
        AppLog.i("着信：" + mask(a.number));
    }

    private void finish(Active a, int attempt) {
        new Thread(() -> {
            LogMatch m = findInCallLog(a);
            if (m == null && attempt < 5) { main.postDelayed(() -> finish(a, attempt + 1), 700); return; }
            long total = Math.max(0, Math.round((a.idleAt - a.dialAt) / 1000.0));
            if (a.incoming) {
                JSONObject ev = ev("call.incoming.ended");
                put(ev, "localId", a.localId);
                put(ev, "number", a.number);
                put(ev, "at", a.idleAt);
                if (m != null) {
                    boolean answered = m.type == CallLog.Calls.INCOMING_TYPE && m.duration > 0;
                    put(ev, "talkSec", m.duration);
                    put(ev, "ringSec", Math.max(0, total - m.duration));
                    put(ev, "answered", answered);
                    if (a.number.isEmpty() && m.number != null) put(ev, "number", m.number);
                } else {
                    put(ev, "answered", a.offhookAt > 0);
                }
                if (a.number.isEmpty() && m != null && m.number != null && !m.number.isEmpty()) {
                    a.number = m.number;
                    sendIncoming(a);
                }
                queue.add(ev);
                if (m != null && m.duration > 0 && listener != null) listener.onAnsweredCallEnded(a, m.duration);
                return;
            }
            if (a.external) {
                if (!prefs.cfgBool("logExternal", false) || m == null || m.type != CallLog.Calls.OUTGOING_TYPE) return;
                JSONObject ev = ev("call.external");
                put(ev, "localId", a.localId);
                put(ev, "callLogId", m.id);
                put(ev, "number", m.number);
                put(ev, "dialAt", m.date);
                put(ev, "endAt", a.idleAt);
                put(ev, "talkSec", m.duration);
                put(ev, "ringSec", Math.max(0, Math.round((a.idleAt - m.date) / 1000.0) - m.duration));
                queue.add(ev);
                if (m.duration > 0 && listener != null) listener.onAnsweredCallEnded(a, m.duration);
                return;
            }
            JSONObject ev = ev("call.ended");
            put(ev, "callId", a.callId);
            put(ev, "dialAt", a.dialAt);
            put(ev, "offhookAt", a.offhookAt);
            put(ev, "endAt", a.idleAt);
            put(ev, "slot", a.slot);
            if (m != null) {
                put(ev, "talkSec", m.duration);
                put(ev, "ringSec", Math.max(0, total - m.duration));
                put(ev, "answered", m.duration > 0);
                put(ev, "callLogId", m.id);
                put(ev, "logMatched", true);
            } else {
                // 通話履歴が読めない（許可がない等）：会話の秒数は分からないと知らせる
                put(ev, "logMatched", false);
                put(ev, "totalSec", total);
            }
            queue.add(ev);
            AppLog.i("終話：" + mask(a.number) + (m != null ? "（会話 " + m.duration + "秒・呼出 " + Math.max(0, total - m.duration) + "秒）" : "（通話履歴を読めませんでした）"));
            if (listener != null) {
                listener.onCallChanged(a, "ended");
                if (m != null && m.duration > 0) listener.onAnsweredCallEnded(a, m.duration);
            }
            if (a.bringFront && prefs.cfgBool("returnToApp", true)) main.post(() -> ReturnToApp.bring(ctx));
        }, "calllog").start();
    }

    static final class LogMatch { long id; String number; int type; long date; long duration; }

    @SuppressLint("MissingPermission")
    private LogMatch findInCallLog(Active a) {
        if (!has(Manifest.permission.READ_CALL_LOG)) return null;
        ContentResolver cr = ctx.getContentResolver();
        String[] proj = { CallLog.Calls._ID, CallLog.Calls.NUMBER, CallLog.Calls.TYPE, CallLog.Calls.DATE, CallLog.Calls.DURATION };
        long since = a.dialAt - 20000;
        try (Cursor c = cr.query(CallLog.Calls.CONTENT_URI, proj, CallLog.Calls.DATE + ">=?", new String[]{ String.valueOf(since) }, CallLog.Calls.DATE + " DESC")) {
            if (c == null) return null;
            LogMatch best = null;
            while (c.moveToNext()) {
                LogMatch m = new LogMatch();
                m.id = c.getLong(0);
                m.number = Sims.digits(c.getString(1));
                m.type = c.getInt(2);
                m.date = c.getLong(3);
                m.duration = c.getLong(4);
                boolean typeOk = a.incoming
                        ? (m.type == CallLog.Calls.INCOMING_TYPE || m.type == CallLog.Calls.MISSED_TYPE || m.type == CallLog.Calls.REJECTED_TYPE)
                        : m.type == CallLog.Calls.OUTGOING_TYPE;
                if (!typeOk) continue;
                if (!a.number.isEmpty() && !sameNumber(a.number, m.number)) continue;
                if (m.date > a.idleAt + 5000) continue;
                if (best == null || Math.abs(m.date - a.dialAt) < Math.abs(best.date - a.dialAt)) best = m;
            }
            return best;
        } catch (Exception e) {
            AppLog.e("通話履歴を読めませんでした", e);
            return null;
        }
    }

    static boolean sameNumber(String a, String b) {
        String x = Sims.digits(a), y = Sims.digits(b);
        if (x.isEmpty() || y.isEmpty()) return false;
        int n = Math.min(9, Math.min(x.length(), y.length()));
        return x.substring(x.length() - n).equals(y.substring(y.length() - n));
    }

    // ───── 道具 ─────
    private void ack(String cmdId, String callId, boolean ok, String reason, String error) {
        JSONObject ev = ev("ack");
        put(ev, "cmd", cmdId);
        put(ev, "ok", ok);
        put(ev, "callId", callId);
        if (reason != null) put(ev, "reason", reason);
        if (error != null) { put(ev, "error", error); AppLog.w(error); }
        queue.add(ev);
    }

    static JSONObject ev(String type) {
        JSONObject o = new JSONObject();
        put(o, "type", type);
        return o;
    }

    static void put(JSONObject o, String k, Object v) {
        try { o.put(k, v); } catch (Exception ignored) { }
    }

    static String mask(String n) {
        if (n == null || n.length() < 6) return "***";
        return n.substring(0, 3) + "****" + n.substring(n.length() - 3);
    }
}

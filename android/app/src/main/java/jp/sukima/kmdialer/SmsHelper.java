package jp.sukima.kmdialer;

import android.Manifest;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.os.Build;
import android.telephony.SmsManager;
import android.telephony.SubscriptionManager;

import org.json.JSONObject;

import java.util.ArrayList;

/** SMS を、指示された SIM から送る。送れた・届いたを、エンジンへ知らせる */
public final class SmsHelper {
    static final String ACTION_SENT = "jp.sukima.kmdialer.SMS_SENT";
    static final String ACTION_DELIVERED = "jp.sukima.kmdialer.SMS_DELIVERED";

    private final Context ctx;
    private final EventQueue queue;
    private final BroadcastReceiver receiver;
    private int seq = 0;

    public SmsHelper(Context c, EventQueue q) {
        ctx = c.getApplicationContext();
        queue = q;
        receiver = new BroadcastReceiver() {
            @Override public void onReceive(Context context, Intent intent) {
                String smsId = intent.getStringExtra("smsId");
                boolean last = intent.getBooleanExtra("last", true);
                if (smsId == null || !last) return;
                int rc = getResultCode();
                JSONObject ev = CallTracker.ev("sms.status");
                CallTracker.put(ev, "smsId", smsId);
                if (ACTION_SENT.equals(intent.getAction())) {
                    boolean ok = rc == android.app.Activity.RESULT_OK;
                    CallTracker.put(ev, "status", ok ? "sent" : "failed");
                    if (!ok) CallTracker.put(ev, "error", "送れませんでした（コード " + rc + "）");
                } else {
                    CallTracker.put(ev, "status", "delivered");
                }
                queue.add(ev);
            }
        };
        IntentFilter f = new IntentFilter();
        f.addAction(ACTION_SENT);
        f.addAction(ACTION_DELIVERED);
        if (Build.VERSION.SDK_INT >= 33) ctx.registerReceiver(receiver, f, Context.RECEIVER_NOT_EXPORTED);
        else ctx.registerReceiver(receiver, f);
    }

    public void close() {
        try { ctx.unregisterReceiver(receiver); } catch (Exception ignored) { }
    }

    @SuppressWarnings("deprecation")
    public void send(JSONObject cmd) {
        String cmdId = cmd.optString("cmd");
        String smsId = cmd.optString("smsId");
        String to = Sims.digits(cmd.optString("to"));
        String body = cmd.optString("body");
        String bad = Guard.smsProblem(to);
        if (bad != null) { fail(cmdId, smsId, bad); return; }
        if (body == null || body.trim().isEmpty() || body.length() > 670) { fail(cmdId, smsId, "本文が空か、長すぎます"); return; }
        if (ctx.checkSelfPermission(Manifest.permission.SEND_SMS) != PackageManager.PERMISSION_GRANTED) {
            fail(cmdId, smsId, "「SMS の送信」が許可されていません");
            return;
        }
        String cap = Guard.take(ctx, "sms");
        if (cap != null) { fail(cmdId, smsId, cap); return; }
        try {
            int subId = cmd.has("subId") && !cmd.isNull("subId") ? cmd.optInt("subId", -1) : -1;
            if (subId < 0) {
                Sims.Sim s = Sims.pick(ctx, cmd.optInt("slot", -1), null);
                if (s != null) subId = s.subId;
            }
            SmsManager sm;
            if (Build.VERSION.SDK_INT >= 31) {
                SmsManager base = ctx.getSystemService(SmsManager.class);
                sm = subId >= 0 && subId != SubscriptionManager.INVALID_SUBSCRIPTION_ID ? base.createForSubscriptionId(subId) : base;
            } else {
                sm = subId >= 0 ? SmsManager.getSmsManagerForSubscriptionId(subId) : SmsManager.getDefault();
            }
            ArrayList<String> parts = sm.divideMessage(body);
            ArrayList<PendingIntent> sentPi = new ArrayList<>();
            ArrayList<PendingIntent> delPi = new ArrayList<>();
            for (int i = 0; i < parts.size(); i++) {
                boolean last = i == parts.size() - 1;
                sentPi.add(pi(ACTION_SENT, smsId, last));
                delPi.add(pi(ACTION_DELIVERED, smsId, last));
            }
            sm.sendMultipartTextMessage(to, null, parts, sentPi, delPi);
            JSONObject ack = CallTracker.ev("ack");
            CallTracker.put(ack, "cmd", cmdId);
            CallTracker.put(ack, "ok", true);
            queue.add(ack);
            AppLog.i("SMS を送りました：" + CallTracker.mask(to) + "（" + parts.size() + "通に分割）");
        } catch (Exception e) {
            AppLog.e("SMS を送れませんでした", e);
            fail(cmdId, smsId, "SMS を送れませんでした：" + e.getMessage());
        }
    }

    private PendingIntent pi(String action, String smsId, boolean last) {
        Intent i = new Intent(action);
        i.setPackage(ctx.getPackageName());
        i.putExtra("smsId", smsId);
        i.putExtra("last", last);
        return PendingIntent.getBroadcast(ctx, ++seq, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private void fail(String cmdId, String smsId, String msg) {
        JSONObject ack = CallTracker.ev("ack");
        CallTracker.put(ack, "cmd", cmdId);
        CallTracker.put(ack, "ok", false);
        CallTracker.put(ack, "error", msg);
        queue.add(ack);
        JSONObject ev = CallTracker.ev("sms.status");
        CallTracker.put(ev, "smsId", smsId);
        CallTracker.put(ev, "status", "failed");
        CallTracker.put(ev, "error", msg);
        queue.add(ev);
    }
}

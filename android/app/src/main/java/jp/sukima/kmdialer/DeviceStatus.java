package jp.sukima.kmdialer;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.os.BatteryManager;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import android.telephony.SignalStrength;
import android.telephony.TelephonyManager;

import org.json.JSONObject;

/** 端末の状態：電池・電波・回線・SIM・許可の一覧（エンジンの管理画面に出す） */
public final class DeviceStatus {
    private DeviceStatus() {}

    public static JSONObject perms(Context c) {
        JSONObject p = new JSONObject();
        try {
            p.put("call", has(c, Manifest.permission.CALL_PHONE));
            p.put("phoneState", has(c, Manifest.permission.READ_PHONE_STATE));
            p.put("callLog", has(c, Manifest.permission.READ_CALL_LOG));
            p.put("audio", Build.VERSION.SDK_INT >= 33 ? has(c, Manifest.permission.READ_MEDIA_AUDIO) : has(c, Manifest.permission.READ_EXTERNAL_STORAGE));
            p.put("sms", has(c, Manifest.permission.SEND_SMS));
            if (Build.VERSION.SDK_INT >= 28) p.put("endCall", has(c, Manifest.permission.ANSWER_PHONE_CALLS));
            if (Build.VERSION.SDK_INT >= 33) p.put("notify", has(c, Manifest.permission.POST_NOTIFICATIONS));
            PowerManager pm = c.getSystemService(PowerManager.class);
            p.put("battery", pm != null && pm.isIgnoringBatteryOptimizations(c.getPackageName()));
            p.put("overlay", Settings.canDrawOverlays(c));
        } catch (Exception ignored) { }
        return p;
    }

    static boolean has(Context c, String perm) { return c.checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED; }

    @SuppressLint("MissingPermission")
    public static JSONObject collect(Context c, RecordingSync rec) {
        JSONObject o = CallTracker.ev("status");
        try {
            Intent bi = c.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (bi != null) {
                int level = bi.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
                int scale = bi.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
                if (level >= 0 && scale > 0) o.put("battery", Math.round(level * 100f / scale));
                int plugged = bi.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0);
                o.put("charging", plugged != 0);
            }
            TelephonyManager tm = c.getSystemService(TelephonyManager.class);
            if (tm != null && Build.VERSION.SDK_INT >= 28) {
                SignalStrength ss = tm.getSignalStrength();
                if (ss != null) o.put("signal", ss.getLevel());
            }
            if (tm != null && has(c, Manifest.permission.READ_PHONE_STATE)) o.put("network", networkName(tm.getDataNetworkType()));
            o.put("sims", Sims.toJson(Sims.list(c)));
            o.put("perms", perms(c));
            if (rec != null) o.put("rec", rec.status());
            o.put("appVersion", BuildInfo.versionName());
            o.put("appVersionCode", BuildInfo.versionCode());
            o.put("model", Build.MANUFACTURER + " " + Build.MODEL);
            o.put("os", "Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ")");
        } catch (Exception e) {
            AppLog.w("端末の状態を読めませんでした: " + e.getMessage());
        }
        return o;
    }

    static String networkName(int t) {
        switch (t) {
            case TelephonyManager.NETWORK_TYPE_NR: return "5G";
            case TelephonyManager.NETWORK_TYPE_LTE: return "4G";
            case TelephonyManager.NETWORK_TYPE_HSPAP:
            case TelephonyManager.NETWORK_TYPE_HSPA:
            case TelephonyManager.NETWORK_TYPE_UMTS: return "3G";
            case TelephonyManager.NETWORK_TYPE_UNKNOWN: return "不明";
            default: return "その他";
        }
    }
}

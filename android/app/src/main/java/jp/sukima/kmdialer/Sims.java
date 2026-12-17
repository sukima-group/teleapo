package jp.sukima.kmdialer;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.telecom.PhoneAccountHandle;
import android.telecom.TelecomManager;
import android.telephony.SubscriptionInfo;
import android.telephony.SubscriptionManager;
import android.telephony.TelephonyManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/** SIM（回線）の一覧と、「何番目の SIM」→ 発信に使う回線（PhoneAccountHandle）の対応 */
public final class Sims {
    private Sims() {}

    public static final class Sim {
        public int slot;
        public int subId;
        public String carrier = "";
        public String number = "";
        public PhoneAccountHandle handle;
    }

    static boolean has(Context c, String p) {
        return c.checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED;
    }

    @SuppressLint({"MissingPermission", "HardwareIds"})
    public static List<Sim> list(Context c) {
        List<Sim> out = new ArrayList<>();
        if (!has(c, Manifest.permission.READ_PHONE_STATE)) return out;
        try {
            SubscriptionManager sm = c.getSystemService(SubscriptionManager.class);
            TelecomManager tm = c.getSystemService(TelecomManager.class);
            TelephonyManager tel = c.getSystemService(TelephonyManager.class);
            List<SubscriptionInfo> subs = sm != null ? sm.getActiveSubscriptionInfoList() : null;
            List<PhoneAccountHandle> handles = tm != null ? tm.getCallCapablePhoneAccounts() : new ArrayList<>();
            if (subs != null) {
                for (SubscriptionInfo si : subs) {
                    Sim s = new Sim();
                    s.slot = si.getSimSlotIndex();
                    s.subId = si.getSubscriptionId();
                    CharSequence name = si.getDisplayName();
                    CharSequence carrier = si.getCarrierName();
                    s.carrier = carrier != null ? carrier.toString() : (name != null ? name.toString() : "");
                    s.number = readNumber(c, sm, si);
                    s.handle = matchHandle(handles, tel, si);
                    out.add(s);
                }
            }
        } catch (Exception e) {
            AppLog.w("SIM の一覧を読めませんでした: " + e.getMessage());
        }
        return out;
    }

    @SuppressLint({"MissingPermission", "HardwareIds"})
    private static String readNumber(Context c, SubscriptionManager sm, SubscriptionInfo si) {
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                if (has(c, Manifest.permission.READ_PHONE_NUMBERS)) return digits(sm.getPhoneNumber(si.getSubscriptionId()));
                return "";
            }
            String n = si.getNumber();
            return digits(n);
        } catch (Exception e) {
            return "";
        }
    }

    @SuppressLint("MissingPermission")
    private static PhoneAccountHandle matchHandle(List<PhoneAccountHandle> handles, TelephonyManager tel, SubscriptionInfo si) {
        if (handles == null || handles.isEmpty()) return null;
        if (Build.VERSION.SDK_INT >= 30 && tel != null) {
            for (PhoneAccountHandle h : handles) {
                try { if (tel.getSubscriptionId(h) == si.getSubscriptionId()) return h; } catch (Exception ignored) { }
            }
        }
        // 古い Android：回線の ID は、機種によって ICCID か subId のどちらか
        String icc = si.getIccId();
        for (PhoneAccountHandle h : handles) {
            String id = h.getId();
            if (id == null) continue;
            if (id.equals(String.valueOf(si.getSubscriptionId()))) return h;
            if (icc != null && !icc.isEmpty() && (id.startsWith(icc) || icc.startsWith(id))) return h;
        }
        int idx = si.getSimSlotIndex();
        return idx >= 0 && idx < handles.size() ? handles.get(idx) : null;
    }

    /** 使う SIM を決める：指示のスロット → 端末で選んだスロット → 最初の SIM */
    public static Sim pick(Context c, int wantedSlot, String handleId) {
        List<Sim> l = list(c);
        if (l.isEmpty()) return null;
        if (handleId != null && !handleId.isEmpty()) {
            for (Sim s : l) if (s.handle != null && handleId.equals(s.handle.getId())) return s;
        }
        if (wantedSlot >= 0) for (Sim s : l) if (s.slot == wantedSlot) return s;
        int local = new Prefs(c).localSlot();
        if (local >= 0) for (Sim s : l) if (s.slot == local) return s;
        return l.get(0);
    }

    public static JSONArray toJson(List<Sim> l) {
        JSONArray a = new JSONArray();
        for (Sim s : l) {
            try {
                JSONObject o = new JSONObject();
                o.put("slot", s.slot);
                o.put("subId", s.subId);
                o.put("carrier", s.carrier);
                o.put("number", s.number);
                if (s.handle != null) o.put("handle", s.handle.getId());
                a.put(o);
            } catch (Exception ignored) { }
        }
        return a;
    }

    public static String digits(String s) {
        if (s == null) return "";
        String d = s.replaceAll("[^0-9+]", "");
        if (d.startsWith("+81")) d = "0" + d.substring(3);
        return d.replace("+", "");
    }
}

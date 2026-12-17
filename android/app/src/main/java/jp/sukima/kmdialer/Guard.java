package jp.sukima.kmdialer;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * このスマホを守る決まり（エンジンの設定にかかわらず、端末の側でも必ず守る）。
 *  ・発信してよい番号：国内の番号だけ。国際電話・ナビダイヤル（0570）・有料の情報サービス（0990・0180）は発信しない。
 *    「*」「#」は使わない（転送の設定などの特別な操作にならないように）。
 *  ・SMS：携帯電話の番号（070・080・090）だけ。
 *  ・回数の上限（エンジンの上限より大きめ。エンジンの設定まちがい・なりすましのときの、最後の守り）。
 *  ・つないでよいエンジン：ビルドのときに決めた場所（KM_ENGINE_HOSTS）があれば、そこだけ。
 */
public final class Guard {
    private Guard() {}

    // 端末の側の上限（エンジンの初期の上限：1時間 90件・1日 450件 より大きく）
    static final int DIAL_MIN_GAP_MS = 2500;
    static final int DIAL_PER_HOUR = 150;
    static final int DIAL_PER_DAY = 800;
    static final int SMS_PER_HOUR = 30;
    static final int SMS_PER_DAY = 100;

    private static final String[][] BLOCK = {
            {"00", "国際電話（事業者を選ぶ番号）"},
            {"010", "国際電話"},
            {"0570", "ナビダイヤル（通話料が高く、かけ放題の対象外）"},
            {"0990", "有料の情報サービス（ダイヤルQ2）"},
            {"0180", "テレドーム（有料）"},
    };

    /** 発信してよい番号か。だめなら理由（よければ null） */
    public static String dialProblem(String digits) {
        if (digits == null || !digits.matches("0\\d{9,10}")) return "電話番号が正しくありません";
        for (String[] b : BLOCK) if (digits.startsWith(b[0])) return b[1] + "の番号には、SIM から発信しません";
        return null;
    }

    /** SMS を送ってよい番号か */
    public static String smsProblem(String digits) {
        if (digits == null || !digits.matches("0[789]0\\d{8}")) return "SMS は携帯電話の番号（070・080・090）にだけ送れます";
        return null;
    }

    /** 回数の上限の確認（よければ数えて null、だめなら理由） */
    public static synchronized String take(Context c, String kind) {
        Prefs p = new Prefs(c);
        long now = System.currentTimeMillis();
        long hourKey = now / 3600000L;
        long dayKey = (now + 9 * 3600000L) / 86400000L; // 日本時間の日付
        String hk = "g_" + kind + "_h", dk = "g_" + kind + "_d";
        long hStored = p.getLong(hk + "_k", -1), dStored = p.getLong(dk + "_k", -1);
        long hN = hStored == hourKey ? p.getLong(hk, 0) : 0;
        long dN = dStored == dayKey ? p.getLong(dk, 0) : 0;
        boolean dial = "dial".equals(kind);
        int perHour = dial ? DIAL_PER_HOUR : SMS_PER_HOUR, perDay = dial ? DIAL_PER_DAY : SMS_PER_DAY;
        if (dial) {
            long last = p.getLong("g_dial_last", 0);
            if (last > 0 && now - last < DIAL_MIN_GAP_MS && now >= last) return "発信の間が短すぎます（このスマホの守り）";
        }
        if (hN >= perHour) return "このスマホの1時間あたりの" + (dial ? "発信" : "SMS") + "が上限（" + perHour + "件）です";
        if (dN >= perDay) return "このスマホのきょうの" + (dial ? "発信" : "SMS") + "が上限（" + perDay + "件）です";
        p.putLong(hk + "_k", hourKey);
        p.putLong(hk, hN + 1);
        p.putLong(dk + "_k", dayKey);
        p.putLong(dk, dN + 1);
        if (dial) p.putLong("g_dial_last", now);
        return null;
    }

    /** ビルドのときに決めた、つないでよいエンジンの場所（無ければ空） */
    public static List<String> allowedHosts(Context c) {
        List<String> out = new ArrayList<>();
        try {
            ApplicationInfo ai = c.getPackageManager().getApplicationInfo(c.getPackageName(), PackageManager.GET_META_DATA);
            Bundle md = ai.metaData;
            String v = md == null ? "" : String.valueOf(md.get("jp.sukima.kmdialer.ENGINE_HOSTS"));
            if (v == null || "null".equals(v)) v = "";
            for (String s : v.split("[,\\s]+")) {
                String h = s.trim().toLowerCase(Locale.ROOT);
                if (!h.isEmpty()) out.add(h);
            }
        } catch (Exception ignored) { }
        return out;
    }

    /** つないでよいエンジンか（場所が決めてあれば、そこだけ。「*.example.com」は、その下の場所すべて） */
    public static boolean engineAllowed(Context c, String url) {
        String host = hostOf(url);
        if (host.isEmpty()) return false;
        List<String> list = allowedHosts(c);
        if (list.isEmpty()) return true;
        for (String h : list) {
            if (h.startsWith("*.") ? host.endsWith(h.substring(1)) : host.equals(h)) return true;
        }
        return false;
    }

    public static String hostOf(String url) {
        try {
            Uri u = Uri.parse(url);
            String h = u.getHost();
            return h == null ? "" : h.toLowerCase(Locale.ROOT);
        } catch (Exception e) {
            return "";
        }
    }
}

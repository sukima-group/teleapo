package jp.sukima.kmdialer;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Context;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.InputStream;
import java.net.URLEncoder;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 通話の録音（Galaxy の「通話の自動録音」で、内部ストレージの Recordings/Call に保存されるファイル）を見つけて、
 * エンジンへ送る。アプリを開いていなくても、うしろで送る（v126 のアプリは、開いている間しか送れなかった）。
 */
public final class RecordingSync {
    private final Context ctx;
    private final Prefs prefs;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService exec = Executors.newSingleThreadExecutor();
    private final Set<String> sent = new LinkedHashSet<>();
    private long lastFoundAt;
    private long lastUploadAt;
    private String lastMessage = "";
    private int pending;

    public RecordingSync(Context c) {
        ctx = c.getApplicationContext();
        prefs = new Prefs(ctx);
        try {
            JSONArray a = new JSONArray(prefs.getString("recSent", "[]"));
            for (int i = 0; i < a.length(); i++) sent.add(a.optString(i));
        } catch (Exception ignored) { }
        lastFoundAt = prefs.getLong("recLastFound", 0);
        lastUploadAt = prefs.getLong("recLastUpload", 0);
    }

    public boolean enabled() { return prefs.cfgBool("recordingSync", true); }

    public boolean permitted() {
        String p = Build.VERSION.SDK_INT >= 33 ? Manifest.permission.READ_MEDIA_AUDIO : Manifest.permission.READ_EXTERNAL_STORAGE;
        return ctx.checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED;
    }

    /** 会話になった通話のあと：録音ができるのを待って、何回か探す */
    public void afterCall(CallTracker.Active a) {
        if (!enabled()) return;
        long[] delays = { 5000, 20000, 60000, 180000 };
        for (long d : delays) main.postDelayed(() -> exec.execute(() -> scanFor(a)), d);
    }

    /** 15分ごと：送れていない録音（2日以内）をまとめて送る */
    public void sweep() {
        if (!enabled()) return;
        exec.execute(() -> scanRecent(System.currentTimeMillis() - 48L * 3600 * 1000, null));
    }

    private void scanFor(CallTracker.Active a) {
        if (a.callId == null && a.localId == null) return;
        String key = "call:" + (a.callId != null ? a.callId : a.localId);
        synchronized (sent) { if (sent.contains(key)) return; }
        scanRecent(a.dialAt - 30000, a);
    }

    static final class Rec { long id; String name; long size; long added; long durationMs; String path; String mime; }

    private List<Rec> query(long sinceMs) {
        List<Rec> out = new ArrayList<>();
        if (!permitted()) { lastMessage = "録音のファイルを読む許可がありません"; return out; }
        ContentResolver cr = ctx.getContentResolver();
        Uri base = MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;
        List<String> proj = new ArrayList<>();
        proj.add(MediaStore.Audio.Media._ID);
        proj.add(MediaStore.Audio.Media.DISPLAY_NAME);
        proj.add(MediaStore.Audio.Media.SIZE);
        proj.add(MediaStore.Audio.Media.DATE_ADDED);
        proj.add(MediaStore.Audio.Media.DURATION);
        proj.add(MediaStore.Audio.Media.MIME_TYPE);
        String pathCol = Build.VERSION.SDK_INT >= 29 ? MediaStore.Audio.Media.RELATIVE_PATH : MediaStore.Audio.Media.DATA;
        proj.add(pathCol);
        String sel = MediaStore.Audio.Media.DATE_ADDED + ">=?";
        String[] args = { String.valueOf(sinceMs / 1000) };
        try (Cursor c = cr.query(base, proj.toArray(new String[0]), sel, args, MediaStore.Audio.Media.DATE_ADDED + " DESC")) {
            if (c == null) return out;
            while (c.moveToNext()) {
                Rec r = new Rec();
                r.id = c.getLong(0);
                r.name = c.getString(1);
                r.size = c.getLong(2);
                r.added = c.getLong(3) * 1000L;
                r.durationMs = c.getLong(4);
                r.mime = c.getString(5);
                r.path = c.getString(6);
                if (!looksLikeCallRecording(r)) continue;
                out.add(r);
            }
        } catch (Exception e) {
            AppLog.e("録音のファイルを探せませんでした", e);
        }
        return out;
    }

    static boolean looksLikeCallRecording(Rec r) {
        String p = r.path == null ? "" : r.path;
        String n = r.name == null ? "" : r.name;
        return p.contains("Recordings/Call") || p.contains("/Call/") || p.contains("Call recordings") || p.contains("CallRecord")
                || n.startsWith("通話録音") || n.startsWith("Call recording") || n.startsWith("Call_");
    }

    private void scanRecent(long sinceMs, CallTracker.Active a) {
        List<Rec> list = query(sinceMs);
        if (!list.isEmpty()) {
            lastFoundAt = Math.max(lastFoundAt, list.get(0).added);
            prefs.putLong("recLastFound", lastFoundAt);
        }
        Rec target = null;
        if (a != null) {
            // 通話が終わった時刻にいちばん近い録音（Galaxy は、終話のときにファイルを書く）
            long best = Long.MAX_VALUE;
            for (Rec r : list) {
                if (isSent(r)) continue;
                long diff = Math.abs(r.added - (a.idleAt > 0 ? a.idleAt : a.dialAt));
                if (r.added < a.dialAt - 30000 || r.added > (a.idleAt > 0 ? a.idleAt : a.dialAt) + 10 * 60000) continue;
                if (diff < best) { best = diff; target = r; }
            }
            if (target != null) {
                if (upload(target, a.callId)) {
                    synchronized (sent) { sent.add("call:" + (a.callId != null ? a.callId : a.localId)); persist(); }
                }
            }
            return;
        }
        int left = 0;
        for (Rec r : list) {
            if (isSent(r)) continue;
            if (upload(r, null)) continue;
            left++;
        }
        pending = left;
    }

    private boolean isSent(Rec r) { synchronized (sent) { return sent.contains(r.name + ":" + r.size); } }

    private boolean upload(Rec r, String callId) {
        if (!prefs.paired()) return false;
        Uri uri = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, r.id);
        try (InputStream in = ctx.getContentResolver().openInputStream(uri)) {
            if (in == null) return false;
            StringBuilder q = new StringBuilder(prefs.engineUrl()).append("/api/device/recordings?fileName=").append(URLEncoder.encode(r.name, "UTF-8"))
                    .append("&size=").append(r.size).append("&recordedAt=").append(recordedAt(r));
            if (callId != null) q.append("&callId=").append(URLEncoder.encode(callId, "UTF-8"));
            Net.Res res = Net.putStream(q.toString(), prefs.token(), in, r.size, r.mime);
            if (res.ok() || res.code == 409) {
                synchronized (sent) { sent.add(r.name + ":" + r.size); persist(); }
                lastUploadAt = System.currentTimeMillis();
                prefs.putLong("recLastUpload", lastUploadAt);
                lastMessage = "";
                AppLog.i("録音を送りました：" + r.name);
                return true;
            }
            lastMessage = "録音を送れませんでした（" + res.message() + "）";
            AppLog.w(lastMessage);
        } catch (Exception e) {
            lastMessage = "録音を送れませんでした（" + e.getMessage() + "）";
            AppLog.w(lastMessage);
        }
        return false;
    }

    /** ファイル名の「_yyMMdd_HHmmss」から通話の始まりの時刻を読む。無ければ、保存の時刻から長さを引く */
    static long recordedAt(Rec r) {
        Matcher m = Pattern.compile("(\\d{6})[_-](\\d{6})").matcher(r.name == null ? "" : r.name);
        if (m.find()) {
            try {
                SimpleDateFormat f = new SimpleDateFormat("yyMMddHHmmss", Locale.JAPAN);
                f.setTimeZone(TimeZone.getTimeZone("Asia/Tokyo"));
                Date d = f.parse(m.group(1) + m.group(2));
                if (d != null) return d.getTime();
            } catch (Exception ignored) { }
        }
        return r.added - Math.max(0, r.durationMs);
    }

    private void persist() {
        while (sent.size() > 800) sent.remove(sent.iterator().next());
        prefs.putString("recSent", new JSONArray(sent).toString());
    }

    /** 状態（エンジンの管理画面に出す） */
    public JSONObject status() {
        JSONObject o = new JSONObject();
        try {
            o.put("sync", enabled());
            o.put("permitted", permitted());
            boolean recent = lastFoundAt > System.currentTimeMillis() - 7L * 86400000;
            o.put("ok", enabled() && permitted() && recent);
            o.put("folder", "Recordings/Call");
            o.put("lastFoundAt", lastFoundAt);
            o.put("lastUploadAt", lastUploadAt);
            o.put("pending", pending);
            if (!permitted()) o.put("message", "録音のファイルを読む許可がありません（アプリを開いて許可してください）");
            else if (!recent) o.put("message", "この7日の録音が見つかりません（電話アプリの「通話の自動録音」を ON にしてください）");
            else if (!lastMessage.isEmpty()) o.put("message", lastMessage);
        } catch (Exception ignored) { }
        return o;
    }
}

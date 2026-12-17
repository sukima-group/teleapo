package jp.sukima.kmdialer;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * エンジンへの知らせの送り箱。電波が切れても消えないようにファイルに置き、届いたものから消す。
 * 同じ知らせを2回送っても、エンジンは eid で見分けて1回分として扱う。
 */
public final class EventQueue {
    private static volatile EventQueue instance;

    private final Context ctx;
    private final Prefs prefs;
    private final File file;
    private final List<JSONObject> items = new ArrayList<>();
    private final ScheduledExecutorService exec = Executors.newSingleThreadScheduledExecutor();
    private boolean flushing = false;
    private boolean scheduled = false;
    private long backoffMs = 2000;

    private EventQueue(Context c) {
        ctx = c.getApplicationContext();
        prefs = new Prefs(ctx);
        file = new File(ctx.getFilesDir(), "events.json");
        load();
    }

    public static EventQueue get(Context c) {
        if (instance == null) {
            synchronized (EventQueue.class) {
                if (instance == null) instance = new EventQueue(c);
            }
        }
        return instance;
    }

    /** まだ作られていなければ null（ログから呼ぶとき用） */
    public static EventQueue peek() { return instance; }

    public void add(JSONObject ev) {
        try {
            if (!ev.has("eid")) ev.put("eid", UUID.randomUUID().toString());
            if (!ev.has("at")) ev.put("at", System.currentTimeMillis());
        } catch (Exception ignored) { }
        synchronized (items) {
            items.add(ev);
            // 送れないまま溜まりすぎたら、古い「状態」の知らせから捨てる（通話の知らせは残す）
            while (items.size() > 2000) {
                int drop = -1;
                for (int i = 0; i < items.size(); i++) if ("status".equals(items.get(i).optString("type"))) { drop = i; break; }
                items.remove(drop >= 0 ? drop : 0);
            }
            save();
        }
        flushSoon(0);
    }

    public int size() { synchronized (items) { return items.size(); } }

    public void flushSoon(long delayMs) {
        synchronized (this) {
            if (scheduled) return;
            scheduled = true;
        }
        exec.schedule(() -> {
            synchronized (EventQueue.this) { scheduled = false; }
            flush();
        }, delayMs, TimeUnit.MILLISECONDS);
    }

    private void flush() {
        synchronized (this) {
            if (flushing) return;
            flushing = true;
        }
        try {
            while (true) {
                if (!prefs.paired()) return;
                List<JSONObject> batch = new ArrayList<>();
                synchronized (items) {
                    for (int i = 0; i < items.size() && batch.size() < 50; i++) batch.add(items.get(i));
                }
                if (batch.isEmpty()) { backoffMs = 2000; return; }
                JSONObject body = new JSONObject();
                body.put("sentAt", System.currentTimeMillis());
                body.put("events", new JSONArray(batch));
                Net.Res r = Net.postJson(prefs.engineUrl() + "/api/device/events", prefs.token(), body);
                if (r.code == 401) {
                    AppLog.w("エンジンが端末の接続を受け付けません（" + r.message() + "）");
                    EngineService.onUnpaired(ctx, r.message());
                    return;
                }
                if (!r.ok()) throw new Exception(r.message());
                JSONArray acks = r.json().optJSONArray("acks");
                Set<String> done = new HashSet<>();
                if (acks != null) for (int i = 0; i < acks.length(); i++) done.add(acks.optString(i));
                if (done.isEmpty()) for (JSONObject e : batch) done.add(e.optString("eid"));
                synchronized (items) {
                    items.removeIf(e -> done.contains(e.optString("eid")));
                    save();
                }
                backoffMs = 2000;
            }
        } catch (Exception e) {
            AppLog.w("知らせを送れませんでした。あとで送り直します（" + e.getMessage() + "）");
            long d = backoffMs;
            backoffMs = Math.min(60000, backoffMs * 2);
            flushSoon(d);
        } finally {
            synchronized (this) { flushing = false; }
        }
    }

    private void load() {
        try {
            if (!file.exists()) return;
            String s = new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8);
            JSONArray a = new JSONArray(s);
            for (int i = 0; i < a.length(); i++) items.add(a.getJSONObject(i));
        } catch (Exception e) {
            AppLog.w("送り箱を読めませんでした（空にします）");
        }
    }

    private void save() {
        try {
            File tmp = new File(file.getPath() + ".tmp");
            try (FileOutputStream fo = new FileOutputStream(tmp)) {
                fo.write(new JSONArray(items).toString().getBytes(StandardCharsets.UTF_8));
            }
            if (!tmp.renameTo(file)) {
                try (FileOutputStream fo = new FileOutputStream(file)) {
                    fo.write(new JSONArray(items).toString().getBytes(StandardCharsets.UTF_8));
                }
            }
        } catch (Exception e) {
            AppLog.w("送り箱を保存できませんでした: " + e.getMessage());
        }
    }

    public void clear() {
        synchronized (items) { items.clear(); save(); }
    }
}

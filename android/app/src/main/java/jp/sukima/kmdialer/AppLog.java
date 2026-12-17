package jp.sukima.kmdialer;

import android.util.Log;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;

/** 画面に出す最近のログ（200行まで）。エラーはエンジンにも知らせる。 */
public final class AppLog {
    private static final String TAG = "KMDialer";
    private static final int MAX = 200;
    private static final List<String> LINES = new ArrayList<>();
    private static Listener listener;

    public interface Listener { void onLog(String line); }

    private AppLog() {}

    public static synchronized void setListener(Listener l) { listener = l; }

    public static void i(String msg) { add("I", msg); }
    public static void w(String msg) { add("W", msg); }
    public static void e(String msg, Throwable t) {
        add("E", msg + (t != null ? "：" + t.getClass().getSimpleName() + " " + t.getMessage() : ""));
        if (t != null) Log.e(TAG, msg, t);
        EventQueue q = EventQueue.peek();
        if (q != null) {
            try {
                org.json.JSONObject ev = new org.json.JSONObject();
                ev.put("type", "log");
                ev.put("level", "error");
                ev.put("msg", msg + (t != null ? " / " + t : ""));
                q.add(ev);
            } catch (Exception ignored) { }
        }
    }

    private static synchronized void add(String level, String msg) {
        SimpleDateFormat f = new SimpleDateFormat("HH:mm:ss", Locale.JAPAN);
        f.setTimeZone(TimeZone.getTimeZone("Asia/Tokyo"));
        String line = f.format(new Date()) + " " + level + " " + msg;
        LINES.add(line);
        while (LINES.size() > MAX) LINES.remove(0);
        if (!"E".equals(level)) Log.i(TAG, msg);
        Listener l = listener;
        if (l != null) {
            try { l.onLog(line); } catch (Exception ignored) { }
        }
    }

    public static synchronized List<String> recent(int n) {
        int from = Math.max(0, LINES.size() - n);
        return new ArrayList<>(LINES.subList(from, LINES.size()));
    }
}

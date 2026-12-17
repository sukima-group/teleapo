package jp.sukima.kmdialer;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.telephony.TelephonyManager;

import org.json.JSONObject;

import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * つなぎっぱなしで動くサービス（通知に「SIM発信：接続中」と出る）。
 * エンジンからの指示（発信・終話・SMS）を受け、電話の状態・録音を知らせる。
 */
public class EngineService extends Service {
    static final String CHANNEL = "engine";
    static final String CHANNEL_ALERT = "alert";
    static final int NOTI_ID = 1;

    private static volatile EngineService running;
    private static volatile String connState = "停止中";

    private Prefs prefs;
    private EventQueue queue;
    private CallTracker calls;
    private RecordingSync rec;
    private SmsHelper sms;
    private BroadcastReceiver phoneReceiver;
    private ScheduledExecutorService sched;
    private Thread sseThread;
    private volatile boolean stopping;
    private volatile long lastEventAt;

    public static void start(Context c) {
        Intent i = new Intent(c, EngineService.class);
        if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i);
    }

    public static void stop(Context c) { c.stopService(new Intent(c, EngineService.class)); }

    public static boolean isRunning() { return running != null; }
    public static String state() { return connState; }
    public static EngineService instance() { return running; }

    /** エンジンが「この端末の接続は解除された」と言ったとき */
    public static void onUnpaired(Context c, String why) {
        Prefs p = new Prefs(c);
        p.clearPairing();
        connState = "接続が解除されました：" + why;
        AppLog.w(connState);
        EngineService s = running;
        if (s != null) s.stopSelf();
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public void onCreate() {
        super.onCreate();
        prefs = new Prefs(this);
        createChannels(this);
        Notification n = buildNotification("エンジンにつないでいます…");
        if (Build.VERSION.SDK_INT >= 34) startForeground(NOTI_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(NOTI_ID, n);
        running = this;
        queue = EventQueue.get(this);
        rec = new RecordingSync(this);
        calls = new CallTracker(this, queue, new CallTracker.Listener() {
            @Override public void onCallChanged(CallTracker.Active a, String phase) {
                if ("dialing".equals(phase)) updateNotification("発信中：" + CallTracker.mask(a.number));
                else if ("offhook".equals(phase)) updateNotification("通話中");
                else if ("ringing".equals(phase)) updateNotification("着信中");
                else updateNotification(connState);
            }
            @Override public void onAnsweredCallEnded(CallTracker.Active a, long talkSec) { rec.afterCall(a); }
        });
        sms = new SmsHelper(this, queue);
        phoneReceiver = new BroadcastReceiver() {
            @Override public void onReceive(Context context, Intent intent) {
                @SuppressWarnings("deprecation")
                String num = intent.getStringExtra(TelephonyManager.EXTRA_INCOMING_NUMBER);
                calls.onPhoneState(intent.getStringExtra(TelephonyManager.EXTRA_STATE), num);
            }
        };
        IntentFilter pf = new IntentFilter(TelephonyManager.ACTION_PHONE_STATE_CHANGED);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(phoneReceiver, pf, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(phoneReceiver, pf);
        sched = Executors.newSingleThreadScheduledExecutor();
        sched.scheduleWithFixedDelay(this::sendStatus, 5, 60, TimeUnit.SECONDS);
        sched.scheduleWithFixedDelay(() -> rec.sweep(), 2, 15, TimeUnit.MINUTES);
        startStream();
        AppLog.i("サービスを始めました");
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (!prefs.paired()) { stopSelf(); return START_NOT_STICKY; }
        return START_STICKY;
    }

    @Override public void onDestroy() {
        stopping = true;
        running = null;
        connState = "停止中";
        try { unregisterReceiver(phoneReceiver); } catch (Exception ignored) { }
        if (sms != null) sms.close();
        if (sched != null) sched.shutdownNow();
        if (sseThread != null) sseThread.interrupt();
        AppLog.i("サービスを止めました");
        super.onDestroy();
    }

    public RecordingSync recording() { return rec; }
    public CallTracker calls() { return calls; }

    void sendStatus() {
        try {
            if (!prefs.paired()) return;
            JSONObject st = DeviceStatus.collect(this, rec);
            queue.add(st);
        } catch (Exception e) { AppLog.w("状態を送れませんでした: " + e.getMessage()); }
    }

    private void startStream() {
        sseThread = new Thread(() -> {
            long backoff = 2000;
            while (!stopping) {
                if (!prefs.paired()) break;
                try {
                    connState = "つないでいます…";
                    Net.sse(prefs.engineUrl() + "/api/device/stream", prefs.token(), new Net.SseHandler() {
                        @Override public void onOpen() {
                            connState = "接続中" + (prefs.agentName().isEmpty() ? "" : "（" + prefs.agentName() + "さん）");
                            updateNotification(connState);
                            AppLog.i("エンジンにつながりました");
                            queue.flushSoon(0);
                            sched.execute(EngineService.this::sendStatus);
                        }
                        @Override public void onEvent(String event, String data) { handle(event, data); }
                        @Override public boolean stopped() { return stopping; }
                    });
                    backoff = 2000;
                } catch (Net.SseHttpError e) {
                    if (e.code == 401) { onUnpaired(this, e.getMessage()); break; }
                    AppLog.w("エンジンとの接続が切れました（HTTP " + e.code + "）");
                } catch (Exception e) {
                    if (stopping) break;
                    AppLog.w("エンジンとの接続が切れました（" + e.getClass().getSimpleName() + "）");
                }
                if (stopping) break;
                connState = "つながっていません（" + (backoff / 1000) + "秒後にもう一度）";
                updateNotification(connState);
                try { Thread.sleep(backoff); } catch (InterruptedException ie) { break; }
                backoff = Math.min(30000, backoff * 2);
            }
        }, "engine-sse");
        sseThread.start();
    }

    private void handle(String event, String data) {
        lastEventAt = System.currentTimeMillis();
        try {
            JSONObject j = new JSONObject(data);
            switch (event) {
                case "config":
                    prefs.saveConfig(j);
                    JSONObject agent = j.optJSONObject("agent");
                    if (agent != null) {
                        prefs.savePairing(prefs.engineUrl(), prefs.token(), prefs.deviceId(), agent.optString("name"));
                    }
                    checkUpdate(j.optJSONObject("latestApp"));
                    break;
                case "command":
                    String type = j.optString("type");
                    if ("dial".equals(type)) calls.dial(j);
                    else if ("hangup".equals(type)) calls.hangup(j);
                    else if ("sms".equals(type)) sms.send(j);
                    else if ("ping".equals(type)) {
                        JSONObject ack = CallTracker.ev("ack");
                        CallTracker.put(ack, "cmd", j.optString("cmd"));
                        CallTracker.put(ack, "ok", true);
                        queue.add(ack);
                        AppLog.i("管理画面からの接続確認に返事をしました");
                    } else {
                        JSONObject ack = CallTracker.ev("ack");
                        CallTracker.put(ack, "cmd", j.optString("cmd"));
                        CallTracker.put(ack, "ok", false);
                        CallTracker.put(ack, "error", "この版のアプリは「" + type + "」に対応していません（アプリを新しくしてください）");
                        queue.add(ack);
                    }
                    break;
                case "revoked":
                    onUnpaired(this, j.optString("message", "管理者が接続を解除しました"));
                    break;
                default:
                    break;
            }
        } catch (Exception e) {
            AppLog.e("エンジンからの知らせを読めませんでした（" + event + "）", e);
        }
    }

    private void checkUpdate(JSONObject latest) {
        if (latest == null) return;
        long vc = latest.optLong("versionCode", 0);
        if (vc <= BuildInfo.versionCode()) return;
        if (prefs.getLong("notifiedUpdate", 0) == vc) return;
        prefs.putLong("notifiedUpdate", vc);
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;
        Intent open = new Intent(this, MainActivity.class);
        PendingIntent pi = PendingIntent.getActivity(this, 2, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL_ALERT) : new Notification.Builder(this);
        b.setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle("発信アプリの新しい版があります（" + latest.optString("versionName") + "）")
                .setContentText("タップして、新しい版を入れてください")
                .setContentIntent(pi).setAutoCancel(true);
        nm.notify(3, b.build());
    }

    static void createChannels(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL, "SIM発信の接続", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("エンジンとつながっている間に表示します");
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);
        NotificationChannel al = new NotificationChannel(CHANNEL_ALERT, "お知らせ", NotificationManager.IMPORTANCE_DEFAULT);
        nm.createNotificationChannel(al);
    }

    private Notification buildNotification(String text) {
        Intent open = new Intent(this, MainActivity.class);
        PendingIntent pi = PendingIntent.getActivity(this, 1, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        b.setSmallIcon(android.R.drawable.sym_action_call)
                .setContentTitle("川嶋 SIM発信")
                .setContentText(text)
                .setOngoing(true)
                .setContentIntent(pi);
        if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        return b.build();
    }

    void updateNotification(String text) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) nm.notify(NOTI_ID, buildNotification(text));
    }
}

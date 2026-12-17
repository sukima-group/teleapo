package jp.sukima.kmdialer;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import java.util.List;

/**
 * 通話が終わったら、アポインターのアプリ（ホーム画面に入れた v126 のアプリ＝ WebAPK）を前に出す。
 * Galaxy はふつう前の画面に戻るが、戻らない機種のための保険。アプリの画面を作り直さない（読み込み直さない）ように、
 * WebAPK の「起動」を使う（タスクを前に出すだけ）。
 */
public final class ReturnToApp {
    private ReturnToApp() {}

    public static void bring(Context ctx) {
        try {
            if (Build.VERSION.SDK_INT >= 23 && !Settings.canDrawOverlays(ctx)) return; // 裏から画面を出すには「他のアプリの上に表示」の許可が要る
            String url = new Prefs(ctx).config().optString("pwaUrl", "https://sukima-group.github.io/teleapo/");
            Intent view = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            PackageManager pm = ctx.getPackageManager();
            List<ResolveInfo> list = pm.queryIntentActivities(view, 0);
            for (ResolveInfo ri : list) {
                String pkg = ri.activityInfo != null ? ri.activityInfo.packageName : null;
                if (pkg != null && pkg.startsWith("org.chromium.webapk")) {
                    Intent launch = pm.getLaunchIntentForPackage(pkg);
                    if (launch != null) {
                        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED);
                        ctx.startActivity(launch);
                        return;
                    }
                }
            }
        } catch (Exception e) {
            AppLog.w("アプリの画面に戻せませんでした: " + e.getMessage());
        }
    }
}

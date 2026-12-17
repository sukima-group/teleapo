package jp.sukima.kmdialer;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** スマホを再起動したとき・アプリを新しくしたときに、自動でエンジンにつなぎ直す */
public class BootReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        String a = intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(a) && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(a) && !"android.intent.action.QUICKBOOT_POWERON".equals(a)) return;
        BuildInfo.init(context);
        if (new Prefs(context).paired()) {
            try { EngineService.start(context); } catch (Exception e) { AppLog.e("起動のときに、つなげませんでした", e); }
        }
    }
}

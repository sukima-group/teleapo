package jp.sukima.kmdialer;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.os.Build;

/** アプリの版（PackageManager から読む） */
public final class BuildInfo {
    private static String name = "1.0";
    private static long code = 1;

    private BuildInfo() {}

    public static void init(Context c) {
        try {
            PackageInfo pi = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
            name = pi.versionName == null ? "1.0" : pi.versionName;
            code = Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
        } catch (Exception ignored) { }
    }

    public static String versionName() { return name; }
    public static long versionCode() { return code; }
}

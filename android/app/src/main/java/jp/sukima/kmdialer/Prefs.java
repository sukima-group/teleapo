package jp.sukima.kmdialer;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

/** この端末の設定（エンジンの URL・端末のトークン・エンジンから届いた設定） */
public final class Prefs {
    private final SharedPreferences sp;

    public Prefs(Context c) {
        sp = c.getApplicationContext().getSharedPreferences("kmdialer", Context.MODE_PRIVATE);
    }

    public String engineUrl() { return sp.getString("engine", ""); }
    public String token() { return sp.getString("token", ""); }
    public long deviceId() { return sp.getLong("deviceId", 0); }
    public String agentName() { return sp.getString("agentName", ""); }
    public boolean paired() { return !token().isEmpty() && !engineUrl().isEmpty(); }

    public void savePairing(String engine, String token, long deviceId, String agentName) {
        sp.edit().putString("engine", engine).putString("token", token).putLong("deviceId", deviceId)
                .putString("agentName", agentName == null ? "" : agentName).apply();
    }

    public void clearPairing() {
        sp.edit().remove("token").remove("deviceId").remove("agentName").remove("config").apply();
    }

    public void saveEngineUrl(String engine) { sp.edit().putString("engine", engine).apply(); }

    public JSONObject config() {
        try { return new JSONObject(sp.getString("config", "{}")); } catch (Exception e) { return new JSONObject(); }
    }

    public void saveConfig(JSONObject c) { sp.edit().putString("config", c.toString()).apply(); }

    public boolean cfgBool(String key, boolean def) {
        JSONObject c = config();
        return c.has(key) ? c.optBoolean(key, def) : def;
    }

    /** 端末で選んだ「いつも使う SIM」（-1 = エンジンの指示どおり） */
    public int localSlot() { return sp.getInt("localSlot", -1); }
    public void setLocalSlot(int s) { sp.edit().putInt("localSlot", s).apply(); }

    public String lastStatus() { return sp.getString("lastStatus", ""); }
    public void setLastStatus(String s) { sp.edit().putString("lastStatus", s).apply(); }

    public long getLong(String k, long d) { return sp.getLong(k, d); }
    public void putLong(String k, long v) { sp.edit().putLong(k, v).apply(); }
    public String getString(String k, String d) { return sp.getString(k, d); }
    public void putString(String k, String v) { sp.edit().putString(k, v).apply(); }
}

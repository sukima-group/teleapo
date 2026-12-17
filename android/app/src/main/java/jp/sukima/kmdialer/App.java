package jp.sukima.kmdialer;

import android.app.Application;

public class App extends Application {
    @Override public void onCreate() {
        super.onCreate();
        BuildInfo.init(this);
        EngineService.createChannels(this);
        EventQueue.get(this);
    }
}

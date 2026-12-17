package jp.sukima.kmdialer;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** エンジンとの通信（追加の部品なし：HttpURLConnection だけで書く） */
public final class Net {
    private Net() {}

    public static final class Res {
        public final int code;
        public final String body;
        Res(int code, String body) { this.code = code; this.body = body; }
        public boolean ok() { return code >= 200 && code < 300; }
        public JSONObject json() {
            try { return new JSONObject(body == null || body.isEmpty() ? "{}" : body); } catch (Exception e) { return new JSONObject(); }
        }
        /** エンジンの返事にある、人に読める説明 */
        public String message() {
            JSONObject j = json().optJSONObject("error");
            if (j != null && j.has("message")) return j.optString("message");
            return "HTTP " + code;
        }
    }

    public static Res postJson(String url, String token, JSONObject body) throws IOException {
        HttpURLConnection c = open(url, "POST", token, 20000);
        c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
        c.setDoOutput(true);
        byte[] b = body.toString().getBytes(StandardCharsets.UTF_8);
        c.setFixedLengthStreamingMode(b.length);
        try (OutputStream os = c.getOutputStream()) { os.write(b); }
        return read(c);
    }

    public static Res get(String url, String token) throws IOException {
        return read(open(url, "GET", token, 20000));
    }

    /** 録音のファイルを、そのまま本文にして送る */
    public static Res putFile(String url, String token, File f, String mime) throws IOException {
        HttpURLConnection c = open(url, "PUT", token, 120000);
        c.setRequestProperty("Content-Type", mime == null ? "audio/mp4" : mime);
        c.setDoOutput(true);
        c.setFixedLengthStreamingMode(f.length());
        try (InputStream in = new FileInputStream(f); OutputStream os = c.getOutputStream()) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
        }
        return read(c);
    }

    public static Res putStream(String url, String token, InputStream in, long length, String mime) throws IOException {
        HttpURLConnection c = open(url, "PUT", token, 120000);
        c.setRequestProperty("Content-Type", mime == null ? "audio/mp4" : mime);
        c.setDoOutput(true);
        if (length > 0) c.setFixedLengthStreamingMode(length); else c.setChunkedStreamingMode(64 * 1024);
        try (OutputStream os = c.getOutputStream()) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
        } finally {
            try { in.close(); } catch (Exception ignored) { }
        }
        return read(c);
    }

    static HttpURLConnection open(String url, String method, String token, int readTimeout) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setRequestMethod(method);
        c.setConnectTimeout(15000);
        c.setReadTimeout(readTimeout);
        c.setUseCaches(false);
        c.setRequestProperty("Accept", "application/json");
        c.setRequestProperty("User-Agent", "KawashimaSimDialer/" + BuildInfo.versionName());
        if (token != null && !token.isEmpty()) c.setRequestProperty("Authorization", "Bearer " + token);
        return c;
    }

    static Res read(HttpURLConnection c) throws IOException {
        int code = c.getResponseCode();
        InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
        String body = "";
        if (in != null) {
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
            in.close();
            body = bo.toString("UTF-8");
        }
        c.disconnect();
        return new Res(code, body);
    }

    /** Server-Sent Events を受け取り続ける（呼んだスレッドで回る。切れたら戻る） */
    public interface SseHandler {
        void onOpen();
        void onEvent(String event, String data);
        boolean stopped();
    }

    public static void sse(String url, String token, SseHandler h) throws IOException {
        HttpURLConnection c = open(url, "GET", token, 70000); // エンジンは20秒ごとに ping を送る。70秒こなければ切れたとみなす
        c.setRequestProperty("Accept", "text/event-stream");
        int code = c.getResponseCode();
        if (code != 200) {
            Res r = read(c);
            throw new SseHttpError(code, r.message());
        }
        h.onOpen();
        try (BufferedReader br = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8))) {
            String event = "message";
            StringBuilder data = new StringBuilder();
            String line;
            while (!h.stopped() && (line = br.readLine()) != null) {
                if (line.isEmpty()) {
                    if (data.length() > 0) h.onEvent(event, data.toString());
                    event = "message";
                    data.setLength(0);
                } else if (line.startsWith("event:")) {
                    event = line.substring(6).trim();
                } else if (line.startsWith("data:")) {
                    if (data.length() > 0) data.append('\n');
                    data.append(line.substring(5).trim());
                }
            }
        } finally {
            c.disconnect();
        }
    }

    public static final class SseHttpError extends IOException {
        public final int code;
        SseHttpError(int code, String msg) { super(msg); this.code = code; }
    }
}

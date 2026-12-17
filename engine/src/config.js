// 設定（環境変数）。Railway の「Variables」で設定する値は、ここにまとめる。
import crypto from 'node:crypto';
import path from 'node:path';

function bool(v, d) {
  if (v === undefined || v === null || v === '') return d;
  return /^(1|true|yes|on)$/i.test(String(v));
}
function int(v, d) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : d;
}
function list(v, d) {
  if (!v) return d;
  return String(v).split(',').map((s) => s.trim()).filter(Boolean);
}

export function loadConfig(env = process.env) {
  const dataDir = path.resolve(env.DATA_DIR || (env.RAILWAY_VOLUME_MOUNT_PATH || './.data'));
  const cfg = {
    port: int(env.PORT, 8787),
    host: env.HOST || '0.0.0.0',
    // 公開URL（Railway の Public Domain）。端末へのペアリング用リンク・QR に入る
    publicUrl: (env.PUBLIC_URL || (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : '')).replace(/\/+$/, ''),
    databaseUrl: env.DATABASE_URL || '',
    dataDir,
    // 管理画面の初回設定コード。未設定なら起動時に作り、ログに出す（Railway の Deploy Logs で見られる）
    setupCode: env.SETUP_CODE || '',
    // v126 のアプリ（GitHub Pages）など、このエンジンを呼んでよいブラウザーの Origin
    allowedOrigins: list(env.ALLOWED_ORIGINS, ['https://sukima-group.github.io']),
    // CI（GitHub Actions）から発信アプリ（APK）を自動で届けるためのキー
    releaseKey: env.RELEASE_KEY || '',
    // API キー（外部システム連携用。読み取り専用）
    apiKey: env.API_KEY || '',
    trustProxy: bool(env.TRUST_PROXY, true),
    secureCookies: bool(env.SECURE_COOKIES, !!(env.RAILWAY_PUBLIC_DOMAIN || env.PUBLIC_URL?.startsWith('https'))),
    maxUploadBytes: int(env.MAX_UPLOAD_MB, 200) * 1024 * 1024,
    workersEnabled: bool(env.WORKERS, true),
    logLevel: env.LOG_LEVEL || 'info',
    // テストのときだけ使う：時計を止める等
    testMode: bool(env.KM_TEST, false),
    instanceId: crypto.randomBytes(4).toString('hex'),
  };
  return cfg;
}

// 川嶋メソッド SIM発信エンジン：起動
import { loadConfig } from './src/config.js';
import { createApp } from './src/app.js';

const cfg = loadConfig();
const log = {
  info: (...a) => console.log(new Date().toISOString(), ...a),
  warn: (...a) => console.warn(new Date().toISOString(), ...a),
  error: (...a) => console.error(new Date().toISOString(), ...a),
};

const HINT_UID = 'Railway で Volume を付けたときは、Variables に RAILWAY_RUN_UID=0 を足して、もう一度デプロイしてください（Volume は root の持ち物として付くため）';
let app;
try {
  app = await createApp(cfg, { log });
} catch (e) {
  log.error('[engine] 起動できませんでした：', e.message);
  if (e.code === 'EACCES' || e.code === 'EPERM') log.error(`[engine] データの置き場（${cfg.dataDir}）に書けません。${HINT_UID}`);
  process.exit(1);
}
if (!app.ctx.storage.writable()) log.error(`[engine] ⚠️ 録音・APK の置き場（${cfg.dataDir}/files）に書けません。${HINT_UID}`);
app.server.listen(cfg.port, cfg.host, async () => {
  log.info(`[engine] v${app.ctx.version} listening on ${cfg.host}:${cfg.port} (db=${app.ctx.db.kind}, data=${cfg.dataDir})`);
  if (await app.ctx.auth.needsSetup()) {
    log.info('──────────────────────────────────────────────');
    log.info(`[engine] 初回設定コード（管理画面の「はじめの設定」で入れます）: ${cfg.setupCode}`);
    if (cfg.generatedSetupCode) log.info('[engine] ※ このコードは起動のたびに変わります。決めておくときは、環境変数 SETUP_CODE を設定してください');
    log.info('──────────────────────────────────────────────');
  }
  if (!process.env.DATABASE_URL && !process.env.RAILWAY_VOLUME_MOUNT_PATH && process.env.RAILWAY_ENVIRONMENT) {
    log.warn('[engine] ⚠️ DATABASE_URL も Volume もありません。再デプロイでデータが消えます（Postgres を追加するか、Volume を /data に付けてください）');
  }
});
app.startWorkers();

let stopping = false;
async function stop(sig) {
  if (stopping) return;
  stopping = true;
  log.info(`[engine] ${sig} を受け取りました。止めています…`);
  const t = setTimeout(() => process.exit(0), 8000);
  t.unref();
  try { await app.close(); } catch (e) { log.error('[engine] close', e.message); }
  process.exit(0);
}
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
process.on('unhandledRejection', (e) => log.error('[engine] unhandledRejection', e));

// データベースの入口。DATABASE_URL があれば PostgreSQL（pg）、無ければ PGlite（ファイルに保存する PostgreSQL）を使う。
// どちらも同じ SQL で動く。
import fs from 'node:fs';
import path from 'node:path';
import { MIGRATIONS } from './migrations.js';

function wrap(q, raw) {
  return {
    async raw(sql) { return raw(sql); },
    async query(sql, params = []) { return q(sql, params); },
    async one(sql, params = []) { const r = await q(sql, params); return r.rows[0] || null; },
    async many(sql, params = []) { const r = await q(sql, params); return r.rows; },
    async exec(sql, params = []) { const r = await q(sql, params); return r.affectedRows ?? r.rowCount ?? 0; },
  };
}

export async function openDb(cfg, log = console) {
  if (cfg.databaseUrl) {
    const pg = (await import('pg')).default;
    pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));
    pg.types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));
    const ssl = /sslmode=require|\.railway\.app|proxy\.rlwy\.net/.test(cfg.databaseUrl) && !/sslmode=disable/.test(cfg.databaseUrl)
      ? { rejectUnauthorized: false } : undefined;
    const pool = new pg.Pool({ connectionString: cfg.databaseUrl, max: 10, ssl, idleTimeoutMillis: 30000 });
    pool.on('error', (e) => log.error?.('[db] pool error', e.message));
    const base = wrap((sql, params) => pool.query(sql, params), (sql) => pool.query(sql));
    const db = {
      kind: 'postgres',
      ...base,
      async tx(fn) {
        const client = await pool.connect();
        try {
          await client.query('begin');
          const r = await fn(wrap((sql, params) => client.query(sql, params), (sql) => client.query(sql)));
          await client.query('commit');
          return r;
        } catch (e) {
          try { await client.query('rollback'); } catch { /* 何もしない */ }
          throw e;
        } finally { client.release(); }
      },
      async close() { await pool.end(); },
    };
    await migrate(db, log);
    return db;
  }
  const { PGlite } = await import('@electric-sql/pglite');
  const parsers = { 20: (v) => (v === null ? null : Number(v)), 1700: (v) => (v === null ? null : parseFloat(v)) };
  let pgl;
  if (cfg.memoryDb) {
    pgl = new PGlite({ parsers });
  } else {
    const dir = path.join(cfg.dataDir, 'pgdata');
    fs.mkdirSync(dir, { recursive: true });
    pgl = new PGlite(dir, { parsers });
  }
  await pgl.waitReady;
  // PGlite は1本の接続。トランザクションは順番待ちにする
  let chain = Promise.resolve();
  const serial = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };
  const base = wrap((sql, params) => serial(() => pgl.query(sql, params)), (sql) => serial(() => pgl.exec(sql)));
  const db = {
    kind: 'pglite',
    ...base,
    async tx(fn) {
      return serial(() => pgl.transaction(async (t) => fn(wrap((sql, params) => t.query(sql, params), (sql) => t.exec(sql)))));
    },
    async close() { await pgl.close(); },
  };
  await migrate(db, log);
  return db;
}

async function migrate(db, log) {
  await db.query('create table if not exists schema_migrations (id int primary key, name text not null, applied_at timestamptz not null default now())');
  const done = new Set((await db.many('select id from schema_migrations')).map((r) => r.id));
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    await db.tx(async (t) => {
      // 1つの移行に複数の文がある（pg は単純問い合わせ、PGlite は exec で流す）
      await t.raw(m.sql);
      await t.query('insert into schema_migrations (id, name) values ($1, $2)', [m.id, m.name]);
    });
    log.info?.(`[db] migration ${m.id} (${m.name}) applied`);
  }
}

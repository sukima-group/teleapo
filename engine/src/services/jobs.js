// うしろで進める仕事（ドライブへの転送・AI・外部への知らせ）。失敗したら、間をあけてやり直す。
import crypto from 'node:crypto';
import { relayRecordingToGas } from './gas.js';
import { analyzeRecording } from './ai.js';
import { clampStr } from '../util.js';

const BACKOFF_SEC = [60, 300, 900, 3600, 3 * 3600, 6 * 3600, 12 * 3600];
const MAX_ATTEMPTS = 8;

export class Jobs {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; this.running = false; this.fetch = fetch; }

  async enqueue(kind, ref, payload = {}, delaySec = 0) {
    await this.db.query(`insert into jobs (kind, ref, payload, next_at) values ($1, $2, $3, now() + ($4 || ' seconds')::interval)`,
      [kind, ref || null, JSON.stringify(payload), String(delaySec)]);
  }

  async webhook(event, data) {
    const w = await this.ctx.settings.get('webhooks');
    for (const h of w.list || []) {
      if (!h?.url) continue;
      if (Array.isArray(h.events) && h.events.length && !h.events.includes(event)) continue;
      await this.enqueue('webhook', event, { url: h.url, secret: h.secret || '', event, data });
    }
  }

  async tick(limit = 5) {
    if (this.running) return 0;
    this.running = true;
    let n = 0;
    try {
      const due = await this.db.many('select * from jobs where done_at is null and next_at <= now() order by next_at limit $1', [limit]);
      for (const j of due) { await this.run(j); n++; }
    } finally { this.running = false; }
    return n;
  }

  async run(j) {
    try {
      let res;
      if (j.kind === 'gas_recording') {
        const rec = await this.db.one('select * from recordings where id = $1', [j.payload.recordingId]);
        if (!rec) return this.finish(j, 'gone');
        res = await relayRecordingToGas(this.ctx, rec, this.fetch);
        const status = res.ok ? (res.skipped === 'already' ? 'already' : 'done') : (res.skipped || 'skipped');
        await this.db.query('update recordings set gas_status = $2, gas_message = $3, gas_at = now() where id = $1', [rec.id, status, clampStr(res.message || res.path || '', 200)]);
      } else if (j.kind === 'ai_recording') {
        const rec = await this.db.one('select * from recordings where id = $1', [j.payload.recordingId]);
        if (!rec) return this.finish(j, 'gone');
        res = await analyzeRecording(this.ctx, rec, this.fetch);
        if (res.retryLater) return this.retry(j, res.message, 3600);
        if (res.skipped) await this.db.query('update recordings set ai_status = $2 where id = $1', [rec.id, 'skipped:' + res.skipped]);
      } else if (j.kind === 'webhook') {
        const body = JSON.stringify({ event: j.payload.event, at: new Date().toISOString(), data: j.payload.data });
        const sig = j.payload.secret ? crypto.createHmac('sha256', j.payload.secret).update(body).digest('hex') : '';
        const r = await this.fetch(j.payload.url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-KM-Event': j.payload.event, ...(sig ? { 'X-KM-Signature': `sha256=${sig}` } : {}) }, body, signal: AbortSignal.timeout(15000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
      } else {
        return this.finish(j, 'unknown kind');
      }
      return this.finish(j, null);
    } catch (e) {
      return this.retry(j, e.message);
    }
  }

  async finish(j, note) {
    await this.db.query('update jobs set done_at = now(), last_error = $2 where id = $1', [j.id, note]);
  }
  async retry(j, err, minDelay = 0) {
    const attempts = j.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      await this.db.query('update jobs set attempts = $2, last_error = $3, done_at = now() where id = $1', [j.id, attempts, clampStr(`あきらめました: ${err}`, 300)]);
      if (j.kind === 'gas_recording') await this.db.query(`update recordings set gas_status = 'failed', gas_message = $2 where id = $1`, [j.payload.recordingId, clampStr(err, 200)]);
      if (j.kind === 'ai_recording') await this.db.query(`update recordings set ai_status = 'failed' where id = $1`, [j.payload.recordingId]);
      return;
    }
    const delay = Math.max(minDelay, BACKOFF_SEC[Math.min(attempts - 1, BACKOFF_SEC.length - 1)]);
    await this.db.query(`update jobs set attempts = $2, last_error = $3, next_at = now() + ($4 || ' seconds')::interval where id = $1`, [j.id, attempts, clampStr(err, 300), String(delay)]);
    if (j.kind === 'gas_recording') await this.db.query(`update recordings set gas_status = 'retrying', gas_message = $2 where id = $1`, [j.payload.recordingId, clampStr(err, 200)]);
  }

  async stats() {
    return this.db.one(`select count(*) filter (where done_at is null)::int as pending, count(*) filter (where done_at is null and attempts > 0)::int as retrying,
      count(*) filter (where done_at > now() - interval '1 day')::int as done_day from jobs`);
  }
}

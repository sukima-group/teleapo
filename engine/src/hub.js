// リアルタイムの配信（Server-Sent Events）。端末への指示・アポインターの画面・管理者のライブ画面に使う。
// WebSocket ではなく SSE にしたのは、Android アプリが追加の部品なしで受け取れ、Railway の HTTP でもそのまま通るため。
import { newToken } from './util.js';

export class Hub {
  constructor({ heartbeatMs = 20000, log = console } = {}) {
    this.channels = new Map(); // channel -> Set(conn)
    this.conns = new Set();
    this.seq = 0;
    this.log = log;
    this.tickets = new Map();
    this.timer = setInterval(() => this.heartbeat(), heartbeatMs);
    this.timer.unref?.();
  }

  open(req, res, { channels = [], kind = 'client', meta = {}, onClose } = {}) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    const conn = { res, kind, meta, channels: new Set(), openedAt: Date.now(), closed: false };
    for (const ch of channels) this.join(conn, ch);
    this.conns.add(conn);
    const close = () => {
      if (conn.closed) return;
      conn.closed = true;
      for (const ch of conn.channels) this.channels.get(ch)?.delete(conn);
      this.conns.delete(conn);
      try { onClose?.(conn); } catch (e) { this.log.error?.('[hub] onClose', e); }
    };
    req.on('close', close);
    res.on('error', close);
    conn.close = () => { try { res.end(); } catch { /* 何もしない */ } close(); };
    return conn;
  }

  join(conn, ch) {
    if (!this.channels.has(ch)) this.channels.set(ch, new Set());
    this.channels.get(ch).add(conn);
    conn.channels.add(ch);
  }

  send(conn, event, data) {
    if (conn.closed) return false;
    const id = ++this.seq;
    try {
      conn.res.write(`id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data ?? {})}\n\n`);
      return true;
    } catch { return false; }
  }

  publish(ch, event, data) {
    const set = this.channels.get(ch);
    if (!set || !set.size) return 0;
    let n = 0;
    for (const c of set) if (this.send(c, event, data)) n++;
    return n;
  }

  count(ch) { return this.channels.get(ch)?.size || 0; }
  connsOf(ch) { return [...(this.channels.get(ch) || [])]; }

  heartbeat() {
    const now = Date.now();
    for (const c of this.conns) {
      try { c.res.write(`: ping ${now}\n\n`); } catch { /* 閉じたら close が呼ばれる */ }
    }
    for (const [k, t] of this.tickets) if (t.exp < now) this.tickets.delete(k);
  }

  /** EventSource はヘッダーを付けられないため、短い時間だけ使える入場券を渡す */
  ticket(payload, ttlMs = 60000) {
    const t = newToken(24);
    this.tickets.set(t, { payload, exp: Date.now() + ttlMs });
    return t;
  }
  redeem(t) {
    const e = this.tickets.get(String(t || ''));
    if (!e) return null;
    this.tickets.delete(String(t));
    if (e.exp < Date.now()) return null;
    return e.payload;
  }

  closeAll() {
    clearInterval(this.timer);
    for (const c of [...this.conns]) c.close?.();
  }
}

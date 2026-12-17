// 発信アプリ（Android）のまね。テストと、実機が無いときの動作確認に使う。
// 使い方（単体で）: node test/sim/device-sim.js --engine http://localhost:8787 --code ABCD2345
import { openSse } from './sse.js';

export class DeviceSim {
  constructor({ base, token, deviceId, log = () => {} }) {
    this.base = base; this.token = token; this.deviceId = deviceId; this.log = log;
    this.commands = []; this.configs = []; this.eid = 0; this.stream = null;
    // 発信の指示が来たときのふるまい（テストで書きかえる）
    this.scenario = { answered: true, ringMs: 150, talkMs: 300, talkSec: 42, ringSec: 9, fail: null, noAck: false };
    this.waiters = [];
  }

  static async pair(base, code, info = {}) {
    const res = await fetch(`${base}/api/device/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, info: { model: 'Galaxy A25 (sim)', os: 'Android 15', appVersion: '1.0.0', appVersionCode: 1, sims: [{ slot: 0, carrier: 'Y!mobile', number: '08012345678' }], ...info } }) });
    const j = await res.json();
    if (!res.ok) throw Object.assign(new Error(j.error?.message || 'pair failed'), { status: res.status, body: j });
    return new DeviceSim({ base, token: j.token, deviceId: j.deviceId });
  }

  connect() {
    return new Promise((resolve, reject) => {
      let opened = false;
      this.stream = openSse(`${this.base}/api/device/stream`, {
        headers: { Authorization: `Bearer ${this.token}` },
        onOpen: () => { opened = true; },
        onEvent: (ev, data) => this.onEvent(ev, data, resolve),
        onError: (e) => { if (!opened) reject(e); else this.log('stream error', e.message); },
      });
    });
  }
  close() { this.stream?.close(); }

  onEvent(ev, data, resolveConnect) {
    if (ev === 'config') { this.configs.push(data); resolveConnect?.(data); }
    if (ev === 'command') { this.commands.push(data); this.handleCommand(data); }
    if (ev === 'revoked') this.revoked = data;
    for (const w of [...this.waiters]) if (w.ev === ev && w.pred(data)) { this.waiters.splice(this.waiters.indexOf(w), 1); w.resolve(data); }
  }
  waitFor(ev, pred = () => true, ms = 4000) {
    return new Promise((resolve, reject) => {
      const w = { ev, pred, resolve };
      this.waiters.push(w);
      setTimeout(() => { const i = this.waiters.indexOf(w); if (i >= 0) { this.waiters.splice(i, 1); reject(new Error(`timeout waiting ${ev}`)); } }, ms);
    });
  }

  async send(events) {
    const evs = events.map((e) => ({ eid: `e${++this.eid}`, at: Date.now(), ...e }));
    const res = await fetch(`${this.base}/api/device/events`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` }, body: JSON.stringify({ sentAt: Date.now(), events: evs }) });
    const j = await res.json();
    if (!res.ok) throw Object.assign(new Error(j.error?.message || 'events failed'), { status: res.status });
    return j;
  }

  async handleCommand(c) {
    const s = this.scenario;
    if (c.type === 'ping') { await this.send([{ type: 'ack', cmd: c.cmd, ok: true }]); return; }
    if (c.type === 'sms') {
      await this.send([{ type: 'ack', cmd: c.cmd, ok: true }, { type: 'sms.status', smsId: c.smsId, status: 'sent' }]);
      setTimeout(() => this.send([{ type: 'sms.status', smsId: c.smsId, status: 'delivered' }]).catch(() => {}), 50);
      return;
    }
    if (c.type === 'hangup') {
      await this.send([{ type: 'ack', cmd: c.cmd, ok: true }]);
      if (this.current && this.current.callId === c.callId) { clearTimeout(this.current.timer); await this.finish(this.current, true); }
      return;
    }
    if (c.type !== 'dial') return;
    if (s.noAck) return;
    if (s.fail) {
      const reason = s.fail, error = s.failError || '発信できませんでした（テスト）';
      if (s.failOnce) { s.fail = null; s.failError = null; s.failOnce = false; }
      await this.send([{ type: 'ack', cmd: c.cmd, ok: false, callId: c.callId, reason, error }]);
      return;
    }
    const dialAt = Date.now();
    await this.send([{ type: 'ack', cmd: c.cmd, ok: true }, { type: 'call.dialing', callId: c.callId, at: dialAt, slot: c.slot }]);
    await new Promise((r) => setTimeout(r, 30));
    await this.send([{ type: 'call.offhook', callId: c.callId, at: Date.now() }]);
    const cur = { callId: c.callId, dialAt, to: c.to };
    this.current = cur;
    cur.timer = setTimeout(() => this.finish(cur, false).catch(() => {}), s.ringMs + s.talkMs);
  }
  async finish(cur, hungUp) {
    if (cur.done) return; cur.done = true;
    const s = this.scenario;
    const answered = hungUp ? s.answered && s.talkSec > 0 : s.answered;
    await this.send([{ type: 'call.ended', callId: cur.callId, dialAt: cur.dialAt, endAt: Date.now(), talkSec: answered ? s.talkSec : 0, ringSec: s.ringSec, answered, callLogId: 1000 + this.eid, logMatched: true }]);
    this.current = null;
  }

  async status(extra = {}) {
    return this.send([{ type: 'status', battery: 80, charging: false, signal: 3, network: '4G', perms: { call: true, phoneState: true, callLog: true, audio: true, sms: true }, rec: { sync: true, ok: true, folder: 'Recordings/Call' }, ...extra }]);
  }

  async uploadRecording(buf, q = {}) {
    const qs = new URLSearchParams({ fileName: q.fileName || `通話録音 0312345678_${Date.now()}.m4a`, recordedAt: String(q.recordedAt || Date.now()), ...(q.callId ? { callId: q.callId } : {}) });
    const res = await fetch(`${this.base}/api/device/recordings?${qs}`, { method: 'PUT', headers: { 'Content-Type': q.mime || 'audio/mp4', Authorization: `Bearer ${this.token}` }, body: buf });
    const j = await res.json();
    if (!res.ok) throw Object.assign(new Error(j.error?.message || 'upload failed'), { status: res.status });
    return j;
  }
}

// 単体で動かすとき
if (import.meta.url === `file://${process.argv[1]}`) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? [...a, [v.slice(2), arr[i + 1]]] : a), []));
  const base = args.engine || 'http://localhost:8787';
  const sim = await DeviceSim.pair(base, args.code);
  sim.log = (...a) => console.log('[sim]', ...a);
  await sim.connect();
  await sim.status();
  console.log(`[sim] つながりました（端末 ${sim.deviceId}）。発信の指示を待っています…`);
  setInterval(() => sim.status().catch(() => {}), 30000);
}

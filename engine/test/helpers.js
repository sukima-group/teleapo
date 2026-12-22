// テストの道具：メモリの DB でエンジンを起こし、管理画面・アポインター・端末のふりをする
import './no-real-gas.js';   // v131: 本物の GAS へは、どの経路でもつながない（いちばん先に読む）
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/app.js';
import { openSse } from './sim/sse.js';
import { DeviceSim } from './sim/device-sim.js';

export async function startEngine(env = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kmeng-'));
  const cfg = loadConfig({ DATA_DIR: dataDir, SETUP_CODE: 'SETUP-TEST', KM_TEST: '1', RELEASE_KEY: 'rel-key-123', API_KEY: 'api-key-123', ALLOWED_ORIGINS: 'https://sukima-group.github.io', ...env });
  cfg.memoryDb = true;
  const quiet = { info() {}, warn() {}, error: (...a) => { if (process.env.KM_VERBOSE) console.error(...a); } };
  const app = await createApp(cfg, { log: quiet });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  const base = `http://127.0.0.1:${port}`;
  app.startWorkers();
  return {
    app, base, ctx: app.ctx, dataDir,
    async stop() { await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); },
  };
}

/** 管理画面のふり（クッキーを覚える） */
export class ConsoleClient {
  constructor(base) { this.base = base; this.cookie = ''; }
  async req(method, p, body, { raw = false, headers = {} } = {}) {
    const h = { ...headers };
    if (this.cookie) h.Cookie = this.cookie;
    if (method !== 'GET') h['X-KM-Client'] = 'console';
    let b;
    if (body !== undefined && !Buffer.isBuffer(body)) { h['Content-Type'] = 'application/json'; b = JSON.stringify(body); } else b = body;
    const res = await fetch(this.base + p, { method, headers: h, body: b });
    const sc = res.headers.get('set-cookie');
    if (sc) { const m = sc.match(/km_sess=([^;]*)/); if (m) this.cookie = m[1] ? `km_sess=${m[1]}` : ''; }
    if (raw) return res;
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(j.error?.message || `HTTP ${res.status}`), { status: res.status, code: j.error?.code, body: j });
    return j;
  }
  get(p) { return this.req('GET', p); }
  post(p, b) { return this.req('POST', p, b ?? {}); }
  patch(p, b) { return this.req('PATCH', p, b ?? {}); }
  put(p, b) { return this.req('PUT', p, b ?? {}); }
  del(p) { return this.req('DELETE', p); }
  async setupOwner() {
    return this.post('/api/setup', { code: 'SETUP-TEST', email: 'owner@example.com', name: '市川', password: 'Owner-pass-1234' });
  }
}

/** アポインターのアプリのふり（Bearer トークン） */
export class AgentClient {
  constructor(base, token) { this.base = base; this.token = token; this.events = []; this.waiters = []; }
  static async link(base, code, pin) {
    const res = await fetch(`${base}/api/agent/link`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://sukima-group.github.io' }, body: JSON.stringify({ code, pin, client: 'test' }) });
    const j = await res.json();
    if (!res.ok) throw Object.assign(new Error(j.error?.message), { status: res.status, code: j.error?.code });
    return Object.assign(new AgentClient(base, j.token), { agent: j.agent, linkRes: j });
  }
  async req(method, p, body) {
    const res = await fetch(this.base + p, { method, headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(j.error?.message || `HTTP ${res.status}`), { status: res.status, code: j.error?.code, body: j });
    return j;
  }
  get(p) { return this.req('GET', p); }
  post(p, b) { return this.req('POST', p, b ?? {}); }
  async listen() {
    const { ticket } = await this.post('/api/agent/ticket');
    await new Promise((resolve, reject) => {
      this.stream = openSse(`${this.base}/api/agent/stream?ticket=${ticket}`, {
        onOpen: () => resolve(),
        onError: (e) => reject(e),
        onEvent: (ev, data) => {
          this.events.push({ ev, data });
          for (const w of [...this.waiters]) if (w.ev === ev && w.pred(data)) { this.waiters.splice(this.waiters.indexOf(w), 1); w.resolve(data); }
        },
      });
    });
  }
  waitFor(ev, pred = () => true, ms = 4000) {
    const hit = this.events.find((e) => e.ev === ev && pred(e.data) && !e.used);
    if (hit) { hit.used = true; return Promise.resolve(hit.data); }
    return new Promise((resolve, reject) => {
      const w = { ev, pred, resolve };
      this.waiters.push(w);
      setTimeout(() => { const i = this.waiters.indexOf(w); if (i >= 0) { this.waiters.splice(i, 1); reject(new Error(`timeout waiting ${ev}`)); } }, ms);
    });
  }
  close() { this.stream?.close(); }
}

/** よく使う準備：所有者・アポインター・アプリの接続・端末の接続まで */
export async function fullSetup(base, { name = '山田花子', pin = '101' } = {}) {
  const con = new ConsoleClient(base);
  await con.setupOwner();
  const { agent } = await con.post('/api/agents', { name, pin });
  const l1 = await con.post(`/api/agents/${agent.id}/link`, { purpose: 'agent' });
  const ag = await AgentClient.link(base, l1.code, pin);
  const l2 = await con.post(`/api/agents/${agent.id}/link`, { purpose: 'device' });
  const dev = await DeviceSim.pair(base, l2.code);
  await dev.connect();
  await dev.status();
  return { con, agent, ag, dev };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(fn, ms = 4000, step = 50) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(step); }
  throw new Error('until: timeout');
}

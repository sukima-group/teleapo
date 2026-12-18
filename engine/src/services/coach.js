// 文字で聞く・ささやく（SV のモニタリング）
// SIM の通話の音声は、Android のきまりで、ほかのアプリからは取れません。そこで：
// - 聞く：アポインターのアプリ（スピーカー通話＋「文字起こし」）の文字を、その場で SV の画面に流す
// - ささやく：SV が打った短い文字を、アポインターのアプリの画面に出す（相手には聞こえない）。アポインターが「了解」を押すと、SV に既読が出る
// 文字起こしは、エンジンに残しません（メモリーだけ。最後の更新から30分で消える）。通話の記録には、これまでどおり v126 が残します。
import { bad } from '../http.js';
import { newToken } from '../util.js';

const KEEP_MS = 30 * 60000;      // 文字起こしを置いておく時間（最後の更新から）
const WH_KEEP_MS = 12 * 3600000; // ささやきの履歴（その日のうち）
const MAX_LINES = 400;
const MAX_LINE = 300;
export const MAX_WHISPER = 140;

/** 制御文字を除き、空白をまとめ、長さを切る */
export function cleanText(s, n) {
  const t = String(s ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) : t;
}

/** 見くらべる形（全角・半角や空白のちがいを、そろえる） */
const norm = (s) => String(s || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();

export class Coach {
  constructor(ctx) {
    this.ctx = ctx;
    this.alerts = [];       // キーワードの知らせ（新しい順・50件まで。メモリーだけ）
    this.alertAt = new Map(); // agentId|言葉 -> 最後に知らせた時刻（同じ言葉は1分に1回）
    this.words = { at: 0, list: [] };
    this.tx = new Map(); // agentId -> { callUid, lines:[{t,text,at}], interim, startedAt, updatedAt }
    this.wh = new Map(); // agentId -> [{ id, from, fromId, text, at, delivered, ackAt }]
    this.timer = setInterval(() => this.sweep(), 60000);
    this.timer.unref?.();
  }

  stop() { clearInterval(this.timer); }

  sweep(now = Date.now()) {
    for (const [k, v] of this.tx) if (now - v.updatedAt > KEEP_MS) this.tx.delete(k);
    for (const [k, t] of this.alertAt) if (now - t > 3600000) this.alertAt.delete(k);
    this.alerts = this.alerts.filter((a) => now - a.at < KEEP_MS * 4);
    for (const [k, arr] of this.wh) {
      const keep = arr.filter((w) => now - w.at < WH_KEEP_MS);
      if (keep.length) this.wh.set(k, keep); else this.wh.delete(k);
    }
  }

  /** アプリから：新しく確定した行と、認識の途中の文字。reset（新しい通話のはじめ）で、前の文字は消す */
  async transcript(agent, b = {}) {
    const now = Date.now();
    const callUid = typeof b.callUid === 'string' && b.callUid ? cleanText(b.callUid, 40) : null;
    let cur = this.tx.get(agent.id);
    const reset = !!b.reset || !cur || !!(callUid && cur.callUid && callUid !== cur.callUid);
    if (reset) {
      cur = { callUid, lines: [], interim: '', startedAt: now, updatedAt: now };
      this.tx.set(agent.id, cur);
    }
    if (callUid && !cur.callUid) cur.callUid = callUid;
    const add = [];
    for (const l of Array.isArray(b.lines) ? b.lines.slice(0, 30) : []) {
      const text = cleanText(l && l.text, MAX_LINE);
      if (!text) continue;
      const t = Math.max(0, Math.min(36000, Math.round(Number(l.t) || 0)));
      add.push({ t, text, at: now });
    }
    cur.lines.push(...add);
    if (cur.lines.length > MAX_LINES) cur.lines.splice(0, cur.lines.length - MAX_LINES);
    cur.interim = cleanText(b.interim, MAX_LINE);
    cur.updatedAt = now;
    this.ctx.hub.publish('coach', 'tx', { agentId: agent.id, callUid: cur.callUid, add, interim: cur.interim, reset, at: now });
    if (add.length) await this.checkWords(agent, add, now);
    return { ok: true, lines: cur.lines.length };
  }

  async alertWords() {
    if (Date.now() - this.words.at > 30000) {
      const s = await this.ctx.settings.get('coach');
      this.words = { at: Date.now(), list: (s?.alertWords || []).map((w) => ({ w, n: norm(w) })).filter((x) => x.n) };
    }
    return this.words.list;
  }
  /** 新しい行にキーワードがあれば、SV の画面（coach）へ知らせる */
  async checkWords(agent, lines, now = Date.now()) {
    const words = await this.alertWords();
    if (!words.length) return;
    for (const l of lines) {
      const t = norm(l.text);
      for (const { w, n } of words) {
        if (!t.includes(n)) continue;
        const k = `${agent.id}|${n}`;
        if (now - (this.alertAt.get(k) || 0) < 60000) continue;
        this.alertAt.set(k, now);
        const a = { id: newToken(9), agentId: agent.id, agentName: agent.name || '', word: w, text: l.text, t: l.t, at: now };
        this.alerts.unshift(a);
        if (this.alerts.length > 50) this.alerts.length = 50;
        this.ctx.hub.publish('coach', 'txAlert', a);
      }
    }
  }
  /** SV の画面を開いたとき：最近の知らせ（2時間以内） */
  recentAlerts(limit = 20) {
    const since = Date.now() - 2 * 3600000;
    return this.alerts.filter((a) => a.at >= since).slice(0, limit);
  }

  /** SV から：アポインターの画面に、短い文字を出す。届いたアプリの数を返す（0＝アプリが開いていない） */
  whisper(user, agent, text) {
    const t = cleanText(text, MAX_WHISPER);
    if (!t) throw bad('text', 'ささやく文字を入れてください');
    const w = { id: newToken(9), from: cleanText(user.name || 'SV', 30) || 'SV', fromId: user.id, text: t, at: Date.now(), delivered: 0, ackAt: null };
    w.delivered = this.ctx.hub.publish(`agent:${agent.id}`, 'whisper', { id: w.id, from: w.from, text: w.text, at: w.at });
    const arr = this.wh.get(agent.id) || [];
    arr.push(w);
    if (arr.length > 30) arr.splice(0, arr.length - 30);
    this.wh.set(agent.id, arr);
    this.ctx.hub.publish('coach', 'whisper', { agentId: agent.id, ...w });
    return w;
  }

  /** アプリから：ささやきを見た（「了解」） */
  ack(agent, id) {
    const w = (this.wh.get(agent.id) || []).find((x) => x.id === String(id || ''));
    if (!w) return { ok: false };
    if (!w.ackAt) {
      w.ackAt = Date.now();
      this.ctx.hub.publish('coach', 'whisperAck', { agentId: agent.id, id: w.id, at: w.ackAt });
    }
    return { ok: true };
  }

  /** SV の画面を開いたとき：いまの文字起こしと、ささやきの履歴 */
  view(agentId) {
    const cur = this.tx.get(Number(agentId));
    return {
      transcript: cur ? { callUid: cur.callUid, lines: cur.lines, interim: cur.interim, startedAt: cur.startedAt, updatedAt: cur.updatedAt } : null,
      whispers: (this.wh.get(Number(agentId)) || []).slice(-20),
      appOpen: this.ctx.hub.count(`agent:${Number(agentId)}`) > 0,
    };
  }
}

// 管理画面のあちこちで使うもの：ライブの通り道（SSE）・役割の名前
import { toast } from './lib.js';

export const ROLE = { owner: '所有者', admin: '管理者', supervisor: 'SV（監督）', viewer: '閲覧のみ' };
export function can(user, ...roles) { return roles.includes(user.role); }

/** ライブの通り道：管理画面全体で1本。ページは購読するだけ */
const liveBus = { subs: new Set(), on: false };
export function onLive(fn) { liveBus.subs.add(fn); return () => liveBus.subs.delete(fn); }
export function startLive(setOn) {
  let es = null; let stop = false; let retry = 1000;
  const open = () => {
    if (stop) return;
    es = new EventSource('/api/live/stream');
    es.onopen = () => { retry = 1000; setOn(true); for (const f of liveBus.subs) f('open', {}); };
    for (const ev of ['call', 'device', 'agent', 'incoming', 'sms', 'devlog', 'tx', 'whisper', 'whisperAck', 'txAlert']) {
      es.addEventListener(ev, (m) => {
        let d = {}; try { d = JSON.parse(m.data); } catch { /* 空 */ }
        for (const f of liveBus.subs) f(ev, d);
        if (ev === 'incoming') toast(`📞 折り返しの着信：${d.lead?.co || d.numberMasked || ''}${d.history?.[0]?.resultLabel ? `（前回 ${d.history[0].resultLabel}）` : ''}`, 'in');
      });
    }
    es.onerror = () => { setOn(false); es.close(); setTimeout(open, retry); retry = Math.min(15000, retry * 2); };
  };
  open();
  return () => { stop = true; es?.close(); };
}


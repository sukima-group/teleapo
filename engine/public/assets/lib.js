// 共通：表示の部品・API の呼び出し・書式・グラフ
import { h, render } from '/vendor/preact.mjs';
import { useState, useEffect, useRef, useMemo, useCallback } from '/vendor/hooks.mjs';
import htm from '/vendor/htm.mjs';

export const html = htm.bind(h);
export { h, render, useState, useEffect, useRef, useMemo, useCallback };

// ───── API ─────
export class ApiError extends Error {
  constructor(status, code, message, body) { super(message); this.status = status; this.code = code; this.body = body; }
}
let onUnauthorized = () => {};
export function setUnauthorizedHandler(fn) { onUnauthorized = fn; }

export async function api(method, path, body, { raw = false } = {}) {
  const opt = { method, headers: { 'X-KM-Client': 'console' }, credentials: 'same-origin' };
  if (body !== undefined) {
    if (body instanceof Blob || body instanceof ArrayBuffer) { opt.body = body; opt.headers['Content-Type'] = 'application/octet-stream'; }
    else { opt.body = JSON.stringify(body); opt.headers['Content-Type'] = 'application/json'; }
  }
  const res = await fetch(path, opt);
  if (raw) return res;
  let j = {};
  try { j = await res.json(); } catch { /* 空の返事 */ }
  if (!res.ok) {
    if (res.status === 401 && j?.error?.code === 'unauthorized') onUnauthorized();
    throw new ApiError(res.status, j?.error?.code, j?.error?.message || `エラー（HTTP ${res.status}）`, j);
  }
  return j;
}
export const get = (p) => api('GET', p);
export const post = (p, b) => api('POST', p, b ?? {});
export const put = (p, b) => api('PUT', p, b ?? {});
export const patch = (p, b) => api('PATCH', p, b ?? {});
export const del = (p) => api('DELETE', p);

export function qs(o) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o || {})) if (v !== undefined && v !== null && v !== '') p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
}

// ───── 書式 ─────
const JST = 'Asia/Tokyo';
export function fmtSec(s) {
  if (s === null || s === undefined || Number.isNaN(Number(s))) return '—';
  const n = Math.max(0, Math.round(Number(s)));
  const h = Math.floor(n / 3600), m = Math.floor((n % 3600) / 60), x = n % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`;
}
export function fmtDur(s) {
  if (s === null || s === undefined) return '—';
  const n = Math.round(Number(s));
  if (n < 60) return `${n}秒`;
  if (n < 3600) return `${Math.floor(n / 60)}分${n % 60 ? `${n % 60}秒` : ''}`;
  return `${Math.floor(n / 3600)}時間${Math.floor((n % 3600) / 60)}分`;
}
export function fmtTime(d) { return d ? new Date(d).toLocaleTimeString('ja-JP', { timeZone: JST, hour: '2-digit', minute: '2-digit' }) : '—'; }
export function fmtDT(d) { return d ? new Date(d).toLocaleString('ja-JP', { timeZone: JST, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'; }
export function fmtDTs(d) { return d ? new Date(d).toLocaleString('ja-JP', { timeZone: JST, year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—'; }
export function ago(d) {
  if (!d) return '—';
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  if (s < 60) return `${Math.max(0, s)}秒前`;
  if (s < 3600) return `${Math.floor(s / 60)}分前`;
  if (s < 86400) return `${Math.floor(s / 3600)}時間前`;
  return `${Math.floor(s / 86400)}日前`;
}
export function fmtPhone(n) {
  const t = String(n || '').replace(/\D/g, '');
  if (!t) return n || '—';
  if (t.includes('*')) return n;
  if (t.length === 11) return `${t.slice(0, 3)}-${t.slice(3, 7)}-${t.slice(7)}`;
  if (/^0[36]/.test(t) && t.length === 10) return `${t.slice(0, 2)}-${t.slice(2, 6)}-${t.slice(6)}`;
  if (t.length === 10) return `${t.slice(0, 3)}-${t.slice(3, 6)}-${t.slice(6)}`;
  return t;
}
export function pct(n) { return n === null || n === undefined ? '—' : `${Math.round(n * 10) / 10}%`; }
export function todayJst(offsetDays = 0) {
  const t = new Date(Date.now() + 9 * 3600000 + offsetDays * 86400000);
  return t.toISOString().slice(0, 10);
}
export const DOW = ['日', '月', '火', '水', '木', '金', '土'];

export const STATE_BADGE = {
  available: ['b-green', '待機'], dialing: ['b-indigo', '発信中'], talking: ['b-blue', '通話中'], ringing: ['b-amber', '着信中'], acw: ['b-amber', '後処理'],
  break: ['b-gray', '休憩'], meeting: ['b-gray', '面談・研修'], offline: ['b-gray', 'オフライン'],
};
export const END_REASON = { normal: '通常', no_answer: '応答なし', fast_fail: 'すぐ切れた', lost: '終わりの知らせなし', unknown: '不明（履歴なし）', missed: '不在着信', device_timeout: '端末の返事なし', device_unreachable: '端末に届かず', device_error: '端末で失敗', not_started: '発信が始まらず' };
export const CALL_STATE = { sent: ['b-indigo', '指示'], dialing: ['b-indigo', '発信中'], ringing: ['b-amber', '着信中'], offhook: ['b-blue', '通話中'], ended: ['b-gray', '終了'], failed: ['b-red', '失敗'], canceled: ['b-gray', '取消'] };

export function resultBadge(c) {
  if (c.state === 'failed') return html`<span class="badge b-red">失敗</span>`;
  if (c.result === 'appo') return html`<span class="badge b-green">🎯 ${c.resultLabel || 'アポ獲得'}</span>`;
  if (c.resultLabel) return html`<span class="badge b-indigo">${c.resultLabel}</span>`;
  if (c.answered === true) return html`<span class="badge b-blue">会話</span>`;
  if (c.answered === false) return html`<span class="badge b-gray">${END_REASON[c.endReason] || '応答なし'}</span>`;
  const st = CALL_STATE[c.state];
  return st ? html`<span class="badge ${st[0]}">${st[1]}</span>` : '';
}

// ───── お知らせ（右下） ─────
let toastSet = null;
export function toast(text, kind = '') {
  if (toastSet) toastSet((l) => [...l.slice(-4), { id: Math.random(), text, kind }]);
}
export function Toasts() {
  const [list, setList] = useState([]);
  toastSet = setList;
  useEffect(() => {
    if (!list.length) return undefined;
    const t = setTimeout(() => setList((l) => l.slice(1)), 5000);
    return () => clearTimeout(t);
  }, [list]);
  return html`<div class="toast">${list.map((t) => html`<div class="t ${t.kind}" key=${t.id}>${t.text}</div>`)}</div>`;
}

// ───── 部品 ─────
export function Modal({ title, onClose, children, wide }) {
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose?.(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  return html`<div class="modal-bg" onClick=${(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
    <div class="modal" style=${wide ? 'max-width:760px' : ''} role="dialog" aria-modal="true">
      <div class="row" style="margin-bottom:6px"><h3 style="flex:1;margin:0">${title}</h3><button class="btn ghost sm" onClick=${onClose}>閉じる</button></div>
      ${children}
    </div></div>`;
}

export function Svg({ markup, cls = 'qr' }) {
  const ref = useRef();
  useEffect(() => { if (ref.current) ref.current.innerHTML = markup || ''; }, [markup]);
  return html`<div class=${cls} ref=${ref}></div>`;
}

export function Err({ e }) { return e ? html`<div class="err">⚠️ ${e.message || String(e)}</div>` : null; }

export function useAsync(fn, deps = []) {
  const [state, set] = useState({ loading: true, data: null, error: null });
  const reload = useCallback(() => {
    set((s) => ({ ...s, loading: true }));
    return fn().then((data) => set({ loading: false, data, error: null })).catch((error) => set({ loading: false, data: null, error }));
  }, deps);
  useEffect(() => { reload(); }, deps);
  return { ...state, reload };
}

export function useNow(ms = 1000) {
  const [n, set] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => set(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return n;
}

// ───── グラフ（SVG・部品なし） ─────
/** 棒グラフ：series=[{key,label,color}]、rows=[{x,label,…}] */
export function Bars({ rows, series, height = 170, stacked = false, yFmt = (v) => v }) {
  const W = 640, H = height, L = 34, B = 22, T = 8, R = 6;
  const max = Math.max(1, ...rows.map((r) => (stacked ? series.reduce((s, x) => s + (r[x.key] || 0), 0) : Math.max(...series.map((x) => r[x.key] || 0)))));
  const bw = (W - L - R) / Math.max(1, rows.length);
  const y = (v) => T + (H - T - B) * (1 - v / max);
  const ticks = [0, max / 2, max];
  return html`<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">
    ${ticks.map((t) => html`<line x1=${L} x2=${W - R} y1=${y(t)} y2=${y(t)} stroke="#eef2f7"/><text x=${L - 4} y=${y(t) + 3} text-anchor="end">${yFmt(Math.round(t))}</text>`)}
    ${rows.map((r, i) => {
      const x0 = L + i * bw + bw * 0.15, w = bw * 0.7;
      if (stacked) {
        let acc = 0;
        return html`<g>${series.map((s) => { const v = r[s.key] || 0; const y1 = y(acc + v), y0 = y(acc); acc += v; return v ? html`<rect x=${x0} y=${y1} width=${w} height=${Math.max(0, y0 - y1)} fill=${s.color} rx="2"><title>${r.label} ${s.label}：${v}</title></rect>` : null; })}
          ${(i % Math.ceil(rows.length / 12) === 0) ? html`<text x=${x0 + w / 2} y=${H - 6} text-anchor="middle">${r.label}</text>` : null}</g>`;
      }
      const sw = w / series.length;
      return html`<g>${series.map((s, j) => { const v = r[s.key] || 0; return html`<rect x=${x0 + j * sw} y=${y(v)} width=${Math.max(1, sw - 1)} height=${Math.max(0, H - B - y(v))} fill=${s.color} rx="2"><title>${r.label} ${s.label}：${v}</title></rect>`; })}
        ${(i % Math.ceil(rows.length / 12) === 0) ? html`<text x=${x0 + w / 2} y=${H - 6} text-anchor="middle">${r.label}</text>` : null}</g>`;
    })}
  </svg>
  <div class="legend">${series.map((s) => html`<span><i style="background:${s.color}"></i>${s.label}</span>`)}</div>`;
}

/** 折れ線（割合 0〜100） */
export function Line({ rows, field, label, color = '#4f46e5', height = 140, max = 100, suffix = '%', band = false }) {
  // band: 上の棒グラフと同じ位置（棒のまん中）に点を置く
  const W = 640, H = height, L = 34, B = 22, T = 8, R = band ? 6 : 18;
  const n = rows.length;
  if (!n) return html`<div class="empty">データがありません</div>`;
  const x = (i) => (band ? L + (W - L - R) * ((i + 0.5) / n) : L + (W - L - R) * (n === 1 ? 0.5 : i / (n - 1)));
  const y = (v) => T + (H - T - B) * (1 - Math.min(max, v) / max);
  // 値の無いところ（その時間に発信が無いなど）は 0 にせず、線を切る
  const has = (r) => r[field] !== null && r[field] !== undefined && Number.isFinite(Number(r[field]));
  const segs = [];
  let cur = [];
  rows.forEach((r, i) => { if (has(r)) cur.push(`${x(i)},${y(Number(r[field]))}`); else if (cur.length) { segs.push(cur); cur = []; } });
  if (cur.length) segs.push(cur);
  const step = Math.ceil(n / 10);
  const shown = new Set();
  const bstep = Math.ceil(n / 12);
  for (let i = 0; i < n; i += band ? bstep : step) shown.add(i);
  const lastShown = Math.max(...shown);
  if (!band && lastShown !== n - 1 && n - 1 - lastShown >= Math.max(1, step / 2)) shown.add(n - 1);
  const anchor = (i) => (band ? 'middle' : n > 1 && i === 0 ? 'start' : n > 1 && i === n - 1 ? 'end' : 'middle');
  return html`<svg class="chart" viewBox="0 0 ${W} ${H}">
    ${[0, max / 2, max].map((t) => html`<line x1=${L} x2=${W - R} y1=${y(t)} y2=${y(t)} stroke="#eef2f7"/><text x=${L - 4} y=${y(t) + 3} text-anchor="end">${t}${suffix}</text>`)}
    ${segs.map((sg) => html`<polyline points=${sg.join(' ')} fill="none" stroke=${color} stroke-width="2.5" stroke-linejoin="round"/>`)}
    ${rows.map((r, i) => (has(r) ? html`<circle cx=${x(i)} cy=${y(Number(r[field]))} r="3" fill=${color}><title>${r.label}：${r[field]}${suffix}</title></circle>` : null))}
    ${rows.map((r, i) => (shown.has(i) ? html`<text x=${x(i)} y=${H - 6} text-anchor=${anchor(i)}>${r.label}</text>` : null))}
  </svg><div class="legend"><span><i style="background:${color}"></i>${label}</span></div>`;
}

/** 曜日×時間の表（色の濃さ＝つながる割合） */
export function Heat({ cells, hours = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20] }) {
  const map = {};
  for (const c of cells) map[`${c.dow}-${c.h}`] = c;
  const vals = cells.map((c) => c.smooth);
  const lo = Math.min(...vals, 100), hi = Math.max(...vals, 0);
  const color = (v) => {
    if (v === undefined) return '#f8fafc';
    const t = hi > lo ? (v - lo) / (hi - lo) : 0.5;
    const r = Math.round(239 - t * 200), g = Math.round(246 - t * 120), b = Math.round(255 - t * 30);
    return `rgb(${r},${g},${b})`;
  };
  const days = [1, 2, 3, 4, 5, 6, 7];
  return html`<div class="scroll"><table class="heat" style="border-collapse:separate;border-spacing:2px;width:100%;table-layout:fixed">
    <colgroup><col style="width:30px"/>${hours.map(() => html`<col/>`)}</colgroup>
    <tr><th></th>${hours.map((h) => html`<th>${h}時</th>`)}</tr>
    ${days.map((d) => html`<tr><th>${DOW[d % 7]}</th>${hours.map((h) => {
      const c = map[`${d}-${h}`];
      return html`<td style="background:${color(c?.smooth)};color:${c && c.smooth > (lo + hi) / 2 ? '#fff' : '#334155'}" title=${c ? `${DOW[d % 7]} ${h}時台：${c.n}件中 ${c.answered}件（${c.rate}%）` : 'まだ通話がありません'}>${c ? Math.round(c.smooth) : ''}</td>`;
    })}</tr>`)}
  </table></div>`;
}

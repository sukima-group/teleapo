// 通話の記録：絞り込み・詳しい画面（経過・録音・AI の要約）・CSV
import { html, useState, useEffect, get, qs, fmtSec, fmtDT, fmtDTs, fmtPhone, resultBadge, END_REASON, CALL_STATE, Err, todayJst } from '../lib.js';
import { onLive } from '../bus.js';

const EV_LABEL = { answered: '着信に出た', requested: '発信の指示', dialing: '端末が発信', offhook: '通話の開始（呼出・会話）', ended: '終話', failed: '失敗', disposed: '結果を記録', hangup_requested: '終話の操作', incoming: '着信', external: '直接の発信', lost: '終わりの知らせなし' };

export function CallsPage({ user }) {
  const [f, setF] = useState({ from: todayJst(-6), to: todayJst(), agentId: '', answered: '', result: '', direction: '', q: '', hasRecording: '' });
  const [rows, setRows] = useState(null);
  const [agents, setAgents] = useState([]);
  const [err, setErr] = useState(null);
  const [open, setOpen] = useState(null);
  const params = () => ({ ...f, from: f.from ? `${f.from}T00:00:00+09:00` : '', to: f.to ? new Date(new Date(`${f.to}T00:00:00+09:00`).getTime() + 86400000).toISOString() : '', limit: 300 });
  const load = () => { setErr(null); get(`/api/calls${qs(params())}`).then((r) => setRows(r.calls)).catch(setErr); };
  useEffect(() => { get('/api/agents').then((r) => setAgents(r.agents)).catch(() => {}); }, []);
  useEffect(load, [f.from, f.to, f.agentId, f.answered, f.result, f.direction, f.hasRecording]);
  useEffect(() => onLive((ev, d) => {
    if (ev !== 'call') return;
    setRows((rs) => (rs ? (rs.some((r) => r.id === d.id) ? rs.map((r) => (r.id === d.id ? { ...r, ...pickLive(d) } : r)) : rs) : rs));
  }), []);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const csv = `/api/export/calls.csv${qs(params())}`;
  const sum = rows ? rows.reduce((t, r) => { t.n++; if (r.answered) t.a++; if (r.result === 'appo') t.appo++; t.talk += r.talkSec || 0; return t; }, { n: 0, a: 0, appo: 0, talk: 0 }) : null;
  return html`
  <div class="top"><h1>通話の記録</h1><span class="sp"></span><a class="btn sub" href=${csv}>⬇️ CSV（Excel で開けます）</a></div>
  <div class="card">
    <div class="row">
      <input type="date" value=${f.from} onChange=${set('from')}/>〜<input type="date" value=${f.to} onChange=${set('to')}/>
      <select value=${f.agentId} onChange=${set('agentId')}><option value="">全員</option>${agents.map((a) => html`<option value=${a.id}>${a.name}</option>`)}</select>
      <select value=${f.answered} onChange=${set('answered')}><option value="">つながった・つながらない</option><option value="true">つながった</option><option value="false">つながらない</option></select>
      <select value=${f.result} onChange=${set('result')}><option value="">結果（すべて）</option><option value="appo">アポ獲得</option><option value="cb">再架電</option><option value="absent">不在</option><option value="refused">断り</option><option value="wrong">不通</option><option value="other">その他</option></select>
      <select value=${f.direction} onChange=${set('direction')}><option value="">発信・着信</option><option value="out">発信</option><option value="in">着信</option></select>
      <label class="check" style="margin:0"><input type="checkbox" checked=${f.hasRecording === 'true'} onChange=${(e) => setF({ ...f, hasRecording: e.target.checked ? 'true' : '' })}/>録音あり</label>
      <input type="text" placeholder="会社名・番号・メモ" value=${f.q} onInput=${set('q')} onKeyDown=${(e) => { if (e.key === 'Enter') load(); }} style="min-width:180px"/>
      <button class="btn sm" onClick=${load}>探す</button>
    </div>
    ${sum ? html`<div class="small muted" style="margin-top:8px">${sum.n}件（最大300件まで表示）・つながった ${sum.a}件・アポ ${sum.appo}件・会話 ${fmtSec(sum.talk)}</div>` : null}
  </div>
  <${Err} e=${err}/>
  <div class="card scroll" style="padding:6px">
    ${!rows ? html`<div class="empty">読み込んでいます…</div>` : !rows.length ? html`<div class="empty">この条件の通話はありません</div>` : html`
    <table class="tbl"><thead><tr><th>日時</th><th>アポインター</th><th></th><th>相手</th><th>会社名</th><th>案件</th><th class="r">呼出</th><th class="r">会話</th><th>結果</th><th></th></tr></thead><tbody>
    ${rows.map((c) => html`<tr class="click" onClick=${() => setOpen(c.id)}>
      <td class="mono small">${fmtDT(c.requestedAt)}</td><td>${c.agentName || '—'}</td>
      <td>${c.direction === 'in' ? html`<span class="badge b-indigo">着信</span>` : c.source === 'external' ? html`<span class="badge b-gray">直接</span>` : ''}${c.auto ? html` <span class="badge b-gray">自動</span>` : ''}</td>
      <td class="mono small">${fmtPhone(c.direction === 'in' ? c.from : c.to)}</td>
      <td style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${c.lead?.co || ''}</td>
      <td class="small muted">${c.project || ''}</td>
      <td class="r mono small">${c.ringSec ?? '—'}${c.ringSec !== null && c.ringSec !== undefined ? '秒' : ''}</td>
      <td class="r mono">${c.answered ? fmtSec(c.talkSec) : '—'}</td>
      <td>${resultBadge(c)}</td><td>${c.recording ? '🎙' : ''}</td>
    </tr>`)}</tbody></table>`}
  </div>
  ${open ? html`<${CallDrawer} id=${open} user=${user} onClose=${() => setOpen(null)}/>` : null}`;
}

function pickLive(d) {
  const o = {};
  for (const k of ['state', 'ringSec', 'talkSec', 'answered', 'endReason', 'result', 'resultLabel', 'recording']) if (d[k] !== undefined) o[k] = d[k];
  return o;
}

export function CallDrawer({ id, user, onClose }) {
  const [c, setC] = useState(null);
  const [err, setErr] = useState(null);
  const load = () => get(`/api/calls/${id}`).then((r) => setC(r.call)).catch(setErr);
  useEffect(() => { load(); const off = onLive((ev, d) => { if (ev === 'call' && d.id === id) load(); }); return off; }, [id]);
  const canRec = ['owner', 'admin', 'supervisor'].includes(user.role);
  const ai = c?.recording?.ai;
  return html`<div class="drawer-bg" onClick=${onClose}></div><aside class="drawer" role="dialog" aria-modal="true">
    <div class="row"><h3 style="flex:1">通話の詳しい記録</h3><button class="btn ghost sm" onClick=${onClose}>閉じる</button></div>
    <${Err} e=${err}/>
    ${!c ? html`<div class="empty">読み込んでいます…</div>` : html`
      <div class="row" style="margin:6px 0">${['ended', 'failed'].includes(c.state) ? resultBadge(c) : (CALL_STATE[c.state] ? html`<span class="badge ${CALL_STATE[c.state][0]}">${CALL_STATE[c.state][1]}</span>` : null)}
        ${c.direction === 'in' ? html`<span class="badge b-indigo">着信</span>` : null}</div>
      <dl class="kv">
        <dt>会社名</dt><dd><b>${c.lead?.co || '—'}</b>${c.lead?.pe ? `（${c.lead.pe}）` : ''}</dd>
        <dt>番号</dt><dd class="mono">${fmtPhone(c.direction === 'in' ? c.from : c.to)}</dd>
        ${c.lead?.ad ? html`<dt>住所</dt><dd>${c.lead.ad}</dd>` : null}
        <dt>案件</dt><dd>${c.project || '—'}</dd>
        <dt>アポインター</dt><dd>${c.agent?.name || '—'}</dd>
        <dt>端末・SIM</dt><dd>${c.device?.name || '—'}${c.slot !== null && c.slot !== undefined ? `・SIM${c.slot + 1}` : ''}${c.line ? `（${fmtPhone(c.line)}）` : ''}</dd>
        <dt>日時</dt><dd>${fmtDTs(c.requestedAt)}</dd>
        <dt>呼び出し</dt><dd>${c.ringSec !== null && c.ringSec !== undefined ? `${c.ringSec}秒` : '—'}</dd>
        <dt>会話</dt><dd><b>${!['ended', 'failed', 'canceled'].includes(c.state) ? (c.state === 'ringing' ? '（着信中）' : '（通話中・まだ終わっていません）') : c.answered === null || c.answered === undefined ? '不明（通話履歴を読めませんでした）' : c.answered ? fmtSec(c.talkSec) : 'つながらず'}</b>　<span class="muted">${END_REASON[c.endReason] || c.endReason || ''}</span></dd>
        ${c.acwSec !== null && c.acwSec !== undefined ? html`<dt>後処理</dt><dd>${fmtSec(c.acwSec)}</dd>` : null}
        ${c.memo ? html`<dt>メモ</dt><dd style="white-space:pre-wrap">${c.memo}</dd>` : null}
        ${c.failMessage ? html`<dt>失敗の理由</dt><dd style="color:#b91c1c">${c.failMessage}</dd>` : null}
      </dl>
      ${c.recording ? html`<div class="card" style="background:#f8fafc;box-shadow:none">
        <h2>🎙 録音 <small>${c.recording.file_name || ''}</small></h2>
        ${canRec ? html`<audio controls preload="none" style="width:100%" src=${`/api/recordings/${c.recording.uid}/audio`}></audio><div class="small muted">再生は監査ログに残ります。</div>` : html`<div class="small muted">録音を聞けるのは SV・管理者だけです。</div>`}
        ${c.recording.gas_status ? html`<div class="small" style="margin-top:6px">ドライブへの転送：${{ done: '✅ 済み', already: '✅ すでに保存済み', retrying: '🔁 やり直し中', failed: '⚠️ 失敗' }[c.recording.gas_status] || c.recording.gas_status}</div>` : null}
      </div>` : html`<div class="small muted" style="margin:8px 0">${c.answered ? '録音はまだ届いていません（端末の「通話の自動録音」が ON か、ご確認ください）' : ''}</div>`}
      ${ai ? html`<div class="card" style="background:#eef2ff;box-shadow:none"><h2>🤖 AI の要約 <small>${ai.counterpart || ''}・${ai.outcome || ''}・${ai.sentiment || ''}</small></h2>
        <div>${ai.summary}</div>
        ${ai.needs?.length ? html`<div class="small" style="margin-top:6px"><b>ニーズ：</b>${ai.needs.join('／')}</div>` : null}
        ${ai.objections?.length ? html`<div class="small"><b>断り・切り返し：</b>${ai.objections.join('／')}</div>` : null}
        ${ai.nextAction ? html`<div class="small"><b>次にすること：</b>${ai.nextAction}</div>` : null}
        ${ai.goodPoint ? html`<div class="small"><b>よかった点：</b>${ai.goodPoint}</div>` : null}
        ${ai.improvePoint ? html`<div class="small"><b>直したい点：</b>${ai.improvePoint}</div>` : null}
      </div>` : null}
      <h2 style="font-size:14px;color:var(--navy)">経過</h2>
      <div class="timeline">${c.events.map((e) => html`<div class="ev"><span class="mono small muted">${new Date(e.at).toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo' })}</span>　${EV_LABEL[e.type] || e.type}
        ${e.type === 'ended' && e.data?.talkSec !== undefined ? html` <span class="muted small">（会話 ${e.data.talkSec}秒・呼出 ${e.data.ringSec ?? '—'}秒）</span>` : null}
        ${e.type === 'disposed' ? html` <span class="muted small">（${e.data?.label || ''}）</span>` : null}
        ${e.type === 'failed' ? html` <span class="small" style="color:#b91c1c">（${e.data?.message || e.data?.reason || ''}）</span>` : null}</div>`)}</div>
      <div class="small muted">通話 ID：<span class="mono">${c.id}</span>${c.clientRef ? html`・アプリの記録 ID：<span class="mono">${c.clientRef}</span>` : null}</div>
    `}
  </aside>`;
}

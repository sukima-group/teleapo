// ライブ：だれが・いま何をしているか（1秒ごとに時間が進む）・きょうの数字・知らせ
import { html, useState, useEffect, useRef, get, post, fmtSec, fmtDur, fmtTime, ago, pct, STATE_BADGE, resultBadge, Bars, useNow, Err, END_REASON, Modal } from '../lib.js';
import { onLive } from '../bus.js';

export function LivePage({ liveOn, user }) {
  const [snap, setSnap] = useState(null);
  const [coachFor, setCoachFor] = useState(null);   // 文字で聞く・ささやく の相手
  const [txAt, setTxAt] = useState({});             // アポインターごとの、文字起こしが最後に届いた時刻
  const coach = !!user && ['owner', 'admin', 'supervisor'].includes(user.role);
  const [kw, setKw] = useState([]);                 // 通話のキーワードの知らせ（新しい順）
  useEffect(() => { if (coach) get('/api/live/coach-alerts').then((r) => setKw(r.alerts || [])).catch(() => {}); }, [coach]);
  const [err, setErr] = useState(null);
  const now = useNow(1000);
  const timer = useRef(null);
  const reload = () => get('/api/live/snapshot').then((s) => { const at = Date.now(); setSnap({ ...s, agents: s.agents.map((a) => ({ ...a, _at: at })) }); setErr(null); }).catch(setErr);
  useEffect(() => {
    reload();
    const off = onLive((ev, d) => {
      if (ev === 'open') { reload(); return; }
      if (ev === 'tx') { setTxAt((m) => ({ ...m, [d.agentId]: Date.now() })); return; }
      if (ev === 'txAlert') { setKw((a) => [d, ...a.filter((x) => x.id !== d.id)].slice(0, 8)); return; }
      if (ev === 'whisper' || ev === 'whisperAck') return;
      setSnap((s) => {
        if (!s) return s;
        if (ev === 'agent') return { ...s, agents: upsert(s.agents, { ...d, _at: Date.now() }, 'id') };
        if (ev === 'call') {
          const recent = [d, ...s.recent.filter((c) => c.id !== d.id)].slice(0, 25);
          return { ...s, recent };
        }
        if (ev === 'device') {
          return { ...s, agents: s.agents.map((a) => ({ ...a, devices: a.devices.map((x) => (x.id === d.id ? { ...x, ...d } : x)) })) };
        }
        return s;
      });
      // 数字（合計・時間帯・知らせ）は、少しまとめてから取り直す
      if (ev === 'call') { clearTimeout(timer.current); timer.current = setTimeout(reload, 2500); }
    });
    const t = setInterval(reload, 60000);
    return () => { off(); clearInterval(t); clearTimeout(timer.current); };
  }, []);
  if (!snap) return html`<div class="top"><h1>ライブ</h1></div><${Err} e=${err}/>${!err && html`<div class="empty">読み込んでいます…</div>`}`;
  const t = snap.team;
  const answerRate = t.calls ? (t.answered / t.calls) * 100 : null;
  const hours = Array.from({ length: 14 }, (_, i) => 8 + i).map((hh) => {
    const r = snap.hourly.find((x) => x.h === hh) || {};
    return { label: `${hh}`, answered: r.answered || 0, notAns: Math.max(0, (r.calls || 0) - (r.answered || 0)), appo: r.appo || 0 };
  });
  const order = { ringing: 0, talking: 0, dialing: 1, acw: 2, available: 3, break: 4, meeting: 5, offline: 6 };
  const agents = [...snap.agents].sort((a, b) => (order[a.state.key] ?? 9) - (order[b.state.key] ?? 9) || a.name.localeCompare(b.name, 'ja'));
  return html`
  <div class="top"><h1>ライブ</h1><span class="livedot ${liveOn ? 'on' : ''}"><i></i>${liveOn ? 'リアルタイム' : '再接続中…'}</span><span class="sp"></span>
    <span class="small muted">${Object.entries(t.states).map(([k, n]) => `${STATE_BADGE[k]?.[1] || k} ${n}`).join('・')}</span></div>
  <div class="tiles">
    <div class="tile"><div class="l">きょうの発信</div><div class="v num">${t.calls}<small>件</small></div></div>
    <div class="tile"><div class="l">つながった</div><div class="v num">${t.answered}<small>件</small></div><div class="s">応答の割合 ${pct(answerRate)}</div></div>
    <div class="tile"><div class="l">アポ獲得</div><div class="v num" style="color:#059669">${t.appo}<small>件</small></div><div class="s">${t.calls ? `発信の ${pct((t.appo / t.calls) * 100)}` : ''}</div></div>
    <div class="tile"><div class="l">会話の合計</div><div class="v num">${fmtDur(t.talkSec)}</div></div>
    <div class="tile"><div class="l">稼働中</div><div class="v num">${snap.agents.filter((a) => a.state.key !== 'offline').length}<small>/ ${snap.agents.length}人</small></div></div>
  </div>
  ${snap.alerts.length ? html`<div class="card"><h2>⚠️ 知らせ <small>${snap.alerts.length}件</small></h2>${snap.alerts.slice(0, 12).map((a) => html`<div class="alert ${a.level}">${a.level === 'error' ? '🔴' : a.level === 'warn' ? '🟠' : 'ℹ️'} <span>${a.text}</span></div>`)}</div>` : null}
  ${coach && kw.length ? html`<div class="card" id="kwAlerts" style="border:2px solid #fca5a5;background:#fff7f7"><h2>🚨 通話のキーワード <small>文字起こしに出た言葉</small><span style="flex:1"></span><button class="btn ghost sm" onClick=${() => setKw([])}>消す</button></h2>
    ${kw.map((x) => html`<div class="row" key=${x.id} style="gap:8px;align-items:center;padding:6px 0;border-top:1px solid #fee2e2">
      <span class="mono small muted" style="width:44px">${fmtTime(x.at)}</span><b style="min-width:80px">${x.agentName || (agents.find((g) => g.id === x.agentId) || {}).name || ''}</b>
      <span class="badge b-red">${x.word}</span><span style="flex:1;min-width:0">「${x.text}」</span>
      <button class="btn sub sm" data-kwlisten=${x.agentId} onClick=${() => { const g = agents.find((y) => y.id === x.agentId); if (g) setCoachFor(g); }}>👂 聞く</button></div>`)}</div>` : null}
  <div class="agents">${agents.map((a) => html`<${AgentCard} a=${a} now=${now} key=${a.id} txOn=${now - (txAt[a.id] || 0) < 20000} onCoach=${coach ? () => setCoachFor(a) : null}/>`)}
    ${!agents.length ? html`<div class="card empty">アポインターがまだいません。「アポインター」で追加して、接続コードを配ってください。</div>` : null}
  </div>
  <div class="grid g2">
    <div class="card"><h2>⏱ きょうの時間帯 <small>発信（つながった／つながらない）・アポ</small></h2>
      <${Bars} rows=${hours} stacked=${true} series=${[{ key: 'answered', label: 'つながった', color: '#2563eb' }, { key: 'notAns', label: 'つながらない', color: '#cbd5e1' }]}/></div>
    <div class="card"><h2>🕘 最近の通話</h2><div class="feed">${snap.recent.slice(0, 14).map((c) => html`<div class="it">
      <span class="mono small muted" style="width:44px">${fmtTime(c.requestedAt)}</span>
      <span style="width:70px;font-weight:700">${c.agentName || '—'}</span>
      <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${c.direction === 'in' ? '📲 ' : ''}${c.co || c.number}</span>
      <span class="mono small">${c.talkSec ? fmtSec(c.talkSec) : ''}</span>${resultBadge(c)}</div>`)}
      ${!snap.recent.length ? html`<div class="empty">まだ通話がありません</div>` : null}</div></div>
  </div>
  ${snap.unassigned?.length ? html`<div class="card"><h2>📱 アポインターに割り当てていない端末</h2>${snap.unassigned.map((d) => html`<div class="small">${d.name}（${d.model || ''}）${d.online ? ' ・ つながっています' : ''}</div>`)}<div class="small muted" style="margin-top:6px">「端末・SIM」で割り当てます。</div></div>` : null}
  ${coachFor ? html`<${CoachModal} a=${coachFor} onClose=${() => setCoachFor(null)}/>` : null}`;
}

function AgentCard({ a, now, txOn, onCoach }) {
  const [cls, label] = STATE_BADGE[a.state.key] || ['b-gray', a.state.label];
  const since = a.state.sinceSec + Math.max(0, Math.round((now - (a._at || now)) / 1000));
  const c = a.call;
  const live = c && ['sent', 'dialing', 'offhook', 'ringing'].includes(c.state);
  const callSec = live ? Math.round((now - new Date(c.dialAt || c.requestedAt).getTime()) / 1000) : null;
  const dev = a.devices[0];
  return html`<div class="agent s-${a.state.key}">
    <div class="row"><div class="nm" style="flex:1">${a.name}</div>${a.pin ? html`<span class="small muted">PIN ${a.pin}</span>` : null}</div>
    <div class="st"><span class="badge ${cls} ${a.state.key === 'talking' || a.state.key === 'ringing' ? 'blink' : ''}">${a.state.label || label}</span>
      ${live ? html`<span class="timer">${fmtSec(callSec)}</span>` : (a.state.key !== 'offline' && since > 0 ? html`<span class="timer muted">${fmtSec(since)}</span>` : null)}</div>
    ${c && (live || a.state.key === 'acw') ? html`<div class="cur">${c.direction === 'in' ? '📲 着信 ' : '📞 '}<b>${c.co || c.number}</b>${c.project ? html` <span class="muted small">${c.project}</span>` : null}
      ${a.state.key === 'acw' ? html`<div class="small muted">終話：${c.answered ? `会話 ${fmtSec(c.talkSec)}` : (END_REASON[c.endReason] || 'つながらず')}${c.ringSec !== null && c.ringSec !== undefined ? `・呼出 ${c.ringSec}秒` : ''}</div>` : null}</div>` : null}
    <div class="stats"><span>発信 <b>${a.today.calls}</b></span><span>会話 <b>${a.today.answered}</b></span><span>アポ <b style="color:#059669">${a.today.appo}</b></span><span>${fmtDur(a.today.talkSec)}</span></div>
    <div class="dev">${dev ? html`
      <span>${dev.online ? '🟢' : '⚪'} ${dev.name || '端末'}</span>
      ${typeof dev.battery === 'number' ? html`<span style=${dev.battery <= 20 && !dev.charging ? 'color:#dc2626;font-weight:800' : ''}>🔋${dev.battery}%${dev.charging ? '⚡' : ''}</span>` : null}
      ${typeof dev.signal === 'number' ? html`<span>📶${dev.signal}/4 ${dev.network || ''}</span>` : null}
      ${!dev.online ? html`<span>最後 ${ago(dev.lastSeenAt)}</span>` : null}` : html`<span>発信アプリ未接続</span>`}
      ${a.today.lastAt ? html`<span>最後の発信 ${fmtTime(a.today.lastAt)}</span>` : null}</div>
    ${onCoach ? html`<div class="coachrow">${txOn ? html`<span class="badge b-blue blink">📝 文字起こし中</span>` : null}<span class="sp"></span>
      <button class="btn sub sm" data-coach=${a.id} onClick=${onCoach}>👂 聞く・💬 ささやく</button></div>` : null}
  </div>`;
}

/** 文字で聞く・ささやく（SV）。音声は Android のきまりで取れないため、アプリの文字起こしを流し、文字でささやく */
const QUICK = ['ゆっくり・はっきり', '日程は2択で', '決裁者を確認して', '共感してから切り返し', 'クロージングへ', '一度、要件を確認'];
function CoachModal({ a, onClose }) {
  const [v, setV] = useState(null);
  const [lines, setLines] = useState([]);
  const [interim, setInterim] = useState('');
  const [whs, setWhs] = useState([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [note, setNote] = useState('');
  const box = useRef(null);
  const load = () => get(`/api/live/coach/${a.id}`).then((r) => { setV(r); setLines(r.transcript?.lines || []); setInterim(r.transcript?.interim || ''); setWhs(r.whispers || []); setErr(null); }).catch(setErr);
  useEffect(() => {
    load();
    const off = onLive((ev, d) => {
      if (ev === 'open') { load(); return; }
      if (d.agentId !== a.id) return;
      if (ev === 'tx') { setLines((ls) => (d.reset ? d.add : [...ls, ...d.add]).slice(-400)); setInterim(d.interim || ''); }
      if (ev === 'whisper') setWhs((ws) => (ws.some((w) => w.id === d.id) ? ws : [...ws, d]).slice(-20));
      if (ev === 'whisperAck') setWhs((ws) => ws.map((w) => (w.id === d.id ? { ...w, ackAt: d.at } : w)));
    });
    return off;
  }, [a.id]);
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [lines, interim]);
  const send = async () => {
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true); setNote('');
    try {
      const r = await post(`/api/live/coach/${a.id}/whisper`, { text: t });
      setText('');
      setWhs((ws) => (ws.some((w) => w.id === r.whisper.id) ? ws : [...ws, r.whisper]).slice(-20));
      if (!r.whisper.delivered) setNote('⚠️ アプリが開いていないため、届きませんでした（アポインターが川嶋メソッドのアプリを開いているときに届きます）');
    } catch (e) { setNote(`⚠️ ${e.message}`); }
    setBusy(false);
  };
  return html`<${Modal} title=${`👂 ${a.name} さん：文字で聞く・ささやく`} onClose=${onClose} wide=${true}>
    <${Err} e=${err}/>
    <div class="small muted" style="margin-bottom:6px">${v?.transcript ? `文字起こし：${fmtTime(v.transcript.startedAt)} から　` : ''}${v ? (v.appOpen ? '📱 アプリは開いています' : '📱 アプリは閉じています') : ''}</div>
    <div class="txbox" ref=${box} id="coachTx">
      ${lines.map((l) => html`<div class="txl"><span class="mono muted">${fmtSec(l.t)}</span> ${l.text}</div>`)}
      ${interim ? html`<div class="txl muted">… ${interim}</div>` : null}
      ${!lines.length && !interim ? html`<div class="muted small">まだ文字が届いていません。アポインターがスピーカー通話にして、アプリの「🎙 文字起こし」を使うと、ここに会話が文字で流れます（通話の音声は、Android のきまりでアプリから取れないため、文字で聞きます）。</div>` : null}
    </div>
    <div class="row" style="gap:6px;flex-wrap:wrap;margin:10px 0 6px">${QUICK.map((q) => html`<button class="btn ghost sm" onClick=${() => setText(q)}>${q}</button>`)}</div>
    <div class="row" style="gap:8px">
      <input type="text" id="coachIn" style="flex:1" maxlength="140" placeholder="アポインターの画面に出す文字（相手には聞こえません）" value=${text}
        onInput=${(e) => setText(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); send(); } }}/>
      <button class="btn" id="coachSend" disabled=${busy || !text.trim()} onClick=${send}>💬 ささやく</button>
    </div>
    ${note ? html`<div class="small" style="margin-top:6px;color:#b45309">${note}</div>` : null}
    ${whs.length ? html`<div class="feed" style="margin-top:10px">${[...whs].reverse().map((w) => html`<div class="it">
      <span class="mono small muted" style="width:44px">${fmtTime(w.at)}</span><span style="width:70px;font-weight:700">${w.from}</span>
      <span style="flex:1;min-width:0">${w.text}</span>
      <span class="small">${w.ackAt ? '✅ 了解' : w.delivered ? '📨 届いた' : '⚠️ 届かず'}</span></div>`)}</div>` : null}
    <div class="small muted" style="margin-top:10px">ささやきは、アポインターのアプリの画面に出ます（相手には聞こえません）。文字起こしはエンジンに残さず、30分で消えます。ささやいた内容は監査ログに残ります。</div>
  </${Modal}>`;
}

function upsert(list, item, key) {
  const i = list.findIndex((x) => x[key] === item[key]);
  if (i < 0) return [...list, item];
  const c = [...list]; c[i] = { ...c[i], ...item }; return c;
}

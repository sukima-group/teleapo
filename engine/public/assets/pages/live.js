// ライブ：だれが・いま何をしているか（1秒ごとに時間が進む）・きょうの数字・知らせ
import { html, useState, useEffect, useRef, get, fmtSec, fmtDur, fmtTime, ago, pct, STATE_BADGE, resultBadge, Bars, useNow, Err, END_REASON } from '../lib.js';
import { onLive } from '../bus.js';

export function LivePage({ liveOn }) {
  const [snap, setSnap] = useState(null);
  const [err, setErr] = useState(null);
  const now = useNow(1000);
  const timer = useRef(null);
  const reload = () => get('/api/live/snapshot').then((s) => { const at = Date.now(); setSnap({ ...s, agents: s.agents.map((a) => ({ ...a, _at: at })) }); setErr(null); }).catch(setErr);
  useEffect(() => {
    reload();
    const off = onLive((ev, d) => {
      if (ev === 'open') { reload(); return; }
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
  <div class="agents">${agents.map((a) => html`<${AgentCard} a=${a} now=${now} key=${a.id}/>`)}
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
  ${snap.unassigned?.length ? html`<div class="card"><h2>📱 アポインターに割り当てていない端末</h2>${snap.unassigned.map((d) => html`<div class="small">${d.name}（${d.model || ''}）${d.online ? ' ・ つながっています' : ''}</div>`)}<div class="small muted" style="margin-top:6px">「端末・SIM」で割り当てます。</div></div>` : null}`;
}

function AgentCard({ a, now }) {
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
  </div>`;
}

function upsert(list, item, key) {
  const i = list.findIndex((x) => x[key] === item[key]);
  if (i < 0) return [...list, item];
  const c = [...list]; c[i] = { ...c[i], ...item }; return c;
}

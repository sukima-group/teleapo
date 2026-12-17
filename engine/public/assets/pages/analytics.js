// 分析：端末から届いた正確な記録で、数字・時間帯・曜日×時間・人ごと・地域・回線の健康・つながる時間
import { html, useState, useEffect, get, qs, fmtSec, fmtDur, pct, Bars, Line, Heat, Err, todayJst, DOW, fmtDT } from '../lib.js';

const PRESETS = [
  { id: 'today', label: 'きょう', from: () => todayJst(), to: () => todayJst() },
  { id: '7d', label: '7日', from: () => todayJst(-6), to: () => todayJst() },
  { id: '30d', label: '30日', from: () => todayJst(-29), to: () => todayJst() },
  { id: 'month', label: '今月', from: () => `${todayJst().slice(0, 8)}01`, to: () => todayJst() },
];

export function AnalyticsPage() {
  const [p, setP] = useState({ preset: '7d', from: todayJst(-6), to: todayJst(), agentId: '' });
  const [agents, setAgents] = useState([]);
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [seg, setSeg] = useState('region');
  const [segRows, setSegRows] = useState([]);
  useEffect(() => { get('/api/agents').then((r) => setAgents(r.agents)).catch(() => {}); }, []);
  useEffect(() => {
    const q = qs({ from: p.from, to: p.to, agentId: p.agentId });
    setErr(null);
    Promise.all([get(`/api/analytics/summary${q}`), get(`/api/analytics/agents${q}`), get(`/api/analytics/hourly${q}`), get(`/api/analytics/daily${qs({ from: p.preset === 'today' ? todayJst(-29) : p.from, to: p.to, agentId: p.agentId })}`), get(`/api/analytics/heatmap${qs({ agentId: p.agentId })}`), get('/api/analytics/lines')])
      .then(([summary, byAgent, hourly, daily, heat, lines]) => setD({ summary, byAgent: byAgent.rows, hourly: hourly.rows, daily: daily.rows, heat, lines: lines.rows }))
      .catch(setErr);
  }, [p.from, p.to, p.agentId]);
  useEffect(() => { get(`/api/analytics/segments${qs({ by: seg, from: p.from, to: p.to, agentId: p.agentId })}`).then((r) => setSegRows(r.rows)).catch(() => setSegRows([])); }, [seg, p.from, p.to, p.agentId]);
  const s = d?.summary;
  return html`
  <div class="top"><h1>分析</h1><span class="sp"></span>
    <div class="row">${PRESETS.map((x) => html`<button class="btn sm ${p.preset === x.id ? '' : 'ghost'}" onClick=${() => setP({ ...p, preset: x.id, from: x.from(), to: x.to() })}>${x.label}</button>`)}
      <input type="date" value=${p.from} onChange=${(e) => setP({ ...p, preset: '', from: e.target.value })}/>〜<input type="date" value=${p.to} onChange=${(e) => setP({ ...p, preset: '', to: e.target.value })}/>
      <select value=${p.agentId} onChange=${(e) => setP({ ...p, agentId: e.target.value })}><option value="">全員</option>${agents.map((a) => html`<option value=${a.id}>${a.name}</option>`)}</select></div></div>
  <${Err} e=${err}/>
  ${!d ? html`<div class="empty">集計しています…</div>` : html`
  <div class="tiles">
    <div class="tile"><div class="l">発信</div><div class="v num">${s.calls}<small>件</small></div><div class="s">1時間あたり ${s.callsPerHour}件</div></div>
    <div class="tile"><div class="l">つながった（応答）</div><div class="v num">${pct(s.answerRate)}</div><div class="s">${s.answered}件</div></div>
    <div class="tile"><div class="l">会話（${s.talkThresholdSec || 20}秒以上）</div><div class="v num">${pct(s.convRate)}</div><div class="s">${s.conv}件</div></div>
    <div class="tile"><div class="l">アポ獲得</div><div class="v num" style="color:#059669">${s.appo}<small>件</small></div><div class="s">発信の ${pct(s.appoRate)}・会話の ${pct(s.appoPerConv)}</div></div>
    <div class="tile"><div class="l">平均の呼び出し</div><div class="v num">${s.avgRing ?? '—'}<small>秒</small></div><div class="s">すぐ切れた ${s.fastFail}件</div></div>
    <div class="tile"><div class="l">平均の会話</div><div class="v num">${s.avgTalk !== null ? fmtSec(s.avgTalk) : '—'}</div><div class="s">合計 ${fmtDur(s.totalTalk)}</div></div>
    <div class="tile"><div class="l">平均の後処理</div><div class="v num">${s.avgAcw !== null ? fmtSec(s.avgAcw) : '—'}</div><div class="s">結果を記録するまで</div></div>
    <div class="tile"><div class="l">かけた番号</div><div class="v num">${s.uniqueNumbers}<small>件</small></div></div>
  </div>
  <div class="grid g2">
    <div class="card"><h2>📈 日ごと <small>発信（つながった／つながらない）</small></h2>
      <${Bars} rows=${d.daily.map((r) => ({ label: r.d.slice(5).replace('-', '/'), a: r.answered, n: r.calls - r.answered }))} stacked=${true} series=${[{ key: 'a', label: 'つながった', color: '#2563eb' }, { key: 'n', label: 'つながらない', color: '#cbd5e1' }]}/>
      <${Line} rows=${d.daily.map((r) => ({ label: r.d.slice(5).replace('-', '/'), v: r.calls ? r.answerRate : null }))} field="v" label="応答の割合" color="#059669" band=${true}/></div>
    <div class="card"><h2>⏱ 時間帯 <small>（この期間）</small></h2>
      <${Bars} rows=${d.hourly.filter((r) => r.h >= 8 && r.h <= 21).map((r) => ({ label: `${r.h}`, a: r.answered, n: r.calls - r.answered }))} stacked=${true} series=${[{ key: 'a', label: 'つながった', color: '#2563eb' }, { key: 'n', label: 'つながらない', color: '#cbd5e1' }]}/>
      <${Line} rows=${d.hourly.filter((r) => r.h >= 8 && r.h <= 21).map((r) => ({ label: `${r.h}時`, v: r.calls ? r.answerRate : null }))} field="v" label="応答の割合" color="#7c3aed" band=${true}/></div>
  </div>
  <div class="card"><h2>🗓 曜日 × 時間帯の「つながる割合」 <small>過去90日・${d.heat.total}件・全体 ${d.heat.overall}%（件数が少ない枠は、全体の割合に寄せて表示）</small></h2>
    <${Heat} cells=${d.heat.cells}/></div>
  <div class="card scroll"><h2>👥 アポインターごと</h2>
    <table class="tbl"><thead><tr><th>名前</th><th class="r">発信</th><th class="r">1時間</th><th class="r">応答</th><th class="r">会話</th><th class="r">アポ</th><th class="r">アポ率</th><th class="r">平均の会話</th><th class="r">後処理</th><th class="r">会話の合計</th></tr></thead><tbody>
    ${d.byAgent.map((r) => html`<tr><td><b>${r.name}</b></td><td class="r num">${r.calls}</td><td class="r num">${r.callsPerHour}</td><td class="r num">${pct(r.answerRate)}</td><td class="r num">${pct(r.convRate)}</td>
      <td class="r num" style="color:#059669;font-weight:800">${r.appo}</td><td class="r num">${pct(r.appoRate)}</td><td class="r mono">${r.avgTalk !== null ? fmtSec(r.avgTalk) : '—'}</td><td class="r mono">${r.avgAcw !== null ? fmtSec(r.avgAcw) : '—'}</td><td class="r">${fmtDur(r.totalTalk)}</td></tr>`)}
    ${!d.byAgent.length ? html`<tr><td colspan="10" class="empty">この期間の通話はありません</td></tr>` : null}</tbody></table></div>
  <div class="grid g2">
    <div class="card scroll"><h2>🗾 相手ごと <select value=${seg} onChange=${(e) => setSeg(e.target.value)} style="margin-left:auto;font-size:12px"><option value="region">地域（番号）</option><option value="pref">都道府県（住所）</option><option value="kind">携帯・固定</option><option value="project">案件</option></select></h2>
      <table class="tbl"><thead><tr><th></th><th class="r">発信</th><th class="r">応答</th><th class="r">アポ</th><th class="r">アポ率</th></tr></thead><tbody>
      ${segRows.map((r) => html`<tr><td>${KIND[r.key] || r.key}</td><td class="r num">${r.calls}</td><td class="r num">${pct(r.answerRate)}</td><td class="r num">${r.appo}</td><td class="r num">${pct(r.appoRate)}</td></tr>`)}
      ${!segRows.length ? html`<tr><td colspan="5" class="empty">データがありません</td></tr>` : null}</tbody></table></div>
    <${BestTime}/>
  </div>
  <div class="card scroll"><h2>📶 SIM 回線の健康 <small>きょうの応答の割合を、ふだん（過去7日）とくらべます</small></h2>
    ${d.lines.length ? html`<table class="tbl"><thead><tr><th>回線</th><th class="r">点</th><th class="r">きょう</th><th class="r">応答</th><th class="r">ふだん</th><th class="r">すぐ切れた</th><th class="r">直近1時間</th><th>知らせ</th></tr></thead><tbody>
      ${d.lines.map((l) => html`<tr><td><b>${l.label}</b></td>
        <td class="r"><span class="score" style="color:${l.score >= 80 ? '#059669' : l.score >= 55 ? '#b45309' : '#dc2626'}">${l.score}</span></td>
        <td class="r num">${l.today.calls}</td><td class="r num">${l.today.rate ?? '—'}${l.today.rate !== null ? '%' : ''}</td><td class="r num">${l.week.rate ?? '—'}${l.week.rate !== null ? '%' : ''}</td>
        <td class="r num">${l.today.fastFail}</td><td class="r num">${l.today.lastHour}</td>
        <td class="small">${l.alerts.length ? l.alerts.map((a) => html`<div style="color:${a.level === 'error' ? '#b91c1c' : '#92400e'}">${a.text}</div>`) : html`<span class="muted">問題なし</span>`}</td></tr>`)}
    </tbody></table>` : html`<div class="empty">この7日の発信がまだありません</div>`}
    <div class="small muted" style="margin-top:8px">応答の割合が急に下がった回線は、迷惑電話として表示されている・リストの質が下がった、などが考えられます。発信の数を抑え、リストと時間帯を見直してください（「設定 → 発信のペース」で上限を決められます）。</div></div>
  `}`;
}

const KIND = { mobile: '携帯', fixed: '固定', ip: 'IP電話', free: 'フリーダイヤル', navi: 'ナビダイヤル', unknown: '不明' };

function BestTime() {
  const [q, setQ] = useState({ number: '', pref: '', project: '' });
  const [r, setR] = useState(null);
  const [err, setErr] = useState(null);
  const go = () => { setErr(null); get(`/api/analytics/best-time${qs(q)}`).then(setR).catch(setErr); };
  useEffect(go, []);
  return html`<div class="card"><h2>🎯 つながりやすい時間</h2>
    <div class="row"><input type="tel" placeholder="電話番号（任意）" value=${q.number} onInput=${(e) => setQ({ ...q, number: e.target.value })} style="width:150px"/>
      <input type="text" placeholder="都道府県（任意）" value=${q.pref} onInput=${(e) => setQ({ ...q, pref: e.target.value })} style="width:120px"/>
      <input type="text" placeholder="案件（任意）" value=${q.project} onInput=${(e) => setQ({ ...q, project: e.target.value })} style="width:120px"/>
      <button class="btn sm" onClick=${go}>調べる</button></div>
    <${Err} e=${err}/>
    ${r ? html`<div class="small muted" style="margin:8px 0">${r.segment}・過去90日 ${r.samples}件・ふだん ${r.baseRate}%</div>
      <table class="tbl"><thead><tr><th>曜日・時間</th><th class="r">つながる割合</th><th class="r">ふだんとの差</th><th class="r">件数</th></tr></thead><tbody>
      ${r.top.map((s) => html`<tr><td><b>${DOW[s.dow]} ${s.h}時台</b></td><td class="r num">${s.rate}%</td><td class="r num" style="color:${s.lift >= 0 ? '#059669' : '#b91c1c'}">${s.lift >= 0 ? '+' : ''}${s.lift}%</td><td class="r num">${s.n}</td></tr>`)}</tbody></table>
      ${r.next?.length ? html`<div class="small" style="margin-top:8px"><b>次にかけるなら：</b>${r.next.map((n) => fmtDT(n.at)).join('／')}</div>` : null}` : null}
  </div>`;
}

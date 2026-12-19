// 設定：会社の休業日（v129）・発信のペース・通話・端末・録音・v126 のドライブ・AI・SMS・回線の健康・外部への知らせ・利用者・架電禁止・システム
import { html, useState, useEffect, get, put, post, patch, del, Err, toast, Modal, fmtDT, ago } from '../lib.js';
import { ROLE } from '../bus.js';

const DOWS = ['日', '月', '火', '水', '木', '金', '土'];

export function SettingsPage({ user }) {
  const [s, setS] = useState(null);
  const [err, setErr] = useState(null);
  const load = () => get('/api/settings').then((r) => setS(r.settings)).catch(setErr);
  useEffect(load, []);
  const save = async (key, value) => {
    try { const r = await put(`/api/settings/${key}`, value); setS(r.settings); toast('保存しました'); return true; } catch (e) { toast(`⚠️ ${e.message}`); return false; }
  };
  if (!s) return html`<div class="top"><h1>設定</h1></div><${Err} e=${err}/>`;
  return html`<div class="top"><h1>設定</h1></div>
  <${System}/>
  <${Archive} v=${s.archive} save=${save}/>
  <${CoachWords} v=${s.coach} save=${save}/>
  <${Closures} v=${s.calendar} save=${save}/>
  <div class="grid g2">
    <${Pacing} v=${s.pacing} save=${save}/>
    <${Device} v=${s.device} call=${s.call} rec=${s.recordings} save=${save}/>
    <${Gas} v=${s.gas} save=${save}/>
    <${Ai} v=${s.ai} save=${save}/>
    <${SmsTemplates} v=${s.sms} save=${save}/>
    <${Health} v=${s.health} pwa=${s.pwa} org=${s.org} save=${save}/>
  </div>
  <${Users} me=${user}/>
  <${Dnc}/>
  <${Webhooks} v=${s.webhooks} save=${save}/>`;
}

function Form({ title, sub, initial, onSave, children, id }) {
  const [f, setF] = useState(initial);
  const [dirty, setDirty] = useState(false);
  useEffect(() => { setF(initial); setDirty(false); }, [JSON.stringify(initial)]);
  const set = (k, v) => { setF((x) => ({ ...x, [k]: v })); setDirty(true); };
  return html`<div class="card" id=${id}><h2>${title}${sub ? html` <small>${sub}</small>` : null}</h2>
    ${children(f, set)}
    <div class="row" style="justify-content:flex-end"><button class="btn" disabled=${!dirty} onClick=${async () => { if (await onSave(f)) setDirty(false); }}>保存</button></div></div>`;
}
const num = (f, set, k, label, hint, min, max) => html`<div class="field"><label>${label}</label><input type="number" min=${min} max=${max} value=${f[k]} onInput=${(e) => set(k, e.target.value === '' ? '' : Number(e.target.value))}/>${hint ? html`<div class="hint">${hint}</div>` : null}</div>`;
const chk = (f, set, k, label, hint) => html`<label class="check"><input type="checkbox" checked=${!!f[k]} onChange=${(e) => set(k, e.target.checked)}/><span>${label}${hint ? html`<div class="small muted">${hint}</div>` : null}</span></label>`;

function Pacing({ v, save }) {
  return html`<${Form} title="📶 発信のペース（SIM を守る）" sub="同じ SIM ごと" initial=${v} onSave=${(f) => save('pacing', f)}>${(f, set) => html`
    <div class="warnbox small">携帯のかけ放題の約款では、機械的な大量発信が対象外になることがあります（例：ワイモバイルの通話定額の注意事項）。短い間隔で多く発信すると、相手のスマホで「迷惑電話」と表示されやすくもなります。人が1件ずつかけるペースを上限にしておくと安心です。</div>
    ${chk(f, set, 'enabled', 'ペースの上限を使う')}
    <div class="grid g3">${num(f, set, 'minGapSec', '最短の間（秒）', '前の発信から次の発信まで', 0, 600)}${num(f, set, 'maxPerHour', '1時間の上限（件）', '', 1, 1000)}${num(f, set, 'maxPerDay', '1日の上限（件）', '日本時間', 1, 5000)}</div>
    ${chk(f, set, 'windowOn', '発信してよい時間を決める')}
    <div class="row"><input type="time" value=${f.windowStart} onInput=${(e) => set('windowStart', e.target.value)}/>〜<input type="time" value=${f.windowEnd} onInput=${(e) => set('windowEnd', e.target.value)}/></div>
    <div class="row" style="margin:8px 0">${DOWS.map((d, i) => html`<label class="check" style="margin:0 6px 0 0"><input type="checkbox" checked=${(f.days || []).includes(i)} onChange=${(e) => set('days', e.target.checked ? [...new Set([...(f.days || []), i])] : (f.days || []).filter((x) => x !== i))}/>${d}</label>`)}</div>
  `}<//>`;
}

function Device({ v, call, rec, save }) {
  return html`<${Form} title="📱 端末・通話・録音" initial=${{ ...v, ...call, retentionDays: rec.retentionDays }} onSave=${async (f) => {
    const a = await save('device', { recordingSync: f.recordingSync, logExternal: f.logExternal, returnToApp: f.returnToApp, incomingPopup: f.incomingPopup });
    const b = await save('call', { talkThresholdSec: f.talkThresholdSec, dialAckTimeoutSec: f.dialAckTimeoutSec, maxCallMin: f.maxCallMin, shortFailSec: f.shortFailSec });
    const c = await save('recordings', { retentionDays: f.retentionDays });
    return a && b && c;
  }}>${(f, set) => html`
    <div class="small muted" style="margin-bottom:6px">すべての端末の、はじめの設定です（端末ごとに「端末・SIM → 編集」で変えられます）。</div>
    ${chk(f, set, 'recordingSync', '通話の録音を自動で送る')}
    ${chk(f, set, 'returnToApp', '通話のあと、アプリの画面に戻す')}
    ${chk(f, set, 'incomingPopup', '折り返しの着信で、相手の情報を出す')}
    ${chk(f, set, 'logExternal', '電話アプリから直接かけた通話も記録する', '会社のスマホのときだけ')}
    <div class="grid g2">${num(f, set, 'talkThresholdSec', '「会話」と数える秒数', 'これ以上話した通話', 1, 600)}${num(f, set, 'shortFailSec', '「すぐ切れた」とみる呼び出しの秒数', '', 0, 30)}
      ${num(f, set, 'dialAckTimeoutSec', '端末の返事を待つ秒数', '', 5, 60)}${num(f, set, 'retentionDays', '録音をエンジンに置く日数', 'ドライブへ送った分は、ドライブに残ります', 1, 3650)}</div>
  `}<//>`;
}

function Gas({ v, save }) {
  const [test, setTest] = useState(null);
  return html`<${Form} title="🗂 v126 のドライブへ録音を送る（GAS）" initial=${v} onSave=${(f) => save('gas', f)}>${(f, set) => html`
    <div class="small muted">端末から届いた録音を、これまでと同じドライブの保存先（「年-月 ＞ 日」のフォルダ）へも送ります。v126 の「通話のAI分析・きょうの振り返り」は、そのまま動きます。同じ録音は2回保存されません。</div>
    <div class="field" style="margin-top:8px"><label>GAS の URL（/exec）</label><input type="url" value=${f.url} onInput=${(e) => set('url', e.target.value)}/></div>
    ${chk(f, set, 'enabled', 'GAS とつなぐ')}
    ${chk(f, set, 'relayRecordings', '録音をドライブへ送る', 'アポインターの PIN が要ります（「アポインター」で入れます）')}
    <div class="row"><button class="btn sm sub" onClick=${async () => { setTest('…'); try { const r = await post('/api/settings/gas/test'); setTest(r.ok ? `✅ つながりました（${r.version || ''}）` : `⚠️ ${r.message || 'つながりません'}`); } catch (e) { setTest(`⚠️ ${e.message}`); } }}>接続を確かめる</button><span class="small">${test || ''}</span></div>
  `}<//>`;
}

function Ai({ v, save }) {
  const [key, setKey] = useState('');
  return html`<${Form} title="🤖 通話の AI 要約（任意）" initial=${v} onSave=${(f) => save('ai', { ...f, ...(key ? { apiKey: key } : {}) }).then((ok) => { if (ok) setKey(''); return ok; })}>${(f, set) => html`
    <div class="small muted">録音が届くたびに、AI が「会話になったか・相手・結果・要約・ニーズ・断りの言葉・次にすること」をまとめ、通話の詳しい画面に出します。会社名・名前・番号は書かせません。</div>
    <div class="warnbox small" style="margin-top:8px">Gemini の API キーは、<b>お支払いの設定をつないだプロジェクト</b>のものを使ってください（無料のキーでは、送った録音が Google の改善に使われることがあります）。</div>
    ${chk(f, set, 'enabled', 'AI の要約を動かす')}
    <div class="field"><label>API キー ${v.apiKeySet ? html`<span class="badge b-green">設定済み（…${v.apiKeyTail}）</span>` : html`<span class="badge b-gray">未設定</span>`}</label><input type="password" placeholder=${v.apiKeySet ? '入れかえるときだけ入れる（消すときは - ）' : 'AI Studio で作ったキー'} value=${key} onInput=${(e) => { setKey(e.target.value); set('_k', e.target.value); }} autocomplete="off"/></div>
    <div class="grid g3"><div class="field"><label>モデル</label><input type="text" value=${f.model} onInput=${(e) => set('model', e.target.value)}/></div>${num(f, set, 'dailyLimit', '1日の上限（件）', '', 0, 5000)}${num(f, set, 'minTalkSec', 'この秒数より短い会話は分析しない', '', 0, 3600)}</div>
  `}<//>`;
}

function SmsTemplates({ v, save }) {
  return html`<${Form} title="💬 SMS のひな形" sub="アポインターのアプリから、端末の SIM で送ります" initial=${v} onSave=${(f) => save('sms', f)}>${(f, set) => html`
    ${chk(f, set, 'enabled', 'SMS を使う')}
    ${num(f, set, 'dailyLimitPerDevice', '1台の1日の上限（通）', '', 0, 1000)}
    <div class="small muted">差し込み：{会社名} {担当者} {自分} {日時} {URL}。携帯の番号（070・080・090）にだけ送れます。宣伝の SMS は、相手の同意がある場合だけにしてください。</div>
    ${(f.templates || []).map((t, i) => html`<div class="card" style="background:#f8fafc;box-shadow:none;margin:8px 0">
      <div class="row"><input type="text" value=${t.name} onInput=${(e) => { const a = [...f.templates]; a[i] = { ...t, name: e.target.value }; set('templates', a); }} style="flex:1"/><button class="btn sm ghost" onClick=${() => set('templates', f.templates.filter((_, j) => j !== i))}>消す</button></div>
      <textarea style="width:100%;margin-top:6px" value=${t.body} onInput=${(e) => { const a = [...f.templates]; a[i] = { ...t, body: e.target.value }; set('templates', a); }}></textarea>
      <div class="small muted">${t.body.length}文字</div></div>`)}
    <button class="btn sm sub" onClick=${() => set('templates', [...(f.templates || []), { id: `t${Date.now() % 100000}`, name: '新しいひな形', body: '{会社名} {担当者}様\nスキマグループ合同会社の{自分}です。' }])}>＋ ひな形を足す</button>
  `}<//>`;
}

function Health({ v, pwa, org, save }) {
  return html`<${Form} title="🩺 回線の健康・そのほか" initial=${{ ...v, pwaUrl: pwa.url, orgName: org.name }} onSave=${async (f) => {
    const a = await save('health', { dropAlertPct: f.dropAlertPct, fastFailAlertPct: f.fastFailAlertPct, minCalls: f.minCalls });
    const b = await save('pwa', { url: f.pwaUrl });
    const c = await save('org', { name: f.orgName });
    return a && b && c;
  }}>${(f, set) => html`
    <div class="grid g3">${num(f, set, 'dropAlertPct', '応答の割合がふだんより何%下がったら知らせるか', '', 5, 95)}${num(f, set, 'fastFailAlertPct', 'すぐ切れる通話の割合（%）', '', 5, 95)}${num(f, set, 'minCalls', '判定に使う最低の件数', '', 3, 500)}</div>
    <div class="field"><label>アポインターのアプリの URL（接続のリンクに使う）</label><input type="url" value=${f.pwaUrl} onInput=${(e) => set('pwaUrl', e.target.value)}/></div>
    <div class="field"><label>会社名</label><input type="text" value=${f.orgName} onInput=${(e) => set('orgName', e.target.value)}/></div>
  `}<//>`;
}

function Webhooks({ v, save }) {
  return html`<${Form} title="🔔 外部への知らせ（Webhook・任意）" sub="通話が終わった・結果が記録されたときに、ほかの仕組みへ送ります" initial=${v} onSave=${(f) => save('webhooks', f)}>${(f, set) => html`
    ${(f.list || []).map((w, i) => html`<div class="row" style="margin-bottom:6px">
      <input type="url" placeholder="https://…" value=${w.url} onInput=${(e) => { const a = [...f.list]; a[i] = { ...w, url: e.target.value }; set('list', a); }} style="flex:2"/>
      <input type="text" placeholder="署名の鍵（任意）" value=${w.secret} onInput=${(e) => { const a = [...f.list]; a[i] = { ...w, secret: e.target.value }; set('list', a); }} style="flex:1"/>
      <select value=${(w.events || [])[0] || ''} onChange=${(e) => { const a = [...f.list]; a[i] = { ...w, events: e.target.value ? [e.target.value] : [] }; set('list', a); }}><option value="">すべて</option><option value="call.ended">終話</option><option value="call.disposed">結果の記録</option></select>
      <button class="btn sm ghost" onClick=${() => set('list', f.list.filter((_, j) => j !== i))}>消す</button></div>`)}
    <button class="btn sm sub" onClick=${() => set('list', [...(f.list || []), { url: '', secret: '', events: [] }])}>＋ 足す</button>
    <div class="small muted" style="margin-top:6px">送る内容に署名（X-KM-Signature: sha256=…）を付けられます。</div>
  `}<//>`;
}

function Users({ me }) {
  const [list, setList] = useState(null);
  const [add, setAdd] = useState(false);
  const [f, setF] = useState({ email: '', name: '', role: 'supervisor', password: '' });
  const [err, setErr] = useState(null);
  const load = () => get('/api/users').then((r) => setList(r.users)).catch(setErr);
  useEffect(load, []);
  const create = async () => { try { await post('/api/users', f); toast('追加しました'); setAdd(false); setF({ email: '', name: '', role: 'supervisor', password: '' }); load(); } catch (e) { setErr(e); } };
  const upd = async (u, body) => { try { await patch(`/api/users/${u.id}`, body); toast('変えました'); load(); } catch (e) { toast(`⚠️ ${e.message}`); } };
  return html`<div class="card"><h2>🔑 管理画面の利用者 <small>SV・管理者</small><span style="flex:1"></span><button class="btn sm" onClick=${() => setAdd(true)}>＋ 追加</button></h2>
    <${Err} e=${err}/>
    ${list ? html`<div class="scroll"><table class="tbl"><thead><tr><th>名前</th><th>メール</th><th>役割</th><th>二段階認証</th><th>最後のログイン</th><th></th></tr></thead><tbody>
      ${list.map((u) => html`<tr><td><b>${u.name}</b>${u.disabled ? html` <span class="badge b-gray">停止</span>` : null}</td><td>${u.email}</td>
        <td>${u.id === me.id ? ROLE[u.role] : html`<select value=${u.role} onChange=${(e) => upd(u, { role: e.target.value })}>${Object.entries(ROLE).map(([k, l]) => html`<option value=${k} disabled=${k === 'owner' && me.role !== 'owner'}>${l}</option>`)}</select>`}</td>
        <td>${u.totp ? html`<span class="badge b-green">ON</span>` : html`<span class="badge b-gray">OFF</span>`}</td><td class="small">${fmtDT(u.last_login_at)}</td>
        <td>${u.id !== me.id ? html`<div class="row"><button class="btn sm ghost" onClick=${() => upd(u, { disabled: !u.disabled })}>${u.disabled ? '再開' : '停止'}</button>${u.totp ? html`<button class="btn sm ghost" onClick=${() => upd(u, { resetTotp: true })}>2段階を解除</button>` : null}</div>` : html`<span class="small muted">自分</span>`}</td></tr>`)}
    </tbody></table></div>` : null}
    <div class="small muted">役割：所有者・管理者（すべて）／SV（ライブ・通話・録音・端末・アポインター）／閲覧のみ（ライブ・通話・分析。録音は聞けません）</div>
    ${add ? html`<${Modal} title="管理画面の利用者を追加" onClose=${() => setAdd(false)}>
      <${Err} e=${err}/>
      <div class="field"><label>名前</label><input type="text" value=${f.name} onInput=${(e) => setF({ ...f, name: e.target.value })}/></div>
      <div class="field"><label>メール</label><input type="email" value=${f.email} onInput=${(e) => setF({ ...f, email: e.target.value })}/></div>
      <div class="field"><label>役割</label><select value=${f.role} onChange=${(e) => setF({ ...f, role: e.target.value })}>${Object.entries(ROLE).filter(([k]) => k !== 'owner' || me.role === 'owner').map(([k, l]) => html`<option value=${k}>${l}</option>`)}</select></div>
      <div class="field"><label>はじめのパスワード（10文字以上・英字と数字）</label><input type="text" value=${f.password} onInput=${(e) => setF({ ...f, password: e.target.value })}/><div class="hint">本人に伝え、ログインしたら「アカウント」で変えてもらいます。</div></div>
      <div class="row" style="justify-content:flex-end"><button class="btn" onClick=${create}>追加</button></div>
    <//>` : null}
  </div>`;
}

function Dnc() {
  const [rows, setRows] = useState([]);
  const [text, setText] = useState('');
  const [reason, setReason] = useState('');
  const load = () => get('/api/dnc').then((r) => setRows(r.rows)).catch(() => {});
  useEffect(load, []);
  const add = async () => { try { const r = await post('/api/dnc', { phones: text, reason }); toast(`${r.added}件を架電禁止にしました`); setText(''); load(); } catch (e) { toast(`⚠️ ${e.message}`); } };
  return html`<div class="card"><h2>🚫 架電禁止（エンジン全体）<small>${rows.length}件</small></h2>
    <div class="small muted">ここに入れた番号には、だれのスマホからも発信しません（v126 の NG リストとは別に、エンジンでも止めます）。</div>
    <div class="row" style="margin-top:8px"><textarea placeholder="番号（改行・カンマで区切って複数）" value=${text} onInput=${(e) => setText(e.target.value)} style="flex:2;min-height:60px"></textarea>
      <div style="flex:1"><input type="text" placeholder="理由（任意）" value=${reason} onInput=${(e) => setReason(e.target.value)} style="width:100%"/><button class="btn sm" style="margin-top:6px" onClick=${add}>追加</button></div></div>
    ${rows.length ? html`<div class="scroll" style="max-height:220px;margin-top:8px"><table class="tbl"><tbody>${rows.slice(0, 300).map((r) => html`<tr><td class="mono">${r.phone}</td><td class="small">${r.reason || ''}</td><td class="small muted">${fmtDT(r.created_at)}</td><td><button class="btn sm ghost" onClick=${async () => { await del(`/api/dnc/${r.phone}`); load(); }}>外す</button></td></tr>`)}</tbody></table></div>` : null}
  </div>`;
}

function System() {
  const [s, setS] = useState(null);
  useEffect(() => { get('/api/system').then(setS).catch(() => {}); }, []);
  if (!s) return null;
  return html`<div class="card"><h2>🖥 システム <small>v${s.version}</small></h2>
    ${!s.persistent ? html`<div class="err">⚠️ データを残す場所がありません。Railway で Postgres を追加する（DATABASE_URL）か、Volume を付けて DATA_DIR に指定してください。このままでは、再デプロイでデータが消えます。</div>` : null}
    ${s.writable === false ? html`<div class="err">⚠️ 録音・APK の置き場（${s.dataDir}/files）に書けません。Railway で Volume を付けたときは、Variables に <b>RAILWAY_RUN_UID=0</b> を足して、もう一度デプロイしてください。</div>` : null}
    ${s.db === 'postgres' && !s.volume ? html`<div class="warnbox">録音のファイルは、エンジンのディスクに置きます。Volume（/data）が無いと、再デプロイで録音のファイルが消えます（通話の記録は Postgres に残ります）。Volume を付けるか、「v126 のドライブへ録音を送る」を ON にしてください。</div>` : null}
    <div class="row small" style="gap:16px">
      <span>データベース：<b>${s.db === 'postgres' ? 'PostgreSQL' : 'PGlite（ファイル）'}</b></span>
      <span>録音などのファイル：<b>${Math.round(s.storage.bytes / 1048576)}MB</b>（${s.storage.files}件）</span>
      <span>通話 <b>${s.counts.calls}</b>・録音 <b>${s.counts.recordings}</b>・端末 <b>${s.counts.devices}</b>・アポインター <b>${s.counts.agents}</b></span>
      <span>うしろの仕事：待ち <b>${s.jobs.pending}</b>・やり直し中 <b>${s.jobs.retrying}</b></span>
      <span>接続中 <b>${s.connections}</b></span>
      <span>公開URL：<span class="mono">${s.publicUrl}</span></span>
    </div></div>`;
}

/** 録音の保存先（パソコンの外付け HDD）：パソコンの「録音の保存」をつなぐ・状態・解除 */
function Archive({ v, save }) {
  const [st, setSt] = useState(null);
  const [code, setCode] = useState(null);
  const [ask, setAsk] = useState(null);
  const [f, setF] = useState({ folder: v?.folder || '', keepDaysAfter: v?.keepDaysAfter ?? 7 });
  const load = () => get('/api/archive/status').then(setSt).catch(() => {});
  useEffect(() => { load(); const t = setInterval(load, 30000); return () => clearInterval(t); }, []);
  const issue = async () => { try { setCode(await post('/api/archive/code')); } catch (e) { toast(`⚠️ ${e.message}`); } };
  const unlink = async (id) => { try { await del(`/api/archive/pcs/${id}`); toast('解除しました'); setAsk(null); load(); } catch (e) { toast(`⚠️ ${e.message}`); } };
  const gb = (b) => (typeof b === 'number' ? `${(b / 1024 ** 3).toFixed(1)}GB` : '—');
  return html`<div class="card" id="archiveCard"><h2>💾 録音の保存先 <small>パソコンの外付け HDD</small></h2>
    <div class="small muted" style="margin-bottom:8px">パソコンの「録音の保存」が、数分ごとにエンジンから新しい録音と通話の一覧（架電ログ）を取りにきて、下のフォルダに保存します（結果が入った通話から。入らないときは30分後）。保存できた録音は、エンジンからは ${f.keepDaysAfter} 日で消します。</div>
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:flex-end">
      <div class="field" style="flex:2;min-width:260px;margin:0"><label>保存先のフォルダ（パソコン）</label><input type="text" id="archFolder" value=${f.folder} onInput=${(e) => setF({ ...f, folder: e.target.value })}/></div>
      <div class="field" style="width:200px;margin:0"><label>保存後にエンジンに置く日数</label><input type="number" min="0" max="365" value=${f.keepDaysAfter} onInput=${(e) => setF({ ...f, keepDaysAfter: Number(e.target.value) })}/></div>
      <button class="btn sm" onClick=${() => save('archive', f).then(load)}>保存</button>
    </div>
    ${st ? html`<div class="small" style="margin-top:8px">まだパソコンに保存していない録音 <b>${st.pending.count}</b>件（${gb(st.pending.bytes)}）・きょう保存 <b>${st.archivedToday}</b>件・エンジンの録音の置き場 ${gb(st.engineStorage.bytes)} / 5GB</div>` : null}
    <div style="margin-top:6px">${(st?.pcs || []).map((p) => html`<div class="row" key=${p.id} style="gap:10px;align-items:center;padding:7px 0;border-top:1px solid var(--line);flex-wrap:wrap">
      <b>🖥 ${p.name}</b>
      <span class="small">${p.lastSeenAt ? `最後の連絡 ${ago(p.lastSeenAt)}` : 'まだ連絡なし'}</span>
      <span class="small">${p.status.folderOk === false ? '⚠️ フォルダが見つからない（外付け HDD を確かめる）' : p.status.folderOk ? '✅ フォルダ OK' : ''}</span>
      <span class="small">${typeof p.status.freeBytes === 'number' ? `空き ${gb(p.status.freeBytes)}` : ''}</span>
      ${p.status.lastError ? html`<span class="small" style="color:#b45309">⚠️ ${p.status.lastError}</span>` : null}
      <span style="flex:1"></span>
      ${ask === p.id ? html`<button class="btn red sm" onClick=${() => unlink(p.id)}>本当に解除</button><button class="btn ghost sm" onClick=${() => setAsk(null)}>やめる</button>` : html`<button class="btn ghost sm" onClick=${() => setAsk(p.id)}>解除</button>`}
    </div>`)}
    ${st && !st.pcs.length ? html`<div class="small muted">まだパソコンをつないでいません。</div>` : null}</div>
    <div class="row" style="gap:8px;margin-top:10px"><button class="btn" id="archCode" onClick=${issue}>🔗 パソコンをつなぐ</button>
      <a class="btn sub" href="/archive/setup.cmd" download>⬇️ 設定ファイル（Windows）</a></div>
    ${code ? html`<div style="margin-top:10px;background:#f8fafc;border-radius:12px;padding:10px 12px">
      <div>つなぐコード（${code.expiresInMin}分だけ・1回だけ）：<b class="mono" id="archCodeVal" style="font-size:22px;letter-spacing:2px">${code.code}</b></div>
      <ol class="small" style="margin:8px 0 0 18px;line-height:1.9">
        <li>外付け HDD をつないだパソコンで、「⬇️ 設定ファイル（Windows）」を押してダウンロード（ブラウザーに確かめられたら「保存」）</li>
        <li>ダウンロードした <b>kawashima-rec-setup.cmd</b> をダブルクリック（「Windows によって PC が保護されました」と出たら「詳細情報」→「実行」）</li>
        <li>黒い画面に、このコードを入れる → 保存先のフォルダを確かめて Enter</li>
        <li>あとは、パソコンにログインしているあいだ、数分ごとに自動で保存します（パソコンを入れなおしたあとも、自動で始まります）</li>
      </ol></div>` : null}
  </div>`;
}

/** 通話のキーワードの知らせ（SV）：文字起こしにこの言葉が出たら、ライブに知らせる */
function CoachWords({ v, save }) {
  const [t, setT] = useState((v?.alertWords || []).join('、'));
  const words = () => t.split(/[、,，\n]/).map((x) => x.trim()).filter((x) => x);
  return html`<div class="card" id="coachWordsCard"><h2>🚨 通話のキーワードの知らせ <small>SV のライブ</small></h2>
    <div class="small muted" style="margin-bottom:8px">アポインターがスピーカー通話で文字起こしをしているとき、この言葉が出たら、ライブの画面の上に知らせます（同じ人・同じ言葉は1分に1回）。「、」で区切って入れます。</div>
    <textarea id="coachWords" rows="3" style="width:100%" value=${t} onInput=${(e) => setT(e.target.value)}></textarea>
    <div class="row" style="gap:8px;margin-top:8px;align-items:center"><span class="small muted">${words().length} 個</span><span style="flex:1"></span>
      <button class="btn sm" onClick=${() => save('coach', { alertWords: words() })}>保存</button></div>
  </div>`;
}

/** v129：会社の休業日（会社スケジュール）。休業の時間は、SIM で発信しない */
function Closures({ v, save }) {
  const [o, setO] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = () => get('/api/calendar').then(setO).catch(() => {});
  useEffect(load, []);
  const reload = async () => {
    setBusy(true);
    try { const r = await post('/api/calendar/refresh'); setO(r.overview); toast(r.result.ok ? `読み直しました（休業の日 ${r.result.count}日）` : `⚠️ ${r.result.message}`); } catch (e) { toast(`⚠️ ${e.message}`); }
    setBusy(false);
  };
  const dow = (k) => DOWS[new Date(`${k}T12:00:00+09:00`).getUTCDay()];
  const md = (k) => `${Number(k.slice(5, 7))}/${Number(k.slice(8, 10))}（${dow(k)}）`;
  return html`<${Form} id="calForm" title="🗓 会社の休業日（SIM で発信しない）" sub="会社スケジュールから" initial=${v} onSave=${async (f) => { const ok = await save('calendar', f); if (ok) load(); return ok; }}>${(f, set) => html`
    <div id="calCard">
    ${o ? html`<div class=${o.now.ok ? 'small' : 'warnbox small'} id="calNow" style="margin-bottom:8px">${o.now.ok ? '✅ いまは発信できます' : `⛔ ${o.now.message}`}</div>` : null}
    <div class="small muted">アプリの管理者の画面「🗓 会社スケジュール」で「休業（シフト登録不可）」にした日と時間は、SIM での発信を止めます（例：年末年始・休業明けの日は 15:00 から）。SV不在の日は止めません。GAS の URL は「v126 のドライブ」と同じものを使います。</div>
    ${chk(f, set, 'enabled', '休業の時間は発信しない')}
    ${chk(f, set, 'fromGas', '会社スケジュール（GAS）から読む', `${f.refreshMin || 10}分ごとに読み直します。読めないときは、前に読めた分を使います`)}
    ${chk(f, set, 'blockHolidays', '祝日も発信しない', '介護施設など、祝日も開いている先があるため、はじめは止めません')}
    ${num(f, set, 'refreshMin', '読み直す間（分）', '', 5, 120)}
    ${o ? html`<div class="small" id="calSrc" style="margin:6px 0">${o.source.at ? html`最後に読めた時刻：<b>${fmtDT(o.source.at)}</b>（休業の日 ${o.source.count}日）` : html`<span class="muted">まだ読めていません</span>`}
      ${o.last && o.last.ok === false ? html`<div class="err" style="margin-top:4px">⚠️ ${o.last.message}</div>` : null}</div>` : null}
    <div class="row" style="gap:8px;align-items:center"><button class="btn sm sub" id="calReload" disabled=${busy} onClick=${reload}>${busy ? '読んでいます…' : '今すぐ読み直す'}</button></div>
    ${o && o.days.length ? html`<table class="tbl small" id="calDays" style="margin-top:8px"><thead><tr><th>日</th><th>休業</th><th>止める時間</th></tr></thead><tbody>
      ${o.days.slice(0, 40).map((d) => html`<tr><td>${md(d.date)}</td><td>${d.title || (d.holiday ? html`<span class="muted">祝日（${d.holiday}）</span>` : '')}${d.title && d.holiday ? html` <span class="muted">／祝日（${d.holiday}）</span>` : null}</td>
        <td>${d.closed.length ? (d.allDay ? '終日' : d.closed.join('・')) : (d.holiday ? (f.blockHolidays ? '終日（祝日）' : html`<span class="muted">止めない</span>`) : '')}</td></tr>`)}
    </tbody></table>` : null}
    </div>
  `}<//>`;
}

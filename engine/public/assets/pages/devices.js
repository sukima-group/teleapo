// 端末・SIM：状態（電池・電波・許可・録音）・割り当て・SIM の名前・設定・接続の確認・テスト発信・解除・発信アプリの配布
import { html, useState, useEffect, get, patch, post, del, api, fmtPhone, ago, Modal, Err, toast, fmtDT } from '../lib.js';
import { onLive } from '../bus.js';

const PERM = { call: '発信', phoneState: '通話の状態', callLog: '通話履歴', audio: '録音ファイル', sms: 'SMS', endCall: '終話', notify: '通知', battery: '電池の最適化から除外', overlay: '他のアプリの上に表示' };

export function DevicesPage({ user }) {
  const [list, setList] = useState(null);
  const [agents, setAgents] = useState([]);
  const [rels, setRels] = useState([]);
  const [err, setErr] = useState(null);
  const [edit, setEdit] = useState(null);
  const [logs, setLogs] = useState(null);
  const [test, setTest] = useState(null);
  const canWrite = ['owner', 'admin', 'supervisor'].includes(user.role);
  const load = () => {
    get('/api/devices').then((r) => setList(r.devices)).catch(setErr);
    get('/api/releases').then((r) => setRels(r.releases)).catch(() => {});
  };
  useEffect(() => { load(); get('/api/agents').then((r) => setAgents(r.agents)).catch(() => {}); return onLive((ev) => { if (ev === 'device') load(); }); }, []);
  const ping = async (d) => { try { const r = await post(`/api/devices/${d.id}/ping`); toast(r.sent ? `📡 ${d.name} に接続の確認を送りました` : `⚠️ ${d.name} は今つながっていません`); } catch (e) { toast(`⚠️ ${e.message}`); } };
  const revoke = async (d) => { if (!confirm(`「${d.name}」の接続を解除しますか？\n（もう一度使うには、新しい接続コードでつなぎ直します）`)) return; try { await del(`/api/devices/${d.id}`); toast('接続を解除しました'); load(); } catch (e) { toast(`⚠️ ${e.message}`); } };
  const latest = rels[0];
  return html`
  <div class="top"><h1>端末・SIM</h1><span class="sp"></span></div>
  <${Err} e=${err}/>
  ${!list ? html`<div class="empty">読み込んでいます…</div>` : !list.length ? html`<div class="card empty">まだ端末がありません。「アポインター」で <b>発信アプリ用の接続コード</b> を出し、スマホの「川嶋 SIM発信」でつないでください。</div>` : html`
  <div class="grid g2">${list.map((d) => html`<div class="card" key=${d.id}>
    <h2>${d.online ? '🟢' : '⚪'} ${d.name} <small>${d.model || ''}</small></h2>
    <div class="row small" style="margin-bottom:6px">
      <span class="badge ${d.agentName ? 'b-indigo' : 'b-amber'}">${d.agentName ? `${d.agentName}さん` : '割り当てなし'}</span>
      ${typeof d.battery === 'number' ? html`<span class="badge ${d.battery <= 20 && !d.charging ? 'b-red' : 'b-gray'}">🔋 ${d.battery}%${d.charging ? ' 充電中' : ''}</span>` : null}
      ${typeof d.signal === 'number' ? html`<span class="badge b-gray">📶 ${d.signal}/4 ${d.network || ''}</span>` : null}
      <span class="badge b-gray">アプリ ${d.appVersion || '—'}</span>
      ${latest && d.appVersionCode && d.appVersionCode < latest.versionCode ? html`<span class="badge b-amber">新しい版 ${latest.versionName} あり</span>` : null}
      ${d.busy ? html`<span class="badge b-blue">通話中</span>` : null}
    </div>
    <div class="small muted">${d.online ? 'つながっています' : `最後の接続：${ago(d.lastSeenAt)}`}・${d.os || ''}</div>
    <div style="margin-top:8px"><b class="small">SIM</b>
      ${(d.sims || []).length ? d.sims.map((s) => html`<div class="small">SIM${s.slot + 1}：${s.label || s.carrier || '（名前なし）'} ${s.number ? html`<span class="mono">${fmtPhone(s.number)}</span>` : html`<span class="muted">（番号は端末から読めません。「編集」で入れられます）</span>`}${d.defaultSlot === s.slot ? html` <span class="badge b-green">ふだん使う</span>` : ''}</div>`) : html`<div class="small muted">SIM の情報がまだ届いていません</div>`}</div>
    <div style="margin-top:8px"><b class="small">許可</b>
      <div class="row" style="gap:4px;margin-top:2px">${Object.entries(d.perms || {}).map(([k, v]) => html`<span class="badge ${v ? 'b-green' : 'b-red'}">${v ? '✓' : '✗'} ${PERM[k] || k}</span>`)}</div></div>
    ${d.rec && Object.keys(d.rec).length ? html`<div class="small" style="margin-top:6px">🎙 録音：${d.rec.ok ? html`<span style="color:#059669;font-weight:700">自動で送っています</span>` : html`<span style="color:#b45309;font-weight:700">${d.rec.message || '確かめてください'}</span>`}${d.rec.lastUploadAt ? `（最後 ${fmtDT(d.rec.lastUploadAt)}）` : ''}</div>` : null}
    ${canWrite ? html`<div class="row" style="margin-top:10px">
      <button class="btn sm" onClick=${() => setEdit(d)}>編集</button>
      <button class="btn sm sub" onClick=${() => ping(d)}>接続の確認</button>
      <button class="btn sm sub" onClick=${() => setTest(d)} disabled=${!d.online || !d.agentId}>テスト発信</button>
      <button class="btn sm ghost" onClick=${() => get(`/api/devices/${d.id}/logs`).then((r) => setLogs({ d, logs: r.logs }))}>記録</button>
      <span class="sp" style="flex:1"></span>
      <button class="btn sm red" onClick=${() => revoke(d)}>解除</button></div>` : null}
  </div>`)}</div>`}
  <${AppRelease} rels=${rels} user=${user} onUploaded=${load}/>
  ${edit ? html`<${EditDevice} d=${edit} agents=${agents} onClose=${() => setEdit(null)} onSaved=${() => { setEdit(null); load(); }}/>` : null}
  ${test ? html`<${TestCall} d=${test} onClose=${() => setTest(null)}/>` : null}
  ${logs ? html`<${Modal} title=${`${logs.d.name} の記録（最近）`} onClose=${() => setLogs(null)} wide=${true}>
    ${logs.logs.length ? html`<pre class="mono small" style="white-space:pre-wrap;max-height:60vh;overflow:auto">${logs.logs.slice().reverse().map((l) => `${new Date(l.at).toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo' })} [${l.level}] ${l.msg}`).join('\n')}</pre>` : html`<div class="empty">記録はまだありません（エラーのときに端末から届きます）</div>`}
  <//>` : null}`;
}

function EditDevice({ d, agents, onClose, onSaved }) {
  const [f, setF] = useState({ name: d.name || '', agentId: d.agentId || '', defaultSlot: d.defaultSlot ?? '', sims: (d.sims || []).map((s) => ({ slot: s.slot, label: s.label || '', number: s.number || '' })), config: { recordingSync: true, logExternal: false, returnToApp: true, incomingPopup: true, ...(d.config || {}) } });
  const [err, setErr] = useState(null);
  const save = async () => {
    try {
      await patch(`/api/devices/${d.id}`, { name: f.name, agentId: f.agentId ? Number(f.agentId) : null, defaultSlot: f.defaultSlot === '' ? null : Number(f.defaultSlot), simLabels: f.sims, config: f.config });
      toast('保存しました'); onSaved();
    } catch (e) { setErr(e); }
  };
  const cfg = (k, label, hint) => html`<label class="check"><input type="checkbox" checked=${!!f.config[k]} onChange=${(e) => setF({ ...f, config: { ...f.config, [k]: e.target.checked } })}/><span>${label}<div class="small muted">${hint}</div></span></label>`;
  return html`<${Modal} title=${`${d.name} の編集`} onClose=${onClose}>
    <${Err} e=${err}/>
    <div class="field"><label>端末の名前</label><input type="text" value=${f.name} onInput=${(e) => setF({ ...f, name: e.target.value })}/></div>
    <div class="field"><label>使うアポインター</label><select value=${f.agentId} onChange=${(e) => setF({ ...f, agentId: e.target.value })}><option value="">（割り当てない）</option>${agents.map((a) => html`<option value=${a.id}>${a.name}${a.pin ? `（PIN ${a.pin}）` : ''}</option>`)}</select></div>
    ${f.sims.length ? html`<div class="field"><label>ふだん使う SIM</label><select value=${f.defaultSlot} onChange=${(e) => setF({ ...f, defaultSlot: e.target.value })}><option value="">端末の設定のまま</option>${f.sims.map((s) => html`<option value=${s.slot}>SIM${s.slot + 1}</option>`)}</select></div>
      ${f.sims.map((s, i) => html`<div class="row" style="margin-bottom:6px"><b class="small" style="width:44px">SIM${s.slot + 1}</b>
        <input type="text" placeholder="名前（例：Y!mobile 1）" value=${s.label} onInput=${(e) => { const sims = [...f.sims]; sims[i] = { ...s, label: e.target.value }; setF({ ...f, sims }); }} style="flex:1"/>
        <input type="tel" placeholder="番号（例：08012345678）" value=${s.number} onInput=${(e) => { const sims = [...f.sims]; sims[i] = { ...s, number: e.target.value }; setF({ ...f, sims }); }} style="flex:1"/></div>`)}` : null}
    <div class="card" style="background:#f8fafc;box-shadow:none;margin-top:8px">
      ${cfg('recordingSync', '通話の録音を自動で送る', 'Galaxy の「通話の自動録音」のファイルを、通話のあと自動でエンジンへ送ります')}
      ${cfg('returnToApp', '通話のあと、アプリの画面に戻す', 'ホーム画面に入れた川嶋メソッドのアプリを前に出します（「他のアプリの上に表示」の許可が要ります）')}
      ${cfg('incomingPopup', '折り返しの着信で、相手の情報を出す', '前にかけた先からの着信なら、会社名と前回の結果をアプリに出します')}
      ${cfg('logExternal', 'このシステムを通さずにかけた通話も記録する', '電話アプリから直接かけた通話も、通話の記録・分析に入れます（会社のスマホのときだけ ON にしてください）')}
    </div>
    <div class="row" style="justify-content:flex-end;margin-top:10px"><button class="btn ghost" onClick=${onClose}>やめる</button><button class="btn" onClick=${save}>保存</button></div>
  <//>`;
}

function TestCall({ d, onClose }) {
  const [to, setTo] = useState('');
  const [res, setRes] = useState(null);
  const [err, setErr] = useState(null);
  const go = async () => { setErr(null); try { setRes(await post(`/api/devices/${d.id}/test-call`, { to })); } catch (e) { setErr(e); } };
  return html`<${Modal} title=${`${d.name} からテスト発信`} onClose=${onClose}>
    <p class="small">自分の携帯などにかけて、エンジン → 端末 → SIM での発信が動くかを確かめます（発信のペースの上限に数えます）。</p>
    <${Err} e=${err}/>
    ${res ? html`<div class="ok">発信の指示を送りました（通話 ID ${res.callId}）。端末で発信が始まります。結果は「通話の記録」に出ます。</div>` : null}
    <div class="row"><input type="tel" placeholder="かける番号" value=${to} onInput=${(e) => setTo(e.target.value)} style="flex:1"/><button class="btn green" onClick=${go}>📞 発信</button></div>
  <//>`;
}

function AppRelease({ rels, user, onUploaded }) {
  const [busy, setBusy] = useState(false);
  const [keyOpen, setKeyOpen] = useState(false);
  const [err, setErr] = useState(null);
  const latest = rels[0];
  const canUpload = ['owner', 'admin'].includes(user.role);
  const upload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const vc = prompt('この APK の版の番号（versionCode。数字）を入れてください', String((latest?.versionCode || 100) + 1));
    if (!vc) return;
    setBusy(true); setErr(null);
    try {
      await api('POST', `/api/releases?versionCode=${encodeURIComponent(vc)}&versionName=${encodeURIComponent(`1.0.${vc}`)}`, file);
      toast('発信アプリを置きました。つながっている端末に、新しい版を知らせます'); onUploaded();
    } catch (x) { setErr(x); } finally { setBusy(false); e.target.value = ''; }
  };
  return html`<div class="card"><h2>📲 発信アプリ（川嶋 SIM発信）を配る</h2>
    <${Err} e=${err}/>
    ${latest ? html`<div>いまの版：<b>${latest.versionName}</b>（${Math.round(latest.size / 1024)}KB・${fmtDT(latest.createdAt)}）　<a href="/app/latest.apk">⬇️ ダウンロード</a></div>
      <div class="small muted">スマホでこのリンクを開いて入れます。GitHub Actions が新しい APK を作ると、ここへ自動で届き、各スマホのアプリに「新しい版があります」と出ます。</div>`
    : html`<div class="warnbox">まだ APK が置かれていません。GitHub の「Actions → 発信アプリ（APK）を作る」で作った APK を、下のボタンから置くか、Secrets（ENGINE_URL・ENGINE_RELEASE_KEY）を入れて自動で届くようにしてください。</div>`}
    <div class="row" style="margin-top:8px;gap:8px;flex-wrap:wrap">
      ${canUpload ? html`<label class="btn sub sm">${busy ? '送っています…' : 'APK を置く（手で）'}<input type="file" accept=".apk,application/vnd.android.package-archive" onChange=${upload} style="display:none" disabled=${busy}/></label>` : null}
      ${user.role === 'owner' ? html`<button class="btn ghost sm" onClick=${() => setKeyOpen(true)}>🔑 署名の鍵を作る（はじめの1回）</button>` : null}
    </div>
    ${keyOpen ? html`<${SigningKey} onClose=${() => setKeyOpen(false)}/>` : null}
  </div>`;
}

/** 発信アプリの署名の鍵：作って、GitHub の Secrets に入れてもらう（エンジンには残さない） */
function SigningKey({ onClose }) {
  const [k, setK] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const make = async () => {
    if (!confirm('署名の鍵を作ります。\n\nすでに GitHub に鍵を入れて APK を配っている場合は、作り直さないでください（作り直すと、各スマホのアプリを入れ直すことになります）。\n\n作りますか？')) return;
    setBusy(true); setErr(null);
    try { setK(await post('/api/releases/signing-key', {})); } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  const copy = (t) => { navigator.clipboard?.writeText(t).then(() => toast('コピーしました')).catch(() => {}); };
  return html`<${Modal} title="🔑 発信アプリの署名の鍵" onClose=${onClose} wide=${true}>
    <div class="small" style="line-height:1.8">発信アプリ（APK）は、この鍵で署名します。<b>リポジトリは公開なので、鍵はリポジトリに置かず、GitHub の Secrets に入れます。</b>
      鍵はエンジンには残しません（この画面を閉じると、もう表示できません）。</div>
    <${Err} e=${err}/>
    ${!k ? html`<button class="btn" style="margin-top:10px" onClick=${make} disabled=${busy}>${busy ? '作っています…' : '鍵を作る'}</button>` : html`
      <ol class="small" style="line-height:1.9;padding-left:18px">
        <li>GitHub のリポジトリ →「Settings → Secrets and variables → Actions → New repository secret」</li>
        <li>名前 <b>KMDIALER_KEYSTORE_B64</b> に、下の長い文字をそのまま貼って保存</li>
        <li>名前 <b>KMDIALER_KEYSTORE_PASSWORD</b> に、下のパスワードを貼って保存</li>
        <li>「Actions → 発信アプリ（APK）を作る → Run workflow」</li>
      </ol>
      <div class="field"><label>KMDIALER_KEYSTORE_B64</label><div class="row"><textarea readonly rows="4" style="flex:1;font-family:monospace;font-size:11px" value=${k.keystoreB64} onFocus=${(e) => e.target.select()}></textarea><button class="btn sm sub" onClick=${() => copy(k.keystoreB64)}>コピー</button></div></div>
      <div class="field"><label>KMDIALER_KEYSTORE_PASSWORD</label><div class="row"><input type="text" readonly value=${k.password} style="flex:1;font-family:monospace" onFocus=${(e) => e.target.select()}/><button class="btn sm sub" onClick=${() => copy(k.password)}>コピー</button></div></div>
      <div class="small muted">鍵の指紋（SHA-256）：<span style="font-family:monospace;word-break:break-all">${k.sha256}</span>（${k.validUntil.slice(0, 10)} まで有効）</div>
      <div class="warnbox" style="margin-top:8px">この2つは、会社のパスワード管理などにも控えてください。鍵をなくすと、アプリの更新ができなくなり、各スマホで入れ直しになります。</div>`}
  <//>`;
}

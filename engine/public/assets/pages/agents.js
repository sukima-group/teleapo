// アポインター：追加・編集・退職・接続コード（アプリ用・発信アプリ用）・名簿の取り込み
import { html, useState, useEffect, get, post, patch, Modal, Err, Svg, toast } from '../lib.js';

export function AgentsPage({ user }) {
  const [list, setList] = useState(null);
  const [all, setAll] = useState(false);
  const [err, setErr] = useState(null);
  const [edit, setEdit] = useState(null);
  const [link, setLink] = useState(null);
  const [imp, setImp] = useState(false);
  const canWrite = ['owner', 'admin', 'supervisor'].includes(user.role);
  const load = () => get(`/api/agents${all ? '?all=1' : ''}`).then((r) => setList(r.agents)).catch(setErr);
  useEffect(load, [all]);
  const issue = async (a, purpose) => { try { setLink(await post(`/api/agents/${a.id}/link`, { purpose })); } catch (e) { toast(`⚠️ ${e.message}`); } };
  return html`
  <div class="top"><h1>アポインター</h1><span class="sp"></span>
    <label class="check" style="margin:0"><input type="checkbox" checked=${all} onChange=${(e) => setAll(e.target.checked)}/>退職した方も出す</label>
    ${canWrite ? html`<button class="btn sub" onClick=${() => setImp(true)}>名簿から取り込む</button><button class="btn" onClick=${() => setEdit({})}>＋ 追加</button>` : null}</div>
  <div class="card small" style="background:#eef2ff;box-shadow:none">
    <b>つなぎ方（1人2回・はじめだけ）</b>
    <ol style="margin:6px 0 0;padding-left:20px;line-height:1.9">
      <li><b>アプリ用の接続コード</b>：アポインターのスマホ（パソコン）の川嶋メソッドのアプリ（v127）でリンクを開くと、アプリがこのエンジンにつながります。</li>
      <li><b>発信アプリ用の接続コード</b>：同じスマホに「川嶋 SIM発信」を入れて、QR を読むか、コードを打ちます。アプリの「📶 SIM発信」の欄の「このスマホの発信アプリとつなぐ」からでも、つなげます。</li>
    </ol></div>
  <${Err} e=${err}/>
  <div class="card scroll" style="padding:6px">${!list ? html`<div class="empty">読み込んでいます…</div>` : html`
    <table class="tbl"><thead><tr><th>名前</th><th>PIN</th><th>チーム</th><th>状態</th><th class="r">端末</th><th class="r">アプリの接続</th><th></th></tr></thead><tbody>
    ${list.map((a) => html`<tr>
      <td><b>${a.name}</b>${a.email ? html`<div class="small muted">${a.email}</div>` : null}</td><td class="mono">${a.pin || '—'}</td><td>${a.team || ''}</td>
      <td>${a.status === 'retired' ? html`<span class="badge b-gray">退職</span>` : html`<span class="badge b-green">稼働</span>`}</td>
      <td class="r num">${a.device_count}</td><td class="r num">${a.app_links}</td>
      <td>${canWrite && a.status === 'active' ? html`<div class="row" style="justify-content:flex-end">
        <button class="btn sm sub" onClick=${() => issue(a, 'agent')}>アプリ用コード</button>
        <button class="btn sm sub" onClick=${() => issue(a, 'device')}>発信アプリ用コード</button>
        <button class="btn sm ghost" onClick=${() => setEdit(a)}>編集</button></div>` : canWrite ? html`<button class="btn sm ghost" onClick=${() => setEdit(a)}>編集</button>` : null}</td></tr>`)}
    ${!list.length ? html`<tr><td colspan="7" class="empty">まだいません。「＋ 追加」か「名簿から取り込む」で作ってください。PIN は v126 のアプリと同じ番号にします。</td></tr>` : null}
    </tbody></table>`}</div>
  ${edit ? html`<${EditAgent} a=${edit} onClose=${() => setEdit(null)} onSaved=${() => { setEdit(null); load(); }}/>` : null}
  ${link ? html`<${LinkModal} l=${link} onClose=${() => { setLink(null); load(); }}/>` : null}
  ${imp ? html`<${ImportRoster} onClose=${() => setImp(false)} onDone=${() => { setImp(false); load(); }}/>` : null}`;
}

function EditAgent({ a, onClose, onSaved }) {
  const isNew = !a.id;
  const [f, setF] = useState({ name: a.name || '', pin: a.pin || '', email: a.email || '', team: a.team || '', status: a.status || 'active' });
  const [err, setErr] = useState(null);
  const save = async () => {
    try {
      if (f.status === 'retired' && a.status !== 'retired' && !confirm(`${f.name} さんを「退職」にしますか？\nアプリと端末の接続を切ります（通話の記録は残ります）。`)) return;
      if (isNew) await post('/api/agents', f); else await patch(`/api/agents/${a.id}`, f);
      toast('保存しました'); onSaved();
    } catch (e) { setErr(e); }
  };
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return html`<${Modal} title=${isNew ? 'アポインターを追加' : `${a.name} さんの編集`} onClose=${onClose}>
    <${Err} e=${err}/>
    <div class="field"><label>名前</label><input type="text" value=${f.name} onInput=${set('name')}/></div>
    <div class="field"><label>PIN（v126 のアプリと同じ番号）</label><input type="text" inputmode="numeric" value=${f.pin} onInput=${set('pin')}/><div class="hint">アプリをつなぐとき、ログインしている人とこの PIN が合うかを確かめます（取り違えの防止）。</div></div>
    <div class="field"><label>メール（任意）</label><input type="email" value=${f.email} onInput=${set('email')}/></div>
    <div class="field"><label>チーム（任意。例：第3課）</label><input type="text" value=${f.team} onInput=${set('team')}/></div>
    ${!isNew ? html`<div class="field"><label>状態</label><select value=${f.status} onChange=${set('status')}><option value="active">稼働</option><option value="retired">退職</option></select></div>` : null}
    <div class="row" style="justify-content:flex-end"><button class="btn ghost" onClick=${onClose}>やめる</button><button class="btn" onClick=${save}>保存</button></div>
  <//>`;
}

function LinkModal({ l, onClose }) {
  const isAgent = l.purpose === 'agent';
  const copy = (t) => { navigator.clipboard?.writeText(t).then(() => toast('コピーしました')).catch(() => {}); };
  return html`<${Modal} title=${`${l.agent.name} さん：${isAgent ? 'アプリ用' : '発信アプリ用'}の接続コード`} onClose=${onClose}>
    <div class="codebig">${l.code.replace(/(.{4})(.{4})/, '$1-$2')}</div>
    <${Svg} markup=${l.qr}/>
    <p class="small">${isAgent
      ? 'アポインターのスマホ（またはパソコン）で、この QR を読む（またはリンクを開く）と、川嶋メソッドのアプリがエンジンにつながります。アプリにログインしてから開いてください。'
      : 'スマホのカメラでこの QR を読むと、発信アプリ「川嶋 SIM発信」でつなぐページが開きます（アプリが無ければ、そこから入れられます）。アプリでコードを打ってもつながります。'}</p>
    <div class="field"><label>リンク（LINE・メールで送るとき）</label><div class="row"><input type="text" readonly value=${l.link} style="flex:1" onFocus=${(e) => e.target.select()}/><button class="btn sm sub" onClick=${() => copy(l.link)}>コピー</button></div></div>
    <div class="small muted">このコードは1回だけ・${Math.round(l.expiresInMin / 60)}時間有効です。ほかの人に見せないでください。</div>
  <//>`;
}

function ImportRoster({ onClose, onDone }) {
  const [text, setText] = useState('');
  const [err, setErr] = useState(null);
  const go = async () => {
    const rows = text.split(/\r?\n/).map((l) => l.split(/[,\t、]/).map((x) => x.trim())).filter((r) => r[0] && r[1]).map(([pin, name]) => ({ pin, name }));
    try { const r = await post('/api/agents/import', { rows }); toast(`追加 ${r.created}人・名前を合わせた ${r.updated}人`); onDone(); } catch (e) { setErr(e); }
  };
  return html`<${Modal} title="名簿から取り込む" onClose=${onClose}>
    <p class="small">1行に「PIN,氏名」で書きます（v126 の「アポインター名簿」のシートから貼り付けられます）。同じ PIN の人は、名前だけ合わせます。</p>
    <${Err} e=${err}/>
    <textarea value=${text} onInput=${(e) => setText(e.target.value)} placeholder=${'101,山田花子\n102,佐藤一郎'} style="width:100%;min-height:160px" class="mono"></textarea>
    <div class="row" style="justify-content:flex-end;margin-top:8px"><button class="btn ghost" onClick=${onClose}>やめる</button><button class="btn" onClick=${go}>取り込む</button></div>
  <//>`;
}

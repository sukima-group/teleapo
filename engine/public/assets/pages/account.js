// アカウント（パスワード・二段階認証）と監査ログ
import { html, useState, useEffect, get, post, Err, Svg, toast, fmtDTs } from '../lib.js';
import { ROLE } from '../bus.js';

export function AccountPage({ user, onChanged }) {
  const [pw, setPw] = useState({ current: '', next: '' });
  const [totp, setTotp] = useState(null);
  const [code, setCode] = useState('');
  const [off, setOff] = useState('');
  const [err, setErr] = useState(null);
  const changePw = async () => { setErr(null); try { await post('/api/auth/password', pw); toast('パスワードを変えました。もう一度ログインしてください'); onChanged(); } catch (e) { setErr(e); } };
  const begin = async () => { setErr(null); try { setTotp(await post('/api/auth/totp/begin')); } catch (e) { setErr(e); } };
  const confirmT = async () => { setErr(null); try { await post('/api/auth/totp/confirm', { code }); toast('二段階認証を ON にしました'); setTotp(null); onChanged(); } catch (e) { setErr(e); } };
  const disable = async () => { setErr(null); try { await post('/api/auth/totp/disable', { password: off }); toast('二段階認証を OFF にしました'); onChanged(); } catch (e) { setErr(e); } };
  return html`<div class="top"><h1>アカウント</h1></div>
  <${Err} e=${err}/>
  <div class="grid g2">
    <div class="card"><h2>👤 ${user.name}</h2><div>${user.email}</div><div class="small muted">役割：${ROLE[user.role]}</div></div>
    <div class="card"><h2>🔒 パスワードを変える</h2>
      <div class="field"><label>今のパスワード</label><input type="password" value=${pw.current} onInput=${(e) => setPw({ ...pw, current: e.target.value })} autocomplete="current-password"/></div>
      <div class="field"><label>新しいパスワード（10文字以上・英字と数字）</label><input type="password" value=${pw.next} onInput=${(e) => setPw({ ...pw, next: e.target.value })} autocomplete="new-password"/></div>
      <button class="btn" onClick=${changePw}>変える</button></div>
    <div class="card"><h2>📱 二段階認証 ${user.totp ? html`<span class="badge b-green">ON</span>` : html`<span class="badge b-gray">OFF</span>`}</h2>
      <div class="small muted">ログインのときに、スマホの認証アプリ（Google Authenticator など）の6けたも入れます。録音を聞ける管理者は ON をおすすめします。</div>
      ${user.totp ? html`<div class="field" style="margin-top:8px"><label>OFF にする（パスワードを入れる）</label><div class="row"><input type="password" value=${off} onInput=${(e) => setOff(e.target.value)}/><button class="btn red sm" onClick=${disable}>OFF</button></div></div>`
      : totp ? html`<${Svg} markup=${totp.qr}/><div class="small">認証アプリでこの QR を読み、出た6けたを入れます。読めないときは、キー <span class="mono">${totp.secret}</span> を手で入れます。</div>
        <div class="row" style="margin-top:8px"><input type="text" inputmode="numeric" placeholder="6けた" value=${code} onInput=${(e) => setCode(e.target.value)}/><button class="btn" onClick=${confirmT}>ON にする</button></div>`
      : html`<button class="btn" style="margin-top:8px" onClick=${begin}>二段階認証を始める</button>`}
    </div>
  </div>`;
}

const ACTION = { login: 'ログイン', 'login.fail': 'ログインの失敗', 'recording.play': '録音の再生', 'device.pair': '端末の接続', 'device.revoke': '端末の解除', 'device.update': '端末の編集', 'device.test_call': 'テスト発信', 'agent.create': 'アポインターの追加', 'agent.update': 'アポインターの編集', 'agent.import': '名簿の取り込み', 'agent.link': 'アプリの接続', 'link.issue.agent': 'アプリ用コードの発行', 'link.issue.device': '発信アプリ用コードの発行', 'link.issue.device.self': '発信アプリ用コード（本人）', 'export.calls': 'CSV の書き出し', 'dnc.add': '架電禁止の追加', 'dnc.remove': '架電禁止の解除', 'user.create': '利用者の追加', 'user.update': '利用者の変更', 'release.upload': '発信アプリを置く', 'password.change': 'パスワードの変更', 'totp.on': '二段階認証 ON', 'totp.off': '二段階認証 OFF', 'setup.owner': 'はじめの設定' };

export function AuditPage() {
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => { get('/api/audit?limit=500').then((r) => setRows(r.rows)).catch(setErr); }, []);
  return html`<div class="top"><h1>監査ログ</h1><span class="sp"></span><span class="small muted">だれが・いつ・何をしたか（新しい順に500件）</span></div>
  <${Err} e=${err}/>
  <div class="card scroll" style="padding:6px">${rows ? html`<table class="tbl"><thead><tr><th>日時</th><th>だれが</th><th>何を</th><th>対象</th><th>内容</th><th>IP</th></tr></thead><tbody>
    ${rows.map((r) => html`<tr><td class="mono small">${fmtDTs(r.at)}</td><td class="small">${r.actor || ''}</td><td><b>${ACTION[r.action] || r.action}</b></td><td class="small">${r.target || ''}</td>
      <td class="small muted" style="max-width:360px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${r.detail && Object.keys(r.detail).length ? JSON.stringify(r.detail) : ''}</td><td class="small mono muted">${r.ip || ''}</td></tr>`)}
  </tbody></table>` : html`<div class="empty">読み込んでいます…</div>`}</div>`;
}

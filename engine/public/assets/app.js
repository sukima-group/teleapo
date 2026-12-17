// 管理画面の入口：ログイン・画面の切りかえ・ライブの通り道（SSE）
import { html, render, useState, useEffect, useRef, get, post, setUnauthorizedHandler, Toasts, toast, Err } from './lib.js';
import { LivePage } from './pages/live.js';
import { CallsPage } from './pages/calls.js';
import { AnalyticsPage } from './pages/analytics.js';
import { DevicesPage } from './pages/devices.js';
import { AgentsPage } from './pages/agents.js';
import { SettingsPage } from './pages/settings.js';
import { AccountPage, AuditPage } from './pages/account.js';
import { startLive, ROLE } from './bus.js';

const PAGES = [
  { id: 'live', label: 'ライブ', ic: '📡', perm: 'live' },
  { id: 'calls', label: '通話の記録', ic: '📞' },
  { id: 'analytics', label: '分析', ic: '📊' },
  { id: 'devices', label: '端末・SIM', ic: '📱' },
  { id: 'agents', label: 'アポインター', ic: '👥' },
  { id: 'settings', label: '設定', ic: '⚙️', roles: ['owner', 'admin'] },
  { id: 'audit', label: '監査ログ', ic: '🧾', roles: ['owner', 'admin'] },
  { id: 'account', label: 'アカウント', ic: '🔐' },
];

function useHashRoute() {
  const read = () => (location.hash.replace(/^#\/?/, '').split('?')[0] || 'live');
  const [r, set] = useState(read());
  useEffect(() => { const f = () => set(read()); window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f); }, []);
  return r;
}

function Auth({ onDone }) {
  const [setup, setSetup] = useState(null);
  const [f, setF] = useState({ email: '', password: '', totp: '', code: '', name: '' });
  const [needTotp, setNeedTotp] = useState(false);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { get('/api/setup/status').then(setSetup).catch(setErr); }, []);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault(); setErr(null); setBusy(true);
    try {
      if (setup?.needed) await post('/api/setup', { code: f.code, email: f.email, name: f.name, password: f.password });
      else await post('/api/auth/login', { email: f.email, password: f.password, totp: f.totp || undefined });
      onDone();
    } catch (x) {
      if (x.code === 'totp_required') setNeedTotp(true);
      setErr(x);
    } finally { setBusy(false); }
  };
  if (!setup && !err) return html`<div class="auth"><div class="box">読み込んでいます…</div></div>`;
  return html`<div class="auth"><form class="box" onSubmit=${submit}>
    <img src="/assets/icon.svg" width="44" height="44" alt=""/>
    <h1>${setup?.needed ? 'はじめの設定' : 'ログイン'}</h1>
    <p>川嶋メソッド SIM発信エンジン${setup?.orgName ? `｜${setup.orgName}` : ''}</p>
    <${Err} e=${err && err.code !== 'totp_required' ? err : null}/>
    ${setup?.needed ? html`
      <div class="warnbox">最初の管理者（所有者）を作ります。「初回設定コード」は、Railway の Deploy Logs に出ています（環境変数 SETUP_CODE で決めることもできます）。</div>
      <div class="field"><label>初回設定コード</label><input type="text" value=${f.code} onInput=${set('code')} autocomplete="one-time-code" required/></div>
      <div class="field"><label>お名前</label><input type="text" value=${f.name} onInput=${set('name')} required/></div>` : null}
    <div class="field"><label>メールアドレス</label><input type="email" value=${f.email} onInput=${set('email')} autocomplete="username" required/></div>
    <div class="field"><label>パスワード${setup?.needed ? '（10文字以上・英字と数字）' : ''}</label><input type="password" value=${f.password} onInput=${set('password')} autocomplete=${setup?.needed ? 'new-password' : 'current-password'} required/></div>
    ${needTotp ? html`<div class="field"><label>二段階認証のコード（6けた）</label><input type="text" inputmode="numeric" value=${f.totp} onInput=${set('totp')} autocomplete="one-time-code" autofocus/></div>` : null}
    <button class="btn" style="width:100%;padding:11px" disabled=${busy}>${setup?.needed ? '作ってログイン' : 'ログイン'}</button>
  </form></div>`;
}

function App() {
  const [user, setUser] = useState(undefined);
  const [liveOn, setLiveOn] = useState(false);
  const route = useHashRoute();
  const stopRef = useRef(null);
  const load = () => get('/api/auth/me').then((r) => setUser(r.user)).catch(() => setUser(null));
  useEffect(() => { setUnauthorizedHandler(() => setUser(null)); load(); }, []);
  useEffect(() => {
    if (user) stopRef.current = startLive(setLiveOn);
    return () => { stopRef.current?.(); stopRef.current = null; };
  }, [user?.id]);
  if (user === undefined) return html`<div class="boot">読み込んでいます…</div>`;
  if (!user) return html`<${Auth} onDone=${load}/><${Toasts}/>`;
  const pages = PAGES.filter((p) => !p.roles || p.roles.includes(user.role));
  const page = pages.find((p) => p.id === route) ? route : 'live';
  const logout = async () => { await post('/api/auth/logout').catch(() => {}); setUser(null); };
  const ctx = { user, liveOn };
  return html`<div class="shell">
    <nav class="side">
      <div class="brand"><img src="/assets/icon.svg" alt=""/><div><b>川嶋メソッド<br/>SIM発信エンジン</b><small>v127</small></div></div>
      ${pages.map((p) => html`<a class="nav ${page === p.id ? 'on' : ''}" href="#/${p.id}"><span class="ic">${p.ic}</span>${p.label}</a>`)}
      <div class="grow"></div>
      <div class="me"><b>${user.name}</b>${ROLE[user.role]}<br/><a href="#" style="color:#a5b4fc" onClick=${(e) => { e.preventDefault(); logout(); }}>ログアウト</a></div>
    </nav>
    <main class="main">
      ${page === 'live' && html`<${LivePage} ...${ctx}/>`}
      ${page === 'calls' && html`<${CallsPage} ...${ctx}/>`}
      ${page === 'analytics' && html`<${AnalyticsPage} ...${ctx}/>`}
      ${page === 'devices' && html`<${DevicesPage} ...${ctx}/>`}
      ${page === 'agents' && html`<${AgentsPage} ...${ctx}/>`}
      ${page === 'settings' && html`<${SettingsPage} ...${ctx}/>`}
      ${page === 'audit' && html`<${AuditPage} ...${ctx}/>`}
      ${page === 'account' && html`<${AccountPage} ...${ctx} onChanged=${load}/>`}
    </main>
    <${Toasts}/>
  </div>`;
}

render(html`<${App}/>`, document.getElementById('app'));

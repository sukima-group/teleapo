// ログインと権限：管理画面の利用者（メール＋パスワード＋二段階認証）、アポインターのアプリ、端末（発信アプリ）
import { hashPassword, verifyPassword, newToken, sha256, verifyTotp, newTotpSecret, normCode, newCode, safeEqual } from '../util.js';
import { unauthorized, forbidden, bad, conflict, HttpError } from '../http.js';

const CONSOLE_TTL_MS = 14 * 86400000;
const AGENT_TTL_MS = 400 * 86400000;

export const ROLE_PERMS = {
  owner: ['*'],
  admin: ['settings:write', 'users:write', 'agents:write', 'devices:write', 'recordings:read', 'calls:read', 'calls:write', 'live:read', 'live:coach', 'analytics:read', 'audit:read', 'sms:write', 'dnc:write'],
  supervisor: ['agents:write', 'devices:write', 'recordings:read', 'calls:read', 'calls:write', 'live:read', 'live:coach', 'analytics:read', 'sms:write', 'dnc:write'],
  viewer: ['calls:read', 'live:read', 'analytics:read'],
};
export function can(role, perm) {
  const p = ROLE_PERMS[role] || [];
  return p.includes('*') || p.includes(perm);
}

export class Auth {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; }

  // ───── はじめの設定（利用者が1人もいないときだけ） ─────
  async needsSetup() {
    const r = await this.db.one('select count(*)::int as n from users');
    return r.n === 0;
  }
  async setup({ code, email, name, password }) {
    if (!(await this.needsSetup())) throw conflict('already_setup', 'すでに設定済みです');
    if (!this.ctx.cfg.setupCode || !safeEqual(normCode(code), normCode(this.ctx.cfg.setupCode))) throw bad('bad_code', '初回設定コードが違います（Railway の Deploy Logs に出ています）');
    return this.createUser({ email, name, password, role: 'owner' });
  }

  async createUser({ email, name, password, role }) {
    const em = String(email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) throw bad('bad_email', 'メールアドレスの形が正しくありません');
    if (!name || String(name).trim().length < 1) throw bad('bad_name', '名前を入れてください');
    checkPasswordStrength(password);
    if (!ROLE_PERMS[role]) throw bad('bad_role', '役割が正しくありません');
    const dup = await this.db.one('select id from users where email = $1', [em]);
    if (dup) throw conflict('dup_email', 'このメールアドレスはもう登録されています');
    return this.db.one('insert into users (email, name, role, pass_hash) values ($1, $2, $3, $4) returning id, email, name, role, created_at',
      [em, String(name).trim().slice(0, 60), role, hashPassword(password)]);
  }

  async login({ email, password, totp, ip, ua }) {
    const em = String(email || '').trim().toLowerCase();
    const u = await this.db.one('select * from users where email = $1', [em]);
    // 利用者がいない場合も、同じくらいの時間をかけてから断る（存在の推測を防ぐ）
    const okPw = u ? verifyPassword(password, u.pass_hash) : (verifyPassword(password, 'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='), false);
    if (!u || !okPw || u.disabled) throw new HttpError(401, 'bad_login', 'メールアドレスかパスワードが違います');
    if (u.totp_secret) {
      if (!totp) throw new HttpError(401, 'totp_required', '二段階認証のコードを入れてください');
      if (!verifyTotp(u.totp_secret, totp)) throw new HttpError(401, 'bad_totp', '二段階認証のコードが違います');
    }
    const token = newToken(32);
    await this.db.query(
      `insert into sessions (id, kind, user_id, created_at, expires_at, last_seen_at, ip, ua) values ($1, 'console', $2, now(), now() + ($3 || ' milliseconds')::interval, now(), $4, $5)`,
      [sha256(token), u.id, String(CONSOLE_TTL_MS), ip || null, String(ua || '').slice(0, 200)],
    );
    await this.db.query('update users set last_login_at = now() where id = $1', [u.id]);
    return { token, user: publicUser(u) };
  }

  async logout(token) {
    if (!token) return;
    await this.db.query('update sessions set revoked = true where id = $1', [sha256(token)]);
  }

  async consoleUser(token) {
    if (!token) return null;
    const r = await this.db.one(
      `select s.id as sid, s.last_seen_at, u.* from sessions s join users u on u.id = s.user_id
        where s.id = $1 and s.kind = 'console' and not s.revoked and (s.expires_at is null or s.expires_at > now()) and not u.disabled`,
      [sha256(token)],
    );
    if (!r) return null;
    // 使っている間は期限をのばす（10分に1回だけ書く）
    if (!r.last_seen_at || Date.now() - new Date(r.last_seen_at).getTime() > 600000) {
      await this.db.query(`update sessions set last_seen_at = now(), expires_at = now() + ($2 || ' milliseconds')::interval where id = $1`, [r.sid, String(CONSOLE_TTL_MS)]);
    }
    return publicUser(r);
  }

  async changePassword(userId, { current, next }) {
    const u = await this.db.one('select * from users where id = $1', [userId]);
    if (!u || !verifyPassword(current, u.pass_hash)) throw bad('bad_password', '今のパスワードが違います');
    checkPasswordStrength(next);
    await this.db.query('update users set pass_hash = $2 where id = $1', [userId, hashPassword(next)]);
    await this.db.query(`update sessions set revoked = true where user_id = $1 and kind = 'console'`, [userId]);
  }

  async totpBegin(userId) {
    const secret = newTotpSecret();
    await this.db.query('update users set totp_pending = $2 where id = $1', [userId, secret]);
    const u = await this.db.one('select email from users where id = $1', [userId]);
    const issuer = encodeURIComponent('川嶋メソッド SIM発信');
    return { secret, uri: `otpauth://totp/${issuer}:${encodeURIComponent(u.email)}?secret=${secret}&issuer=${issuer}&digits=6&period=30` };
  }
  async totpConfirm(userId, code) {
    const u = await this.db.one('select totp_pending from users where id = $1', [userId]);
    if (!u?.totp_pending) throw bad('no_pending', '先に「二段階認証を始める」を押してください');
    if (!verifyTotp(u.totp_pending, code)) throw bad('bad_totp', 'コードが違います。アプリの6けたを入れてください');
    await this.db.query('update users set totp_secret = totp_pending, totp_pending = null where id = $1', [userId]);
  }
  async totpDisable(userId, password) {
    const u = await this.db.one('select pass_hash from users where id = $1', [userId]);
    if (!u || !verifyPassword(password, u.pass_hash)) throw bad('bad_password', 'パスワードが違います');
    await this.db.query('update users set totp_secret = null, totp_pending = null where id = $1', [userId]);
  }

  // ───── アポインター（v126 のアプリ・パソコン） ─────
  /** 管理者が発行する接続コード。purpose='agent'（アプリ）/ 'device'（発信アプリ） */
  async issueLinkCode(agentId, purpose, by, ttlMin = 60 * 24 * 3) {
    const code = newCode(8);
    await this.db.query(
      `insert into link_codes (code_hash, purpose, agent_id, created_by, expires_at) values ($1, $2, $3, $4, now() + ($5 || ' minutes')::interval)`,
      [sha256(code), purpose, agentId, by || null, String(ttlMin)],
    );
    return { code, expiresInMin: ttlMin };
  }
  /** 接続コードを確かめるだけ（使ったことにはしない）。つなぐ前の確認の画面に使う */
  async peekLinkCode(code, purpose) {
    const r = await this.db.one('select * from link_codes where code_hash = $1', [sha256(normCode(code))]);
    if (!r || r.purpose !== purpose) throw bad('bad_code', '接続コードが違います');
    if (r.used_at) throw bad('used_code', 'この接続コードはもう使われています。管理者に新しいコードをもらってください');
    if (new Date(r.expires_at).getTime() < Date.now()) throw bad('expired_code', '接続コードの期限が切れています。管理者に新しいコードをもらってください');
    return r.agent_id;
  }
  async useLinkCode(code, purpose) {
    const h = sha256(normCode(code));
    return this.db.tx(async (t) => {
      const r = await t.one('select * from link_codes where code_hash = $1 for update', [h]);
      if (!r || r.purpose !== purpose) throw bad('bad_code', '接続コードが違います');
      if (r.used_at) throw bad('used_code', 'この接続コードはもう使われています。管理者に新しいコードをもらってください');
      if (new Date(r.expires_at).getTime() < Date.now()) throw bad('expired_code', '接続コードの期限が切れています。管理者に新しいコードをもらってください');
      await t.query('update link_codes set used_at = now() where code_hash = $1', [h]);
      return r.agent_id;
    });
  }
  async issueAgentToken(agentId, { label, ip, ua } = {}) {
    const token = 'ag_' + newToken(32);
    await this.db.query(
      `insert into sessions (id, kind, agent_id, label, created_at, expires_at, last_seen_at, ip, ua) values ($1, 'agent', $2, $3, now(), now() + ($4 || ' milliseconds')::interval, now(), $5, $6)`,
      [sha256(token), agentId, label || null, String(AGENT_TTL_MS), ip || null, String(ua || '').slice(0, 200)],
    );
    return token;
  }
  async agentFromToken(token) {
    if (!token || !String(token).startsWith('ag_')) return null;
    const r = await this.db.one(
      `select s.id as sid, s.last_seen_at as s_seen, a.* from sessions s join agents a on a.id = s.agent_id
        where s.id = $1 and s.kind = 'agent' and not s.revoked and (s.expires_at is null or s.expires_at > now())`,
      [sha256(token)],
    );
    if (!r) return null;
    if (r.status !== 'active') throw forbidden('このアカウントは退職の手続きが済んでいます');
    if (!r.s_seen || Date.now() - new Date(r.s_seen).getTime() > 600000) {
      await this.db.query('update sessions set last_seen_at = now() where id = $1', [r.sid]);
    }
    delete r.sid; delete r.s_seen;
    return r;
  }

  // ───── 端末（発信アプリ） ─────
  async issueDeviceToken(deviceId) {
    const token = 'dv_' + newToken(32);
    await this.db.query(`insert into sessions (id, kind, device_id, created_at, last_seen_at) values ($1, 'device', $2, now(), now())`, [sha256(token), deviceId]);
    return token;
  }
  async deviceFromToken(token) {
    if (!token || !String(token).startsWith('dv_')) return null;
    const r = await this.db.one(
      `select d.* from sessions s join devices d on d.id = s.device_id where s.id = $1 and s.kind = 'device' and not s.revoked and not d.revoked`,
      [sha256(token)],
    );
    return r || null;
  }
  async revokeDeviceSessions(deviceId) {
    await this.db.query(`update sessions set revoked = true where kind = 'device' and device_id = $1`, [deviceId]);
  }
  async revokeAgentSessions(agentId) {
    await this.db.query(`update sessions set revoked = true where kind = 'agent' and agent_id = $1`, [agentId]);
  }
}

export function publicUser(u) {
  return { id: u.id, email: u.email, name: u.name, role: u.role, totp: !!u.totp_secret, lastLoginAt: u.last_login_at || null };
}

export function checkPasswordStrength(pw) {
  const s = String(pw || '');
  if (s.length < 10) throw bad('weak_password', 'パスワードは10文字以上にしてください');
  if (!/[A-Za-z]/.test(s) || !/\d/.test(s)) throw bad('weak_password', 'パスワードには英字と数字の両方を入れてください');
  if (/^(.)\1+$/.test(s)) throw bad('weak_password', '同じ文字のくり返しは使えません');
}

export function requirePerm(user, perm) {
  if (!user) throw unauthorized();
  if (!can(user.role, perm)) throw forbidden();
}

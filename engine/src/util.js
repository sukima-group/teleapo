// 共通の小さな道具：ID・時刻（日本時間）・電話番号・暗号まわり
import crypto from 'node:crypto';

// ───────── ID ─────────
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** 時刻順に並ぶ 20 文字の ID（ULID に近い形） */
export function newUid(prefix = '') {
  let t = Date.now();
  let ts = '';
  for (let i = 0; i < 9; i++) { ts = B32[t % 32] + ts; t = Math.floor(t / 32); }
  const rnd = crypto.randomBytes(11);
  let r = '';
  for (let i = 0; i < 11; i++) r += B32[rnd[i] % 32];
  return prefix + ts + r;
}
/** 推測できないトークン（base64url・既定 32 バイト） */
export function newToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}
/** 人が打ちやすい接続コード（紛らわしい文字を除く） */
export function newCode(len = 8) {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = crypto.randomBytes(len);
  let s = '';
  for (let i = 0; i < len; i++) s += A[b[i] % A.length];
  return s;
}
export function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}
export function normCode(s) {
  return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

// ───────── パスワード（scrypt） ─────────
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(String(pw), salt, 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$16384$8$1$${salt.toString('base64')}$${key.toString('base64')}`;
}
export function verifyPassword(pw, stored) {
  try {
    const [alg, N, r, p, saltB64, keyB64] = String(stored).split('$');
    if (alg !== 'scrypt') return false;
    const salt = Buffer.from(saltB64, 'base64');
    const want = Buffer.from(keyB64, 'base64');
    const got = crypto.scryptSync(String(pw), salt, want.length, { N: +N, r: +r, p: +p, maxmem: 64 * 1024 * 1024 });
    return crypto.timingSafeEqual(got, want);
  } catch { return false; }
}
export function safeEqual(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  if (x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
}

// ───────── 二段階認証（TOTP, RFC 6238） ─────────
export function base32Encode(buf) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += A[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += A[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(s) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = String(s).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, value = 0; const out = [];
  for (const c of clean) {
    value = (value << 5) | A.indexOf(c); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
export function newTotpSecret() { return base32Encode(crypto.randomBytes(20)); }
export function totpAt(secret, timeMs = Date.now(), step = 30, digits = 6) {
  const counter = Math.floor(timeMs / 1000 / step);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const off = h[h.length - 1] & 15;
  const code = ((h[off] & 127) << 24 | h[off + 1] << 16 | h[off + 2] << 8 | h[off + 3]) % 10 ** digits;
  return String(code).padStart(digits, '0');
}
export function verifyTotp(secret, code, timeMs = Date.now()) {
  const c = String(code || '').replace(/\D/g, '');
  if (c.length !== 6) return false;
  for (const w of [-1, 0, 1]) if (safeEqual(totpAt(secret, timeMs + w * 30000), c)) return true;
  return false;
}

// ───────── 日本時間 ─────────
const JST_MS = 9 * 3600 * 1000;
export function jstParts(d = new Date()) {
  const t = new Date((d instanceof Date ? d.getTime() : +d) + JST_MS);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), h: t.getUTCHours(), min: t.getUTCMinutes(), dow: t.getUTCDay() };
}
export function jstDate(d = new Date()) {
  const p = jstParts(d);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}
export function jstHM(d = new Date()) {
  const p = jstParts(d);
  return `${String(p.h).padStart(2, '0')}:${String(p.min).padStart(2, '0')}`;
}
/** 日本時間の YYYY-MM-DD の 0:00 を UTC の Date で返す */
export function jstDayStart(ymd) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) - JST_MS);
}
export function addDaysYmd(ymd, n) {
  const t = jstDayStart(ymd).getTime() + n * 86400000;
  return jstDate(new Date(t));
}
export function minutesOfDayJst(d = new Date()) { const p = jstParts(d); return p.h * 60 + p.min; }
export function parseHM(s) {
  const m = String(s || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = +m[1], mi = +m[2];
  if (h > 24 || mi > 59) return null;
  return h * 60 + mi;
}

// ───────── 電話番号（日本） ─────────
/** 数字だけにし、+81 → 0 に直す。日本の番号として正しくなければ '' */
export function normPhone(s) {
  let t = String(s || '').trim();
  t = t.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  const plus = t.startsWith('+');
  t = t.replace(/\D/g, '');
  if (plus && t.startsWith('81')) t = '0' + t.slice(2);
  else if (!plus && t.startsWith('81') && (t.length === 11 || t.length === 12)) t = '0' + t.slice(2);
  if (!/^0\d{9,10}$/.test(t)) return '';
  return t;
}
/** SIM から発信しない番号（国際・有料の情報サービス・ナビダイヤル）。発信アプリの側でも同じ決まりで断る */
const DIAL_BLOCK = [
  ['00', '国際電話（事業者を選ぶ番号）'],
  ['010', '国際電話'],
  ['0570', 'ナビダイヤル（通話料が高く、かけ放題の対象外）'],
  ['0990', '有料の情報サービス（ダイヤルQ2）'],
  ['0180', 'テレドーム（有料）'],
];
export function dialBlock(n) {
  const t = normPhone(n);
  if (!t) return '電話番号の形が正しくありません';
  for (const [p, why] of DIAL_BLOCK) if (t.startsWith(p)) return `${why}の番号には、SIM から発信しません`;
  return null;
}
/** 番号の種類 */
export function phoneKind(n) {
  const t = normPhone(n);
  if (!t) return 'unknown';
  if (/^0[789]0/.test(t) && t.length === 11) return 'mobile';
  if (t.startsWith('050')) return 'ip';
  if (t.startsWith('0120') || t.startsWith('0800')) return 'free';
  if (t.startsWith('0570')) return 'navi';
  return 'fixed';
}
const REGION_BY_2 = { '01': '北海道・東北北部', '02': '東北・北関東・甲信越', '03': '東京23区', '04': '関東', '05': '東海・中部', '06': '大阪', '07': '近畿・北陸', '08': '中国・四国', '09': '九州・沖縄' };
export function phoneRegion(n) {
  const t = normPhone(n);
  const k = phoneKind(t);
  if (k === 'mobile') return '携帯';
  if (k === 'ip') return 'IP電話';
  if (k === 'free') return 'フリーダイヤル';
  if (k !== 'fixed') return '不明';
  return REGION_BY_2[t.slice(0, 2)] || '不明';
}
export function fmtPhone(n) {
  const t = normPhone(n);
  if (!t) return String(n || '');
  if (t.length === 11) return `${t.slice(0, 3)}-${t.slice(3, 7)}-${t.slice(7)}`;
  if (/^0[36]/.test(t)) return `${t.slice(0, 2)}-${t.slice(2, 6)}-${t.slice(6)}`;
  return `${t.slice(0, 3)}-${t.slice(3, 6)}-${t.slice(6)}`;
}
export function maskPhone(n) {
  const t = normPhone(n) || String(n || '').replace(/\D/g, '');
  if (t.length < 6) return '***';
  return t.slice(0, 3) + '*'.repeat(t.length - 6) + t.slice(-3);
}

const PREFS = ['北海道', '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県', '茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県', '新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県', '岐阜県', '静岡県', '愛知県', '三重県', '滋賀県', '京都府', '大阪府', '兵庫県', '奈良県', '和歌山県', '鳥取県', '島根県', '岡山県', '広島県', '山口県', '徳島県', '香川県', '愛媛県', '高知県', '福岡県', '佐賀県', '長崎県', '熊本県', '大分県', '宮崎県', '鹿児島県', '沖縄県'];
/** 住所から都道府県を取り出す（無ければ ''） */
export function prefOf(addr) {
  const s = String(addr || '');
  for (const p of PREFS) if (s.startsWith(p) || s.includes(p)) return p;
  return '';
}
export { PREFS };

// ───────── そのほか ─────────
export function clampStr(s, n) {
  const t = String(s ?? '');
  return t.length > n ? t.slice(0, n) : t;
}
export function pick(o, keys) {
  const r = {};
  for (const k of keys) if (o && o[k] !== undefined) r[k] = o[k];
  return r;
}
export function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
export function wilson(successes, n, z = 1.96) {
  if (!n) return { p: 0, lo: 0, hi: 0 };
  const p = successes / n;
  const den = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / den;
  const w = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / den;
  return { p, lo: Math.max(0, c - w), hi: Math.min(1, c + w) };
}
export function round(n, d = 1) { const f = 10 ** d; return Math.round((Number(n) || 0) * f) / f; }

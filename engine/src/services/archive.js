// 録音をパソコン（外付け HDD）へ保存する
// パソコンの「録音の保存」（Windows・PowerShell）が、数分ごとにエンジンへ取りにきて、決めたフォルダに保存します。
//   新しい録音 → ダウンロード → 中身（SHA-256・大きさ）を確かめる → 保存できたとエンジンに知らせる
//   通話の一覧（架電ログ）も、終わって結果が入ったものから順に、月ごとの CSV に足していく
// 保存できた録音は、エンジンからは「保存後の日数」（初期7日）で消します（Railway の容量を空ける）。
import crypto from 'node:crypto';
import { bad, notFound, HttpError } from '../http.js';
import { newToken, newCode, jstParts, jstDate, jstDayStart, fmtPhone, clampStr } from '../util.js';
import { audit } from './audit.js';

const ACTIVE = ['sent', 'dialing', 'offhook', 'ringing'];
const STATE_LABEL = { sent: '発信の指示', dialing: '発信中', ringing: '着信中', offhook: '通話中', ended: '終了', failed: '失敗', canceled: '取り消し' };
const END_REASON = { normal: '通常', no_answer: '応答なし', fast_fail: 'すぐ切れた', lost: '終わりの知らせなし', unknown: '不明（履歴なし）', device_timeout: '端末の返事なし', device_unreachable: '端末に届かず', device_error: '端末で失敗', not_started: '発信が始まらず', missed: '不在着信' };
const SETTLE_MIN = 30; // 結果の入力を待つ時間（分）。これを過ぎたら、結果が無くても保存・記録する
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const pad = (n) => String(n).padStart(2, '0');

/** Windows のファイル名に使えない文字を除き、長さを切る */
export function safeName(s, n = 40) {
  const t = String(s ?? '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
  return t.length > n ? t.slice(0, n).replace(/[. ]+$/, '') : t;
}
function extOf(r) {
  const e = String(r.file_name || '').split('.').pop().toLowerCase();
  if (/^(m4a|mp4|aac|mp3|3gp|amr|wav|ogg|opus)$/.test(e)) return e;
  return ({ 'audio/mpeg': 'mp3', 'audio/aac': 'aac', 'audio/3gpp': '3gp', 'audio/amr': 'amr', 'audio/wav': 'wav', 'audio/ogg': 'ogg', 'audio/opus': 'opus' })[r.mime] || 'm4a';
}
function talkLabel(sec) {
  if (sec === null || sec === undefined) return '';
  const s = Math.max(0, Math.round(sec));
  return s >= 60 ? `会話${Math.floor(s / 60)}分${s % 60}秒` : `会話${s}秒`;
}

/** 保存先の中の場所：YYYY-MM/YYYY-MM-DD/PIN_名前/日付_時刻_会社名_番号_結果_会話.m4a */
export function archiveName(r) {
  const at = new Date(r.requested_at || r.recorded_at || r.created_at || Date.now());
  const p = jstParts(at);
  const ym = `${p.y}-${pad(p.m)}`;
  const ymd = `${ym}-${pad(p.d)}`;
  const t = new Date(at.getTime() + 9 * 3600000);
  const hms = `${pad(t.getUTCHours())}${pad(t.getUTCMinutes())}${pad(t.getUTCSeconds())}`;
  const who = safeName([r.agent_pin, r.agent_name].filter(Boolean).join('_'), 30) || '担当なし';
  const num = r.direction === 'in' ? r.from_number : r.to_number;
  const parts = [`${ymd.replace(/-/g, '')}_${hms}`, safeName(r.lead?.co, 30), safeName(num ? fmtPhone(num) : '', 16), r.direction === 'in' ? '着信' : '', safeName(r.disposition_label, 16), talkLabel(r.talk_sec)]
    .filter((x) => x);
  return { dir: `${ym}/${ymd}/${who}`, file: `${parts.join('_')}.${extOf(r)}` };
}

export class Archive {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; }

  // ───── 管理画面 ─────
  /** パソコンをつなぐコード（15分だけ・1回だけ） */
  async issueCode(by) {
    const code = newCode(8);
    await this.db.query('insert into archive_codes (code_hash, created_by, expires_at) values ($1, $2, $3)', [hash(code), by, new Date(Date.now() + 15 * 60000)]);
    return { code, expiresInMin: 15 };
  }

  async status() {
    const pcs = await this.db.many('select id, name, created_at, last_seen_at, status from archivers where not revoked order by id');
    const p = await this.db.one('select count(*)::int as n, coalesce(sum(size), 0)::bigint as bytes, min(created_at) as oldest from recordings where archived_at is null and deleted_at is null and storage_key is not null');
    const t = await this.db.one('select count(*)::int as n from recordings where archived_at >= $1', [jstDayStart(jstDate())]);
    const u = this.ctx.storage.usage();
    return {
      pcs: pcs.map((x) => ({ id: Number(x.id), name: x.name, createdAt: x.created_at, lastSeenAt: x.last_seen_at, status: x.status || {} })),
      pending: { count: p.n, bytes: Number(p.bytes), oldestAt: p.oldest },
      archivedToday: t.n,
      engineStorage: { bytes: u.bytes, files: u.files },
    };
  }

  async revoke(id) {
    const r = await this.db.one('update archivers set revoked = true where id = $1 and not revoked returning id, name', [Number(id)]);
    if (!r) throw notFound('つないでいるパソコンが見つかりません');
    return r;
  }

  // ───── パソコン ─────
  async link(code, name) {
    const h = hash(String(code || '').trim().toUpperCase());
    const row = await this.db.one('select * from archive_codes where code_hash = $1', [h]);
    if (!row || row.used_at || new Date(row.expires_at) < new Date()) {
      if (row) await this.db.query('update archive_codes set attempts = attempts + 1 where code_hash = $1', [h]);
      throw new HttpError(400, 'bad_code', 'コードが正しくないか、期限（15分）が切れています。管理画面で、もう一度コードを出してください');
    }
    await this.db.query('update archive_codes set used_at = now() where code_hash = $1', [h]);
    const token = `pc_${newToken(32)}`;
    const nm = clampStr(String(name || 'パソコン').trim(), 40) || 'パソコン';
    const r = await this.db.one('insert into archivers (name, token_hash, created_by) values ($1, $2, $3) returning id', [nm, hash(token), row.created_by]);
    return { token, id: Number(r.id), name: nm };
  }

  async auth(token) {
    const t = String(token || '');
    if (!t.startsWith('pc_')) return null;
    return this.db.one('select * from archivers where token_hash = $1 and not revoked', [hash(t)]);
  }

  async heartbeat(pc, b = {}, ip = null) {
    const st = {
      folder: clampStr(String(b.folder || ''), 260),
      folderOk: b.folderOk === undefined ? null : !!b.folderOk,
      freeBytes: Number.isFinite(Number(b.freeBytes)) ? Number(b.freeBytes) : null,
      totalBytes: Number.isFinite(Number(b.totalBytes)) ? Number(b.totalBytes) : null,
      version: clampStr(String(b.version || ''), 20),
      lastError: clampStr(String(b.lastError || ''), 200),
      saved: Number.isFinite(Number(b.saved)) ? Number(b.saved) : null,
      at: new Date().toISOString(),
    };
    await this.db.query('update archivers set last_seen_at = now(), last_ip = $2, status = $3 where id = $1', [pc.id, ip, JSON.stringify(st)]);
    return { ok: true, folder: (await this.ctx.settings.get('archive')).folder };
  }

  /** まだパソコンに保存していない録音（結果が入ったもの・入らないまま30分たったもの） */
  async pending(limit = 20) {
    const rows = await this.db.many(
      `select r.id, r.uid, r.size, r.sha256, r.mime, r.file_name, r.recorded_at, r.created_at,
              c.uid as call_uid, c.direction, c.to_number, c.from_number, c.lead, c.project, c.disposition_label, c.talk_sec, c.ring_sec, c.requested_at,
              a.name as agent_name, a.pin as agent_pin
         from recordings r left join calls c on c.id = r.call_id left join agents a on a.id = r.agent_id
        where r.archived_at is null and r.deleted_at is null and r.storage_key is not null
          and ((r.call_id is not null and (c.disposed_at is not null or coalesce(c.ended_at, c.requested_at) < now() - interval '${SETTLE_MIN} minutes'))
               or (r.call_id is null and r.created_at < now() - interval '${SETTLE_MIN} minutes'))
        order by r.id asc limit $1`, [Math.min(100, Math.max(1, Number(limit) || 20))]);
    return rows.map((r) => {
      const { dir, file } = archiveName(r);
      return {
        uid: r.uid, size: Number(r.size), sha256: r.sha256 || null, dir, file,
        call: { uid: r.call_uid || null, at: r.requested_at || r.recorded_at || r.created_at, agentName: r.agent_name || '', pin: r.agent_pin || '', direction: r.direction || '',
          number: (r.direction === 'in' ? r.from_number : r.to_number) ? fmtPhone(r.direction === 'in' ? r.from_number : r.to_number) : '', co: r.lead?.co || '', pe: r.lead?.pe || '',
          project: r.project || '', result: r.disposition_label || '', talkSec: r.talk_sec, ringSec: r.ring_sec },
      };
    });
  }

  async open(uid) {
    const r = await this.db.one('select * from recordings where uid = $1', [String(uid || '')]);
    if (!r || r.deleted_at || !this.ctx.storage.exists(r.storage_key)) throw notFound('録音のファイルがありません');
    return { file: this.ctx.storage.pathOf(r.storage_key), mime: r.mime || 'audio/mp4' };
  }

  /** パソコンが保存できた（中身を確かめてから呼ぶ） */
  async done(pc, uid, b = {}) {
    const r = await this.db.one('select id, size, sha256, archived_at from recordings where uid = $1', [String(uid || '')]);
    if (!r) throw notFound('録音が見つかりません');
    if (Number(b.size) !== Number(r.size)) throw bad('size_mismatch', '保存したファイルの大きさが違います（もう一度保存します）');
    if (r.sha256 && String(b.sha256 || '').toLowerCase() !== r.sha256) throw bad('sha_mismatch', '保存したファイルの中身が違います（もう一度保存します）');
    await this.db.query('update recordings set archived_at = coalesce(archived_at, now()), archive_path = $2, archiver_id = $3 where id = $1',
      [r.id, clampStr(String(b.path || ''), 400), pc.id]);
    return { ok: true };
  }

  /** 通話の一覧（架電ログ）：id の順に、終わって落ち着いた通話だけ。まだ動いている通話の手前で止める（取りこぼさない） */
  async calls(after = 0, limit = 300) {
    const lim = Math.min(1000, Math.max(1, Number(limit) || 300));
    const rows = await this.db.many(
      `select c.*, a.name as agent_name, a.pin as agent_pin from calls c left join agents a on a.id = c.agent_id
        where c.id > $1 order by c.id asc limit $2`, [Math.max(0, Number(after) || 0), lim]);
    const out = [];
    let next = Math.max(0, Number(after) || 0);
    const now = Date.now();
    for (const c of rows) {
      const final = !ACTIVE.includes(c.state);
      const base = new Date(c.ended_at || c.requested_at).getTime();
      if (!final || (!c.disposed_at && now - base < SETTLE_MIN * 60000)) break;
      const num = c.direction === 'in' ? c.from_number : c.to_number;
      out.push({
        id: c.uid, at: c.requested_at, direction: c.direction, agentName: c.agent_name || '', pin: c.agent_pin || '', number: num ? fmtPhone(num) : '',
        co: c.lead?.co || '', pe: c.lead?.pe || '', project: c.project || '', pref: c.pref || '', state: c.state,
        answered: c.answered, ringSec: c.ring_sec, talkSec: c.talk_sec, endReason: c.end_reason || '', endLabel: END_REASON[c.end_reason] || c.end_reason || '', stateLabel: STATE_LABEL[c.state] || c.state,
        result: c.disposition_label || '', memo: c.memo || '', recording: !!c.recording_id, seq: Number(c.id),
      });
      next = Number(c.id);
    }
    return { calls: out, next, more: out.length === rows.length && rows.length === lim };
  }
}

export async function auditArchive(ctx, actor, action, detail, ip) {
  await audit(ctx.db, { actor, action, detail, ip });
}

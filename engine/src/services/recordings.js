// 通話の録音：端末（Galaxy の自動録音のファイル）から届いたものを保存し、通話につなぐ。再生・ドライブへの転送・AI の分析
import { bad, notFound, forbidden } from '../http.js';
import { newUid, clampStr, jstParts } from '../util.js';
import { audit } from './audit.js';

const AUDIO_MIME = /^(audio\/(mp4|m4a|x-m4a|aac|mpeg|3gpp|amr|wav|x-wav|ogg|opus|webm)|video\/3gpp|application\/octet-stream)$/i;
const EXT = { 'audio/mp4': 'm4a', 'audio/m4a': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/mpeg': 'mp3', 'audio/3gpp': '3gp', 'video/3gpp': '3gp', 'audio/amr': 'amr', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/ogg': 'ogg', 'audio/opus': 'opus', 'audio/webm': 'webm' };

export class Recordings {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; this.storage = ctx.storage; }

  /** 端末からの録音（本文がそのままファイル） */
  async upload(device, req, q) {
    const fileName = clampStr(String(q.fileName || '').replace(/[\\/]/g, '_'), 200) || 'recording.m4a';
    let mime = String(req.headers['content-type'] || q.mime || 'audio/mp4').split(';')[0].trim().toLowerCase();
    if (!AUDIO_MIME.test(mime)) throw bad('bad_type', '音声のファイルではありません');
    if (mime === 'application/octet-stream') mime = guessMime(fileName);
    const declared = Number(req.headers['content-length'] || q.size || 0);
    const max = this.ctx.cfg.maxUploadBytes;
    if (declared > max) throw bad('too_large', 'ファイルが大きすぎます');
    // 同じファイルの送り直し（通信が切れたあとなど）は、2つ目を作らない
    if (declared > 0) {
      const dup = await this.db.one('select * from recordings where device_id = $1 and file_name = $2 and size = $3 and deleted_at is null', [device.id, fileName, declared]);
      if (dup) { req.resume(); return { id: dup.uid, duplicate: true, callId: await this.callUidOf(dup.call_id) }; }
    }
    const recordedAt = Number(q.recordedAt) > 0 ? new Date(Number(q.recordedAt)) : (Number(q.lastModified) > 0 ? new Date(Number(q.lastModified)) : new Date());
    const p = jstParts(recordedAt);
    const uid = newUid('R');
    const ext = EXT[mime] || (fileName.split('.').pop() || 'm4a').toLowerCase().slice(0, 5);
    const key = `rec/${p.y}/${String(p.m).padStart(2, '0')}/${String(p.d).padStart(2, '0')}/${uid}.${ext}`;
    const { size, sha256 } = await this.storage.putStream(key, req, max);
    if (size === 0) { this.storage.remove(key); throw bad('empty', '空のファイルです'); }

    let call = null;
    if (q.callId) {
      call = await this.db.one('select * from calls where uid = $1 and device_id = $2', [String(q.callId), device.id]);
    }
    if (!call) call = await this.guessCall(device.id, recordedAt);
    let rec;
    try {
      rec = await this.db.one(
        `insert into recordings (uid, call_id, agent_id, device_id, file_name, size, mime, sha256, storage_key, recorded_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning *`,
        [uid, call?.id || null, call?.agent_id || device.agent_id || null, device.id, fileName, size, mime, sha256, key, recordedAt],
      );
    } catch (e) {
      // 同時に2回届いたとき（一意の制約）：あとから来た方を消す
      this.storage.remove(key);
      const dup = await this.db.one('select * from recordings where device_id = $1 and file_name = $2 and size = $3 and deleted_at is null', [device.id, fileName, size]);
      if (dup) return { id: dup.uid, duplicate: true, callId: await this.callUidOf(dup.call_id) };
      throw e;
    }
    if (call) await this.attach(call, rec);
    await this.afterSaved(rec, call);
    return { id: rec.uid, callId: call?.uid || null, size };
  }

  async callUidOf(id) {
    if (!id) return null;
    const r = await this.db.one('select uid from calls where id = $1', [id]);
    return r?.uid || null;
  }

  /** 録音の時刻から、同じ端末の通話を探す（録音は、通話の始まりの時刻で名前が付く） */
  async guessCall(deviceId, at) {
    return this.db.one(
      `select * from calls where device_id = $1 and recording_id is null
          and coalesce(dial_at, requested_at) between $2::timestamptz - interval '3 minutes' and $2::timestamptz + interval '30 seconds'
        order by abs(extract(epoch from (coalesce(dial_at, requested_at) - $2::timestamptz))) asc limit 1`,
      [deviceId, at],
    );
  }

  async attach(call, rec) {
    await this.db.query('update calls set recording_id = $2 where id = $1 and recording_id is null', [call.id, rec.id]);
    await this.db.query('update recordings set call_id = $2, agent_id = coalesce(agent_id, $3) where id = $1', [rec.id, call.id, call.agent_id]);
    this.ctx.live?.callChanged(call.id);
  }

  /** 通話が終わったときに、先に届いていた録音があればつなぐ */
  async linkPending(call) {
    if (call.recording_id || !call.device_id) return;
    const at = call.dial_at || call.requested_at;
    const rec = await this.db.one(
      `select * from recordings where device_id = $1 and call_id is null and deleted_at is null
          and recorded_at between $2::timestamptz - interval '30 seconds' and $2::timestamptz + interval '3 minutes'
        order by abs(extract(epoch from (recorded_at - $2::timestamptz))) asc limit 1`, [call.device_id, at]);
    if (rec) await this.attach(call, rec);
  }

  async afterSaved(rec, call) {
    const s = await this.ctx.settings.all();
    if (s.gas.enabled && s.gas.relayRecordings) await this.ctx.jobs.enqueue('gas_recording', rec.uid, { recordingId: rec.id });
    if (s.ai.enabled && s.ai.apiKey && (!call || (call.talk_sec ?? 0) >= (s.ai.minTalkSec || 0) || call.talk_sec === null)) {
      await this.ctx.jobs.enqueue('ai_recording', rec.uid, { recordingId: rec.id });
    }
  }

  async get(uid) {
    const r = await this.db.one('select * from recordings where uid = $1', [String(uid || '')]);
    if (!r) throw notFound('録音が見つかりません');
    return r;
  }

  /** 再生（管理画面）。だれが聞いたかを残す */
  async open(uid, user, ip) {
    const r = await this.get(uid);
    if (r.deleted_at) throw notFound(r.archived_at ? `この録音はパソコンに保存済みのため、エンジンからは消しました（保存先：${r.archive_path || 'パソコン'}）` : 'この録音は保存期間を過ぎたため、エンジンからは消えています（ドライブに送った分は、ドライブにあります）');
    if (!this.storage.exists(r.storage_key)) throw notFound('録音のファイルが見つかりません');
    await audit(this.db, { actor: `user:${user.id}`, action: 'recording.play', target: `recording:${r.uid}`, ip });
    return { file: this.storage.pathOf(r.storage_key), mime: r.mime, name: r.file_name };
  }

  /** アポインター本人が、自分の通話の録音を聞く */
  async openForAgent(uid, agent) {
    const r = await this.get(uid);
    if (r.agent_id !== agent.id) throw forbidden('ほかの人の録音です');
    if (r.deleted_at || !this.storage.exists(r.storage_key)) throw notFound('録音のファイルがありません');
    return { file: this.storage.pathOf(r.storage_key), mime: r.mime, name: r.file_name };
  }

  async retention() {
    const days = (await this.ctx.settings.get('recordings')).retentionDays || 45;
    const old = await this.db.many(`select id, storage_key from recordings where deleted_at is null and created_at < now() - ($1 || ' days')::interval limit 500`, [String(days)]);
    // パソコン（外付け HDD）に保存できたものは、保存後の日数（初期7日）で消す
    const keep = (await this.ctx.settings.get('archive'))?.keepDaysAfter ?? 7;
    const saved = await this.db.many(`select id, storage_key from recordings where deleted_at is null and archived_at is not null and archived_at < now() - ($1 || ' days')::interval limit 500`, [String(keep)]);
    for (const r of [...old, ...saved]) {
      this.storage.remove(r.storage_key);
      await this.db.query('update recordings set deleted_at = now() where id = $1', [r.id]);
    }
    return old.length + saved.length;
  }
}

function guessMime(name) {
  const e = String(name).split('.').pop().toLowerCase();
  return ({ m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', mp3: 'audio/mpeg', '3gp': 'audio/3gpp', amr: 'audio/amr', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/opus' })[e] || 'audio/mp4';
}

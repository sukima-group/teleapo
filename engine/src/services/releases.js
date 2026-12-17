// 発信アプリ（APK）の配布：GitHub Actions が作った APK をここに置き、端末はここから新しい版を入れる
import crypto from 'node:crypto';
import forge from 'node-forge';
import { bad, notFound } from '../http.js';
import { clampStr } from '../util.js';

/**
 * 発信アプリの署名の鍵（PKCS#12）を作る。GitHub の Secrets に入れてもらうためだけに作り、エンジンには残さない。
 * （リポジトリが公開なので、鍵をリポジトリに置くと、だれでも「同じアプリの更新」を作れてしまう。それを防ぐ）
 */
export function generateSigningKey({ bits = 3072, years = 30 } = {}) {
  const keys = forge.pki.rsa.generateKeyPair({ bits, e: 0x10001 });
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '01' + crypto.randomBytes(15).toString('hex');
  cert.validity.notBefore = new Date(Date.now() - 86400000);
  cert.validity.notAfter = new Date(Date.now() + years * 365 * 86400000);
  const attrs = [{ name: 'commonName', value: 'Kawashima SIM Dialer' }, { name: 'organizationName', value: 'Sukima Group' }, { name: 'countryName', value: 'JP' }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const password = Array.from(crypto.randomBytes(24), (b) => abc[b % abc.length]).join('');
  const asn1 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], password, { algorithm: '3des', friendlyName: 'kmdialer', generateLocalKeyId: true });
  const der = Buffer.from(forge.asn1.toDer(asn1).getBytes(), 'binary');
  const certDer = Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes(), 'binary');
  const sha256 = crypto.createHash('sha256').update(certDer).digest('hex').toUpperCase().match(/.{2}/g).join(':');
  return { keystoreB64: der.toString('base64'), password, alias: 'kmdialer', sha256, validUntil: cert.validity.notAfter.toISOString() };
}

export class Releases {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; this.storage = ctx.storage; }

  async upload(stream, { versionCode, versionName, notes, source }) {
    const vc = Number(versionCode);
    if (!Number.isInteger(vc) || vc < 1) throw bad('bad_version', 'versionCode が正しくありません');
    const vn = clampStr(String(versionName || `1.0.${vc}`), 30);
    const key = `app/kmdialer-${vc}-${Date.now()}.apk`;
    const { size, sha256 } = await this.storage.putStream(key, stream, 150 * 1024 * 1024);
    if (size < 1024) { this.storage.remove(key); throw bad('too_small', 'APK ではないようです（小さすぎます）'); }
    const head = this.storage.read(key).subarray(0, 4);
    if (!(head[0] === 0x50 && head[1] === 0x4b)) { this.storage.remove(key); throw bad('not_apk', 'APK（zip）ではありません'); }
    const r = await this.db.one(
      'insert into app_releases (version_code, version_name, size, sha256, storage_key, notes, source) values ($1, $2, $3, $4, $5, $6, $7) returning *',
      [vc, vn, size, sha256, key, notes ? clampStr(notes, 500) : null, clampStr(source || 'upload', 30)],
    );
    // つながっている端末へ、新しい版があることを知らせる
    for (const d of await this.db.many('select id from devices where not revoked')) await this.ctx.devices.pushConfig(d.id).catch(() => {});
    return this.pub(r);
  }
  async latest() {
    return this.db.one('select * from app_releases order by version_code desc, id desc limit 1');
  }
  async latestInfo() {
    const r = await this.latest();
    return r ? this.pub(r) : null;
  }
  async list() { return (await this.db.many('select * from app_releases order by id desc limit 30')).map((r) => this.pub(r)); }
  async file() {
    const r = await this.latest();
    if (!r || !this.storage.exists(r.storage_key)) throw notFound('まだ発信アプリ（APK）が置かれていません');
    return { file: this.storage.pathOf(r.storage_key), name: `kawashima-sim-dialer-${r.version_name}.apk`, row: r };
  }
  pub(r) {
    const base = this.ctx.cfg.publicUrl || '';
    return { versionCode: r.version_code, versionName: r.version_name, size: Number(r.size), sha256: r.sha256, notes: r.notes, createdAt: r.created_at, url: `${base}/app/latest.apk` };
  }
}

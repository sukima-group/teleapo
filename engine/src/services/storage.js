// ファイルの置き場（Railway の Volume を DATA_DIR に付けると、再デプロイしても消えない）
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { HttpError } from '../http.js';

export class Storage {
  constructor(root) {
    this.root = path.resolve(path.join(root, 'files'));
    try { fs.mkdirSync(this.root, { recursive: true }); this.error = null; } catch (e) { this.error = e; }
  }
  pathOf(key) {
    const p = path.resolve(this.root, String(key));
    if (!p.startsWith(this.root + path.sep)) throw new Error('bad key');
    return p;
  }
  /** 書きこめるか（Railway の Volume は root で付くため、RAILWAY_RUN_UID=0 が要ることがある） */
  writable() {
    try {
      const t = path.join(this.root, `.w-${process.pid}-${Date.now()}`);
      fs.writeFileSync(t, 'x');
      fs.rmSync(t, { force: true });
      return true;
    } catch { return false; }
  }
  /** 受け取りながら保存する（大きすぎたら途中でやめる）。保存したら {size, sha256} */
  async putStream(key, stream, maxBytes) {
    const dest = this.pathOf(key);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = dest + '.part-' + crypto.randomBytes(4).toString('hex');
    const hash = crypto.createHash('sha256');
    let size = 0;
    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(tmp);
      let failed = false;
      const fail = (e) => { if (failed) return; failed = true; out.destroy(); fs.rm(tmp, { force: true }, () => {}); reject(e); };
      stream.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) { stream.pause(); fail(new HttpError(413, 'too_large', 'ファイルが大きすぎます')); return; }
        hash.update(c);
        if (!out.write(c)) { stream.pause(); out.once('drain', () => stream.resume()); }
      });
      stream.on('end', () => { if (!failed) out.end(); });
      stream.on('error', fail);
      out.on('finish', () => { if (!failed) resolve(); });
      out.on('error', fail);
    });
    fs.renameSync(tmp, dest);
    return { size, sha256: hash.digest('hex') };
  }
  putBuffer(key, buf) {
    const dest = this.pathOf(key);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buf);
    return { size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex') };
  }
  exists(key) { try { return fs.statSync(this.pathOf(key)).isFile(); } catch { return false; } }
  remove(key) { try { fs.rmSync(this.pathOf(key), { force: true }); } catch { /* 何もしない */ } }
  read(key) { return fs.readFileSync(this.pathOf(key)); }
  usage() {
    let bytes = 0, files = 0;
    const walk = (d) => {
      let list = [];
      try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of list) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else { try { bytes += fs.statSync(p).size; files++; } catch { /* 何もしない */ } }
      }
    };
    walk(this.root);
    return { bytes, files };
  }
}

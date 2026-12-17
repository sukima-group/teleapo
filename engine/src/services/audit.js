// 監査ログ：だれが・いつ・何をしたか（設定の変更・録音の再生・端末の解除など）
export async function audit(db, { actor, action, target, detail, ip }) {
  try {
    await db.query('insert into audit (actor, action, target, detail, ip) values ($1, $2, $3, $4, $5)',
      [actor || null, action, target || null, JSON.stringify(detail || {}), ip || null]);
  } catch (e) {
    // 監査ログが書けなくても、本来の操作は止めない
    console.error('[audit] failed', e.message);
  }
}

export async function listAudit(db, { limit = 200, before } = {}) {
  const lim = Math.min(1000, Math.max(1, Number(limit) || 200));
  if (before) return db.many('select * from audit where id < $1 order by id desc limit $2', [Number(before), lim]);
  return db.many('select * from audit order by id desc limit $1', [lim]);
}

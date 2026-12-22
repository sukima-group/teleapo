// 設定（データベースの settings 表）。はじめの値をここに書き、保存した値で上書きする。
export const DEFAULTS = {
  org: {
    name: 'スキマグループ合同会社',
    systemName: '川嶋メソッド SIM発信エンジン',
  },
  // SIM 回線を守る発信のペース（キャリアの約款・迷惑電話あつかいを避けるための上限）
  pacing: {
    enabled: true,
    minGapSec: 5,          // 同じ SIM で、前の発信から次の発信までの最短の間
    maxPerHour: 90,        // 同じ SIM の1時間あたりの発信の上限
    maxPerDay: 450,        // 同じ SIM の1日あたりの発信の上限（日本時間）
    windowOn: true,
    windowStart: '08:30',  // 発信してよい時間（日本時間）
    windowEnd: '20:30',
    days: [1, 2, 3, 4, 5, 6], // 発信してよい曜日（0=日）
  },
  // v129：会社の休業（会社スケジュール）の時間は、発信しない。休業の時間は GAS（v129）から読む
  calendar: {
    enabled: true,         // 休業の時間は発信しない
    fromGas: true,         // 会社スケジュール（GAS の cal_lock）から読む（GAS の URL は「v126 のドライブ」の設定と同じ）
    refreshMin: 10,        // 読み直す間（分）
    blockHolidays: false,  // 祝日も発信しない（既定は止めない：祝日も開いている先があるため）
  },
  calendarCache: { v: '', from: '', to: '', days: {}, at: 0 },   // v129：最後に読めた休業の時間（再起動しても使う。画面からは変えない）
  call: {
    talkThresholdSec: 20,  // これ以上話した通話を「会話」と数える
    dialAckTimeoutSec: 12, // 端末が発信を始めたと知らせてくるまで待つ秒
    maxCallMin: 120,       // これより長い通話は、終わりの知らせが来なかったものとして閉じる
    shortFailSec: 3,       // 呼び出しがこれより短く、つながらなかった通話を「すぐ切れた（不通・話し中・拒否）」と見る
  },
  device: {
    recordingSync: true,   // 端末の通話録音（Galaxy の自動録音）を、エンジンへ自動で送る
    logExternal: false,    // このシステムを通さずにかけた通話（電話アプリから直接）も記録する
    returnToApp: true,     // 通話が終わったら、アプリの画面に戻す
    incomingPopup: true,   // 折り返しの着信で、相手の情報を出す
  },
  coach: {
    // 通話の文字起こしにこの言葉が出たら、SV の画面に知らせる（クレーム・こじれそうな通話を早く見つける）
    alertWords: ['責任者', '上司を出', '消費者センター', '警察', '訴え', '弁護士', 'クレーム', '迷惑', '二度と', 'かけてこない', 'どこで番号', '個人情報',
      'ふざけるな', '土下座', '殺す', 'いい加減にし'],   // v131: どなり声・おどしの言葉（SV が、ささやきで「切って大丈夫です」と伝えられるように）
  },
  archive: {
    folder: 'E:\\a_アポインター音声\\ｈ_架電ログ', // パソコン（外付け HDD）の保存先
    keepDaysAfter: 7,      // パソコンに保存できた録音を、エンジンに置いておく日数（過ぎたら消す）
  },
  recordings: {
    retentionDays: 45,     // エンジンに置いておく日数（過ぎたら消す。ドライブへ送った分はドライブに残る）
  },
  gas: {
    enabled: false,
    url: 'https://script.google.com/macros/s/AKfycbyjNZp3LLHkAl_2NcV7nLhehX3ymxu4x1EhpUdCiPysm84qd7hMY0NumVgi8keE6IKsdg/exec',
    relayRecordings: false, // 端末から届いた録音を、v126 のドライブの保存先（GAS）へも送る
  },
  ai: {
    enabled: false,
    provider: 'gemini',
    model: 'gemini-3.8-flash',
    apiKey: '',
    dailyLimit: 150,
    minTalkSec: 25,
    keepTranscript: false,
  },
  sms: {
    enabled: true,
    templates: [
      { id: 'thanks', name: 'お電話のお礼・資料のご案内', body: '{会社名} {担当者}様\n先ほどはお電話にてお時間をいただき、ありがとうございました。{自分}です。\nご案内の資料はこちらです：{URL}\nスキマグループ合同会社' },
      { id: 'confirm', name: '商談日時のご確認', body: '{会社名} {担当者}様\n{日時}のお打ち合わせのご確認です。どうぞよろしくお願いいたします。\nスキマグループ合同会社 {自分}' },
      { id: 'missed', name: 'お電話がつながらなかったとき', body: '{会社名} {担当者}様\nスキマグループ合同会社の{自分}です。先ほどお電話いたしました。改めてご連絡いたします。' },
    ],
    dailyLimitPerDevice: 60,
  },
  health: {
    dropAlertPct: 35,       // 普段（7日）より応答の割合がこれ以上下がったら知らせる
    fastFailAlertPct: 45,   // すぐ切れる通話の割合がこれを超えたら知らせる
    minCalls: 15,           // これより少ない日は判定しない
  },
  webhooks: { list: [] },   // [{ url, secret, events: ['call.ended', ...] }]
  pwa: {
    url: 'https://sukima-group.github.io/teleapo/',
  },
};

export class Settings {
  constructor(db) { this.db = db; this.cache = null; }
  async load() {
    const rows = await this.db.many('select key, value from settings');
    const saved = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    const out = {};
    for (const [k, v] of Object.entries(DEFAULTS)) {
      out[k] = (v && typeof v === 'object' && !Array.isArray(v)) ? { ...v, ...(saved[k] || {}) } : (saved[k] ?? v);
    }
    this.cache = out;
    return out;
  }
  async all() { return this.cache || this.load(); }
  async get(key) { const a = await this.all(); return a[key]; }
  async set(key, value, by) {
    if (!(key in DEFAULTS)) throw new Error('unknown setting ' + key);
    const cur = await this.get(key);
    const clean = (value && typeof value === 'object' && !Array.isArray(value))
      ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) : value;
    const next = (cur && typeof cur === 'object' && !Array.isArray(cur)) ? { ...cur, ...clean } : clean;
    await this.db.query(
      `insert into settings (key, value, updated_at, updated_by) values ($1, $2, now(), $3)
       on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by`,
      [key, JSON.stringify(next), by || null],
    );
    this.cache = null;
    return this.get(key);
  }
  /** 画面に出すときは、秘密の値を伏せる */
  static redact(all) {
    const o = JSON.parse(JSON.stringify(all));
    if (o.ai) { o.ai.apiKeySet = !!o.ai.apiKey; o.ai.apiKeyTail = o.ai.apiKey ? String(o.ai.apiKey).slice(-4) : ''; delete o.ai.apiKey; }
    if (o.webhooks?.list) o.webhooks.list = o.webhooks.list.map((w) => ({ ...w, secret: w.secret ? '••••' : '' }));
    delete o.calendarCache;   // v129：休業の時間の控えは /api/calendar で見る
    return o;
  }
}

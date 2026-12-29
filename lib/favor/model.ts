/**
 * 頼み事(#1826)。チャットで届いた1通か、口で言われた事を、少ない操作で秘書に渡す。
 * 画面とサーバーの両方で使う形と決まり。データベースを読む物は import しない
 */

/** 「頼まれた」とだけ残す時の種類。目の前で押しても、中身が見えない言葉にする */
export const MARKS = ["買う", "連絡する", "調べる・予約", "出す・運ぶ", "あとで思い出す"] as const;
export type Mark = (typeof MARKS)[number];

/** 1通の文の上限(字) */
export const FAVOR_TEXT_MAX = 4000;
/** 印だけを残した後、中身を聞くまでの間(分) */
export const MARK_WAIT_MIN = 10;
/** タスクにした物と、頼み事でなかった物を、画面に残す日数 */
export const FAVOR_KEEP_DAYS = 7;
/** タスクにした物を、たたまずに出しておく時間。間違いに気づいて戻す・日を変えるのは、すぐ後が多い */
export const FAVOR_FRESH_HOURS = 24;

/** 会話の中の頼み事(「今の会話から拾って」の合図)で読む、合図の前と後の秒 */
export const TALK_BEFORE_SEC = 5 * 60;
export const TALK_AFTER_SEC = 30;

/** やる時間帯。空は、決めていない */
export const PARTS = ["午前", "午後", "夜"] as const;

/** 頼み事か。yes = 頼み事、unsure = 分からない、no = ちがう */
export type IsAsk = "yes" | "unsure" | "no";

export interface FavorItem {
  id: number;
  at: string;
  text: string;
  photo: boolean;
  /** 画面の写し(チャットの画面を撮った物)。読み終えた後は、そこから書き写した文 */
  screen: boolean;
  /** 会話の文字起こしから書き写した文 */
  talk: boolean;
}

export interface Favor {
  id: number;
  state: "open" | "tasked";
  mark: string | null;
  isAsk: IsAsk;
  /** 何を */
  what: string;
  /** いつまで(日付で分かる時) */
  due: string | null;
  /** いつまで(ことば) */
  when: string;
  /** 確認する事 */
  lack: string[];
  /** 足りない事を相手に聞く文(案)。足りている時は空 */
  say: string;
  /** いつやるか(日・時間帯)と、その訳。タスクにした後の日は、タスクの予定日 */
  day: string | null;
  part: string;
  why: string;
  /** 手順 */
  steps: string[];
  /** 相手に聞いて、返事を待っている */
  asked: boolean;
  /** 人間がタスクから戻した物。そろっていても、自分からはタスクにしない */
  held: boolean;
  /** 秘書が整えず、文のまま残した訳。整えた物は null */
  plain: string | null;
  /** 元の文に、パスワードか番号らしき物がある。タスクに写す前に、画面で確かめる */
  secret: boolean;
  /** 似た、開いているタスク */
  like: { id: string; seq: number; title: string } | null;
  /** タスクにした時の、そのタスク。done は、もう終わったか片付けた物 */
  task: { id: string; seq: number; title: string; done: boolean } | null;
  /** この頼み事から作ったタスク(戻すと消える)。前からあるタスクに足しただけなら false */
  made: boolean;
  createdAt: string;
  updatedAt: string;
  items: FavorItem[];
}

export interface FavorBox {
  favors: Favor[];
  /** まだ整えていない物の数。0でなければ、画面は短い間で取り直す */
  waiting: number;
  spend: { usd: number; cap: number; near: boolean };
}

export interface FavorIntake {
  lastOk: string | null;
  lastRefused: { at: string; reason: string } | null;
}

/** 会話の中の頼み事を拾う形。初めは切ってある(声を使うので、家族の了解の後に人間が入れる) */
export interface TalkSetting {
  on: boolean;
  /** 録音の道具から、最後に会話の丸ごとが届いた時の様子。gapSec は、話し終わりから届くまでの秒。cue は、人間がボタンで終えたと見たか */
  last: { at: string; gapSec: number; cue: boolean } | null;
}

/** 日本時間の日付(YYYY-MM-DD) */
export const dayOf = (now: Date): string => now.toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });

/** 日付の言い方。今日・明日・この1週間の曜日・それより先は月日。exact は、いつも月日(後で読む所に使う) */
export function dayWord(day: string, today: string, exact = false): string {
  const t = Date.parse(`${day}T00:00:00Z`);
  const ahead = Math.round((t - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  const dow = "日月火水木金土"[new Date(t).getUTCDay()];
  if (!exact && ahead === 0) return "今日";
  if (!exact && ahead === 1) return "明日";
  if (!exact && ahead > 1 && ahead < 7) return `${dow}曜`;
  return `${Number(day.slice(5, 7))}/${Number(day.slice(8))}(${dow})`;
}
/** いつやるか。決めていなければ空 */
export const whenWord = (f: { day: string | null; part: string }, today: string): string => (f.day ? `${dayWord(f.day, today)}${f.part ? `の${f.part}` : ""}` : "");

/** 日を変える時の候補。今日・明日・その次に来る土日のどちらか */
export function dayChoices(today: string): string[] {
  const plus = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  let n = 2;
  while (![0, 6].includes(new Date(`${plus(n)}T00:00:00Z`).getUTCDay())) n++;
  return [plus(0), plus(1), plus(n)];
}

/** 相手に聞く文。秘書の案が無ければ、足りない事をそのまま聞く */
export const askLine = (f: Pick<Favor, "say" | "lack">): string => f.say || `${f.lack[0]}、教えてもらえる?`;

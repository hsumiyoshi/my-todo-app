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

/** 頼み事か。yes = 頼み事、unsure = 分からない、no = ちがう */
export type IsAsk = "yes" | "unsure" | "no";

export interface FavorItem {
  id: number;
  at: string;
  text: string;
  photo: boolean;
  /** 画面の写し(チャットの画面を撮った物)。読み終えた後は、そこから書き写した文 */
  screen: boolean;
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
  /** 相手に返す一言(案) */
  say: string;
  /** 秘書が整えず、文のまま残した訳。整えた物は null */
  plain: string | null;
  /** 元の文に、パスワードか番号らしき物がある。タスクに写す前に、画面で確かめる */
  secret: boolean;
  /** 似た、開いているタスク */
  like: { id: string; seq: number; title: string } | null;
  /** タスクにした時の、そのタスク */
  task: { id: string; seq: number; title: string } | null;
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

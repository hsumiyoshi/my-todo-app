/**
 * 記録庫(#406)の型と決まり。画面からも読むので、データベースに触らない
 */
import type { VoiceWeek } from "../voice/model";

/** location: 位置 / payment: 決済 / app: アプリ利用 / health: 健康(1日1件) / web: 閲覧 / mood: 気分(1日1件。#497) */
export const KINDS = ["location", "payment", "app", "health", "web", "mood"] as const;
export type LifelogKind = (typeof KINDS)[number];

export const KIND_LABELS: Record<LifelogKind, string> = {
  location: "位置",
  payment: "決済",
  app: "アプリ",
  health: "健康",
  web: "閲覧",
  mood: "気分",
};

export interface LocationData {
  lat: number;
  lon: number;
  /** 到着・出発の時の場所名 */
  place?: string;
  /** arrive: 到着 / leave: 出発 / hourly: 1時間ごと。Overland の点には付かない */
  event?: "arrive" | "leave" | "hourly";
  /** 水平の誤差(m)。Overland が送る */
  accuracy?: number;
  /** 速さ(m/s)。Overland が送る */
  speed?: number;
  /** 動き(walking・driving など)。Overland が送る */
  motion?: string[];
}

export interface PaymentData {
  /** 店名。空で届いた決済は持たない(#439: ウォレットの取引の作動で、店名が空のまま届くことがある) */
  merchant?: string;
  /** 円 */
  amount?: number;
  /** カードの名前(番号は入れない。長い数字は伏せる) */
  card?: string;
}

export interface AppData {
  app: string;
  action: "open" | "close";
}

/** 健康の値の名前(送り手が送る名前) */
export const HEALTH_FIELDS = ["steps", "distance_km", "floors"] as const;
export type HealthField = (typeof HEALTH_FIELDS)[number];
export const HEALTH_FIELD_LABELS: Record<HealthField, string> = { steps: "歩数", distance_km: "距離", floors: "階数" };

export interface HealthData {
  steps?: number;
  /** km */
  distanceKm?: number;
  floors?: number;
  /** 送られたが数として読めなかった値と、送られた文字(40字まで)。人間が画面で送り手の形を確かめる(#445) */
  unread?: { field: HealthField; raw: string }[];
}

export interface WebData {
  url: string;
  title?: string;
  /** この端末での閲覧か(false は同期で届いた別の端末の閲覧。拡張が分かる時だけ) */
  local?: boolean;
}

/** 気分(#497)。1日1回、5段階を1つ押す。押さなかった日は比べる対象から外す */
export interface MoodData {
  /** 1(とても悪い)〜5(とても良い) */
  score: number;
}
export const MOOD_SCORES = [1, 2, 3, 4, 5] as const;
export const MOOD_LABELS: Record<number, string> = { 1: "とても悪い", 2: "悪い", 3: "ふつう", 4: "良い", 5: "とても良い" };
export const MOOD_FACES: Record<number, string> = { 1: "😣", 2: "🙁", 3: "😐", 4: "🙂", 5: "😄" };

/** 睡眠の目安(#497)。夜に最後に触った時刻から、朝に最初に触った時刻まで。時刻は日本時間の HH:MM */
export interface SleepEstimate {
  bed: string;
  wake: string;
  min: number;
}

/** その日の天気(#497)。Open-Meteo の日ごとの値 */
export interface WeatherDay {
  /** WMO の天気の番号 */
  code: number;
  label: string;
  /** 最高・最低気温(℃) */
  tmax: number | null;
  tmin: number | null;
  /** 降水量(mm) */
  precipMm: number | null;
}

/** WMO の天気の番号 → 日本語 */
export function weatherLabel(code: number): string {
  if (code === 0) return "快晴";
  if (code === 1) return "晴れ";
  if (code === 2) return "晴れ時々曇り";
  if (code === 3) return "曇り";
  if (code === 45 || code === 48) return "霧";
  if (code >= 51 && code <= 57) return "霧雨";
  if (code >= 61 && code <= 67) return "雨";
  if (code >= 71 && code <= 77) return "雪";
  if (code >= 80 && code <= 82) return "にわか雨";
  if (code === 85 || code === 86) return "にわか雪";
  if (code >= 95 && code <= 99) return "雷雨";
  return "不明";
}

export type LifelogData = LocationData | PaymentData | AppData | HealthData | WebData | MoodData;

export interface LifelogEvent {
  id: number;
  kind: LifelogKind;
  /** ISO の時刻(UTC)。health はその日の0時(日本時間) */
  at: string;
  /** 日本時間の YYYY-MM-DD */
  day: string;
  data: LifelogData;
}

// ---- 週の集計(#448) ----

/** 名札。位置の点が半径の中なら、この名札の場所にいたと数える。位置は人間の画面だけに出す */
export interface LifelogPlace {
  name: string;
  lat: number;
  lon: number;
  /** m */
  radiusM: number;
}

/** 集計の設定。名札・副業の印(閲覧のサイトとアプリ)・AIに週の集計の数を見せるか・天気を聞くか */
export interface WeeklySettings {
  places: LifelogPlace[];
  sideJob: { hosts: string[]; apps: string[] };
  aiRead: boolean;
  /** その日いた場所を約10kmに丸めて、天気のサービス(Open-Meteo)に聞く(#497) */
  weather: boolean;
  /** 聞き取りの数と「記録庫に渡す週の要点」を、AI の読む口にも渡す(#1203)。人間の画面には、いつも出す */
  voiceShare: boolean;
}

/** どの名札の範囲にも入らない点 */
export const OUTSIDE = "外";
/** 点が無く、どこにいたか分からない時間 */
export const UNKNOWN_PLACE = "不明";

/** 日付(YYYY-MM-DD)を n 日ずらす */
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** その日を含む週の月曜(YYYY-MM-DD)。週は月曜から日曜 */
export function weekStartOf(day: string): string {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  return addDays(day, -((dow + 6) % 7));
}

/** 週の集計の1日。時間は分 */
export interface WeekDay {
  day: string;
  /** 今日より後の日。数えない */
  future: boolean;
  /** 名札ごとの時間(名札・外・不明) */
  placeMin: Record<string, number>;
  sideJobMin: number;
  /** アプリ別の開いた回数 */
  appOpens: Record<string, number>;
  steps: number | null;
  distanceKm: number | null;
  floors: number | null;
  /** 睡眠の目安(#497)。この日の朝に起きた分。分からなければ null */
  sleep: SleepEstimate | null;
  /** 気分(#497)。押さなかった日は null。AIの読む口には出さない */
  mood: number | null;
  /** 天気(#497)。聞けなかった日は null */
  weather: WeatherDay | null;
  /**
   * 名札の外で長くいた所(15分以上)の、場所の種類ごとの分(#822)。例: { 駅: 20, 飲食: 40 }。
   * 種類はサーバーの中の地図で当てる。緯度経度・店の名前・住所は入れない。種類を当てる地図が無ければ空
   */
  stayKindMin: Record<string, number>;
}

/**
 * 週の集計(#448)。人間の画面と、AIの読む口(MCP の lifelog_week)が同じ物を返す。
 * 緯度経度・URL・題名・場所名・名札の位置・決済は入れない
 */
export interface WeekSummary {
  weekStart: string;
  weekEnd: string;
  /** 数え方(画面に1行で出す) */
  method: string;
  /** 場所の列の並び(名札・外・不明) */
  placeNames: string[];
  days: WeekDay[];
  total: {
    placeMin: Record<string, number>;
    sideJobMin: number;
    appOpens: Record<string, number>;
    steps: number;
    distanceKm: number;
    floors: number;
    /** 名札の外で長くいた所の、場所の種類ごとの分の合計(#822) */
    stayKindMin: Record<string, number>;
  };
  /** 場所の種類の数え方と、地図のデータの出典(#822)。種類を当てる地図が無ければ null */
  stayKindMethod: string | null;
  /** その週の聞き取りの数と、記録庫に渡す週の要点(#1203)。AI の読む口では、人間が止めていれば null */
  voice: VoiceWeek | null;
  /** 1日の平均。時間とアプリは今日までの日数、健康・睡眠・気分は値のある日数で割る(averageOver) */
  average: {
    placeMin: Record<string, number>;
    sideJobMin: number;
    appOpens: Record<string, number>;
    steps: number | null;
    distanceKm: number | null;
    floors: number | null;
    sleepMin: number | null;
    mood: number | null;
  };
  averageOver: { time: number; steps: number; distanceKm: number; floors: number; sleep: number; mood: number };
}

/** 1回に受ける件数の上限(Edge の拡張がまとめて送る) */
export const MAX_EVENTS = 1000;

/**
 * 決済の金額を残すか。家計の金額は my-todo の台帳(todo.db)に入れない決まりがある。
 * 記録庫は別のファイルで人間だけが見るので、人間が「金額も入れる」と選んだ(#406、2026-10-31)
 */
export const PAYMENT_AMOUNT = true;

/** 最後に受けた送り。送りの中身は残さず、時刻と数だけ置く */
export interface IntakeOk {
  at: string;
  added: number;
  duplicates: number;
  skipped: number;
  /** 捨てた点の理由(最初の物)。受け口の決まった文だけ */
  skipReason?: string;
}

/** 最後に断った送り。理由は受け口の決まった文だけで、送りの中身は入れない */
export interface IntakeRefused {
  at: string;
  status: number;
  reason: string;
}

/** 受け口の様子(#406)。送り手の設定に出し、届いているか・断られているかを記録を開かずに見分ける */
export interface IntakeStatus {
  lastOk: IntakeOk | null;
  lastRefused: IntakeRefused | null;
}

/**
 * 記録庫(#406)の型と決まり。画面からも読むので、データベースに触らない
 */

/** location: 位置 / payment: 決済 / app: アプリ利用 / health: 健康(1日1件) / web: 閲覧 */
export const KINDS = ["location", "payment", "app", "health", "web"] as const;
export type LifelogKind = (typeof KINDS)[number];

export const KIND_LABELS: Record<LifelogKind, string> = {
  location: "位置",
  payment: "決済",
  app: "アプリ",
  health: "健康",
  web: "閲覧",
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

export type LifelogData = LocationData | PaymentData | AppData | HealthData | WebData;

export interface LifelogEvent {
  id: number;
  kind: LifelogKind;
  /** ISO の時刻(UTC)。health はその日の0時(日本時間) */
  at: string;
  /** 日本時間の YYYY-MM-DD */
  day: string;
  data: LifelogData;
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

/**
 * 通知の出し方の決まり(#646)。
 * 利用者:「AIの回答のタイミングで、めちゃめちゃ通知が来る。正直、今は通知が機能していない」。
 * 調べると、通知のほとんどは AI の報告で、1件ごとに、時刻を見ずに、すぐ送っていた(直近30日で755件)。
 * 通知から開いたのは、1日およそ2回だった。次の3つで減らす。
 * - 夜(23時〜7時)は送らない。朝のリマインドに、件数だけをまとめる
 * - アプリで見た物は送らない(人間が画面を見ている間の出来事は、少し待って、見たかを確かめる)
 * - 報告と返信は、最初の1通はすぐ送り、続きは30分ごとに1通にまとめる
 * 質問は、昼はすぐ送る(答えが無いと、AI が止まる)。
 * ここには、台帳を読まない決まりだけを置く(lib/pushQueue.ts とテストから使う)
 */

/** 見直しの対象の通知。朝のリマインド・おすすめ・守りの知らせは、元から1日1通ほどなので、対象にしない */
export type PushKind = "question" | "report" | "reply";
export const PUSH_KINDS: PushKind[] = ["question", "report", "reply"];
export const PUSH_KIND_LABELS: Record<PushKind, string> = { question: "質問", report: "報告", reply: "返信" };

/** 夜の時間(この時刻から、朝の時刻の手前まで)。サーバーの時刻(日本時間)で見る */
export const QUIET_START_HOUR = 23;
export const QUIET_END_HOUR = 7;
/** 朝のリマインドが出なかった日に、夜の分を昼のまとめへ回す時刻 */
export const NIGHT_FALLBACK_HOUR = 9;
/** 報告と返信をまとめる間隔(分) */
export const BUNDLE_MIN = 30;
/** 人間が画面を見ている、とみなす長さ(秒)。画面は15秒ごとに読み直すので、その数回ぶん */
export const ACTIVE_WINDOW_SEC = 90;
/** 最後に画面で何かをしてから、この長さ(分)を過ぎたら、読み直しが続いていても「見ていない」とする(開いたまま席を離れた時) */
export const IDLE_MIN = 10;
/** 画面を見ている間の出来事を、見たかどうか確かめるまで待つ長さ(分) */
export const ACTIVE_RECHECK_MIN = 3;

/**
 * 今、人間が画面を見ているとみなせるか。
 * 読み直しが続いていて(直前 ACTIVE_WINDOW_SEC 秒)、最後に画面で何かをしてから IDLE_MIN 分以内
 */
export function isWatching(nowMs: number, pollMs: number | null, actMs: number | null): boolean {
  if (pollMs === null || actMs === null) return false;
  return nowMs - pollMs <= ACTIVE_WINDOW_SEC * 1000 && nowMs - actMs <= IDLE_MIN * 60_000;
}

/**
 * 出来事の後に、人間が画面で見たとみなせるか。
 * - 出来事の後に、画面で何かをした(移動・書き込み)
 * - または、出来事の後も読み直しが続き、その時点で、最後に何かをしてから IDLE_MIN 分以内だった
 */
export function sawAfter(createdMs: number, pollMs: number | null, actMs: number | null): boolean {
  if (actMs !== null && actMs > createdMs) return true;
  return pollMs !== null && actMs !== null && pollMs > createdMs && pollMs - actMs <= IDLE_MIN * 60_000;
}

export function isQuiet(hour: number): boolean {
  return hour >= QUIET_START_HOUR || hour < QUIET_END_HOUR;
}

/** 出来事が起きた時の扱い。send = すぐ送る。hold-* = 持っておく(理由つき) */
export type Decision = "send" | "hold-night" | "hold-active" | "hold-bundle";
export type Hold = "night" | "active" | "bundle";

export interface PolicyState {
  /** 今の時(0〜23。サーバーの時刻) */
  hour: number;
  nowMs: number;
  /** 今、人間が画面を見ているとみなせるか(isWatching) */
  watching: boolean;
  /** 報告・返信の通知を、最後に送った時刻(まだなら null) */
  lastBundleMs: number | null;
  /** 持っている報告・返信があるか(夜の分は数えない) */
  pendingBundle: boolean;
}

/**
 * 出来事が起きた時に、すぐ送るか、持っておくかを決める。上から順に見る。
 * 1. 夜は、どれも持つ(朝のまとめへ)
 * 2. 人間が画面を見ている最中は、どれも持つ(少し待って、見ていなければ送る)
 * 3. 質問は、すぐ送る
 * 4. 報告と返信は、直前30分に送っていなければ、すぐ送る。送っていれば、次のまとめまで持つ。
 *    先に持っている物がある時も持つ(後から来た物だけが先に届くと、順が入れ替わる)
 */
export function decide(kind: PushKind, s: PolicyState): Decision {
  if (isQuiet(s.hour)) return "hold-night";
  if (s.watching) return "hold-active";
  if (kind === "question") return "send";
  if (s.pendingBundle) return "hold-bundle";
  if (s.lastBundleMs !== null && s.nowMs - s.lastBundleMs < BUNDLE_MIN * 60_000) return "hold-bundle";
  return "send";
}

/** 持つ物を、次に確かめる時刻。夜の分は、朝のリマインドが拾う(ここでは今の時刻を入れる) */
export function dueAtFor(decision: Exclude<Decision, "send">, nowMs: number, lastBundleMs: number | null): number {
  if (decision === "hold-night") return nowMs;
  const nextBundle = lastBundleMs === null ? nowMs : lastBundleMs + BUNDLE_MIN * 60_000;
  if (decision === "hold-active") return nowMs + ACTIVE_RECHECK_MIN * 60_000;
  return Math.max(nowMs, nextBundle);
}

export interface PendingPush {
  id: number;
  kind: PushKind;
  hold: Hold;
  title: string;
  body: string;
  url: string;
  tag: string;
  dueMs: number;
  createdMs: number;
}

export interface FlushState {
  hour: number;
  nowMs: number;
  lastBundleMs: number | null;
  /** その時刻より後に、人間がアプリを開いたか(開いていれば、画面で見えたとみなす) */
  seenAfter: (createdMs: number) => boolean;
}

export interface FlushPlan {
  /** アプリで見たので、送らない */
  seen: PendingPush[];
  /** 1通ずつ送る(質問) */
  singles: PendingPush[];
  /** まとめて1通で送る(報告・返信。1件だけなら、元の通知のまま送る) */
  bundle: PendingPush[];
  /** まだ持っておく */
  keep: PendingPush[];
}

/**
 * 持っている通知を、今どうするかに振り分ける。
 * - アプリで見た物は、いつでも捨てる
 * - 夜の間は、何も送らない
 * - 夜の分(hold = night)は、朝のリマインドが拾うまで持つ。NIGHT_FALLBACK_HOUR を過ぎても残っていれば、昼の物として扱う
 * - 質問は、確かめる時刻が来たら、1通ずつ送る
 * - 報告と返信は、確かめる時刻が来た物を、まとめて1通で送る。前のまとめから BUNDLE_MIN たっていなければ、まだ持つ
 */
export function planFlush(items: PendingPush[], s: FlushState): FlushPlan {
  const plan: FlushPlan = { seen: [], singles: [], bundle: [], keep: [] };
  const quiet = isQuiet(s.hour);
  const tooSoon = s.lastBundleMs !== null && s.nowMs - s.lastBundleMs < BUNDLE_MIN * 60_000;
  for (const item of items) {
    if (s.seenAfter(item.createdMs)) plan.seen.push(item);
    else if (quiet) plan.keep.push(item);
    else if (item.hold === "night" && s.hour < NIGHT_FALLBACK_HOUR) plan.keep.push(item);
    else if (item.dueMs > s.nowMs) plan.keep.push(item);
    else if (item.kind === "question") plan.singles.push(item);
    else if (tooSoon) plan.keep.push(item);
    else plan.bundle.push(item);
  }
  return plan;
}

/** 持っている物のうち、次に確かめる時刻(無ければ null)。報告と返信は、まとめの間隔も待つ */
export function nextCheckMs(keep: PendingPush[], s: { hour: number; nowMs: number; lastBundleMs: number | null; startOfDayMs: number }): number | null {
  let best: number | null = null;
  // 夜の間の物と、夜の分は、朝の決まった時刻に確かめる(夜の分は、朝のリマインドが先に拾うのがふつう)
  const dayMs = 86_400_000;
  const morning = (hourOfDay: number) => {
    const today = s.startOfDayMs + hourOfDay * 3_600_000;
    return today > s.nowMs ? today : today + dayMs;
  };
  // その時刻の「時」(今日の0時から数える。サーバーの時刻の決まりを、ここに持ち込まない)
  const hourOf = (ms: number) => Math.floor(((((ms - s.startOfDayMs) % dayMs) + dayMs) % dayMs) / 3_600_000);
  for (const item of keep) {
    let at: number;
    if (item.hold === "night") at = morning(NIGHT_FALLBACK_HOUR);
    else {
      at = item.dueMs;
      if (item.kind !== "question" && s.lastBundleMs !== null) at = Math.max(at, s.lastBundleMs + BUNDLE_MIN * 60_000);
      // 夜に入ってから確かめる時刻が来る物は、朝まで送れない
      if (isQuiet(s.hour) || isQuiet(hourOf(at))) at = Math.max(at, morning(QUIET_END_HOUR));
    }
    if (best === null || at < best) best = at;
  }
  return best === null ? null : Math.max(best, s.nowMs + 1000);
}

export interface PushText {
  title: string;
  body: string;
  url: string;
  tag: string;
}

/** 種類ごとの件数を「質問1件・報告3件」のように言う(質問を先に) */
export function countsLabel(items: { kind: PushKind }[]): string {
  return PUSH_KINDS.map((k) => [k, items.filter((i) => i.kind === k).length] as const)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${PUSH_KIND_LABELS[k]}${n}件`)
    .join("・");
}

/** まとめの通知の tag。端末の中で、前のまとめを上書きする(通知の一覧に溜めない) */
export const BUNDLE_TAG = "ai-bundle";
/** まとめの通知に並べる行の数 */
export const BUNDLE_LINES = 3;

/**
 * まとめの通知の文面。1件だけなら、元の通知をそのまま送る。
 * 2件以上は、件数を題名に、それぞれの1行目(#番号 題名)を本文に並べる。開く先は、全部が同じならそこ、違えば AI の画面
 */
export function bundleText(items: PendingPush[]): PushText {
  if (items.length === 1) return { title: items[0].title, body: items[0].body, url: items[0].url, tag: items[0].tag };
  const lines = items.slice(0, BUNDLE_LINES).map((i) => i.body.split("\n")[0]);
  const rest = items.length - lines.length;
  const urls = new Set(items.map((i) => i.url));
  return {
    title: `AIから ${countsLabel(items)}`,
    body: lines.join("\n") + (rest > 0 ? `\nほか${rest}件` : ""),
    url: urls.size === 1 ? items[0].url : "/ai",
    tag: BUNDLE_TAG,
  };
}

/** 朝のリマインドに足す1行(夜の間の分)。無ければ null */
export function nightLine(items: { kind: PushKind }[]): string | null {
  return items.length === 0 ? null : `🌙 夜の間のAI: ${countsLabel(items)}`;
}

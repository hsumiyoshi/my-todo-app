/**
 * 通知の出し方の決まり(#646)。
 * 利用者:「AIの回答のタイミングで、めちゃめちゃ通知が来る。正直、今は通知が機能していない」。
 * 調べると、通知のほとんどは AI の報告で、1件ごとに、すぐ送っていた(直近30日で755件)。
 * 通知から開いたのは、1日およそ2回だった。次の2つで減らす。
 * - アプリで見た物は送らない(人間が画面を見ている間の出来事は、少し待って、見たかを確かめる)
 * - 報告と返信は、最初の1通はすぐ送り、続きは30分ごとに1通にまとめる
 * 質問は、すぐ送る(答えが無いと、AI が止まる)。
 * 夜も、昼と同じに送る。初めは、夜(23時〜7時)の分を朝のリマインドへ回す決まりも作った。
 * 利用者が外すと決めた(2026年11月12日:「夜の通知は止めなくて良い、夜間も作業進められるaiの特性が殺されてしまう」)。
 * 時刻で扱いを変える決まりを、ここへ足さない
 * ここには、台帳を読まない決まりだけを置く(lib/pushQueue.ts とテストから使う)
 */

/** 見直しの対象の通知。朝のリマインド・おすすめ・守りの知らせは、元から1日1通ほどなので、対象にしない */
export type PushKind = "question" | "report" | "reply";
export const PUSH_KINDS: PushKind[] = ["question", "report", "reply"];
export const PUSH_KIND_LABELS: Record<PushKind, string> = { question: "質問", report: "報告", reply: "返信" };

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

/** 出来事が起きた時の扱い。send = すぐ送る。hold-* = 持っておく(理由つき) */
export type Decision = "send" | "hold-active" | "hold-bundle";
export type Hold = "active" | "bundle";

export interface PolicyState {
  nowMs: number;
  /** 今、人間が画面を見ているとみなせるか(isWatching) */
  watching: boolean;
  /** 報告・返信の通知を、最後に送った時刻(まだなら null) */
  lastBundleMs: number | null;
  /** 持っている報告・返信があるか */
  pendingBundle: boolean;
}

/**
 * 出来事が起きた時に、すぐ送るか、持っておくかを決める。上から順に見る。時刻(昼か夜か)は見ない。
 * 1. 人間が画面を見ている最中は、どれも持つ(少し待って、見ていなければ送る)
 * 2. 質問は、すぐ送る
 * 3. 報告と返信は、直前30分に送っていなければ、すぐ送る。送っていれば、次のまとめまで持つ。
 *    先に持っている物がある時も持つ(後から来た物だけが先に届くと、順が入れ替わる)
 */
export function decide(kind: PushKind, s: PolicyState): Decision {
  if (s.watching) return "hold-active";
  if (kind === "question") return "send";
  if (s.pendingBundle) return "hold-bundle";
  if (s.lastBundleMs !== null && s.nowMs - s.lastBundleMs < BUNDLE_MIN * 60_000) return "hold-bundle";
  return "send";
}

/** 持つ物を、次に確かめる時刻 */
export function dueAtFor(decision: Exclude<Decision, "send">, nowMs: number, lastBundleMs: number | null): number {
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
 * 持っている通知を、今どうするかに振り分ける。時刻(昼か夜か)は見ない。
 * - アプリで見た物は、いつでも捨てる
 * - 質問は、確かめる時刻が来たら、1通ずつ送る
 * - 報告と返信は、確かめる時刻が来た物を、まとめて1通で送る。前のまとめから BUNDLE_MIN たっていなければ、まだ持つ
 */
export function planFlush(items: PendingPush[], s: FlushState): FlushPlan {
  const plan: FlushPlan = { seen: [], singles: [], bundle: [], keep: [] };
  const tooSoon = s.lastBundleMs !== null && s.nowMs - s.lastBundleMs < BUNDLE_MIN * 60_000;
  for (const item of items) {
    if (s.seenAfter(item.createdMs)) plan.seen.push(item);
    else if (item.dueMs > s.nowMs) plan.keep.push(item);
    else if (item.kind === "question") plan.singles.push(item);
    else if (tooSoon) plan.keep.push(item);
    else plan.bundle.push(item);
  }
  return plan;
}

/** 持っている物のうち、次に確かめる時刻(無ければ null)。報告と返信は、まとめの間隔も待つ */
export function nextCheckMs(keep: PendingPush[], s: { nowMs: number; lastBundleMs: number | null }): number | null {
  let best: number | null = null;
  for (const item of keep) {
    let at = item.dueMs;
    if (item.kind !== "question" && s.lastBundleMs !== null) at = Math.max(at, s.lastBundleMs + BUNDLE_MIN * 60_000);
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

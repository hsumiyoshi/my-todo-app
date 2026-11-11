/**
 * あなたの番のタスクを、やる順に並べる(#637)。
 * 依存図は、カードを前提の順に置く。番のカードが30枚を超えると、どれから手を付けるかを図から読み取れなかった。
 * 優先度(P0〜P3)は、ほとんどのタスクに入っていない(75件中2件)。優先度だけでは順が付かないので、
 * 締切・予定日・待たせている件数から、4つの段に分けて並べる。段と理由を画面に出し、順の根拠が読めるようにする。
 * 画面(components/)とテストの両方から使うので、ほかの物に頼らない
 */

/** 段。上から順に手を付ける */
export type TurnTier = "now" | "blocking" | "soon" | "later";
export const TIER_ORDER: TurnTier[] = ["now", "blocking", "soon", "later"];
export const TIER_LABELS: Record<TurnTier, string> = {
  now: "今日まで・優先",
  blocking: "ほかを待たせている",
  soon: "7日以内",
  later: "その他",
};
/** 「近い」と見る日数 */
export const SOON_DAYS = 7;
/** ここまでを「高い優先度」と見る(P0・P1) */
export const HIGH_PRIORITY = 1;

export interface Rankable {
  seq: number | null;
  dueDate: string | null;
  scheduledDate: string | null;
  priority: number | null;
  /** これが終わるのを待っている、終わっていないタスクの数 */
  waiting: number;
}

/** やる日: 予定日と締切の早い方(docs/DESIGN.md の「日付の扱い」と同じ)。どちらも無ければ null */
export function doDate(n: Pick<Rankable, "dueDate" | "scheduledDate">): string | null {
  const dates = [n.scheduledDate, n.dueDate].filter((d): d is string => !!d).map((d) => d.slice(0, 10));
  return dates.length ? dates.sort()[0] : null;
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * 段を決める。today は YYYY-MM-DD(見ている人の今日)。
 * - 今日まで・優先: 優先度が P0・P1、または、やる日が今日以前(期限切れを含む)。
 *   人間が自分で付けた高い優先度は、日付や件数より先に見る
 * - ほかを待たせている: ほかのタスクが、これの終わりを待っている
 * - 7日以内: やる日が7日以内
 * - その他
 */
export function turnTier(n: Rankable, today: string): TurnTier {
  const date = doDate(n);
  if ((n.priority !== null && n.priority <= HIGH_PRIORITY) || (date !== null && date <= today)) return "now";
  if (n.waiting > 0) return "blocking";
  if (date !== null && date <= addDays(today, SOON_DAYS)) return "soon";
  return "later";
}

const pr = (n: Rankable) => n.priority ?? 9;
const dt = (n: Rankable) => doDate(n) ?? "9999-12-31";
const sq = (n: Rankable) => n.seq ?? Number.MAX_SAFE_INTEGER;

/** 同じ段の中の順。今日まで・優先: 優先度 → 古い日付。待たせている: 件数の多い順。7日以内: 日付の近い順。その他: 優先度 → 日付 → 番号 */
function compareIn(tier: TurnTier, a: Rankable, b: Rankable): number {
  if (tier === "blocking") return b.waiting - a.waiting || pr(a) - pr(b) || dt(a).localeCompare(dt(b)) || sq(a) - sq(b);
  if (tier === "soon") return dt(a).localeCompare(dt(b)) || pr(a) - pr(b) || sq(a) - sq(b);
  // 今日まで・その他
  return pr(a) - pr(b) || dt(a).localeCompare(dt(b)) || b.waiting - a.waiting || sq(a) - sq(b);
}

/** やる順に並べ、段を添えて返す */
export function rankTurns<T extends Rankable>(nodes: T[], today: string): { node: T; tier: TurnTier }[] {
  return nodes
    .map((node) => ({ node, tier: turnTier(node, today) }))
    .sort((a, b) => TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier) || compareIn(a.tier, a.node, b.node));
}

/** 行に出す理由。late は期限切れ、today は今日、block は待たせている件数、pri は優先度、plain は先の日付 */
export interface TurnReason {
  text: string;
  tone: "late" | "today" | "block" | "pri" | "plain";
}

const md = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

/** 順の根拠を、短い札の並びにする(優先度 → 締切 → 予定日 → 待たせている件数) */
export function turnReasons(n: Rankable, today: string): TurnReason[] {
  const out: TurnReason[] = [];
  if (n.priority !== null) out.push({ text: `P${n.priority}`, tone: n.priority <= HIGH_PRIORITY ? "pri" : "plain" });
  const tone = (d: string): TurnReason["tone"] => (d < today ? "late" : d === today ? "today" : "plain");
  const due = n.dueDate?.slice(0, 10);
  const sched = n.scheduledDate?.slice(0, 10);
  if (due) out.push({ text: `締切 ${md(due)}${due < today ? " 超過" : due === today ? " 今日" : ""}`, tone: tone(due) });
  // 予定日は、締切と同じ日なら重ねて出さない
  if (sched && sched !== due) out.push({ text: `予定 ${md(sched)}${sched === today ? " 今日" : ""}`, tone: tone(sched) });
  if (n.waiting > 0) out.push({ text: `${n.waiting}件が待つ`, tone: "block" });
  return out;
}

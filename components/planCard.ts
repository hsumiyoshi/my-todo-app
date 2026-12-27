import { actorInfo } from "./types";
import { whoOf } from "./planNext";
import { IDLE_WARN_DAYS, idleDays } from "@/lib/planNow";

/**
 * 計画カード(#1524)の決まり。ホームの計画の行(components/PlansStrip.tsx の PlanRow)が使う。
 * 人間は「今週の目標の中のレイアウト部分、何が書いてあるのか分かりづらい」と書いた。
 * 前は「次」「その次」「今の詰まり」「止まっている所」を、別々の決まりがそれぞれ1件ずつ選んで並べていた。
 * そのため、同じタスクが2回・3回出ていた(目利きの #952、MuJoCo の #1270)。
 * 今は、1枚に出すのを「今の1件」と「その次」の2つにし、同じタスクを1回だけ出す。
 * 人間は見本を見て「この案で作る」を選んだ(質問670)。画面から読み込むので、データベースを読まない
 */

/** カードが読む段の欄(lib/plans.ts の PlanStep の一部) */
export interface CardStep {
  id: string;
  seq: number | null;
  title: string;
  step: number;
  status: string;
  assigneeType: string | null;
  assigneeId: string | null;
  claimedBy: string | null;
  dueDate: string | null;
  blocked: boolean;
  openPrereqs: string[];
  waitingOn?: "report" | "question" | "other" | "morning" | null;
  waitingFor?: string | null;
  reportedAt?: string | null;
  reportedBy?: string | null;
}

/** 人間が決めた今の詰まり(lib/chief/view.ts の BottleneckView の一部) */
export interface CardNeck {
  taskId: string;
  seq: number | null;
  title: string;
  dueDate: string | null;
  status?: string;
  assigneeType?: string | null;
  assigneeId?: string | null;
  claimedBy?: string | null;
}

export interface CardPlan {
  kind: "parent" | "label" | "deps";
  steps: CardStep[];
  next: CardStep | null;
  after: CardStep | null;
  stuck?: CardStep[];
  chief?: { bottleneck: CardNeck | null } | null;
}

/** 頭の札の色。you = あなたの番・あなたがやる / ai = AI がやる / wait = 待っている */
export type TurnTone = "you" | "ai" | "wait";

/** あなたの番で止まっている段か(AI の報告を読む・AI の質問に答える) */
const yourTurn = (s: CardStep) => s.waitingOn === "report" || s.waitingOn === "question";

/**
 * 今の1件。人間が決めた今の詰まり → あなたの番で止まっている段(報告・質問) → 次の段、の順に1つ選ぶ。
 * 詰まりの段が計画の段に無い時(段の並びが変わった時)は、詰まりの欄から段の形を作る。neck は詰まりかどうか
 */
export function nowStep(plan: CardPlan): { step: CardStep; neck: boolean } | null {
  const b = plan.chief?.bottleneck;
  if (b) {
    const s = plan.steps.find((x) => x.id === b.taskId);
    return {
      step: s ?? {
        id: b.taskId,
        seq: b.seq,
        title: b.title,
        step: 0,
        status: b.status ?? "todo",
        assigneeType: b.assigneeType ?? null,
        assigneeId: b.assigneeId ?? null,
        claimedBy: b.claimedBy ?? null,
        dueDate: b.dueDate,
        blocked: false,
        openPrereqs: [],
      },
      neck: true,
    };
  }
  const yours = (plan.stuck ?? []).find(yourTurn);
  if (yours) return { step: yours, neck: false };
  return plan.next ? { step: plan.next, neck: false } : null;
}

/**
 * その次。今の1件が次の段なら、その次の段(#878)。今の1件がほかの段(詰まり・あなたの番)なら、次の段。
 * 今の1件と同じ段は出さない
 */
export function afterOf(plan: CardPlan, now: CardStep | null): CardStep | null {
  if (!now) return null;
  const cand = plan.next && plan.next.id !== now.id ? plan.next : plan.after;
  return cand && cand.id !== now.id ? cand : null;
}

/**
 * 段の短い呼び名。題名の頭の符号(「1-4」「M2c」)。無ければ #番号。どちらも無ければ題名の頭の10字。
 * 「(1-4 の後)」のように、何の後かを書くのに使う。前は「前提待ち」とだけ書き、何を待つのか分からなかった
 */
export function shortName(s: { title: string; seq: number | null }, kind: CardPlan["kind"] = "parent"): string {
  const title = (kind === "label" ? s.title.replace(/^\s*【[^】]*】\s*/, "") : s.title).trim();
  const code = /^([A-Za-z0-9][A-Za-z0-9.\-]{0,5})\s/.exec(title);
  if (code && /\d/.test(code[1])) return code[1];
  if (s.seq) return `#${s.seq}`;
  return title.length > 10 ? `${title.slice(0, 10)}…` : title;
}

/**
 * まだ済んでいない前提の呼び名(「1-4」「1-4 ほか1件」)。計画の外の前提だけなら「ほかのタスク」。前提が無ければ null
 */
export function waitAfter(plan: CardPlan, s: CardStep): string | null {
  if (!s.openPrereqs.length) return null;
  const inPlan = s.openPrereqs.map((id) => plan.steps.find((x) => x.id === id)).filter((x): x is CardStep => !!x);
  if (!inPlan.length) return "ほかのタスク";
  const first = shortName(inPlan[0], plan.kind);
  const more = s.openPrereqs.length - 1;
  return more > 0 ? `${first} ほか${more}件` : first;
}

/**
 * 頭の札: 誰の番か。報告・質問を待つ段は「あなたの番: …」、他者待ちは「○○の返事待ち」、
 * 前提を待つ段は「1-4 の後に始める」、AI の段は「事業AI が作業中」「事業AI の番」、それ以外は「あなたがやる」
 */
export function turnOf(plan: CardPlan, s: CardStep): { text: string; tone: TurnTone } {
  if (s.waitingOn === "report") return { text: "あなたの番: 報告を読む", tone: "you" };
  if (s.waitingOn === "question") return { text: "あなたの番: 質問に答える", tone: "you" };
  if (s.waitingOn === "morning") return { text: "朝7時に届く", tone: "wait" };
  if (s.waitingOn === "other") return { text: `${s.waitingFor || "ほかの人"}の返事待ち`, tone: "wait" };
  const pre = s.blocked ? waitAfter(plan, s) : null;
  if (pre) return { text: `${pre} の後に始める`, tone: "wait" };
  const who = whoOf(s);
  if (who.ai) return { text: s.status === "doing" || s.claimedBy ? `${who.label} が作業中` : `${who.label} の番`, tone: "ai" };
  return { text: "あなたがやる", tone: "you" };
}

/** 報告した AI と日(「事業AI が今日報告」「事業AI が3日前に報告」)。報告待ちでなければ null */
export function reportLine(s: CardStep, now: Date = new Date()): string | null {
  if (s.waitingOn !== "report" || !s.reportedAt) return null;
  const who = s.reportedBy ? actorInfo(s.reportedBy).label : "AI";
  const d = idleDays(s.reportedAt, now);
  return `${who} が${d === 0 ? "今日" : d === 1 ? "昨日" : `${d}日前に`}報告`;
}

/**
 * 動きなしの札。今日動いた計画には出さない。1日から「N日 動きなし」と薄く出し、7日(IDLE_WARN_DAYS)からは赤にする。
 * 赤はカードのこの1か所だけにする(前は「止まって 4日」「最後に動いた: 12日前」が両方赤く、どこが問題か分からなかった)
 */
export function idleTag(lastMovedAt: string | null | undefined, now: Date = new Date()): { text: string; warn: boolean } | null {
  if (!lastMovedAt) return null;
  const d = idleDays(lastMovedAt, now);
  return d === 0 ? null : { text: `${d}日 動きなし`, warn: d >= IDLE_WARN_DAYS };
}

/** 今の1件のほかに、あなたの番で止まっている段の数(カードには数だけ出し、段は開いた一覧に出す) */
export function moreYours(plan: CardPlan, nowId: string | null): number {
  return (plan.stuck ?? []).filter((s) => yourTurn(s) && s.id !== nowId).length;
}

/**
 * 詰まりのつつきの1行(「止まって 3日・資料が無い・期限 12/20」)から、カードのほかの札と重なる所を外す。
 * 止まった日数は「N日 動きなし」に、期限は締切の札に出るので、残るのは「資料が無い」などの足りない物だけ
 */
export function nudgeExtra(nudge: string | null | undefined): string | null {
  if (!nudge) return null;
  const rest = nudge.split("・").filter((x) => x && !/^止まって/.test(x) && !/^期限/.test(x));
  return rest.length ? rest.join("・") : null;
}

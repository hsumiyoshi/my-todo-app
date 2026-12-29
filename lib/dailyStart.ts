import { isWaitingOn } from "./place";
import { inSpan } from "./span";

/**
 * 今日の始め(#359)で片付ける物を選ぶ。アプリを開いた時に、締切を過ぎた物と、今日やると良い物を
 * 1件ずつ決めさせる(通知で知らせるのではなく、画面の中で思い出させて、その場でやらせる)。
 * ホームのカード・今日の始めの画面・/api/nudges で同じ選び方を使う。DB は読まない(端末でも使うため)
 */

/** 選ぶのに使う項目だけ(サーバーの Task と画面の ApiTask の両方が渡せる) */
export interface StartTask {
  id: string;
  status: string;
  assigneeType: string;
  waitingFor: string | null;
  dueDate: string | null;
  scheduledDate: string | null;
  priority: number | null;
  createdAt: string;
  /** AIの報告(#459)。作業中でこの欄があれば報告待ち */
  reportedAt?: string | null;
  /** 期間の印(#737)。期間の間は持ち越しに数えない */
  span?: boolean | null;
  /** 完了した後のやり取り(#1816)の途中。AI の返事を待つ物なので、候補に出さない */
  talk?: unknown;
}

const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString("sv-SE");
};

/**
 * 自分が動く物(AI委任と他者待ちは、停滞レーダーと AI画面・週次レビューの催促で扱う)。
 * 報告待ち(#459)は AI画面の「あなたの番」で選ぶので、作業中の候補に重ねない
 */
const mine = (t: StartTask) => t.assigneeType !== "ai" && !isWaitingOn(t) && !t.talk && !(t.status === "doing" && t.reportedAt);

/**
 * 締切超過・持ち越し(やる日を過ぎた Todo・作業中)。週次レビューの手順2と同じ顔ぶれ
 */
export function startOverdue<T extends StartTask>(tasks: T[], today: string): T[] {
  return tasks
    .filter(
      (t) =>
        ["todo", "doing", "backlog"].includes(t.status) &&
        mine(t) &&
        // 期間の印(#737)のある物は、期間の間は持ち越しにしない(終わりの日を過ぎたら締切超過に入る)
        !inSpan(t, today) &&
        ((t.dueDate !== null && t.dueDate < today) ||
          ((t.status === "todo" || t.status === "doing") && t.scheduledDate !== null && t.scheduledDate < today))
    )
    .sort((a, b) => (a.dueDate ?? a.scheduledDate ?? "").localeCompare(b.dueDate ?? b.scheduledDate ?? ""));
}

/** 今日やる候補に挙げる理由。小さいほど先に出す */
export function pickRank(t: StartTask, today: string): number | null {
  if (t.dueDate && t.dueDate <= addDays(today, 3)) return 0;
  if (t.status === "doing") return 1;
  if (t.priority !== null && t.priority <= 1) return 2;
  if (t.dueDate && t.dueDate <= addDays(today, 7)) return 3;
  return null;
}

/** 今日やる候補の数の上限。多いと決めきれず、カードを閉じてしまう */
export const PICK_LIMIT = 3;

/**
 * 今日やる候補。やる日を決めていない Todo・作業中のうち、締切が近い物 → 作業中 → 優先度 P0・P1 → 締切が1週間以内の順。
 * 締切を過ぎた物(上の startOverdue)と、もうやる日を決めた物は出さない
 */
export function startPicks<T extends StartTask>(tasks: T[], today: string, limit = PICK_LIMIT): T[] {
  return tasks
    .filter((t) => (t.status === "todo" || t.status === "doing") && mine(t) && t.scheduledDate === null && !(t.dueDate && t.dueDate < today))
    .map((t) => ({ t, rank: pickRank(t, today) }))
    .filter((x): x is { t: T; rank: number } => x.rank !== null)
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        (a.t.dueDate ?? "9999").localeCompare(b.t.dueDate ?? "9999") ||
        (a.t.priority ?? 9) - (b.t.priority ?? 9) ||
        a.t.createdAt.localeCompare(b.t.createdAt)
    )
    .slice(0, limit)
    .map((x) => x.t);
}

/** 候補に挙げた理由の短い文(カードに出す) */
export function pickReason(t: StartTask, today: string): string {
  const rank = pickRank(t, today);
  if ((rank === 0 || rank === 3) && t.dueDate) return t.dueDate === today ? "今日が締切" : `締切 ${Number(t.dueDate.slice(5, 7))}/${Number(t.dueDate.slice(8, 10))}`;
  if (rank === 1) return "作業中";
  if (rank === 2) return `優先度 P${t.priority}`;
  return "";
}

/** 書き出した1行から、行頭の「・」「-」「1.」などの印と前後の空白を外す */
function cleanDumpLine(raw: string): string {
  // 「-」「*」と番号は、後ろに空白がある時だけ印とみなす(「1.5kgの米」「-5度」を削らない)
  return raw.replace(/^\s*(?:[・･●○◯]\s*|[\-–—*+]\s+|\d{1,2}[.)．）]\s+)/u, "").trim();
}

/**
 * 頭の中を書き出す(#380)で書いた文を、1行1件にする。印を外し、空の行と同じ行の重なりは捨てる。
 * 書いた物は、次の「仕分ける」(#390)で1件ずつ決めるまで、タスクにしない
 */
export function dumpLines(text: string): string[] {
  const seen = new Set<string>();
  const all: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = cleanDumpLine(raw);
    if (!line || seen.has(line)) continue;
    seen.add(line);
    all.push(line);
  }
  return all;
}

/** 仕分けた1件を、書いた文から消す(同じ行の重なりも消す。ほかの行は書いたまま残す) */
export function dropDumpLine(text: string, line: string): string {
  return text
    .split(/\r?\n/)
    .filter((raw) => cleanDumpLine(raw) !== line)
    .join("\n")
    .trim();
}

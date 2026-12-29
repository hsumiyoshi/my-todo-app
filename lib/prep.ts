/**
 * 先回りの下調べ(#458)。タスクの下調べだけを AI 担当の子タスクに分け、すぐ着手させる。
 * 初めは予定日が先のタスクだけに頼めた。今は、終わっていないタスクなら、いつでも頼める(#790)。
 * 元のタスクは人間の担当に移し、予定日を人間の作業日として残す。
 * AI 担当の予定日は「AI が着手する日」のまま(台帳の決まりは変えない)。下調べは予定日の無い子タスクなので、すぐ AI に届く
 */
import { and, desc, eq } from "drizzle-orm";
import type { Actor } from "./auth";
import { getDb } from "./db";
import { activityLog } from "./schema";
import { settled } from "./talk";
import { addComment, createTask, getChildren, getTask, todayStr, updateTask, ValidationError, type Task } from "./tasks";

/** 下調べの子タスクの印 */
export const PREP_TAG = "下調べ";

const CLOSED = ["done", "archived"];
/** 子タスクの説明に写す、元のタスクの説明の長さ */
const PARENT_TEXT_MAX = 3000;

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

/**
 * 人間の作業日。下調べの締切にする。予定日、無ければ締切。過ぎた日は使わない。
 * 前は、予定日か締切が先のタスクにだけ頼めた。人間は、終わっていないタスクなら、いつでも頼める案を選んだ(#790)。
 * 日付が無い物・過ぎた物は、締切なしで頼む(過ぎた締切を付けると、頼んだ時から締切超過で出る)
 */
export function prepWorkDate(t: { scheduledDate: string | null; dueDate: string | null }, today: string): string | null {
  for (const d of [t.scheduledDate, t.dueDate]) if (d && d >= today) return d;
  return null;
}

/** 開いている下調べの子タスク。2度押しても増やさない */
function openPrep(parentId: string): Task | null {
  return getChildren(parentId).find((c) => c.tags.includes(PREP_TAG) && !settled(c)) ?? null;
}

/**
 * aiId: 頼む AI(押す時に選ぶ)。空文字は名指しなし(共有プール)。
 * 渡さなければ、名指しの AI に頼んでいた物は同じ AI に、それ以外は名指しなしにする
 */
export function requestPrep(
  parentId: string,
  note: string | undefined,
  actor: Actor,
  aiId?: string,
  /**
   * 今日やるの準備(#1478)から頼む時。wish: 一言を「今日やりたい事」として書く。workDate: 人間の作業日(今日)。
   * 開いている下調べがあれば重ねて作らず、一言をその子タスクへのコメントで渡す
   */
  opts: { wish?: boolean; workDate?: string } = {},
): { parent: Task; child: Task; created: boolean } | null {
  const parent = getTask(parentId);
  if (!parent) return null;
  if (CLOSED.includes(parent.status)) throw new ValidationError("終わったタスクには下調べを頼めません");
  const ask = note?.trim() ?? "";
  if (ask.length > 2000) throw new ValidationError("頼みたいことは2000文字まで");
  const chosen = aiId?.trim();
  if (chosen !== undefined && (chosen.length > 200 || /^ai:|\s/.test(chosen)))
    throw new ValidationError("頼む AI の名前が正しくありません");
  const assigneeId = chosen !== undefined ? chosen : parent.assigneeType === "ai" ? (parent.assigneeId ?? "") : "";
  const existing = openPrep(parent.id);
  if (existing) {
    if (opts.wish && ask) addComment(existing.id, `今日やりたい事(書き直し): ${ask}`, actor);
    return { parent, child: existing, created: false };
  }

  const workDate = opts.workDate ?? prepWorkDate(parent, todayStr());
  const lines = [
    opts.wish
      ? `#${parent.seq}「${parent.title}」の、今日の準備です。人間は今日、このタスクに手を付けます。その前に、下の「今日やりたい事」に役立つ下調べ・資料・下書きを用意し、結論から報告に書いてください。`
      : `#${parent.seq}「${parent.title}」の下調べです。` +
        (workDate ? `元のタスクは ${md(workDate)} に人間が作業します。その前に、` : "") +
        "調べたこと・考えたことを、結論から報告に書いてください。",
    "元のタスクの作業そのものは、しないでください。",
    ...(ask ? ["", `${opts.wish ? "今日やりたい事" : "頼みたいこと"}: ${ask}`] : []),
    ...(parent.description ? ["", "元のタスクの説明:", parent.description.slice(0, PARENT_TEXT_MAX)] : []),
  ];
  return getDb().transaction(() => {
    const child = createTask(
      {
        title: `${opts.wish ? "準備" : "下調べ"}: ${parent.title}`.slice(0, 500),
        description: lines.join("\n"),
        status: "todo",
        assigneeType: "ai",
        // 選んだ AI に頼む。名指しが無ければ共有プールに出す
        ...(assigneeId ? { assigneeId } : {}),
        parentId: parent.id,
        tags: [PREP_TAG],
        // 下調べの締切は、人間の作業日
        ...(workDate ? { dueDate: workDate } : {}),
        ...(parent.project ? { project: parent.project } : {}),
      },
      actor,
    );
    // 元のタスクは人間の作業にする。予定日は人間の作業日として残す
    const moved = parent.assigneeType === "ai" ? updateTask(parent.id, { assigneeType: "human", assigneeId: "" }, actor) : parent;
    addComment(
      parent.id,
      opts.wish
        ? `今日の準備を #${child.seq} として AI に頼んだ(今日やりたい事: ${ask})`
        : `下調べを #${child.seq} として AI に頼んだ` + (parent.scheduledDate ? "。この予定日は自分の作業日" : ""),
      actor,
      "note",
    );
    return { parent: moved ?? parent, child, created: true };
  });
}

/** 下調べの子タスクと、その最新の報告。元のタスクの詳細に出す */
export function prepReports(
  parentId: string,
): { id: string; seq: number | null; status: string; report: string | null; at: string | null }[] {
  return getChildren(parentId)
    .filter((c) => c.tags.includes(PREP_TAG))
    .map((c) => {
      const rows = getDb()
        .select({ detail: activityLog.detail, at: activityLog.createdAt })
        .from(activityLog)
        .where(and(eq(activityLog.taskId, c.id), eq(activityLog.action, "comment")))
        .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
        .all();
      for (const r of rows) {
        try {
          const d = JSON.parse(r.detail ?? "{}") as { text?: string; kind?: string };
          if (d.kind === "report") return { id: c.id, seq: c.seq, status: c.status, report: String(d.text ?? ""), at: r.at };
        } catch {
          // 壊れた記録は飛ばす
        }
      }
      return { id: c.id, seq: c.seq, status: c.status, report: null, at: null };
    });
}

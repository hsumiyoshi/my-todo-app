import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { aiFamilyRoot, getAiAliases } from "./aliases";
import { latestAlertByTask, repliesToAlert } from "./alertReply";
import { linkedAi } from "./chief/consult";
import { stepsAskComment, type CommentReach } from "./reachRules";
import { addComment, isAutoNote, isReportPending, type Task } from "./tasks";

/** 会話の最後の発言(アプリと秘書の記録・定型の記録は除く) */
export function lastWord(taskId: string): { actor: string; text: string; at: string; to: string | null; kind: string | null } | null {
  const rows = getDb().all<{ actor: string; detail: string | null; created_at: string }>(
    sql`SELECT actor, detail, created_at FROM activity_log WHERE task_id = ${taskId} AND action = 'comment' AND (actor = 'human' OR actor LIKE 'ai:%') ORDER BY created_at DESC, id DESC`
  );
  for (const r of rows) {
    try {
      const d = JSON.parse(r.detail ?? "{}") as { text?: string; kind?: string; to?: unknown };
      if (isAutoNote(d)) continue;
      return { actor: r.actor, text: String(d.text ?? ""), at: r.created_at, to: typeof d.to === "string" ? d.to : null, kind: d.kind ?? null };
    } catch {
      // 壊れた記録は飛ばす
    }
  }
  return null;
}

/**
 * 人間の担当のタスクに、いま書くコメントの届け先(#1777)。
 * ほかの道で届く時(AI の担当・質問への回答・報告への返事・急ぎの知らせへの返事)と、届ける AI がいない時は null。
 * 初めの値: 手順が「コメントに書く」と頼んでいる・最後の発言が AI の物・前の自分のコメントを AI に届けていた、のどれかなら届ける
 */
export function commentReach(t: Task, now = new Date()): CommentReach | null {
  if (t.assigneeType === "ai" || ["done", "archived", "waiting"].includes(t.status) || isReportPending(t)) return null;
  if (repliesToAlert(latestAlertByTask().get(t.id), now.toISOString())) return null;
  const last = lastWord(t.id);
  // 続けて書く時は、前に届けた相手のままにする。無ければ、このタスクに結び付いた AI(最後に書いた・作った)
  const ai = last?.to ?? linkedAi(t);
  if (!ai) return null;
  return { ai, name: getAiAliases()[ai] ?? ai, on: stepsAskComment(t.steps) || !!last?.actor.startsWith("ai:") || !!last?.to };
}

/**
 * 人間のコメントを書く。人間の担当のタスクでは、届ける AI の印を付ける。
 * to: 画面で選んだ相手。null か空は「届けない」。渡さなければ、上の初めの値に従う(届け先を出さない画面・前の版の画面)。
 * 返り値は、届けた AI の呼び名(届けていなければ null)。タスクが無ければ undefined
 */
export function writeHumanComment(t: Task, text: string, to?: string | null): { sentTo: string | null } | undefined {
  const reach = commentReach(t);
  const root = to ? aiFamilyRoot(`ai:${to}`).slice(3) : "";
  const ai = !reach ? null : to === undefined ? (reach.on ? reach.ai : null) : !to ? null : getAiAliases()[root] ? root : reach.ai;
  if (!addComment(t.id, text, "human", undefined, ai ? { to: ai } : {})) return undefined;
  return { sentTo: ai ? (getAiAliases()[ai] ?? ai) : null };
}

/** 人間が AI に書き、AI がまだ返していないか(#1775)。人間の担当のタスクだけ。覚え書きは数えない */
export function awaitsAi(t: Task): { text: string; at: string } | null {
  if (t.assigneeType === "ai") return null;
  const last = lastWord(t.id);
  if (last?.actor !== "human" || last.kind || !(last.to || stepsAskComment(t.steps)) || !linkedAi(t)) return null;
  return { text: last.text, at: last.at };
}

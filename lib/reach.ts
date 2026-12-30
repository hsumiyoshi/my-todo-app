import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { aiFamilyRoot, getAiAliases } from "./aliases";
import { latestAlertByTask, repliesToAlert } from "./alertReply";
import { linkedAi } from "./chief/consult";
import { stepsAskComment, type CommentReach } from "./reachRules";
import { homeAi, type SendInfo } from "./sendRules";
import { pendingSends, takenBySend } from "./sent";
import { fromHuman, type Pen, voiced } from "./pen";
import { addComment, claimActive, isAutoNote, isReportPending, nextRound, openTalk, type Task } from "./tasks";

/** 会話の最後の発言(アプリと秘書の記録・定型の記録は除く)。声の会話の AI が人間の頼みとして書いた物(#1848)は、人間の発言として返す。withCross: 担当でない AI とのやりとり(#1792)も見る */
export function lastWord(taskId: string, withCross = false): { actor: string; text: string; at: string; to: string | null; kind: string | null; voiced: boolean } | null {
  const rows = getDb().all<{ actor: string; detail: string | null; created_at: string }>(
    sql`SELECT actor, detail, created_at FROM activity_log WHERE task_id = ${taskId} AND action = 'comment' AND (actor = 'human' OR actor LIKE 'ai:%') ORDER BY created_at DESC, id DESC`
  );
  for (const r of rows) {
    try {
      const d = JSON.parse(r.detail ?? "{}") as { text?: string; kind?: string; to?: unknown; cross?: unknown };
      if (isAutoNote(d) || (!withCross && d.cross === true)) continue;
      return { actor: fromHuman(r.actor, d) ? "human" : r.actor, text: String(d.text ?? ""), at: r.created_at, to: typeof d.to === "string" ? d.to : null, kind: d.kind ?? null, voiced: voiced(d) };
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

const named = (id: string): string => getAiAliases()[id] ?? id;
const rootOf = (id: string): string => aiFamilyRoot(id.startsWith("ai:") ? id : `ai:${id}`).slice(3);

/** 画面の「AI に送る」(#1792)に渡す、送り先の初めの値と、返事待ちの印 */
export function sendInfo(t: Task): SendInfo {
  const holder = t.claimedBy?.startsWith("ai:") && claimActive(t) && !["done", "archived"].includes(t.status) ? rootOf(t.claimedBy) : null;
  const next = t.status === "done" ? nextRound(t.id) : null;
  return { ai: sendTo(t), holder, next: next?.seq ?? null, taken: t.assigneeType === "ai" && !isReportPending(t) && t.status !== "done" && takenBySend(t.id), waiting: replyFrom(t) };
}

/** 送り先。質問した AI・報告した AI・作業中の AI がいれば、その AI。続けて書く時は、前に送った相手。無ければ、つながる AI → 持ち場の AI */
export function sendTo(t: Task, now = new Date()): string {
  if (t.status === "waiting") {
    const asker = getDb().get<{ by: string } | undefined>(sql`SELECT asked_by AS by FROM questions WHERE task_id = ${t.id} AND answered_at IS NULL ORDER BY created_at, id LIMIT 1`)?.by;
    if (asker?.startsWith("ai:")) return rootOf(asker);
  }
  if (isReportPending(t) && t.reportedBy?.startsWith("ai:")) return rootOf(t.reportedBy);
  if (t.claimedBy?.startsWith("ai:") && claimActive(t)) return rootOf(t.claimedBy);
  if (t.assigneeType === "ai" && t.assigneeId) return rootOf(t.assigneeId);
  // 急ぎの知らせ(#877)への返事は、知らせた AI に
  const alert = latestAlertByTask().get(t.id);
  if (alert && t.assigneeType !== "ai" && repliesToAlert(alert, now.toISOString())) return rootOf(alert.actor);
  return lastWord(t.id, true)?.to ?? linkedAi(t) ?? homeAi(t.project);
}

/**
 * 人間のコメントを書く。送り先(to)の印を付けると、その AI の返信待ちに出る。
 * to: 画面で選んだ相手。null か空は「届けない」。渡さなければ、上の初めの値に従う(送り先を出さない画面・前の版の画面)。
 * 完了した繰り返しに送った文は、開いている次の回に書く(この回を開き直すと、2本になる)。
 * pen: 文を書いた人の印(秘書 #1838・声で頼まれた AI #1846)。届け方は、人間が自分で書いた時と同じ。
 * 返り値は、届けた AI の呼び名(届けていなければ null)と、次の回に書いた時の番号。タスクが無ければ undefined
 */
export function writeHumanComment(t: Task, text: string, to?: string | null, pen?: Pen): { sentTo: string | null; next?: number | null } | undefined {
  const root = to ? rootOf(to) : "";
  if (root && getAiAliases()[root]) {
    const next = t.status === "done" ? nextRound(t.id) : null;
    // 完了した物は、送った時に完了から Todo へ戻す(#1816)。文が断られたら、戻した事も取り消す
    const ok = getDb().transaction(() => {
      const at = next ?? openTalk(t.id);
      return !!at && addComment(at.id, text, "human", undefined, { ...sendMark(at, root), pen });
    });
    if (!ok) return undefined;
    return { sentTo: named(root), ...(next ? { next: next.seq } : {}) };
  }
  const reach = commentReach(t);
  const ai = !reach || to === null || to === "" ? null : to !== undefined || reach.on ? reach.ai : null;
  if (!addComment(t.id, text, "human", undefined, { ...(ai ? { to: ai } : {}), pen })) return undefined;
  return { sentTo: ai ? named(ai) : null };
}

/** 送り先の印。担当の AI あてなら印は要らない(今までどおり届く)。担当でない AI あてには cross を付け、送り先にだけ届ける */
function sendMark(t: Task, to: string): { to?: string; cross?: boolean } {
  if (t.assigneeType !== "ai" || t.status === "done" || t.talk) return { to };
  return t.assigneeId && rootOf(t.assigneeId) === to ? {} : { to, cross: true };
}

/**
 * 人間が送った文に、まだ返していない AI(#1792)。人間の画面の「○○の返事待ち」。
 * 届く決まり(lib/tasks.ts の listNeedsResponse)と同じに見る。質問の答え・報告への返事は、別の印(判断待ち・続けて依頼)で分かるので出さない
 */
export function replyFrom(t: Task): SendInfo["waiting"] {
  const out = pendingSends(t.id).map((p) => ({ ai: p.to, name: named(p.to), at: p.at }));
  if (["done", "archived"].includes(t.status)) return out;
  // 質問の答えを待つ間は、声の会話で届いた頼み(#1848)だけが、質問した AI に届く
  if (t.status === "waiting") {
    const ask = lastWord(t.id);
    const to = sendTo(t);
    return ask?.actor === "human" && ask.voiced && !ask.kind && !ask.to && !out.some((p) => p.ai === to) ? [...out, { ai: to, name: named(to), at: ask.at }] : out;
  }
  // 送り先の印の無い物(担当の AI あて・報告した AI あて・急ぎの知らせへの返事)
  const last = lastWord(t.id);
  if (last?.actor !== "human" || last.kind || (last.to && (t.assigneeType !== "ai" || t.talk))) return out;
  const alert = t.assigneeType !== "ai" ? latestAlertByTask().get(t.id) : undefined;
  const ai = isReportPending(t) ? t.reportedBy?.slice(3) : t.assigneeType === "ai" ? t.assigneeId : repliesToAlert(alert, last.at) ? alert!.actor.slice(3) : null;
  if (ai && !out.some((p) => p.ai === rootOf(ai))) out.push({ ai: rootOf(ai), name: named(rootOf(ai)), at: last.at });
  return out;
}

/** 人間が AI に書き、AI がまだ返していないか(#1775)。人間の担当のタスクだけ。覚え書きは数えない */
export function awaitsAi(t: Task): { text: string; at: string } | null {
  if (t.assigneeType === "ai") return null;
  const last = lastWord(t.id);
  if (last?.actor !== "human" || last.kind || !(last.to || stepsAskComment(t.steps)) || !linkedAi(t)) return null;
  return { text: last.text, at: last.at };
}

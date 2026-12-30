import { and, asc, eq, gt, isNotNull, isNull, notInArray, or } from "drizzle-orm";
import type { Actor } from "./auth";
import { getDb } from "./db";
import { activityLog, questions, tasks } from "./schema";
import { isReportPending, talkPenned, type Task, toApi, ValidationError } from "./tasks";

/**
 * 「声で話す」の印(#1852。人間が決めた): 画面で答えづらい質問と報告に付けておき、声の会話でまとめて話す。
 * - 返事待ちのまま残る。状態・担当・日は変えず、更新にも数えない(ピン #705 と同じ)
 * - 効くのは、印を付けた時の質問か報告が、返事を待つ間だけ。答えるか、AI に何か書くと、外さなくても消える。
 *   話して決まらなければ、残る。答えを戻すと、また出る。AI が次の質問や報告を出しても、前の印は付かない
 * - 付け外しは人間だけ(画面か、声の会話の live_do)
 */

/** 印の付く物: 返事を待つ質問か報告 */
export type VoiceKind = "question" | "report";
interface Turn {
  kind: VoiceKind;
  /** 質問か報告が届いた時刻 */
  at: string;
}

/** 今、返事を待っている質問(いちばん古い物)か報告。無ければ null */
function turnOf(row: { id: string; status: string; reportedAt: string | null }): Turn | null {
  if (["done", "archived"].includes(row.status)) return null;
  const q = getDb().select({ at: questions.createdAt }).from(questions).where(and(eq(questions.taskId, row.id), isNull(questions.answeredAt))).orderBy(asc(questions.id)).limit(1).get();
  if (q) return { kind: "question", at: q.at };
  return isReportPending(row) ? { kind: "report", at: row.reportedAt! } : null;
}

/** その時刻の後に、人間の側から AI に書いたか(声の会話の AI が、人間の頼みとして書いた物も数える。#1848) */
function repliedSince(id: string, at: string): boolean {
  const said = and(eq(activityLog.taskId, id), eq(activityLog.action, "comment"), gt(activityLog.createdAt, at), or(eq(activityLog.actor, "human"), talkPenned()));
  return !!getDb().select({ id: activityLog.id }).from(activityLog).where(said).limit(1).get();
}

/** 印が効いている物の種類。効いていなければ null */
export function voiceKind(row: { id: string; status: string; reportedAt: string | null; voiceAt: string | null }): VoiceKind | null {
  if (!row.voiceAt) return null;
  const turn = turnOf(row);
  return turn && turn.at <= row.voiceAt && !repliedSince(row.id, row.voiceAt) ? turn.kind : null;
}

/** 印を付ける・外す。返事を待つ質問か報告が無い物には付けられない */
export function setVoiceMark(id: string, on: boolean, actor: Actor, now = new Date()): Task | null {
  if (actor !== "human") throw new ValidationError("「声で話す」の印は、人間だけが付け外しできます");
  const db = getDb();
  const row = db.select().from(tasks).where(eq(tasks.id, id)).get();
  if (!row) return null;
  if (on && !turnOf(row)) throw new ValidationError("「声で話す」の印は、返事を待っている質問か報告にだけ付けられます");
  const voiceAt = on ? (voiceKind(row) ? row.voiceAt : now.toISOString()) : null;
  if (voiceAt !== row.voiceAt) db.update(tasks).set({ voiceAt }).where(eq(tasks.id, id)).run();
  return toApi({ ...row, voiceAt });
}

/** 声で付け外しした物を戻す(lib/live/acts.ts)。その後に変わっていたら断る */
export function putBackVoice(id: string, was: string | null, put: string | null) {
  const db = getDb();
  if (db.select({ at: tasks.voiceAt }).from(tasks).where(eq(tasks.id, id)).get()?.at !== put) throw new ValidationError("この後に、「声で話す」の印が変わっています。タスクを開いて直してください");
  db.update(tasks).set({ voiceAt: was }).where(eq(tasks.id, id)).run();
}

/** 声で話す物を、印を付けた順に */
export function voiceMarked(): { task: Task; kind: VoiceKind }[] {
  return getDb()
    .select()
    .from(tasks)
    .where(and(isNotNull(tasks.voiceAt), notInArray(tasks.status, ["done", "archived"])))
    .orderBy(asc(tasks.voiceAt), asc(tasks.seq))
    .all()
    .flatMap((row) => {
      const kind = voiceKind(row);
      return kind ? [{ task: toApi(row), kind }] : [];
    });
}

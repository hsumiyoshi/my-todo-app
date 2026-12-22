/**
 * クローン(#1261)の段2・段3。答えの下書きが、どうなったかを決める所。
 *
 * - 人間が質問に答えた・報告を選んだ時に、台帳(lib/questions.ts の answerInTransaction・lib/tasks.ts の reviewTask と updateTask)から呼ぶ。
 *   AI の画面・質問箱・タスクの窓・コメント欄のどこで答えても、ここを通る
 * - そのまま(used)・直して送った(edited)・ほかの答え(other)・クローンが答えた(answered)を決める。
 *   ほかの形で閉じた物(取り下げ・消した・片付けた)は、lib/clone/drafts.ts の expireDrafts が expired にする
 * - lib/questions.ts と lib/tasks.ts から読むので、データベースのほかは何も読まない(読むと輪になる)
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { firstLine, isTapped, replyInWords, type ExtraOption } from "../reportDecisions";

/** クローンの答えの actor。人間("human")とも AI("ai:…")とも違う名前にする。答えた人の欄(answered_by)と履歴に残る */
export const CLONE_ACTOR = "clone";

export type DraftTarget = "question" | "report";
/** dismissed は、人間が「案を消す」を押した物(#1625)。合ったかの割合には数えない */
export type DraftStatus = "pending" | "used" | "edited" | "other" | "expired" | "answered" | "dismissed";
export const REPORT_ACTIONS = ["approve", "reject", "withdraw"] as const;
export type ReportAction = (typeof REPORT_ACTIONS)[number];
/** 報告の選び方の名前(画面と同じ。自分で続ける は下書きには出さないが、人間が選んだ物として残す) */
export const REPORT_ACTION_LABEL: Record<string, string> = {
  approve: "完了にする",
  reject: "続けて依頼する",
  withdraw: "取り下げる",
  takeover: "自分で続ける",
};

/** 質問の下書き。answer は送る文(選択肢を選んだ時は選択肢の文)。option は選んだ選択肢の番号(1から。選択肢の無い質問は null) */
export interface QuestionDraftBody {
  answer: string;
  option: number | null;
}
/** 報告の下書き。続けて依頼する時は、頼む文を rejectText に持つ */
export interface ReportDraftBody {
  action: ReportAction;
  rejectText: string | null;
  /** 報告の「決める事」への選び方(#1625)。決める事の順の、選択肢の番号(0から)。rejectText には短い返事「1ア 2イ」が入る */
  picks?: number[];
  /** 秘書が足した選択肢 */
  extras?: ExtraOption[];
  /** 選び方を、選択肢の文で書いた物。秘書が次に読む */
  words?: string;
}

/** 種類の名前。聞いた・報告した AI(作業用の子は受付の親)× 質問か報告 */
export const kindKey = (ai: string, target: DraftTarget) => `${ai}|${target}`;

/** 人間が選んだ物を残す長さ */
const CHOICE_MAX = 300;
const clip = (s: string) => (s.length > CHOICE_MAX ? `${s.slice(0, CHOICE_MAX - 1)}…` : s);
const same = (a: string, b: string) => a.trim() === b.trim();

function parse<T>(raw: string): Partial<T> {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? (v as Partial<T>) : {};
  } catch {
    return {};
  }
}

type Row = { id: number; draft: string };

/** 人間が下書きと違う答えにしたか(直して送った・ほかの答え)。一言の訳の欄(#1439)を出すのは、この時だけ */
export const differed = (status: DraftStatus) => status === "edited" || status === "other";

/**
 * 質問に答えが付いた時(人間の答えも、クローンの答えも)。その質問の、人間が選ぶ前の下書きを閉じる。
 * - クローンが答えた → answered
 * - 下書きと同じ文 → used(どのボタンから送っても)
 * - 下書きのボタンから、直して送った(fromDraft がその下書き)→ edited
 * - ほかの答え → other
 * 返すのは、下書きと違う答えにした時の下書きの番号(画面が一言の訳の欄を出す。#1439)。ほかは null
 */
export function resolveQuestionDraft(questionId: number, answer: string, actor: string, fromDraft: number | null, at: string): number | null {
  const db = getDb();
  const row = db.get<Row>(sql`SELECT id, draft FROM clone_drafts WHERE target_kind = 'question' AND target_id = ${String(questionId)} AND status = 'pending'`);
  if (!row) return null;
  const body = parse<QuestionDraftBody>(row.draft);
  const status: DraftStatus =
    actor === CLONE_ACTOR ? "answered" : same(answer, String(body.answer ?? "")) ? "used" : fromDraft === row.id ? "edited" : "other";
  const choice = actor === CLONE_ACTOR ? null : clip(answer.trim());
  db.run(sql`UPDATE clone_drafts SET status = ${status}, resolved_at = ${at}, human_choice = ${choice} WHERE id = ${row.id}`);
  return differed(status) ? row.id : null;
}

/**
 * 人間が報告を選んだ時。その報告(タスクと報告の時刻)の、選ぶ前の下書きを閉じる。
 * 同じ選び方(続けて依頼する は頼む文も同じ)→ used。下書きのボタンから直して送った → edited。ほか(自分で続ける を含む)→ other
 */
export function resolveReportDraft(taskId: string, reportedAt: string, action: string, reason: string | undefined, fromDraft: number | null, at: string): void {
  const db = getDb();
  const row = db.get<Row>(
    sql`SELECT id, draft FROM clone_drafts WHERE target_kind = 'report' AND task_id = ${taskId} AND target_id = ${reportedAt} AND status = 'pending'`
  );
  if (!row) return;
  const body = parse<ReportDraftBody>(row.draft);
  const text = (reason ?? "").trim();
  // 押して返した物(#1625)は、短い返事が同じなら案のとおり。添えた一言と記号の意味は比べない
  const tapped = action === "reject" && isTapped(text);
  const sameChoice = action === body.action && (action !== "reject" || same(tapped ? firstLine(text) : text, String(body.rejectText ?? "")));
  const status: DraftStatus = sameChoice ? "used" : fromDraft === row.id ? "edited" : "other";
  const label = REPORT_ACTION_LABEL[action] ?? action;
  db.run(sql`UPDATE clone_drafts SET status = ${status}, resolved_at = ${at}, human_choice = ${clip(text ? `${label}: ${replyInWords(text)}` : label)} WHERE id = ${row.id}`);
  // 押すだけで返せるようにしたのに、後から訳を聞くと手間が戻る。押して返した物には、一言の訳も「決め手」の質問も出さない
  if (tapped) db.run(sql`UPDATE clone_drafts SET draft = json_set(draft, '$.tapped', json('true')) WHERE id = ${row.id}`);
}

/**
 * その報告の下書きが、人間の選び方と違ったか(直して送った・ほかの答え)。違った時は下書きの番号、ほかは null(#1439)。
 * 選択肢を押して返した時(#1625)は、違っても null
 * 「完了にする」「取り下げる」は、置き場を変える所(updateTask)が先に下書きを閉じるので、閉じた後の行を読んで決める
 */
export function differedReportDraft(taskId: string, reportedAt: string): number | null {
  return (
    getDb().get<{ id: number }>(
      sql`SELECT id FROM clone_drafts WHERE target_kind = 'report' AND task_id = ${taskId} AND target_id = ${reportedAt} AND status IN ('edited', 'other')
        AND json_extract(draft, '$.tapped') IS NULL`
    )?.id ?? null
  );
}

/**
 * 「完了にする」「取り下げる」「自分で続ける」を数秒の内に取り消した時。同じ報告に戻るので、下書きも選ぶ前に戻す。
 * 一言の訳(#1439)を添えていたら、訳も消し、訳から作った決まりも外す(選び直すので、その訳はもう当たらない)
 */
export function reopenReportDraft(taskId: string, reportedAt: string): void {
  const db = getDb();
  const where = sql`target_kind = 'report' AND task_id = ${taskId} AND target_id = ${reportedAt} AND status IN ('used', 'edited', 'other')`;
  const notes = db.all<{ id: number }>(sql`SELECT reason_note_id AS id FROM clone_drafts WHERE ${where} AND reason_note_id IS NOT NULL`);
  for (const n of notes) db.run(sql`UPDATE clone_notes SET status = 'dropped', updated_at = ${new Date().toISOString()} WHERE id = ${n.id} AND source = 'reply'`);
  db.run(sql`UPDATE clone_drafts SET status = 'pending', resolved_at = NULL, human_choice = NULL, human_reason = NULL, reason_note_id = NULL WHERE ${where}`);
}

/** 人間が秘書の案を消した(#1625)。人間が選ぶ前の案だけ。消した案は作り直さない。消せたら true */
export function dismissDraft(id: number, at: string): boolean {
  return Number(getDb().run(sql`UPDATE clone_drafts SET status = 'dismissed', resolved_at = ${at} WHERE id = ${id} AND status = 'pending'`).changes ?? 0) > 0;
}

/** その報告に付いた、人間が選ぶ前の案の「足した選択肢」。返事の文を作る時に、報告の選択肢に足す */
export function pendingExtras(taskId: string, reportedAt: string): ExtraOption[] {
  const row = getDb().get<Row>(
    sql`SELECT id, draft FROM clone_drafts WHERE target_kind = 'report' AND task_id = ${taskId} AND target_id = ${reportedAt} AND status = 'pending'`
  );
  return row ? parse<ReportDraftBody>(row.draft).extras ?? [] : [];
}

/** 人間がその種類を任せているか(段3)。入れるのは人間だけ(lib/clone/drafts.ts の setKind) */
export function kindEnabled(kind: string): boolean {
  return getDb().get<{ enabled: number }>(sql`SELECT enabled FROM clone_kinds WHERE kind = ${kind}`)?.enabled === 1;
}

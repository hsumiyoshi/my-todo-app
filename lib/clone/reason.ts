/**
 * 秘書の下書きと違う返事に、人間が添える一言の訳(#1439)。
 *
 * - 人間が AI の質問と報告に、秘書の案と違う返事をした時(直して送った・ほかの答え)だけ、画面が欄を出す。書くかは人間が決める(空のまま閉じてよい)
 * - 書いた訳は、下書きの行(clone_drafts.human_reason)と、あなたの言葉の決まり(出どころ reply)に残す。秘書は毎回読み、受付は get_mind で読む
 * - 訳のある返事には、秘書は「決め手は何ですか」の質問を作らない(lib/clone/asks.ts の askDiffs が外す)。
 *   訳を書く前に質問ができていたら、その質問は「今は答えない」にして閉じる(訳が答えになるため)
 * - 人間が「完了にする」などを数秒の内に取り消すと、訳も決まりも外す(lib/clone/outcome.ts の reopenReportDraft)
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { ValidationError } from "../tasks";
import { getAiAliases } from "../aliases";
import { aiDisplayName } from "../aiName";
import { HUMAN_NOTE_TEXT_MAX } from "./chiefRules";
import { addHumanNote, clipLine, oneLine } from "./store";
import { differed, REPORT_ACTION_LABEL, type DraftStatus } from "./outcome";
import { secretRefusal } from "./asks";

/** 一言の訳の長さの上限(字)。一言なので短くする */
export const DRAFT_REASON_MAX = 120;
/** 訳から作る決まりの訳(何の決まりか) */
export const REPLY_NOTE_WHY = "秘書の案と違う返事に添えた訳";
/** 決まりの文で、訳の前に置く印 */
const REASON_MARK = "。訳: ";

type Row = {
  id: number;
  target_kind: string;
  ai: string;
  draft: string;
  status: string;
  human_choice: string | null;
  human_reason: string | null;
  seq: number | null;
  title: string | null;
  qtext: string | null;
};

/**
 * 訳から作る決まりの文。何の返事で、秘書の案は何で、人間は何にしたか、訳は何か。
 * 訳は切らない(人間の言葉)。ほかは短く切り、全体を HUMAN_NOTE_TEXT_MAX に収める
 */
export function replyNoteText(r: Pick<Row, "target_kind" | "ai" | "draft" | "human_choice" | "seq" | "title" | "qtext">, reason: string, who: string): string {
  let body: Record<string, unknown> = {};
  try {
    const v = JSON.parse(r.draft);
    if (v && typeof v === "object") body = v as Record<string, unknown>;
  } catch {
    body = {};
  }
  const isQuestion = r.target_kind === "question";
  const mine = isQuestion
    ? String(body.answer ?? "")
    : `${REPORT_ACTION_LABEL[String(body.action)] ?? String(body.action ?? "")}${typeof body.rejectText === "string" && body.rejectText ? `: ${body.rejectText}` : ""}`;
  const what = isQuestion ? `の質問「${clipLine(r.qtext ?? "", 60)}」` : "の報告";
  const head = `${who}${what}(#${r.seq ?? "?"}「${clipLine(r.title ?? "", 30)}」): 秘書の案「${clipLine(mine, 50)}」ではなく「${clipLine(r.human_choice ?? "", 60)}」にした`;
  const t = oneLine(reason);
  // 「訳:」の印は残し、その前の文だけを切る
  return `${clipLine(head, Math.max(HUMAN_NOTE_TEXT_MAX - t.length - REASON_MARK.length, 1))}${REASON_MARK}${t}`;
}

/**
 * 人間が一言の訳を残す。人間の画面の口(app/api/clone/drafts/[id]/reason)だけが呼ぶ。
 * 残せるのは、下書きと違う返事にした下書きに1回だけ。返すのは、残した訳・作った決まりの番号・閉じた質問の数
 */
export function addDraftReason(id: number, raw: unknown, now = new Date()): { draftId: number; reason: string; noteId: number; closedAsks: number } {
  const db = getDb();
  return db.transaction(() => {
    const r = db.get<Row>(
      sql`SELECT d.id, d.target_kind, d.ai, d.draft, d.status, d.human_choice, d.human_reason, t.seq, t.title, q.text AS qtext
        FROM clone_drafts d LEFT JOIN tasks t ON t.id = d.task_id
        LEFT JOIN questions q ON d.target_kind = 'question' AND q.id = CAST(d.target_id AS INTEGER)
        WHERE d.id = ${id}`
    );
    if (!r) throw new ValidationError("その下書きは見つかりませんでした");
    if (!differed(r.status as DraftStatus)) throw new ValidationError("この返事は、秘書の案と違う返事ではありません(取り消して選び直した時も、こう出ます)。閉じてください");
    if (r.human_reason) throw new ValidationError("この返事の訳は、もう残してあります");
    const reason = typeof raw === "string" ? oneLine(raw) : "";
    if (!reason) throw new ValidationError("訳を書いてください(書かない時は、閉じてください)");
    if (reason.length > DRAFT_REASON_MAX) throw new ValidationError(`訳は${DRAFT_REASON_MAX}字までです`);
    const secret = secretRefusal(reason);
    if (secret) throw new ValidationError(secret);
    const who = aiDisplayName(r.ai.replace(/^ai:/, ""), getAiAliases());
    const note = addHumanNote(replyNoteText(r, reason, who), REPLY_NOTE_WHY, "reply", r.id, now);
    db.run(sql`UPDATE clone_drafts SET human_reason = ${reason}, reason_note_id = ${note.id} WHERE id = ${r.id}`);
    // 訳を書く前にできていた「決め手は何ですか」の質問は、訳が答えなので閉じる
    const closed = db.run(
      sql`UPDATE clone_asks SET status = 'dismissed', answered_at = ${now.toISOString()} WHERE about = ${`draft:${r.id}`} AND status = 'open'`
    ).changes;
    return { draftId: r.id, reason, noteId: note.id, closedAsks: closed };
  });
}

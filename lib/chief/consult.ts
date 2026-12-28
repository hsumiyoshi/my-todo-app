/**
 * 秘書が、止まっているタスクの訳を担当の AI に聞く(#1754)。
 *
 * - 夕方(17時)から、毎時の仕事が聞く。1日に3件まで。同じタスクは3日あける。1回目の問いは決まった文なので、Claude API を使わない
 * - 聞く口は start_session の consults、答える口は answer_secretary。タスクのコメントにはしない。
 *   コメントにすると、人間への知らせが増え、タスクが動いた事にも見える
 * - 往復は2回まで。2回目は、朝の報告を作る回(lib/clone/run.ts の stall)が、足りない所を1つだけ聞く
 * - 聞く相手は、タスクの担当の AI。人間の担当の物は、いちばん新しく書いた AI(無ければ、起票した AI)。
 *   タスクを読まない AI(lib/taskless.ts)には聞かない。相手がいない物は、記録だけから見立てる
 * - 同じ口で、今夜の順番(#1759)の下ごしらえも頼む(kind が prep)。答えは、選ぶだけの形か、最初の一歩。止まった訳を聞く往復とは、数も日数も別に数える
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { getTask, ValidationError, type Task } from "../tasks";
import { aiFamilyRoot, getAiAliases } from "../aliases";
import { isTaskless } from "../taskless";
import { hasMoney, hasSecret } from "../clone/chiefRules";
import { tokyoDay } from "../chat/time";
import {
  CONSULT_ANSWER_MAX,
  CONSULT_HOUR,
  CONSULT_QUESTION_MAX,
  CONSULT_ROUNDS,
  CONSULT_SPACING_DAYS,
  CONSULT_WAIT_MS,
  CONSULTS_PER_DAY,
} from "./stallRules";
import type { Stalled } from "./stall";
import { parsePrepAnswer, PREP_HOW, readPrepAnswer } from "../evening/prepAnswer";
import { PREP_WAIT_DAYS, type PrepAnswer } from "../evening/rules";

export type ConsultKind = "stall" | "prep";

export interface Consult {
  id: number;
  taskId: string;
  /** 聞いた相手(受付の AI。頭の ai: は付けない) */
  aiId: string;
  round: number;
  question: string;
  askedAt: string;
  answer: string | null;
  answeredBy: string | null;
  answeredAt: string | null;
  /** stall = 止まった訳を聞く / prep = 今夜の順番の下ごしらえ */
  kind: ConsultKind;
  /** 下ごしらえの答え(選ぶだけの形か、最初の一歩) */
  prep: PrepAnswer | null;
}

type Row = {
  id: number;
  task_id: string;
  ai_id: string;
  round: number;
  question: string;
  asked_at: string;
  answer: string | null;
  answered_by: string | null;
  answered_at: string | null;
  kind: string;
  decision: string | null;
};
const toConsult = (r: Row): Consult => ({
  id: r.id,
  taskId: r.task_id,
  aiId: r.ai_id,
  round: r.round,
  question: r.question,
  askedAt: r.asked_at,
  answer: r.answer,
  answeredBy: r.answered_by,
  answeredAt: r.answered_at,
  kind: r.kind === "prep" ? "prep" : "stall",
  prep: readPrepAnswer(r.decision),
});

const rootId = (id: string) => aiFamilyRoot(id.startsWith("ai:") ? id : `ai:${id}`).slice(3);
/** 呼び名のある AI だけに聞く(名前の分からない AI は、もう動いていない事がある) */
const askable = (id: string | null | undefined): string | null => {
  if (!id) return null;
  const root = rootId(id);
  return !isTaskless(root) && getAiAliases()[root] ? root : null;
};

/** そのタスクの担当の AI。担当 → 占有・報告した AI → いちばん新しく書いた AI → 起票した AI の順に見る */
export function linkedAi(t: Pick<Task, "id" | "assigneeType" | "assigneeId" | "claimedBy" | "createdBy">): string | null {
  const named = t.assigneeType === "ai" ? askable(t.assigneeId) : null;
  if (named) return named;
  const claimed = t.claimedBy?.startsWith("ai:") ? askable(t.claimedBy) : null;
  if (claimed) return claimed;
  const wrote = getDb().all<{ actor: string }>(
    sql`SELECT actor, MAX(id) AS last FROM activity_log WHERE task_id = ${t.id} AND action = 'comment' AND actor LIKE 'ai:%' GROUP BY actor ORDER BY last DESC`
  );
  for (const w of wrote) {
    const id = askable(w.actor);
    if (id) return id;
  }
  return t.createdBy.startsWith("ai:") ? askable(t.createdBy) : null;
}

/** 1回目の決まった問い */
export function firstQuestion(s: Pick<Stalled, "line">): string {
  return `止まっています(${s.line})。1) 何で止まっていますか。2) 何が有れば進みますか。`;
}

/** そのタスクに、止まった訳を聞いた事(古い順)。since より後の物だけ */
export function consultsOf(taskId: string, since = ""): Consult[] {
  return getDb().all<Row>(sql`SELECT * FROM chief_consults WHERE task_id = ${taskId} AND kind = 'stall' AND asked_at >= ${since} ORDER BY id`).map(toConsult);
}

/** 今の往復(3日の内に聞いた事)が始まった時刻 */
export const consultWindow = (now: Date) => new Date(now.getTime() - CONSULT_SPACING_DAYS * 86_400_000).toISOString();

function ask(taskId: string, aiId: string, round: number, question: string, now: Date, kind: ConsultKind = "stall"): Consult {
  const id = getDb().get<{ id: number }>(
    sql`INSERT INTO chief_consults (task_id, ai_id, round, question, asked_at, kind) VALUES (${taskId}, ${aiId}, ${round}, ${question}, ${now.toISOString()}, ${kind}) RETURNING id`
  )!.id;
  return toConsult(getDb().get<Row>(sql`SELECT * FROM chief_consults WHERE id = ${id}`)!);
}

const tokyoHour = (d: Date) => Number(d.toLocaleString("en-US", { timeZone: "Asia/Tokyo", hour: "2-digit", hourCycle: "h23" }));

/**
 * 夕方の1回目の問い。聞く順の高い物から、1日に3件まで。聞いた物を返す。
 * 人間の番の物を先に聞く。答えが載る朝の報告は、人間の番の物だけのため。AI だけで進む物は、空いた分で聞く(聞かれた AI が動くきっかけになる)
 */
export function askConsults(stalled: Stalled[], now = new Date()): Consult[] {
  if (tokyoHour(now) < CONSULT_HOUR) return [];
  const since = consultWindow(now);
  const today = tokyoDay(now);
  const recent = getDb().all<Row>(sql`SELECT * FROM chief_consults WHERE kind = 'stall' AND asked_at >= ${since}`).map(toConsult);
  let left = CONSULTS_PER_DAY - recent.filter((c) => c.round === 1 && tokyoDay(new Date(c.askedAt)) === today).length;
  const out: Consult[] = [];
  for (const s of [...stalled.filter((x) => x.turn === "human"), ...stalled.filter((x) => x.turn === "ai")]) {
    if (left <= 0) break;
    // 人間の答え・検収を待つ物は、AI に聞いても「待っています」としか返らない
    if (s.task.status === "waiting" || s.task.reportedAt || recent.some((c) => c.taskId === s.task.id)) continue;
    const ai = linkedAi(s.task);
    if (!ai) continue;
    out.push(ask(s.task.id, ai, 1, firstQuestion(s), now));
    left--;
  }
  return out;
}

/** 2回目の問い(朝の回が書く)。1回目に答えがあり、まだ2回目を聞いていない物だけ。聞けない時は訳を返す */
export function askAgain(taskId: string, question: unknown, now = new Date()): { consult: Consult } | { error: string } {
  const text = typeof question === "string" ? question.replace(/\s+/g, " ").trim() : "";
  if (!text) return { error: "問いを書いてください" };
  if (text.length > CONSULT_QUESTION_MAX) return { error: `問いは${CONSULT_QUESTION_MAX}字までです(今 ${text.length}字)` };
  if (hasSecret(text) || hasMoney(text)) return { error: "問いに、お金の額や秘密を書かないでください" };
  const list = consultsOf(taskId, consultWindow(now));
  const last = list.at(-1);
  if (!last?.answer) return { error: "1回目の答えがまだありません" };
  if (last.round >= CONSULT_ROUNDS) return { error: `聞くのは${CONSULT_ROUNDS}回までです` };
  return { consult: ask(taskId, last.aiId, last.round + 1, text, now) };
}

const prepWindow = (now: Date) => new Date(now.getTime() - PREP_WAIT_DAYS * 86_400_000).toISOString();

/** 下ごしらえを頼む(#1759)。まだ答えの無い前の頼みは、新しい頼みに替える */
export function askPrep(taskId: string, aiId: string, question: string, now = new Date()): Consult {
  getDb().run(sql`DELETE FROM chief_consults WHERE task_id = ${taskId} AND kind = 'prep' AND answered_at IS NULL`);
  return ask(taskId, aiId, 1, question, now, "prep");
}

/** そのタスクの、いちばん新しい下ごしらえ。頼んでから7日を過ぎた物は、無い物として扱う */
export function lastPrep(taskId: string, now = new Date()): Consult | null {
  const r = getDb().get<Row>(sql`SELECT * FROM chief_consults WHERE task_id = ${taskId} AND kind = 'prep' AND asked_at >= ${prepWindow(now)} ORDER BY id DESC LIMIT 1`);
  return r ? toConsult(r) : null;
}

/** 頼んだ下ごしらえを取り消す(人間が「考えが要る」を元に戻した時)。もう答えがあれば残す */
export const withdrawPrep = (id: number): void => void getDb().run(sql`DELETE FROM chief_consults WHERE id = ${id} AND kind = 'prep' AND answered_at IS NULL`);

/** 答えを待っている問い(その AI あて)。開いているタスクの、36時間(下ごしらえは7日)の内の物だけ */
export function openConsultsFor(actor: string, now = new Date()): Consult[] {
  if (!actor.startsWith("ai:")) return [];
  const since = new Date(now.getTime() - CONSULT_WAIT_MS).toISOString();
  return getDb()
    .all<Row>(
      sql`SELECT c.* FROM chief_consults c JOIN tasks t ON t.id = c.task_id
        WHERE c.answered_at IS NULL AND c.asked_at >= CASE c.kind WHEN 'prep' THEN ${prepWindow(now)} ELSE ${since} END AND c.ai_id = ${rootId(actor)} AND t.status NOT IN ('done', 'archived') ORDER BY c.id`
    )
    .map(toConsult);
}

export interface ConsultView {
  id: number;
  seq: number | null;
  title: string;
  round: number;
  question: string;
  askedAt: string;
  /** 下ごしらえの頼み(#1759)だけに付く、印と答え方 */
  kind?: "prep";
  how?: string;
}

/** start_session の consults */
export function consultsForAi(actor: string, now = new Date()): ConsultView[] {
  return openConsultsFor(actor, now).map((c) => {
    const t = getTask(c.taskId)!;
    return { id: c.id, seq: t.seq, title: t.title, round: c.round, question: c.question, askedAt: c.askedAt, ...(c.kind === "prep" ? { kind: "prep" as const, how: PREP_HOW } : {}) };
  });
}

/** 秘書の問いに答える(聞かれた AI と、その作業用の子だけ)。1つの問いに1回だけ。下ごしらえの頼みには、prep(選ぶだけの形か最初の一歩)も要る */
export function answerConsult(id: unknown, answer: unknown, actor: string, now = new Date(), prep?: unknown): Consult {
  const db = getDb();
  const row = typeof id === "number" ? db.get<Row>(sql`SELECT * FROM chief_consults WHERE id = ${id}`) : undefined;
  if (!row || !actor.startsWith("ai:") || rootId(actor) !== row.ai_id) throw new ValidationError("あなたあての秘書の問いに、その番号はありません。start_session の consults の id を渡してください");
  if (row.answered_at) throw new ValidationError("その問いには、もう答えています");
  const text = typeof answer === "string" ? answer.trim() : "";
  if (!text) throw new ValidationError("答え(answer)を書いてください");
  if (text.length > CONSULT_ANSWER_MAX) throw new ValidationError(`答えは${CONSULT_ANSWER_MAX}字までです(今 ${text.length}字)`);
  if (hasSecret(text)) throw new ValidationError("答えに、パスワード・カード番号・口座番号・鍵を書かないでください");
  const decision = row.kind === "prep" ? JSON.stringify(parsePrepAnswer(prep)) : null;
  db.run(sql`UPDATE chief_consults SET answer = ${text}, answered_by = ${actor}, answered_at = ${now.toISOString()}, decision = ${decision} WHERE id = ${row.id}`);
  return toConsult(db.get<Row>(sql`SELECT * FROM chief_consults WHERE id = ${row.id}`)!);
}

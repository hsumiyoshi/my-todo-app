/**
 * 朝の報告(#1754)の下書き。秘書の回(lib/clone/run.ts の種類 stall)に渡す文を作り、返ってきた案を確かめる。
 *
 * - 渡す物: 聞く順の高い候補(多くて8件)の、数えて分かる訳・後ろで待つ物・説明・コメント・担当の AI に聞いた答え・前の報告の答え
 * - 受け取る物: 多くて3件の、訳の見立て・案(5つから1つ)・5分の一歩・AI がする事。足りない所は、担当の AI にもう1回だけ聞ける
 * - 確かめる物: 候補の番号か・長さ・お金の額・秘密・合流先が開いているか・AI に任せない事(送る・払う・公開・家族への連絡)を書いていないか
 */
import { getDb } from "../db";
import { sql } from "drizzle-orm";
import { getTask, ValidationError, type Task } from "../tasks";
import { rowsBySeq } from "../gist";
import { dependentsOf } from "../deps";
import { STATUS_LABEL_JA } from "../labels";
import { getAiAliases } from "../aliases";
import { aiDisplayName } from "../aiName";
import { nowLabel } from "../chat/time";
import { checkLine } from "../chat/chief";
import { ASSIGNEES } from "../chat/store";
import { decisionsSection } from "../clone/digest";
import { listWants, noteLine, promptNotes, WEIGHT_LABEL } from "../clone/store";
import { askAgain, consultsOf, consultWindow, linkedAi } from "./consult";
import { contactsFamily, familyMatter } from "./family";
import { pastItems, saveReport, type StallItem, type StallPick, type StallQueue } from "./stallReport";
import type { Stalled } from "./stall";
import { awaitsAi } from "../reach";
import { MEMO_BY } from "../sendRules";
import { isPenned, PEN_FOR_SELF } from "../pen";
import { isStallPlan, STALL_AI_PART_MAX, STALL_CANDIDATES, STALL_PLAN_LABEL, STALL_SHOWN, STALL_STEP_MAX, STALL_WHY_MAX } from "./stallRules";

/** 1件の説明・コメントの1つを渡す長さ(字) */
export const STALL_TEXT_READ = 600;
const COMMENT_READ = 220;
const COMMENTS_READ = 4;
/** 形の違う案をこの回数まで直させる。その後は、形の合う物だけを受け取る(同じ所で費用を重ねない) */
export const STALL_FIXES_MAX = 2;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const list = (items: string[], empty: string) => (items.length ? items.map((s) => `- ${s}`).join("\n") : empty);

const who = (actor: string) => (actor === "human" ? "人間" : actor === "chief" ? "あなた" : actor === "system" ? "アプリ" : aiDisplayName(actor.replace(/^ai:/, ""), getAiAliases()));

/** 新しいコメント(アプリの覚え書きは除く)。人間の自分用の覚え書きは、AI への頼みと取り違えないように分けて書く(#1792) */
function comments(taskId: string): string[] {
  const rows = getDb().all<{ actor: string; action: string; detail: string | null; created_at: string }>(
    sql`SELECT actor, action, detail, created_at FROM activity_log WHERE task_id = ${taskId} AND action IN ('comment', 'memo') AND actor <> 'system' ORDER BY id DESC LIMIT 12`
  );
  return rows
    .flatMap((c) => {
      try {
        const d = JSON.parse(c.detail ?? "{}") as { text?: unknown; kind?: string };
        const text = flat(String(d.text ?? ""));
        return text && d.kind !== "note" && d.kind !== "read" ? [`${nowLabel(new Date(c.created_at))} ${c.action === "memo" ? MEMO_BY : isPenned(d) ? PEN_FOR_SELF : who(c.actor)}: ${clip(text, COMMENT_READ)}`] : [];
      } catch {
        return [];
      }
    })
    .slice(0, COMMENTS_READ);
}

const OUTCOME: Record<string, string> = { used: "人間が案のボタンを押した", replied: "人間が返事を書いた", wrong: "人間が「もう聞かない」を押した" };
const pastLine = (p: StallItem) =>
  [
    `${p.day} の報告`,
    p.plan ? `案: ${STALL_PLAN_LABEL[p.plan]}` : "案なし",
    p.outcome ? `${OUTCOME[p.outcome]}${p.reply ? `「${clip(flat(p.reply), 120)}」` : ""}` : "人間は答えていない",
  ].join(" / ");

const openQuestion = (taskId: string) =>
  getDb().get<{ text: string }>(sql`SELECT text FROM questions WHERE task_id = ${taskId} AND answered_at IS NULL ORDER BY id DESC LIMIT 1`)?.text ?? null;

function section(s: Stalled, now: Date): string {
  const t = s.task;
  const ai = linkedAi(t);
  const aiKey = Object.entries(ASSIGNEES).find(([, id]) => id && id === ai)?.[0];
  const behind = dependentsOf(t.id).filter((d) => d.status !== "done" && d.status !== "archived");
  const consults = consultsOf(t.id, consultWindow(now));
  const question = t.status === "waiting" ? openQuestion(t.id) : null;
  const said = comments(t.id);
  const waiting = awaitsAi(t);
  const past = pastItems(t.id, 3);
  const sub = (title: string, items: string[]) => (items.length ? [`${title}:`, ...items.map((x) => `  - ${x}`)] : []);
  return [
    `### #${t.seq} ${clip(flat(t.title), 100)}`,
    `- 止まっている印(アプリが数えた): ${s.line}`,
    `- 状態: ${STATUS_LABEL_JA[t.status] ?? t.status} / 担当: ${t.assigneeType === "ai" ? "AI" : "人間"} / 次に動くのは: 人間`,
    ...(t.scheduledDate || t.dueDate ? [`- 日付: ${[t.scheduledDate ? `予定日 ${t.scheduledDate}` : "", t.dueDate ? `締切 ${t.dueDate}` : ""].filter(Boolean).join(" / ")}`] : []),
    ...(s.plan ? [`- 計画: ${clip(flat(s.plan.title), 60)}(タスク${s.plan.total}件のうち${s.plan.done}件が済み)`] : []),
    ...(t.purpose ? [`- 目的: ${t.purpose}`] : []),
    ...(familyMatter(t) ? ["- 家族と決める事。家族への連絡は、人間がする"] : []),
    ...(s.progress.materials ? [`- 最後に進んだ後に、AI が材料を${s.progress.materials}回足した`] : []),
    `- 担当の AI: ${ai ? `${who(ai)}${aiKey ? `(ai_to は ${aiKey})` : ""}` : "(いません)"}`,
    ...(question ? [`- 答えていない AI の質問がある: ${clip(flat(question), 200)}`] : []),
    // 人間は書いたのに、AI が返していない。足りないのは人間の一歩でなく、AI の返事(#1775)
    ...(waiting ? [`- 人間が ${nowLabel(new Date(waiting.at))} に書いた「${clip(flat(waiting.text), 120)}」に、AI がまだ返していない(案は nudge)`] : []),
    ...sub("後ろで待つ物", behind.slice(0, 5).map((d) => `#${d.seq} ${clip(flat(d.title), 60)}`)),
    `説明: ${clip(flat(t.description ?? "") || "(ありません)", STALL_TEXT_READ)}`,
    ...(t.acceptance ? [`終わりの条件: ${clip(flat(t.acceptance), 200)}`] : []),
    ...(t.steps.length ? [`手順: ${clip(t.steps.map((x, i) => `${i + 1}. ${flat(x)}`).join(" "), 300)}`] : []),
    ...sub("新しいコメント(新しい順)", said),
    ...sub(
      "担当の AI に聞いた事",
      consults.map((c) => `${c.round}回目「${c.question}」→ ${c.answer ? `「${flat(c.answer)}」` : "まだ答えがない"}`)
    ),
    ...sub("前にあなたが聞いた時", past.map(pastLine)),
  ].join("\n");
}

/** この回で見る候補(聞く順に8件) */
export const stallCandidates = (q: StallQueue): Stalled[] => q.ask.slice(0, STALL_CANDIDATES);

/** 回の最初の発言 */
export function stallContext(now: Date, candidates: Stalled[]): string {
  const decided = listWants("decided");
  const notes = promptNotes();
  return [
    `【アプリ】今は ${nowLabel(now)} です。止まっているタスクから、きょう人間に聞く物を選び、進め方の案を作る回です(propose_stall)。`,
    "",
    `## 止まっているタスク(${candidates.length}件。急ぐ物から順)`,
    "",
    candidates.map((s) => section(s, now)).join("\n\n"),
    "",
    `## 決めたやりたい事(人間が決めた物。${decided.length}件)`,
    list(
      decided.map((w) => `${WEIGHT_LABEL[w.weight]}: ${w.text}`),
      "(まだありません)"
    ),
    "",
    `## 自分の決まり(人間が採った物。必ず従う。${notes.length}件)`,
    list(notes.map(noteLine), "(ありません)"),
    "",
    decisionsSection(now),
  ].join("\n");
}

/** AI に任せない事を「AI がする事」に書いた文。下書き・調べ物は当たらない */
const HUMAN_WORK =
  /(?:送る|送って|送信(?:する|して)|投稿(?:する|して)|公開(?:する|して)|支払(?:う|って)|払(?:う|って)|振り?込(?:む|んで)|購入(?:する|して)|買(?:う|って)|注文(?:する|して)|予約(?:する|して)|契約(?:する|して)|解約(?:する|して)|申し?込(?:む|んで)|消す|消して|削除(?:する|して)|電話(?:する|して)|連絡(?:する|して)|本番に(?:出す|出して|反映)|デプロイ)/;

/** 「AI の返事が無い」と読める訳(#1775) */
const AI_OWES = /(?:AI|担当)[^。]{0,20}(?:返事|返信|案内|答え|回答|報告)[^。]{0,12}(?:無い|ない|まだ|待ち|待って|見当たら)/;

type Raw = { seq?: unknown; why?: unknown; plan?: unknown; step?: unknown; ai_part?: unknown; ai_to?: unknown; merge_into?: unknown };

function checkItem(raw: Raw, by: Map<number, Stalled>, now: Date): StallPick {
  const s = typeof raw.seq === "number" ? by.get(raw.seq) : undefined;
  if (!s) throw new ValidationError("一覧に無い番号です。");
  if (!isStallPlan(raw.plan)) throw new ValidationError("案(plan)は、決まった6つから選んでください。");
  const plan = raw.plan;
  const why = checkLine(raw.why, "訳(why)", STALL_WHY_MAX);
  const step = checkLine(raw.step, "あなたの分(step)", STALL_STEP_MAX);
  const part = typeof raw.ai_part === "string" ? raw.ai_part.trim() : "";
  const wantsAi = plan === "go" || plan === "split" || plan === "nudge";
  const aiPart = part && wantsAi ? checkLine(part, "AI がする事(ai_part)", STALL_AI_PART_MAX) : null;
  if (plan === "split" && !aiPart) throw new ValidationError("AI の分を切り出す時は、AI に渡す分(ai_part)を書いてください。");
  if (plan === "nudge" && !aiPart) throw new ValidationError("AI に返事を頼む時は、何を返してほしいか(ai_part)を書いてください。");
  // 訳と案をつなぐ(#1775)。足りないのが AI の返事なら、人間の仕事を分けても進まない
  if ((plan === "go" || plan === "split") && (awaitsAi(s.task) || AI_OWES.test(why))) throw new ValidationError("AI の返事を待って止まっています。案は nudge(AI に返事を頼む)にしてください。");
  if (plan === "nudge" && s.task.status === "waiting") throw new ValidationError("AI の質問に、人間が答える番です。返事を頼む案(nudge)は選べません。");
  if (aiPart && contactsFamily(aiPart)) throw new ValidationError("家族への連絡は人間がします。AI がする事は、調べ物か下書きまでにしてください。");
  if (aiPart && HUMAN_WORK.test(aiPart)) throw new ValidationError("送る・払う・予約・公開・消す事は人間がします。AI がする事は、調べ物か下書きまでにしてください。");
  const to = typeof raw.ai_to === "string" && raw.ai_to in ASSIGNEES ? ASSIGNEES[raw.ai_to as keyof typeof ASSIGNEES] : null;
  // 頼む相手を書かなかった時は、担当の AI にする
  const aiId = aiPart ? (to ?? linkedAi(s.task)) : null;
  if (aiPart && !aiId) throw new ValidationError("AI がする事を頼む相手(ai_to)を選んでください。");
  let into: Task | null = null;
  if (plan === "merge") {
    into = typeof raw.merge_into === "number" ? getTask(rowsBySeq([raw.merge_into])[0]?.id ?? "") : null;
    if (!into || into.id === s.task.id || into.status === "done" || into.status === "archived" || into.recur) throw new ValidationError("合流する先(merge_into)は、開いている別のタスクの番号にしてください。");
  }
  return { s, why, plan, step, aiPart, aiId, intoId: into?.id ?? null, asked: consultsOf(s.task.id, consultWindow(now)).some((c) => !!c.answer) };
}

export interface StallAccepted {
  content: string;
  isError: boolean;
  done: boolean;
  /** 載せたタスクの番号 */
  shown?: number[];
  /** 担当の AI にもう1回聞いた数 */
  asked?: number;
}

/**
 * propose_stall の答えを確かめて、今日の報告を残す。形の違う物があれば、訳を返して直させる。
 * fixes は、もう直させた回数。STALL_FIXES_MAX を超えたら、形の合う物だけを受け取る
 */
export function acceptStall(input: unknown, q: StallQueue, runId: number, fixes: number, now = new Date()): StallAccepted {
  const f = (input && typeof input === "object" ? input : {}) as { items?: unknown; ask_more?: unknown };
  const raws = Array.isArray(f.items) ? (f.items as Raw[]) : [];
  const by = new Map(stallCandidates(q).map((s) => [s.task.seq!, s]));
  const picks: StallPick[] = [];
  const errors: string[] = [];
  if (!raws.length) errors.push("きょう聞く物を、1件は選んでください。");
  if (raws.length > STALL_SHOWN) errors.push(`選ぶのは${STALL_SHOWN}件までです。`);
  for (const raw of raws.slice(0, STALL_SHOWN)) {
    try {
      const p = checkItem(raw ?? {}, by, now);
      if (picks.some((x) => x.s === p.s)) throw new ValidationError("同じ番号を2回選んでいます。");
      picks.push(p);
    } catch (e) {
      if (!(e instanceof ValidationError)) throw e;
      errors.push(`#${String(raw?.seq ?? "?")}: ${e.message}`);
    }
  }
  if (errors.length && (fixes < STALL_FIXES_MAX || !picks.length)) {
    return { content: `${errors.join("\n")}\n直して、propose_stall をもう一度呼んでください。`, isError: true, done: false };
  }
  if (!saveReport(q, picks, { runId, note: null }, now)) return { content: "今日の報告は、もうありました。", isError: false, done: true, shown: [], asked: 0 };
  let asked = 0;
  for (const m of (Array.isArray(f.ask_more) ? f.ask_more : []).slice(0, STALL_SHOWN) as { seq?: unknown; question?: unknown }[]) {
    const s = typeof m?.seq === "number" ? by.get(m.seq) : undefined;
    if (s && getTask(s.task.id) && "consult" in askAgain(s.task.id, m.question, now)) asked++;
  }
  return { content: `受け取りました。${picks.length}件を、朝の報告に出します。`, isError: false, done: true, shown: picks.map((p) => p.s.task.seq!), asked };
}

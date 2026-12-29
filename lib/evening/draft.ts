/**
 * 今夜の順番(#1759)の下書き。秘書の回(lib/clone/run.ts の種類 evening)に渡す文を作り、返ってきた順番を確かめる。
 *
 * - 渡す物: 今夜できる候補(多くて40件)の、日付・後ろで待つ数・手順・説明・最後のコメント・前の晩の様子、
 *   人間が「これを先にやる」を押した物、決めたやりたい事、自分の決まり
 * - 受け取る物: 候補の全部の見分け(手を動かす・考えが要る・AI に答える・返事・昼の物)と、やる順・分・訳・最初の一歩
 * - 考えないと進まない物は、担当の AI に下ごしらえを頼む(1日に3件まで。lib/chief/consult.ts の askPrep)
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { getTask, ValidationError } from "../tasks";
import { STATUS_LABEL_JA } from "../labels";
import { nowLabel } from "../chat/time";
import { checkLine } from "../chat/chief";
import { decisionsSection } from "../clone/digest";
import { listWants, noteLine, promptNotes, WEIGHT_LABEL } from "../clone/store";
import { runningPlans } from "../plans";
import { planAddDays } from "../monthPlan";
import { askPrep, lastPrep } from "../chief/consult";
import { plainPick, prepAi, saveOrder, type EveningPick } from "./order";
import type { PoolTask } from "./pool";
import { MEMO_BY } from "../sendRules";
import { isPenned, PEN_FOR_SELF } from "../pen";
import { cleanMinutes, EVENING_DEFAULT_MIN, EVENING_FIRST_MAX, EVENING_PREPS_PER_DAY, EVENING_REPLY_MIN, EVENING_WHY_MAX, isEveningKind, PREP_QUESTION_MAX } from "./rules";

const TEXT_READ = 260;
const COMMENT_READ = 160;
/** 前の晩の様子を見る日数 */
const PAST_DAYS = 14;
/** 形の違う答えを直させる回数。その後は、形の合う物だけを受け取る */
export const EVENING_FIXES_MAX = 2;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const list = (items: string[], empty: string) => (items.length ? items.map((s) => `- ${s}`).join("\n") : empty);
const localDay = (d: Date) => d.toLocaleDateString("sv-SE");

function lastComment(taskId: string): string | null {
  const rows = getDb().all<{ actor: string; action: string; detail: string | null }>(
    sql`SELECT actor, action, detail FROM activity_log WHERE task_id = ${taskId} AND action IN ('comment', 'memo') AND actor <> 'system' ORDER BY id DESC LIMIT 4`
  );
  for (const r of rows) {
    try {
      const d = JSON.parse(r.detail ?? "{}") as { text?: unknown; kind?: string; pen?: unknown };
      const text = flat(String(d.text ?? ""));
      if (text && d.kind !== "note" && d.kind !== "read") return `${r.action === "memo" ? MEMO_BY : isPenned(d) ? PEN_FOR_SELF : r.actor === "human" ? "人間" : "AI"}: ${clip(text, COMMENT_READ)}`;
    } catch {
      // 壊れた記録は飛ばす
    }
  }
  return null;
}

/** 前の晩の様子(この14日)。何回載せたか・やらなかったか・止まったか */
function past(taskId: string, day: string): string | null {
  const rows = getDb().all<{ state: string | null; kind: string; moved: number }>(
    sql`SELECT state, kind, moved FROM evening_items WHERE task_id = ${taskId} AND day < ${day} AND day >= ${planAddDays(day, -PAST_DAYS)}`
  );
  if (!rows.length) return null;
  const n = (f: (r: (typeof rows)[number]) => boolean) => rows.filter(f).length;
  return [
    `${rows.length}晩載せた`,
    n((r) => r.state === "done") ? `${n((r) => r.state === "done")}晩は手を付けて済ませた` : "",
    n((r) => r.state === "later") ? `「今夜はやらない」が${n((r) => r.state === "later")}回` : "",
    n((r) => !!r.moved) ? `人間が先にした事が${n((r) => !!r.moved)}回` : "",
  ]
    .filter(Boolean)
    .join("・");
}

/** 下ごしらえの様子。使える答えがあれば、選ぶだけの物になっている */
function prepLine(taskId: string, now: Date): string | null {
  const c = lastPrep(taskId, now);
  if (!c) return null;
  if (!c.answeredAt) return "AI に下ごしらえを頼んである(まだ答えがない)";
  const used = getDb().get(sql`SELECT 1 AS n FROM evening_items WHERE task_id = ${taskId} AND state = 'done' AND state_at > ${c.answeredAt} LIMIT 1`);
  if (used) return null;
  return `AI の下ごしらえが済んだ: ${c.prep?.decision ? `「${c.prep.decision.ask}」を選ぶだけ` : `最初の一歩「${c.prep?.first}」`}`;
}

function section(p: PoolTask, day: string, planOf: Map<string, string>, now: Date): string {
  const t = p.task;
  const state = p.waits === "question" ? "AI の質問に、人間が答える番" : p.waits === "report" ? "AI の報告を、人間が受け取る番" : `${STATUS_LABEL_JA[t.status] ?? t.status}(人間の担当)`;
  const said = lastComment(t.id);
  const before = past(t.id, day);
  const prep = prepLine(t.id, now);
  return [
    `### #${t.seq} ${clip(flat(t.title), 90)}`,
    [
      state,
      t.scheduledDate ? `予定日 ${t.scheduledDate}` : "",
      t.dueDate ? `締切 ${t.dueDate}` : "",
      t.priority !== null ? `P${t.priority}` : "",
      t.estimateMin ? `見積 ${t.estimateMin}分` : "",
      p.behind ? `後ろで${p.behind}件が待つ` : "",
      p.today ? "人間が「今日やる」の旗を付けた" : "",
      p.daily ? "毎日の物(手を動かす物の後に置く)" : "",
    ]
      .filter(Boolean)
      .join(" / "),
    ...(planOf.has(t.id) ? [`計画: ${clip(flat(planOf.get(t.id)!), 60)}`] : []),
    ...(t.purpose ? [`目的: ${t.purpose}`] : []),
    ...(t.steps.length ? [`手順: ${clip(t.steps.map((x, i) => `${i + 1}. ${flat(x)}`).join(" "), 200)}`] : []),
    ...(t.description ? [`説明: ${clip(flat(t.description), TEXT_READ)}`] : []),
    ...(said ? [`最後のコメント ${said}`] : []),
    ...(before ? [`前の晩: ${before}`] : []),
    ...(prep ? [prep] : []),
  ].join("\n");
}

/** 人間が「これを先にやる」を押した物(新しい順)。並べ方の手本にする */
function movedFirst(): string[] {
  return getDb()
    .all<{ day: string; seq: number | null; title: string }>(
      sql`SELECT i.day, t.seq, t.title FROM evening_items i JOIN tasks t ON t.id = i.task_id WHERE i.moved = 1 ORDER BY i.day DESC, i.id DESC LIMIT 10`
    )
    .map((r) => `${r.day}: #${r.seq} ${clip(flat(r.title), 60)}`);
}

/** 回の最初の発言 */
export function eveningContext(now: Date, candidates: PoolTask[]): string {
  const day = localDay(now);
  const decided = listWants("decided");
  const notes = promptNotes();
  const planOf = new Map<string, string>();
  for (const p of runningPlans()) for (const s of p.steps) if (!planOf.has(s.id)) planOf.set(s.id, p.title);
  return [
    `【アプリ】今は ${nowLabel(now)} です。今夜(20:00〜23:45)の順番を作る回です(propose_evening)。`,
    "",
    `## 今夜できる物(${candidates.length}件。日付と旗から見た、急ぐ物の順)`,
    "",
    candidates.map((p) => section(p, day, planOf, now)).join("\n\n"),
    "",
    "## 人間が「これを先にやる」を押した物(並べ方の手本)",
    list(movedFirst(), "(まだありません)"),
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

type Raw = { seq?: unknown; kind?: unknown; minutes?: unknown; why?: unknown; first?: unknown; ask?: unknown };

function checkItem(raw: Raw, p: PoolTask): { pick: EveningPick; ask: string | null } {
  if (!isEveningKind(raw.kind)) throw new ValidationError("見分け(kind)は、決まった5つから選んでください。");
  let kind = raw.kind;
  if (!p.waits && (kind === "pick" || kind === "reply")) throw new ValidationError("人間の担当の物です。hands・think・day から選んでください。");
  // AI の質問・報告が来ている物は、AI がもう調べた後。下ごしらえは要らない
  if (p.waits && kind === "think") kind = "pick";
  const shown = kind === "hands" || kind === "think" || kind === "pick";
  return {
    pick: {
      taskId: p.task.id,
      kind,
      minutes: cleanMinutes(raw.minutes, kind === "reply" ? EVENING_REPLY_MIN : EVENING_DEFAULT_MIN),
      why: shown ? checkLine(raw.why, "訳(why)", EVENING_WHY_MAX) : null,
      first: kind === "hands" ? checkLine(raw.first, "最初の一歩(first)", EVENING_FIRST_MAX) : null,
    },
    ask: kind === "think" ? checkLine(raw.ask, "AI に頼む事(ask)", PREP_QUESTION_MAX) : null,
  };
}

export interface EveningAccepted {
  content: string;
  isError: boolean;
  done: boolean;
  /** 順番に入れた数・AI に頼んだ下ごしらえの数 */
  count?: number;
  preps?: number;
}

/**
 * propose_evening の答えを確かめて、今夜の順番を残す。形の違う物があれば、訳を返して直させる。
 * fixes は、もう直させた回数。EVENING_FIXES_MAX を超えたら、形の合う物だけを受け取り、残りは数えて分かる事で終わりに並べる
 */
export function acceptEvening(input: unknown, candidates: PoolTask[], runId: number, fixes: number, now = new Date()): EveningAccepted {
  const raws = input && typeof input === "object" && Array.isArray((input as { items?: unknown }).items) ? (input as { items: Raw[] }).items : [];
  const day = localDay(now);
  const by = new Map(candidates.map((p) => [p.task.seq!, p]));
  const picks: { pick: EveningPick; ask: string | null }[] = [];
  const seen = new Set<number>();
  const errors: string[] = [];
  for (const raw of raws) {
    const p = typeof raw?.seq === "number" ? by.get(raw.seq) : undefined;
    if (!p || seen.has(p.task.seq!)) {
      errors.push(`#${String(raw?.seq ?? "?")}: ${p ? "同じ番号を2回書いています。" : "一覧に無い番号です。"}`);
      continue;
    }
    try {
      picks.push(checkItem(raw, p));
      seen.add(p.task.seq!);
    } catch (e) {
      if (!(e instanceof ValidationError)) throw e;
      errors.push(`#${p.task.seq}: ${e.message}`);
    }
  }
  const missing = candidates.filter((p) => !seen.has(p.task.seq!));
  const lost = missing.filter((p) => !errors.some((e) => e.startsWith(`#${p.task.seq}:`)));
  if (lost.length) errors.push(`見分けていない物があります: ${lost.map((p) => `#${p.task.seq}`).join("・")}`);
  if (errors.length && (fixes < EVENING_FIXES_MAX || !picks.length)) {
    return { content: `${errors.join("\n")}\n直して、propose_evening をもう一度呼んでください(一覧の全部を書く)。`, isError: true, done: false };
  }
  const all = [...picks.map((x) => x.pick), ...missing.map((p) => plainPick(p, day))];
  if (!saveOrder(all, { runId, note: null }, now)) return { content: "今夜の順番は、もうありました。", isError: false, done: true, count: 0, preps: 0 };
  let preps = 0;
  for (const { pick, ask } of picks) {
    if (preps >= EVENING_PREPS_PER_DAY) break;
    // 答え待ちの物と、使える答えがある物には、重ねて頼まない
    if (!ask || prepLine(pick.taskId, now)) continue;
    askPrep(pick.taskId, prepAi(getTask(pick.taskId)!), ask, now);
    preps++;
  }
  return { content: `受け取りました。${all.length}件を、今夜の順番に入れます。`, isError: false, done: true, count: all.length, preps };
}

/** 窓の秘書が読む、今夜の順番(get_day の終わりに付ける) */
export function eveningLines(now = new Date()): string[] {
  const rows = getDb().all<{ seq: number | null; title: string; kind: string; minutes: number; why: string | null; state: string | null }>(
    sql`SELECT t.seq, t.title, i.kind, i.minutes, i.why, i.state FROM evening_items i JOIN tasks t ON t.id = i.task_id WHERE i.day = ${localDay(now)} AND i.kind IN ('hands', 'think', 'pick') ORDER BY i.pos, i.id LIMIT 12`
  );
  if (!rows.length) return [];
  const mark: Record<string, string> = { done: "済み", running: "やっている", later: "今夜はやらない" };
  return [
    "今夜の順番(ホームの頭に20時から出る):",
    ...rows.map((r, i) => [`${i + 1}. #${r.seq} ${clip(flat(r.title), 60)}`, `${r.minutes}分`, r.kind === "think" ? "AI が下ごしらえ中" : "", r.why ?? "", r.state ? (mark[r.state] ?? "") : ""].filter(Boolean).join(" / ")),
  ];
}

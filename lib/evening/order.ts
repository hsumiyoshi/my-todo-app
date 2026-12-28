/**
 * 今夜の順番(#1759)を残し、画面の形にし、人間の押した事を当てる。
 *
 * - 1日に1つ。17時から秘書の回(lib/evening/draft.ts)が作り、20時から 23:45 までホームのいちばん上に出す
 * - 順番を作った後に増えた物(今日が期限・今日やるの旗)は、画面を開いた時に終わりへ足す
 * - 済んだかは、記録から見る。タスクを開いて済ませた物・AI の質問に答えた物も、済んだ物に数える
 * - 変えるのは、人間がボタンを押した時だけ(書いた人は人間)
 */
import { inArray, sql } from "drizzle-orm";
import type { Actor } from "../auth";
import { getDb } from "../db";
import { tasks } from "../schema";
import { addComment, awaitingAiReply, getTask, revertStatus, toApi, updateTask, ValidationError, type Task } from "../tasks";
import { getAiAliases } from "../aliases";
import { purposeLines } from "../purpose";
import { runningPlans, type RunningPlan } from "../plans";
import { busyBlocks } from "../todayMarkRules";
import { planAddDays } from "../monthPlan";
import { askPrep, lastPrep, linkedAi, withdrawPrep, type Consult } from "../chief/consult";
import { nightlyLast } from "./nightly";
import { eveningPool, humanTurn, waitsOf, type EveningPool, type PoolTask } from "./pool";
import {
  atMinute,
  cleanMinutes,
  EVENING_DEFAULT_MIN,
  EVENING_FROM_MIN,
  EVENING_KEEP_MAX,
  EVENING_MEMO_MAX,
  EVENING_REPLY_MIN,
  EVENING_TELL_MAX,
  EVENING_UNTIL_MIN,
  eveningPhase,
  STUCK_REASONS,
  type EveningItemView,
  type EveningKind,
  type EveningView,
} from "./rules";

export type EveningState = "running" | "done" | "later";
export interface EveningItem {
  id: number;
  day: string;
  taskId: string;
  pos: number;
  kind: EveningKind;
  minutes: number;
  why: string | null;
  first: string | null;
  moved: boolean;
  state: EveningState | null;
  stateAt: string | null;
  doneText: string | null;
  undo: Record<string, unknown> | null;
}
type Row = {
  id: number;
  day: string;
  task_id: string;
  pos: number;
  kind: string;
  minutes: number;
  why: string | null;
  first_step: string | null;
  moved: number;
  state: string | null;
  state_at: string | null;
  done_text: string | null;
  undo: string | null;
};
const toItem = (r: Row): EveningItem => ({
  id: r.id,
  day: r.day,
  taskId: r.task_id,
  pos: r.pos,
  kind: r.kind as EveningKind,
  minutes: r.minutes,
  why: r.why,
  first: r.first_step,
  moved: !!r.moved,
  state: r.state as EveningState | null,
  stateAt: r.state_at,
  doneText: r.done_text,
  undo: r.undo ? (JSON.parse(r.undo) as Record<string, unknown>) : null,
});

const localDay = (d: Date) => d.toLocaleDateString("sv-SE");
const CLOSED = ["done", "archived"];

export interface EveningPick {
  taskId: string;
  kind: EveningKind;
  minutes: number;
  why?: string | null;
  first?: string | null;
}

/** この決まりを使わない印(meta)。画面の試験が、流す時刻で変わらないように使う */
const META_OFF = "evening.off";
export const eveningOff = (): boolean => getDb().get<{ value: string }>(sql`SELECT value FROM meta WHERE key = ${META_OFF}`)?.value === "1";

export const hasOrder = (day: string): boolean => !!getDb().get(sql`SELECT 1 AS n FROM evening_orders WHERE day = ${day}`);
export const orderItems = (day: string): EveningItem[] => getDb().all<Row>(sql`SELECT * FROM evening_items WHERE day = ${day} ORDER BY pos, id`).map(toItem);

/** タスクごとの、いちばん新しい見分け。1か月の下書き(lib/monthPlanData.ts)が、AI の担当の物に人間の手が要るかを見る */
export const latestKinds = (): Map<string, EveningKind> =>
  new Map(getDb().all<{ task_id: string; kind: string }>(sql`SELECT task_id, kind FROM evening_items ORDER BY day, id`).map((r) => [r.task_id, r.kind as EveningKind]));

const insert = (day: string, p: EveningPick, pos: number) =>
  getDb().run(sql`INSERT OR IGNORE INTO evening_items (day, task_id, pos, kind, minutes, why, first_step)
    VALUES (${day}, ${p.taskId}, ${pos}, ${p.kind}, ${p.minutes}, ${p.why ?? null}, ${p.first ?? null})`);

/** 順番を残す。その日の順番がもうあれば、残さない(false) */
export function saveOrder(picks: EveningPick[], by: { runId: number | null; note: string | null }, now = new Date()): boolean {
  const day = localDay(now);
  return getDb().transaction(() => {
    if (hasOrder(day)) return false;
    getDb().run(sql`INSERT INTO evening_orders (day, run_id, note, created_at) VALUES (${day}, ${by.runId}, ${by.note}, ${now.toISOString()})`);
    picks.forEach((p, i) => insert(day, p, i + 1));
    return true;
  });
}

/** 数えて分かる訳の1行。秘書が訳を書けなかった物に出す */
export function plainWhy(p: PoolTask, day: string): string | null {
  const t = p.task;
  const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  if (t.dueDate && t.dueDate < day) return `締切 ${md(t.dueDate)} を過ぎています`;
  if (t.dueDate === day) return "締切が今日です";
  if (t.dueDate && t.dueDate <= planAddDays(day, 7)) return `締切が ${md(t.dueDate)} です`;
  if (p.today) return "今日やると決めた物です";
  if (p.behind > 0) return `後ろで${p.behind}件が待っています`;
  if (t.scheduledDate) return t.scheduledDate < day ? `予定日 ${md(t.scheduledDate)} を過ぎています` : "予定日が今日です";
  return null;
}

/** 秘書の見立てが無い時の見分け。AI の質問・報告は、手順があれば手を動かす物、無ければ返事と見る */
export function plainPick(p: PoolTask, day: string): EveningPick {
  const reply = p.waits === "question" || (p.waits === "report" && !p.task.steps.length);
  return {
    taskId: p.task.id,
    kind: reply ? "reply" : "hands",
    minutes: reply ? EVENING_REPLY_MIN : cleanMinutes(p.task.estimateMin, EVENING_DEFAULT_MIN),
    why: plainWhy(p, day),
    first: p.task.steps[0] ?? null,
  };
}

/** 秘書の見立てを作れなかった夜の順番。数えて分かる事だけで並べる */
export function savePlainOrder(note: string, now = new Date(), pool: EveningPool = eveningPool(now)): boolean {
  const day = localDay(now);
  return saveOrder(pool.ready.map((p) => plainPick(p, day)), { runId: null, note }, now);
}

const setState = (id: number, state: EveningState | null, now: Date, text: string | null = null, undo: Record<string, unknown> | null = null) =>
  getDb().run(sql`UPDATE evening_items SET state = ${state}, state_at = ${now.toISOString()}, done_text = ${text}, undo = ${undo ? JSON.stringify(undo) : null} WHERE id = ${id}`);

/** 使える下ごしらえ。答えがあり、答えの後に人間が済ませていない物だけ */
function readyPrep(it: Pick<EveningItem, "taskId">, prep: Consult | null): Consult | null {
  if (!prep?.prep || !prep.answeredAt) return null;
  const used = getDb().get(sql`SELECT 1 AS n FROM evening_items WHERE task_id = ${it.taskId} AND state = 'done' AND state_at > ${prep.answeredAt} LIMIT 1`);
  return used ? null : prep;
}

const tasksOf = (ids: string[]): Map<string, Task> =>
  new Map(ids.length ? getDb().select().from(tasks).where(inArray(tasks.id, ids)).all().map((r) => [r.id, toApi(r)]) : []);

/**
 * 記録に合わせる。順番の後に増えた急ぐ物を足し、ほかの画面で済ませた物に済んだ印を付ける。
 * 20時より前に済んだ物と、日を先へ動かした物・いつかへ下げた物は、今夜の順番から外す
 */
function sync(day: string, now: Date, pool: EveningPool): void {
  const db = getDb();
  const items = orderItems(day);
  const known = new Set(items.map((i) => i.taskId));
  let pos = Math.max(0, ...items.map((i) => i.pos));
  for (const p of pool.ready) {
    if (known.has(p.task.id) || p.waits || !(p.today || (p.task.dueDate && p.task.dueDate <= day))) continue;
    insert(day, plainPick(p, day), ++pos);
  }
  const open = items.filter((i) => i.state !== "done");
  const byId = tasksOf(open.map((i) => i.taskId));
  const replying = awaitingAiReply();
  const from = new Date(atMinute(now, EVENING_FROM_MIN)).toISOString();
  for (const it of open) {
    const t = byId.get(it.taskId);
    if (!t) db.run(sql`DELETE FROM evening_items WHERE id = ${it.id}`);
    else if (humanTurn(t, replying)) {
      if (t.status === "backlog" || t.status === "inbox" || (t.scheduledDate && t.scheduledDate > day)) db.run(sql`DELETE FROM evening_items WHERE id = ${it.id}`);
    } else {
      const at = t.completedAt ?? t.updatedAt;
      if (at < from && !it.state) db.run(sql`DELETE FROM evening_items WHERE id = ${it.id}`);
      else db.run(sql`UPDATE evening_items SET state = 'done', state_at = ${at}, done_text = ${t.status === "archived" ? "取り下げました" : t.status === "done" ? "済みました" : "AI に返しました"}, undo = NULL WHERE id = ${it.id}`);
    }
  }
}

const aiNameOf = (id: string | null | undefined): string | null => (id && getAiAliases()[id]) || null;
/** その後を続ける AI。AI が持っているタスクは、報告した AI か担当 */
const heldBy = (t: Task): string | null => (t.assigneeType === "ai" || waitsOf(t) ? linkedAi(t) : null);

function planTitles(plans: RunningPlan[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of plans) for (const s of p.steps) if (!out.has(s.id)) out.set(s.id, p.title);
  return out;
}

const ref = (t: Task) => ({ taskId: t.id, seq: t.seq, title: t.title });

/** 1件を画面の形にする。まだ始められない物(AI が下ごしらえ中・昼の物・返事)は null */
function itemView(it: EveningItem, t: Task, prep: Consult | null, sub: string | null, day: string): EveningItemView | null {
  const waits = waitsOf(t);
  const done = readyPrep(it, prep);
  if (it.kind === "day" || it.kind === "reply" || (it.kind === "think" && !done)) return null;
  const decision = done?.prep?.decision ?? null;
  // 答えていない質問がある物は、質問の所で答える(コメントは、答えるまで AI に届かない)
  const form = waits === "question" || (it.kind === "pick" && waits) ? "pick" : decision ? "choose" : "hands";
  const minutes = it.minutes;
  return {
    id: it.id,
    ...ref(t),
    sub,
    form,
    minutes,
    why: it.why,
    keep: !!t.dueDate && t.dueDate <= planAddDays(day, 1) && minutes <= EVENING_KEEP_MAX,
    first: form === "hands" ? (done?.prep?.first ?? it.first ?? t.steps[0] ?? null) : null,
    steps: form === "hands" ? t.steps : [],
    waits,
    aiName: aiNameOf(heldBy(t)),
    decision: form === "choose" ? decision : null,
    prepNote: done?.answer ?? null,
    running: it.state === "running",
    since: it.state === "running" ? it.stateAt : null,
  };
}

/** AI への返事の欄に出すか。済んだ物でも、また人間の番に戻っていれば(AI が答えた)出す */
const owed = (it: EveningItem | undefined): boolean => !it || it.state === "done" || (!it.state && it.kind !== "day" && it.kind !== "think");

/** この7日の夜。1件でも済ませたか */
function nights(day: string): EveningView["nights"] {
  const from = planAddDays(day, -6);
  const done = new Set(getDb().all<{ day: string }>(sql`SELECT DISTINCT day FROM evening_items WHERE state = 'done' AND day >= ${from}`).map((r) => r.day));
  return Array.from({ length: 7 }, (_, i) => planAddDays(from, i)).map((d) => ({ day: d, done: done.has(d) }));
}

/** 画面に出す、今夜の順番。20時より前と、順番の無い日は null */
export function eveningView(now = new Date()): EveningView | null {
  const phase = eveningPhase(now);
  const day = localDay(now);
  const db = getDb();
  const order = db.get<{ note: string | null; rest_at: string | null }>(sql`SELECT note, rest_at FROM evening_orders WHERE day = ${day}`);
  if (phase === "before" || !order || eveningOff()) return null;
  const last = nightlyLast(now);
  // 締めに読む物は、最後の場所にだけ出す。順番と、AI への返事の欄には重ねない
  const atLast = new Set(last.map((l) => l.task?.taskId));
  const whole = eveningPool(now);
  const pool: EveningPool = { ...whole, ready: whole.ready.filter((p) => !atLast.has(p.task.id)) };
  sync(day, now, pool);
  const all = orderItems(day);
  const byId = tasksOf(all.map((i) => i.taskId));
  const rows = all.flatMap((it) => (byId.has(it.taskId) && !atLast.has(it.taskId) ? [{ it, t: byId.get(it.taskId)! }] : []));
  const plans = planTitles(runningPlans());
  const purposes = purposeLines(rows.map((r) => r.t));
  const items: EveningItemView[] = [];
  const prepping: EveningView["prepping"] = [];
  for (const { it, t } of rows) {
    if (it.state === "done" || it.state === "later") continue;
    const prep = lastPrep(t.id, now);
    const v = itemView(it, t, prep, plans.get(t.id) ?? purposes.get(t.id) ?? null, day);
    if (v) items.push(v);
    else if (it.kind === "think") prepping.push({ id: it.id, ...ref(t), ask: prep?.question ?? "", aiName: prep ? aiNameOf(prep.aiId) : null, canUndo: !!it.undo });
  }
  items.sort((a, b) => Number(b.running) - Number(a.running));
  const shown = new Set(items.map((i) => i.taskId));
  const kindOf = new Map(all.map((i) => [i.taskId, i]));
  const seqs = new Map(items.map((i) => [i.seq, i]));
  const evening = [EVENING_FROM_MIN, EVENING_UNTIL_MIN];
  const today = db.select().from(tasks).where(sql`${tasks.timeBlockStart} >= ${day} AND ${tasks.timeBlockStart} < ${planAddDays(day, 1)}`).all();
  return {
    day,
    phase,
    untilMs: atMinute(now, EVENING_UNTIL_MIN),
    busy: busyBlocks(today, day, new Set(all.map((i) => i.taskId))).filter(([s, e]) => e > evening[0] && s < evening[1]),
    note: order.note,
    rest: !!order.rest_at,
    items,
    later: rows.filter(({ it }) => it.state === "later").map(({ it, t }) => ({ id: it.id, ...ref(t) })),
    done: rows
      .filter(({ it }) => it.state === "done")
      .sort((a, b) => a.it.stateAt!.localeCompare(b.it.stateAt!))
      .map(({ it, t }) => ({ id: it.id, ...ref(t), minutes: it.minutes, text: it.doneText ?? "済みました", canUndo: !!it.undo })),
    prepping,
    next: pool.blocked
      .filter((b) => b.after.every((n) => seqs.has(n)))
      .slice(0, 5)
      .map((b) => ({ ...ref(b.task), after: seqs.get(b.after[0])!.title })),
    daytime: rows.filter(({ it }) => it.kind === "day" && !it.state).map(({ t }) => ref(t)),
    replies: pool.ready
      .filter((p) => p.waits && !shown.has(p.task.id) && owed(kindOf.get(p.task.id)))
      .map((p) => ({ ...ref(p.task), minutes: kindOf.get(p.task.id)?.minutes ?? EVENING_REPLY_MIN, urgent: p.task.priority === 0 || (!!p.task.dueDate && p.task.dueDate <= day) }))
      .sort((a, b) => Number(b.urgent) - Number(a.urgent) || a.minutes - b.minutes),
    last,
    nights: nights(day),
  };
}

/** 頼む AI。タスクにつながる AI が無ければ、持ち場の AI */
export const prepAi = (t: Task): string =>
  linkedAi(t) ?? (t.project === "private" ? "claude-code:private" : t.project === "my-todo-app" ? "claude-code:app-dev" : "claude-code:haruki");

const line = (v: unknown, max: number, label: string): string => {
  const s = typeof v === "string" ? v.trim() : "";
  if (s.length > max) throw new ValidationError(`${label}は${max.toLocaleString()}字までです`);
  return s;
};

/** 人間の言葉を、続きをする AI あてにタスクへ書く */
function tell(t: Task, text: string, aiId: string | null): void {
  addComment(t.id, text, "human", undefined, t.assigneeType !== "ai" && aiId ? { to: aiId } : {});
}

/** 済んだ。人間の担当の物はタスクを完了にし、AI が続きをする物は、済んだ事を AI に渡す */
function finish(it: EveningItem, t: Task, text: string, now: Date): void {
  if (waitsOf(t) === "question") throw new ValidationError("AI の質問に答えると、済んだ物になります。質問を開いて答えてください");
  const ai = heldBy(t);
  if (ai || waitsOf(t)) {
    tell(t, ["今夜の分は、済みました。", text].filter(Boolean).join("\n"), ai);
    setState(it.id, "done", now, `${aiNameOf(ai) ?? "AI"}に、済んだ事を渡しました`);
    return;
  }
  if (text) addComment(t.id, text, "human");
  updateTask(t.id, { status: "done" }, "human");
  setState(it.id, "done", now, "済みました", { completed: true });
}

/** 下ごしらえの選択肢から選んだ(自分の言葉でもよい)。決めた事をタスクに書き、下ごしらえをした AI に渡す */
function choose(it: EveningItem, t: Task, option: unknown, text: string, now: Date): void {
  const prep = readyPrep(it, lastPrep(t.id, now));
  const d = prep?.prep?.decision;
  if (!d) throw new ValidationError("選ぶ物が、もうありません。画面を読み直してください");
  const picked = typeof option === "number" ? d.options[option]?.text : null;
  if (typeof option === "number" && !picked) throw new ValidationError("その選択肢はありません");
  if (!picked && !text) throw new ValidationError("選択肢を選ぶか、答えを書いてください");
  tell(t, [`決めました: ${d.ask}`, ...(picked ? [`→ ${picked}`] : []), ...(text ? [text] : [])].join("\n"), prep!.aiId);
  setState(it.id, "done", now, `「${picked ?? "自分の答え"}」に決め、${aiNameOf(prep!.aiId) ?? "AI"}に渡しました`);
}

/** 考えが要る。どこで止まったかを添えて AI の下ごしらえに回し、今夜は次へ進む */
function stuck(it: EveningItem, t: Task, reason: unknown, memo: string, now: Date): void {
  const why = (STUCK_REASONS as readonly unknown[]).includes(reason) ? String(reason) : STUCK_REASONS[0];
  const c = askPrep(t.id, prepAi(t), `人間が夜に手を付けて、止まりました(${why})。${memo ? `本人の一言: ${memo}。` : ""}次の夜に、選ぶだけか、最初の一歩を始めるだけの形にしてください`, now);
  const last = getDb().get<{ n: number }>(sql`SELECT MAX(pos) AS n FROM evening_items WHERE day = ${it.day}`)!.n;
  getDb().run(sql`UPDATE evening_items SET kind = 'think', pos = ${last + 1}, state = NULL, state_at = ${now.toISOString()},
    undo = ${JSON.stringify({ consult: c.id, kind: it.kind, pos: it.pos })} WHERE id = ${it.id}`);
}

function takeBack(it: EveningItem, now: Date): void {
  const u = it.undo ?? {};
  if (typeof u.consult === "number") {
    withdrawPrep(u.consult);
    getDb().run(sql`UPDATE evening_items SET kind = ${String(u.kind)}, pos = ${Number(u.pos)}, state = NULL, undo = NULL WHERE id = ${it.id}`);
    return;
  }
  if (u.completed) {
    if (getTask(it.taskId)?.status !== "done") throw new ValidationError("その後にタスクが動いたので、元に戻せません。タスクを開いて直してください");
    revertStatus(it.taskId, "human", "done");
  } else if (it.state !== "later" && it.state !== "running") throw new ValidationError("元に戻せる物がありません");
  setState(it.id, null, now);
}

export interface EveningAct {
  act?: unknown;
  id?: unknown;
  text?: unknown;
  option?: unknown;
  reason?: unknown;
}

/**
 * 人間が押した事を当てる。
 * run = 始める / stop = いったん止める / done = 済んだ / choose = 選ぶ / stuck = 考えが要る / later = 今夜はやらない /
 * first = これを先にやる / undo = 元に戻す / rest = 今夜は休む / wake = 休むのをやめる
 */
export function actEvening(a: EveningAct, actor: Actor, now = new Date()): void {
  if (actor !== "human") throw new ValidationError("今夜の順番を動かすのは、人間だけです");
  const db = getDb();
  const day = localDay(now);
  if (a.act === "rest" || a.act === "wake") {
    db.run(sql`UPDATE evening_orders SET rest_at = ${a.act === "rest" ? now.toISOString() : null} WHERE day = ${day}`);
    return;
  }
  const row = typeof a.id === "number" ? db.get<Row>(sql`SELECT * FROM evening_items WHERE id = ${a.id} AND day = ${day}`) : undefined;
  if (!row) throw new ValidationError("今夜の順番に、その1件が見つかりません。画面を読み直してください");
  const it = toItem(row);
  db.transaction(() => {
    if (a.act === "undo") return takeBack(it, now);
    const t = getTask(it.taskId);
    if (it.state === "done" || !t || CLOSED.includes(t.status)) throw new ValidationError("その1件は、もう済んでいます。画面を読み直してください");
    switch (a.act) {
      case "run":
        db.run(sql`UPDATE evening_items SET state = NULL WHERE day = ${day} AND state = 'running'`);
        return void setState(it.id, "running", now);
      case "stop":
        return void setState(it.id, null, now);
      case "later":
        return void setState(it.id, "later", now);
      case "first": {
        const top = db.get<{ n: number }>(sql`SELECT MIN(pos) AS n FROM evening_items WHERE day = ${day}`)!.n;
        db.run(sql`UPDATE evening_items SET state = NULL WHERE day = ${day} AND state = 'running'`);
        return void db.run(sql`UPDATE evening_items SET pos = ${top - 1}, moved = 1 WHERE id = ${it.id}`);
      }
      case "done":
        return finish(it, t, line(a.text, EVENING_TELL_MAX, "AI に渡す事"), now);
      case "choose":
        return choose(it, t, a.option, line(a.text, EVENING_TELL_MAX, "答え"), now);
      case "stuck":
        return stuck(it, t, a.reason, line(a.text, EVENING_MEMO_MAX, "一言"), now);
      default:
        throw new ValidationError("act が正しくありません");
    }
  });
}

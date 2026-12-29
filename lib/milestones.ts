import { randomUUID } from "node:crypto";
import { inArray, sql } from "drizzle-orm";
import { aiFamilyRoot } from "./aliases";
import { linkedAi } from "./chief/consult";
import { getDb } from "./db";
import { nightHeldTasks } from "./night";
import { realDay } from "./pathRules";
import { planKeyFor, planNotes } from "./planNotes";
import { planDisplayName } from "./planNoteFields";
import { holdPlans, runningPlans, stepTitleOf, type RunningPlan } from "./plans";
import { tasks } from "./schema";
import { planThemes } from "./themes";
import { updateTask, ValidationError } from "./tasks";
import { addDays, dayOf, goalWeekOf } from "./todayThree";
import {
  currentMile,
  mileAsk,
  md,
  mileStates,
  MILE_NOTE_MAX,
  MILE_TEXT_MAX,
  MILES_MAX,
  MILES_MIN,
  MILES_WORTH,
  paceOf,
  stepMoves,
  weekOrder,
  type Mile,
  type MileAsk,
  type MileState,
  type WeekPlan,
} from "./milestoneRules";
import { readTalk } from "./talk";

/**
 * 計画の節目(#1776)の読み書き。決まり(日の計算・文・並び)は lib/milestoneRules.ts。
 * 案を書くのは計画の担当の AI(MCP の set_plan_milestones)、決めるのは人間だけ。
 * 日を直す案は、毎回その場で計算する。答えだけを残し、同じ節目には7日あける
 */

type Row = {
  id: string;
  plan_key: string;
  state: "draft" | "on" | "no" | "old";
  pos: number;
  text: string;
  due: string;
  first_due: string;
  fixed: number;
  task_ids: string;
  fixed_ids: string;
  moved_at: string | null;
  created_by: string;
  created_at: string;
  approved_at: string | null;
};
type AnswerRow = {
  id: number;
  plan_key: string;
  mile_id: string | null;
  kind: "draft" | "late" | "over" | "early";
  answer: "yes" | "no";
  note: string | null;
  detail: string;
  undo: string;
  at: string;
  undone_at: string | null;
};
const toMile = (r: Row): Mile => ({
  id: r.id,
  pos: r.pos,
  text: r.text,
  due: r.due,
  firstDue: r.first_due,
  fixed: r.fixed === 1,
  taskIds: JSON.parse(r.task_ids) as string[],
  fixedIds: JSON.parse(r.fixed_ids) as string[],
  movedAt: r.moved_at,
});

function rowsOf(state: Row["state"]): Map<string, Row[]> {
  const out = new Map<string, Row[]>();
  for (const r of getDb().all<Row>(sql`SELECT * FROM plan_miles WHERE state = ${state} ORDER BY plan_key, pos`)) out.set(r.plan_key, [...(out.get(r.plan_key) ?? []), r]);
  return out;
}
const answersOf = (key: string) => getDb().all<AnswerRow>(sql`SELECT * FROM plan_mile_answers WHERE plan_key = ${key} AND undone_at IS NULL ORDER BY id`);

/** 残りの段の数(済んでいない物) */
const leftOf = (p: RunningPlan) => p.total - p.done;
const findPlan = (key: string) => runningPlans().find((p) => p.key === key) ?? null;

/** 計画の始まり(最初の段を作った日)と、段ごとの済んだ日 */
function timesOf(p: RunningPlan): { start: string | null; doneAt: Map<string, string> } {
  const rows = getDb()
    .select({ id: tasks.id, createdAt: tasks.createdAt, completedAt: tasks.completedAt, status: tasks.status, talk: tasks.talk })
    .from(tasks)
    .where(inArray(tasks.id, p.steps.map((s) => s.id)))
    .all();
  const day = (iso: string) => new Date(iso).toLocaleDateString("sv-SE");
  const start = rows.map((r) => day(r.createdAt)).sort()[0] ?? null;
  return { start, doneAt: new Map(rows.flatMap((r) => {
    // 完了した後のやり取りの途中(#1816)は、元の完了した日で数える
    const at = r.status === "done" ? r.completedAt : readTalk(r.talk)?.completedAt;
    return at ? [[r.id, day(at)] as const] : [];
  })) };
}

/** 計画1つの、節目・速さ・日を直す案 */
function lookAt(p: RunningPlan, on: Row[], today: string): { states: MileState[]; ask: MileAsk | null; pace: number | null; start: string | null; doneAt: Map<string, string> } {
  const { start, doneAt } = timesOf(p);
  const states = mileStates(on.map(toMile), p.steps);
  const pace = paceOf(start, [...doneAt.values()]);
  const lastAsk: Record<string, string> = {};
  for (const a of answersOf(p.key)) if (a.mile_id) lastAsk[a.mile_id] = new Date(a.at).toLocaleDateString("sv-SE");
  const finishedAt = Object.fromEntries(states.map((m) => [m.id, m.finished ? (m.steps.map((s) => doneAt.get(s.id) ?? "").sort().at(-1) || null) : null]));
  return { states, ask: mileAsk(states, today, pace, lastAsk, finishedAt), pace, start, doneAt };
}

// ---- AI が案を書く ----

export interface MileInput {
  text: string;
  due: string;
  steps: string[];
  fixed?: boolean;
  fixed_steps?: string[];
}
const flat = (s: string) => s.replace(/\s+/g, " ").trim();

/** 「#123」「123」を、計画の段のタスクの ID にする */
function stepId(p: RunningPlan, ref: string): string {
  const n = /^#?(\d{1,6})$/.exec(ref.trim());
  const s = p.steps.find((x) => (n ? x.seq === Number(n[1]) : x.id === ref.trim()));
  if (!s) throw new ValidationError(`${ref} は、この計画のタスクではありません`);
  return s.id;
}

/**
 * 節目の案を書く(MCP の set_plan_milestones)。人間が「よい」を押すまで、決まらない。前の案は置き換える。
 * 決まっている節目は、新しい案に「よい」が付くまでそのまま使う
 */
export function proposeMiles(planRef: string, input: MileInput[], actor: string, now = new Date()): { key: string; plan: string; miles: number; unassigned: string[] } {
  const key = planKeyFor(planRef);
  const p = findPlan(key);
  if (!p) throw new ValidationError("走っている計画の中に見つかりません(タスクが2件以上あり、まだ済んでいないタスクがある計画だけに書けます)");
  if (!Array.isArray(input) || input.length < MILES_MIN || input.length > MILES_MAX) throw new ValidationError(`節目は${MILES_MIN}つから${MILES_MAX}つまでです`);
  const seen = new Set<string>();
  let prev = "";
  const list = input.map((m, i) => {
    const text = flat(m.text ?? "");
    if (!text) throw new ValidationError(`${i + 1}つ目の節目の文が空です`);
    if (text.length > MILE_TEXT_MAX) throw new ValidationError(`${i + 1}つ目の節目の文は${MILE_TEXT_MAX}字までです(今は${text.length}字)`);
    if (p.steps.some((s) => flat(stepTitleOf(p, s.title)) === text)) throw new ValidationError(`${i + 1}つ目の節目が、タスクの題名と同じです。作業の名前でなく「何ができているか」で書いてください`);
    if (!realDay(m.due ?? "")) throw new ValidationError(`${i + 1}つ目の節目の日は YYYY-MM-DD で書いてください`);
    if (m.due < prev) throw new ValidationError(`${i + 1}つ目の節目の日が、前の節目より早くなっています`);
    prev = m.due;
    const ids = (m.steps ?? []).map((r) => stepId(p, r));
    if (!ids.length) throw new ValidationError(`${i + 1}つ目の節目に、タスクがありません。タスクの番号を steps に入れてください(まだ無ければ、先にタスクを作る)`);
    for (const id of ids) {
      if (seen.has(id)) throw new ValidationError(`${i + 1}つ目の節目のタスクが、ほかの節目にも入っています`);
      seen.add(id);
    }
    const fixedIds = (m.fixed_steps ?? []).map((r) => stepId(p, r));
    if (fixedIds.some((id) => !ids.includes(id))) throw new ValidationError(`${i + 1}つ目の節目の fixed_steps は、同じ節目の steps にあるタスクから選んでください`);
    return { text, due: m.due, fixed: !!m.fixed, ids, fixedIds };
  });
  const db = getDb();
  const at = now.toISOString();
  db.transaction(() => {
    db.run(sql`DELETE FROM plan_miles WHERE plan_key = ${key} AND state IN ('draft', 'no')`);
    list.forEach((m, pos) =>
      db.run(sql`INSERT INTO plan_miles (id, plan_key, state, pos, text, due, first_due, fixed, task_ids, fixed_ids, created_by, created_at)
        VALUES (${randomUUID()}, ${key}, 'draft', ${pos}, ${m.text}, ${m.due}, ${m.due}, ${m.fixed ? 1 : 0}, ${JSON.stringify(m.ids)}, ${JSON.stringify(m.fixedIds)}, ${actor}, ${at})`)
    );
  });
  // どの節目にも入れなかった段。済んだ段は問わない
  const unassigned = p.steps.filter((s) => s.status !== "done" && !seen.has(s.id)).map((s) => (s.seq ? `#${s.seq}` : s.title));
  return { key, plan: nameOf(p), miles: list.length, unassigned };
}

const nameOf = (p: RunningPlan, notes = planNotes([p.key])) => planDisplayName(p, notes.get(p.key), false);

/** 計画の担当の AI。まだ済んでいない段の担当の AI を数え、いちばん多い物。だれも関わっていなければ null */
function ownerOf(p: RunningPlan): string | null {
  const open = p.steps.filter((s) => s.status !== "done").map((s) => s.id);
  const rows = getDb().select().from(tasks).where(inArray(tasks.id, open)).all();
  const n = new Map<string, number>();
  for (const r of rows) {
    const ai = linkedAi(r as Parameters<typeof linkedAi>[0]);
    if (ai) n.set(ai, (n.get(ai) ?? 0) + 1);
  }
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
}

export interface MileRequest {
  plan: string;
  key: string;
  /** new=節目がまだ無い / redo=人間が「違う」と答えた */
  why: "new" | "redo";
  /** 人間が添えた訳 */
  note: string | null;
  openSteps: number;
}
/** 1回に頼む数 */
const REQUESTS = 3;
/**
 * この AI が節目の案を書く計画(start_session)。
 * - 残りの段が3つ以上で、節目も案も無い計画(1回だけ)
 * - 節目の案に、人間が「違う」と答えた計画
 * - 日を直す案に、人間が訳を書いて「違う」と答えた計画
 */
export function milesWanted(me: string): MileRequest[] {
  const on = rowsOf("on");
  const draft = rowsOf("draft");
  const no = rowsOf("no");
  const root = aiFamilyRoot(me).slice(3);
  const out: MileRequest[] = [];
  for (const p of runningPlans()) {
    if (draft.has(p.key)) continue;
    const last = answersOf(p.key).at(-1);
    let why: MileRequest["why"] | null = null;
    if (no.has(p.key)) why = "redo";
    else if (!on.has(p.key)) why = leftOf(p) >= MILES_WORTH ? "new" : null;
    else if (last?.answer === "no" && last.kind !== "draft" && last.note) why = "redo";
    if (!why || ownerOf(p) !== root) continue;
    out.push({ plan: nameOf(p), key: p.key, why, note: why === "redo" ? (last?.note ?? null) : null, openSteps: leftOf(p) });
    if (out.length >= REQUESTS) break;
  }
  return out;
}

// ---- 人間が答える ----

function note(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new ValidationError("訳は文字で送ってください");
  const s = flat(value);
  if (s.length > MILE_NOTE_MAX) throw new ValidationError(`訳は${MILE_NOTE_MAX}字までです`);
  return s || null;
}
function record(a: { key: string; mileId: string | null; kind: AnswerRow["kind"]; answer: AnswerRow["answer"]; note?: string | null; detail?: unknown; undo?: unknown }, now: Date): number {
  return getDb().get<{ id: number }>(
    sql`INSERT INTO plan_mile_answers (plan_key, mile_id, kind, answer, note, detail, undo, at)
      VALUES (${a.key}, ${a.mileId}, ${a.kind}, ${a.answer}, ${a.note ?? null}, ${JSON.stringify(a.detail ?? {})}, ${JSON.stringify(a.undo ?? {})}, ${now.toISOString()}) RETURNING id`
  )!.id;
}

/** 節目の案に答える。「よい」で決まり、前の節目は控えに回す。はじめに決めた日は、同じ段を多く持つ前の節目から引き継ぐ */
export function answerDraft(key: string, ok: boolean, why?: unknown, now = new Date()): { answer: number } {
  const text = note(why);
  const draft = rowsOf("draft").get(key);
  if (!draft?.length) throw new ValidationError("この計画に、答えを待つ節目の案はありません。画面を開き直してください");
  const db = getDb();
  return db.transaction(() => {
    if (!ok) {
      db.run(sql`UPDATE plan_miles SET state = 'no' WHERE plan_key = ${key} AND state = 'draft'`);
      return { answer: record({ key, mileId: null, kind: "draft", answer: "no", note: text, undo: { draft: draft.map((r) => r.id) } }, now) };
    }
    const before = rowsOf("on").get(key) ?? [];
    for (const r of draft) {
      const ids = new Set(JSON.parse(r.task_ids) as string[]);
      const same = before
        .map((b) => ({ b, n: (JSON.parse(b.task_ids) as string[]).filter((id) => ids.has(id)).length }))
        .filter((x) => x.n > 0)
        .sort((a, b) => b.n - a.n)[0]?.b;
      const moved = same && same.first_due !== r.due ? now.toISOString() : null;
      db.run(sql`UPDATE plan_miles SET state = 'on', approved_at = ${now.toISOString()}, first_due = ${same?.first_due ?? r.due}, moved_at = ${moved} WHERE id = ${r.id}`);
    }
    for (const b of before) db.run(sql`UPDATE plan_miles SET state = 'old' WHERE id = ${b.id}`);
    return { answer: record({ key, mileId: null, kind: "draft", answer: "yes", undo: { on: draft.map((r) => r.id), old: before.map((r) => r.id) } }, now) };
  });
}

interface AskUndo {
  miles: { id: string; due: string; movedAt: string | null }[];
  steps: { id: string; before: { dueDate: string | null; scheduledDate: string | null; status: string }; after: { dueDate: string | null; scheduledDate: string | null } }[];
}

/**
 * 日を直す案に答える。「よい」で、節目と段の日を動かす。
 * 画面を開いたままにして、案が変わっていたら断る(見ていない日へ動かさないため)
 */
export function answerAsk(key: string, mileId: string, ok: boolean, to: string | null, why?: unknown, now = new Date()): { answer: number; moved: number } {
  const text = note(why);
  const today = dayOf(now).date;
  const p = findPlan(key);
  const on = rowsOf("on").get(key);
  const looked = p && on ? lookAt(p, on, today) : null;
  const ask = looked?.ask;
  if (!p || !looked || !ask || ask.mileId !== mileId || ask.stuck || (ok && (ask.moves[0]?.to ?? null) !== to)) {
    throw new ValidationError("この案は、もう変わっています。画面を開き直してください");
  }
  if (!ok) return { answer: record({ key, mileId, kind: ask.kind, answer: "no", note: text, detail: ask }, now), moved: 0 };
  const db = getDb();
  return db.transaction(() => {
    const undo: AskUndo = { miles: [], steps: [] };
    for (const m of ask.moves) {
      const cur = on!.find((r) => r.id === m.id)!;
      undo.miles.push({ id: m.id, due: cur.due, movedAt: cur.moved_at });
      db.run(sql`UPDATE plan_miles SET due = ${m.to}, moved_at = ${now.toISOString()} WHERE id = ${m.id}`);
    }
    for (const s of stepMoves(looked.states, ask, today)) {
      const before = p.steps.find((x) => x.id === s.id)!;
      const patch = { ...(s.dueDate && s.dueDate !== before.dueDate ? { dueDate: s.dueDate } : {}), ...(s.scheduledDate && s.scheduledDate !== before.scheduledDate ? { scheduledDate: s.scheduledDate } : {}) };
      if (!Object.keys(patch).length) continue;
      const after = updateTask(s.id, patch, "human");
      if (after) undo.steps.push({ id: s.id, before: { dueDate: before.dueDate, scheduledDate: before.scheduledDate, status: before.status }, after: { dueDate: after.dueDate, scheduledDate: after.scheduledDate } });
    }
    return { answer: record({ key, mileId, kind: ask.kind, answer: "yes", detail: ask, undo }, now), moved: undo.steps.length };
  });
}

/** 「違う」の後に、訳を書き足す。訳があると、担当の AI が案を作り直す */
export function addNote(id: number, why: unknown): void {
  const text = note(why);
  if (!text) throw new ValidationError("訳が空です");
  const r = getDb().run(sql`UPDATE plan_mile_answers SET note = ${text} WHERE id = ${id} AND answer = 'no' AND undone_at IS NULL`);
  if (!r.changes) throw new ValidationError("この答えには、訳を書けません。画面を開き直してください");
}

/** 答えを元に戻す(押し間違い)。日を動かした後に、人間か AI がまた動かした段は、そのままにする */
export function undoAnswer(id: number, now = new Date()): { kept: number } {
  const db = getDb();
  const a = db.get<AnswerRow>(sql`SELECT * FROM plan_mile_answers WHERE id = ${id} AND undone_at IS NULL`);
  if (!a) throw new ValidationError("元に戻せる答えがありません");
  const newer = db.get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM plan_mile_answers WHERE plan_key = ${a.plan_key} AND id > ${id} AND undone_at IS NULL`)!.n;
  if (newer) throw new ValidationError("この後に、同じ計画の別の案に答えています。元に戻せるのは、いちばん新しい答えだけです");
  let kept = 0;
  db.transaction(() => {
    if (a.kind === "draft") {
      const u = JSON.parse(a.undo) as { on?: string[]; old?: string[]; draft?: string[] };
      for (const x of [...(u.on ?? []), ...(u.draft ?? [])]) db.run(sql`UPDATE plan_miles SET state = 'draft', approved_at = NULL, first_due = due, moved_at = NULL WHERE id = ${x}`);
      for (const x of u.old ?? []) db.run(sql`UPDATE plan_miles SET state = 'on' WHERE id = ${x}`);
    } else if (a.answer === "yes") {
      const u = JSON.parse(a.undo) as AskUndo;
      for (const m of u.miles) db.run(sql`UPDATE plan_miles SET due = ${m.due}, moved_at = ${m.movedAt} WHERE id = ${m.id}`);
      const cur = new Map((u.steps.length ? db.select().from(tasks).where(inArray(tasks.id, u.steps.map((s) => s.id))).all() : []).map((t) => [t.id, t]));
      for (const s of u.steps) {
        const t = cur.get(s.id);
        if (!t || t.status === "done" || t.status === "archived" || t.dueDate !== s.after.dueDate || t.scheduledDate !== s.after.scheduledDate) {
          kept++;
          continue;
        }
        updateTask(s.id, { dueDate: s.before.dueDate ?? "", scheduledDate: s.before.scheduledDate ?? "" }, "human");
      }
    }
    db.run(sql`UPDATE plan_mile_answers SET undone_at = ${now.toISOString()} WHERE id = ${id}`);
  });
  return { kept };
}

// ---- ホームの「今週の目標」 ----

export interface LooseTask {
  id: string;
  seq: number | null;
  title: string;
  date: string;
  ai: boolean;
}
export interface WeekView {
  weekStart: string;
  weekEnd: string;
  top: WeekPlan[];
  moving: WeekPlan[];
  still: WeekPlan[];
  /** 計画に入っていない、今週の日付の物。繰り返しの物は数えない(毎日の習慣で、今週の目標ではないため) */
  loose: LooseTask[];
}

/** 段が動き出す日。予定日と締切の早い方 */
const firstDate = (s: { dueDate: string | null; scheduledDate: string | null }) => [s.dueDate, s.scheduledDate].flatMap((d) => (d ? [d.slice(0, 10)] : [])).sort()[0] ?? null;

function weekPlan(p: RunningPlan, on: Row[] | undefined, draft: boolean, name: string, finish: string, theme: string | null, today: string, weekEnd: string): WeekPlan {
  const open = p.steps.filter((s) => s.status !== "done");
  const dated = open.flatMap((s) => (firstDate(s) ? [{ s, d: firstDate(s)! }] : [])).sort((a, b) => a.d.localeCompare(b.d) || a.s.step - b.s.step);
  const thisWeek = dated.filter((x) => x.d <= weekEnd);
  // 担当の AI が今やっている段は、日付が無くても、今週動いている物として見る
  const busy = open.some((s) => s.status === "doing" && s.assigneeType === "ai" && !s.waitingOn);
  const base = {
    key: p.key,
    name,
    theme,
    after: [],
    steps: [],
    end: null,
    mile: null,
    ask: null,
    draft,
    schedule: false,
    nextDate: dated.find((x) => x.d > weekEnd)?.d ?? null,
    yours: p.stuck.some((s) => s.waitingOn === "report" || s.waitingOn === "question"),
  } satisfies Partial<WeekPlan>;
  const moves = thisWeek.length || busy ? ("moves" as const) : ("none" as const);
  if (on?.length) {
    const { states, ask } = lookAt(p, on, today);
    const cur = currentMile(states);
    if (cur) {
      const rest = states.filter((m) => !m.finished && m.id !== cur.id);
      return {
        ...base,
        kind: "mile",
        mile: { id: cur.id, no: cur.pos, text: cur.text, due: cur.due, total: cur.total, done: cur.done },
        after: rest.slice(0, 2).map((m) => ({ no: m.pos, due: m.due })),
        ask,
        schedule: true,
        week: cur.due <= weekEnd ? "hit" : moves,
        nextDate: base.nextDate ?? cur.due,
      };
    }
  }
  if (open.length < MILES_WORTH) {
    const due = p.dueDate?.slice(0, 10) ?? dated.at(-1)?.d ?? null;
    return { ...base, kind: "end", end: { text: finish || `残りのタスク${open.length}件を済ませて、終わりにする`, due, left: open.length }, week: due && due <= weekEnd ? "hit" : moves };
  }
  return {
    ...base,
    kind: "steps",
    steps: thisWeek.map((x) => ({ id: x.s.id, title: stepTitleOf(p, x.s.title), date: x.d })),
    week: thisWeek.length ? "hit" : moves,
  };
}

function weekPlans(today: string): WeekPlan[] {
  const weekEnd = addDays(goalWeekOf(today), 6);
  const plans = holdPlans(runningPlans(), nightHeldTasks());
  const notes = planNotes(plans.map((p) => p.key));
  const on = rowsOf("on");
  const draft = rowsOf("draft");
  const themes = planThemes(plans);
  return plans.map((p) => weekPlan(p, on.get(p.key), draft.has(p.key), nameOf(p, notes), notes.get(p.key)?.finish ?? "", themes.get(p.key) ?? null, today, weekEnd));
}

export function weekView(now = new Date()): WeekView {
  const today = dayOf(now).date;
  const weekStart = goalWeekOf(today);
  const weekEnd = addDays(weekStart, 6);
  const inPlan = new Set(runningPlans().flatMap((p) => [...p.steps.map((s) => s.id), ...(p.parentId ? [p.parentId] : [])]));
  const rows = getDb().all<{ id: string; seq: number | null; title: string; due_date: string | null; scheduled_date: string | null; assignee_type: string | null }>(
    sql`SELECT id, seq, title, due_date, scheduled_date, assignee_type FROM tasks
      WHERE status IN ('todo', 'doing', 'waiting') AND talk IS NULL AND recur IS NULL AND recur_from IS NULL AND (due_date <= ${weekEnd} OR scheduled_date <= ${weekEnd}) ORDER BY COALESCE(due_date, scheduled_date), seq`
  );
  const loose = rows.filter((r) => !inPlan.has(r.id)).map((r) => ({ id: r.id, seq: r.seq, title: r.title, date: firstDate({ dueDate: r.due_date, scheduledDate: r.scheduled_date })!, ai: r.assignee_type === "ai" }));
  return { weekStart, weekEnd, ...weekOrder(weekPlans(today)), loose };
}

/** 今週に当たる節目の文(秘書が仕分けの回に読む)。「計画の名前: 節目(12/28 まで)」 */
export function weekGoalTexts(now = new Date()): string[] {
  return weekPlans(dayOf(now).date).flatMap((p) => (p.week === "hit" && p.mile ? [`${p.name}: ${p.mile.text}(${md(p.mile.due)} まで)`] : []));
}

/** 今週に当たる節目の、まだ済んでいない段(1か月の下書きが、目標につながる物として先に置く) */
export function weekMileTasks(today: string): Set<string> {
  const weekEnd = addDays(goalWeekOf(today), 6);
  const on = rowsOf("on");
  return new Set(
    runningPlans().flatMap((p) => {
      const cur = on.has(p.key) ? currentMile(mileStates(on.get(p.key)!.map(toMile), p.steps)) : null;
      return cur && cur.due <= weekEnd ? cur.steps.filter((s) => s.status !== "done").map((s) => s.id) : [];
    })
  );
}

/** そのタスクが入っている節目の1行(作業指示書に載せる) */
export function mileOfTask(taskId: string): string | null {
  const p = runningPlans().find((x) => x.steps.some((s) => s.id === taskId));
  const on = p && rowsOf("on").get(p.key);
  const m = on && mileStates(on.map(toMile), p.steps).find((x) => x.steps.some((s) => s.id === taskId));
  return m ? `${m.text}(${m.due} まで。タスク${m.total}件のうち${m.done}件が済み)` : null;
}

// ---- 計画の日程と、節目を決める窓 ----

export interface MileView {
  id: string;
  no: number;
  text: string;
  due: string;
  firstDue: string;
  fixed: boolean;
  total: number;
  done: number;
  finished: boolean;
  /** 済んだ日(済んだ節目だけ) */
  doneOn: string | null;
  movedAt: string | null;
  /** まだ済んでいない段の題名 */
  left: string[];
}
export interface PlanMiles {
  key: string;
  name: string;
  start: string | null;
  miles: MileView[];
  draft: MileView[];
  ask: MileAsk | null;
}
export function planMiles(key: string, now = new Date()): PlanMiles | null {
  const p = findPlan(key);
  if (!p) return null;
  const today = dayOf(now).date;
  const looked = lookAt(p, rowsOf("on").get(key) ?? [], today);
  const view = (m: MileState): MileView => ({
    id: m.id,
    no: m.pos,
    text: m.text,
    due: m.due,
    firstDue: m.firstDue,
    fixed: m.fixed,
    total: m.total,
    done: m.done,
    finished: m.finished,
    doneOn: m.finished ? (m.steps.map((s) => looked.doneAt.get(s.id) ?? "").sort().at(-1) || null) : null,
    movedAt: m.movedAt,
    left: m.steps.filter((s) => s.status !== "done").map((s) => stepTitleOf(p, s.title)),
  });
  const draft = (rowsOf("draft").get(key) ?? []).map(toMile);
  return { key, name: nameOf(p), start: looked.start, miles: looked.states.map(view), draft: mileStates(draft, p.steps).map(view), ask: looked.ask };
}

/** 節目が決まっている計画と、答えを待つ案のある計画(窓の上の切り替えに使う) */
export function milePlans(): { key: string; name: string; on: boolean; draft: boolean }[] {
  const on = rowsOf("on");
  const draft = rowsOf("draft");
  const plans = runningPlans().filter((p) => on.has(p.key) || draft.has(p.key));
  const notes = planNotes(plans.map((p) => p.key));
  return plans.map((p) => ({ key: p.key, name: nameOf(p, notes), on: on.has(p.key), draft: draft.has(p.key) }));
}


import { and, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import type { Actor } from "./auth";
import { getDb } from "./db";
import { tasks } from "./schema";
import { isAutoMark } from "./dailyMarkRules";
import { settled } from "./talk";
import { getChildren, toApi, ValidationError, type Task } from "./tasks";
import { PREP_TAG, requestPrep } from "./prep";
import { categoryOf } from "./frameRules";
import { getFrameSettings } from "./frames";
import { prepState, sortToday, TODAY_NOTE_MAX, TODAY_STATUS_MAX, todayKey, type PrepState } from "./todayMarkRules";

/**
 * 今日やる(#1477)の読み書き。決まりは lib/todayMarkRules.ts。
 * - 旗は tasks.today_on(その日)・today_at(付けた時刻)、番号は today_no に持つ。前の日の旗は、読む時に無い物として扱う
 * - 付け外しは人間だけ(毎日の物にだけ、アプリが自動で立てる。#1783。lib/dailyMark.ts)。タスクの更新に数えない(更新日時も履歴も動かさない)。停滞の数え方やAIへの知らせを動かさないため(ピン留め #705 と同じ)
 * - 済んだ物の旗は残す(今日やるの「何件済んだか」に数える)。済んだ物・Archive には、新しく旗を付けられない
 */

/** 新しく旗を付けられない置き場 */
export const TODAY_CLOSED_STATUSES = ["done", "archived"];

function humanOnly(actor: Actor) {
  if (actor !== "human") throw new ValidationError("今日やるの旗と番号は、人間だけが付け外しできます");
}

/** その日の番号の、いちばん大きい物(無ければ 0) */
function maxNo(day: string): number {
  const row = getDb()
    .select({ m: sql<number | null>`max(${tasks.todayNo})` })
    .from(tasks)
    .where(eq(tasks.todayOn, day))
    .get();
  return row?.m ?? 0;
}

/** 番号を外し、後ろの番号を1つずつ詰める */
function dropNo(day: string, no: number) {
  getDb()
    .update(tasks)
    .set({ todayNo: sql`${tasks.todayNo} - 1` })
    .where(and(eq(tasks.todayOn, day), sql`${tasks.todayNo} > ${no}`))
    .run();
}

/**
 * 旗を付ける・外す。付け直しても、最初に付けた時刻と番号のまま(並びが動かない)。
 * 外すと番号も外し、後ろの番号を詰める。外した日は、毎日の物でも自動で立て直さない(#1783)
 */
export function setToday(id: string, on: boolean, actor: Actor, now = new Date()): Task | null {
  humanOnly(actor);
  const db = getDb();
  const day = todayKey(now);
  return db.transaction(() => {
    const row = db.select().from(tasks).where(eq(tasks.id, id)).get();
    if (!row) return null;
    const onToday = row.todayOn === day;
    if (on) {
      if (onToday && !isAutoMark(row)) return toApi(row);
      if (TODAY_CLOSED_STATUSES.includes(row.status)) throw new ValidationError("済んだ・Archive のタスクには、今日やるの旗を付けられません");
      // 前の日の旗は覚えておく。押し間違えて外した時に、候補(#1781)の「前に決めて、残った物」へ戻せるように
      const todayPrev = row.todayOn && row.todayOn < day && !isAutoMark(row) ? row.todayOn : row.todayPrev;
      const set = { todayOn: day, todayAt: now.toISOString(), todayNo: null, todayBy: "human", todayPrev };
      db.update(tasks).set(set).where(eq(tasks.id, id)).run();
      return toApi({ ...row, ...set });
    }
    if (!row.todayOn) return toApi(row);
    if (onToday && row.todayNo) dropNo(day, row.todayNo);
    const back = onToday && !isAutoMark(row) ? row.todayPrev : null;
    const set = { todayOn: back, todayAt: null, todayNo: null, todayBy: back ? "human" : null, todayAuto: day, todayPrev: null };
    db.update(tasks).set(set).where(eq(tasks.id, id)).run();
    return toApi({ ...row, ...set });
  });
}

/** 旗を外す前の形。声で外した旗(#1825)を、元の番号と並びに戻すために使う */
export type TodayWas = Pick<Task, "todayAt" | "todayNo" | "todayBy" | "todayPrev">;

/** 外した旗を、外す前の形に戻す。番号は元の所へ入れ、後ろの番号を1つずつ下げる。もう付いていれば、何もしない */
export function putBackToday(id: string, was: TodayWas, actor: Actor, now = new Date()): Task | null {
  humanOnly(actor);
  const db = getDb();
  const day = todayKey(now);
  return db.transaction(() => {
    const row = db.select().from(tasks).where(eq(tasks.id, id)).get();
    if (!row || row.todayOn === day) return row ? toApi(row) : null;
    setToday(id, true, actor, now);
    // その間に番号が減っていたら、いちばん後ろに付ける(間の空いた番号を作らない)
    const todayNo = was.todayNo ? Math.min(was.todayNo, maxNo(day) + 1) : null;
    if (todayNo) {
      db.update(tasks)
        .set({ todayNo: sql`${tasks.todayNo} + 1` })
        .where(and(eq(tasks.todayOn, day), sql`${tasks.todayNo} >= ${todayNo}`))
        .run();
    }
    db.update(tasks).set({ ...was, todayNo }).where(eq(tasks.id, id)).run();
    return toApi(db.select().from(tasks).where(eq(tasks.id, id)).get()!);
  });
}

/**
 * 番号の丸を押す。番号が無ければ、その日の次の番号(いちばん大きい番号 + 1)を付ける。
 * 番号があれば外し、後ろの番号を1つずつ詰める(押すたびに増える。人間が決めた。質問646)
 */
export function toggleTodayNo(id: string, actor: Actor, now = new Date()): Task | null {
  humanOnly(actor);
  const db = getDb();
  const day = todayKey(now);
  return db.transaction(() => {
    const row = db.select().from(tasks).where(eq(tasks.id, id)).get();
    if (!row) return null;
    if (row.todayOn !== day) throw new ValidationError("先に、今日やるの旗を付けてください");
    if (row.todayNo) {
      dropNo(day, row.todayNo);
      db.update(tasks).set({ todayNo: null }).where(eq(tasks.id, id)).run();
      return toApi({ ...row, todayNo: null });
    }
    // 番号を付けた毎日の物は、人間が選んだ物になる(#1783)
    const set = { todayNo: maxNo(day) + 1, todayBy: "human" };
    db.update(tasks).set(set).where(eq(tasks.id, id)).run();
    return toApi({ ...row, ...set });
  });
}

/** 並べ替える前と後の番号(#1846)。added は、並べた時に旗を立てた物。by は、番号を付けて人間が選んだ物になった、毎日の物 */
export interface OrderWas {
  added: string[];
  by: string[];
  before: Record<string, number>;
  after: Record<string, number>;
}

/** その日の番号(タスクの id → 番号) */
const nosOf = (day: string): Record<string, number> =>
  Object.fromEntries(
    getDb()
      .select({ id: tasks.id, no: tasks.todayNo })
      .from(tasks)
      .where(and(eq(tasks.todayOn, day), isNotNull(tasks.todayNo)))
      .orderBy(tasks.todayNo)
      .all()
      .map((r) => [r.id, r.no!])
  );
const sameNos = (a: Record<string, number>, b: Record<string, number>) => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([id, no]) => b[id] === no);

/**
 * 渡した順に、1番から番号を付ける(#1846。声で「この順番で」と頼まれた時)。今日やるに無い物は、旗も立てる。
 * 前から番号のある残りは、前の順のまま後ろに続ける(済んだ物は、いちばん後ろ)。番号の付いた物を、順に返す。もうその順なら null
 */
export function orderToday(ids: string[], actor: Actor, now = new Date()): { list: Task[]; was: OrderWas } | null {
  humanOnly(actor);
  const db = getDb();
  const day = todayKey(now);
  return db.transaction(() => {
    const rows = ids.map((id) => db.select().from(tasks).where(eq(tasks.id, id)).get()!);
    const shut = rows.find((r) => TODAY_CLOSED_STATUSES.includes(r.status));
    if (shut) throw new ValidationError(`「${shut.title.slice(0, 40)}」は、もう済んでいます。順番から外してください`);
    const before = nosOf(day);
    const added = rows.filter((r) => r.todayOn !== day).map((r) => r.id);
    const by = rows.filter((r) => r.todayOn === day && isAutoMark(r)).map((r) => r.id);
    for (const id of added) setToday(id, true, actor, now);
    const closed = new Set(db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.todayOn, day), inArray(tasks.status, TODAY_CLOSED_STATUSES))).all().map((r) => r.id));
    const rest = Object.keys(before).filter((id) => !ids.includes(id));
    const after = Object.fromEntries([...ids, ...rest.filter((id) => !closed.has(id)), ...rest.filter((id) => closed.has(id))].map((id, i) => [id, i + 1]));
    if (!added.length && sameNos(before, after)) return null;
    for (const [id, no] of Object.entries(after)) db.update(tasks).set({ todayNo: no, ...(ids.includes(id) ? { todayBy: "human" } : {}) }).where(eq(tasks.id, id)).run();
    return { list: todayTasks(now).filter((t) => t.todayNo), was: { added, by, before, after } };
  });
}

/** 並べ替える前の番号に戻す。その後に番号が変わっていたら、上書きしないで断る */
export function undoOrder(was: OrderWas, actor: Actor, now = new Date()): void {
  humanOnly(actor);
  const db = getDb();
  const day = todayKey(now);
  db.transaction(() => {
    if (!sameNos(nosOf(day), was.after)) throw new ValidationError("この後に、順番が変わっています。ホームの「今日やる」で直してください");
    for (const id of was.added) setToday(id, false, actor, now);
    clearTodayNos(actor, now);
    for (const [id, no] of Object.entries(was.before)) db.update(tasks).set({ todayNo: no }).where(eq(tasks.id, id)).run();
    for (const id of was.by) db.update(tasks).set({ todayBy: "auto" }).where(eq(tasks.id, id)).run();
  });
}

/**
 * 候補(#1781)から今日やるに入れる。旗を付け、決めた物に番号が付いていれば、続きの番号も付ける。
 * 番号の無い物が残っている日は、旗だけにする(番号を付けると、先に決めた物より上に出てしまう)
 */
export function pickToday(id: string, actor: Actor, now = new Date()): Task | null {
  humanOnly(actor);
  return getDb().transaction(() => {
    const task = setToday(id, true, actor, now);
    if (!task || task.todayNo) return task;
    const loose = todayTasks(now).some((t) => t.id !== id && !isAutoMark(t) && t.status !== "done" && !t.todayNo);
    return loose ? task : toggleTodayNo(id, actor, now);
  });
}

/** その日の番号を全部外す(振り直す時)。旗は残す。外した件数を返す */
export function clearTodayNos(actor: Actor, now = new Date()): number {
  humanOnly(actor);
  const day = todayKey(now);
  const res = getDb()
    .update(tasks)
    .set({ todayNo: null })
    .where(and(eq(tasks.todayOn, day), isNotNull(tasks.todayNo)))
    .run();
  return res.changes;
}

/** 今日の準備(#1478)。下調べ(#458)の子タスクの様子 */
export interface TodayPrep {
  id: string;
  seq: number | null;
  state: PrepState;
  ai: string | null;
}

/**
 * 今日の準備の子タスク。開いている物があればそれ、無ければ旗を付けた後に頼んで閉じた物の新しい方。
 * 前の日に頼んで閉じた下調べは、今日の準備として出さない
 */
export function todayPrepOf(t: Pick<Task, "id" | "todayAt">): TodayPrep | null {
  const kids = getChildren(t.id).filter((c) => c.tags.includes(PREP_TAG));
  const open = kids.find((c) => !settled(c));
  const since = t.todayAt ?? "";
  const pick = open ?? kids.filter((c) => c.createdAt >= since).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0];
  if (!pick) return null;
  const ai = pick.assigneeId || (pick.claimedBy?.startsWith("ai:") ? pick.claimedBy.slice(3) : null);
  return { id: pick.id, seq: pick.seq, state: prepState(pick), ai };
}

/** その日の今日やる(Archive を除く。済んだ物は残す)を、今日やるの並びで返す。今日の準備の様子を添える */
export function todayTasks(now = new Date()): (Task & { todayPrep: TodayPrep | null; todayTheme: string | null })[] {
  const day = todayKey(now);
  const rows = getDb()
    .select()
    .from(tasks)
    .where(and(eq(tasks.todayOn, day), ne(tasks.status, "archived")))
    .all()
    .map(toApi);
  // 分野(テーマ。#640 の決まり)も添える(#1483)。目標の欄が分野ごとの今日やるの数を出し、行に分野の札を付ける
  const settings = getFrameSettings();
  return sortToday(rows, day).map((t) => ({ ...t, todayPrep: todayPrepOf(t), todayTheme: categoryOf(t, settings) }));
}

/** 1行にそろえる(改行・続く空白を1つの空白に) */
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * 今日やりたい事(#1478)を書く・消す。今日の旗が付いている物だけ。空にすると消える。
 * タスクの更新に数えない(旗と同じ)。その日だけ効く
 */
export function setTodayNote(id: string, raw: unknown, actor: Actor, now = new Date()): Task | null {
  humanOnly(actor);
  if (typeof raw !== "string") throw new ValidationError("今日やりたい事は、文字で送ってください");
  const text = oneLine(raw);
  if (text.length > TODAY_NOTE_MAX) throw new ValidationError(`今日やりたい事は${TODAY_NOTE_MAX}文字までです`);
  const db = getDb();
  const row = db.select().from(tasks).where(eq(tasks.id, id)).get();
  if (!row) return null;
  if (row.todayOn !== todayKey(now)) throw new ValidationError("先に、今日やるの旗を付けてください");
  const todayNote = text || null;
  db.update(tasks).set({ todayNote }).where(eq(tasks.id, id)).run();
  return toApi({ ...row, todayNote });
}

/**
 * 今日の現況(#1531)を書く・消す。今どこまで進んだかの1行。書くたびに上書きする(人間が A を選んだ。質問675)。
 * 人間・各 AI・秘書の誰でも書ける(書いた人と時刻を残し、画面で名前の札を出す)。今日の旗が付いている物だけ。
 * 空にすると消える。タスクの更新に数えない(旗・今日やりたい事と同じ)。前の文は残さない(AI はコメントにも書くので、履歴はそちらに残る)
 */
export function setTodayStatus(id: string, raw: unknown, actor: Actor, now = new Date()): Task | null {
  if (typeof raw !== "string") throw new ValidationError("現況は、文字で送ってください");
  const text = oneLine(raw);
  if (text.length > TODAY_STATUS_MAX) throw new ValidationError(`現況は${TODAY_STATUS_MAX}字までです(今は${text.length}字)`);
  const db = getDb();
  const row = db.select().from(tasks).where(eq(tasks.id, id)).get();
  if (!row) return null;
  if (row.todayOn !== todayKey(now)) throw new ValidationError("現況は、今日やるのタスクだけに書けます(先に、今日やるの旗が要ります)");
  const fields = text
    ? { todayStatus: text, todayStatusAt: now.toISOString(), todayStatusBy: actor }
    : { todayStatus: null, todayStatusAt: null, todayStatusBy: null };
  db.update(tasks).set(fields).where(eq(tasks.id, id)).run();
  return toApi({ ...row, ...fields });
}

/** 今日やるのタスクに、AI が現況を添えずに報告・コメントを書いた時の一言(#1531) */
export const TODAY_STATUS_NUDGE =
  "このタスクは今日やるに入っています。報告・コメントを書く時は、today_status に現況の1行(今どこまで進んだか。60字まで)も添えてください。人間のホームの今日やるの行に出ます";

/**
 * AI の報告・コメントに添えた現況(#1531)を書く。報告・コメントは止めない。AI に返す一言を返す(無ければ null)。
 * - 添えて書けた → null
 * - 添えたが書けなかった(今日やるに無い・長すぎる) → 「現況は残しませんでした: 訳」
 * - 添えていないが、今日やるのタスク → 次から添えるよう頼む一言
 */
export function todayStatusFromAi(id: string, raw: string | undefined, actor: Actor, now = new Date()): string | null {
  if (raw === undefined) {
    const row = getDb().select({ todayOn: tasks.todayOn }).from(tasks).where(eq(tasks.id, id)).get();
    return row?.todayOn === todayKey(now) ? TODAY_STATUS_NUDGE : null;
  }
  try {
    setTodayStatus(id, raw, actor, now);
    return null;
  } catch (e) {
    if (e instanceof ValidationError) return `現況は残しませんでした: ${e.message}`;
    throw e;
  }
}

/**
 * 今日やりたい事を書き、AI に今日の準備を頼む(#1478)。下調べ(#458)の子タスクとして作る。
 * 頼む AI は、名指しが無ければ共有プール(持ち場の AI が拾う)。締切は今日(人間が今日手を付けるため)。
 * 開いている下調べがあれば重ねて作らず、一言をコメントで渡す。AI の担当のタスクには頼まない(メモだけ書ける)
 */
export function requestTodayPrep(
  id: string,
  raw: unknown,
  actor: Actor,
  aiId?: string,
  now = new Date()
): { task: Task; child: Task; created: boolean } | null {
  humanOnly(actor);
  const row = getDb().select().from(tasks).where(eq(tasks.id, id)).get();
  if (!row) return null;
  if (row.assigneeType === "ai") throw new ValidationError("AI の担当のタスクには、準備を頼めません。メモだけ残せます");
  const noted = setTodayNote(id, raw, actor, now);
  if (!noted?.todayNote) throw new ValidationError("今日やりたい事を書いてから頼んでください");
  const res = requestPrep(id, noted.todayNote, actor, aiId, { wish: true, workDate: todayKey(now) });
  if (!res) return null;
  return { task: { ...res.parent, todayNote: noted.todayNote }, child: res.child, created: res.created };
}

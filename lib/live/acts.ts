/**
 * 声で決めてよい物(#1825。人間が決めた): 今日やるの印・自分用のメモ・やる時刻。どれも、秘書の窓の「戻す」1回で前の形に戻せる。
 * 新しいタスクは、秘書の窓に札(案)を出すだけ。完了・担当・AI への頼みは、声では決めない。
 *
 * 人間の声で決めた事なので、人間の操作として書く(札を押した時と同じ)。書くのは話し相手の AI なので、
 * 人間が言った言葉(said)と一緒に残し、秘書の窓に出す
 */
import { sql } from "drizzle-orm";
import { blockText, parseSlot, slotBlock } from "../chat/slot";
import { addProposal, hasEstimate } from "../chat/store";
import { getDb } from "../db";
import { addMemo, deleteTask, getTask, getTaskActivity, listTasks, type Task, updateTask, ValidationError } from "../tasks";
import { putBackToday, setToday, type TodayWas } from "../todayMark";
import { isTodayOn, todayKey } from "../todayMarkRules";
import type { AppChangeKind } from "./changes";
import { MEMO_MAX, SAID_MAX } from "./rules";
import { type TalkRow, talkFor } from "./talks";

export const LIVE_WHAT = ["today_on", "today_off", "memo", "time", "card"] as const;
export type LiveWhat = (typeof LIVE_WHAT)[number];
export interface LiveInput {
  talk: string;
  what: LiveWhat;
  seq?: number;
  text?: string;
  said: string;
}

interface TimeWas {
  scheduledDate: string;
  dueDate: string;
  timeBlockStart: string;
  timeBlockEnd: string;
  estimateMin: number;
}
/** 戻す時に使う前の値。mark が null なら、旗は無かった。time の put は、声で置いた形(その後に人間が変えていたら、戻さない) */
type Undo =
  | { mark: TodayWas | null }
  | { memo: number }
  | { was: TimeWas; put: TimeWas }
  /** ふつうの道具で変えた物(lib/live/changes.ts)。変えた欄の前と後・足した物・戻せない物(消した) */
  | { change: { before: Record<string, unknown>; after: Record<string, unknown> } }
  | { add: true }
  | { none: true };

interface ActRow {
  id: number;
  talk_id: number;
  at: string;
  kind: LiveWhat | AppChangeKind;
  task_id: string;
  text: string;
  said: string;
  undo: string;
  undone_at: string | null;
}
/** 秘書の窓に出す、声で変えた物 */
export interface LiveAct {
  id: number;
  taskId: string;
  text: string;
  /** 人間が言った言葉。ふつうの道具で変えた物には無い */
  said: string;
  undone: boolean;
  /** 1回で戻せるか */
  canUndo: boolean;
  /** タスクがまだ有り、開けるか */
  open: boolean;
}
const view = (r: ActRow): LiveAct => ({
  id: r.id,
  taskId: r.task_id,
  text: r.text,
  said: r.said,
  undone: !!r.undone_at,
  canUndo: r.kind !== "task_delete",
  open: r.kind !== "task_delete" && !(r.kind === "task_add" && !!r.undone_at),
});

export const actsOf = (talkId: number): LiveAct[] => getDb().all<ActRow>(sql`SELECT * FROM live_acts WHERE talk_id = ${talkId} ORDER BY id`).map(view);

const short = (t: Pick<Task, "title">) => (t.title.length > 40 ? `${t.title.slice(0, 40)}…` : t.title);

/** 声で頼まれた事を当てる。声で返せる1文を返す */
export function liveDo(input: LiveInput, actor: string, now = new Date()): string {
  const said = input.said.trim();
  if (!said) throw new ValidationError("said に、人間が言った言葉をそのまま書いてください");
  if (said.length > SAID_MAX) throw new ValidationError(`said は${SAID_MAX}字までです。頼まれた所だけを書いてください`);
  const text = (input.text ?? "").trim();
  if (text.length > MEMO_MAX) throw new ValidationError(`text は${MEMO_MAX}字までです`);
  const db = getDb();
  return db.transaction(() => {
    if (input.what === "card") {
      if (!text) throw new ValidationError("card は、text に新しいタスクの題名を書いてください");
      if (text.length > 100) throw new ValidationError("題名は100字までにしてください");
      const talk = talkFor(input.talk, actor, now);
      const same = db.get(sql`SELECT 1 FROM chat_proposals WHERE conversation_id = ${talk.conversation_id} AND message_id = 0 AND title = ${text} AND dismissed_at IS NULL`);
      if (same) return `「${text}」の案は、もう秘書の窓に出ています`;
      addProposal(talk.conversation_id, 0, { title: text, description: `声の会話で出た案。言った言葉: 「${said}」`, assignee: "human" }, now);
      return `「${text}」を、秘書の窓に案として出しました。画面で押すとタスクになります`;
    }
    if (!input.seq) throw new ValidationError("seq に、タスクの番号を書いてください");
    const task = listTasks({ q: `#${input.seq}` })[0];
    if (!task) throw new ValidationError(`#${input.seq} のタスクは見つかりませんでした`);
    const talk = talkFor(input.talk, actor, now);
    const done = apply(task, input.what, text, now);
    if (!done) return "もうその形です。何も変えていません";
    save(talk, task.id, input.what, done, said, now);
    return `${done.text}。秘書の窓の「戻す」で、元に戻せます`;
  });
}

function save(talk: TalkRow, taskId: string, what: LiveWhat, done: { text: string; undo: Undo }, said: string, now: Date) {
  getDb().run(sql`INSERT INTO live_acts (talk_id, at, kind, task_id, text, said, undo)
    VALUES (${talk.id}, ${now.toISOString()}, ${what}, ${taskId}, ${done.text}, ${said}, ${JSON.stringify(done.undo)})`);
}

const timeOf = (t: Task): TimeWas => ({
  scheduledDate: t.scheduledDate ?? "",
  dueDate: t.dueDate ?? "",
  timeBlockStart: t.timeBlockStart ?? "",
  timeBlockEnd: t.timeBlockEnd ?? "",
  estimateMin: t.estimateMin ?? 0,
});

/** 変えて、戻す時に使う前の値を返す。もうその形なら null */
function apply(task: Task, what: Exclude<LiveWhat, "card">, text: string, now: Date): { text: string; undo: Undo } | null {
  const name = `「${short(task)}」`;
  if (what === "today_on" || what === "today_off") {
    const on = what === "today_on";
    if (isTodayOn(task, todayKey(now)) === on) return null;
    const { todayAt, todayNo, todayBy, todayPrev } = task;
    setToday(task.id, on, "human", now);
    return { text: on ? `${name}を今日やるに入れました` : `${name}を今日やるから外しました`, undo: { mark: on ? null : { todayAt, todayNo, todayBy, todayPrev } } };
  }
  if (what === "memo") {
    if (!text) throw new ValidationError("memo は、text にメモの中身を書いてください");
    addMemo(task.id, text);
    const row = getDb().get<{ id: number }>(sql`SELECT max(id) AS id FROM activity_log WHERE task_id = ${task.id} AND action = 'memo'`)!;
    return { text: `${name}にメモを足しました: ${text}`, undo: { memo: row.id } };
  }
  if (task.assigneeType === "ai") throw new ValidationError("AI の担当のタスクの時刻は、声では変えられません");
  if (["done", "archived"].includes(task.status)) throw new ValidationError("済んだタスクには、時刻を付けられません");
  const m = /^(\d{4}-\d{2}-\d{2})\s+(\S.*)$/.exec(text);
  if (!m) throw new ValidationError("time は、text に「2026-01-05 15:00」か「2026-01-05 15:00-16:00」の形で書いてください");
  const b = slotBlock(m[1], parseSlot(m[2]), hasEstimate(task) ? task.estimateMin : null);
  if (task.timeBlockStart === b.start && (task.timeBlockEnd ?? null) === b.end) return null;
  const was = timeOf(task);
  const next = updateTask(task.id, { scheduledDate: m[1], timeBlockStart: b.start, timeBlockEnd: b.end ?? "" }, "human")!;
  const put = timeOf(next);
  const moved = put.dueDate !== was.dueDate ? `。締切も${Number(put.dueDate.slice(5, 7))}月${Number(put.dueDate.slice(8))}日に動きました` : "";
  return { text: `${name}を ${blockText(b.start, b.end)} にやる事にしました${moved}`, undo: { was, put } };
}

/** ふつうの道具で変えた欄を、前の値に戻す。その後に変わっていたら、上書きしないで断る */
function putBack(task: Task, { before, after }: { before: Record<string, unknown>; after: Record<string, unknown> }) {
  const now = task as unknown as Record<string, unknown>;
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  if (!Object.keys(after).every((k) => same(now[k], after[k]))) throw new ValidationError("この後に、同じ所が変わっています。タスクを開いて直してください");
  // 空に戻す時、日や文の欄は空の文字、数の欄は null で送る
  const patch = Object.fromEntries(Object.entries(before).map(([k, v]) => [k, v ?? (k === "priority" || k === "estimateMin" ? null : "")]));
  // 人間の操作で予定日を動かすと、締切も一緒に動く事がある(#1021)。戻す時は、締切を動かさない
  if ("scheduledDate" in patch && !("dueDate" in patch)) patch.dueDate = task.dueDate ?? "";
  updateTask(task.id, patch as Parameters<typeof updateTask>[1], "human");
}

/** 足したタスクを消す。始めた物と、ほかの人の手が入った物は消さない */
function dropAdded(task: Task) {
  if (task.reportedAt || ["doing", "done", "archived"].includes(task.status)) throw new ValidationError("このタスクは、もう始めています。消す時は、タスクの画面で消してください");
  const touched = getTaskActivity(task.id).some((a) => a.actor !== task.createdBy && a.actor !== "system");
  if (touched) throw new ValidationError("このタスクには、もう書き込みがあります。消す時は、タスクの画面で消してください");
  deleteTask(task.id, "human");
}

/** 秘書の窓の「戻す」。2回押しても、1回だけ戻す */
export function undoAct(id: unknown, now = new Date()): LiveAct {
  const db = getDb();
  return db.transaction(() => {
    const row = Number.isInteger(id) ? db.get<ActRow>(sql`SELECT * FROM live_acts WHERE id = ${id as number}`) : undefined;
    if (!row) throw new ValidationError("戻す物が見つかりません");
    if (row.undone_at) return view(row);
    const undo = JSON.parse(row.undo) as Undo;
    if ("none" in undo) throw new ValidationError("消したタスクは、戻せません");
    const task = getTask(row.task_id);
    if (!task) throw new ValidationError("タスクが見つかりません");
    if ("mark" in undo) {
      // 旗は、その日だけの物。日が替わってから戻しても、今日の旗は動かさない
      if (todayKey(new Date(row.at)) !== todayKey(now)) throw new ValidationError("今日やるの印は、その日だけの物です。日が替わったので、戻す物はありません");
      if (undo.mark) putBackToday(row.task_id, undo.mark, "human", now);
      else setToday(row.task_id, false, "human", now);
    }
    else if ("memo" in undo) db.run(sql`DELETE FROM activity_log WHERE id = ${undo.memo} AND task_id = ${row.task_id} AND action = 'memo'`);
    else if ("was" in undo) {
      if (JSON.stringify(timeOf(task)) !== JSON.stringify(undo.put)) throw new ValidationError("この後に、日か時刻が変わっています。タスクを開いて直してください");
      updateTask(row.task_id, undo.was, "human");
    } else if ("change" in undo) putBack(task, undo.change);
    else dropAdded(task);
    db.run(sql`UPDATE live_acts SET undone_at = ${now.toISOString()} WHERE id = ${id as number}`);
    return view({ ...row, undone_at: now.toISOString() });
  });
}

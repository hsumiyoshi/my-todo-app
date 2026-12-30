/**
 * 声で頼まれた事を当てる(#1825・#1846・#1859。人間が決めた): 声ではっきり頼んだ事は、画面で押したのと同じ扱いにする。
 * - 戻せる物は、その場で行う: 今日やるの印と順番・メモ・やる日と時刻・締切・完了・片付け・新しいタスク・担当・AI への頼み・
 *   AI の質問と報告への返事(lib/live/reply.ts)。秘書の窓の「戻す」1回で前の形に戻る
 * - 削除と、戻せない事につながる返事(お金・外への送信・公開・本番など)は、読み上げて「はい」を待つ(live_yes。lib/live/confirm.ts)
 * - まだ決めていない思いつきは、秘書の窓に案を出すだけ(card)
 *
 * 人間の声で決めた事なので、人間の操作として書く(案を押した時と同じ)。書くのは話し相手の AI なので、
 * 人間が言った言葉(said)と一緒に残し、秘書の窓に出す
 */
import { sql } from "drizzle-orm";
import { blockText, parseSlot, slotBlock } from "../chat/slot";
import { addProposal, hasEstimate } from "../chat/store";
import { getDb } from "../db";
import { addMemo, deleteTask, getTask, getTaskActivity, type Task, updateTask, ValidationError } from "../tasks";
import { putBackToday, setToday, type TodayWas, undoOrder } from "../todayMark";
import { isTodayOn, todayKey } from "../todayMarkRules";
import { isWaitingOn } from "../place";
import { putBackVoice, setVoiceMark, voiceKind } from "../voiceMark";
import type { AppChangeKind } from "./changes";
import { askYes, CONFIRM_WHAT, runYes } from "./confirm";
import { add, ask, assign, type Change, close, type Done, isShut, type MoveUndo, order, reopen, setDue, short, taskOf, unask } from "./moves";
import { isUnsure, planReply, type Sent, unread, unsend } from "./reply";
import { MEMO_MAX, SAID_MAX } from "./rules";
import { type TalkRow, talkFor } from "./talks";

export const LIVE_WHAT = ["today_on", "today_off", "order", "memo", "time", "due", "done", "archive", "add", "assign", "ask", "voice_on", "voice_off", "card", ...CONFIRM_WHAT] as const;
export type LiveWhat = (typeof LIVE_WHAT)[number];
export interface LiveInput {
  talk: string;
  what: LiveWhat;
  seq?: number;
  /** order の時の、やる順に並べた番号 */
  seqs?: number[];
  text?: string;
  /** 報告の決める事ごとに選んだ、選択肢の文 */
  picks?: string[];
  /** 頼む相手・新しい担当 */
  to?: string;
  said: string;
}
export interface YesInput {
  talk: string;
  confirm: string;
  said: string;
}

interface TimeWas {
  scheduledDate: string;
  dueDate: string;
  timeBlockStart: string;
  timeBlockEnd: string;
  estimateMin: number;
}
/** 戻す時に使う前の値。mark が null なら、旗は無かった。time の put は、声で置いた形(その後に人間が変えていたら、戻さない)。doing は、日を先にして解けた「作業中」と、作業していた AI */
type Undo =
  | { mark: TodayWas | null }
  | { memo: number }
  /** 「声で話す」の印(#1852)の、前の時刻と、声で付け外しした後の時刻 */
  | { voice: string | null; set: string | null }
  | { was: TimeWas; put: TimeWas; doing?: { by: string | null; at: string | null } }
  /** 完了・新しいタスク・締切など(lib/live/moves.ts)。ふつうの道具で変えた物(lib/live/changes.ts)も、同じ形 */
  | MoveUndo
  /** 質問の答え・報告への返事(lib/live/reply.ts) */
  | Sent
  /** 戻せない物 */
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
  /** 戻した時に、AI がもう受け取っていたので、取り消しを伝えた */
  told?: true;
  /** タスクがまだ有り、開けるか */
  open: boolean;
}
/** タスクが無くなった物 */
const isGone = (r: ActRow) => r.kind === "task_delete" || r.kind === "delete";
function view(r: ActRow): LiveAct {
  const undo = JSON.parse(r.undo) as Undo;
  return {
    id: r.id,
    taskId: r.task_id,
    text: r.text,
    said: r.said,
    undone: !!r.undone_at,
    canUndo: !("none" in undo),
    ...("told" in undo ? { told: true as const } : {}),
    open: !isGone(r) && !((r.kind === "task_add" || r.kind === "add") && !!r.undone_at),
  };
}

export const actsOf = (talkId: number): LiveAct[] => getDb().all<ActRow>(sql`SELECT * FROM live_acts WHERE talk_id = ${talkId} ORDER BY id`).map(view);

function saidOf(raw: string): string {
  const said = raw.trim();
  if (!said) throw new ValidationError("said に、人間が言った言葉をそのまま書いてください");
  if (said.length > SAID_MAX) throw new ValidationError(`said は${SAID_MAX}字までです。頼まれた所だけを書いてください`);
  return said;
}

/** 声で返す1文 */
const tell = ({ text, note, undo }: Done<Undo>) => `${text}${note ? `。${note}` : ""}${"none" in undo ? "" : "。秘書の窓の「戻す」で、元に戻せます"}`;

/** 「はい」と答えた後に、読み上げたとおりの事を行う */
export function liveYes(input: YesInput, actor: string, now = new Date()): string {
  const yes = saidOf(input.said);
  return getDb().transaction(() => {
    const talk = talkFor(input.talk, actor, now);
    const { task, what, said, done } = runYes(input.confirm.trim(), talk.key, yes, now);
    save(talk, task.id, what, done, said, now);
    return tell(done);
  });
}

/** 声で頼まれた事を当てる。声で返せる1文を返す */
export function liveDo(input: LiveInput, actor: string, now = new Date()): string {
  const said = saidOf(input.said);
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
    const talk = talkFor(input.talk, actor, now);
    const hit = act(input, text, said, talk, now);
    if (!hit) return "もうその形です。何も変えていません";
    if (typeof hit === "string") return hit;
    save(talk, hit.task.id, input.what, hit.done, said, now);
    return tell(hit.done);
  });
}

/** 変えたタスクと、変えた事。何も変えない時は、返す文か null */
function act(input: LiveInput, text: string, said: string, talk: TalkRow, now: Date): { task: Task; done: Done<Undo> } | string | null {
  const { what } = input;
  if (what === "add") return add(text, input.to, said, talk.id);
  if (what === "order") return order(input.seqs ?? (input.seq ? [input.seq] : []), now);
  const task = taskOf(input.seq);
  if (what === "ask") return ask(task, text, input.to);
  if (what === "delete") return askYes(task, what, { text }, talk.key, said, now);
  if (what === "answer" || what === "redo") return reply(task, what, { text, picks: input.picks?.map((p) => p.trim()) }, said, talk, now);
  const done =
    what === "done" ? close(task, "done")
    : what === "archive" ? close(task, "archived")
    : what === "due" ? setDue(task, text, now)
    : what === "assign" ? assign(task, input.to)
    : what === "voice_on" || what === "voice_off" ? markVoice(task, what === "voice_on", now)
    : apply(task, what as "today_on" | "today_off" | "memo" | "time", text, now);
  return done && { task, done };
}

/** 質問の答え・報告への返事。はっきり選んだ物は、その場で送る。戻せない事につながる物は、読み上げる文を返す */
function reply(task: Task, what: "answer" | "redo", input: { text: string; picks?: string[] }, said: string, talk: TalkRow, now: Date): { task: Task; done: Done<Undo> } | string {
  if (what === "answer" && isUnsure(said)) throw new ValidationError("人間は、まだ迷っています。答えていません。「〜と答えていい?」と1回だけ聞き、はっきりした返事をもらってから呼んでください");
  const plan = planReply(task, what, input);
  return unread(task, plan) ?? (plan.risky ? askYes(task, what, input, talk.key, said, now) : { task, done: plan.send() });
}

function save(talk: TalkRow, taskId: string, what: LiveWhat, done: Done<Undo>, said: string, now: Date) {
  getDb().run(sql`INSERT INTO live_acts (talk_id, at, kind, task_id, text, said, undo)
    VALUES (${talk.id}, ${now.toISOString()}, ${what}, ${taskId}, ${done.text}, ${said}, ${JSON.stringify(done.undo)})`);
}

/** 「声で話す」の印を付ける・外す(#1852)。もうその形なら null */
function markVoice(task: Task, on: boolean, now: Date): Done<Undo> | null {
  if (!!voiceKind(task) === on) return null;
  const { voiceAt } = setVoiceMark(task.id, on, "human", now)!;
  return { text: on ? `「${short(task)}」に「声で話す」の印を付けました` : `「${short(task)}」の「声で話す」の印を外しました`, undo: { voice: task.voiceAt, set: voiceAt } };
}

const timeOf = (t: Task): TimeWas => ({
  scheduledDate: t.scheduledDate ?? "",
  dueDate: t.dueDate ?? "",
  timeBlockStart: t.timeBlockStart ?? "",
  timeBlockEnd: t.timeBlockEnd ?? "",
  estimateMin: t.estimateMin ?? 0,
});

/** 変えて、戻す時に使う前の値を返す。もうその形なら null */
function apply(task: Task, what: "today_on" | "today_off" | "memo" | "time", text: string, now: Date): Done<Undo> | null {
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
  if (isShut(task)) throw new ValidationError("済んだタスクの日と時刻は、変えられません");
  const m = /^(\d{4}-\d{2}-\d{2})(?:\s+(\S.*))?$/.exec(text);
  if (!m) throw new ValidationError("time は、text に日だけの「2027-01-05」か、時刻も付けた「2027-01-05 15:00」「2027-01-05 15:00-16:00」の形で書いてください");
  const [, date, slot] = m;
  // 年の替わり目に「1月4日」と言われた時の、年の取り違えを止める
  if (date < todayKey(now)) throw new ValidationError(`${date} は、もう過ぎた日です。年と日を確かめてください`);
  const b = slot ? slotBlock(date, parseSlot(slot), hasEstimate(task) ? task.estimateMin : null) : null;
  if (b ? task.timeBlockStart === b.start && (task.timeBlockEnd ?? null) === b.end : task.scheduledDate === date) return null;
  const was = timeOf(task);
  // 日だけの時は、前の時刻を新しい日へ移す(アプリが揃える)
  const next = updateTask(task.id, { scheduledDate: date, ...(b ? { timeBlockStart: b.start, timeBlockEnd: b.end ?? "" } : {}) }, "human")!;
  const put = timeOf(next);
  const stopped = task.status === "doing" && next.status !== "doing";
  const moved = put.dueDate !== was.dueDate ? `。締切も${Number(put.dueDate.slice(5, 7))}月${Number(put.dueDate.slice(8))}日に動きました` : "";
  const when = next.timeBlockStart ? `を ${blockText(next.timeBlockStart, next.timeBlockEnd)} にやる事にしました` : `の予定日を ${Number(date.slice(5, 7))}/${Number(date.slice(8))} にしました`;
  return {
    text: `${name}${when}${moved}${aiStart(next, stopped, now)}`,
    undo: { was, put, ...(stopped ? { doing: { by: task.claimedBy, at: task.claimedAt } } : {}) },
  };
}

/** AI の担当の物を先の日にした時に添える文。報告待ち・判断待ち・他者待ちは、始める日が変わらないので添えない */
function aiStart(t: Task, stopped: boolean, now: Date): string {
  if (t.assigneeType !== "ai" || !["todo", "backlog"].includes(t.status) || isWaitingOn(t) || t.scheduledDate! <= todayKey(now)) return "";
  return stopped ? "。AI は作業を止めて、その日から続けます" : "。AI が始めるのは、その日からです";
}

/** 声で動かした日と時刻を、前の形に戻す。日を先にして解けた「作業中」も戻す(その後に誰かが動かしていたら、日だけを戻す) */
function putBackTime(task: Task, { was, put, doing }: { was: TimeWas; put: TimeWas; doing?: { by: string | null; at: string | null } }) {
  if (JSON.stringify(timeOf(task)) !== JSON.stringify(put)) throw new ValidationError("この後に、日か時刻が変わっています。タスクを開いて直してください");
  const resume = !!doing && task.status === "todo" && !task.claimedBy;
  // 作業中の物は、状態も一緒に送る(日だけを先の日へ戻すと、また作業中が解ける)
  updateTask(task.id, { ...was, ...(resume || task.status === "doing" ? { status: "doing" } : {}) }, "human", resume ? { reason: "undo" } : {});
  if (resume && doing.by) getDb().run(sql`UPDATE tasks SET claimed_by = ${doing.by}, claimed_at = ${doing.at} WHERE id = ${task.id}`);
}

/** ふつうの道具で変えた欄を、前の値に戻す。その後に変わっていたら、上書きしないで断る */
function putBack(task: Task, { before, after }: Change) {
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
  // 声で作った物は、作った人が人間なので、作った記録のほかは「手が入った」と数える
  const touched = getTaskActivity(task.id).some((a) => a.actor !== "system" && (task.createdBy === "human" ? a.action !== "create" : a.actor !== task.createdBy));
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
    let undo = JSON.parse(row.undo) as Undo;
    if ("none" in undo) throw new ValidationError(isGone(row) ? "消したタスクは、戻せません" : "この返事は、戻せません。タスクを開いて直してください");
    const task = getTask(row.task_id);
    if (!task) throw new ValidationError("タスクが見つかりません");
    if ("mark" in undo || "order" in undo) {
      // 旗と番号は、その日だけの物。日が替わってから戻しても、今日の旗は動かさない
      if (todayKey(new Date(row.at)) !== todayKey(now)) throw new ValidationError("今日やるの印は、その日だけの物です。日が替わったので、戻す物はありません");
      if ("order" in undo) undoOrder(undo.order, "human", now);
      else if (undo.mark) putBackToday(row.task_id, undo.mark, "human", now);
      else setToday(row.task_id, false, "human", now);
    }
    else if ("memo" in undo) db.run(sql`DELETE FROM activity_log WHERE id = ${undo.memo} AND task_id = ${row.task_id} AND action = 'memo'`);
    else if ("voice" in undo) putBackVoice(task.id, undo.voice, undo.set);
    else if ("was" in undo) putBackTime(task, undo);
    else if ("change" in undo) {
      putBack(task, undo.change);
      if (undo.claim) db.run(sql`UPDATE tasks SET claimed_by = ${undo.claim.by}, claimed_at = ${undo.claim.at} WHERE id = ${task.id}`);
    }
    else if ("closed" in undo) reopen(task, undo);
    else if ("ask" in undo) unask(task, undo);
    else if ("sent" in undo) {
      if (unsend(task, undo, now)) undo = { ...undo, told: true };
    }
    else dropAdded(task);
    const next = { ...row, undone_at: now.toISOString(), undo: JSON.stringify(undo) };
    db.run(sql`UPDATE live_acts SET undone_at = ${next.undone_at}, undo = ${next.undo} WHERE id = ${id as number}`);
    return view(next);
  });
}

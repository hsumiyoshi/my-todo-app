/**
 * 声ではっきり頼まれた事のうち、画面で押すのと同じに、その場で行う物(#1846。人間が決めた):
 * 完了・片付け・新しいタスク・締切・担当・AI への頼み・今日やるの順番。どれも、秘書の窓の「戻す」1回で前の形に戻せる。
 * AI の質問と報告への返事は lib/live/reply.ts、読み上げてから行う物(削除など)は lib/live/confirm.ts
 */
import { sql } from "drizzle-orm";
import { getAiAliases } from "../aliases";
import { getDb } from "../db";
import { VOICE_PEN } from "../pen";
import { sendTo, writeHumanComment } from "../reach";
import { type Decision, readDecisions } from "../reportDecisions";
import { tasklessError } from "../taskless";
import { createTask, getTask, getTaskActivity, isReportPending, listTasks, revertStatus, type Task, updateTask, ValidationError } from "../tasks";
import { orderToday, type OrderWas } from "../todayMark";
import { todayKey } from "../todayMarkRules";
import { ORDER_MAX } from "./rules";

/** 変えた物。text は秘書の窓にも残す文、note は声で返す時だけ添える文 */
export interface Done<U = MoveUndo> {
  text: string;
  note?: string;
  undo: U;
}
/** 変えた欄の、前と後 */
export interface Change {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}
/** 閉じる前の形。asks は取り下げになった質問、since はその前の最後の記録の番号、who は待ち相手、by・at は作業していた AI */
export interface Closed {
  closed: "done" | "archived";
  asks: number[];
  since: number;
  who: string | null;
  by: string | null;
  at: string | null;
}
/** 送った頼み。opened は、完了した物に送って、完了から戻した時 */
export interface Asked {
  ask: number;
  opened: boolean;
}
/** claim は、担当を変えて解けた、AI の着手 */
export type MoveUndo = Closed | Asked | { add: true } | { change: Change; claim?: { by: string; at: string | null } } | { order: OrderWas };

export const short = (t: Pick<Task, "title">) => (t.title.length > 40 ? `${t.title.slice(0, 40)}…` : t.title);
const md = (d: string) => `${Number(d.slice(5, 7))}月${Number(d.slice(8))}日`;
export const isShut = (t: Pick<Task, "status">) => ["done", "archived"].includes(t.status);

/** タスクの番号から引く */
export function taskOf(seq: number | undefined): Task {
  if (!seq) throw new ValidationError("seq に、タスクの番号を書いてください");
  const task = listTasks({ q: `#${seq}` })[0];
  if (!task) throw new ValidationError(`#${seq} のタスクは見つかりませんでした`);
  return task;
}

const flat = (s: string) => s.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
/** 「開発AI」のような呼び名か、AI の名前から引く。タスクを読まない AI には、頼めない */
function aiOf(raw: string): { id: string; name: string } {
  const all = Object.entries(getAiAliases());
  const key = flat(raw.replace(/^ai:/, ""));
  const hit = all.find(([id, name]) => flat(id) === key || flat(name) === key);
  if (!hit) throw new ValidationError(`「${raw.trim()}」という AI は見つかりませんでした。頼めるのは、${all.filter(([id]) => !tasklessError(id)).map(([, name]) => name).join("・")}です`);
  const no = tasklessError(hit[0]);
  if (no) throw new ValidationError(no);
  return { id: hit[0], name: hit[1] };
}
const isHuman = (raw: string) => ["human", "人間", "自分", "私", "俺", "あなた"].includes(raw.trim());

/** 完了にする・片付ける(Archive)。AI の報告が返事を待つ物は、報告で「完了にする」「取り下げる」を選んだのと同じ */
export function close(task: Task, to: "done" | "archived"): Done<Closed> | null {
  if (task.status === to) return null;
  if (isShut(task)) throw new ValidationError(task.status === "done" ? "もう完了しています" : "もう片付けたタスクです");
  const db = getDb();
  const since = db.get<{ id: number | null }>(sql`SELECT max(id) AS id FROM activity_log`)?.id ?? 0;
  const asks = db.all<{ id: number }>(sql`SELECT id FROM questions WHERE task_id = ${task.id} AND answered_at IS NULL`).map((q) => q.id);
  const left = isReportPending(task) && to === "done" ? decisionsOf(task.id) : [];
  updateTask(task.id, { status: to }, "human");
  const notes = [
    ...(left.length ? [`AI の報告に、決める事が${left.length}つありました: ${left.map((d) => d.ask).join(" / ")}`] : []),
    ...(asks.length ? ["AI の質問は、答えずに取り下げました"] : []),
  ];
  return {
    text: `「${short(task)}」を${to === "done" ? "完了にしました" : "片付けました"}`,
    ...(notes.length ? { note: notes.join("。") } : {}),
    undo: { closed: to, asks, since, who: task.waitingFor, by: task.claimedBy, at: task.claimedAt },
  };
}

/** いちばん新しい報告の「決める事」 */
export function decisionsOf(id: string): Decision[] {
  for (const a of getTaskActivity(id)) {
    if (a.action !== "comment") continue;
    const d = JSON.parse(a.detail ?? "{}") as { kind?: string; decisions?: unknown };
    if (d.kind === "report") return readDecisions(d.decisions);
  }
  return [];
}

/** 完了・片付けを戻す。取り下げになった質問も、答え待ちに戻す */
export function reopen(task: Task, u: Closed) {
  if (task.status !== u.closed) throw new ValidationError("この後に、状態が変わっています。タスクを開いて直してください");
  const db = getDb();
  for (const id of u.asks) db.run(sql`UPDATE questions SET answer = NULL, answered_by = NULL, answered_at = NULL WHERE id = ${id} AND task_id = ${task.id}`);
  if (u.asks.length) db.run(sql`DELETE FROM activity_log WHERE task_id = ${task.id} AND id > ${u.since} AND action = 'comment' AND actor = 'human' AND json_extract(detail, '$.kind') = 'withdraw'`);
  const back = revertStatus(task.id, "human", u.closed)!;
  if (back.status === "waiting") db.run(sql`UPDATE tasks SET waiting_for = ${u.who} WHERE id = ${task.id}`);
  // AI が着手していた物は、その AI の物に戻す
  if (u.by) db.run(sql`UPDATE tasks SET claimed_by = ${u.by}, claimed_at = ${u.at} WHERE id = ${task.id}`);
}

/** 新しいタスクを、その場で作る。1行目が題名、2行目からが説明。同じ会話で同じ題名の物を作っていたら、作らずに知らせる(返事が途切れて、もう一度届いた時) */
export function add(text: string, to: string | undefined, said: string, talkId: number): { task: Task; done: Done } | string {
  const [first, ...rest] = text.split("\n");
  const title = first.trim();
  if (!title) throw new ValidationError("add は、text の1行目に、新しいタスクの題名を書いてください");
  if (title.length > 100) throw new ValidationError("題名は100字までにしてください。細かい事は、2行目から書いてください");
  const same = getDb().get<{ seq: number }>(sql`SELECT t.seq FROM live_acts a JOIN tasks t ON t.id = a.task_id WHERE a.talk_id = ${talkId} AND a.kind IN ('add', 'task_add') AND t.title = ${title}`);
  if (same) return `「${title}」は、もう #${same.seq} として作ってあります`;
  const ai = to?.trim() && !isHuman(to) ? aiOf(to) : null;
  const task = createTask(
    {
      title,
      description: [rest.join("\n").trim(), `声の会話で頼んだ。言った言葉: 「${said}」`].filter(Boolean).join("\n\n"),
      status: "todo",
      ...(ai ? { assigneeType: "ai", assigneeId: ai.id } : { assigneeType: "human" }),
    },
    "human"
  );
  return { task, done: { text: `新しいタスク「${short(task)}」を作りました(#${task.seq}・${ai ? ai.name : "あなた"}の担当)`, undo: { add: true } } };
}

/** 人間が画面で変えたのと同じに、欄を変える。戻す時に使う前の値も返す */
function change(task: Task, patch: Parameters<typeof updateTask>[1], keys: (keyof Task)[]): { change: Change } {
  const next = updateTask(task.id, patch, "human")!;
  const moved = keys.filter((k) => (task[k] ?? null) !== (next[k] ?? null));
  const pick = (t: Task) => Object.fromEntries(moved.map((k) => [k, t[k] ?? null]));
  return { change: { before: pick(task), after: pick(next) } };
}

/** 締切だけを変える。予定日は動かさない(AI が作業中の物の予定日を先にすると、作業が止まる) */
export function setDue(task: Task, text: string, now: Date): Done | null {
  if (isShut(task)) throw new ValidationError("済んだタスクの締切は、変えられません");
  const due = ["なし", "無し", "none"].includes(text.toLowerCase()) ? "" : text;
  if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new ValidationError("due は、text に締切の日を「2027-01-05」の形で書いてください。締切を外す時は「なし」");
  if (due && due < todayKey(now)) throw new ValidationError(`${due} は、もう過ぎた日です。年と日を確かめてください`);
  const was = task.dueDate ?? "";
  if (was === due) return null;
  const undo = change(task, { dueDate: due }, ["dueDate"]);
  const name = `「${short(task)}」の締切`;
  return {
    text: !due ? `${name}(${md(was)})を外しました` : was ? `${name}を、${md(was)}から${md(due)}に変えました` : `${name}を、${md(due)}にしました`,
    ...(due && task.scheduledDate && task.scheduledDate > due ? { note: `予定日は${md(task.scheduledDate)}のままで、締切より後です` } : {}),
    undo,
  };
}

/** 担当を変える。AI に渡す時は、Inbox・Backlog の物を Todo へ出す(画面で渡すのと同じ。AI は Todo の物だけを始める) */
export function assign(task: Task, to: string | undefined): Done | null {
  if (!to?.trim()) throw new ValidationError("assign は、to に新しい担当(human か、AI の呼び名)を書いてください");
  if (isShut(task)) throw new ValidationError("済んだタスクの担当は、変えられません");
  if (isReportPending(task)) throw new ValidationError("AI の報告が、返事を待っています。先に、完了にするか、続けて頼むかを聞いてください");
  if (task.status === "waiting") throw new ValidationError("AI の質問が、答えを待っています。先に、質問の答えを聞いてください");
  const ai = isHuman(to) ? null : aiOf(to);
  if (ai ? task.assigneeType === "ai" && task.assigneeId === ai.id : task.assigneeType !== "ai") return null;
  // AI が作業中の物を引き取ったら、手を止めてもらう
  const status = ai ? (["inbox", "backlog"].includes(task.status) ? ("todo" as const) : null) : task.status === "doing" && task.claimedBy ? ("todo" as const) : null;
  const undo = change(task, { ...(ai ? { assigneeType: "ai", assigneeId: ai.id } : { assigneeType: "human" }), ...(status ? { status } : {}) }, ["assigneeType", "assigneeId", "status"]);
  const held = task.claimedBy ? { claim: { by: task.claimedBy, at: task.claimedAt } } : {};
  return { text: `「${short(task)}」の担当を、${ai ? ai.name : "あなた"}に変えました`, undo: { ...undo, ...held } };
}

/** AI に頼む。人間が画面で「AI に送る」のと同じに届く。to を省くと、画面の初めの値と同じ相手に送る */
export function ask(task: Task, text: string, to: string | undefined): { task: Task; done: Done<Asked> } {
  if (!text) throw new ValidationError("ask は、text に、AI に頼む事を書いてください");
  if (task.status === "archived") throw new ValidationError("片付けたタスクの事は、頼めません。タスクを戻してから頼んでください");
  const sent = writeHumanComment(task, text, to?.trim() ? aiOf(to).id : sendTo(task), VOICE_PEN);
  if (!sent?.sentTo) throw new ValidationError("送り先の AI が見つかりませんでした。to に、AI の呼び名を書いてください");
  const row = getDb().get<{ id: number; taskId: string }>(sql`SELECT id, task_id AS taskId FROM activity_log WHERE action = 'comment' AND actor = 'human' ORDER BY id DESC LIMIT 1`)!;
  const at = getTask(row.taskId)!;
  return { task: at, done: { text: `「${short(task)}」の事を、${sent.sentTo}に頼みました: ${text}`, undo: { ask: row.id, opened: at.id === task.id && task.status === "done" } } };
}

/** 送った頼みを取り消す。AI が何かを書いた・始めた後は、取り消さない(消すと、AI の返事だけが残る) */
export function unask(task: Task, { ask: id, opened }: Asked) {
  const db = getDb();
  if (db.get(sql`SELECT 1 FROM activity_log WHERE task_id = ${task.id} AND id > ${id} AND actor LIKE 'ai:%'`)) {
    throw new ValidationError("AI が、もう受け取っています。取り消す時は、タスクにコメントで書いてください");
  }
  db.run(sql`DELETE FROM activity_log WHERE id = ${id} AND task_id = ${task.id} AND action = 'comment' AND actor = 'human'`);
  // 完了した物に送った時は、送る前に完了から戻してある(#1816)。元の完了に戻す
  if (opened && task.talk && task.status === "todo") updateTask(task.id, { status: "done" }, "human");
}

/** 今日やるの順番を、言った順に付ける。前から番号のある残りは、その後ろに続ける */
export function order(seqs: number[] | undefined, now: Date): { task: Task; done: Done<{ order: OrderWas }> } | null {
  const list = [...new Set(seqs ?? [])];
  if (!list.length) throw new ValidationError("order は、seqs に、タスクの番号を、やる順に並べて書いてください");
  if (list.length > ORDER_MAX) throw new ValidationError(`順番は、一度に${ORDER_MAX}件までです`);
  const rows = list.map(taskOf);
  const res = orderToday(rows.map((t) => t.id), "human", now);
  if (!res) return null;
  const say = res.list.filter((t) => !isShut(t)).map((t) => `${t.todayNo}番「${short(t)}」`);
  return { task: rows[0], done: { text: `今日やるの順番を決めました。${say.join("、")}`, undo: { order: res.was } } };
}

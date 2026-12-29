/**
 * 受付のチャット(#1156)の話と発言の置き場。
 *
 * - 1つの話(chat_conversations)に、発言(chat_messages)を足していく。足した発言は書き換えない。
 *   Claude API は、前の発言・決まり文(system)・道具の一覧が1文字でも変わると、考えた跡(thinking)とキャッシュを捨てる
 * - 6時間あけて話しかけたら、新しい話にする(前の話を毎回読み直すと費用が増える)。話が長くなった時も新しい話にする
 * - 受付の札(タスクにしたい物)は chat_proposals。人間が押すとタスクを作り、外すと消える。
 *   直す札(#1161。kind=update)は、押すと人間の操作としてタスクを直す
 *   頼みの札(#1225。kind=skill)は、押すと頼み(lib/chat/skills.ts)を名前で登録するか、手順を直す
 *   見積もりの札(#1245。kind=estimates)は、人間が選んだ行のタスクにだけ、見積もり(分)を付ける
 *   タスクの札と直す札にも、見積もりを1つ添えられる(#1245。estimate_min)
 *   覚える札(#1336。kind=note)は、押すと人間の言葉として、クローンの採った決まりになる(lib/chat/chief.ts)
 *   秘書長の判断の札(#1336。kind=judgment)は、人間が「そのとおり」「違う」で答える。何も変えない(lib/chat/chief.ts)
 *   振り分けの札(#1348。kind=route)・順番の札(kind=order)は、人間が「このとおりにする」か「違う」で答える(lib/chief/cards.ts)
 *   秘書長がアプリから出した札(#1348。今の詰まりへの提案)は、発言に付けず message_id = 0 で残っている。#1754 で出すのをやめた。答えの無い物は、話が替わる時に新しい話へ移す
 *   どうなったかは、人間の次の発言の頭に【アプリ】の文で受付に伝える(前の発言は書き換えない)
 * - 人間の発言に添えた写真(#1177)は chat_images。決まりは lib/chat/images.ts
 * - 人間の発言に添えたファイル(#1794)は chat_files。決まりは lib/chat/files.ts
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { getAiAliases } from "../aliases";
import { actsOf, type LiveAct } from "../live/acts";
import { aboutLines, summaryOf, type TalkRow, type TalkSummary } from "../live/talks";
import { homeProject } from "../aiFeed";
import { parseQuickInput } from "../quickparse";
import { STATUS_LABEL_JA } from "../labels";
import { writeHumanComment } from "../reach";
import { SECRETARY_PEN } from "../pen";
import { createTask, getTask, todayStr, updateTask, ValidationError, type Task } from "../tasks";
import { CHAT_FILE_BYTES, chatFileCount, chatFileNote, chatFilesOf, conversationFileBytes, copyChatFilesToTask, expandFiles, type ChatFileMeta } from "./files";
import { chatImagesOf, copyChatImagesToTask, expandImages, photoCount, photoNote, type ChatImageMeta } from "./images";
import { findSkill, saveSkillByName, type Skill } from "./skills";
import { movesToTodo } from "@/components/handOver";
import { assertEstimateFits, blockText, parseSlot, SLOT_NONE, slotBlock, stretchBlock } from "./slot";
import { setTodayStatus } from "../todayMark";
import { CLONE_ACTOR } from "../clone/outcome";

/** この時間あけて話しかけたら、新しい話にする */
export const IDLE_HOURS = 6;
/** 秘書が自分の番で出したまとめ(#1837)に、人間がまだ答えていない話を、続ける時間 */
export const LEAD_KEEP_HOURS = 24;
/** 1回の呼び出しで読む量がこれを越えたら、次は新しい話にする(トークン) */
export const MAX_CONTEXT_TOKENS = 120_000;
/** 画面に出す発言の数(1つの話の新しい方から) */
export const SHOW_ITEMS = 80;

/** 札の担当。受付には名前でなく、この短い札で選ばせる(セッション名に人の名前が入るため、API へ送らない) */
export const ASSIGNEES = {
  human: null,
  business: "claude-code:haruki",
  private: "claude-code:private",
  dev: "claude-code:app-dev",
} as const;
export type Assignee = keyof typeof ASSIGNEES;
export const ASSIGNEE_KEYS = Object.keys(ASSIGNEES) as Assignee[];

export function assigneeLabel(a: string): string {
  if (a === "human") return "あなた";
  const id = ASSIGNEES[a as Assignee];
  return (id && getAiAliases()[id]) || a;
}

interface ConvRow {
  id: number;
  started_at: string;
  last_at: string;
  closed_at: string | null;
  /** 話を始めた時の、決まり文と道具の一覧の印(#1160) */
  prompt_hash: string | null;
}
interface MsgRow {
  id: number;
  conversation_id: number;
  role: string;
  content: string;
  text: string | null;
  task_id: string | null;
  told_at: string | null;
  created_at: string;
}
interface PropRow {
  id: number;
  conversation_id: number;
  message_id: number;
  title: string;
  description: string | null;
  assignee: string;
  scheduled_date: string | null;
  due_date: string | null;
  task_id: string | null;
  dismissed_at: string | null;
  told_at: string | null;
  created_at: string;
  kind: "create" | "update" | "skill" | "estimates" | "note" | "judgment" | "route" | "order";
  target_task_id: string | null;
  changes: string | null;
  applied_at: string | null;
  /** 札から作るタスクに写す、写真とファイルの、人間の発言(#1177・#1794) */
  photo_message_id: number | null;
}

// ---- 話 ----

export function openConversation(): ConvRow | null {
  return getDb().get<ConvRow>(sql`SELECT * FROM chat_conversations WHERE closed_at IS NULL ORDER BY id DESC LIMIT 1`) ?? null;
}

function lastClosed(): ConvRow | null {
  return getDb().get<ConvRow>(sql`SELECT * FROM chat_conversations WHERE closed_at IS NOT NULL ORDER BY id DESC LIMIT 1`) ?? null;
}

function hasMessages(convId: number): boolean {
  return !!getDb().get(sql`SELECT 1 FROM chat_messages WHERE conversation_id = ${convId} LIMIT 1`);
}

/**
 * 人間が最後に書いた後に、秘書が自分の番で仕切った(#1837)話か。人間は、まだそのまとめに答えていない。
 * 夜に話した事のまとめに朝答えられるように、時間では話を替えない
 */
function awaitsHuman(convId: number): boolean {
  return !!getDb().get(sql`SELECT 1 FROM chat_usage WHERE conversation_id = ${convId} AND source = 'lead'
    AND at > coalesce((SELECT max(created_at) FROM chat_messages WHERE conversation_id = ${convId} AND role = 'user' AND text IS NOT NULL), '') LIMIT 1`);
}

/** 直近の呼び出しで読んだ量(入力・キャッシュ・出力の合計)。まだ呼んでいなければ 0 */
export function lastContextTokens(convId: number): number {
  const r = getDb().get<{ n: number }>(
    sql`SELECT input_tokens + cache_read_tokens + cache_write_tokens + output_tokens AS n FROM chat_usage WHERE conversation_id = ${convId} ORDER BY id DESC LIMIT 1`
  );
  return r?.n ?? 0;
}

export function closeConversation(now = new Date()): void {
  const open = openConversation();
  if (open && hasMessages(open.id)) getDb().run(sql`UPDATE chat_conversations SET closed_at = ${now.toISOString()} WHERE id = ${open.id}`);
}

/**
 * 話しかける先の話。開いている話が無いか、6時間あいたか(秘書のまとめに答えていない時は24時間)、長くなりすぎたか、
 * 決まり文と道具の一覧が変わった時(promptHash が違う)は、新しい話を作る。rolled は、新しくした訳(画面に1行で出す)。
 * files は、この発言に添えるファイルの長さと大きさ(#1794)。足すと長くなりすぎる時は、先に新しい話にする
 * (足した後に話が替わると、添えたばかりのファイルが次の発言で読めなくなる)
 */
export function conversationForTurn(now = new Date(), promptHash: string | null = null, files = { tokens: 0, bytes: 0 }): { id: number; rolled: "idle" | "long" | "rules" | null } {
  const db = getDb();
  const open = openConversation();
  let rolled: "idle" | "long" | "rules" | null = null;
  if (open && hasMessages(open.id)) {
    if (now.getTime() - new Date(open.last_at).getTime() > (awaitsHuman(open.id) ? LEAD_KEEP_HOURS : IDLE_HOURS) * 3_600_000) rolled = "idle";
    else if (lastContextTokens(open.id) + files.tokens > MAX_CONTEXT_TOKENS) rolled = "long";
    else if (files.bytes > 0 && conversationFileBytes(open.id) + files.bytes > CHAT_FILE_BYTES) rolled = "long";
    else if (promptHash && open.prompt_hash !== promptHash) rolled = "rules";
    if (!rolled) return { id: open.id, rolled: null };
    db.run(sql`UPDATE chat_conversations SET closed_at = ${now.toISOString()} WHERE id = ${open.id}`);
  } else if (open) {
    if (promptHash && open.prompt_hash !== promptHash) db.run(sql`UPDATE chat_conversations SET prompt_hash = ${promptHash} WHERE id = ${open.id}`);
    return { id: open.id, rolled: null };
  }
  const at = now.toISOString();
  const r = db.get<{ id: number }>(sql`INSERT INTO chat_conversations (started_at, last_at, prompt_hash) VALUES (${at}, ${at}, ${promptHash}) RETURNING id`);
  // 前の話は、替えた話か、人間が「新しい話」で閉じた話(開いた話が無い時は、いちばん新しく閉じた話)
  const prev = open ?? lastClosed();
  if (prev) carryOver(prev.id, r!.id);
  return { id: r!.id, rolled };
}

/**
 * 話が替わる時に、前の話から新しい話へ移す物(閉じた話に残すと、画面から消える)。
 * - 秘書がアプリから出した札(message_id = 0)で、まだ答えの無い物。今は出していないが、前(#1348)に出した札が残る。
 *   秘書が自分の番で出した札(lead。#1837)も同じ。人間がまだ見ていない間に話が替わると、見えなくなる
 * - 育ちの1行(#1371)と声の会話のカード(#1825)のうち、人間が前の話で最後に書いた後に出した物(まだ話していない間に出た物)。
 *   どちらも二度出さないので、移さないと見えなくなる
 */
function carryOver(fromId: number, toId: number): void {
  const db = getDb();
  db.run(sql`UPDATE chat_proposals SET conversation_id = ${toId} WHERE conversation_id = ${fromId} AND message_id = 0 AND applied_at IS NULL AND dismissed_at IS NULL`);
  db.run(sql`UPDATE chat_proposals SET conversation_id = ${toId}, message_id = 0 WHERE conversation_id = ${fromId} AND lead = 1 AND task_id IS NULL AND applied_at IS NULL AND dismissed_at IS NULL`);
  const lastSaid = db.get<{ at: string | null }>(sql`SELECT max(created_at) AS at FROM chat_messages WHERE conversation_id = ${fromId} AND role = 'user' AND text IS NOT NULL`)?.at ?? "";
  db.run(sql`UPDATE clone_growth_lines SET conversation_id = ${toId} WHERE conversation_id = ${fromId} AND created_at > ${lastSaid}`);
  db.run(sql`UPDATE live_talks SET conversation_id = ${toId} WHERE conversation_id = ${fromId} AND coalesce(last_at, created_at) > ${lastSaid}`);
}

// ---- 発言 ----

export function addMessage(convId: number, role: "user" | "assistant", content: unknown[], text: string | null, now = new Date()): number {
  const at = now.toISOString();
  const db = getDb();
  const r = db.get<{ id: number }>(
    sql`INSERT INTO chat_messages (conversation_id, role, content, text, created_at) VALUES (${convId}, ${role}, ${JSON.stringify(content)}, ${text}, ${at}) RETURNING id`
  );
  db.run(sql`UPDATE chat_conversations SET last_at = ${at} WHERE id = ${convId}`);
  return r!.id;
}

/**
 * 返事を1つも受け取れなかった、秘書の番の頭の文を外す(#1837)。後ろにまだ何も無いので、前の考えた跡は変わらない。
 * その文で伝えた「札をどうしたか」(takeDecisions)は、まだ伝えていない事に戻す
 */
export function dropMessage(id: number): void {
  const db = getDb();
  const m = db.get<{ conversation_id: number; created_at: string }>(sql`DELETE FROM chat_messages WHERE id = ${id} RETURNING conversation_id, created_at`);
  if (!m) return;
  db.run(sql`UPDATE chat_proposals SET told_at = NULL WHERE conversation_id = ${m.conversation_id} AND told_at = ${m.created_at}`);
  db.run(sql`UPDATE chat_messages SET told_at = NULL WHERE conversation_id = ${m.conversation_id} AND told_at = ${m.created_at}`);
}
export const lastMessageId = (convId: number): number | null => getDb().get<{ id: number | null }>(sql`SELECT max(id) AS id FROM chat_messages WHERE conversation_id = ${convId}`)?.id ?? null;

/** 秘書が自分の番で出した札の印(#1837)。人間がまだ見ていない間に話が替わっても、新しい話へ移す(carryOver) */
export function markLeadCards(ids: number[]): void {
  for (const id of ids) getDb().run(sql`UPDATE chat_proposals SET lead = 1 WHERE id = ${id}`);
}

export interface ApiMessage {
  role: "user" | "assistant";
  content: unknown[];
}

/**
 * API に送る発言の並び。足した順のまま、続いた同じ役の発言は1つにまとめる
 * (話しかけの途中で止まった時、道具の結果の後に人間の次の発言が続くため)
 */
export function apiMessages(convId: number): ApiMessage[] {
  const rows = getDb().all<{ role: "user" | "assistant"; content: string }>(
    sql`SELECT role, content FROM chat_messages WHERE conversation_id = ${convId} ORDER BY id`
  );
  const out: ApiMessage[] = [];
  for (const r of rows) {
    // 写真とファイルの印は、ここで画像と書類に広げる(#1177・#1794)
    const content = expandFiles(expandImages(JSON.parse(r.content) as unknown[]));
    const last = out[out.length - 1];
    if (last && last.role === r.role) last.content = [...last.content, ...content];
    else out.push({ role: r.role, content });
  }
  return out;
}

// ---- 札 ----

export interface ProposalInput {
  title: string;
  description?: string | null;
  assignee: Assignee;
  scheduled_date?: string | null;
  due_date?: string | null;
  /** 見積もり(分。#1245)。人間が長さを言った時か、見積もりを頼まれた時だけ */
  estimate_min?: number | null;
  /** 時間枠(#1510。YYYY-MM-DDTHH:MM:00)。受付の time を、道具がやる日に置いた物 */
  block?: { start: string; end: string | null } | null;
}

/**
 * attachedMessageId は、札から作るタスクに写す、写真とファイルの、人間の発言(#1177・#1794。受付が with_attachments を付けた札だけ)。
 * 見積もり(#1245)と時間枠(#1510)は changes に置く(タスクの札では使っていない欄のため)
 */
export function addProposal(convId: number, messageId: number, p: ProposalInput, now = new Date(), attachedMessageId: number | null = null): number {
  const more = {
    ...(p.estimate_min ? { estimateMin: p.estimate_min } : {}),
    ...(p.block ? { timeBlockStart: p.block.start, timeBlockEnd: p.block.end } : {}),
  };
  const extra = Object.keys(more).length ? JSON.stringify(more) : null;
  const r = getDb().get<{ id: number }>(sql`INSERT INTO chat_proposals (conversation_id, message_id, title, description, assignee, scheduled_date, due_date, photo_message_id, changes, created_at)
    VALUES (${convId}, ${messageId}, ${p.title}, ${p.description ?? null}, ${p.assignee}, ${p.scheduled_date ?? null}, ${p.due_date ?? null}, ${attachedMessageId}, ${extra}, ${now.toISOString()}) RETURNING id`);
  return r!.id;
}

/** タスクの札に添えた見積もり(分。#1245)。無ければ null */
function cardEstimate(p: PropRow): number | null {
  if (p.kind !== "create" || !p.changes) return null;
  const v = (JSON.parse(p.changes) as { estimateMin?: unknown }).estimateMin;
  return typeof v === "number" && v > 0 ? v : null;
}

/** タスクの札に添えた時間枠(#1510)。無ければ null */
function cardBlock(p: PropRow): { start: string; end: string | null } | null {
  if (p.kind !== "create" || !p.changes) return null;
  const c = JSON.parse(p.changes) as { timeBlockStart?: unknown; timeBlockEnd?: unknown };
  if (typeof c.timeBlockStart !== "string") return null;
  return { start: c.timeBlockStart, end: typeof c.timeBlockEnd === "string" ? c.timeBlockEnd : null };
}

// ---- 直す札(#1161) ----

/** 直す札で変えられる欄。状態は、人間が置ける物のうち、質問や待ち相手の要らない物だけ */
export const CHANGE_STATUSES = ["inbox", "backlog", "todo", "doing", "done"] as const;
export type ChangeStatus = (typeof CHANGE_STATUSES)[number];

export interface ChangeRequest {
  seq: number;
  title?: string;
  status?: ChangeStatus;
  scheduled_date?: string;
  due_date?: string;
  assignee?: Assignee;
  /** 見積もり(分。#1245) */
  estimate_min?: number;
  /** 時刻(#1510)。「10:00-11:00」か「10:00」。none で外す(lib/chat/slot.ts) */
  time?: string;
  comment?: string;
}

/** 札に出す変更の1行。from は札を出した時の値(押す前に人間が見比べる) */
export interface ChangeLine {
  /** today_status は、現況の札(propose_status。#1531)の行。押すと秘書の名で現況を書く */
  field: "title" | "status" | "scheduled_date" | "due_date" | "assignee" | "time_block" | "estimate_min" | "today_status";
  label: string;
  from: string | null;
  to: string;
  fromText: string;
  toText: string;
}

export interface ChangeProposal {
  taskId: string;
  seq: number;
  title: string;
  lines: ChangeLine[];
  comment: string | null;
}

const assigneeOf = (t: Task): Assignee => {
  if (t.assigneeType !== "ai") return "human";
  const hit = (Object.entries(ASSIGNEES) as [Assignee, string | null][]).find(([, id]) => id && id === t.assigneeId);
  return hit ? hit[0] : ("business" as Assignee);
};
const statusText = (s: string | null) => (s ? (STATUS_LABEL_JA[s] ?? s) : "なし");
const dateText = (d: string | null) => (d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` : "なし");
const minText = (v: string | null) => (v ? `${v}分` : "なし");

/**
 * 直す札の中身を作る(まだ残さない)。今の値と同じ欄は外す。変わる所が無ければ断る。
 * 担当が AI の名指しで、受付の札の担当の4つに無い時は、担当の欄だけ「その他の AI」と見る
 */
export function buildChange(task: Task, req: ChangeRequest): ChangeProposal {
  const lines: ChangeLine[] = [];
  const push = (field: ChangeLine["field"], label: string, from: string | null, to: string | undefined, text: (v: string | null) => string) => {
    if (to === undefined || to === from) return;
    lines.push({ field, label, from, to, fromText: text(from), toText: text(to) });
  };
  push("title", "題名", task.title, req.title?.trim() || undefined, (v) => v ?? "なし");
  push("status", "状態", task.status, req.status, statusText);
  push("scheduled_date", "予定日", task.scheduledDate, req.scheduled_date, dateText);
  push("due_date", "期限", task.dueDate, req.due_date, dateText);
  const cur = task.assigneeType === "ai" && !Object.values(ASSIGNEES).includes(task.assigneeId as never) ? null : assigneeOf(task);
  push("assignee", "担当", cur, req.assignee, (v) => (v ? assigneeLabel(v) : "その他の AI"));
  // AI に渡す札は、Inbox と Backlog を Todo へ移すと札に見せる(押した時の決まりは applyChange。34回目のレビュー)
  if (req.status === undefined && req.assignee && ASSIGNEES[req.assignee] && lines.some((l) => l.field === "assignee") && movesToTodo(task.status))
    push("status", "状態", task.status, "todo", statusText);
  // 時刻(#1510)。見積もりとの食い違いは、アプリの決まり(見積もりと時間枠の長さは同じ値)に揃え、札に両方を出す
  let estimate = req.estimate_min;
  const block = nextBlock(task, req);
  if (block !== undefined) {
    push("time_block", "時刻", blockKey(task.timeBlockStart, task.timeBlockEnd), (block && blockKey(block.start, block.end)) ?? "", blockLabel);
    if (block?.end) estimate = minutesBetween(block.start, block.end);
  }
  push("estimate_min", "見積もり", hasEstimate(task) ? String(task.estimateMin) : null, estimate === undefined ? undefined : String(estimate), minText);
  const comment = req.comment?.trim() || null;
  if (lines.length === 0 && !comment) throw new ValidationError(`#${task.seq} で変わる所がありません`);
  return { taskId: task.id, seq: task.seq ?? 0, title: task.title, lines, comment };
}

/** 直す札の時間枠の行の値。「始まり~終わり」(終わりが無ければ「始まり~」)。外す時は空 */
const blockKey = (start: string | null, end: string | null) => (start ? `${start}~${end ?? ""}` : null);
const blockOf = (key: string) => {
  const [start, end] = key.split("~");
  return { start, end: end || null };
};
const blockLabel = (v: string | null) => {
  if (!v) return "なし";
  const b = blockOf(v);
  return blockText(b.start, b.end);
};
const minutesBetween = (start: string, end: string) => (Date.parse(`${end}Z`) - Date.parse(`${start}Z`)) / 60000;

/**
 * 直す札で、時間枠をどうするか(#1510)。undefined=触らない、null=外す、それ以外=置く(置き直す)。
 * - time があれば、その時刻をやる日に置く。やる日は、札の予定日・今の予定日・今の時間枠の日の順に探す。
 *   始まりだけの時の長さは、札の見積もり・今の見積もり・今の時間枠の長さの順に使う
 * - time が無く、見積もりだけを変え、時間枠があれば、終わりを「始まり + 見積もり」へ動かす(アプリが押した時に動かすのと同じ)
 */
function nextBlock(task: Task, req: ChangeRequest): { start: string; end: string | null } | null | undefined {
  const time = req.time?.trim();
  if (time) {
    if (time.toLowerCase() === SLOT_NONE) return task.timeBlockStart ? null : undefined;
    const slot = parseSlot(time);
    assertEstimateFits(slot, req.estimate_min);
    const date = req.scheduled_date ?? task.scheduledDate ?? task.timeBlockStart?.slice(0, 10) ?? null;
    if (!date) throw new ValidationError(`#${task.seq} には予定日がありません。時刻と一緒に、やる日(scheduled_date)も入れてください`);
    // 始まりだけの時の長さは、札の見積もり・今の見積もり・今の時間枠の長さの順(時刻だけを動かすと、長さは変えない)
    const oldLen = task.timeBlockStart && task.timeBlockEnd ? minutesBetween(task.timeBlockStart, task.timeBlockEnd) : null;
    const b = slotBlock(date, slot, req.estimate_min ?? (hasEstimate(task) ? task.estimateMin : oldLen));
    return { start: b.start, end: b.end };
  }
  if (req.estimate_min !== undefined && task.timeBlockStart) {
    // 予定日も動かす時は、アプリが時間枠を同じ時刻のまま新しい日へ移す(alignBlockWithSchedule)。その日で数える
    const start = req.scheduled_date ? `${req.scheduled_date}${task.timeBlockStart.slice(10)}` : task.timeBlockStart;
    const end = stretchBlock(start, req.estimate_min);
    return start === task.timeBlockStart && end === task.timeBlockEnd ? undefined : { start, end };
  }
  return undefined;
}

export function addChangeProposal(convId: number, messageId: number, c: ChangeProposal, now = new Date()): number {
  const r = getDb().get<{ id: number }>(sql`INSERT INTO chat_proposals (conversation_id, message_id, title, description, assignee, kind, target_task_id, changes, created_at)
    VALUES (${convId}, ${messageId}, ${c.title}, ${c.comment}, ${"human"}, ${"update"}, ${c.taskId}, ${JSON.stringify({ seq: c.seq, lines: c.lines })}, ${now.toISOString()}) RETURNING id`);
  return r!.id;
}

/**
 * 直す札を押した(人間の操作として直す)。押し直しても、もう一度は直さない。
 * 札を出した後にタスクが変わっていても、札の「後」の値にする(人間は札を見て押す)
 */
export function applyChange(id: number, now = new Date()): Task {
  const db = getDb();
  return db.transaction(() => {
    const p = proposalRow(id);
    if (!p || p.kind !== "update" || !p.target_task_id) throw new ValidationError("直す札が見つかりません");
    const current = getTask(p.target_task_id);
    if (!current) throw new ValidationError("直す先のタスクが見つかりません");
    if (p.applied_at) return current;
    if (p.dismissed_at) throw new ValidationError("外した直す札です");
    const { lines } = JSON.parse(p.changes ?? "{}") as { lines: ChangeLine[] };
    const patch: Record<string, unknown> = {};
    for (const l of lines ?? []) {
      if (l.field === "title") patch.title = l.to;
      if (l.field === "status") patch.status = l.to;
      if (l.field === "scheduled_date") patch.scheduledDate = l.to;
      if (l.field === "due_date") patch.dueDate = l.to;
      if (l.field === "estimate_min") patch.estimateMin = Number(l.to);
      if (l.field === "time_block") {
        const b = l.to ? blockOf(l.to) : { start: "", end: null };
        patch.timeBlockStart = b.start;
        patch.timeBlockEnd = b.end ?? "";
      }
      if (l.field === "assignee") {
        const aiId = ASSIGNEES[l.to as Assignee] ?? null;
        patch.assigneeType = aiId ? "ai" : "human";
        patch.assigneeId = aiId ?? "";
      }
    }
    // AI に渡す時は、Inbox と Backlog を Todo へ移す(送って AI に渡すと同じ。AI は Todo の物だけを拾う。34回目のレビュー)。
    // 札が状態も決めている時は、札のとおりにする
    if (patch.assigneeType === "ai" && patch.status === undefined && movesToTodo(current.status))
      patch.status = "todo";
    let task = current;
    if (Object.keys(patch).length) task = updateTask(current.id, patch, "human") ?? current;
    // 現況の札(#1531)。文は秘書が書いた物なので、書いた人は秘書にする(人間の書き込みと取り違えない)。
    // 押す前に朝4時を越えたり、今日やるから外れたりしていれば、断る
    for (const l of lines ?? []) if (l.field === "today_status") setTodayStatus(current.id, l.to, CLONE_ACTOR, now);
    // 文は秘書が書いた。人間が押して認めた頼みなので、届け方は人間のコメントと同じにし、書いた人の印だけを付ける(#1838)
    if (p.description) writeHumanComment(task, p.description, undefined, SECRETARY_PEN);
    db.run(sql`UPDATE chat_proposals SET applied_at = ${now.toISOString()}, told_at = NULL WHERE id = ${id}`);
    return getTask(current.id) ?? task;
  });
}

// ---- 頼みの札(#1225) ----

/** 頼みの札の中身。oldSteps は、札を出した時に同じ名前の頼みにあった手順(無ければ新しく足す札) */
export interface SkillProposal {
  name: string;
  steps: string;
  oldSteps: string | null;
}

/** 頼みの札を残す。名前は title、新しい手順は description、前の手順は changes に置く */
export function addSkillProposal(convId: number, messageId: number, p: SkillProposal, now = new Date()): number {
  const r = getDb().get<{ id: number }>(sql`INSERT INTO chat_proposals (conversation_id, message_id, title, description, assignee, kind, changes, created_at)
    VALUES (${convId}, ${messageId}, ${p.name}, ${p.steps}, ${"human"}, ${"skill"}, ${JSON.stringify({ oldSteps: p.oldSteps })}, ${now.toISOString()}) RETURNING id`);
  return r!.id;
}

/**
 * 頼みの札を押した(人間が登録する)。同じ名前があれば手順を直し、無ければ足す。押し直しても、二度は直さない。
 * 札を出した後に人間が頼みを直していても、札の手順にする(人間は札を見て押す)
 */
export function saveSkillFromProposal(id: number, now = new Date()): Skill {
  const db = getDb();
  return db.transaction(() => {
    const p = proposalRow(id);
    if (!p || p.kind !== "skill") throw new ValidationError("頼みの札が見つかりません");
    if (p.dismissed_at) throw new ValidationError("外した札です");
    if (p.applied_at) {
      const saved = findSkill(p.title);
      if (saved) return saved;
      throw new ValidationError("この札の頼みは、登録した後に消してあります");
    }
    const skill = saveSkillByName(p.title, p.description ?? "", now);
    db.run(sql`UPDATE chat_proposals SET applied_at = ${now.toISOString()}, told_at = NULL WHERE id = ${id}`);
    return skill;
  });
}

// ---- 見積もりの札(#1245) ----

/** 見積もりの分の決まり。5分刻みで、5分から8時間まで */
export const ESTIMATE_MIN = 5;
export const ESTIMATE_MAX = 480;
export const ESTIMATE_STEP = 5;
/** 見積もりの札1枚に載せる行の上限 */
export const ESTIMATES_MAX = 20;

/** 見積もりがあるか。0分は無いと見る(1か月の下書きも、0分は60分で置く) */
export const hasEstimate = (t: { estimateMin?: number | null }) => !!t.estimateMin && t.estimateMin > 0;

/** 見積もりの札の1行。札を出した時の題名を残す(押す前に人間が見る) */
export interface EstimateItem {
  taskId: string;
  seq: number;
  title: string;
  minutes: number;
}

/** 押した後の、行ごとの結果。set=付けた、unchecked=人間が外した、estimated=もう見積もりがあった、missing=タスクが無い */
export type EstimateResult = "set" | "unchecked" | "estimated" | "missing";
export interface EstimateRow extends EstimateItem {
  result?: EstimateResult;
  /** estimated の時、押した時にあった見積もり */
  had?: number | null;
}

/** 見積もりの札を残す。行は changes に置く */
export function addEstimatesProposal(convId: number, messageId: number, items: EstimateItem[], now = new Date()): number {
  const r = getDb().get<{ id: number }>(sql`INSERT INTO chat_proposals (conversation_id, message_id, title, assignee, kind, changes, created_at)
    VALUES (${convId}, ${messageId}, ${`見積もり ${items.length}件`}, ${"human"}, ${"estimates"}, ${JSON.stringify({ items })}, ${now.toISOString()}) RETURNING id`);
  return r!.id;
}

const estimateRows = (p: PropRow): EstimateRow[] => (JSON.parse(p.changes ?? "{}") as { items?: EstimateRow[] }).items ?? [];

/**
 * 見積もりの札を押した(人間の操作として付ける)。seqs は、人間が選んだ行の番号。
 * 押す前に見積もりが付いた行と、タスクが無くなった行は飛ばす。押し直しても、二度は付けない
 */
export function applyEstimates(id: number, seqs: unknown, now = new Date()): EstimateRow[] {
  const db = getDb();
  return db.transaction(() => {
    const p = proposalRow(id);
    if (!p || p.kind !== "estimates") throw new ValidationError("見積もりの札が見つかりません");
    const rows = estimateRows(p);
    if (p.applied_at) return rows;
    if (p.dismissed_at) throw new ValidationError("外した札です");
    if (!Array.isArray(seqs) || !seqs.every((v) => Number.isInteger(v))) throw new ValidationError("選んだ行の番号(seqs)を、数の並びで送ってください");
    const picked = new Set(seqs as number[]);
    if (picked.size === 0) throw new ValidationError("付ける行を1つ以上選んでください。要らなければ、札を外してください");
    const stray = [...picked].filter((seq) => !rows.some((r) => r.seq === seq));
    if (stray.length) throw new ValidationError(`札に無い番号です: ${stray.map((seq) => `#${seq}`).join("・")}`);
    const out = rows.map((r): EstimateRow => {
      if (!picked.has(r.seq)) return { ...r, result: "unchecked" };
      const t = getTask(r.taskId);
      if (!t) return { ...r, result: "missing" };
      if (hasEstimate(t)) return { ...r, result: "estimated", had: t.estimateMin };
      updateTask(t.id, { estimateMin: r.minutes }, "human");
      return { ...r, result: "set" };
    });
    db.run(sql`UPDATE chat_proposals SET changes = ${JSON.stringify({ items: out })}, applied_at = ${now.toISOString()}, told_at = NULL WHERE id = ${id}`);
    return out;
  });
}

// ---- 秘書長の札(#1336) ----

/** 覚える札の中身。文は title、訳は description に置く */
export interface NoteCard {
  text: string;
  why: string;
}

/** 秘書長の判断の札の中身。決める事は title、選ぶ物は description、訳と答えは changes(JSON)に置く */
export interface JudgmentCard {
  what: string;
  pick: string;
  why: string;
}

/** 秘書長の判断の札の changes(JSON)。verdict は人間の答え(agreed = そのとおり、differed = 違う)。答える前は無い */
export interface JudgmentState {
  why: string;
  verdict?: "agreed" | "differed";
  /** 「違う」の時に人間が書いた「本当はどうするか」。書かなければ null */
  answer?: string | null;
  /** 書いた答えから作った決まり(clone_notes の番号) */
  noteId?: number | null;
}

export function addNoteProposal(convId: number, messageId: number, n: NoteCard, now = new Date()): number {
  const r = getDb().get<{ id: number }>(sql`INSERT INTO chat_proposals (conversation_id, message_id, title, description, assignee, kind, created_at)
    VALUES (${convId}, ${messageId}, ${n.text}, ${n.why}, ${"human"}, ${"note"}, ${now.toISOString()}) RETURNING id`);
  return r!.id;
}

export function addJudgmentProposal(convId: number, messageId: number, j: JudgmentCard, now = new Date()): number {
  const state: JudgmentState = { why: j.why };
  const r = getDb().get<{ id: number }>(sql`INSERT INTO chat_proposals (conversation_id, message_id, title, description, assignee, kind, changes, created_at)
    VALUES (${convId}, ${messageId}, ${j.what}, ${j.pick}, ${"human"}, ${"judgment"}, ${JSON.stringify(state)}, ${now.toISOString()}) RETURNING id`);
  return r!.id;
}

/** 判断の札の changes を読む(壊れていれば、答える前の形) */
export function judgmentState(changes: string | null): JudgmentState {
  try {
    const v = JSON.parse(changes ?? "{}") as Partial<JudgmentState>;
    return { why: typeof v.why === "string" ? v.why : "", verdict: v.verdict, answer: v.answer ?? null, noteId: v.noteId ?? null };
  } catch {
    return { why: "" };
  }
}

// ---- 振り分けと順番の札(#1348) ----

/** 振り分けの札で渡せる先。人間には渡さない(人間に戻すのは人間が決める) */
export const ROUTE_TO = ["business", "private", "dev"] as const;
export type RouteTo = (typeof ROUTE_TO)[number];

/**
 * 札の答え。used = そのまま当てた、edited = 渡す先を変えて当てた、differed = 「違う」と答えた、
 * direct = 任せた種類なので秘書長が当てた、wrong = 秘書長が当てた後に、人間が「違う」と言って戻した
 */
export type ChiefOutcome = "used" | "edited" | "differed" | "direct" | "wrong";

/** 振り分けの札。Inbox の物か、担当の AI が決まっていない物を、どの AI に渡すか */
export interface RouteCard {
  taskId: string;
  seq: number;
  title: string;
  to: RouteTo;
  /** 札を出した時の担当と状態(当てた後に「違う」で戻す時の元) */
  from: { assigneeType: string; assigneeId: string | null; status: string; project: string | null };
  why: string;
}
/** 振り分けの札の changes(JSON) */
export interface RouteState extends Omit<RouteCard, "taskId" | "title"> {
  outcome?: ChiefOutcome;
  /** 当てた時の渡した先・担当の名前・状態・持ち場(戻す時に、今もこの値かを見る) */
  applied?: { to: RouteTo; assigneeId: string; status: string; project: string | null };
  answer?: string | null;
  noteId?: number | null;
  wrongAt?: string | null;
  /** 秘書長が当てた後の「違う」で、戻さなかった訳(AI が作業を始めた・状態が動いた など)。戻した時は null */
  revertNote?: string | null;
  /** 札を出した後にタスクが変わり、当てなかった訳(押した時と、秘書長が当てる時に確かめる) */
  stale?: string | null;
}

/** 順番の札の1行。from は札を出した時の優先度(無ければ null)。result は当てた後だけ */
export interface OrderItem {
  taskId: string;
  seq: number;
  title: string;
  from: number | null;
  to: number;
  result?: "set" | "skipped";
}
export interface OrderCard {
  items: OrderItem[];
  why: string;
}
export interface OrderState extends OrderCard {
  outcome?: ChiefOutcome;
  answer?: string | null;
  noteId?: number | null;
  wrongAt?: string | null;
  /** 秘書長が当てた後の「違う」で、戻さなかった訳。戻した時は null */
  revertNote?: string | null;
}

export function routeState(changes: string | null): RouteState {
  try {
    return JSON.parse(changes ?? "{}") as RouteState;
  } catch {
    return { seq: 0, to: "business", from: { assigneeType: "human", assigneeId: null, status: "inbox", project: null }, why: "" };
  }
}
export function orderState(changes: string | null): OrderState {
  try {
    const v = JSON.parse(changes ?? "{}") as Partial<OrderState>;
    return { items: Array.isArray(v.items) ? v.items : [], why: typeof v.why === "string" ? v.why : "", ...v } as OrderState;
  } catch {
    return { items: [], why: "" };
  }
}

/** 振り分けの札を残す。題名は title、訳は description、渡す先は assignee、元と答えは changes */
export function addRouteProposal(convId: number, messageId: number, c: RouteCard, now = new Date()): number {
  const state: RouteState = { seq: c.seq, to: c.to, from: c.from, why: c.why };
  const r = getDb().get<{ id: number }>(sql`INSERT INTO chat_proposals (conversation_id, message_id, title, description, assignee, kind, target_task_id, changes, created_at)
    VALUES (${convId}, ${messageId}, ${c.title}, ${c.why}, ${c.to}, ${"route"}, ${c.taskId}, ${JSON.stringify(state)}, ${now.toISOString()}) RETURNING id`);
  return r!.id;
}

/** 順番の札を残す。行と答えは changes、訳は description */
export function addOrderProposal(convId: number, messageId: number, c: OrderCard, now = new Date()): number {
  const r = getDb().get<{ id: number }>(sql`INSERT INTO chat_proposals (conversation_id, message_id, title, description, assignee, kind, changes, created_at)
    VALUES (${convId}, ${messageId}, ${`順番 ${c.items.length}件`}, ${c.why}, ${"human"}, ${"order"}, ${JSON.stringify(c)}, ${now.toISOString()}) RETURNING id`);
  return r!.id;
}

/** 優先度の名前(P0 がいちばん先) */
export const priorityText = (p: number | null) => (p === null ? "なし" : `P${p}`);

function proposalRow(id: number): PropRow | null {
  return getDb().get<PropRow>(sql`SELECT * FROM chat_proposals WHERE id = ${id}`) ?? null;
}

const FROM_CHAT = "(秘書との話から)";

/**
 * 札からタスクを作る(人間が押した時)。作った後に押し直しても、同じタスクを返す。
 * 人間の分は Todo(#1484。前は日付が無ければ Inbox)。AI の分は、その AI への依頼(Todo・名指し・その AI のいつものプロジェクト)。
 * 写真から読んだ札(#1177)は、元の写真をタスクに写し、説明に写真の1行を足す(AI は get_attachments で読む)。
 * ファイルから読んだ札(#1794)も同じ(AI は get_files で読む)
 */
export function taskFromProposal(id: number, now = new Date()): Task {
  const db = getDb();
  return db.transaction(() => {
    const p = proposalRow(id);
    if (!p) throw new ValidationError("札が見つかりません");
    if (p.kind === "update") throw new ValidationError("直す札です。直すには apply を送ってください");
    if (p.kind === "skill") throw new ValidationError("頼みの札です。登録するには save を送ってください");
    if (p.kind === "estimates") throw new ValidationError("見積もりの札です。付けるには estimates を送ってください");
    if (p.kind === "note") throw new ValidationError("覚える札です。覚えるには note を送ってください");
    if (p.kind === "judgment") throw new ValidationError("判断の札です。agree か differ で答えてください");
    if (p.kind === "route" || p.kind === "order") throw new ValidationError("秘書の札です。apply か differ で答えてください");
    if (p.task_id) {
      const t = getTask(p.task_id);
      if (t) return t;
    }
    if (p.dismissed_at) throw new ValidationError("外した札です");
    const aiId = ASSIGNEES[p.assignee as Assignee] ?? null;
    const estimate = cardEstimate(p);
    const block = cardBlock(p);
    const task = createTask(
      {
        title: p.title,
        description: [p.description, photoNote(p.photo_message_id), chatFileNote(p.photo_message_id), FROM_CHAT].filter(Boolean).join("\n\n"),
        // 人間が押して作る物なので、Todo から始める(#1484。前は日付も AI も無ければ Inbox)
        status: "todo",
        assigneeType: aiId ? "ai" : "human",
        ...(aiId ? { assigneeId: aiId } : {}),
        ...(aiId ? { project: homeProject(aiId, now.getTime()) ?? undefined } : {}),
        ...(p.scheduled_date ? { scheduledDate: p.scheduled_date } : {}),
        ...(p.due_date ? { dueDate: p.due_date } : {}),
        ...(estimate ? { estimateMin: estimate } : {}),
        // 時間枠(#1510)。予定日は、アプリが枠の日にそろえる
        ...(block ? { timeBlockStart: block.start, ...(block.end ? { timeBlockEnd: block.end } : {}) } : {}),
      },
      "human"
    );
    copyChatImagesToTask(p.photo_message_id, task.id);
    copyChatFilesToTask(p.photo_message_id, task.id);
    db.run(sql`UPDATE chat_proposals SET task_id = ${task.id}, told_at = NULL WHERE id = ${id}`);
    return task;
  });
}

/** 札を外す(タスクにしない)。作った後の札は外せない */
export function dismissProposal(id: number, now = new Date()): void {
  const p = proposalRow(id);
  if (!p) throw new ValidationError("札が見つかりません");
  if (p.task_id) throw new ValidationError("もうタスクにした札です");
  // 秘書長の判断の札(#1336)は外さない。「そのとおり」か「違う」で答える
  if (p.kind === "judgment") throw new ValidationError("判断の札は外せません。「そのとおり」か「違う」で答えてください");
  // 振り分けと順番の札(#1348)も外さない。「このとおりにする」か「違う」で答える(任せるかを数えるため)
  if (p.kind === "route" || p.kind === "order") throw new ValidationError("秘書の札は外せません。「このとおりにする」か「違う」で答えてください");
  if (p.kind === "note" && p.applied_at) throw new ValidationError("もう覚えた札です");
  if (p.applied_at) throw new ValidationError(p.kind === "skill" ? "もう登録した札です" : p.kind === "estimates" ? "もう見積もりを付けた札です" : "もう直した札です");
  if (!p.dismissed_at) getDb().run(sql`UPDATE chat_proposals SET dismissed_at = ${now.toISOString()}, told_at = NULL WHERE id = ${id}`);
}

/**
 * 人間の発言を、1回押してタスクにする(受付を待たない)。1行目は追加の欄と同じ記法で読む(日付・@AI など)。
 * 2行目からは説明。押し直しても、同じタスクを返す。写真やファイルを添えた発言は、それもタスクに写す(#1177・#1794)
 */
export function taskFromLine(messageId: number): Task {
  const db = getDb();
  return db.transaction(() => {
    const m = db.get<MsgRow>(sql`SELECT * FROM chat_messages WHERE id = ${messageId}`);
    if (!m || m.role !== "user" || m.text == null) throw new ValidationError("あなたの発言が見つかりません");
    // 写真やファイルだけの発言(#1177・#1794)は、題名にする文が無い
    if (!m.text.trim()) throw new ValidationError("写真やファイルだけの発言は、題名にする文がありません。秘書に札を出してもらってください");
    if (m.task_id) {
      const t = getTask(m.task_id);
      if (t) return t;
    }
    const [first, ...rest] = m.text.trim().split("\n");
    const parsed = parseQuickInput(first, todayStr(), getAiAliases());
    if (!parsed.title.trim()) throw new ValidationError("題名にする文がありません");
    const description = [rest.join("\n").trim(), photoNote(messageId), chatFileNote(messageId), FROM_CHAT].filter(Boolean).join("\n\n");
    const task = createTask(
      {
        title: parsed.title,
        description,
        tags: parsed.tags,
        dueDate: parsed.dueDate,
        scheduledDate: parsed.scheduledDate,
        status: "todo",
        assigneeType: parsed.assigneeType,
        assigneeId: parsed.assigneeId,
        priority: parsed.priority,
        acceptance: parsed.acceptance,
        recur: parsed.recur,
        timeBlockStart: parsed.timeBlockStart,
        timeBlockEnd: parsed.timeBlockEnd,
        estimateMin: parsed.estimateMin,
        ...(parsed.project ? { project: parsed.project } : {}),
      },
      "human"
    );
    copyChatImagesToTask(messageId, task.id);
    copyChatFilesToTask(messageId, task.id);
    db.run(sql`UPDATE chat_messages SET task_id = ${task.id}, told_at = NULL WHERE id = ${messageId}`);
    return task;
  });
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** 見積もりの札(#1245)を人間がどうしたか。付けた行・外した行・飛ばした行を、番号で伝える */
function estimatesDecision(rows: EstimateRow[], applied: boolean): string {
  if (!applied) return `見積もりの札(${rows.length}件)は、人間が外しました(付けない)。`;
  const pick = (r: EstimateResult) => rows.filter((x) => x.result === r);
  const set = pick("set").map((x) => `#${x.seq} ${x.minutes}分`);
  const parts = [`見積もりの札は、人間が押して${set.length}件に付けました${set.length ? `(${set.join("・")})` : ""}。`];
  const off = pick("unchecked").map((x) => `#${x.seq}`);
  if (off.length) parts.push(`人間が外した行: ${off.join("・")}(付けていません)。`);
  const had = pick("estimated").map((x) => `#${x.seq}(${x.had}分)`);
  if (had.length) parts.push(`もう見積もりがあった行は、そのままです: ${had.join("・")}。`);
  const gone = pick("missing").map((x) => `#${x.seq}`);
  if (gone.length) parts.push(`タスクが見つからず飛ばした行: ${gone.join("・")}。`);
  return parts.join("");
}

/** 振り分けと順番の札(#1348)が、どうなったか */
function chiefCardDecision(p: PropRow): string {
  if (p.kind === "route") {
    const st = routeState(p.changes);
    const head = `振り分けの札(#${st.seq} → ${assigneeLabel(st.to)})は、`;
    if (st.outcome === "wrong") {
      const back = st.revertNote ? `元には戻していません(${st.revertNote})。` : "元に戻しました。";
      return `${head}あなたが渡した後に、人間が「違う」と言いました。${back}振り分けを任せるのは、やめました。${st.answer ? `本当は「${clip(st.answer, 80)}」です。` : ""}`;
    }
    if (st.outcome === "differed") return `${head}人間が「違う」と答えました(渡していません)。${st.answer ? `本当は「${clip(st.answer, 80)}」です。覚える事に足しました。` : ""}`;
    if (st.outcome === "direct") return `${head}任されているので、あなたが渡しました。`;
    const to = st.applied?.to ?? st.to;
    return st.outcome === "edited" ? `${head}人間が渡す先を${assigneeLabel(to)}に変えて渡しました。` : `${head}人間が押して渡しました。`;
  }
  const st = orderState(p.changes);
  const rows = st.items.map((i) => `#${i.seq} ${priorityText(i.from)} → ${priorityText(i.to)}`).join("・");
  const head = `順番の札(${clip(rows, 120)})は、`;
  if (st.outcome === "wrong") {
    const back = st.revertNote ? `元には戻していません(${st.revertNote})。` : "元に戻しました。";
    return `${head}あなたが当てた後に、人間が「違う」と言いました。${back}順番を任せるのは、やめました。${st.answer ? `本当は「${clip(st.answer, 80)}」です。` : ""}`;
  }
  if (st.outcome === "differed") return `${head}人間が「違う」と答えました(変えていません)。${st.answer ? `本当は「${clip(st.answer, 80)}」です。覚える事に足しました。` : ""}`;
  const skipped = st.items.filter((i) => i.result === "skipped").map((i) => `#${i.seq}`);
  return `${head}${st.outcome === "direct" ? "任されているので、あなたが当てました。" : "人間が押して当てました。"}${skipped.length ? `AI の担当でなくなっていた ${skipped.join("・")} は飛ばしました。` : ""}`;
}

/** 判断の札(#1336)に、人間がどう答えたか */
function judgmentDecision(p: PropRow): string {
  const st = judgmentState(p.changes);
  const head = `判断の札「${clip(p.title, 40)}」(「${clip(p.description ?? "", 40)}」)に、人間は`;
  if (st.verdict === "agreed") return `${head}「そのとおり」と答えました。`;
  return st.answer ? `${head}「違う」と答えました。本当は「${clip(st.answer, 80)}」です。覚える事に足しました。` : `${head}「違う」と答えました。本当はどうするかは、書きませんでした。`;
}

/**
 * 前に話しかけた後、人間が札やタスクをどうしたか。受付にまだ伝えていない物を文にし、伝えた印を付ける
 */
export function takeDecisions(convId: number, now = new Date()): string[] {
  const db = getDb();
  const out: string[] = [];
  const at = now.toISOString();
  const props = db.all<PropRow>(
    sql`SELECT * FROM chat_proposals WHERE conversation_id = ${convId} AND told_at IS NULL AND (task_id IS NOT NULL OR dismissed_at IS NOT NULL OR applied_at IS NOT NULL) ORDER BY id`
  );
  for (const p of props) {
    db.run(sql`UPDATE chat_proposals SET told_at = ${at} WHERE id = ${p.id}`);
    if (p.kind === "update") {
      const seq = (JSON.parse(p.changes ?? "{}") as { seq?: number }).seq;
      out.push(p.applied_at ? `#${seq} を直す札は、人間が押して直しました。` : `#${seq} を直す札は、人間が外しました(直さない)。`);
      continue;
    }
    if (p.kind === "skill") {
      out.push(p.applied_at ? `頼み『${p.title}』の札は、人間が押して登録しました。` : `頼み『${p.title}』の札は、人間が外しました(登録しない)。`);
      continue;
    }
    if (p.kind === "estimates") {
      out.push(estimatesDecision(estimateRows(p), !!p.applied_at));
      continue;
    }
    if (p.kind === "note") {
      out.push(p.applied_at ? `覚える札「${clip(p.title, 40)}」は、人間が押して覚えました。次から get_mind に出ます。` : `覚える札「${clip(p.title, 40)}」は、人間が外しました(覚えない)。`);
      continue;
    }
    if (p.kind === "judgment") {
      out.push(judgmentDecision(p));
      continue;
    }
    if (p.kind === "route" || p.kind === "order") {
      out.push(chiefCardDecision(p));
      continue;
    }
    const t = p.task_id ? getTask(p.task_id) : null;
    out.push(t ? `札「${p.title}」は、人間が押してタスク #${t.seq} になりました。` : `札「${p.title}」は、人間が外しました(タスクにしない)。`);
  }
  const lines = db.all<MsgRow>(
    sql`SELECT * FROM chat_messages WHERE conversation_id = ${convId} AND role = 'user' AND task_id IS NOT NULL AND told_at IS NULL ORDER BY id`
  );
  for (const m of lines) {
    const t = getTask(m.task_id!);
    if (t) out.push(`人間は自分の発言「${clip((m.text ?? "").split("\n")[0], 40)}」を、タスク #${t.seq} にしました。`);
    db.run(sql`UPDATE chat_messages SET told_at = ${at} WHERE id = ${m.id}`);
  }
  return out;
}

// ---- 画面 ----

export interface TaskRef {
  id: string;
  seq: number | null;
  title: string;
}

export type ChatItem =
  | { kind: "human"; id: number; text: string; at: string; task: TaskRef | null; images: ChatImageMeta[]; files: ChatFileMeta[] }
  | { kind: "ai"; id: number; text: string; at: string }
  | {
      kind: "proposal";
      id: number;
      title: string;
      description: string | null;
      assignee: string;
      assigneeLabel: string;
      scheduledDate: string | null;
      dueDate: string | null;
      task: TaskRef | null;
      dismissed: boolean;
      /** 押すとタスクに写す写真の数(#1177) */
      photos: number;
      /** 押すとタスクに写すファイルの数(#1794) */
      files: number;
      /** 押すとタスクに付ける見積もり(分。#1245) */
      estimateMin: number | null;
      /** 押すとタスクに置く時間枠(#1510。YYYY-MM-DDTHH:MM:00)。無ければ null */
      timeStart: string | null;
      timeEnd: string | null;
      at: string;
    }
  | {
      kind: "change";
      id: number;
      task: TaskRef | null;
      seq: number | null;
      title: string;
      lines: ChangeLine[];
      comment: string | null;
      applied: boolean;
      dismissed: boolean;
      at: string;
    }
  | {
      /** 頼みの札(#1225)。oldSteps があれば、手順を直す札 */
      kind: "skill";
      id: number;
      name: string;
      steps: string;
      oldSteps: string | null;
      applied: boolean;
      dismissed: boolean;
      at: string;
    }
  | {
      /** 見積もりの札(#1245)。押す前は行ごとに選べる。押した後は、行ごとの結果(result)を出す */
      kind: "estimates";
      id: number;
      rows: { seq: number; title: string; minutes: number; task: TaskRef | null; result: EstimateResult | null; had: number | null }[];
      applied: boolean;
      dismissed: boolean;
      at: string;
    }
  | {
      /** 覚える札(#1336)。押すと、クローンと受付が読む決まりになる */
      kind: "note";
      id: number;
      text: string;
      why: string;
      applied: boolean;
      dismissed: boolean;
      at: string;
    }
  | {
      /** 秘書長の判断の札(#1336)。verdict は人間の答え(答える前は null) */
      kind: "judgment";
      id: number;
      what: string;
      pick: string;
      why: string;
      verdict: "agreed" | "differed" | null;
      answer: string | null;
      at: string;
    }
  | {
      /** 振り分けの札(#1348)。秘書長が決めた印を出す。outcome は答え(答える前は null) */
      kind: "route";
      id: number;
      task: TaskRef | null;
      seq: number;
      title: string;
      to: RouteTo;
      toLabel: string;
      /** 押す前に、渡す先を選び直せる(変えて当てると edited) */
      choices: { to: RouteTo; label: string }[];
      why: string;
      outcome: ChiefOutcome | null;
      appliedTo: RouteTo | null;
      answer: string | null;
      /** 「違う」で戻さなかった訳 */
      revertNote: string | null;
      /** 札を出した後にタスクが変わり、当てなかった訳 */
      stale: string | null;
      at: string;
    }
  | {
      /** 育ちの1行(#1371)。合った割合が上がった・新しく任された。窓に出すだけで、押す物は無い */
      kind: "growth";
      id: number;
      text: string;
      at: string;
    }
  | {
      /** 声の会話(#1825)の1回分。声で変えた物(戻せる)と、終わりのまとめ */
      kind: "talk";
      id: number;
      startedAt: string;
      acts: LiveAct[];
      summary: TalkSummary;
      /** 話の要約。1行に1つの話題 */
      about: string[];
      at: string;
    }
  | {
      /** 順番の札(#1348)。行は「#番号 題名: P3 → P1」 */
      kind: "order";
      id: number;
      rows: { seq: number; title: string; from: number | null; to: number; task: TaskRef | null; result: "set" | "skipped" | null }[];
      why: string;
      outcome: ChiefOutcome | null;
      answer: string | null;
      revertNote: string | null;
      at: string;
    };

const ref = (id: string | null): TaskRef | null => {
  const t = id ? getTask(id) : null;
  return t ? { id: t.id, seq: t.seq, title: t.title } : null;
};

/** 受付の返事の、画面に出す文(text の部分だけ。考えた跡と道具の呼び出しは出さない) */
export function assistantText(content: unknown[]): string {
  return content
    .filter((b): b is { type: "text"; text: string } => !!b && (b as { type?: string }).type === "text" && typeof (b as { text?: unknown }).text === "string")
    .map((b) => b.text)
    .join("\n\n")
    .trim();
}

/** 札1枚を、画面の項目にする */
function propItems(p: PropRow): ChatItem[] {
  const at = p.created_at;
  if (p.kind === "note") return [{ kind: "note", id: p.id, text: p.title, why: p.description ?? "", applied: !!p.applied_at, dismissed: !!p.dismissed_at, at }];
  if (p.kind === "judgment") {
    const st = judgmentState(p.changes);
    return [{ kind: "judgment", id: p.id, what: p.title, pick: p.description ?? "", why: st.why, verdict: st.verdict ?? null, answer: st.answer ?? null, at }];
  }
  if (p.kind === "route") {
    const st = routeState(p.changes);
    return [
      {
        kind: "route",
        id: p.id,
        task: ref(p.target_task_id),
        seq: st.seq,
        title: p.title,
        to: st.to,
        toLabel: assigneeLabel(st.to),
        choices: ROUTE_TO.map((to) => ({ to, label: assigneeLabel(to) })),
        why: p.description ?? st.why ?? "",
        outcome: st.outcome ?? null,
        appliedTo: st.applied?.to ?? null,
        answer: st.answer ?? null,
        revertNote: st.revertNote ?? null,
        stale: st.stale ?? null,
        at,
      },
    ];
  }
  if (p.kind === "order") {
    const st = orderState(p.changes);
    return [
      {
        kind: "order",
        id: p.id,
        rows: st.items.map((i) => ({ seq: i.seq, title: i.title, from: i.from, to: i.to, task: ref(i.taskId), result: i.result ?? null })),
        why: p.description ?? st.why,
        outcome: st.outcome ?? null,
        answer: st.answer ?? null,
        revertNote: st.revertNote ?? null,
        at,
      },
    ];
  }
  if (p.kind === "skill") {
    const c = JSON.parse(p.changes ?? "{}") as { oldSteps?: string | null };
    return [{ kind: "skill", id: p.id, name: p.title, steps: p.description ?? "", oldSteps: c.oldSteps ?? null, applied: !!p.applied_at, dismissed: !!p.dismissed_at, at }];
  }
  if (p.kind === "estimates") {
    return [
      {
        kind: "estimates",
        id: p.id,
        rows: estimateRows(p).map((r) => ({ seq: r.seq, title: r.title, minutes: r.minutes, task: ref(r.taskId), result: r.result ?? null, had: r.had ?? null })),
        applied: !!p.applied_at,
        dismissed: !!p.dismissed_at,
        at,
      },
    ];
  }
  if (p.kind === "update") {
    const c = JSON.parse(p.changes ?? "{}") as { seq?: number; lines?: ChangeLine[] };
    return [
      {
        kind: "change",
        id: p.id,
        task: ref(p.target_task_id),
        seq: c.seq ?? null,
        title: p.title,
        lines: c.lines ?? [],
        comment: p.description,
        applied: !!p.applied_at,
        dismissed: !!p.dismissed_at,
        at,
      },
    ];
  }
  return [
    {
      kind: "proposal",
      id: p.id,
      title: p.title,
      description: p.description,
      assignee: p.assignee,
      assigneeLabel: assigneeLabel(p.assignee),
      scheduledDate: p.scheduled_date,
      dueDate: p.due_date,
      task: ref(p.task_id),
      dismissed: !!p.dismissed_at,
      photos: photoCount(p.photo_message_id),
      files: chatFileCount(p.photo_message_id),
      estimateMin: cardEstimate(p),
      timeStart: cardBlock(p)?.start ?? null,
      timeEnd: cardBlock(p)?.end ?? null,
      at,
    },
  ];
}

export function conversationItems(convId: number, limit = SHOW_ITEMS): ChatItem[] {
  const db = getDb();
  const msgs = db.all<MsgRow>(sql`SELECT * FROM chat_messages WHERE conversation_id = ${convId} ORDER BY id`);
  const props = db.all<PropRow>(sql`SELECT * FROM chat_proposals WHERE conversation_id = ${convId} ORDER BY id`);
  const byMsg = new Map<number, PropRow[]>();
  for (const p of props) byMsg.set(p.message_id, [...(byMsg.get(p.message_id) ?? []), p]);
  const said = msgs.filter((m) => m.role === "user" && m.text != null).map((m) => m.id);
  const images = chatImagesOf(said);
  const files = chatFilesOf(said);
  const items: ChatItem[] = [];
  // 秘書長がアプリから出した札(#1348。message_id = 0)と、育ちの1行(#1371)は、出した時刻の所に置く
  const growth: ChatItem[] = db
    .all<{ id: number; text: string; created_at: string }>(sql`SELECT id, text, created_at FROM clone_growth_lines WHERE conversation_id = ${convId} ORDER BY created_at, id`)
    .map((g) => ({ kind: "growth", id: g.id, text: g.text, at: g.created_at }));
  // Claude アプリとの会話(#1825)のカードは、最後に何かが届いた時刻の所に置く。新しいタスクの案(札)だけの会話は、カードを出さない
  const talks = db
    .all<TalkRow>(sql`SELECT * FROM live_talks WHERE conversation_id = ${convId} ORDER BY coalesce(last_at, created_at), id`)
    .map((t): ChatItem & { kind: "talk" } => ({ kind: "talk", id: t.id, startedAt: t.started_at, acts: actsOf(t.id), summary: summaryOf(t), about: aboutLines(t), at: t.last_at ?? t.created_at }))
    .filter((t) => t.about.length > 0 || t.acts.length > 0 || Object.values(t.summary).some((l) => l.length > 0));
  const loose: { at: string; items: () => ChatItem[] }[] = [
    ...talks.map((t) => ({ at: t.at, items: () => [t] })),
    ...props.filter((p) => p.message_id === 0).map((p) => ({ at: p.created_at, items: () => propItems(p) })),
    ...growth.map((g) => ({ at: g.at, items: () => [g] })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const placeLoose = (before: string | null) => {
    while (loose.length && (before === null || loose[0].at <= before)) items.push(...loose.shift()!.items());
  };
  for (const m of msgs) {
    placeLoose(m.created_at);
    if (m.role === "user") {
      // 道具の結果だけの発言(text が null)は出さない
      if (m.text != null) items.push({ kind: "human", id: m.id, text: m.text, at: m.created_at, task: ref(m.task_id), images: images.get(m.id) ?? [], files: files.get(m.id) ?? [] });
    } else {
      const text = assistantText(JSON.parse(m.content) as unknown[]);
      if (text) items.push({ kind: "ai", id: m.id, text, at: m.created_at });
    }
    items.push(...(byMsg.get(m.id) ?? []).flatMap(propItems));
  }
  placeLoose(null);
  return items.slice(-limit);
}

export interface ChatView {
  conversation: { id: number; startedAt: string; items: ChatItem[] } | null;
  /** 今の話で人間がまだ何も書いていない時だけ、前の話の終わりの方を出す(続きを思い出せるように) */
  previous: { id: number; startedAt: string; items: ChatItem[] } | null;
}

export function chatView(): ChatView {
  const open = openConversation();
  const items = open ? conversationItems(open.id) : [];
  const conversation = open && items.length > 0 ? { id: open.id, startedAt: open.started_at, items } : null;
  let previous: ChatView["previous"] = null;
  // 秘書が自分から始めた話(#1837)でも、人間が前に見ていた返事と札を、画面から消さない
  if (!conversation || !items.some((i) => i.kind === "human")) {
    const prev = lastClosed();
    if (prev) previous = { id: prev.id, startedAt: prev.started_at, items: conversationItems(prev.id, 20) };
  }
  return { conversation, previous };
}

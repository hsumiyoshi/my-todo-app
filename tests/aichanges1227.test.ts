/**
 * #1227: AI が変えた物。AI が人間の物(人間の担当のタスク・日の注記)を足した・変えた・消した記録と、
 * 人間の「見た」と AI への一言。一言は、その AI が次に読む覚え書き(lessons)になる
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { addComment, claimTask, createTask, deleteTask, updateTask } from "../lib/tasks";
import { askQuestion } from "../lib/questions";
import { addDayNote, deleteDayNote } from "../lib/days";
import { getVoiceDb } from "../lib/voice/db";
import { registerVoiceTools } from "../lib/voice/mcp";
import { describeAiChange } from "../lib/aiChangeText";
import { AI_LESSONS_MAX, aiChangeByKey, lessonsFor, listAiChanges, markAiChangesSeen, setAiChangeNote, unseenAiChangeCount } from "../lib/aiChanges";
import { GET as listRoute } from "../app/api/ai-changes/route";
import { GET as countRoute } from "../app/api/ai-changes/count/route";
import { POST as seenRoute } from "../app/api/ai-changes/seen/route";
import { POST as noteRoute } from "../app/api/ai-changes/note/route";
import { POST as mcpRoute } from "../app/api/mcp/route";

const TOKEN = "ac1227-token";
process.env.API_TOKEN = TOKEN;

const VOICE = "ai:claude-code:voice";
const HARUKI = "ai:claude-code:haruki";
const CHILD = "ai:claude-code:haruki-ac1227";
const DEV = "ai:claude-code:app-dev";

interface Row {
  id: number;
  actor: string;
  kind: string;
  task_id: string | null;
  seq: number | null;
  title: string | null;
  note_id: number | null;
  date: string | null;
  before: string | null;
  after: string | null;
}
const rowsOf = (taskId: string) => getDb().all<Row>(sql`SELECT * FROM ai_changes WHERE task_id = ${taskId} ORDER BY id`);
const noteRows = (noteId: number) => getDb().all<Row>(sql`SELECT * FROM ai_changes WHERE note_id = ${noteId} ORDER BY id`);
const json = (s: string | null) => (s ? JSON.parse(s) : null);
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE");

/** MCP の道具を、HTTP の口(app/api/mcp)から1回呼ぶ(scripts/voice-mcp.mjs と同じ送り方) */
async function mcp(actor: string, name: string, args: Record<string, unknown> = {}): Promise<{ isError?: boolean; text: string }> {
  const res = await mcpRoute(
    new NextRequest("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "x-actor-id": actor.replace(/^ai:/, ""),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    })
  );
  const body = await res.text();
  const data = (res.headers.get("content-type") ?? "").includes("text/event-stream")
    ? JSON.parse(
        body
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trim())
          .filter(Boolean)
          .pop() ?? "null"
      )
    : JSON.parse(body);
  return { isError: data.result?.isError, text: data.result?.content?.[0]?.text ?? JSON.stringify(data.error) };
}

/** 聞き取りの道具(lib/voice/mcp.ts)を、名乗りを変えて呼ぶ */
async function voiceTool(actor: string, name: string, args: Record<string, unknown> = {}) {
  const tools = new Map<string, (a: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>>();
  const server = { registerTool: (n: string, _meta: unknown, fn: never) => tools.set(n, fn) };
  registerVoiceTools(server as never, { actor: () => actor });
  return tools.get(name)!(args);
}

const human = (url: string, init: { method?: string; body?: unknown } = {}) =>
  new NextRequest(`http://localhost${url}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
const asAi = (url: string, init: { method?: string; body?: unknown } = {}) =>
  new NextRequest(`http://localhost${url}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, "x-actor-id": "claude-code:haruki" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });

test("AI が人間のタスクを足す・変える・消すと、1行ずつ残す", () => {
  const t = createTask({ title: "AC 歯医者の予約", status: "inbox" }, VOICE);
  const added = rowsOf(t.id);
  assert.equal(added.length, 1);
  assert.equal(added[0].kind, "task_add");
  assert.equal(added[0].actor, VOICE);
  assert.equal(added[0].seq, t.seq);
  assert.equal(added[0].title, "AC 歯医者の予約");
  assert.deepEqual(json(added[0].after), { title: "AC 歯医者の予約", status: "inbox" }, "空の欄は載せない");

  updateTask(t.id, { scheduledDate: day(1), status: "todo" }, VOICE);
  const changed = rowsOf(t.id)[1];
  assert.equal(changed.kind, "task_change");
  assert.deepEqual(json(changed.before), { scheduledDate: null, status: "inbox" });
  assert.deepEqual(json(changed.after), { scheduledDate: day(1), status: "todo" }, "AI の状態の変更も残す");

  // AI が付け直した題名は、新しい題名で残す(前の題名は before に)
  updateTask(t.id, { title: "AC 歯医者の予約(12/10)" }, VOICE);
  const renamed = rowsOf(t.id)[2];
  assert.equal(renamed.title, "AC 歯医者の予約(12/10)");
  assert.deepEqual(json(renamed.before), { title: "AC 歯医者の予約" });

  const gone = createTask({ title: "AC 消す物", status: "inbox" }, VOICE);
  assert.ok(deleteTask(gone.id, VOICE));
  const del = rowsOf(gone.id).at(-1)!;
  assert.equal(del.kind, "task_delete");
  assert.equal(del.title, "AC 消す物", "題名を残す(タスクはもう無い)");
  assert.equal(del.seq, gone.seq);
  const items = listAiChanges().filter((i) => i.taskId === gone.id);
  assert.equal(items.find((i) => i.kind === "task_add")!.gone, true, "消えたタスクの印");
  assert.equal(items.find((i) => i.kind === "task_delete")!.text, `#${gone.seq}「AC 消す物」を消した`);
  assert.equal(listAiChanges().find((i) => i.key === `c:${added[0].id}`)!.gone, undefined);
});

test("変えた欄だけ、前と後を残す(同じ値の欄・記録しない欄は載せない)", () => {
  const t = createTask({ title: "AC 欄の比べ", status: "todo", scheduledDate: day(1), dueDate: day(5), estimateMin: 30, tags: ["家"] }, "human");
  updateTask(t.id, { title: "AC 欄の比べ", scheduledDate: day(2), dueDate: day(5), sortOrder: 3, actualMin: 10 }, HARUKI);
  const rows = rowsOf(t.id);
  assert.equal(rows.length, 1);
  assert.deepEqual(json(rows[0].before), { scheduledDate: day(1) });
  assert.deepEqual(json(rows[0].after), { scheduledDate: day(2) });
  updateTask(t.id, { tags: ["家", "買い物"], priority: 1 }, HARUKI);
  const r2 = rowsOf(t.id)[1];
  assert.deepEqual(json(r2.before), { tags: ["家"], priority: null }, "タグは配列で残す");
  assert.deepEqual(json(r2.after), { tags: ["家", "買い物"], priority: 1 });
  updateTask(t.id, { scheduledDate: day(2) }, HARUKI);
  assert.equal(rowsOf(t.id).length, 2, "何も変わらない更新は残さない");
  updateTask(t.id, { sortOrder: 9, actualMin: 20 }, HARUKI);
  assert.equal(rowsOf(t.id).length, 2, "記録しない欄(並び・実績)だけの更新は残さない");
  assert.equal(
    describeAiChange({ kind: "task_change", seq: 123, title: "歯医者", before: { scheduledDate: "2026-12-09" }, after: { scheduledDate: "2026-12-10" } }),
    "#123「歯医者」の予定日を 12/9 → 12/10 にした"
  );
});

test("AI が日の注記を足す・消すと残す(日付と注記の文)。同じ注記の付け直しは残さない", () => {
  const n = addDayNote("2026-12-09", "AC 打ち合わせ", VOICE);
  const rows = noteRows(n.id!);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, "note_add");
  assert.equal(rows[0].date, "2026-12-09");
  assert.equal(rows[0].title, "AC 打ち合わせ");
  addDayNote("2026-12-09", "AC 打ち合わせ", VOICE);
  assert.equal(noteRows(n.id!).length, 1, "二重の付け直し");
  assert.ok(deleteDayNote(n.id!, HARUKI));
  const del = noteRows(n.id!)[1];
  assert.equal(del.kind, "note_delete");
  assert.equal(del.actor, HARUKI);
  assert.equal(del.date, "2026-12-09");
  assert.deepEqual(json(del.before), { label: "AC 打ち合わせ" });
  assert.equal(describeAiChange({ kind: "note_add", title: "会議", date: "2026-12-09", after: { label: "会議" } }), "12/9 に注記『会議』を足した");
  const span = addDayNote("2026-12-20", "AC 旅行", VOICE, false, { endDate: "2026-12-22" });
  const item = listAiChanges().find((i) => i.noteId === span.id && i.kind === "note_add")!;
  assert.equal(item.text, "12/20〜12/22 に注記『AC 旅行』を足した");
});

test("MCP の add_day_note・delete_day_note も残す", async () => {
  const added = await mcp(VOICE, "add_day_note", { date: "2026-12-11", label: "AC MCPの注記" });
  assert.ok(!added.isError, added.text);
  const id = JSON.parse(added.text).day.id as number;
  assert.equal(noteRows(id)[0]?.kind, "note_add");
  const removed = await mcp(DEV, "delete_day_note", { id });
  assert.ok(!removed.isError, removed.text);
  assert.deepEqual(
    noteRows(id).map((r) => [r.kind, r.actor]),
    [
      ["note_add", VOICE],
      ["note_delete", DEV],
    ]
  );
});

test("残さない物: 人間の書き込み・コメント・質問・占有の出入り・AI の担当のタスク", () => {
  const before = getDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM ai_changes`)!.n;
  // 人間
  const mine = createTask({ title: "AC 人間の物", status: "todo" }, "human");
  updateTask(mine.id, { scheduledDate: day(3) }, "human");
  const n = addDayNote("2026-12-12", "AC 人間の注記", "human");
  deleteDayNote(n.id!, "human");
  // コメント
  addComment(mine.id, "AC 見ておきます", HARUKI);
  // 占有の出入り(作業中にする・自分の作業から手を引く)
  assert.ok(claimTask(mine.id, HARUKI).ok);
  updateTask(mine.id, { status: "doing" }, HARUKI);
  updateTask(mine.id, { status: "todo" }, HARUKI);
  // 質問(判断待ちへの出入り)
  const q = createTask({ title: "AC 質問する物", status: "todo" }, "human");
  askQuestion(q.id, "どちらにしますか", ["A", "B"], HARUKI);
  // 自分の質問の取り下げ(判断待ちから Todo へ。「質問: …」の待ち相手も消える)
  assert.equal(updateTask(q.id, { status: "todo" }, HARUKI)?.status, "todo");
  // AI の担当(AI 自身の仕事)
  const own = createTask({ title: "AC AIの仕事", status: "todo", assigneeType: "ai" }, HARUKI);
  updateTask(own.id, { status: "doing", scheduledDate: day(1) }, HARUKI);
  const after = getDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM ai_changes`)!.n;
  assert.equal(after, before);
});

test("聞き取りから足した物は、元の会話(日付と題名)を読む時に探す", () => {
  const t = createTask({ title: "AC 会話から足した", status: "inbox" }, VOICE);
  const n = addDayNote(day(1), "AC 会話の行事", VOICE);
  const started = new Date(Date.now() - 86_400_000);
  const startedAt = started.toISOString();
  const res = getVoiceDb().run(sql`INSERT INTO voice_conversations (state, started_at, last_at, chars, title, summary, task_ids, note_ids, processed_by, processed_at)
    VALUES ('processed', ${startedAt}, ${startedAt}, 10, '会議の段取り', '要約', ${JSON.stringify([t.id])}, ${JSON.stringify([n.id])}, ${VOICE}, ${startedAt})`);
  const convId = Number(res.lastInsertRowid);
  const items = listAiChanges();
  const task = items.find((i) => i.taskId === t.id && i.kind === "task_add")!;
  assert.deepEqual(task.source, { conversationId: convId, date: started.toLocaleDateString("sv-SE"), title: "会議の段取り" });
  const note = items.find((i) => i.noteId === n.id && i.kind === "note_add")!;
  assert.equal(note.source?.conversationId, convId);
  updateTask(t.id, { scheduledDate: day(2) }, VOICE);
  const change = listAiChanges().find((i) => i.taskId === t.id && i.kind === "task_change")!;
  assert.equal(change.source, undefined, "変えた物には元の会話を付けない(会話は足した物の元)");
  // 下書きを取り込んだ会話(merged)は元にしない
  getVoiceDb().run(sql`UPDATE voice_conversations SET state = 'merged' WHERE id = ${convId}`);
  assert.equal(listAiChanges().find((i) => i.taskId === t.id && i.kind === "task_add")!.source, undefined);
});

test("記録の前の30日は、履歴から読む(変える前は記録が無い)", () => {
  const since = getDb().get<{ value: string }>(sql`SELECT value FROM meta WHERE key = 'ai_changes_since'`)!.value;
  const ago = (d: number) => new Date(Date.parse(since) - d * 86_400_000).toISOString();
  const t = createTask({ title: "AC 前からある物", status: "todo" }, "human");
  const ai = createTask({ title: "AC 前からあるAIの物", status: "todo", assigneeType: "ai" }, "human");
  const log = (taskId: string, actor: string, action: string, detail: unknown, at: string) =>
    Number(getDb().run(sql`INSERT INTO activity_log (task_id, actor, action, detail, created_at) VALUES (${taskId}, ${actor}, ${action}, ${JSON.stringify(detail)}, ${at})`).lastInsertRowid);
  const upd = log(t.id, HARUKI, "update", { scheduledDate: "2026-12-10", sortOrder: 2 }, ago(2));
  const st = log(t.id, HARUKI, "status_change", { from: "inbox", to: "todo" }, ago(3));
  const cr = log(t.id, VOICE, "create", { title: "AC 前からある物" }, ago(4));
  const claim = log(t.id, HARUKI, "status_change", { from: "todo", to: "doing" }, ago(2));
  const answer = log(t.id, HARUKI, "status_change", { from: "waiting", to: "todo", reason: "answer" }, ago(2));
  const undo = log(t.id, HARUKI, "status_change", { from: "done", to: "todo", reason: "undo" }, ago(2));
  const noise = log(t.id, HARUKI, "update", { sortOrder: 5 }, ago(2));
  const human = log(t.id, "human", "update", { scheduledDate: "2026-12-11" }, ago(2));
  const old = log(t.id, HARUKI, "update", { dueDate: "2026-12-30" }, ago(40));
  const aiOwn = log(ai.id, HARUKI, "update", { scheduledDate: "2026-12-10" }, ago(2));
  const note = Number(
    getDb().run(sql`INSERT INTO day_notes (date, label, yearly, created_at, created_by) VALUES ('2026-12-09', 'AC 前からの注記', 0, ${ago(1)}, ${VOICE})`).lastInsertRowid
  );
  const items = listAiChanges({ all: true });
  const keys = new Set(items.map((i) => i.key));
  for (const k of [upd, st, cr]) assert.ok(keys.has(`a:${k}`), `a:${k}`);
  assert.ok(keys.has(`n:${note}`));
  for (const k of [claim, answer, undo, noise, human, old, aiOwn]) assert.ok(!keys.has(`a:${k}`), `載せない a:${k}`);
  const humanNote = Number(
    getDb().run(sql`INSERT INTO day_notes (date, label, yearly, created_at, created_by) VALUES ('2026-12-09', 'AC 人間の前からの注記', 0, ${ago(1)}, 'human')`).lastInsertRowid
  );
  assert.ok(!listAiChanges({ all: true }).some((i) => i.key === `n:${humanNote}`), "人間の注記は載せない");
  const u = items.find((i) => i.key === `a:${upd}`)!;
  assert.equal(u.beforeUnknown, true);
  assert.deepEqual(u.after, { scheduledDate: "2026-12-10" }, "記録しない欄(並び)は落とす");
  assert.equal(u.text, `#${t.seq}「AC 前からある物」の予定日を 12/10 にした`);
  const s = items.find((i) => i.key === `a:${st}`)!;
  assert.equal(s.beforeUnknown, undefined, "状態の変更は前も分かる");
  assert.deepEqual([s.before, s.after], [{ status: "inbox" }, { status: "todo" }]);
  assert.equal(items.find((i) => i.key === `a:${cr}`)!.kind, "task_add");
  const nn = items.find((i) => i.key === `n:${note}`)!;
  assert.equal(nn.text, "12/9 に注記『AC 前からの注記』を足した");
  // 履歴から読んだ物にも、見た印と一言を付けられる
  assert.ok(listAiChanges().some((i) => i.key === `a:${upd}`));
  assert.equal(markAiChangesSeen([`a:${upd}`, `n:${note}`, `a:${noise}`]), 2, "載せない履歴には付けない");
  assert.ok(!listAiChanges().some((i) => i.key === `a:${upd}` || i.key === `n:${note}`), "見た物は既定の一覧から外れる");
  assert.equal(setAiChangeNote(`n:${note}`, "注記は会議が決まってから付けて")!.target, VOICE);
  // 記録を始めた後の物は、履歴から読まない(記録と二重に出さない)
  const after = createTask({ title: "AC 記録の後", status: "inbox" }, VOICE);
  assert.equal(listAiChanges({ all: true }).filter((i) => i.taskId === after.id).length, 1);
  const laterNote = addDayNote("2026-12-13", "AC 記録の後の注記", VOICE);
  assert.deepEqual(
    listAiChanges({ all: true }).filter((i) => i.noteId === laterNote.id).map((i) => i.key[0]),
    ["c"]
  );
});

test("見た: 既定の一覧から外れ、見た物も出すと出る。数も減る", () => {
  const t = createTask({ title: "AC 見る物", status: "inbox" }, VOICE);
  const key = listAiChanges().find((i) => i.taskId === t.id)!.key;
  const count = unseenAiChangeCount();
  assert.equal(markAiChangesSeen([key, "c:999999", "x:1"]), 1, "無い key は飛ばす");
  assert.ok(!listAiChanges().some((i) => i.key === key));
  const seen = listAiChanges({ all: true }).find((i) => i.key === key)!;
  assert.ok(seen.seenAt);
  assert.equal(unseenAiChangeCount(), count - 1);
  assert.throws(() => markAiChangesSeen("c:1"), /配列/);
});

test("口: 人間だけ。AI の鍵は 403", async () => {
  const t = createTask({ title: "AC 口の確かめ", status: "inbox" }, VOICE);
  const list = await listRoute(human("/api/ai-changes"));
  assert.equal(list.status, 200);
  const body = (await list.json()) as { items: { key: string; taskId?: string; actorLabel: string; text: string }[]; unseen: number };
  const item = body.items.find((i) => i.taskId === t.id)!;
  assert.equal(item.actorLabel, "AI voice");
  assert.match(item.text, /「AC 口の確かめ」を足した/);
  assert.ok(body.unseen >= 1);
  assert.equal(((await (await countRoute(human("/api/ai-changes/count"))).json()) as { unseen: number }).unseen, body.unseen);

  assert.equal((await listRoute(asAi("/api/ai-changes"))).status, 403);
  assert.equal((await countRoute(asAi("/api/ai-changes/count"))).status, 403);
  assert.equal((await seenRoute(asAi("/api/ai-changes/seen", { method: "POST", body: { keys: [item.key] } }))).status, 403);
  assert.equal((await noteRoute(asAi("/api/ai-changes/note", { method: "POST", body: { key: item.key, text: "x" } }))).status, 403);

  const seen = await seenRoute(human("/api/ai-changes/seen", { method: "POST", body: { keys: [item.key] } }));
  assert.deepEqual(await seen.json(), { seen: 1 });
  assert.equal((await seenRoute(human("/api/ai-changes/seen", { method: "POST", body: { keys: "x" } }))).status, 400);
  const all = (await (await listRoute(human("/api/ai-changes?all=1"))).json()) as { items: { key: string; seenAt: string | null }[] };
  assert.ok(all.items.find((i) => i.key === item.key)?.seenAt);

  const note = await noteRoute(human("/api/ai-changes/note", { method: "POST", body: { key: item.key, text: "  会話で出ただけの予定は、足す前に聞いて  " } }));
  assert.equal(note.status, 200);
  assert.deepEqual(await note.json(), { key: item.key, note: "会話で出ただけの予定は、足す前に聞いて", target: VOICE });
  assert.equal((await noteRoute(human("/api/ai-changes/note", { method: "POST", body: { key: item.key, text: "あ".repeat(301) } }))).status, 400);
  assert.equal((await noteRoute(human("/api/ai-changes/note", { method: "POST", body: { key: "c:999999", text: "x" } }))).status, 404);
  assert.equal(aiChangeByKey(item.key)!.note, "会話で出ただけの予定は、足す前に聞いて");
});

test("覚え書き: start_session の lessons に新しい順で20件。子は受付の親の物を読む。のぞきには出さない", async () => {
  const now = Date.now();
  const keys: string[] = [];
  for (let i = 0; i < AI_LESSONS_MAX + 2; i++) {
    // 半分は作業用の子が足した物(一言は受付の親に寄せる)
    const t = createTask({ title: `AC 覚え書き ${i}`, status: "inbox" }, i % 2 ? CHILD : HARUKI);
    const key = listAiChanges().find((x) => x.taskId === t.id)!.key;
    keys.push(key);
    const res = setAiChangeNote(key, `一言 ${i}`, now + i * 1000)!;
    assert.equal(res.target, HARUKI);
  }
  const other = createTask({ title: "AC 開発AIの物", status: "inbox" }, DEV);
  setAiChangeNote(listAiChanges().find((x) => x.taskId === other.id)!.key, "開発AIへの一言", now);

  const own = lessonsFor(HARUKI);
  assert.equal(own.length, AI_LESSONS_MAX);
  assert.equal(own[0].note, `一言 ${AI_LESSONS_MAX + 1}`, "新しい順");
  assert.equal(own.at(-1)!.note, "一言 2");
  assert.match(own[0].what, /「AC 覚え書き 21」を足した/);
  assert.ok(own.every((l) => typeof l.at === "string"));

  const parent = JSON.parse((await mcp(HARUKI, "start_session")).text) as { lessons?: { at: string; what: string; note: string }[] };
  assert.deepEqual(parent.lessons, own);
  const child = JSON.parse((await mcp(CHILD, "start_session")).text) as { lessons?: unknown[] };
  assert.deepEqual(child.lessons, own, "作業用の子は、受付の親の覚え書きを読む");
  const dev = JSON.parse((await mcp(DEV, "start_session")).text) as { lessons?: { note: string }[] };
  assert.deepEqual(dev.lessons?.map((l) => l.note), ["開発AIへの一言"], "ほかの AI の一言は読まない");
  const peek = JSON.parse((await mcp(HARUKI, "start_session", { peek: true })).text) as Record<string, unknown>;
  assert.ok(!("lessons" in peek), "見張りののぞきには出さない");

  // 一言を消すと、AI はもう読まない
  setAiChangeNote(keys[AI_LESSONS_MAX + 1], "");
  const after = JSON.parse((await mcp(HARUKI, "start_session")).text) as { lessons: { note: string }[] };
  assert.equal(after.lessons[0].note, `一言 ${AI_LESSONS_MAX}`);
  assert.ok(!after.lessons.some((l) => l.note === `一言 ${AI_LESSONS_MAX + 1}`));
  assert.equal(aiChangeByKey(keys[AI_LESSONS_MAX + 1])!.note, null);
});

test("覚え書き: 聞き取りAI は voice_pending の lessons で読む。消すと読まない", async () => {
  const t = createTask({ title: "AC 聞き取りの起票", status: "inbox" }, VOICE);
  const key = listAiChanges({ all: true }).find((x) => x.taskId === t.id && x.kind === "task_add")!.key;
  setAiChangeNote(key, "会話で出ただけの予定は起票しない", Date.now() + 60_000);
  const res = await voiceTool(VOICE, "voice_pending");
  const body = JSON.parse(res.content[0].text) as { conversations: unknown[]; lessons?: { note: string; what: string }[] };
  assert.ok(Array.isArray(body.conversations));
  assert.equal(body.lessons?.[0].note, "会話で出ただけの予定は起票しない");
  assert.match(body.lessons![0].what, /「AC 聞き取りの起票」を足した/);
  assert.ok(!body.lessons!.some((l) => l.note.startsWith("一言")), "ほかの AI の一言は混ぜない");
  setAiChangeNote(key, "");
  const again = JSON.parse((await voiceTool(VOICE, "voice_pending")).content[0].text) as { lessons?: { note: string }[] };
  assert.ok(!(again.lessons ?? []).some((l) => l.note === "会話で出ただけの予定は起票しない"));
});

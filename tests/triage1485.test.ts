/**
 * 日付なしの仕分けの下書き(#1485 の A)。
 * 人間は「日付なしのタスクの仕分けが難しくて困ってる」「一個一個みていって判断できる量じゃなくなってきた」と書き、
 * 見本から A(AI が下書きし、まとまりごとに「このとおり」)を選んだ(質問655)。
 * Claude API は偽のモデル(setCloneModelForTest)で受ける。本物には送らない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { createTask, getTask, getChildren, updateTask } from "../lib/tasks";
import { setToday } from "../lib/todayMark";
import {
  applyTriage,
  DROP_TAG,
  proposeTriage,
  recentSkips,
  skipTriage,
  triageQueue,
  triageTargets,
  triageView,
} from "../lib/clone/triage";
import { setCloneModelForTest, startButtonRun, triageDue } from "../lib/clone/run";
import type { ModelCall, ModelReply } from "../lib/chat/turn";
import { GET as triageGet, POST as triagePost } from "../app/api/triage/route";

const NOW = new Date("2026-12-17T10:00:00+09:00"); // 木曜
const AI = "ai:claude-code:app-dev";
const USAGE = { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const reply = (content: unknown[]): ModelReply => ({ content, stop_reason: "tool_use", model: "claude-opus-5-6", usage: USAGE });
const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });

function reset() {
  const db = getDb();
  for (const t of ["triage_drafts", "clone_runs", "chat_usage", "ai_aside"]) db.run(sql.raw(`DELETE FROM ${t}`));
  db.run(sql`DELETE FROM tasks`);
  setCloneModelForTest(null);
}
const mk = (title: string, extra: Record<string, unknown> = {}) => createTask({ title, status: "todo", ...extra }, "human");
const seqs = (list: { task: { seq: number | null } }[]) => list.map((t) => t.task.seq);
/** 画面が見せる下書きの番号(行き先ごと)。「このとおり」はこの番号を送る(35回目) */
const shown = (dest: string) => (triageView(NOW).buckets.find((b) => b.dest === dest)?.items ?? []).map((it) => it.draftId);

test("下書きの対象: 日付なしの人間の Todo・作業中・Inbox。日付・AI・待ち・Backlog・ピン・計画の親・今日やる・外した物は外す", () => {
  reset();
  const plain = mk("日付の無い用事");
  const inbox = mk("受け箱の物", { status: "inbox" });
  const doing = mk("手を付けた物", { status: "doing" });
  mk("予定日のある物", { scheduledDate: "2026-12-20" });
  mk("締切のある物", { dueDate: "2026-12-30" });
  mk("AI の物", { assigneeType: "ai" });
  mk("待っている物", { waitingFor: "管理会社" });
  mk("いつかの物", { status: "backlog" });
  const pinned = mk("ピン留めの物");
  getDb().run(sql`UPDATE tasks SET pinned_at = ${NOW.toISOString()} WHERE id = ${pinned.id}`);
  const parent = mk("計画の親");
  mk("計画の段", { parentId: parent.id });
  const flagged = mk("今日やるの物");
  setToday(flagged.id, true, "human", NOW);
  const skipped = mk("外した物");
  proposeTriage([{ seq: skipped.seq, dest: "later", why: "古い" }], triageTargets(NOW), null, NOW);
  skipTriage(skipped.id, "human", NOW);
  const got = new Set(triageTargets(NOW).map((t) => t.task.title));
  for (const t of [plain, inbox, doing]) assert.ok(got.has(t.title), t.title);
  for (const name of ["予定日のある物", "締切のある物", "AI の物", "待っている物", "いつかの物", "ピン留めの物", "計画の親", "今日やるの物", "外した物"]) assert.ok(!got.has(name), name);
  assert.ok(got.has("計画の段"), "計画の段(子)は日付なしなら対象");
});

test("下書きを受け取る: 対象に無い番号・知らない行き先・同じタスクの2回目は外す。同じタスクの前の下書きは置き換える", () => {
  reset();
  const a = mk("見積の前提を確かめる");
  const b = mk("古い資料の整理");
  const targets = triageTargets(NOW);
  const o = proposeTriage(
    [
      { seq: a.seq, dest: "week", why: "今週の目標の計画の次の段" },
      { seq: b.seq, dest: "later", why: "40日触っていない" },
      { seq: 99999, dest: "week", why: "無い番号" },
      { seq: a.seq, dest: "drop", why: "2回目" },
      { seq: b.seq, dest: "someday", why: "知らない行き先" },
      "形の違う物",
    ],
    targets,
    null,
    NOW,
  );
  assert.deepEqual(o, { added: 2, invalid: 4 });
  const v = triageView(NOW);
  assert.deepEqual(
    v.buckets.map((x) => [x.dest, x.items.map((i) => i.title)]),
    [
      ["week", ["見積の前提を確かめる"]],
      ["later", ["古い資料の整理"]],
    ],
  );
  // 次の回で同じタスクに新しい下書き → 前の物は消え、新しい行き先に移る
  proposeTriage([{ seq: b.seq, dest: "ai", why: "比べるだけで進む" }], triageTargets(NOW), null, NOW);
  assert.deepEqual(triageView(NOW).buckets.map((x) => [x.dest, x.items.length]), [["week", 1], ["ai", 1]]);
  // 訳は1行・60字まで
  const c = mk("長い訳の物");
  proposeTriage([{ seq: c.seq, dest: "later", why: `改行\nを含む${"あ".repeat(80)}` }], triageTargets(NOW), null, NOW);
  const why = triageView(NOW).buckets.find((x) => x.dest === "later")!.items[0].why;
  assert.equal(why.includes("\n"), false);
  assert.equal(why.length, 60);
});

test("このとおり: 今週は空いた日へ散らす・いつかは Backlog・AI は下調べを頼む・やめる候補は札だけ(取り下げない)", () => {
  reset();
  // 木曜は2件、金曜は1件の予定がある → 今週の下書き2件は、土曜と金曜へ
  mk("木曜の予定1", { scheduledDate: "2026-12-17" });
  mk("木曜の予定2", { scheduledDate: "2026-12-17" });
  mk("金曜の予定", { scheduledDate: "2026-12-18" });
  const w1 = mk("今週やる物1");
  const w2 = mk("今週やる物2");
  const later = mk("いつかの物");
  const ai = mk("調べれば進む物");
  const drop = mk("もう要らない物", { tags: ["家"] });
  proposeTriage(
    [
      { seq: w1.seq, dest: "week", why: "約束" },
      { seq: w2.seq, dest: "week", why: "目標" },
      { seq: later.seq, dest: "later", why: "急がない" },
      { seq: ai.seq, dest: "ai", why: "比べるだけ" },
      { seq: drop.seq, dest: "drop", why: "同じ話が済んだ" },
    ],
    triageTargets(NOW),
    null,
    NOW,
  );
  assert.throws(() => applyTriage("week", AI, NOW), /人間だけ/);
  assert.throws(() => applyTriage("someday", "human", NOW), /week・later・ai・drop/);
  const weekIds = shown("week");
  assert.deepEqual(applyTriage("week", "human", NOW, weekIds), { applied: 2, failed: 0, gone: 0 });
  assert.deepEqual([getTask(w1.id)!.scheduledDate, getTask(w2.id)!.scheduledDate].sort(), ["2026-12-18", "2026-12-19"]);
  assert.deepEqual(applyTriage("later", "human", NOW, shown("later")), { applied: 1, failed: 0, gone: 0 });
  assert.equal(getTask(later.id)!.status, "backlog");
  assert.deepEqual(applyTriage("ai", "human", NOW, shown("ai")), { applied: 1, failed: 0, gone: 0 });
  const kids = getChildren(ai.id);
  assert.equal(kids.length, 1);
  assert.ok(kids[0].tags.includes("下調べ"));
  assert.match(kids[0].description ?? "", /仕分けの下書きから: 比べるだけ/);
  assert.deepEqual(applyTriage("drop", "human", NOW, shown("drop")), { applied: 1, failed: 0, gone: 0 });
  const d = getTask(drop.id)!;
  assert.deepEqual(d.tags.sort(), ["家", DROP_TAG].sort());
  assert.equal(d.status, "todo", "取り下げない");
  // 当てた物は下書きから消える。同じ番号でもう一度押しても何も起きない
  assert.deepEqual(triageView(NOW).buckets, []);
  assert.deepEqual(applyTriage("week", "human", NOW, weekIds), { applied: 0, failed: 0, gone: 2 });
});

test("このとおりは、まだ日付なしの物だけに当てる(人間が手で日付を付けた物はそのまま)", () => {
  reset();
  const a = mk("手で日付を付ける物");
  const b = mk("下書きどおりの物");
  proposeTriage(
    [
      { seq: a.seq, dest: "later", why: "急がない" },
      { seq: b.seq, dest: "later", why: "急がない" },
    ],
    triageTargets(NOW),
    null,
    NOW,
  );
  const ids = shown("later");
  updateTask(a.id, { scheduledDate: "2026-12-24" }, "human");
  assert.deepEqual(applyTriage("later", "human", NOW, ids), { applied: 1, failed: 0, gone: 1 });
  assert.equal(getTask(a.id)!.status, "todo");
  assert.equal(getTask(b.id)!.status, "backlog");
});

test("外す: その下書きを当てず、日付なしに残す。2週間は下書きしない。秘書は次の回で外された行き先を読む", () => {
  reset();
  const a = mk("違う行き先の物");
  proposeTriage([{ seq: a.seq, dest: "drop", why: "要らなさそう" }], triageTargets(NOW), null, NOW);
  assert.throws(() => skipTriage(a.id, AI, NOW), /人間だけ/);
  assert.equal(skipTriage(a.id, "human", NOW), true);
  assert.equal(skipTriage(a.id, "human", NOW), false, "2回目は無い");
  assert.deepEqual(triageView(NOW).buckets, []);
  assert.equal(getTask(a.id)!.status, "todo");
  assert.deepEqual(recentSkips().map((x) => [x.title, x.dest]), [["違う行き先の物", "drop"]]);
  assert.equal(triageQueue(NOW).length, 0, "外した日から2週間は下書きしない");
  assert.equal(triageQueue(new Date(NOW.getTime() + 15 * 86_400_000)).length, 1, "2週間を過ぎると、また下書きする");
});

test("秘書の回: 一覧と物差しを渡し、propose_triage の下書きを受け取る。1日に1回。対象が無い日は Claude を呼ばない", async () => {
  reset();
  const a = mk("見積の前提を確かめる");
  const b = mk("本棚の本を売る");
  assert.equal(triageDue(NOW), true);
  const sent: { system: { text: string }[]; tools: { name: string }[]; messages: { content: { text?: string }[] }[] }[] = [];
  const call: ModelCall = async (params) => {
    sent.push(JSON.parse(JSON.stringify(params)));
    return reply([
      use("t1", "propose_triage", {
        items: [
          { seq: a.seq, dest: "week", why: "目標の計画の次の段" },
          { seq: b.seq, dest: "later", why: "急ぐ訳が無い" },
        ],
      }),
    ]);
  };
  setCloneModelForTest(call);
  const { run, done } = startButtonRun(NOW, "triage");
  const out = run.status === "running" ? await done : run;
  setCloneModelForTest(null);
  assert.equal(out.status, "ok", out.error ?? "");
  assert.match(out.summary ?? "", /2件のうち、2件の行き先を下書きしました/);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].tools.map((t) => t.name), ["propose_triage"], "読む道具は渡さない(費用を抑える)");
  const first = sent[0].messages[0].content[0].text ?? "";
  assert.match(first, new RegExp(`#${a.seq} 見積の前提を確かめる`));
  assert.match(first, /今週の目標/);
  assert.match(sent[0].system[0].text, /やめる候補/);
  assert.deepEqual(triageView(NOW).buckets.map((x) => [x.dest, x.items.length]), [["week", 1], ["later", 1]]);
  assert.equal(triageDue(NOW), false, "同じ日にはもう動かない");
  assert.equal(triageDue(new Date(NOW.getTime() + 86_400_000)), false, "次の日も、下書きを待つ物が無ければ動かない");
  mk("同じ日に増えた物");
  assert.equal(triageDue(NOW), false, "同じ日に下書きを待つ物が増えても、その日はもう動かない(1日に1回)");
  assert.equal(triageDue(new Date(NOW.getTime() + 86_400_000)), true, "次の日に下書きを待つ物があれば動く");
  // 対象が無い時は、Claude を呼ばずに終える
  reset();
  let called = 0;
  setCloneModelForTest(async () => {
    called++;
    return reply([]);
  });
  const r2 = startButtonRun(NOW, "triage");
  const out2 = r2.run.status === "running" ? await r2.done : r2.run;
  setCloneModelForTest(null);
  assert.equal(called, 0);
  assert.match(out2.summary ?? "", /ありませんでした/);
  assert.equal(triageDue(NOW), false);
});

test("口(/api/triage): 人間だけ。形の違う送り物は 400、無い下書きを外すと 404", async () => {
  reset();
  const a = mk("口で当てる物");
  proposeTriage([{ seq: a.seq, dest: "later", why: "急がない" }], triageTargets(), null);
  const req = (method: string, body?: unknown, headers: Record<string, string> = {}) =>
    new NextRequest("http://localhost/api/triage", { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const view = (await (await triageGet(req("GET"))).json()) as { buckets: { dest: string; items: { taskId: string }[] }[] };
  assert.deepEqual(view.buckets.map((b) => b.dest), ["later"]);
  assert.equal((await triagePost(req("POST", {}))).status, 400);
  assert.equal((await triagePost(req("POST", { apply: "nope" }))).status, 400);
  assert.equal((await triagePost(req("POST", { skip: "no-such-task" }))).status, 404);
  process.env.API_TOKEN = "triage-1485-route";
  try {
    const ai = { authorization: "Bearer triage-1485-route", "x-actor-id": "claude-code:app-dev" };
    assert.equal((await triageGet(req("GET", undefined, ai))).status, 403);
    assert.equal((await triagePost(req("POST", { apply: "later" }, ai))).status, 403);
  } finally {
    delete process.env.API_TOKEN;
  }
  // 画面が見せた下書きの番号(drafts)が無い・形が違う時は当てない(35回目)
  assert.equal((await triagePost(req("POST", { apply: "later" }))).status, 400);
  assert.equal((await triagePost(req("POST", { apply: "later", drafts: ["1"] }))).status, 400);
  assert.equal(getTask(a.id)!.status, "todo");
  const ids = (view.buckets[0] as unknown as { items: { draftId: number }[] }).items.map((it) => it.draftId);
  const ok = (await (await triagePost(req("POST", { apply: "later", drafts: ids }))).json()) as { applied: number };
  assert.equal(ok.applied, 1);
  assert.equal(getTask(a.id)!.status, "backlog");
});

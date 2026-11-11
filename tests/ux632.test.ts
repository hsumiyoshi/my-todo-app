/**
 * #632: 依存図の画面で、タスクを続けて進める。
 * - カードに「あなたの番」を出す(番かどうかを確かめるために、カードを次々に開いていた)
 * - 矢印の無いタスク(単発)も、同じ画面に出せる
 * - 詳細に「前へ」「次へ」を出し、閉じずに次のタスクへ移る
 * - 「送って AI に渡す」で、書いた文を送って担当を替えるまでを1回にする
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { completeTask, createTask, updateTask } from "../lib/tasks";
import { askQuestion } from "../lib/questions";
import { dependencyGraph, MAX_SINGLES, setPrerequisites } from "../lib/deps";
import { GET as depsGet } from "../app/api/deps/route";
import { queueNeighbors } from "../components/taskActions";
import { canHandOver, defaultHandTo, movesToTodo } from "../components/handOver";

const AI = "ai:claude-code:haruki";
const clear = () => {
  const db = getDb();
  db.run(sql`DELETE FROM task_deps`);
  db.run(sql`DELETE FROM questions`);
  db.run(sql`DELETE FROM tasks`);
};
const mk = (title: string, extra: Record<string, unknown> = {}) => createTask({ title, status: "todo", project: "u632", ...extra }, "human");
const mkAi = (title: string, extra: Record<string, unknown> = {}) => mk(title, { assigneeType: "ai", assigneeId: "claude-code:haruki", ...extra });

test("あなたの番: 前提が終わっていて、人間が動く番のカードにだけ付く", () => {
  clear();
  const root = mk("0-1 決める");
  const mineReady = mk("0-2 人間が決める");
  const blocked = mk("1-1 前提待ち");
  const held = mk("1-2 返事を待つ", { waitingFor: "店の返事" });
  const aiTodo = mkAi("1-3 AIが調べる");
  const aiAsked = mkAi("1-4 AIが質問した");
  const aiReported = mkAi("1-5 AIが報告した");
  const blockedAsked = mkAi("1-6 前提待ちのまま、AIが質問した");
  const done = mk("0-0 終わった");
  const last = mk("9-9 最後");
  setPrerequisites(blocked.id, [root.id], AI);
  setPrerequisites(blockedAsked.id, [root.id], AI);
  askQuestion(blockedAsked.id, "先に決めておくことはありますか", ["ある", "ない"], AI);
  setPrerequisites(last.id, [mineReady.id, held.id, aiTodo.id, aiAsked.id, aiReported.id, done.id, blocked.id], AI);
  updateTask(done.id, { status: "done" }, "human");
  updateTask(aiAsked.id, { status: "doing" }, AI);
  askQuestion(aiAsked.id, "どちらにしますか", ["A", "B"], AI);
  updateTask(aiReported.id, { status: "doing" }, AI);
  completeTask(aiReported.id, "調べて、案を書いた", AI);

  const by = new Map(dependencyGraph({ project: "u632" }).nodes.map((n) => [n.id, n]));
  assert.equal(by.get(root.id)!.mine, true, "人間の担当で、前提が無い");
  assert.equal(by.get(mineReady.id)!.mine, true);
  assert.equal(by.get(blocked.id)!.mine, false, "前提が終わっていない");
  assert.equal(by.get(held.id)!.mine, false, "誰かの返事を待っている");
  assert.equal(by.get(aiTodo.id)!.mine, false, "AIが動く番");
  assert.equal(by.get(aiAsked.id)!.status, "waiting");
  assert.equal(by.get(aiAsked.id)!.mine, true, "AIの質問に答える番");
  assert.equal(by.get(aiReported.id)!.mine, true, "AIの報告を選ぶ番");
  assert.deepEqual([by.get(blockedAsked.id)!.blocked, by.get(blockedAsked.id)!.mine], [true, true], "前提が終わっていなくても、質問に答えるのは人間");
  assert.equal(by.get(done.id)!.mine, false, "終わった物");
  assert.equal(by.get(last.id)!.mine, false);
});

test("単発のタスク: 矢印の無い、手を付ける置き場のタスクだけを、頼んだ時だけ添える", () => {
  clear();
  const a = mk("連なりの前提");
  const b = mk("連なりの後続");
  setPrerequisites(b.id, [a.id], AI);
  const s1 = mk("単発 古い");
  const sAi = mkAi("単発 AIの番");
  const s2 = mk("単発 新しい");
  const doing = mk("単発 作業中", { status: "doing" });
  const inbox = mk("単発 Inbox", { status: "inbox" });
  const backlog = mk("単発 Backlog", { status: "backlog" });
  const done = mk("単発 終わった");
  updateTask(done.id, { status: "done" }, "human");
  const other = createTask({ title: "別のプロジェクトの単発", status: "todo", project: "other632" }, "human");

  assert.equal("singles" in dependencyGraph({ project: "u632" }), false, "頼まなければ付けない");
  const g = dependencyGraph({ project: "u632", singles: true });
  assert.deepEqual(g.nodes.map((n) => n.id).sort(), [a.id, b.id].sort(), "図は変わらない");
  const ids = g.singles!.map((n) => n.id);
  assert.deepEqual(ids, [doing.id, s2.id, s1.id, sAi.id], "あなたの番を先に、その中は新しい順");
  for (const gone of [a, b, inbox, backlog, done, other]) assert.ok(!ids.includes(gone.id), gone.title);
  const single = g.singles!.find((n) => n.id === s1.id)!;
  assert.deepEqual([single.blocked, single.ready, single.waiting, single.mine], [false, true, 0, true]);
  assert.equal(g.singles!.find((n) => n.id === doing.id)!.doing, true);
  assert.equal(g.singles!.find((n) => n.id === sAi.id)!.mine, false);

  // プロジェクトで絞らない時は、ほかのプロジェクトの単発も出る
  assert.ok(dependencyGraph({ singles: true }).singles!.some((n) => n.id === other.id));
  assert.ok(MAX_SINGLES >= 100, "上限は、ふだんの数より十分に大きい");
});

test("単発のタスク: 矢印が1本も無い時も出す", () => {
  clear();
  const only = mk("矢印の無い台帳の単発");
  const g = dependencyGraph({ singles: true });
  assert.deepEqual([g.nodes.length, g.edges.length], [0, 0]);
  assert.deepEqual(g.singles!.map((n) => n.id), [only.id]);
  assert.deepEqual(dependencyGraph(), { nodes: [], edges: [] });
});

test("受け口: ?singles=1 の時だけ、単発のタスクを添える", async () => {
  clear();
  const a = mk("前提");
  const b = mk("後続");
  setPrerequisites(b.id, [a.id], AI);
  const s = mk("単発");
  process.env.API_TOKEN = "ux-632-route";
  process.env.APP_PASSWORD = "pw-632";
  try {
    const get = async (url: string) => {
      const res = await depsGet(new NextRequest(`http://localhost${url}`, { headers: { authorization: "Bearer ux-632-route" } }));
      return { status: res.status, body: (await res.json()) as { nodes?: { id: string; mine: boolean }[]; singles?: { id: string }[] } };
    };
    const plain = await get("/api/deps");
    assert.equal(plain.status, 200);
    assert.equal(plain.body.singles, undefined);
    assert.equal(plain.body.nodes!.find((n) => n.id === a.id)!.mine, true);
    const withSingles = await get("/api/deps?singles=1&project=u632");
    assert.deepEqual(withSingles.body.singles!.map((n) => n.id), [s.id]);
    assert.equal((await get("/api/deps?singles=0")).body.singles, undefined);
    const noKey = await depsGet(new NextRequest("http://localhost/api/deps?singles=1"));
    assert.equal(noKey.status, 401);
  } finally {
    delete process.env.API_TOKEN;
    delete process.env.APP_PASSWORD;
  }
});

test("前へ/次へ: 並びの中の位置で決める。並びに無いタスクからは、並びの先頭へ入る", () => {
  const q = ["a", "b", "c"];
  assert.deepEqual(queueNeighbors(q, "b"), { prev: "a", next: "c", at: 1, total: 3 });
  assert.deepEqual(queueNeighbors(q, "a"), { prev: null, next: "b", at: 0, total: 3 });
  assert.deepEqual(queueNeighbors(q, "c"), { prev: "b", next: null, at: 2, total: 3 });
  assert.deepEqual(queueNeighbors(q, "x"), { prev: null, next: "a", at: -1, total: 3 });
  assert.deepEqual(queueNeighbors([], "x"), { prev: null, next: null, at: -1, total: 0 });
  assert.deepEqual(queueNeighbors(["a"], "a"), { prev: null, next: null, at: 0, total: 1 });
  // 同じタスクが2回入っていても、行き来が輪にならない
  assert.deepEqual(queueNeighbors(["a", "b", "a", "c"], "b"), { prev: "a", next: "c", at: 1, total: 3 });
});

test("送って AI に渡す: 人間の担当で、動いているタスクにだけ出す", () => {
  for (const status of ["inbox", "backlog", "todo", "doing"]) assert.equal(canHandOver({ assigneeType: "human", status }), true, status);
  for (const status of ["done", "archived", "waiting"]) assert.equal(canHandOver({ assigneeType: "human", status }), false, status);
  assert.equal(canHandOver({ assigneeType: "ai", status: "todo" }), false, "もうAIの担当");
});

test("送って AI に渡す: 渡す先は、呼び名のあるAIの中から、作ったAI → 前に選んだAI → どれでも", () => {
  const named = ["claude-code:haruki", "claude-code:app-dev"];
  assert.equal(defaultHandTo("ai:claude-code:haruki", "claude-code:app-dev", named), "claude-code:haruki", "作ったAIへ返す");
  assert.equal(defaultHandTo("human", "claude-code:app-dev", named), "claude-code:app-dev", "人間が作った物は、前に選んだAI");
  assert.equal(defaultHandTo("ai:claude-code:mail", "claude-code:app-dev", named), "claude-code:app-dev", "呼び名の無いAI(拾う側でない)は選ばない");
  assert.equal(defaultHandTo("ai:claude-code:mail", "claude-code:gone", named), "", "覚えた先が一覧に無ければ、どれでも");
  assert.equal(defaultHandTo(null, null, named), "");
  assert.equal(defaultHandTo("ai:claude-code:haruki", null, []), "", "一覧を読めていない間は、どれでも");
});

test("送って AI に渡す: Inbox と Backlog は、AIが拾える Todo へ移す", () => {
  assert.deepEqual(["inbox", "backlog", "todo", "doing"].map(movesToTodo), [true, true, false, false]);
});

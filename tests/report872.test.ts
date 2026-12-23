/**
 * #872: 作業用の子のセッション(#814 の C)が報告した物への人間のコメントを、受付の親にも届ける。
 * 子は報告すると終わる事が多い。#831 では、人間のコメントに24分返せず、人間が差し戻しで知らせた
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { addComment, claimTask, completeTask, createTask, reviewTask } from "../lib/tasks";
import { reportedByMine, sessionView } from "../lib/aiView";

const PARENT = "ai:claude-code:r872";
const CHILD = "ai:claude-code:r872-w831";
const SIBLING = "ai:claude-code:r872-w2";
const OTHER = "ai:claude-code:r872other";
const needs = (me: string, id: string) => sessionView(me as never).buckets.needsResponse.find((v) => v.id === id);
const rejectedOf = (me: string, id: string) => sessionView(me as never).buckets.rejected.find((v) => v.id === id);

/** 親の名指しのタスクを、子が拾って報告する(#831 の形) */
function reportedByChild(title: string, extra: Record<string, unknown> = {}) {
  const t = createTask({ title, status: "todo", assigneeType: "ai", assigneeId: "claude-code:r872", ...extra }, "human");
  claimTask(t.id, CHILD);
  completeTask(t.id, "やりました", CHILD);
  return t;
}

test("子の報告: 自分・子・孫は自分の物。兄弟・名前が前で重なるだけの別のAI・人間は違う", () => {
  assert.equal(reportedByMine(PARENT, PARENT as never), true);
  assert.equal(reportedByMine(CHILD, PARENT as never), true);
  assert.equal(reportedByMine(`${CHILD}-x`, PARENT as never), true);
  assert.equal(reportedByMine(SIBLING, CHILD as never), false);
  assert.equal(reportedByMine(OTHER, PARENT as never), false);
  assert.equal(reportedByMine(`${PARENT}-`, PARENT as never), false);
  assert.equal(reportedByMine(PARENT, CHILD as never), false);
  assert.equal(reportedByMine(null, PARENT as never), false);
  assert.equal(reportedByMine("human-x", "human" as never), false);
});

test("子が報告した物への人間のコメントは、受付の親の未応答に出る(#872)", () => {
  const t = reportedByChild("R872 子の報告");
  // 受付が先に一言書き、その後に人間が書いた(#831 と同じ順)
  addComment(t.id, "子が報告しました", PARENT);
  addComment(t.id, "癖の見立てで試した結果ということ?", "human");
  const item = needs(PARENT, t.id);
  assert.ok(item, "親の未応答に出る");
  assert.equal(item.detail?.awaitingReview, true);
  assert.equal(item.detail?.canStart, false);
  // 報告した子にも、これまで通り出る
  assert.ok(needs(CHILD, t.id));
  // 兄弟の子・関係の無いAIには出さない(作業していないセッションが返事をしない)
  assert.equal(needs(SIBLING, t.id), undefined);
  assert.equal(needs(OTHER, t.id), undefined);
});

test("子の報告への確認は、親か子が返すと、両方の欄から消える", () => {
  const t = reportedByChild("R872 返した");
  addComment(t.id, "単位は円?", "human");
  assert.ok(needs(PARENT, t.id) && needs(CHILD, t.id));
  addComment(t.id, "円です", PARENT);
  assert.equal(needs(PARENT, t.id), undefined);
  assert.equal(needs(CHILD, t.id), undefined);
});

test("人間担当の物を子が報告し、人間が差し戻したら、受付の親にも届く", () => {
  const t = createTask({ title: "R872 人間担当", status: "todo" }, "human");
  claimTask(t.id, CHILD);
  completeTask(t.id, "下書きを作った", CHILD);
  reviewTask(t.id, "reject", "表も付けて", "human");
  assert.ok(rejectedOf(PARENT, t.id), "親の差し戻しの欄に出る");
  assert.ok(rejectedOf(CHILD, t.id), "子にも出る");
  assert.equal(rejectedOf(SIBLING, t.id), undefined);
  assert.equal(rejectedOf(OTHER, t.id), undefined);
});

// ── 見張り(scripts/queue-check.mjs)を、偽の MCP サーバーへ向けて動かす ──

const ROOT = path.resolve(__dirname, "..");
async function fakeServer(view: Record<string, unknown>) {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      const msg = JSON.parse(body);
      const result = msg.method === "initialize" ? {} : { content: [{ type: "text", text: JSON.stringify(view) }] };
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, close: () => new Promise<void>((r) => server.close(() => r())) };
}
type Out = { items: { bucket: string; seq: number }[]; skipped: { bucket: string; seq: number; reason?: string }[] };
const watch = (url: string): Promise<Out> =>
  new Promise((resolve) =>
    execFile(
      "node",
      [path.join(ROOT, "scripts/queue-check.mjs")],
      { env: { NODE_ENV: "test", PATH: process.env.PATH, TODO_URL: url, TODO_API_TOKEN: "t", TODO_ACTOR: "claude-code:r872", TODO_PROJECT: "company" } },
      (_err, stdout: string) => resolve(JSON.parse(stdout))
    )
  );

test("見張り: 子が報告した物への確認と差し戻しで、受付の親が起きる(持ち場の外の名指し無しでも)", async () => {
  const task = (seq: number) => ({ seq, title: `t${seq}`, assigneeType: "ai", assigneeId: null, project: "my-todo-app" });
  const s = await fakeServer({
    inProgress: [],
    rejected: [
      { task: task(900), reportedBy: CHILD },
      { task: task(901), reportedBy: OTHER },
      // 担当が子の物(#1665)。持ち場の外でも、名指しがあるので起きる
      { task: { ...task(902), assigneeId: "claude-code:r872-news" }, reportedBy: `${PARENT}-news` },
    ],
    answered: [],
    needsResponse: [{ task: task(910), awaitingReview: true }, { task: task(911) }],
    delegatedTodo: [],
  });
  try {
    const out = await watch(s.url);
    assert.deepEqual(out.items.map((i) => `${i.bucket}:${i.seq}`).sort(), ["needsResponse:910", "rejected:900", "rejected:902"]);
    assert.deepEqual(out.skipped.map((i) => `${i.bucket}:${i.seq}:${i.reason}`).sort(), ["needsResponse:911:other", "rejected:901:other"]);
  } finally {
    await s.close();
  }
});

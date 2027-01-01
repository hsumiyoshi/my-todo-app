/**
 * #1916: 差し戻しの欄に居るタスクへ、人間が「AI に送る」で書いても、送り先の AI に届かなかった。
 * 1つのタスクは1つの欄にだけ出るので、送った文を届ける欄(返信待ち)に入らず、先に入った欄の項目にも文が無かった。
 * 名指しが外れた物・前提待ちの物では、見張りも起きなかった。題名と文は作り物
 */
import "./setup";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { setPrerequisites } from "../lib/deps";
import { addComment, claimTask, completeTask, createTask, getTask, reviewTask, updateTask, type Task } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";
import { writeHumanComment } from "../lib/reach";
import { pendingSends } from "../lib/sent";
import { POST as mcpRoute } from "../app/api/mcp/route";

const BIZ = "claude-code:haruki";
const PRIV = "claude-code:private";
type Item = { id: string; detail?: Record<string, unknown> };
type Sent = { id?: string; task?: { id: string } } & Record<string, unknown>;

beforeEach(() => {
  for (const t of ["urgent_alerts", "questions", "activity_log", "ai_reads", "task_deps", "tasks"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
});

/** 同じミリ秒に並ぶと前後が決まらないので、少し待つ */
const tick = () => {
  const end = Date.now() + 3;
  while (Date.now() < end);
};
const find = (ai: string, id: string) => {
  for (const [bucket, list] of Object.entries(sessionView(`ai:${ai}`).buckets as unknown as Record<string, Item[]>)) {
    const hit = list.find((v) => v.id === id);
    if (hit) return { bucket, d: hit.detail ?? {} };
  }
  return null;
};
/** 欄・文・全部の文・件数・印 */
const seen = (ai: string, id: string) => {
  const r = find(ai, id);
  return r && [r.bucket, r.d.humanComment, r.d.humanComments, r.d.humanCommentCount, r.d.sentToYou];
};
const mk = (extra: Record<string, unknown> = {}): Task => createTask({ title: "棚を直す", status: "todo", assigneeType: "ai", ...extra }, "human");
const send = (id: string, text: string, to: string) => {
  tick();
  assert.ok(writeHumanComment(getTask(id)!, text, to));
  tick();
};
const say = (id: string, text: string, by: string) => {
  tick();
  addComment(id, text, by as "human");
  tick();
};
/** 名指しの無い委任を、PRIV が報告し、人間が差し戻した形 */
const rejected = (extra: Record<string, unknown> = {}): Task => {
  const t = mk(extra);
  claimTask(t.id, `ai:${PRIV}`);
  completeTask(t.id, "何の話か: 練習です。あなたの分は、ありません", `ai:${PRIV}`);
  tick();
  reviewTask(t.id, "reject", "寸法が違う", "human");
  tick();
  return t;
};
const block = (t: Task) => {
  const pre = createTask({ title: "板を買う", status: "todo", assigneeType: "human" }, "human");
  setPrerequisites(t.id, [pre.id], "human");
  return pre.seq!;
};
const mcp = async (name: string, ai = PRIV) => {
  process.env.API_TOKEN = "sk-1916";
  try {
    const res = await mcpRoute(
      new NextRequest("http://localhost/api/mcp", {
        method: "POST",
        headers: { authorization: "Bearer sk-1916", "x-actor-id": ai, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: name === "start_session" ? { peek: true } : {} } }),
      })
    );
    const raw = await res.text();
    const line = raw.split("\n").find((l) => l.startsWith("data:"));
    return JSON.parse((JSON.parse(line ? line.slice(5) : raw) as { result: { content: { text: string }[] } }).result.content[0].text) as Record<string, Sent[]>;
  } finally {
    delete process.env.API_TOKEN;
  }
};

test("差し戻しの欄: 名指しが外れた物へ送った文と時刻が、送り先の AI の項目に出る", () => {
  const t = rejected();
  assert.equal(getTask(t.id)!.assigneeId, null);
  assert.deepEqual(seen(PRIV, t.id), ["rejected", undefined, undefined, undefined, undefined], "送る前は、何も付かない");
  send(t.id, "数字を見て", PRIV);
  assert.deepEqual(seen(PRIV, t.id), ["rejected", "数字を見て", undefined, 1, true]);
  assert.equal(find(PRIV, t.id)!.d.humanCommentAt, pendingSends(t.id)[0].at);
  assert.equal(find(PRIV, t.id)!.d.reason, "寸法が違う", "差し戻しの理由は残る");
});

test("送り先でない AI の項目には、文も印も出ない。送り先が返すと消える", () => {
  const t = rejected();
  send(t.id, "数字を見て", PRIV);
  assert.deepEqual(seen(BIZ, t.id), ["rejected", undefined, undefined, undefined, undefined]);
  say(t.id, "横から失礼します", `ai:${BIZ}`);
  assert.equal(seen(PRIV, t.id)![1], "数字を見て", "ほかの AI が書いても、送り先の返事待ちは残る");
  say(t.id, "見ました。3本です", `ai:${PRIV}`);
  assert.deepEqual(seen(PRIV, t.id), ["rejected", undefined, undefined, undefined, undefined]);
  assert.deepEqual(pendingSends(t.id), []);
});

test("続けて送った文は、全部を古い順に出す。最後の1件と時刻は、新しい方", () => {
  const t = rejected();
  send(t.id, "数字を見て", PRIV);
  send(t.id, "色も見て", PRIV);
  assert.deepEqual(seen(PRIV, t.id), ["rejected", "色も見て", ["数字を見て", "色も見て"], 2, true]);
  const [p] = pendingSends(t.id);
  assert.deepEqual([p.ats.length, p.ats[1], p.ats[0] < p.ats[1]], [2, p.at, true]);
  assert.equal(find(PRIV, t.id)!.d.humanCommentAt, p.at);
});

test("担当の AI に届く文と混ざる時は、時刻の順に並べる", () => {
  const t = rejected();
  send(t.id, "数字を見て", PRIV);
  say(t.id, "みんなへ。急ぎません", "human");
  assert.deepEqual(seen(PRIV, t.id), ["rejected", "みんなへ。急ぎません", ["数字を見て", "みんなへ。急ぎません"], 2, true]);
  assert.deepEqual(seen(BIZ, t.id), ["rejected", "みんなへ。急ぎません", undefined, 1, undefined]);
});

test("送った文を添えても、差し戻しの欄のほかの補足(質問への回答)は残る", () => {
  const t = rejected();
  const q = askQuestion(t.id, "どれにしますか", ["上", "下"], `ai:${PRIV}`);
  tick();
  answerQuestion(q.id, "上", "human");
  send(t.id, "数字を見て", PRIV);
  assert.deepEqual(seen(PRIV, t.id), ["rejected", "数字を見て", undefined, 1, true]);
  assert.match(String(find(PRIV, t.id)!.d.answer), /^💬 回答: 上/);
});

test("人間の担当の差し戻し: もとから届く文を、2つに数えない", () => {
  const t = mk({ assigneeType: "human" });
  completeTask(t.id, "何の話か: 練習です。あなたの分は、ありません", `ai:${PRIV}`);
  tick();
  reviewTask(t.id, "reject", "寸法が違う", "human");
  send(t.id, "数字を見て", PRIV);
  assert.deepEqual(seen(PRIV, t.id), ["rejected", "数字を見て", undefined, 1, true]);
});

test("名指しのある差し戻し: 担当あての文は今までどおり。印は付かない", () => {
  const t = rejected();
  updateTask(t.id, { assigneeId: PRIV }, "human");
  send(t.id, "数字を見て", PRIV);
  assert.deepEqual(pendingSends(t.id), []);
  assert.deepEqual(seen(PRIV, t.id), ["rejected", "数字を見て", undefined, 1, undefined]);
});

test("作業中の欄: 名指しの無い委任を自分が作業中でも、送った文が届く。着手の前に送られた文も、返すまで残る", () => {
  const t = mk();
  send(t.id, "先に寸法を", PRIV);
  assert.equal(find(PRIV, t.id)!.bucket, "needsResponse");
  assert.equal(find(PRIV, t.id)!.d.sentToYou, true);
  updateTask(t.id, { status: "doing" }, `ai:${PRIV}`);
  assert.deepEqual(seen(PRIV, t.id), ["inProgress", "先に寸法を", undefined, 1, true]);
  send(t.id, "急いで", PRIV);
  assert.deepEqual(seen(PRIV, t.id), ["inProgress", "急いで", ["先に寸法を", "急いで"], 2, true]);
  say(t.id, "分かりました", `ai:${PRIV}`);
  assert.deepEqual(seen(PRIV, t.id), ["inProgress", undefined, undefined, undefined, undefined]);
});

test("作業中の欄: 着手より前の、送り先の無い文は、数に足さない", () => {
  const t = mk({ assigneeType: "human", steps: ["棚を外す"] });
  say(t.id, "古い覚え", "human");
  updateTask(t.id, { status: "doing" }, "human");
  claimTask(t.id, `ai:${PRIV}`);
  send(t.id, "急いで", PRIV);
  assert.deepEqual(seen(PRIV, t.id), ["inProgress", "急いで", undefined, 1, true]);
});

test("作業用の子が作業中の物: 受付あてに送った文が、子の項目にも出る。どちらかが返すと消える", () => {
  const t = mk();
  const child = `${PRIV}-work`;
  updateTask(t.id, { status: "doing" }, `ai:${child}`);
  send(t.id, "急いで", PRIV);
  assert.deepEqual(seen(child, t.id), ["inProgress", "急いで", undefined, 1, true]);
  assert.equal(find(PRIV, t.id)!.bucket, "needsResponse");
  say(t.id, "分かりました", `ai:${child}`);
  assert.equal(seen(child, t.id)![1], undefined);
  assert.equal(find(PRIV, t.id), null);
});

test("回答の欄: 回答の後に送った文が、時刻と印つきで出る。ほかの AI あての文は、humanComment に入らない", () => {
  const t = mk();
  const q = askQuestion(t.id, "どれにしますか", ["上", "下"], `ai:${PRIV}`);
  tick();
  answerQuestion(q.id, "上", "human");
  assert.deepEqual(seen(PRIV, t.id), ["answered", undefined, undefined, undefined, undefined]);
  send(t.id, "やはり下も", PRIV);
  send(t.id, "店の番号は?", BIZ);
  assert.deepEqual(seen(PRIV, t.id), ["answered", "やはり下も", undefined, 1, true]);
  assert.equal(find(PRIV, t.id)!.d.humanCommentAt, pendingSends(t.id).find((p) => p.to === PRIV)!.at);
  assert.match(String(find(PRIV, t.id)!.d.answer), /^💬 回答: 上/, "回答も残る");
});

test("MCP の start_session: 前提待ちの差し戻しでも、文・時刻・件数・印が返る。ほかの AI には返らない", async () => {
  const t = rejected();
  const seq = block(t);
  send(t.id, "数字を見て", PRIV);
  const at = pendingSends(t.id)[0].at;
  const mine = (await mcp("start_session")).rejected.find((v) => v.task!.id === t.id)!;
  assert.deepEqual([mine.humanComment, mine.humanCommentAt, mine.humanCommentCount, mine.sentToYou, mine.blockedBy], ["数字を見て", at, 1, true, [seq]]);
  const other = (await mcp("start_session", BIZ)).rejected.find((v) => v.task!.id === t.id)!;
  assert.deepEqual([other.humanComment, other.humanCommentAt, other.sentToYou], [undefined, undefined, undefined]);
});

test("MCP の start_session: 作業中・回答・返信待ちの欄でも返る", async () => {
  const doing = mk();
  updateTask(doing.id, { status: "doing" }, `ai:${PRIV}`);
  const asked = mk();
  const q = askQuestion(asked.id, "どれにしますか", ["上", "下"], `ai:${PRIV}`);
  tick();
  answerQuestion(q.id, "上", "human");
  const plain = mk();
  for (const t of [doing, asked, plain]) {
    send(t.id, "1つ目", PRIV);
    send(t.id, "2つ目", PRIV);
  }
  const v = await mcp("start_session");
  const pick = (x: Sent) => [x.humanComment, x.humanComments, x.humanCommentCount, !!x.humanCommentAt, x.sentToYou];
  const want = ["2つ目", ["1つ目", "2つ目"], 2, true, true];
  assert.deepEqual(pick(v.inProgress.find((x) => x.id === doing.id)!), want);
  assert.deepEqual(pick(v.answered.find((x) => x.task!.id === asked.id)!), want);
  const n = v.needsResponse.find((x) => x.task!.id === plain.id)!;
  assert.deepEqual([n.comment, n.comments, n.commentCount, n.sentToYou], ["2つ目", ["1つ目", "2つ目"], 2, true]);
});

test("MCP の next_ai_tasks: 前提待ちで着手しない物にも、返事を待つ文を添える。文が無ければ、今までどおり", async () => {
  const quiet = rejected({ title: "机を直す" });
  const one = rejected();
  const plain = mk({ title: "窓を直す" });
  for (const t of [quiet, one, plain]) block(t);
  send(one.id, "数字を見て", PRIV);
  send(plain.id, "色を見て", PRIV);
  const list = (await mcp("next_ai_tasks")).blocked;
  const of = (t: Task) => list.find((b) => b.task!.id === t.id)!;
  assert.deepEqual(of(one).humanComments, ["数字を見て"]);
  assert.match(String(of(one).nextStep), /終わるまで着手しないでください。人間の文\(humanComments\)には、今 add_comment で返してください$/);
  assert.deepEqual(of(plain).humanComments, ["色を見て"]);
  assert.equal(of(quiet).humanComments, undefined);
  assert.match(String(of(quiet).nextStep), /終わるまで着手しないでください$/);
  send(one.id, "色も見て", PRIV);
  assert.deepEqual((await mcp("next_ai_tasks")).blocked.find((b) => b.task!.id === one.id)!.humanComments, ["数字を見て", "色も見て"]);
});

// ---- 見張り ----

/** start_session の結果だけを返す偽のサーバーで、scripts/queue-check.mjs を1回動かす */
async function check(view: Record<string, unknown>): Promise<{ code: number; items: string[]; skipped: string[] }> {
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
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const names = (l: { bucket: string; seq: number }[]) => l.map((i) => `${i.bucket}:${i.seq}`);
  try {
    return await new Promise((resolve) =>
      execFile(
        "node",
        [path.resolve(__dirname, "../scripts/queue-check.mjs")],
        { env: { NODE_ENV: "test", PATH: process.env.PATH, TODO_URL: url, TODO_API_TOKEN: "t", TODO_ACTOR: PRIV, TODO_HANDOFF: "0" } },
        (err: { code?: unknown } | null, stdout: string) => {
          const out = JSON.parse(stdout);
          resolve({ code: err ? Number(err.code) : 0, items: names(out.items), skipped: names(out.skipped) });
        }
      )
    );
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

test("見張り: 前提待ちの差し戻しに文を送ると起きる(本物の start_session の返り値で)", async () => {
  const t = rejected();
  block(t);
  const before = await check(await mcp("start_session"));
  assert.deepEqual([before.code, before.items], [0, []]);
  send(t.id, "数字を見て", PRIV);
  const after = await check(await mcp("start_session"));
  assert.deepEqual([after.code, after.items], [10, [`rejected:${t.seq}`]]);
});

test("見張り: 持ち場の違うプロジェクトの物でも、自分あての文があれば数える。無ければ、今までどおり外す", async () => {
  const at = "2026-11-05T14:00:00.000Z";
  const far = (seq: number, extra: Record<string, unknown> = {}) => ({ task: { seq, title: `t${seq}`, project: "よその持ち場", assigneeType: "ai", assigneeId: null }, ...extra });
  const r = await check({
    inProgress: [],
    rejected: [far(1), far(2, { humanCommentAt: at, sentToYou: true })],
    answered: [far(3), far(4, { humanCommentAt: at, sentToYou: true })],
    needsResponse: [far(5, { commentAt: at }), far(6, { commentAt: at, sentToYou: true })],
    delegatedTodo: [],
  });
  assert.deepEqual(r.items, ["rejected:2", "answered:4", "needsResponse:6"]);
  assert.deepEqual(r.skipped, ["rejected:1", "answered:3", "needsResponse:5"]);
});

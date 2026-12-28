/** 答えた質問の全文(#1785)。答えのコメントには頭の200字だけが残る。そこから全文を引く。文は作り物 */
import "./setup";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { createTask, getTaskActivity } from "../lib/tasks";
import { answerQuestion, askedInFull, askQuestion } from "../lib/questions";
import { askedOf, QUOTE_MAX, quoteQuestion, withoutQuote, type AskedFull } from "../lib/questionQuote";
import { GET } from "../app/api/tasks/[id]/route";

const DEV = "ai:claude-code:app-dev";
const LONG = `棚の置き場所の件です。${"壁の長さを測りました。".repeat(30)}どちらに置きますか`;
beforeEach(() => {
  for (const t of ["questions", "activity_log", "tasks"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
});
const mk = () => createTask({ title: "棚を置く", status: "todo", assigneeType: "ai", assigneeId: "claude-code:app-dev" }, "human");
const lastComment = (id: string) => {
  const a = getTaskActivity(id).find((x) => x.action === "comment")!;
  return { text: String(JSON.parse(a.detail!).text), at: a.createdAt };
};
const full = (extra: Partial<AskedFull>): AskedFull => ({ id: 1, text: LONG, options: [], answer: "窓側", answeredAt: "2026-12-20T03:00:00.000Z", ...extra });

test("添える頭は200字まで。200字ちょうどは切らない", () => {
  assert.equal(quoteQuestion("あ".repeat(QUOTE_MAX)), "あ".repeat(QUOTE_MAX));
  assert.equal(quoteQuestion("あ".repeat(QUOTE_MAX + 1)), `${"あ".repeat(QUOTE_MAX)}…`);
});

test("長い質問に答えると、コメントから全文と選べた物を引ける", () => {
  const t = mk();
  const q = askQuestion(t.id, LONG, ["窓側", "入口側"], DEV);
  assert.deepEqual(askedInFull(t.id), [], "答えるまでは、上の札に全文があるので渡さない");
  answerQuestion(q.id, "入口側", "human");
  const c = lastComment(t.id);
  assert.ok(!c.text.includes("どちらに置きますか"), "コメントには頭だけが残る");
  const hit = askedOf(c, askedInFull(t.id));
  assert.deepEqual([hit?.text, hit?.options, hit?.answer], [LONG, ["窓側", "入口側"], "入口側"]);
});

test("短い質問は、コメントに全文があるので引かない", () => {
  const t = mk();
  answerQuestion(askQuestion(t.id, "どちらに置きますか", ["窓側", "入口側"], DEV).id, "窓側", "human");
  assert.deepEqual(askedInFull(t.id), []);
  assert.equal(askedOf(lastComment(t.id), [full({ text: "どちらに置きますか" })]), null);
});

test("同じ書き出しの質問が2つある時は、答えた時刻がコメントに近い方を出す", () => {
  const a = full({ id: 1, text: `${LONG}(1回目)`, answeredAt: "2026-12-20T03:00:00.000Z" });
  const b = full({ id: 2, text: `${LONG}(2回目)`, answeredAt: "2026-12-21T03:00:00.000Z" });
  const text = `💬 回答: 窓側\n(質問: ${quoteQuestion(LONG)})`;
  assert.equal(askedOf({ text, at: "2026-12-20T03:00:01.000Z" }, [b, a])?.id, 1);
  assert.equal(askedOf({ text, at: "2026-12-21T03:00:01.000Z" }, [a, b])?.id, 2);
});

test("人間が答えの文を写して書いたコメントからも引ける。関係の無いコメントからは引かない", () => {
  assert.equal(askedOf({ text: `(質問: ${quoteQuestion(LONG)})\n\n途中で切れている`, at: "2026-12-20T04:00:00.000Z" }, [full({})])?.id, 1);
  assert.equal(askedOf({ text: LONG, at: "2026-12-20T04:00:00.000Z" }, [full({})]), null);
});

test("全文を出している間は、切れた質問だけを外し、答えと、書き足した言葉は残す", () => {
  const cut = `(質問: ${quoteQuestion(LONG)})`;
  assert.equal(withoutQuote(`💬 回答: 窓側\n${cut}`, { text: LONG }), "💬 回答: 窓側");
  assert.equal(withoutQuote(`💬 回答(秘書): 窓側\n訳: 前と同じ\n${cut}\n(人間の答えではありません)`, { text: LONG }), "💬 回答(秘書): 窓側\n訳: 前と同じ\n\n(人間の答えではありません)");
  assert.equal(withoutQuote(`${cut}\n\n途中で切れている`, { text: LONG }), "途中で切れている");
});

test("タスクの口が、答えた質問の全文を返す", async () => {
  const t = mk();
  answerQuestion(askQuestion(t.id, LONG, [], DEV).id, "窓側", "human");
  const res = await GET(new NextRequest("http://x/api/tasks/x", { headers: { authorization: `Bearer ${process.env.API_TOKEN}`, "x-actor-id": "claude-code:app-dev" } }), { params: Promise.resolve({ id: t.id }) });
  assert.deepEqual(((await res.json()) as { asked: AskedFull[] }).asked.map((q) => q.text), [LONG]);
});

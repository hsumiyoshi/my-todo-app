/**
 * #440: AI画面の質問の「ほかの答えを書く」にも写真を添える。写真は質問の付いたタスクに足し、AIには答えの文の末尾で知らせる
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { createTask, getTask, updateTask } from "../lib/tasks";
import { addAttachments, listAttachments } from "../lib/attachments";
import { askQuestion, questionsForTask, questionTaskId } from "../lib/questions";
import { buildBriefing } from "../lib/briefing";
import { POST as answerRoute } from "../app/api/questions/[id]/answer/route";
import { getDb } from "../lib/db";
import { attachments } from "../lib/schema";
import { asc, eq } from "drizzle-orm";
// 誰が添えたか。一覧(listAttachments)では読まないので、表から直に引く(#457)
const authors = (taskId: string) =>
  getDb()
    .select({ position: attachments.position, createdBy: attachments.createdBy })
    .from(attachments)
    .where(eq(attachments.taskId, taskId))
    .orderBy(asc(attachments.position))
    .all()
    .map((a) => [a.position, a.createdBy]);


process.env.API_TOKEN = "photo440-test-token";
const AI = "claude-code:app-dev";
const jpeg = (n = 1) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16 + n, n)]);

/** 画面と同じ形の multipart を作る(答え・写真・大きさ) */
function photoForm(answer: string, images: Buffer[]): FormData {
  const form = new FormData();
  form.append("answer", answer);
  images.forEach((img, i) => {
    form.append("images", new Blob([new Uint8Array(img)], { type: "image/jpeg" }), `photo-${i + 1}.jpg`);
    form.append("sizes", "1280x960");
  });
  return form;
}
const ai = { authorization: "Bearer photo440-test-token", "x-actor-id": AI };
const post = (id: number, body: FormData | string, headers: Record<string, string> = {}) =>
  answerRoute(new NextRequest(`http://localhost/api/questions/${id}/answer`, { method: "POST", body, headers }), {
    params: Promise.resolve({ id: String(id) }),
  });
/** AIが作業中に質問を出したタスク */
const asked = (title: string) => {
  const t = createTask({ title, status: "todo", assigneeType: "ai", assigneeId: AI }, "human");
  updateTask(t.id, { status: "doing" }, `ai:${AI}`);
  const q = askQuestion(t.id, "どちらの色にしますか", ["青", "赤"], `ai:${AI}`);
  return { t, q };
};

test("ほかの答え: 写真を添えると、質問のタスクに続きの番号で足し、答えの文の末尾で AI に知らせる", async () => {
  const { t, q } = asked("写真つきで答える");
  addAttachments(t.id, [{ data: jpeg(9) }], "human");
  assert.equal(questionTaskId(q.id), t.id);
  const res = await post(q.id, photoForm("  この画面の色にしたい  ", [jpeg(1), jpeg(2)]));
  assert.equal(res.status, 200);
  const body = (await res.json()) as { photos: number; question: { answer: string } };
  assert.equal(body.photos, 2);
  assert.equal(body.question.answer, "この画面の色にしたい\n\n📎 写真 2枚を添えました(get_attachments で from=2 から読む)");
  assert.deepEqual(authors(t.id), [
    [1, "human"],
    [2, "human"],
    [3, "human"],
  ]);
  assert.equal(getTask(t.id)?.status, "todo", "答えたので判断待ちから戻る");
  const brief = buildBriefing(t.id)?.markdown ?? "";
  assert.ok(brief.includes("📎 写真 2枚を添えました(get_attachments で from=2 から読む)"), brief);
  assert.match(brief, /## 写真\(3枚。get_attachments で読む\)\n人間が頼む欄・返信・続けて依頼・質問の答えに添えた写真/);
});

test("ほかの答え: 文が空でも、写真だけで答えられる", async () => {
  const { q } = asked("写真だけで答える");
  const res = await post(q.id, photoForm("", [jpeg(3)]));
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as { question: { answer: string } }).question.answer, "📎 写真 1枚を添えました(get_attachments で from=1 から読む)");
});

test("ほかの答え: AIの写真・無い質問・答え済みの質問は断り、写真を残さない", async () => {
  const { t, q } = asked("断る答え");
  const byAi = await post(q.id, photoForm("x", [jpeg(1)]), ai);
  assert.equal(byAi.status, 403);
  const missing = await post(999_999, photoForm("x", [jpeg(1)]));
  assert.equal(missing.status, 404);
  const bad = await post(q.id, photoForm("x", [Buffer.from("plain text")]));
  assert.equal(bad.status, 400);
  assert.equal(listAttachments(t.id).length, 0);
  // 写真を足した後に回答が断られた時(別の場所で回答済み)も、写真を残さない
  assert.equal((await post(q.id, JSON.stringify({ answer: "青" }), { "content-type": "application/json" })).status, 200);
  const again = await post(q.id, photoForm("やっぱり赤", [jpeg(1)]));
  assert.equal(again.status, 400);
  assert.equal(listAttachments(t.id).length, 0);
  assert.equal(questionsForTask(t.id)[0].answer, "青");
});

test("ほかの答え: 写真の無い答えは今までどおり JSON で受け、空の答えは断る", async () => {
  const { t, q } = asked("写真なしで答える");
  const empty = await post(q.id, JSON.stringify({ answer: "" }), { "content-type": "application/json" });
  assert.equal(empty.status, 400);
  const res = await post(q.id, JSON.stringify({ answer: "赤" }), { "content-type": "application/json" });
  assert.equal(res.status, 200);
  assert.equal(questionsForTask(t.id)[0].answer, "赤");
  assert.equal(listAttachments(t.id).length, 0);
});

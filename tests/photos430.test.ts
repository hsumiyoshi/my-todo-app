/**
 * #430: AI画面の「続けて依頼する」にも写真を添える。写真はやり直すタスクに足し、AIには続けて頼む文の末尾で知らせる
 */
import "./setup";
import { reportWithOpenNext } from "./reports";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { activityLog, attachments, tasks as tasksT } from "../lib/schema";
import { completeTask, createTask, getTask, rejectTarget, updateTask } from "../lib/tasks";
import { addAttachments, listAttachments } from "../lib/attachments";
import { buildBriefing } from "../lib/briefing";
import { POST as reviewRoute } from "../app/api/review/[id]/route";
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


process.env.API_TOKEN = "photo430-test-token";
const AI = "claude-code:app-dev";
const jpeg = (n = 1) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16 + n, n)]);

/** 画面と同じ形の multipart を作る(判断・文・写真・大きさ) */
function photoForm(fields: Record<string, string>, images: Buffer[]): FormData {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  images.forEach((img, i) => {
    form.append("images", new Blob([new Uint8Array(img)], { type: "image/jpeg" }), `photo-${i + 1}.jpg`);
    form.append("sizes", "1280x960");
  });
  return form;
}
const ai = { authorization: "Bearer photo430-test-token", "x-actor-id": AI };
const review = (id: string, form: FormData, headers: Record<string, string> = {}) =>
  reviewRoute(new NextRequest(`http://localhost/api/review/${id}`, { method: "POST", body: form, headers }), { params: Promise.resolve({ id }) });
/** 直近の「続けて依頼する」で頼んだ文 */
const latestRejection = (taskId: string) =>
  getDb()
    .select()
    .from(activityLog)
    .all()
    .filter((a) => a.taskId === taskId && a.action === "review")
    .map((a) => JSON.parse(a.detail ?? "{}") as { result?: string; reason?: string | null })
    .filter((d) => d.result === "reject")
    .at(-1)?.reason;
/** AIが報告まで済ませた、人間が選ぶ前のタスク */
const reported = (title: string, extra: Record<string, unknown> = {}) => {
  const t = createTask({ title, status: "todo", assigneeType: "ai", assigneeId: AI, ...extra }, "human");
  updateTask(t.id, { status: "doing" }, `ai:${AI}`);
  completeTask(t.id, "直しました", `ai:${AI}`);
  return t;
};

test("続けて依頼する: 写真を添えると、写真の続きの番号で足し、続けて頼む文の末尾で AI に知らせる", async () => {
  const t = reported("写真つきで続けて頼む");
  addAttachments(t.id, [{ data: jpeg(9) }], "human");
  const res = await review(t.id, photoForm({ action: "reject", reason: "  まだ下がずれている  " }, [jpeg(1), jpeg(2)]));
  assert.equal(res.status, 200);
  const body = (await res.json()) as { task: { status: string }; photos: number };
  assert.equal(body.photos, 2);
  assert.equal(body.task.status, "todo");
  assert.deepEqual(authors(t.id), [
    [1, "human"],
    [2, "human"],
    [3, "human"],
  ]);
  assert.equal(latestRejection(t.id), "まだ下がずれている\n\n📎 写真 2枚を添えました(get_attachments で from=2 から読む)");
  // AIの指示書は、続けて頼んだ文と写真の欄の両方で写真を知らせる
  const brief = buildBriefing(t.id)?.markdown ?? "";
  assert.ok(brief.includes("📎 写真 2枚を添えました(get_attachments で from=2 から読む)"), brief);
  assert.match(brief, /## 写真\(3枚。get_attachments で読む\)\n人間が頼む欄・返信・続けて依頼・質問の答えに添えた写真/);
});

test("続けて依頼する: 文が空でも、写真だけで続けて頼める", async () => {
  const t = reported("写真だけで続けて頼む");
  const res = await review(t.id, photoForm({ action: "reject", reason: "" }, [jpeg(3)]));
  assert.equal(res.status, 200);
  assert.equal(latestRejection(t.id), "📎 写真 1枚を添えました(get_attachments で from=1 から読む)");
});

test("続けて依頼する: 日課はこの回でやり直すので、写真もこの回に付ける(#459)", async () => {
  const t = reported("写真つきの日課(この回)", { recur: "day" });
  assert.equal(rejectTarget(t.id), t.id);
  const res = await review(t.id, photoForm({ action: "reject", reason: "この形で" }, [jpeg(4)]));
  assert.equal(res.status, 200);
  assert.deepEqual(listAttachments(t.id).map((a) => a.position), [1]);
});

test("続けて依頼する: 次の回が開いている日課は次の回でやり直すので、写真も次の回に付ける", async () => {
  const t = createTask({ title: "写真つきの日課", status: "todo", assigneeType: "ai", assigneeId: AI, recur: "day" }, "human");
  updateTask(t.id, { status: "doing" }, `ai:${AI}`);
  reportWithOpenNext(t.id, `ai:${AI}`, "やった");
  const next = getDb().select().from(tasksT).where(eq(tasksT.recurFrom, t.id)).get();
  assert.ok(next, "次の回が開いている");
  assert.equal(rejectTarget(t.id), next!.id);
  const res = await review(t.id, photoForm({ action: "reject", reason: "この形で" }, [jpeg(4)]));
  assert.equal(res.status, 200);
  assert.equal(listAttachments(t.id).length, 0);
  assert.deepEqual(listAttachments(next!.id).map((a) => a.position), [1]);
  assert.ok((buildBriefing(next!.id)?.markdown ?? "").includes("📎 写真 1枚を添えました(get_attachments で from=1 から読む)"));
});

test("続けて依頼する: AIの写真・続けて依頼する以外の写真・選べない報告は断り、写真を残さない", async () => {
  const t = reported("断る続けて依頼");
  const byAi = await review(t.id, photoForm({ action: "reject", reason: "x" }, [jpeg(1)]), ai);
  assert.equal(byAi.status, 403);
  const approve = await review(t.id, photoForm({ action: "approve", reason: "" }, [jpeg(1)]));
  assert.equal(approve.status, 400);
  const bad = await review(t.id, photoForm({ action: "reject", reason: "x" }, [Buffer.from("plain text")]));
  assert.equal(bad.status, 400);
  const missing = await review("nope", photoForm({ action: "reject", reason: "x" }, [jpeg(1)]));
  assert.equal(missing.status, 404);
  // 写真を足した後に判断が断られた時(作業中で、選ぶ報告が無い)も、写真を残さない
  const open = createTask({ title: "まだ報告の無いタスク", status: "todo", assigneeType: "ai", assigneeId: AI }, "human");
  const notDone = await review(open.id, photoForm({ action: "reject", reason: "x" }, [jpeg(1)]));
  assert.equal(notDone.status, 400);
  assert.equal(listAttachments(open.id).length, 0);
  assert.equal(listAttachments(t.id).length, 0);
  assert.equal(getTask(t.id)?.status, "doing", "報告待ちのまま(#459)");
});

test("続けて依頼する: 写真の無い判断は今までどおり JSON で受ける", async () => {
  const t = reported("写真なしで続けて頼む");
  const req = new NextRequest(`http://localhost/api/review/${t.id}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "reject", reason: "もう少し" }),
  });
  const res = await reviewRoute(req, { params: Promise.resolve({ id: t.id }) });
  assert.equal(res.status, 200);
  assert.equal(latestRejection(t.id), "もう少し");
  assert.equal(listAttachments(t.id).length, 0);
});

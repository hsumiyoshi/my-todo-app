/**
 * #427: AI画面の頼む欄・返信に写真を添える。写真はタスクの写真として足し、AIには依頼・返信の末尾で知らせる
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { activityLog, attachments, tasks as tasksT } from "../lib/schema";
import { createTask, getTask } from "../lib/tasks";
import { addAttachments, attachmentNote, CAPTURE_RULES, createCapture, listAttachments, nextPosition } from "../lib/attachments";
import { buildBriefing } from "../lib/briefing";
import { POST as createRoute } from "../app/api/tasks/route";
import { POST as commentRoute } from "../app/api/tasks/[id]/comments/route";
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

process.env.API_TOKEN = "photo-test-token";
const jpeg = (n = 1) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16 + n, n)]);

/** 画面と同じ形の multipart を作る(写真・大きさ・本文の欄) */
function photoForm(fields: Record<string, string>, images: Buffer[]): FormData {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  images.forEach((img, i) => {
    form.append("images", new Blob([new Uint8Array(img)], { type: "image/jpeg" }), `photo-${i + 1}.jpg`);
    form.append("sizes", "1280x960");
  });
  return form;
}
const ai = { authorization: "Bearer photo-test-token", "x-actor-id": "claude-code:app-dev" };
const post = (url: string, form: FormData, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost${url}`, { method: "POST", body: form, headers });
const comments = (taskId: string) =>
  getDb()
    .select()
    .from(activityLog)
    .all()
    .filter((a) => a.taskId === taskId && a.action === "comment")
    .map((a) => (JSON.parse(a.detail ?? "{}") as { text?: string }).text ?? "");

test("頼む欄: 写真を添えて頼むと、依頼に写真が付き、説明の末尾で AI に知らせる", async () => {
  const task = { title: "この画面のずれを直して", description: "スクショの下の方", status: "todo", assigneeType: "ai", assigneeId: "claude-code:app-dev", clientId: "c-427-photo-ask" };
  const res = await createRoute(post("/api/tasks", photoForm({ task: JSON.stringify(task) }, [jpeg(1), jpeg(2)])));
  assert.equal(res.status, 201);
  const made = ((await res.json()) as { task: { id: string; description: string } }).task;
  assert.deepEqual(listAttachments(made.id).map((a) => [a.position, a.mime, a.width]), [
    [1, "image/jpeg", 1280],
    [2, "image/jpeg", 1280],
  ]);
  assert.deepEqual(authors(made.id), [
    [1, "human"],
    [2, "human"],
  ]);
  assert.equal(made.description, "スクショの下の方\n\n📎 写真 2枚を添えました(get_attachments で from=1 から読む)");
  // 応答が切れて押し直しても、依頼も写真も増やさない
  const again = await createRoute(post("/api/tasks", photoForm({ task: JSON.stringify(task) }, [jpeg(1), jpeg(2)])));
  assert.equal(again.status, 200);
  assert.equal(((await again.json()) as { task: { id: string } }).task.id, made.id);
  assert.equal(listAttachments(made.id).length, 2);
  // 指示書は、起票の決まりでなく「依頼の資料」として読ませる
  const brief = buildBriefing(made.id)?.markdown ?? "";
  assert.match(brief, /## 写真\(2枚。get_attachments で読む\)\n人間が頼む欄・返信・続けて依頼・質問の答えに添えた写真/);
  assert.ok(!brief.includes(CAPTURE_RULES), "取り込みの起票の決まりを出さない");
});

test("頼む欄: 写真の無い頼み方は今までどおり JSON で受ける", async () => {
  const req = new NextRequest("http://localhost/api/tasks", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "写真なしの依頼", status: "todo", assigneeType: "ai", assigneeId: "claude-code:app-dev" }),
  });
  const res = await createRoute(req);
  assert.equal(res.status, 201);
  const made = ((await res.json()) as { task: { id: string; description: string | null } }).task;
  assert.equal(listAttachments(made.id).length, 0);
  assert.equal(made.description, null);
});

test("頼む欄: 画像でない物・AIの写真は断り、依頼を残さない", async () => {
  const before = getDb().select().from(tasksT).all().length;
  const task = JSON.stringify({ title: "壊れた写真の依頼", status: "todo", assigneeType: "ai", assigneeId: "claude-code:app-dev" });
  const bad = await createRoute(post("/api/tasks", photoForm({ task }, [jpeg(1), Buffer.from("<html>not an image</html>")])));
  assert.equal(bad.status, 400);
  assert.match(((await bad.json()) as { error: string }).error, /2枚目は画像ではありません/);
  const byAi = await createRoute(post("/api/tasks", photoForm({ task }, [jpeg(1)]), ai));
  assert.equal(byAi.status, 403);
  assert.equal(getDb().select().from(tasksT).all().length, before);
});

test("返信: 写真を添えると、写真の続きの番号で足し、返信の末尾で AI に知らせる", async () => {
  const t = createTask({ title: "返信に写真", status: "todo", assigneeType: "ai", assigneeId: "claude-code:app-dev" }, "human");
  addAttachments(t.id, [{ data: jpeg(9) }], "human");
  const res = await commentRoute(post(`/api/tasks/${t.id}/comments`, photoForm({ text: "  こっちの方が分かりやすい  " }, [jpeg(1), jpeg(2)])), {
    params: Promise.resolve({ id: t.id }),
  });
  assert.equal(res.status, 201);
  assert.equal(((await res.json()) as { photos: number }).photos, 2);
  assert.deepEqual(listAttachments(t.id).map((a) => a.position), [1, 2, 3]);
  assert.equal(comments(t.id).at(-1), "こっちの方が分かりやすい\n\n📎 写真 2枚を添えました(get_attachments で from=2 から読む)");
  // 本文が空でも、写真だけで返信できる
  const only = await commentRoute(post(`/api/tasks/${t.id}/comments`, photoForm({ text: "" }, [jpeg(3)])), { params: Promise.resolve({ id: t.id }) });
  assert.equal(only.status, 201);
  assert.equal(comments(t.id).at(-1), "📎 写真 1枚を添えました(get_attachments で from=4 から読む)");
});

test("返信: 無いタスク・画像でない物・AIの写真は断り、写真を残さない", async () => {
  const t = createTask({ title: "断る返信", status: "todo" }, "human");
  const missing = await commentRoute(post("/api/tasks/nope/comments", photoForm({ text: "x" }, [jpeg(1)])), { params: Promise.resolve({ id: "nope" }) });
  assert.equal(missing.status, 404);
  const bad = await commentRoute(post(`/api/tasks/${t.id}/comments`, photoForm({ text: "x" }, [Buffer.from("plain text")])), {
    params: Promise.resolve({ id: t.id }),
  });
  assert.equal(bad.status, 400);
  const byAi = await commentRoute(post(`/api/tasks/${t.id}/comments`, photoForm({ text: "x" }, [jpeg(1)]), ai), { params: Promise.resolve({ id: t.id }) });
  assert.equal(byAi.status, 403);
  // 写真を足した後に返信が断られた時(長すぎる本文)も、写真を残さない
  const long = await commentRoute(post(`/api/tasks/${t.id}/comments`, photoForm({ text: "あ".repeat(20_001) }, [jpeg(1)])), {
    params: Promise.resolve({ id: t.id }),
  });
  assert.equal(long.status, 400);
  assert.equal(listAttachments(t.id).length, 0);
  assert.equal(comments(t.id).length, 0);
  assert.equal(getTask(t.id)?.status, "todo");
});

test("知らせの1行と、次の写真の番号", () => {
  assert.equal(attachmentNote(0, 1), "");
  assert.equal(attachmentNote(3, 5), "📎 写真 3枚を添えました(get_attachments で from=5 から読む)");
  const t = createTask({ title: "番号", status: "todo" }, "human");
  assert.equal(nextPosition(t.id), 1);
  addAttachments(t.id, [{ data: jpeg(1) }, { data: jpeg(2) }], "human");
  assert.equal(nextPosition(t.id), 3);
});

test("写真の取り込み(#239)の指示書は、今までどおり起票の決まりを出す", () => {
  const { task } = createCapture({ images: [{ data: jpeg(1) }] }, "human");
  assert.ok((buildBriefing(task.id)?.markdown ?? "").includes(CAPTURE_RULES));
});

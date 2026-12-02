/**
 * #1058: タスクの詳細で、報告待ちのタスクに人間がコメントを打つと、「続けて依頼する」と同じ動きにする。
 * 詳細は continue の印を付けて送る。印の無いコメント(台帳の口から書いた物)は、前のまま返事だけを求める(#714)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { activityLog } from "../lib/schema";
import { completeTask, createTask, getTask, listNeedsResponse, updateTask } from "../lib/tasks";
import { isReportPending } from "../lib/transitions";
import { POST as commentRoute } from "../app/api/tasks/[id]/comments/route";
import { continuesReport, isSentComment } from "../components/continueReport";

const ME = "claude-code:c1058";
const AI = `ai:${ME}`;
process.env.API_TOKEN = "c1058-token";
const aiHeaders = { authorization: "Bearer c1058-token", "x-actor-id": ME };

function reported(title: string, extra: Record<string, unknown> = {}) {
  const t = createTask({ title, status: "todo", assigneeType: "ai", assigneeId: ME, ...extra }, "human");
  updateTask(t.id, { status: "doing" }, AI);
  completeTask(t.id, "何の話か: 調べました。\n\nあなたの分は、ありません", AI);
  return t;
}
const post = (id: string, body: unknown, headers: Record<string, string> = {}) =>
  commentRoute(
    new NextRequest(`http://localhost/api/tasks/${id}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) }
  );
const log = (id: string) =>
  getDb()
    .select()
    .from(activityLog)
    .all()
    .filter((a) => a.taskId === id)
    .map((a) => ({ action: a.action, actor: a.actor, detail: JSON.parse(a.detail ?? "null") as Record<string, unknown> | null }));
const reviews = (id: string) => log(id).filter((a) => a.action === "review");

test("詳細から報告待ちにコメントすると、続けての依頼になる(Todo に戻り、AI に差し戻しとして届く)", async () => {
  const t = reported("C1058 見積もりを作る");
  const res = await post(t.id, { text: "単価を税込みで出し直して", continue: true });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.continued, true);
  const after = getTask(t.id)!;
  assert.equal(after.status, "todo", "AI の Todo に戻る");
  assert.equal(after.assigneeId, ME);
  assert.equal(isReportPending(after), false);
  assert.deepEqual(
    reviews(t.id).map((r) => [r.actor, r.detail?.result, r.detail?.reason]),
    [["human", "reject", "単価を税込みで出し直して"]],
    "報告の「続けて依頼する」と同じ記録"
  );
  const c = log(t.id).filter((a) => a.action === "comment" && a.actor === "human").pop();
  assert.equal(c?.detail?.kind, "reject");
  assert.equal(c?.detail?.text, "🔙 差し戻し: 単価を税込みで出し直して");
  assert.ok(isSentComment(String(c?.detail?.text), "単価を税込みで出し直して"), "応答が切れた後の確かめで、届いたと分かる");
});

test("印が無いコメントは、前のまま返事だけを求める(#714)", async () => {
  const t = reported("C1058 AI の画面からの返信");
  const res = await post(t.id, { text: "この数字の出どころは?" });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).continued, undefined);
  const after = getTask(t.id)!;
  assert.equal(isReportPending(after), true, "報告待ちのまま");
  assert.deepEqual(reviews(t.id), []);
  assert.ok(listNeedsResponse().some((n) => n.task.id === t.id && n.task.reportedBy === AI), "AI には返事を求めるコメントとして届く");
});

test("報告待ちでないタスクに印が付いていたら、ふつうのコメントにする(書いている間に別の所で選ばれた時も、文を消さない)", async () => {
  const t = createTask({ title: "C1058 まだ報告の無い依頼", status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  const res = await post(t.id, { text: "急ぎでお願い", continue: true });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).continued, undefined);
  assert.equal(getTask(t.id)!.status, "todo");
  assert.deepEqual(reviews(t.id), []);
  const c = log(t.id).filter((a) => a.action === "comment").pop();
  assert.equal(c?.detail?.text, "急ぎでお願い");

  const r = reported("C1058 別の所で完了にした報告");
  updateTask(r.id, { status: "done" }, "human");
  const late = await post(r.id, { text: "ありがとう", continue: true });
  assert.equal(late.status, 201);
  assert.equal((await late.json()).continued, undefined);
  assert.equal(getTask(r.id)!.status, "done", "選んだ結果を変えない");
});

test("AI の鍵では、印が付いていても続けての依頼にしない(選ぶのは人間だけ)", async () => {
  const t = reported("C1058 AI のコメント");
  const res = await post(t.id, { text: "補足です", continue: true }, aiHeaders);
  assert.equal(res.status, 201);
  assert.equal((await res.json()).continued, undefined);
  assert.equal(isReportPending(getTask(t.id)!), true);
  assert.deepEqual(reviews(t.id), []);
});

test("日課でも、報告の「続けて依頼する」と同じ動き(この回でやり直す)", async () => {
  const today = new Date().toLocaleDateString("sv-SE");
  const t = reported("C1058 毎日の確かめ", { recur: "day", scheduledDate: today, acceptance: "確かめた" });
  const res = await post(t.id, { text: "明日は2か所も見て", continue: true });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).continued, true);
  const r = reviews(t.id);
  assert.equal(r.length, 1);
  assert.equal(r[0].detail?.result, "reject");
  assert.equal(r[0].detail?.carriedTo, undefined, "次の回が開く前なので、この回でやり直す");
  assert.equal(getTask(t.id)!.status, "todo");
});

test("写真を添えた時も、続けての依頼になり、写真の知らせが依頼の文に付く", async () => {
  const t = reported("C1058 写真つき");
  const form = new FormData();
  form.append("text", "この写真の所を直して");
  form.append("continue", "1");
  form.append("images", new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])], { type: "image/jpeg" }), "p.jpg");
  form.append("sizes", "1280x960");
  const res = await commentRoute(new NextRequest(`http://localhost/api/tasks/${t.id}/comments`, { method: "POST", body: form }), {
    params: Promise.resolve({ id: t.id }),
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.continued, true);
  assert.equal(body.photos, 1);
  const reason = String(reviews(t.id)[0]?.detail?.reason ?? "");
  assert.ok(reason.startsWith("この写真の所を直して"), reason);
  assert.match(reason, /写真 1枚/);
});

test("画面の決まり: 続けての依頼にするのは報告待ちだけ。届いたかの確かめは3つの形を見る", () => {
  assert.equal(continuesReport({ status: "doing", reportedAt: "2026-12-02T00:00:00Z" }), true);
  assert.equal(continuesReport({ status: "doing", reportedAt: null }), false);
  assert.equal(continuesReport({ status: "done", reportedAt: "2026-12-02T00:00:00Z" }), false);
  assert.equal(continuesReport(null), false);
  assert.equal(isSentComment("ありがとう", "ありがとう"), true);
  assert.equal(isSentComment("💬 回答: A\n(続き)", "A"), true);
  assert.equal(isSentComment("🔙 差し戻し: 直して", "直して"), true);
  assert.equal(isSentComment("🔙 差し戻し: 直して", "別の文"), false);
  assert.equal(isSentComment("ありがとうございます", "ありがとう!"), false);
});

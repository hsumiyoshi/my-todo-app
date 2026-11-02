/**
 * 26回目のレビューで直した判定を固定する
 * - 日課の「続けて依頼する」を引き継いだ次の回を、名指しのAIの列に出す。元の回は差し戻しの発言で閉じる
 * - 差し戻し・回答・返信待ちの欄でも、終わっていない前提に blockedBy を添える
 * - 名指しのAIの報告は、誰が起票・完了しても、そのAIの列に出す
 * - 写真の取り込みは、同じ clientId の押し直しを1件にまとめる
 */
import "./setup";
import { reportAndApprove, reportWithOpenNext } from "./reports";
import { test } from "node:test";
import assert from "node:assert/strict";
import { addComment, completeTask, createTask, reviewTask, updateTask } from "../lib/tasks";
import { setPrerequisites } from "../lib/deps";
import { sessionView } from "../lib/aiView";
import { aiFeedColumn } from "../lib/aiFeed";
import { createCapture } from "../lib/attachments";
import { getDb } from "../lib/db";
import { activityLog, tasks } from "../lib/schema";
import { eq } from "drizzle-orm";

const DEV = "claude-code:app-dev";
const BIZ = "claude-code:haruki";
const nextOf = (id: string) => getDb().select().from(tasks).all().find((x) => x.recurFrom === id)!;

test("日課の「続けて依頼する」: この回を名指しのAIの列に戻し、最後の発言は差し戻し(#459)", () => {
  const t = createTask(
    { title: "R26 日課の差し戻し(この回)", status: "todo", assigneeType: "ai", assigneeId: DEV, recur: "day", acceptance: "ログに成功" },
    "human"
  );
  updateTask(t.id, { status: "doing" }, `ai:${DEV}`);
  completeTask(t.id, "確かめた", `ai:${DEV}`);
  reviewTask(t.id, "reject", "ログが古い", "human");
  const redo = aiFeedColumn(DEV, "開発AI").threads.find((x) => x.task.id === t.id);
  assert.ok(redo, "この回が列に出る");
  assert.equal(redo.phase, "ai");
  assert.equal(redo.messages[redo.messages.length - 1].kind, "reject");
});

test("日課の「続けて依頼する」: 次の回が開いていれば、次の回を名指しのAIの列に出し、元の回は差し戻しの発言で閉じる", () => {
  const t = createTask(
    { title: "R26 日課の差し戻し", status: "todo", assigneeType: "ai", assigneeId: DEV, recur: "day", acceptance: "ログに成功" },
    "human"
  );
  updateTask(t.id, { status: "doing" }, `ai:${DEV}`);
  reportWithOpenNext(t.id, `ai:${DEV}`, "確かめた");
  const next = nextOf(t.id);
  reviewTask(t.id, "reject", "ログが古い", "human");
  const col = aiFeedColumn(DEV, "開発AI");
  const redo = col.threads.find((x) => x.task.id === next.id);
  assert.ok(redo, "引き継いだ次の回が列に出る");
  assert.equal(redo.phase, "ai");
  assert.equal(redo.messages[redo.messages.length - 1].kind, "reject");
  const orig = col.threads.find((x) => x.task.id === t.id)!;
  assert.equal(orig.phase, "done");
  assert.equal(orig.messages[orig.messages.length - 1].kind, "reject", "元の回の最後は差し戻しの発言(画面は「完了」と書かない)");
});

test("日課の次の回(system の起票)は、人間が何も書いていなければ列に出さない", () => {
  const t = createTask(
    { title: "R26 ふつうの日課", status: "todo", assigneeType: "ai", assigneeId: DEV, recur: "day", acceptance: "出力がある" },
    "human"
  );
  updateTask(t.id, { status: "doing" }, `ai:${DEV}`);
  reportAndApprove(t.id, `ai:${DEV}`, "やった");
  const next = nextOf(t.id);
  assert.ok(!aiFeedColumn(DEV, "開発AI").threads.some((x) => x.task.id === next.id));
});

test("前提と後続を両方差し戻すと、後続の差し戻しに blockedBy を添える。前提には付けない", () => {
  const AI = `ai:claude-code:r26w`;
  const after = createTask({ title: "R26 記事を公開する", status: "todo", assigneeType: "ai", assigneeId: "claude-code:r26w" }, "human");
  const before = createTask({ title: "R26 記事の事実確認をする", status: "todo", assigneeType: "ai", assigneeId: "claude-code:r26w" }, "human");
  setPrerequisites(after.id, [before.id], "human");
  updateTask(before.id, { status: "doing" }, AI);
  completeTask(before.id, "確かめた", AI);
  updateTask(after.id, { status: "doing" }, AI);
  completeTask(after.id, "公開した", AI);
  reviewTask(before.id, "reject", "出典が古い", "human");
  reviewTask(after.id, "reject", "確認からやり直し", "human");
  const rejected = sessionView(AI).buckets.rejected;
  const a = rejected.find((v) => v.id === after.id);
  const b = rejected.find((v) => v.id === before.id);
  assert.ok(a && b, "両方とも差し戻しの欄に出る");
  assert.deepEqual(a.detail?.blockedBy, [before.seq]);
  assert.equal(b.detail?.blockedBy, undefined);
});

test("名指しのAIの報告は、AIが起票して別のAIが完了しても、名指しのAIの列に出す", () => {
  const t = createTask({ title: "R26 事業AIへの依頼(開発AIの起票)", status: "todo", assigneeType: "ai", assigneeId: BIZ }, `ai:${DEV}`);
  updateTask(t.id, { status: "doing" }, `ai:${DEV}`);
  completeTask(t.id, "代わりにやった", `ai:${DEV}`);
  const th = aiFeedColumn(BIZ, "事業AI").threads.find((x) => x.task.id === t.id);
  assert.equal(th?.phase, "review");
  // 完了した開発AIの列には出さない(担当の列だけ。同じ報告を2か所に出さない)
  assert.ok(!aiFeedColumn(DEV, "開発AI").threads.some((x) => x.task.id === t.id));
});

test("写真の取り込み: 同じ clientId の押し直しは1件にまとめ、同じタスクと写真を返す", () => {
  // 1x1 の PNG(画像として読める最小の物)
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const before = getDb().select().from(tasks).all().length;
  const first = createCapture({ note: "R26 押し直し", images: [{ data: png }], clientId: "r26-capture-retry-1" }, "human");
  const again = createCapture({ note: "R26 押し直し", images: [{ data: png }], clientId: "r26-capture-retry-1" }, "human");
  assert.equal(again.task.id, first.task.id);
  assert.equal(again.attachments.length, 1);
  assert.equal(getDb().select().from(tasks).all().length, before + 1);
  // clientId が違えば別の取り込み
  const other = createCapture({ note: "R26 別の写真", images: [{ data: png }], clientId: "r26-capture-retry-2" }, "human");
  assert.notEqual(other.task.id, first.task.id);
});

test("名指しの無い依頼の選ぶ前の報告は、21日より前の完了でも、完了したAIの列に出す", () => {
  const t = createTask({ title: "R26 共有の依頼(古い報告)", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, `ai:${DEV}`);
  completeTask(t.id, "やった", `ai:${DEV}`);
  // 完了と更新を30日前に戻す(窓の21日より前)
  const old = new Date(Date.now() - 30 * 86_400_000).toISOString();
  getDb().update(tasks).set({ completedAt: old, updatedAt: old, createdAt: old }).where(eq(tasks.id, t.id)).run();
  getDb().update(activityLog).set({ createdAt: old }).where(eq(activityLog.taskId, t.id)).run();
  const th = aiFeedColumn(DEV, "開発AI").threads.find((x) => x.task.id === t.id);
  assert.equal(th?.phase, "review");
});

test("#270 AIが答えをコメントで書いてから同じ文で報告しても、AI画面には1通だけ出す", () => {
  const t = createTask({ title: "R26 答えの二重", status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  updateTask(t.id, { status: "doing" }, `ai:${BIZ}`);
  const answer = "見ました。要点は3つです。\n- 1つ目\n- 2つ目";
  addComment(t.id, answer, `ai:${BIZ}`);
  completeTask(t.id, answer, `ai:${BIZ}`);
  const th = aiFeedColumn(BIZ, "事業AI").threads.find((x) => x.task.id === t.id)!;
  const bodies = th.messages.filter((m) => m.text.includes("要点は3つ"));
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].kind, "report");
  // 違う文のコメントは残す
  const u = createTask({ title: "R26 途中経過は残す", status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  updateTask(u.id, { status: "doing" }, `ai:${BIZ}`);
  addComment(u.id, "調べ始めました", `ai:${BIZ}`);
  completeTask(u.id, "答えはAです", `ai:${BIZ}`);
  const th2 = aiFeedColumn(BIZ, "事業AI").threads.find((x) => x.task.id === u.id)!;
  assert.deepEqual(th2.messages.map((m) => m.kind).filter((k) => k !== "request"), ["comment", "report"]);
});

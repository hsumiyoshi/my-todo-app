/**
 * 26回目のレビューで直した判定を固定する
 * - 日課の「直してほしい」を引き継いだ次の回を、名指しのAIの列に出す。元の回は差し戻しの発言で閉じる
 * - 差し戻し・回答・返信待ちの欄でも、終わっていない前提に blockedBy を添える
 * - 名指しのAIの報告は、誰が起票・完了しても、そのAIの列に出す
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { completeTask, createTask, reviewTask, updateTask } from "../lib/tasks";
import { setPrerequisites } from "../lib/deps";
import { sessionView } from "../lib/aiView";
import { aiFeedColumn } from "../lib/aiFeed";
import { getDb } from "../lib/db";
import { tasks } from "../lib/schema";

const DEV = "claude-code:app-dev";
const BIZ = "claude-code:haruki";
const nextOf = (id: string) => getDb().select().from(tasks).all().find((x) => x.recurFrom === id)!;

test("日課の「直してほしい」: 次の回を名指しのAIの列に出し、元の回は差し戻しの発言で閉じる", () => {
  const t = createTask(
    { title: "R26 日課の差し戻し", status: "todo", assigneeType: "ai", assigneeId: DEV, recur: "day", acceptance: "ログに成功" },
    "human"
  );
  updateTask(t.id, { status: "doing" }, `ai:${DEV}`);
  completeTask(t.id, "確かめた", `ai:${DEV}`);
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
  completeTask(t.id, "やった", `ai:${DEV}`);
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

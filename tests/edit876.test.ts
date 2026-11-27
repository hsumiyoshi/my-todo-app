/**
 * #876: 報告待ちの間も、報告したAI(と受付の親)は、説明と手順の欄だけ直せる。
 * #684 では、報告の後に人間がコメントで当日の案内を貼った。AI はコメントで返すだけで、説明は古いままだった
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { completeTask, createTask, getTask, updateTask } from "../lib/tasks";

const AI = "ai:claude-code:e876";
const CHILD = "ai:claude-code:e876-w1";
const OTHER = "ai:claude-code:e876other";

function reported(by = AI) {
  const t = createTask({ title: "E876 当日の送り迎え", status: "todo", assigneeType: "ai", description: "日時: 未定" }, "human");
  updateTask(t.id, { status: "doing" }, by);
  completeTask(t.id, "やりました", by);
  return t;
}
const refuses = (fn: () => unknown) => assert.throws(fn, /報告済み/);

test("報告したAIは、報告待ちの間も説明と手順を直せる。報告待ちのまま変わらない", () => {
  const t = reported();
  const u = updateTask(t.id, { description: "日時: 12/6 10時\n場所: 体育館", steps: ["9時半に家を出る"] }, AI)!;
  assert.equal(u.description, "日時: 12/6 10時\n場所: 体育館");
  assert.deepEqual(u.steps, ["9時半に家を出る"]);
  const after = getTask(t.id)!;
  assert.equal(after.status, "doing");
  assert.equal(after.reportedBy, AI);
  assert.ok(after.reportedAt, "報告の印は残る");
  assert.equal(after.claimedBy, null, "占有は付かない(報告待ちは誰も取らない)");
});

test("報告待ちの間、説明と手順のほかの欄は、報告したAIでも動かせない", () => {
  const t = reported();
  refuses(() => updateTask(t.id, { priority: 1 }, AI));
  refuses(() => updateTask(t.id, { dueDate: "2026-12-06" }, AI));
  refuses(() => updateTask(t.id, { status: "todo" }, AI));
  refuses(() => updateTask(t.id, { estimateMin: 30 }, AI));
  // 写せる欄と一緒に送っても、全体を断る(説明だけ通って、期限が黙って落ちない)
  refuses(() => updateTask(t.id, { description: "日時: 12/6", dueDate: "2026-12-06" }, AI));
  assert.equal(getTask(t.id)!.description, "日時: 未定");
});

test("報告していないAIは、報告待ちの説明を直せない。子の報告は、受付の親が直せる", () => {
  const t = reported();
  refuses(() => updateTask(t.id, { description: "横から" }, OTHER));
  refuses(() => updateTask(t.id, { description: "子から" }, CHILD));
  const c = reported(CHILD);
  assert.equal(updateTask(c.id, { description: "親が写した" }, AI)!.description, "親が写した");
  refuses(() => updateTask(c.id, { description: "兄弟から" }, "ai:claude-code:e876-w2"));
});

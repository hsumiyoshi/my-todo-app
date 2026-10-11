/**
 * 25回目のレビューで直した台帳の判定を固定する
 * - 月単位の繰り返しは、差し戻しで今日へ寄せる前の予定日から次の回を数える
 * - 月末日・最終営業日で準備の予定日がある回は、締切で回の月を決め、予定日は締切との差を保つ
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTask, reviewTask, updateTask } from "../lib/tasks";
import { getDb } from "../lib/db";
import { tasks } from "../lib/schema";

const AI = "ai:claude-code:r25";
const nextOf = (id: string) => getDb().select().from(tasks).all().find((x) => x.recurFrom === id)!;
const finish = (id: string) => {
  updateTask(id, { status: "doing" }, AI);
  updateTask(id, { status: "done" }, AI);
};

for (const [recur, expected] of [
  ["lastbizday", "2099-12-31"],
  ["month", "2099-12-30"],
] as const) {
  test(`繰り返し(${recur}): 11月分を差し戻しで前倒しして完了しても、次の回は12月分で、締切は1か月だけ進む`, () => {
    const t = createTask(
      { title: `R25 ${recur}`, status: "todo", assigneeType: "ai", recur, acceptance: "提出した", scheduledDate: "2099-10-30", dueDate: "2099-10-30" },
      "human"
    );
    finish(t.id);
    const nov = nextOf(t.id);
    assert.equal(nov.scheduledDate, "2099-11-30");
    assert.equal(nov.dueDate, "2099-11-30");
    reviewTask(t.id, "reject", "添付が無い", "human");
    // やり直しは今日へ寄せる(締切はそのまま)
    const pulled = getDb().select().from(tasks).all().find((x) => x.id === nov.id)!;
    assert.equal(pulled.status, "todo");
    assert.equal(pulled.dueDate, "2099-11-30");
    finish(nov.id);
    const dec = nextOf(nov.id);
    assert.equal(dec.scheduledDate, expected, "10月分を二重に開かない");
    assert.equal(dec.dueDate, expected, "締切を2か月先へ飛ばさない");
  });
}

test("繰り返し(lastbizday): 準備日つきの回(予定10/26・締切10/30)は、次の回も締切の4日前に浮上する", () => {
  const t = createTask(
    { title: "R25 準備日つき", status: "todo", recur: "lastbizday", scheduledDate: "2099-10-26", dueDate: "2099-10-30" },
    "human"
  );
  updateTask(t.id, { status: "done" }, "human");
  const next = nextOf(t.id);
  // 2099/11/30 は月曜
  assert.equal(next.dueDate, "2099-11-30");
  assert.equal(next.scheduledDate, "2099-11-26");
});

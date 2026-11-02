/**
 * 25回目のレビューで直した台帳の判定を固定する
 * - 月単位の繰り返しは、差し戻しで今日へ寄せる前の予定日から次の回を数える
 * - 月末日・最終営業日で準備の予定日がある回は、締切で回の月を決め、予定日は締切との差を保つ
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { completeTask, createTask, reviewTask, updateTask } from "../lib/tasks";
import { setPrerequisites } from "../lib/deps";
import { getDb } from "../lib/db";
import { tasks } from "../lib/schema";
import { reportAndApprove, reportWithOpenNext } from "./reports";

const AI = "ai:claude-code:r25";
const nextOf = (id: string) => getDb().select().from(tasks).all().find((x) => x.recurFrom === id)!;
/** AIが報告し、人間が完了にする(#459。完了にした時に次の回ができる) */
const finish = (id: string) => {
  updateTask(id, { status: "doing" }, AI);
  reportAndApprove(id, AI);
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
    // 次の回が開いたままの報告(報告で完了にしていた頃の形)。差し戻しは次の回へ引き継ぐ
    updateTask(t.id, { status: "doing" }, AI);
    reportWithOpenNext(t.id, AI);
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

  test(`繰り返し(${recur}): 報告待ちの10月分を差し戻しで前倒しして完了しても、次の回は11月分(#459)`, () => {
    const t = createTask(
      { title: `R25b ${recur}`, status: "todo", assigneeType: "ai", recur, acceptance: "提出した", scheduledDate: "2099-10-30", dueDate: "2099-10-30" },
      "human"
    );
    updateTask(t.id, { status: "doing" }, AI);
    completeTask(t.id, "提出した", AI);
    reviewTask(t.id, "reject", "添付が無い", "human");
    const pulled = getDb().select().from(tasks).all().find((x) => x.id === t.id)!;
    assert.equal(pulled.status, "todo");
    assert.equal(pulled.dueDate, "2099-10-30", "締切はそのまま");
    finish(t.id);
    const nov = nextOf(t.id);
    assert.equal(nov.scheduledDate, "2099-11-30", "今日へ寄せる前の予定日から数える");
    assert.equal(nov.dueDate, "2099-11-30");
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

test("前提待ちのAI委任は起こさず、最後の前提が終わった時に起こす(webhook)", async () => {
  const bodies: { task?: { id: string } }[] = [];
  const orig = globalThis.fetch;
  process.env.DISPATCH_WEBHOOK_URL = "http://hook.invalid/";
  globalThis.fetch = (async (_u: unknown, init: { body: string }) => {
    bodies.push(JSON.parse(init.body));
    return new Response("{}");
  }) as unknown as typeof fetch;
  const settle = () => new Promise((r) => setTimeout(r, 20));
  try {
    const a = createTask({ title: "R25 前提A", status: "todo" }, "human");
    const b = createTask({ title: "R25 前提B", status: "todo" }, "human");
    const after = createTask({ title: "R25 後続の委任", status: "backlog", assigneeType: "ai" }, "human");
    setPrerequisites(after.id, [a.id, b.id], "human");
    await settle();
    bodies.length = 0;
    // 前提待ちのうちは Todo へ出しても起こさない
    updateTask(after.id, { status: "todo" }, "human");
    await settle();
    assert.equal(bodies.filter((x) => x.task?.id === after.id).length, 0);
    // 前提が1つ残るうちは起こさない
    updateTask(a.id, { status: "done" }, "human");
    await settle();
    assert.equal(bodies.filter((x) => x.task?.id === after.id).length, 0);
    // 最後の前提が終わったら起こす
    updateTask(b.id, { status: "archived" }, "human");
    await settle();
    assert.equal(bodies.filter((x) => x.task?.id === after.id).length, 1);
  } finally {
    globalThis.fetch = orig;
    delete process.env.DISPATCH_WEBHOOK_URL;
  }
});

test("他者待ちの判定: 判断待ちが付ける「質問: …」は待ち相手に数えない", async () => {
  const { isWaitingOn, placeOf } = await import("../lib/place");
  assert.equal(isWaitingOn({ status: "todo", waitingFor: "質問: 部長に予算を確認中" }), false);
  assert.equal(placeOf({ status: "todo", waitingFor: "質問: 部長に予算を確認中" }), "todo");
  assert.equal(isWaitingOn({ status: "todo", waitingFor: "部長(質問: 予算)" }), true, "途中に「質問:」があるだけなら待ち相手");
});

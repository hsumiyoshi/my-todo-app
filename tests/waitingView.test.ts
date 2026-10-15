/**
 * #237: 「待ち」の一覧。判断待ちと他者待ちをまとめて出し、サイドバーの件数も同じ顔ぶれで数える
 * (待ちにしたタスクがホームの畳んだ欄に隠れ、どの画面で見えるのか分からなかった)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { countsByStatus, createTask, listTasks } from "../lib/tasks";
import { askQuestion } from "../lib/questions";
import { inPlaceView, viewStatuses } from "../lib/place";

const AI1 = "ai:claude-code:alpha";

test("待ちの一覧: 判断待ちと待ち相手のある Todo を出し、ふつうの Todo と「質問: …」の相手は出さない", () => {
  assert.equal(inPlaceView("waiting_ext", { status: "waiting" }), true);
  assert.equal(inPlaceView("waiting_ext", { status: "todo", waitingFor: "田中さん" }), true);
  assert.equal(inPlaceView("waiting_ext", { status: "todo", waitingFor: "  " }), false);
  assert.equal(inPlaceView("waiting_ext", { status: "todo", waitingFor: "質問: 催促しますか?" }), false);
  assert.equal(inPlaceView("waiting_ext", { status: "todo" }), false);
  // ほかの一覧はステータスで決める(Todo には待ち相手のある Todo も出る)
  assert.equal(inPlaceView("todo", { status: "todo", waitingFor: "田中さん" }), true);
  assert.equal(inPlaceView("waiting", { status: "todo", waitingFor: "田中さん" }), false);
  assert.equal(viewStatuses("waiting_ext"), "waiting,waiting_ext");
  assert.equal(viewStatuses("todo"), "todo");
});

test("待ちの一覧: 取得すると判断待ちと他者待ちの両方が返り、件数も両方を数える", () => {
  const before = countsByStatus();
  const beforeHuman = countsByStatus("human");
  const beforeAi = countsByStatus("ai");
  const ext = createTask({ title: "見積もり待ち", status: "waiting_ext", waitingFor: "大家さん" }, "human");
  const asked = createTask({ title: "AIの質問中", status: "todo", assigneeType: "ai" }, "human");
  askQuestion(asked.id, "どちらにしますか?", ["A", "B"], AI1);
  const plain = createTask({ title: "ふつうの Todo", status: "todo" }, "human");

  const ids = listTasks({ statuses: viewStatuses("waiting_ext").split(",") }).map((t) => t.id);
  assert.ok(ids.includes(ext.id));
  assert.ok(ids.includes(asked.id));
  assert.ok(!ids.includes(plain.id));

  const after = countsByStatus();
  assert.equal(after.waiting_ext - before.waiting_ext, 2);
  assert.equal(after.waiting - before.waiting, 1);
  // 担当で絞った件数も同じ規則で数える(人間担当は他者待ち、AI担当は判断待ちが1件ずつ増える)
  assert.equal(countsByStatus("human").waiting_ext - beforeHuman.waiting_ext, 1);
  assert.equal(countsByStatus("ai").waiting_ext - beforeAi.waiting_ext, 1);
});

/**
 * 25回目 QA: 24回目以降に足した判定(lib/place.ts・lib/deps.ts・lib/reference.ts・日の注記・時間枠)の
 * 変異テストで素通りした壊し方を塞ぐ。いまの HEAD(0d66cf5)で通る、今の振る舞いを固定するテスト。
 * tests/ に置いて `npx tsx --test tests/*.test.ts` で回す
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTask, getTaskActivity, listTasks, updateTask, ValidationError } from "../lib/tasks";
import { askQuestion } from "../lib/questions";
import { isWaitingOn, placeOf } from "../lib/place";
import { dependencyGraph, MAX_DEPS, openPrerequisiteMap, prerequisitesOf, setPrerequisites } from "../lib/deps";
import { getReference, recordReferenceUse, setReference } from "../lib/reference";
import { addDayNote, listDays } from "../lib/days";

const AI = "ai:claude-code:r25qa";
const throwsWith = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));

test("r25qa 他者待ちの判定: 空白だけの相手・Todo 以外の置き場は他者待ちにしない", () => {
  assert.equal(isWaitingOn({ status: "todo", waitingFor: "  " }), false);
  assert.equal(isWaitingOn({ status: "todo", waitingFor: "　" }), false, "全角空白だけも相手ではない");
  assert.equal(isWaitingOn({ status: "doing", waitingFor: "A社" }), false);
  assert.equal(isWaitingOn({ status: "backlog", waitingFor: "A社" }), false);
  assert.equal(placeOf({ status: "doing", waitingFor: "A社" }), "doing");
  assert.equal(placeOf({ status: "inbox", waitingFor: "理事長からの連絡" }), "inbox");
});

test("r25qa 他者待ちの入口: 空白だけの相手では起票できず、一覧の他者待ちにも出さない", () => {
  throwsWith(() => createTask({ title: "空白の相手", status: "waiting_ext", waitingFor: "   " }, "human"), /waitingFor/);
  const t = createTask({ title: "空白の相手を後で書いた Todo", status: "todo" }, "human");
  updateTask(t.id, { waitingFor: "   " }, "human");
  assert.ok(!listTasks({ statuses: ["waiting_ext"] }).some((x) => x.id === t.id), "台帳の判定(place.ts)と一覧の絞り込みをそろえる");
});

test("r25qa 依存図: 判断待ちは「着手中」で「着手可」に数えない", () => {
  const pre = createTask({ title: "r25 前提", status: "done" }, "human");
  const t = createTask({ title: "r25 質問中の後続", status: "todo", assigneeType: "ai", project: "r25-wait" }, "human");
  setPrerequisites(t.id, [pre.id], AI);
  askQuestion(t.id, "どちらにしますか?", ["A", "B"], AI);
  const n = dependencyGraph({ project: "r25-wait", includeDone: true }).nodes.find((x) => x.id === t.id)!;
  assert.deepEqual([n.status, n.doing, n.ready], ["waiting", true, false]);
});

test("r25qa 依存: 前提の件数は上限まで。超えたら何も書かない", () => {
  const me = createTask({ title: "r25 前提の多い作業", status: "todo" }, AI);
  const many = Array.from({ length: MAX_DEPS + 1 }, (_, i) => createTask({ title: `r25 前提${i}`, status: "todo" }, AI).id);
  throwsWith(() => setPrerequisites(me.id, many, AI), new RegExp(`${MAX_DEPS} 件まで`));
  assert.equal(prerequisitesOf(me.id).length, 0);
  assert.equal(setPrerequisites(me.id, many.slice(0, MAX_DEPS), AI).prerequisites.length, MAX_DEPS);
});

test("r25qa 依存: 終わった後続には「前提待ち #n」を添えない。Backlog の前提では待ちは解けない", () => {
  const pre = createTask({ title: "r25 Backlog の前提", status: "backlog", project: "r25-bl" }, "human");
  const after = createTask({ title: "r25 後続", status: "todo", project: "r25-bl" }, "human");
  setPrerequisites(after.id, [pre.id], AI);
  assert.deepEqual(openPrerequisiteMap().get(after.id), [pre.seq]);
  assert.equal(dependencyGraph({ project: "r25-bl" }).nodes.find((n) => n.id === after.id)!.blocked, true);
  updateTask(after.id, { status: "done" }, "human");
  assert.equal(openPrerequisiteMap().get(after.id), undefined, "終わった後続は前提待ちにしない");
});

test("r25qa 依存図: プロジェクトで絞っても、片方の端がそのプロジェクトなら矢印を出す", () => {
  const other = createTask({ title: "r25 よそのプロジェクトの前提", status: "todo", project: "r25-other" }, "human");
  const mine = createTask({ title: "r25 こちらの後続", status: "todo", project: "r25-mine" }, "human");
  setPrerequisites(mine.id, [other.id], AI);
  const g = dependencyGraph({ project: "r25-mine" });
  assert.deepEqual(g.edges, [{ from: other.id, to: mine.id }]);
  assert.ok(g.nodes.some((n) => n.id === other.id));
});

test("r25qa リファレンス: merge で when を省いた場面は「こんなとき」を残す。上限・重なり・場面違いの当て先", () => {
  setReference(
    [
      { no: 1, title: "着手", when: "手を付ける前", items: [{ pattern: "r25 型A", note: "一言" }] },
      { no: 3, title: "決める", items: [{ pattern: "r25 同じ文言", note: "場面3の型" }] },
      { no: 6, title: "行き詰まり", items: [{ pattern: "r25 同じ文言", note: "場面6の型" }] },
    ],
    AI
  );
  setReference([{ no: 1, items: [{ pattern: "r25 型B", note: "足す" }] }], AI, { merge: true });
  assert.equal(getReference().scenes.find((s) => s.no === 1)!.when, "手を付ける前");
  // 同じ場面に同じ文言の型は入れられない(merge でも丸ごとでも)
  throwsWith(
    () => setReference([{ no: 1, items: [{ pattern: "r25 型C", note: "x" }, { pattern: "r25 型C", note: "y" }] }], AI, { merge: true }),
    /同じ型が2つ/
  );
  // merge でも、書き込んだ後の場面の型の数で上限を見る
  const fill = Array.from({ length: 29 }, (_, i) => ({ pattern: `r25 埋め${i}`, note: "n" }));
  throwsWith(() => setReference([{ no: 1, items: fill }], AI, { merge: true }), /30件まで/);
  // 当てた記録は、渡した場面の型に付く(同じ文言の別の場面の型に付けない)
  const t = createTask({ title: "r25 当てる先", status: "todo" }, "human");
  recordReferenceUse(6, "r25 同じ文言", t.id, "human");
  const log = getTaskActivity(t.id).find((a) => a.action === "reference")!;
  assert.match(log.detail!, /場面6: 行き詰まり/);
});

test("r25qa 日の注記: 終わりの日が違えば別の期間。ちょうど31日は入る。同じ日の別の注記は重ねて出す", () => {
  const a = addDayNote("2027-03-01", "r25 出張", "human", false, { endDate: "2027-03-03" });
  const b = addDayNote("2027-03-01", "r25 出張", "human", false, { endDate: "2027-03-05" });
  assert.notEqual(a.id, b.id, "終わりの日が違う時は前の物で済ませない");
  assert.doesNotThrow(() => addDayNote("2027-05-01", "r25 31日", "human", false, { endDate: "2027-05-31" }));
  addDayNote("2027-04-10", "r25 遠足", "human");
  addDayNote("2027-04-10", "r25 参観日", "human");
  const labels = listDays("2027-04-10", "2027-04-10").filter((x) => x.kind === "note").map((x) => x.label);
  assert.deepEqual(labels, ["r25 遠足", "r25 参観日"]);
});

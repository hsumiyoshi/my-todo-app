/** #380 今日の始めの「頭の中を書き出す」(lib/dailyStart.ts の dumpLines)と「全体を見渡す」(lib/overview.ts) */
import { test } from "node:test";
import assert from "node:assert/strict";
import { DUMP_MAX_LINES, dumpLines } from "../lib/dailyStart";
import { overviewGroups, type OverviewTask } from "../lib/overview";
import { planLabel } from "../lib/plans";

test("書き出し: 1行1件。行頭の印と空白を外し、空の行と重なりは捨てる", () => {
  const { lines, rest } = dumpLines("・歯医者の予約\n- 実家に電話\n1. 書類を探す\n2) 靴を直す\n\n  歯医者の予約  \n● 鍵を作る\r\n＊メモ");
  assert.deepEqual(lines, ["歯医者の予約", "実家に電話", "書類を探す", "靴を直す", "鍵を作る", "＊メモ"]);
  assert.deepEqual(rest, []);
});

test("書き出し: 番号や「-」に空白が続かない時は、題名の一部として残す", () => {
  assert.deepEqual(dumpLines("1.5kgの米を買う\n-5度の日の服を出す\n10月の予定を決める").lines, ["1.5kgの米を買う", "-5度の日の服を出す", "10月の予定を決める"]);
});

test("書き出し: 上限を超えた行は捨てずに rest で返す", () => {
  const text = Array.from({ length: DUMP_MAX_LINES + 2 }, (_, i) => `気がかり${i + 1}`).join("\n");
  const { lines, rest } = dumpLines(text);
  assert.equal(lines.length, DUMP_MAX_LINES);
  assert.deepEqual(rest, [`気がかり${DUMP_MAX_LINES + 1}`, `気がかり${DUMP_MAX_LINES + 2}`]);
  assert.deepEqual(dumpLines(" \n\n").lines, []);
});

const T = (o: Partial<OverviewTask> & { id: string }): OverviewTask => ({
  seq: Number(o.id.replace(/\D/g, "")) || null,
  title: o.id,
  status: "todo",
  project: null,
  parentId: null,
  assigneeType: "human",
  dueDate: null,
  ...o,
});

test("見渡す: 計画(親子・【名前】) → プロジェクト → どこにも無い物の順にまとめる", () => {
  const { groups, aiCount } = overviewGroups([
    T({ id: "p1", title: "引っ越し" }),
    T({ id: "c1", parentId: "p1", title: "業者を決める", status: "doing" }),
    T({ id: "c2", parentId: "p1", title: "役所に届ける", status: "backlog" }),
    T({ id: "n1", title: "【家族NISA】口座を申し込む", project: "家計" }),
    T({ id: "j1", title: "請求書を出す", project: "仕事" }),
    T({ id: "j2", title: "見積もりを書く", project: "仕事" }),
    T({ id: "k1", title: "家計簿をつける", project: "家計" }),
    T({ id: "x1", title: "靴を直す", status: "inbox" }),
  ]);
  assert.equal(aiCount, 0);
  assert.deepEqual(
    groups.map((g) => [g.kind, g.title, g.tasks.map((t) => t.id)]),
    [
      ["plan", "引っ越し", ["c1", "c2"]],
      ["plan", "【家族NISA】", ["n1"]],
      ["project", "仕事", ["j1", "j2"]],
      ["project", "家計", ["k1"]],
      ["none", "どこにも入っていない物", ["x1"]],
    ],
    "親は見出しにして項目に並べない。【名前】はプロジェクトより先"
  );
});

test("見渡す: AI担当は数だけにし、済み・Archive・判断待ちは入れない", () => {
  const { groups, aiCount } = overviewGroups([
    T({ id: "a1", assigneeType: "ai" }),
    T({ id: "a2", assigneeType: "ai", status: "doing" }),
    T({ id: "a3", assigneeType: "ai", status: "done" }),
    T({ id: "d1", status: "done" }),
    T({ id: "r1", status: "archived" }),
    T({ id: "w1", status: "waiting" }),
    T({ id: "m1" }),
  ]);
  assert.equal(aiCount, 2, "済んだAI担当は数えない");
  assert.deepEqual(groups.flatMap((g) => g.tasks.map((t) => t.id)), ["m1"]);
});

test("見渡す: 並びは作業中 → Todo → Backlog → Inbox、同じ置き場は締切の近い順、締切の無い物は後", () => {
  const { groups } = overviewGroups([
    T({ id: "i9", status: "inbox" }),
    T({ id: "b8", status: "backlog" }),
    T({ id: "t7" }),
    T({ id: "t6", dueDate: "2026-11-02" }),
    T({ id: "t5", dueDate: "2026-10-30" }),
    T({ id: "d4", status: "doing" }),
  ]);
  assert.deepEqual(groups[0].tasks.map((t) => t.id), ["d4", "t5", "t6", "t7", "b8", "i9"]);
});

test("見渡す: 同じ種類のまとまりは件数の多い順。親がAI担当・済みなら、子は自分の置き場に入る", () => {
  const { groups } = overviewGroups([
    T({ id: "p1", title: "AIの計画", assigneeType: "ai" }),
    T({ id: "c1", parentId: "p1", project: "仕事" }),
    T({ id: "s1", project: "趣味" }),
    T({ id: "s2", project: "趣味" }),
  ]);
  assert.deepEqual(groups.map((g) => [g.title, g.tasks.length]), [["趣味", 2], ["仕事", 1]]);
});

test("見渡す: 入れ子(子もまた親)で項目の残らない親も、見渡す物から消さない", () => {
  const { groups } = overviewGroups([T({ id: "a1", title: "大きな計画" }), T({ id: "b2", parentId: "a1", title: "中の計画" }), T({ id: "c3", parentId: "b2" })]);
  assert.deepEqual(
    groups.map((g) => [g.title, g.tasks.map((t) => t.id)]),
    [["大きな計画", ["a1"]], ["中の計画", ["c3"]]],
    "同じ件数のまとまりは名前順"
  );
});

test("【名前】の読み取りは、台帳を読まない別のファイルに移しても同じ", () => {
  assert.equal(planLabel("【家族NISA】T9 扱いを決める"), "家族NISA");
  assert.equal(planLabel("頭に無い【名前】"), null);
});

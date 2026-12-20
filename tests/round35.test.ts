/**
 * 35回目のレビューで直した物(日付なしの仕分け #1485)。
 * 1. 「このとおり」は、画面が見せた下書きだけに当てる。画面を開いた後に足された下書きには当てない(達人と QA)
 * 2. 当てた箱と外した行は、欄を閉じるまで同じ場所に残す。次の箱のボタンが指の下に来ない(スマホ)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { createTask, getTask } from "../lib/tasks";
import { applyTriage, proposeTriage, triageTargets, triageView, TRIAGE_SHOWN_MAX } from "../lib/clone/triage";
import { emptyHeld, holdApplied, holdSkipped, shownBuckets, type TriageBucket } from "../components/triageHold";

const NOW = new Date("2026-12-17T10:00:00+09:00"); // 木曜

function reset() {
  const db = getDb();
  for (const t of ["triage_drafts", "clone_runs", "ai_aside"]) db.run(sql.raw(`DELETE FROM ${t}`));
  db.run(sql`DELETE FROM tasks`);
}
const mk = (title: string) => createTask({ title, status: "todo" }, "human");
const ids = (dest: string) => (triageView(NOW).buckets.find((b) => b.dest === dest)?.items ?? []).map((it) => it.draftId);

test("このとおりは、画面が見せた下書きだけに当てる。画面を開いた後に足された下書きは、下書きのまま残す", () => {
  reset();
  const seen = mk("画面で見た物");
  const later = mk("画面を開いた後に下書きされた物");
  proposeTriage([{ seq: seen.seq, dest: "later", why: "急がない" }], triageTargets(NOW), null, NOW);
  const onScreen = ids("later");
  // 画面を開いた後に、秘書の回が下書きを足す(「今すぐ作る」・朝の回)
  proposeTriage([{ seq: later.seq, dest: "later", why: "急がない" }], triageTargets(NOW), null, NOW);
  assert.equal(ids("later").length, 2);
  assert.deepEqual(applyTriage("later", "human", NOW, onScreen), { applied: 1, failed: 0, gone: 0 });
  assert.equal(getTask(seen.id)!.status, "backlog");
  assert.equal(getTask(later.id)!.status, "todo", "見ていない物は Backlog へ下げない");
  assert.deepEqual(
    triageView(NOW).buckets.flatMap((b) => b.items.map((it) => it.taskId)),
    [later.id],
    "見ていない物の下書きは、次に読んだ画面に出る",
  );
});

test("このとおりは、画面が見せた番号を送らないと当てない。ほかの行き先の番号は当てない", () => {
  reset();
  const w = mk("今週の物");
  const l = mk("いつかの物");
  proposeTriage(
    [
      { seq: w.seq, dest: "week", why: "約束" },
      { seq: l.seq, dest: "later", why: "急がない" },
    ],
    triageTargets(NOW),
    null,
    NOW,
  );
  for (const bad of [undefined, [], ["1"], [1.5], [0], [-1], Array.from({ length: TRIAGE_SHOWN_MAX + 1 }, (_, i) => i + 1)])
    assert.throws(() => applyTriage("later", "human", NOW, bad), /画面が見せた下書きの番号/, JSON.stringify(bad)?.slice(0, 40));
  assert.equal(getTask(l.id)!.status, "todo", "断った時は何も変えない");
  // 今週の番号を「いつか」で送っても、今週の物は Backlog へ下げない
  assert.deepEqual(applyTriage("later", "human", NOW, ids("week")), { applied: 0, failed: 0, gone: 1 });
  assert.equal(getTask(w.id)!.status, "todo");
  assert.equal(getTask(w.id)!.scheduledDate, null);
});

type It = { draftId: number; title: string };
const bucket = (dest: TriageBucket<It>["dest"], ...ns: number[]): TriageBucket<It> => ({
  dest,
  label: dest,
  action: `${dest} の説明`,
  items: ns.map((n) => ({ draftId: n, title: `t${n}` })),
});

test("当てた箱は、欄を閉じるまで同じ場所に残る。次の箱は前へ詰めない。押せる物は無い", () => {
  const before = [bucket("week", 1, 2), bucket("later", 3, 4, 5), bucket("ai", 6)];
  let held = emptyHeld<It>();
  const shown0 = shownBuckets(before, held);
  held = holdApplied(held, shown0[0], "2件に当てました");
  // サーバーは今週の箱を返さなくなる
  const after = shownBuckets([bucket("later", 3, 4, 5), bucket("ai", 6)], held);
  assert.deepEqual(after.map((b) => b.dest), ["week", "later", "ai"], "今週の箱は同じ1番目に残る");
  assert.equal(after[0].done, "2件に当てました");
  assert.deepEqual(after[0].live, [], "当てた箱には押せる物が無い");
  assert.deepEqual(after[0].rows.map((r) => [r.item.draftId, r.held]), [[1, "applied"], [2, "applied"]]);
  assert.deepEqual(after[1].live.map((it) => it.draftId), [3, 4, 5]);
  // 閉じると片付く(空の残しで読み直す)
  assert.deepEqual(shownBuckets([bucket("later", 3, 4, 5)], emptyHeld<It>()).map((b) => b.dest), ["later"]);
});

test("当てた後に同じ行き先の下書きが足されたら、当てた箱の下に別の箱で出す", () => {
  let held = emptyHeld<It>();
  held = holdApplied(held, shownBuckets([bucket("week", 1)], held)[0], "1件に当てました");
  const shown = shownBuckets([bucket("week", 7), bucket("later", 3)], held);
  assert.deepEqual(shown.map((b) => [b.dest, b.done !== null, b.live.map((it) => it.draftId)]), [
    ["week", true, []],
    ["week", false, [7]],
    ["later", false, [3]],
  ]);
});

test("外した行は、箱の中の同じ位置に押せない形で残る。このとおりは残りだけに当てる", () => {
  let held = emptyHeld<It>();
  const first = shownBuckets([bucket("later", 3, 4, 5)], held)[0];
  held = holdSkipped(held, first, first.rows[1].item); // 4 を外す
  const second = shownBuckets([bucket("later", 3, 5)], held)[0];
  assert.deepEqual(second.rows.map((r) => [r.item.draftId, r.held]), [[3, null], [4, "skipped"], [5, null]]);
  assert.deepEqual(second.live.map((it) => it.draftId), [3, 5]);
  held = holdSkipped(held, second, second.rows[0].item); // 3 も外す
  const third = shownBuckets([bucket("later", 5)], held)[0];
  assert.deepEqual(third.rows.map((r) => [r.item.draftId, r.held]), [[3, "skipped"], [4, "skipped"], [5, null]]);
  // 全部外しても、箱は同じ場所に残る(押せる物は無い)
  held = holdSkipped(held, third, third.rows[2].item);
  const last = shownBuckets([], held);
  assert.deepEqual(last.map((b) => [b.dest, b.live.length, b.rows.length]), [["later", 0, 3]]);
  // 外した後に当てた箱は、外した行も同じ位置に残す
  const applied = holdApplied(held, last[0], "0件に当てました").applied.get("later")!;
  assert.deepEqual(applied.rows.map((r) => r.held), ["skipped", "skipped", "skipped"]);
});

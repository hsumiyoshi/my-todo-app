/**
 * #451 タイムラインの日の画面に、時刻の無い予定(予定日・締切)を「終日」の行で出す。週・月のカレンダーと同じ決まりで選ぶ
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { datedOn } from "../lib/datedItems";

const t = (id: string, o: { scheduledDate?: string; dueDate?: string; timeBlockStart?: string }) => ({
  id,
  scheduledDate: o.scheduledDate ?? null,
  dueDate: o.dueDate ?? null,
  timeBlockStart: o.timeBlockStart ?? null,
});
const D = "2031-08-04";

test("予定日がその日なら「予定」、締切がその日で予定日が別の日なら「締切」。並びは渡した順", () => {
  const items = datedOn(
    [
      t("due", { dueDate: D, scheduledDate: "2031-08-03" }),
      t("sched", { scheduledDate: D }),
      t("both", { scheduledDate: D, dueDate: D }),
      t("other", { scheduledDate: "2031-08-05" }),
      t("none", {}),
    ],
    D
  );
  assert.deepEqual(
    items.map((it) => [it.task.id, it.kind]),
    [
      ["due", "due"],
      ["sched", "scheduled"],
      ["both", "scheduled"],
    ]
  );
});

test("その日に時間枠がある物は、格子に出すので選ばない。別の日の時間枠は関係ない", () => {
  const items = datedOn(
    [
      t("block", { scheduledDate: D, timeBlockStart: `${D}T10:00:00` }),
      t("dueBlock", { dueDate: D, timeBlockStart: `${D}T09:00:00` }),
      t("elsewhere", { scheduledDate: D, timeBlockStart: "2031-08-01T10:00:00" }),
    ],
    D
  );
  assert.deepEqual(
    items.map((it) => it.task.id),
    ["elsewhere"]
  );
});

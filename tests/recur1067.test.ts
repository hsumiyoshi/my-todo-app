/** #1067 毎日の繰り返し: 予定日と同じ日の締切が、次の回にも同じ形で入る */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTask, listTasks, updateTask } from "../lib/tasks";

test("毎日の繰り返し: 予定日と同じ日の締切は、次の回も予定日と同じ日になる", () => {
  const t = createTask({ title: "R1067 毎晩", status: "todo", recur: "day", scheduledDate: "2099-12-04", dueDate: "2099-12-04" }, "human");
  updateTask(t.id, { status: "done" }, "human");
  const next = listTasks({ statuses: ["backlog", "todo"] }).find((x) => x.title === "R1067 毎晩" && x.id !== t.id);
  assert.ok(next, "次回分ができる");
  assert.deepEqual([next!.scheduledDate, next!.dueDate], ["2099-12-05", "2099-12-05"]);
});

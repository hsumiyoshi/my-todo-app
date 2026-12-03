/** #1073 繰り返しの次の回にも、時間枠を同じ時刻・同じ長さで写す */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTask, listTasks, nextBlock, updateTask } from "../lib/tasks";

const nextOf = (title: string, id: string) => listTasks({ statuses: ["backlog", "todo"] }).find((x) => x.title === title && x.id !== id);

test("毎晩の日課: 22:00〜22:30 の時間枠が、次の回の予定日の同じ時刻に入る", () => {
  const t = createTask(
    {
      title: "R1073 毎晩",
      status: "todo",
      recur: "day",
      scheduledDate: "2099-12-04",
      dueDate: "2099-12-04",
      timeBlockStart: "2099-12-04T22:00:00",
      timeBlockEnd: "2099-12-04T22:30:00",
    },
    "human"
  );
  updateTask(t.id, { status: "done" }, "human");
  const next = nextOf("R1073 毎晩", t.id);
  assert.ok(next, "次回分ができる");
  assert.deepEqual(
    [next!.scheduledDate, next!.dueDate, next!.timeBlockStart, next!.timeBlockEnd],
    ["2099-12-05", "2099-12-05", "2099-12-05T22:00:00", "2099-12-05T22:30:00"]
  );
});

test("毎週の繰り返しも、次の回の予定日に同じ時刻で入る。時間枠の無い回は、次の回も時間枠なし", () => {
  const w = createTask(
    { title: "R1073 毎週", status: "todo", recur: "week", scheduledDate: "2099-12-07", timeBlockStart: "2099-12-07T09:30:00", timeBlockEnd: "2099-12-07T10:00:00" },
    "human"
  );
  updateTask(w.id, { status: "done" }, "human");
  const nw = nextOf("R1073 毎週", w.id)!;
  assert.deepEqual([nw.scheduledDate, nw.timeBlockStart, nw.timeBlockEnd], ["2099-12-14", "2099-12-14T09:30:00", "2099-12-14T10:00:00"]);

  const plain = createTask({ title: "R1073 時刻なし", status: "todo", recur: "day", scheduledDate: "2099-12-04" }, "human");
  updateTask(plain.id, { status: "done" }, "human");
  const np = nextOf("R1073 時刻なし", plain.id)!;
  assert.deepEqual([np.scheduledDate, np.timeBlockStart, np.timeBlockEnd], ["2099-12-05", null, null]);
});

test("時間枠の写し方: 日をまたぐ枠は長さで写し、回の日に無い枠と終わりの無い枠はそのとおりにする", () => {
  // 23:30〜0:30(1時間)は、次の回でも翌日の 0:30 に終わる
  assert.deepEqual(
    nextBlock({ scheduledDate: "2099-12-04", dueDate: null, timeBlockStart: "2099-12-04T23:30:00", timeBlockEnd: "2099-12-05T00:30:00" }, null, "2099-12-05"),
    { start: "2099-12-05T23:30:00", end: "2099-12-06T00:30:00" }
  );
  // 終わりの無い枠は、始まりだけ写す
  assert.deepEqual(nextBlock({ scheduledDate: "2099-12-04", dueDate: null, timeBlockStart: "2099-12-04T08:00:00", timeBlockEnd: null }, null, "2099-12-05"), {
    start: "2099-12-05T08:00:00",
  });
  // 予定日と違う日の枠は、どの日に置くか決められないので写さない
  assert.equal(nextBlock({ scheduledDate: "2099-12-04", dueDate: null, timeBlockStart: "2099-12-02T08:00:00", timeBlockEnd: null }, null, "2099-12-05"), null);
  // 差し戻しで今日へ寄せる前の予定日の枠は写す
  assert.deepEqual(nextBlock({ scheduledDate: "2099-12-04", dueDate: null, timeBlockStart: "2099-12-02T08:00:00", timeBlockEnd: null }, "2099-12-02", "2099-12-05"), {
    start: "2099-12-05T08:00:00",
  });
  // 予定日が無く締切だけの回は、締切の日の枠を写す
  assert.deepEqual(nextBlock({ scheduledDate: null, dueDate: "2099-12-04", timeBlockStart: "2099-12-04T08:00:00", timeBlockEnd: null }, null, "2099-12-05"), {
    start: "2099-12-05T08:00:00",
  });
  // 締切だけの回で、締切と違う日の枠は写さない(点線の見込みと同じ決まり)
  assert.equal(nextBlock({ scheduledDate: null, dueDate: "2099-12-04", timeBlockStart: "2099-12-02T08:00:00", timeBlockEnd: null }, null, "2099-12-05"), null);
  // 時間枠の無い回・次の回の日が無い時は写さない
  assert.equal(nextBlock({ scheduledDate: "2099-12-04", dueDate: null, timeBlockStart: null, timeBlockEnd: null }, null, "2099-12-05"), null);
  assert.equal(nextBlock({ scheduledDate: "2099-12-04", dueDate: null, timeBlockStart: "2099-12-04T08:00:00", timeBlockEnd: null }, null, undefined), null);
  // 終わりが始まりより前の壊れた枠は、始まりだけ写す
  assert.deepEqual(
    nextBlock({ scheduledDate: "2099-12-04", dueDate: null, timeBlockStart: "2099-12-04T08:00:00", timeBlockEnd: "2099-12-04T07:00:00" }, null, "2099-12-05"),
    { start: "2099-12-05T08:00:00" }
  );
});

/**
 * #1514 ホライズンに「進行中」の欄を作る。予定日も期限も無く、作業中(報告待ちを含む)の物を集める。
 * 人間は、AI とやり取りして進んでいる物も、今日やるの旗を付ける候補として見たいと頼んだ。
 * 前は「日付なし」に、Inbox や手の付いていない物と混ざって出ていた(components/horizonOrder.ts)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { sortHorizonGroup, undatedGroup } from "../components/horizonOrder";
import type { ApiTask } from "../components/types";

let n = 0;
function t(title: string, over: Partial<ApiTask> = {}): ApiTask {
  n++;
  const at = `2026-12-01T00:00:${String(n).padStart(2, "0")}.000Z`;
  return {
    id: `id-${n}`,
    seq: n,
    title,
    status: "doing",
    priority: null,
    assigneeType: "human",
    assigneeId: null,
    scheduledDate: null,
    dueDate: null,
    timeBlockStart: null,
    reportedAt: null,
    createdAt: at,
    updatedAt: at,
    ...over,
  } as unknown as ApiTask;
}
const titles = (list: ApiTask[]) => list.map((x) => x.title);

test("日付の無い物の欄: 作業中(報告待ちも)は「進行中」、ほかの状態は「日付なし」", () => {
  assert.equal(undatedGroup({ status: "doing" }), "progress");
  for (const status of ["inbox", "todo", "backlog"]) assert.equal(undatedGroup({ status }), "anytime", status);
});

test("進行中の欄の並び: 優先度 → 報告待ち(人間の番)を先 → 動いた新しい順", () => {
  const oldWork = t("前に動いた作業中", { updatedAt: "2026-12-10T00:00:00.000Z" });
  const newWork = t("さっき動いた作業中", { updatedAt: "2026-12-17T00:00:00.000Z" });
  const report = t("報告待ち", { reportedAt: "2026-12-12T00:00:00.000Z", updatedAt: "2026-12-12T00:00:00.000Z" });
  const p1 = t("P1 の作業中", { priority: 1, updatedAt: "2026-12-01T00:00:00.000Z" });
  assert.deepEqual(titles(sortHorizonGroup("progress", [oldWork, newWork, report, p1])), ["P1 の作業中", "報告待ち", "さっき動いた作業中", "前に動いた作業中"]);
  assert.deepEqual(titles(sortHorizonGroup("progress", [p1, report, newWork, oldWork].reverse())), ["P1 の作業中", "報告待ち", "さっき動いた作業中", "前に動いた作業中"], "並べる前の順に依らない");
});

test("進行中の欄の並び: 報告待ちどうしも、動いた新しい順。同じ時刻なら作った古い順", () => {
  const a = t("報告待ち 古い", { reportedAt: "2026-12-10T00:00:00.000Z", updatedAt: "2026-12-10T00:00:00.000Z" });
  const b = t("報告待ち 新しい", { reportedAt: "2026-12-11T00:00:00.000Z", updatedAt: "2026-12-11T00:00:00.000Z" });
  const c = t("同じ時刻 先に作った", { updatedAt: "2026-12-05T00:00:00.000Z", createdAt: "2026-11-01T00:00:00.000Z" });
  const d = t("同じ時刻 後に作った", { updatedAt: "2026-12-05T00:00:00.000Z", createdAt: "2026-11-02T00:00:00.000Z" });
  assert.deepEqual(titles(sortHorizonGroup("progress", [d, a, c, b])), ["報告待ち 新しい", "報告待ち 古い", "同じ時刻 先に作った", "同じ時刻 後に作った"]);
});

test("日付なしの欄の並びは変えない(Inbox を後ろ・AI を後ろ・作った古い順)", () => {
  const inbox = t("Inbox", { status: "inbox" });
  const ai = t("AI の Todo", { status: "todo", assigneeType: "ai" });
  const todo = t("人間の Todo", { status: "todo" });
  assert.deepEqual(titles(sortHorizonGroup("anytime", [inbox, ai, todo])), ["人間の Todo", "Inbox", "AI の Todo"]);
});

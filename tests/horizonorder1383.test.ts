/** #1383 ホライズンの欄の中は、まず優先度の順に並べる(components/horizonOrder.ts の sortHorizonGroup) */
import { test } from "node:test";
import assert from "node:assert/strict";
import { sortHorizonGroup } from "../components/horizonOrder";
import type { ApiTask } from "../components/types";

let n = 0;
/** 並びに効く欄だけを持つタスク。ほかの欄は並びに使わない */
function t(title: string, over: Partial<ApiTask> = {}): ApiTask {
  n++;
  return {
    id: `id-${n}`,
    seq: n,
    title,
    status: "todo",
    priority: null,
    assigneeType: "human",
    assigneeId: null,
    scheduledDate: null,
    dueDate: null,
    timeBlockStart: null,
    createdAt: `2026-12-01T00:00:${String(n).padStart(2, "0")}.000Z`,
    ...over,
  } as unknown as ApiTask;
}
const titles = (list: ApiTask[]) => list.map((x) => x.title);

test("今日の欄は、優先度の順が先。持ち越した古い P3 は、今日の P0 の下になる", () => {
  const old = t("持ち越しP3", { priority: 3, scheduledDate: "2026-12-08" });
  const p0 = t("今日P0", { priority: 0, scheduledDate: "2026-12-12" });
  const none = t("優先度なし", { scheduledDate: "2026-12-10" });
  const p1 = t("今日P1", { priority: 1, scheduledDate: "2026-12-12" });
  assert.deepEqual(titles(sortHorizonGroup("today", [old, none, p1, p0], "2026-12-12")), ["今日P0", "今日P1", "持ち越しP3", "優先度なし"]);
});

test("今日の欄で同じ優先度なら、その日に時刻のある物を開始の順に先へ。時刻は優先度を越えない", () => {
  const late = t("10時の会", { timeBlockStart: "2026-12-12T10:00:00", scheduledDate: "2026-12-12" });
  const early = t("9時半の朝会", { timeBlockStart: "2026-12-12T09:30:00", scheduledDate: "2026-12-12" });
  const plain = t("時刻なし", { scheduledDate: "2026-12-12" });
  const p1 = t("P1 時刻なし", { priority: 1, scheduledDate: "2026-12-12" });
  const otherDay = t("明日の時刻", { timeBlockStart: "2026-12-13T08:00:00", scheduledDate: "2026-12-12" });
  assert.deepEqual(titles(sortHorizonGroup("today", [plain, otherDay, late, p1, early], "2026-12-12")), [
    "P1 時刻なし",
    "9時半の朝会",
    "10時の会",
    "時刻なし",
    "明日の時刻",
  ]);
});

test("同じ優先度なら、人間の行を AI の行より先に。AI の行でも優先度が高ければ上に来る", () => {
  const ai0 = t("AI P0", { priority: 0, assigneeType: "ai", scheduledDate: "2026-12-14" });
  const me2 = t("自分 P2", { priority: 2, scheduledDate: "2026-12-14" });
  const ai2 = t("AI P2", { priority: 2, assigneeType: "ai", scheduledDate: "2026-12-13" });
  assert.deepEqual(titles(sortHorizonGroup("week", [ai2, me2, ai0])), ["AI P0", "自分 P2", "AI P2"]);
});

test("ほかの欄で同じ優先度・同じ担当なら、やる日の早い順 → 作った古い順", () => {
  const later = t("16日", { scheduledDate: "2026-12-16" });
  const dueFirst = t("締切15日", { dueDate: "2026-12-15", scheduledDate: "2026-12-18" });
  const a = t("17日 先に作った", { scheduledDate: "2026-12-17" });
  const b = t("17日 後で作った", { scheduledDate: "2026-12-17" });
  assert.deepEqual(titles(sortHorizonGroup("nextweek", [b, later, a, dueFirst])), ["締切15日", "16日", "17日 先に作った", "17日 後で作った"]);
});

test("日付なしの欄は、優先度 → 人間が先 → Inbox を後ろ → 作った古い順", () => {
  const inbox = t("Inbox 古い", { status: "inbox" });
  const old = t("決めた 古い");
  const p1 = t("決めた P1 新しい", { priority: 1 });
  const ai = t("AI 古い", { assigneeType: "ai" });
  const young = t("決めた 新しい");
  assert.deepEqual(titles(sortHorizonGroup("anytime", [young, ai, inbox, p1, old])), ["決めた P1 新しい", "決めた 古い", "決めた 新しい", "Inbox 古い", "AI 古い"]);
});

test("待ちと締切超過の欄も、優先度の順。元の配列は変えない", () => {
  const a = t("待ち P3", { priority: 3, status: "waiting" });
  const b = t("待ち P0", { priority: 0, status: "waiting" });
  const input = [a, b];
  assert.deepEqual(titles(sortHorizonGroup("waiting", input)), ["待ち P0", "待ち P3"]);
  assert.deepEqual(titles(input), ["待ち P3", "待ち P0"]);
  const due = [t("超過 なし", { dueDate: "2026-12-01" }), t("超過 P2", { priority: 2, dueDate: "2026-12-05" })];
  assert.deepEqual(titles(sortHorizonGroup("overdue", due)), ["超過 P2", "超過 なし"]);
});

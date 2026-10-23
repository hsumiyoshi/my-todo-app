/**
 * 日付の点検(#331)。予定日・締切の抜けを数え、ホライズンをその抜けだけに絞る。
 * 一番困るのは「締切だけ」(やる日を決めていない)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { countGaps, doDateChoices, gapOf } from "../components/dateCheck";

const t = (status: string, scheduledDate: string | null, dueDate: string | null, assigneeType = "human") =>
  ({ status, assigneeType, scheduledDate, dueDate }) as Parameters<typeof gapOf>[0];

test("抜けを見分ける: 締切だけ・予定だけ・どちらも無い。両方ある物は数えない", () => {
  assert.equal(gapOf(t("todo", null, "2026-11-01")), "dueOnly");
  assert.equal(gapOf(t("todo", "2026-10-25", null)), "schedOnly");
  assert.equal(gapOf(t("todo", null, null)), "none");
  assert.equal(gapOf(t("todo", "2026-10-25", "2026-11-01")), null);
  assert.equal(gapOf(t("backlog", null, "2026-11-01")), "dueOnly", "締切のある Backlog はホライズンに出るので数える");
  assert.equal(gapOf(t("doing", null, null)), "none");
  assert.equal(gapOf(t("waiting_ext", null, null)), "none");
});

test("数えない物: Inbox・日付の無い Backlog・AI担当・済んだ物", () => {
  assert.equal(gapOf(t("inbox", null, "2026-11-01")), null, "Inbox はまだ振り分けていない");
  assert.equal(gapOf(t("backlog", null, null)), null, "ホライズンに出ない");
  assert.equal(gapOf(t("todo", null, "2026-11-01", "ai")), null, "AI担当");
  assert.equal(gapOf(t("done", null, null)), null);
  assert.deepEqual(
    countGaps([t("todo", null, "2026-11-01"), t("backlog", null, "2026-11-02"), t("todo", null, null), t("todo", "2026-10-25", null), t("inbox", null, null)]),
    { dueOnly: 2, schedOnly: 1, none: 1 },
  );
});

test("やる日の候補: 締切より後の日は選ばせない。同じ日は1つにまとめる", () => {
  const c = doDateChoices("2026-10-23", "2026-10-24", "2026-10-25", "2026-10-24");
  assert.deepEqual(c.map((x) => [x.label, x.ok]), [["今日", true], ["明日", true], ["今週末", false]]);
  assert.equal(doDateChoices("2026-10-23", "2026-10-24", "2026-10-25", null).every((x) => x.ok), true, "締切が無ければ全部選べる");
  // 土曜は明日が今週末(日曜)と同じ日になる
  assert.deepEqual(doDateChoices("2026-10-24", "2026-10-25", "2026-10-25", null).map((x) => x.label), ["今日", "明日"]);
});

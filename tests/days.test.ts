/**
 * その日がどういう日か: 祝日の計算と、注記(一度きり・毎年)の付け外しを固定する
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { holidayName, holidaysOf } from "../lib/holidays";
import { addDayNote, deleteDayNote, listDays } from "../lib/days";

test("祝日: 固定日・ハッピーマンデー・春分秋分・振替休日・国民の休日", () => {
  assert.equal(holidayName("2026-01-01"), "元日");
  assert.equal(holidayName("2026-01-12"), "成人の日");
  assert.equal(holidayName("2026-03-20"), "春分の日");
  assert.equal(holidayName("2026-05-06"), "振替休日", "5/3(日)の振替は、祝日の続く後の 5/6");
  assert.equal(holidayName("2026-09-22"), "国民の休日", "敬老の日と秋分の日に挟まれた日");
  assert.equal(holidayName("2026-10-12"), "スポーツの日");
  assert.equal(holidayName("2025-02-24"), "振替休日");
  assert.equal(holidayName("2025-11-24"), "振替休日");
  assert.equal(holidayName("2026-10-13"), null);
  assert.equal(holidaysOf(2026).size, 18);
});

test("注記: 付けた日に出て、祝日と並ぶ。同じ注記は二重に付かず、消せる", () => {
  const n = addDayNote("2026-10-12", "幼稚園の振替休日", "human");
  addDayNote("2026-10-12", "幼稚園の振替休日", "human");
  const days = listDays("2026-10-11", "2026-10-13").filter((d) => d.date === "2026-10-12");
  assert.deepEqual(days.map((d) => [d.kind, d.label]), [
    ["holiday", "スポーツの日"],
    ["note", "幼稚園の振替休日"],
  ]);
  assert.equal(deleteDayNote(n.id!), true);
  assert.equal(listDays("2026-10-12", "2026-10-12").filter((d) => d.kind === "note").length, 0);
});

test("毎年の注記は、付けた年以降の同じ月日に出る", () => {
  addDayNote("2026-11-05", "娘の誕生日", "ai:claude-code:private", true);
  assert.equal(listDays("2027-11-05", "2027-11-05")[0]?.label, "娘の誕生日");
  assert.equal(listDays("2025-11-05", "2025-11-05").length, 0, "付ける前の年には出さない");
});

test("日付・長さ・期間の誤りは断る", () => {
  assert.throws(() => addDayNote("2026-02-30", "x", "human"), /invalid date/);
  assert.throws(() => addDayNote("2026-10-01", " ", "human"), /空/);
  assert.throws(() => addDayNote("2026-10-01", "あ".repeat(41), "human"), /40文字/);
  assert.throws(() => listDays("2026-01-01", "2026-12-31"), /62 日まで/);
});

/**
 * #285: カレンダー(タイムラインの週・月)は日曜始まり
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { weekStartOf } from "../components/dates";

test("週の頭は、その日を含む週の日曜", () => {
  assert.equal(weekStartOf("2026-10-19"), "2026-10-18", "月曜 → 前の日曜");
  assert.equal(weekStartOf("2026-10-18"), "2026-10-18", "日曜はその日");
  assert.equal(weekStartOf("2026-10-24"), "2026-10-18", "土曜は同じ週の日曜");
  assert.equal(weekStartOf("2026-11-01"), "2026-11-01");
  assert.equal(weekStartOf("2027-01-01"), "2026-12-27", "年をまたぐ");
});

test("月表示の6週(42マス)に、どの月も収まる", () => {
  for (let m = 0; m < 24; m++) {
    const y = 2026 + Math.floor(m / 12);
    const first = `${y}-${String((m % 12) + 1).padStart(2, "0")}-01`;
    const start = weekStartOf(first);
    const last = new Date(y, (m % 12) + 1, 0).getDate();
    const lead = (Date.parse(first) - Date.parse(start)) / 86_400_000;
    assert.ok(lead >= 0 && lead <= 6);
    assert.ok(lead + last <= 42, first);
  }
});

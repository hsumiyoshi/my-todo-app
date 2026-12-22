import { test } from "node:test";
import assert from "node:assert/strict";
import { NEW_BLOCK_MIN, NEW_BLOCK_SNAP, newBlockEnd, newBlockFields, newBlockStart } from "../lib/newBlock";

// #1624: タイムラインの空いた所を押して足す時の時間枠。週・日・右の列で同じ決まり

test("押した所は、その15分の枠の頭にそろえる(丸めない)", () => {
  assert.equal(NEW_BLOCK_SNAP, 15);
  assert.equal(newBlockStart(600), 600);
  assert.equal(newBlockStart(614.9), 600);
  assert.equal(newBlockStart(615), 615);
  assert.equal(newBlockStart(629), 615);
});

test("0時より前は 0:00、最後の枠より後は 23:45", () => {
  assert.equal(newBlockStart(-5), 0);
  assert.equal(newBlockStart(0), 0);
  assert.equal(newBlockStart(1424.9), 1410);
  assert.equal(newBlockStart(1425), 1425);
  assert.equal(newBlockStart(1439), 1425);
  assert.equal(newBlockStart(1500), 1425);
});

test("枠は1時間。24:00 で切り、次の日へまたがない", () => {
  assert.equal(NEW_BLOCK_MIN, 60);
  assert.equal(newBlockEnd(600), 660);
  assert.equal(newBlockEnd(1380), 1440);
  assert.equal(newBlockEnd(1425), 1440);
});

test("添える欄は、予定日を押した日に、時間枠を押した時刻から1時間にする", () => {
  assert.deepEqual(newBlockFields("2026-12-22", 9 * 60 + 15), {
    scheduledDate: "2026-12-22",
    timeBlockStart: "2026-12-22T09:15:00",
    timeBlockEnd: "2026-12-22T10:15:00",
  });
  assert.deepEqual(newBlockFields("2026-12-22", 0), {
    scheduledDate: "2026-12-22",
    timeBlockStart: "2026-12-22T00:00:00",
    timeBlockEnd: "2026-12-22T01:00:00",
  });
  // 最後の枠は 24:00 で終わる(週の表示がこれまで送っていた値と同じ)
  assert.equal(newBlockFields("2026-12-22", 1425).timeBlockEnd, "2026-12-22T24:00:00");
});

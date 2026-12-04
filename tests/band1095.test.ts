/** #1095 タイムラインの帯の名前を、次の帯の始まりまで伸ばしてよい(短い帯でも名前が読めるように) */
import { test } from "node:test";
import assert from "node:assert/strict";
import { bandNameRoom } from "../lib/frameRules";

test("帯の名前を伸ばしてよい長さ: 次の帯の始まりまで。無ければ日の終わりまで", () => {
  const day = [{ startMin: 9 * 60 }, { startMin: 13 * 60 }];
  assert.equal(bandNameRoom(day, 0), 240, "9:00 の帯は 13:00 まで");
  assert.equal(bandNameRoom(day, 1), 24 * 60 - 13 * 60, "最後の帯は日の終わりまで");
  // 重なる帯は、次の帯の始まりで切る(名前どうしがぶつからない)
  assert.equal(bandNameRoom([{ startMin: 540 }, { startMin: 570 }], 0), 30);
  // 同じ時刻に始まる帯は飛ばし、その後の帯の始まりまで
  assert.equal(bandNameRoom([{ startMin: 540 }, { startMin: 540 }, { startMin: 600 }], 0), 60);
  assert.equal(bandNameRoom([{ startMin: 540 }, { startMin: 540 }, { startMin: 600 }], 1), 60);
});

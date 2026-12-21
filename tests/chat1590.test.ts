/**
 * #1590: スマホの AI 画面の秘書のタブで、上の欄をしまって話の欄を広げる。
 * 人間は「スマホで AI の画面を開いて秘書を開くと、狭くて読みにくい」と書いた(components/chatPlace.ts の chatWide)。
 * - 広げるのは、AI 画面の秘書のタブ(tab)だけ。PC の列・窓と、ほかの画面で開く窓は前のまま
 * - 覚えていない時は広げる。「上を出す」を押した("0")時だけ広げない
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { CHAT_WIDE_KEY, chatWide } from "../components/chatPlace";

test("秘書のタブ: 覚えていない時は広げる", () => {
  assert.equal(chatWide("tab", null), true);
});

test("秘書のタブ: 「広げる」を押した後は広げ、「上を出す」を押した後は広げない", () => {
  assert.equal(chatWide("tab", "1"), true);
  assert.equal(chatWide("tab", "0"), false);
});

test("秘書のタブ: 読めない値が残っていても広げる(前の版の値・手で書いた値)", () => {
  assert.equal(chatWide("tab", ""), true);
  assert.equal(chatWide("tab", "off"), true);
});

test("PC の列・窓と、ほかの画面で開く窓は広げない(覚えた値に関わらず)", () => {
  for (const place of ["pane", "drawer", "sheet"] as const) {
    for (const stored of [null, "1", "0"]) assert.equal(chatWide(place, stored), false, `${place} ${stored}`);
  }
});

test("覚える鍵は、ほかの秘書の鍵と分ける", () => {
  assert.equal(CHAT_WIDE_KEY, "todo:chat-wide");
  assert.notEqual(CHAT_WIDE_KEY, "todo:chat-draft");
  assert.notEqual(CHAT_WIDE_KEY, "todo:ai-chat");
});

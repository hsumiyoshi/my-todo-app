/** #213: 日本語入力がオンでも、1文字のショートカットが効く */
import { test } from "node:test";
import assert from "node:assert/strict";
import { shortcutKey } from "../components/keys";

test("英字は小文字にそろえ、IME がオン(Process)なら押した位置から決める", () => {
  assert.equal(shortcutKey({ key: "n", code: "KeyN" }), "n");
  assert.equal(shortcutKey({ key: "N", code: "KeyN" }), "n");
  assert.equal(shortcutKey({ key: "Process", code: "KeyN" }), "n");
  assert.equal(shortcutKey({ key: "ｎ", code: "KeyN" }), "n");
  assert.equal(shortcutKey({ key: "Process", code: "Digit1" }), "1");
  assert.equal(shortcutKey({ key: "1", code: "Digit1" }), "1");
  assert.equal(shortcutKey({ key: "ArrowDown", code: "ArrowDown" }), "ArrowDown");
  assert.equal(shortcutKey({ key: "Enter", code: "Enter" }), "Enter");
  // US 以外の配列でも、英字が来ればその文字を使う
  assert.equal(shortcutKey({ key: "z", code: "KeyY" }), "z");
});

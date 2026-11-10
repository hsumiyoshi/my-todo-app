import { test } from "node:test";
import assert from "node:assert/strict";
import { VIEWPORT } from "../lib/viewport";

// #576: iPhone のホーム画面アプリで、画面下のタブの文字がホームバーの帯(下 34pt)に重なって押しにくかった。
// globals.css は env(safe-area-inset-bottom) で帯を避けていたが、viewport-fit=cover が無く、帯の高さが 0 のまま届いていた
test("viewport: ホームバーの帯の高さを受け取る(viewport-fit=cover)", () => {
  assert.equal(VIEWPORT.viewportFit, "cover");
});

test("viewport: 幅は端末に合わせ、入力欄を選んだ時の自動の拡大を止める", () => {
  assert.equal(VIEWPORT.width, "device-width");
  assert.equal(VIEWPORT.initialScale, 1);
  assert.equal(VIEWPORT.maximumScale, 1);
});

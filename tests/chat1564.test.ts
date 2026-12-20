/**
 * #1564: タスクの窓を開いたまま、秘書と話す。
 * - 「秘書に聞く」: 書く欄が空なら、タスクの番号を入れる。書きかけは変えない(lib/chat/askAbout.ts)
 * - 秘書の窓をタスクの窓の上に出すか: PC はいつも上。スマホは後から開いた方が上(components/chatPlace.ts)
 * - スマホの AI 画面: ふだんはタブの秘書。タスクの窓の上に開いた時だけ、どの画面からも開く窓を出す
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { draftAbout } from "../lib/chat/askAbout";
import { chatOverModal, showDock } from "../components/chatPlace";

test("秘書に聞く: 書く欄が空なら、タスクの番号を頭に入れる", () => {
  assert.equal(draftAbout("", 1564), "#1564 ");
  assert.equal(draftAbout("   \n", 12), "#12 ", "空白だけの欄も空と見る");
});

test("秘書に聞く: 書きかけは変えない。番号の無いタスクは何も入れない", () => {
  assert.equal(draftAbout("期限を相談したい", 1564), "期限を相談したい");
  assert.equal(draftAbout("#1564 の期限", 1564), "#1564 の期限");
  assert.equal(draftAbout("", null), "");
  assert.equal(draftAbout("", 0), "");
  assert.equal(draftAbout("", -3), "");
  assert.equal(draftAbout("", 1.5), "");
});

test("PC(右の列・右の窓): タスクの窓を開いている間は、いつも秘書の窓を上に出す", () => {
  for (const place of ["pane", "drawer"] as const) {
    assert.equal(chatOverModal(place, true, false), true, place);
    assert.equal(chatOverModal(place, true, true), true, place);
    assert.equal(chatOverModal(place, false, true), false, `${place}: タスクの窓が無ければ、上に出す印は要らない`);
  }
});

test("スマホ(画面いっぱい): 後から開いた方を上にする", () => {
  assert.equal(chatOverModal("sheet", true, true), true, "タスクの窓の「秘書に聞く」で開いた秘書は上");
  assert.equal(chatOverModal("sheet", true, false), false, "秘書から開いたタスクの窓は上(前からの形)");
  assert.equal(chatOverModal("sheet", false, true), false);
});

test("どの画面からも開く窓: スマホの AI 画面は、タスクの窓の上に開いた時だけ出す", () => {
  assert.equal(showDock(false, false, false, false), false, "閉じていれば出さない");
  assert.equal(showDock(true, false, true, false), true, "PC は AI 画面でも出す");
  assert.equal(showDock(true, true, false, false), true, "スマホのほかの画面は出す");
  assert.equal(showDock(true, true, true, false), false, "スマホの AI 画面はタブの秘書を使う");
  assert.equal(showDock(true, true, true, true), true, "スマホの AI 画面でも、タスクの窓の上に開いた時は出す");
  assert.equal(showDock(false, true, true, true), false);
});

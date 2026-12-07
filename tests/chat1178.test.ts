/**
 * #1178: PC の受付の窓を、今日の予定と同じ右の列に置く。
 * 人間は「PC 版のチャットは、今日の予定みたいに右の列に入れては」と書いた。
 * 前は PC でも右側に重ねていて、AI 画面で開くと開発 AI の列に重なって見づらかった。
 * 決まりは components/chatPlace.ts。画面の動きは scripts/e2e/ch1156.mjs の 13 で確かめる
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { BOTH_MQ, chatPlace, PANE_MQ, railYields } from "../components/chatPlace";

const minWidth = (mq: string) => Number(/min-width:\s*(\d+)px/.exec(mq)?.[1]);

test("#1178 置き場所: 広い PC は右の列、狭い PC は重ねる窓、スマホは画面いっぱい", () => {
  assert.equal(chatPlace(false, true), "pane");
  assert.equal(chatPlace(false, false), "drawer");
  // スマホは、幅の印に関わらず画面いっぱい(横向きのスマホは幅が 1000px を超える事がある)
  assert.equal(chatPlace(true, true), "sheet");
  assert.equal(chatPlace(true, false), "sheet");
});

test("#1178 今日の予定の列: 受付が開いている間だけ、場所を譲ってたたむ。とても広い画面は両方並べる", () => {
  assert.equal(railYields(true, false), true);
  assert.equal(railYields(false, false), false);
  assert.equal(railYields(true, true), false);
  assert.equal(railYields(false, true), false);
});

test("#1178 幅の決まり: 右の列にする幅は、今日の予定が右の列になる幅と同じ。本文は 600px ほど残る", () => {
  assert.equal(minWidth(PANE_MQ), 1180);
  const rail = fs.readFileSync(path.join(__dirname, "../components/TodayRail.tsx"), "utf8");
  assert.equal(minWidth(/WIDE_MQ = "([^"]+)"/.exec(rail)?.[1] ?? ""), 1180);
  assert.equal(minWidth(BOTH_MQ), 1600);
  const css = fs.readFileSync(path.join(__dirname, "../app/globals.css"), "utf8");
  const pane = /\.ai-col\.ai-chat\.pane \{[^}]*width: clamp\((\d+)px, (\d+)vw, (\d+)px\)/.exec(css);
  const sidebar = /\n\.sidebar \{[^}]*width: (\d+)px/.exec(css);
  assert.ok(pane && sidebar, "右の列とサイドバーの幅が読める");
  const paneAt = (w: number) => Math.min(Number(pane![3]), Math.max(Number(pane![1]), (w * Number(pane![2])) / 100));
  const contentAt = (w: number) => w - Number(sidebar![1]) - paneAt(w);
  // 1180 - 200(サイドバー) - 354(右の列 30vw) = 626。たたんだ今日の予定(32px)を引いても 594
  assert.equal(contentAt(minWidth(PANE_MQ)), 626);
  // 右の列は、今日の予定の列(240px)より広く、書く欄と札が収まる幅
  assert.ok(paneAt(minWidth(PANE_MQ)) >= 320);
  // 両方並べても、本文は右の列にした時より広い
  const railW = Number(/\n\.today-rail \{[^}]*width: (\d+)px/.exec(css)?.[1]);
  assert.equal(railW, 240);
  assert.ok(contentAt(minWidth(BOTH_MQ)) - railW > contentAt(minWidth(PANE_MQ)));
});

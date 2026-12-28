/**
 * #1784: AI の画面の行に出す「今日やる」の印。
 * 旗の無い物と前の日の旗には出さない・番号は同じ番号・自動の旗(#1783)は点線で見分ける、を固定する
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import TodaySign from "../components/TodaySign";

const DAY = "2026-12-10";
const html = (task: { todayOn?: string | null; todayNo?: number | null; todayBy?: string | null }, label = false) =>
  renderToStaticMarkup(React.createElement(TodaySign, { task, day: DAY, label } as React.ComponentProps<typeof TodaySign>));

test("#1784 旗の無い物と、前の日の旗には、印を出さない", () => {
  assert.equal(html({ todayOn: null }), "");
  assert.equal(html({}), "");
  assert.equal(html({ todayOn: "2026-12-09", todayNo: 2 }), "", "前の日の番号も出さない");
});

test("#1784 今日の旗には印を出し、番号があれば同じ番号を添える", () => {
  const plain = html({ todayOn: DAY });
  assert.match(plain, /class="today-sign"/);
  assert.match(plain, /aria-label="今日やる"/);
  assert.doesNotMatch(plain, /rail-today-no/, "番号の無い物に、番号の丸を出さない");
  const numbered = html({ todayOn: DAY, todayNo: 3 });
  assert.match(numbered, /aria-label="今日やるの3番"/);
  assert.match(numbered, /<span class="rail-today-no" aria-hidden="true">3<\/span>/);
});

test("#1784 自動で立てた旗(#1783)は、点線の印にして見分ける", () => {
  assert.match(html({ todayOn: DAY, todayBy: "auto" }), /class="today-sign auto"/);
  assert.match(html({ todayOn: DAY, todayBy: "auto" }), /aria-label="今日やる\(自動\)"/);
  assert.doesNotMatch(html({ todayOn: DAY, todayBy: "human" }), /auto/);
});

test("#1784 言葉は、label の時だけ出す(1行に詰める一覧では、題名を狭めない)", () => {
  assert.doesNotMatch(html({ todayOn: DAY }), />今日やる</);
  assert.match(html({ todayOn: DAY }, true), />今日やる</);
  assert.match(html({ todayOn: DAY, todayBy: "auto" }, true), />今日やる\(自動\)</);
});

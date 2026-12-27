/**
 * #1741: 「| 」の表の列幅を、中身から決める。スマホで、短い列が1文字ずつ縦に折り返していた。
 * 短い列は折り返さず、長い文の列には、縮めてよい下限を付ける
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import CommentBody from "../components/CommentBody";
import { cellEm, FLOOR_EM, FLOOR_WIDE_EM, mdColumns } from "../lib/mdTable";

const html = (text: string) => renderToStaticMarkup(React.createElement(CommentBody, { text })).replace(/^<div class="comment-body">|<\/div>$/g, "");
const LONG = "午前か午後のどちらかに、窓口へ申込書を持って行く。混んでいたら、次の日に回してもよい";

test("幅の見積り: 全角は1、半角は0.6。書式の記号とリンクの先は数えない", () => {
  assert.equal(cellEm("使う候補"), 4);
  assert.equal(cellEm("**使う候補**"), 4, "太字の記号は、画面に出ない");
  assert.equal(cellEm("`abcde`"), 3);
  assert.equal(cellEm("~~古い~~"), 2);
  assert.equal(cellEm("[資料](https://example.com/very/long/path)"), 2, "リンクは名前だけが出る");
  assert.equal(cellEm("![図](https://example.com/a.png)"), 2.6, "画像は「🖼 図」のリンクになる");
  assert.equal(cellEm("朝→夜"), 3, "矢印は全角の幅");
  assert.equal(cellEm("✏️"), 1, "絵文字に付く、見た目を選ぶ字は幅を持たない");
  assert.equal(cellEm(""), 0);
});

test("短い列は折り返さない。6字までを短い列と見る", () => {
  const [name, body] = mdColumns([["使う候補", LONG], ["過ぎた候補", "全部"]]);
  assert.deepEqual(name, { nowrap: true, floorEm: null });
  assert.deepEqual(body, { nowrap: false, floorEm: FLOOR_EM });
  assert.equal(mdColumns([["本人確認書類"]])[0].nowrap, true, "6字");
  assert.equal(mdColumns([["本人確認の書類"]])[0].nowrap, false, "7字");
});

test("1つでも長い欄があれば、長い列。見出しの長さも数える", () => {
  assert.equal(mdColumns([["名前", "メモ"], ["あ", LONG], ["い", "短い"]])[1].nowrap, false);
  assert.equal(mdColumns([["とても長い見出しの列", "メモ"], ["あ", "い"]])[0].nowrap, false);
});

test("3列までは下限を7字にそろえ、4列からは、長い文の列ほど広く取る(12字まで)", () => {
  const three = mdColumns([["名前", "18字の文18字の文18字の文18字", LONG]]);
  assert.deepEqual(three.map((c) => c.floorEm), [null, FLOOR_EM, FLOOR_EM]);
  const four = mdColumns([["名前", "あ".repeat(14), "あ".repeat(30), "あ".repeat(200)]]);
  assert.deepEqual(four.map((c) => c.floorEm), [null, 7, 9, FLOOR_WIDE_EM]);
});

test("欄の数が行ごとに違っても、いちばん多い行に合わせる", () => {
  const cols = mdColumns([["名前"], ["あ", LONG, "い"]]);
  assert.deepEqual(cols.map((c) => c.nowrap), [true, false, true]);
  assert.deepEqual(mdColumns([]), []);
});

test("画面: 短い列に md-nw、長い列に下限の幅が付く", () => {
  const out = html(`| 話 | どうなった |\n|---|---|\n| **棚の整理** | ${LONG} |`);
  assert.match(out, /<thead><tr><th class="md-nw">話<\/th><th style="min-width:7em">どうなった<\/th><\/tr><\/thead>/);
  assert.match(out, /<td class="md-nw"><strong>棚の整理<\/strong><\/td><td style="min-width:7em">/);
});

test("画面: 何も書いていない見出しの行は出さない。1つでも書いてあれば出す", () => {
  const out = html(`| | |\n|---|---|\n| 使う候補 | ${LONG} |\n| 過ぎた候補 | 全部 |`);
  assert.ok(!out.includes("<thead>"), out);
  assert.equal(out.match(/<tr>/g)?.length, 2, "中身の行は、1行も落とさない");
  assert.match(html("| | 今 |\n|---|---|\n| 所 | 字 |"), /<thead><tr><th class="md-nw"><\/th><th class="md-nw">今<\/th>/);
});

test("画面: 区切りの行が無い表と、欄の数がそろわない表も、落ちずに出る", () => {
  assert.equal(html("| a | b |"), '<div class="md-table-wrap"><table class="md-table"><tbody><tr><td class="md-nw">a</td><td class="md-nw">b</td></tr></tbody></table></div>');
  assert.match(html(`| 名前 |\n|---|\n| あ | ${LONG} |`), /<td style="min-width:7em">午前/);
});

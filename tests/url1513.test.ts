/**
 * #1513: 文の中の URL の後ろに全角の文字が続くと、その文字までリンクに巻き込んで、開けなかった。
 * 例: #1380 の説明「https://claude.ai/artifact/JLvRNg69dyjf24kvKCDkMz。前と後を…」。
 * 12/10 の #1264 は説明の文を直しただけで、画面の切り出し方は変わっていなかった。
 * 直した後は、半角の URL に使える文字だけで読み、全角の文字・句読点・括弧が来たら止める。
 * 説明・コメント・報告・秘書の窓は、どれも同じ読み手(components/CommentBody.tsx)で出す
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import CommentBody from "../components/CommentBody";
import { MD_HELP } from "../lib/mdEdit";
import { CHAT_SYSTEM } from "../lib/chat/prompt";
import { readFileSync } from "node:fs";

const html = (text: string) => renderToStaticMarkup(React.createElement(CommentBody, { text })).replace(/^<div class="comment-body">|<\/div>$/g, "");
/** 出した物の中の、リンクの行き先と文字 */
const links = (text: string) => [...html(text).matchAll(/<a href="([^"]+)"[^>]*>([^<]*)<\/a>/g)].map((m) => [m[1].replace(/&amp;/g, "&"), m[2].replace(/&amp;/g, "&")]);

test("#1380 の文: リンクは URL の所だけ。「。前と後を」は文字のまま", () => {
  const out = html("https://claude.ai/artifact/JLvRNg69dyjf24kvKCDkMz。前と後を見比べる");
  assert.deepEqual(links("https://claude.ai/artifact/JLvRNg69dyjf24kvKCDkMz。前と後を見比べる"), [
    ["https://claude.ai/artifact/JLvRNg69dyjf24kvKCDkMz", "https://claude.ai/artifact/JLvRNg69dyjf24kvKCDkMz"],
  ]);
  assert.ok(out.endsWith("</a>。前と後を見比べる</p>"), out);
});

test("URL の直後の全角の文字・句読点・括弧で止める(「。」「）」「の」「、」「」」「】」と全角の空白)", () => {
  const u = "https://example.com/a/b?c=1";
  for (const tail of ["。", "）の「お金」", "の資料", "、次に", "」を開く", "】", "　次", "を見る"]) {
    assert.deepEqual(links(`${u}${tail}`), [[u, u]], tail);
  }
  assert.deepEqual(links(`（${u}）`), [[u, u]], "全角のかっこで囲んだ URL");
  assert.deepEqual(links(`(${u})`), [[u, u]], "半角のかっこで囲んだ URL");
  assert.deepEqual(links(`「${u}」`), [[u, u]]);
});

test("文の終わりの半角の句読点は外す。URL の中の「.」「,」「&」「#」「%」「~」は残す", () => {
  assert.deepEqual(links("見る https://example.com/x."), [["https://example.com/x", "https://example.com/x"]]);
  assert.deepEqual(links("見る https://example.com/x, 次"), [["https://example.com/x", "https://example.com/x"]]);
  assert.deepEqual(links("https://example.com/x!?"), [["https://example.com/x", "https://example.com/x"]]);
  assert.deepEqual(links("https://example.com/x:"), [["https://example.com/x", "https://example.com/x"]]);
  for (const u of [
    "https://example.com/a.b/c.html",
    "https://example.com/?q=1&r=2,3",
    "https://example.com/x#frag",
    "https://example.com/%E6%9D%B1%E4%BA%AC",
    "https://example.com/~user/a-b_c",
    "https://example.com/a;b=c/",
    "https://example.com:8080/x@y*z+w=v$",
  ]) {
    assert.deepEqual(links(`${u} 次`), [[u, u]], u);
  }
});

test("[言葉](URL) の形は、かっこの閉じまで読む(日本語の道を持つ URL もそのまま開ける)", () => {
  assert.deepEqual(links("[東京の記事](https://ja.wikipedia.org/wiki/東京)を読む"), [["https://ja.wikipedia.org/wiki/東京", "東京の記事"]]);
  assert.deepEqual(links("[比べる](https://claude.ai/artifact/JLvRNg69dyjf24kvKCDkMz)。前と後を"), [["https://claude.ai/artifact/JLvRNg69dyjf24kvKCDkMz", "比べる"]]);
});

test("前からの読み方は変えない: 空白で止まる・太字の中の URL・長い URL の印・2つ並んだ URL", () => {
  assert.deepEqual(links("見る https://example.com/x 次"), [["https://example.com/x", "https://example.com/x"]]);
  assert.deepEqual(links("**https://example.com/x。**"), [["https://example.com/x", "https://example.com/x"]]);
  const long = `https://example.com/${"a".repeat(60)}`;
  assert.match(html(`${long}。`), /class="[^"]*long-url/);
  assert.deepEqual(links("https://a.example/1。https://b.example/2の"), [
    ["https://a.example/1", "https://a.example/1"],
    ["https://b.example/2", "https://b.example/2"],
  ]);
  assert.deepEqual(links("http://example.com/x。"), [["http://example.com/x", "http://example.com/x"]]);
  assert.deepEqual(links("https://。"), [], "URL の中身が無ければリンクにしない");
});

test("AI の書く決まり: リンクは [言葉](URL) の形で書く(道具の説明・秘書の窓・秘書・AI の手引き)", () => {
  assert.match(MD_HELP, /リンクは \[言葉\]\(URL\) の形で書く/);
  assert.ok(CHAT_SYSTEM.includes("説明にリンクを書く時は、[言葉](URL) の形にする"));
  const clone = readFileSync(new URL("../lib/clone/prompt.ts", import.meta.url), "utf8");
  assert.equal(clone.split("リンクを書く時は、[言葉](URL) の形にする").length - 1, 2, "秘書の2つの決まり文の両方");
  const doc = readFileSync(new URL("../docs/AI-PROMPT.md", import.meta.url), "utf8");
  assert.ok(doc.includes("リンクを書く時は、`[言葉](URL)` の形にする(#1513)"));
});

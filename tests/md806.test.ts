/**
 * #806: コメント・説明・質問・報告を、もっと見やすい書式で出す。人間は「A と D」を選んだ。
 * A: 今の読み方(外の部品なし)を広げる。D: 書く欄に書式のボタンと、送る前の見た目を付ける
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import CommentBody, { safeHref } from "../components/CommentBody";
import { applyMd, MD_BUTTONS, MD_HELP, type MdAction } from "../lib/mdEdit";

const html = (text: string) => renderToStaticMarkup(React.createElement(CommentBody, { text })).replace(/^<div class="comment-body">|<\/div>$/g, "");

// ---- A: 読み方を広げる ----

test("A: 「1. 」の番号付き。2から始まる物は start を付ける。「1) 」も読む", () => {
  assert.equal(html("1. 一つ目\n2. 二つ目"), "<ol><li>一つ目</li><li>二つ目</li></ol>");
  assert.equal(html("3. 三つ目\n4. 四つ目"), '<ol start="3"><li>三つ目</li><li>四つ目</li></ol>');
  assert.equal(html("1) かっこ"), "<ol><li>かっこ</li></ol>");
});

test("A: 字下げで入れ子にする。深さが戻れば、元の段に続ける。番号と記号は混ぜられる", () => {
  assert.equal(html("- 親\n  - 子\n    - 孫\n- 次の親"), "<ul><li>親<ul><li>子<ul><li>孫</li></ul></li></ul></li><li>次の親</li></ul>");
  assert.equal(html("1. 手順\n   - 補足\n2. 次の手順"), "<ol><li>手順<ul><li>補足</li></ul></li><li>次の手順</li></ol>");
  assert.equal(html("- 記号\n1. 番号"), "<ul><li>記号</li></ul><ol><li>番号</li></ol>", "同じ深さで種類が変われば、別の並びにする");
  assert.equal(html("- 親\n\t- タブの子"), "<ul><li>親<ul><li>タブの子</li></ul></li></ul>");
});

test("A: 項目の下に字下げして続けた行は、その項目の続き", () => {
  assert.equal(html("- 項目\n  続きの行\n- 次"), "<ul><li>項目<br/>続きの行</li><li>次</li></ul>");
  assert.equal(html("字下げした行  \n  ただの段落"), "<p>字下げした行  </p><p>  ただの段落</p>", "箇条書きの外では段落のまま");
});

test("A: 「- [ ] 」「- [x] 」はチェック欄。押せない印として出す", () => {
  const out = html("- [ ] まだ\n- [x] 済み");
  assert.match(out, /^<ul class="md-tasks">/);
  const [todo, done] = out.split("</li>");
  assert.match(todo, /<li class="md-task"><input type="checkbox" class="md-check"[^>]*aria-label="まだ"[^>]*\/>まだ$/);
  assert.ok(!todo.includes("checked") && todo.includes('disabled=""'), "まだの物は印なし。押せない");
  assert.match(done, /<li class="md-task done"><input [^>]*checked=""[^>]*\/>済み$/);
  assert.match(html("1. [X] 番号でも"), /checked=""/);
});

test("A: 「> 」は引用。中も同じ読み方(太字・箇条書き)で読む。引用が終われば段落に戻る", () => {
  assert.equal(html("> 引用の **文**\n> - 中の項目\n後ろの段落"), "<blockquote><p>引用の <strong>文</strong></p><ul><li>中の項目</li></ul></blockquote><p>後ろの段落</p>");
  assert.equal(html(">すき間なし"), "<blockquote><p>すき間なし</p></blockquote>");
});

test("A: 「---」「***」「- - -」は区切り線。表の区切り行(|---|)は表のまま", () => {
  assert.equal(html("上\n---\n下"), "<p>上</p><hr/><p>下</p>");
  assert.equal(html("***"), "<hr/>");
  assert.equal(html("- - -"), "<hr/>", "箇条書きより先に区切り線として読む");
  assert.match(html("| a | b |\n|---|---|\n| 1 | 2 |"), /<thead><tr><th[^>]*>a<\/th><th[^>]*>b<\/th><\/tr><\/thead>/);
  assert.equal(html("--"), "<p>--</p>", "2つでは区切り線にしない");
});

test("A: 見出しは大きさを3段に分ける(4段目より深い物は3段目)", () => {
  assert.equal(html("# 大"), '<p class="md-head md-h1">大</p>');
  assert.equal(html("## 中"), '<p class="md-head md-h2">中</p>');
  assert.equal(html("###### 小"), '<p class="md-head md-h3">小</p>');
  assert.match(html("#616 は見出しでない"), /^<p><span role="button" tabindex="0" class="task-ref"/, "番号は押せる番号のまま");
});

test("A: [名前](URL) のリンク。外の URL は新しい画面で、アプリの中の道はそのまま開く", () => {
  assert.match(html("[手順書](https://example.com/a)を見る"), /^<p><a href="https:\/\/example\.com\/a" target="_blank" rel="noreferrer" title="https:\/\/example\.com\/a">手順書<\/a>を見る<\/p>$/);
  assert.equal(html("[タスク](/tasks/abc)"), '<p><a href="/tasks/abc">タスク</a></p>');
  const named = html("[**太い名前** #12 https://x.example](https://example.com)");
  assert.match(named, /^<p><a href="https:\/\/example\.com"[^>]*><strong>太い名前<\/strong> #12 https:\/\/x\.example<\/a><\/p>$/, "名前の中の太字は読む。番号と URL は、リンクの入れ子にしない");
  assert.ok(!named.includes("task-ref"));
});

test("A: 危ないリンクは文字のまま。画像は埋め込まずにリンクにする", () => {
  assert.equal(html("[押す](javascript:alert(1))"), "<p>[押す](javascript:alert(1))</p>");
  assert.equal(html("[外](//evil.example.com)"), "<p>[外](//evil.example.com)</p>", "// で始まる道は外へ出るので通さない");
  assert.equal(html("[データ](data:text/html,x)"), "<p>[データ](data:text/html,x)</p>");
  assert.equal(safeHref("HTTPS://EXAMPLE.COM"), "HTTPS://EXAMPLE.COM");
  assert.equal(safeHref("mailto:a@example.com"), null);
  const img = html("![図の説明](https://example.com/a.png)");
  assert.ok(!img.includes("<img"), "外の画像を読み込まない");
  assert.match(img, /<a href="https:\/\/example\.com\/a\.png"[^>]*>🖼 図の説明<\/a>/);
  assert.match(html("![](https://example.com/a.png)"), />🖼 画像<\/a>/);
});

test("A: 斜体・取り消し線。かけ算や snake_case は斜体にしない", () => {
  assert.equal(html("*斜体* と _斜体_"), "<p><em>斜体</em> と <em>斜体</em></p>");
  assert.equal(html("~~消した~~"), "<p><del>消した</del></p>");
  assert.equal(html("2 * 3 * 4"), "<p>2 * 3 * 4</p>");
  assert.equal(html("file_name_here"), "<p>file_name_here</p>");
  assert.equal(html("*a*"), "<p><em>a</em></p>", "1文字も斜体にする");
  assert.equal(html("**太字**"), "<p><strong>太字</strong></p>", "太字は斜体と取り違えない");
});

test("A: HTML は文字のまま出す。コードの囲みの中は読まない", () => {
  const out = html('<b>太</b><script>alert(1)</script><img src=x onerror="a()">');
  assert.ok(!/<script|<img|<b>/.test(out), out);
  assert.match(out, /&lt;script&gt;/);
  assert.match(html("```\n- 箇条書きでない\n# 見出しでない\n```"), /<pre><code><span class="code-line">- 箇条書きでない/);
});

test("A: 前からの読み方は変えない(「・」の箇条書き・URL・番号・空行)", () => {
  assert.equal(html("・ 中点の項目"), "<ul><li>中点の項目</li></ul>");
  assert.equal(html("・空白の無い中点\n・二つ目"), "<ul><li>空白の無い中点</li><li>二つ目</li></ul>", "「・」は空白が無くても箇条書き");
  assert.match(html("見る https://example.com/x"), /<a href="https:\/\/example\.com\/x"/);
  assert.match(html("#616 を見る"), /^<p><span role="button" tabindex="0" class="task-ref"/);
  assert.match(html("段落1\n\n段落2"), /<p>段落1<\/p><span class="comment-para-gap"><\/span><p>段落2<\/p>/);
  assert.equal(html("2026年は*良い年*"), "<p>2026年は<em>良い年</em></p>");
});

test("A: 差し戻し・回答の札の後に箇条書きが続く時は、札を1行目にして箇条書きを読む(人間が続けての依頼で試した形)", () => {
  assert.equal(
    html("🔙 差し戻し: 1. test\n- [ ] test"),
    '<p>🔙 差し戻し:</p><ol><li>test</li></ol><ul class="md-tasks"><li class="md-task"><input type="checkbox" class="md-check" disabled="" readOnly="" aria-label="まだ"/>test</li></ul>'
  );
  assert.equal(html("💬 回答: - 一つ\n- 二つ\n(質問: どれ?)"), "<p>💬 回答:</p><ul><li>一つ</li><li>二つ</li></ul><p>(質問: どれ?)</p>");
  assert.match(html("🔙 差し戻し: > 引いた文"), /^<p>🔙 差し戻し:<\/p><blockquote>/);
  assert.match(html("🔙 差し戻し: ## 見出し"), /^<p>🔙 差し戻し:<\/p><p class="md-head md-h2">見出し/);
  assert.equal(html("🔙 差し戻し: 単価の根拠が無い"), "<p>🔙 差し戻し: 単価の根拠が無い</p>", "ふつうの文は1行のまま");
  assert.match(html("🔙 差し戻し: #616 を見る"), /^<p>🔙 差し戻し: <span role="button"/, "タスクの番号は見出しにしない");
  assert.equal(html("前置き: 1. 項目"), "<p>前置き: 1. 項目</p>", "札でない行は分けない");
});

// ---- D: 書式のボタン ----

const apply = (action: MdAction, value: string, start: number, end = start) => applyMd(action, value, start, end);

test("D: ボタンは7つ。名前を読み上げに使う", () => {
  assert.deepEqual(MD_BUTTONS.map((b) => b.action), ["bold", "bullet", "number", "check", "quote", "link", "code"]);
  assert.ok(MD_BUTTONS.every((b) => b.name && b.label));
});

test("D: 太字は選んだ所を挟む。何も選んでいなければ、記号の間にカーソルを置く", () => {
  assert.deepEqual(apply("bold", "買う物を書く", 0, 3), { value: "**買う物**を書く", start: 2, end: 5 });
  assert.deepEqual(apply("bold", "あいう", 3), { value: "あいう****", start: 5, end: 5 });
});

test("D: 箇条書き・番号・チェック・引用は、カーソルのある行の頭に付ける。もう一度押すと外す", () => {
  assert.deepEqual(apply("bullet", "一行目\n二行目", 5), { value: "一行目\n- 二行目", start: 9, end: 9 });
  assert.deepEqual(apply("bullet", "- 項目", 2), { value: "項目", start: 2, end: 2 });
  assert.deepEqual(apply("check", "", 0), { value: "- [ ] ", start: 6, end: 6 }, "空の欄でも書き始められる");
  assert.deepEqual(apply("quote", "引く", 1), { value: "> 引く", start: 4, end: 4 });
  assert.deepEqual(apply("quote", "> 引く", 1), { value: "引く", start: 2, end: 2 });
});

test("D: 何行か選ぶと、全部の行に付ける。番号は1から振る。空の行には付けない", () => {
  const v = "りんご\n\nみかん\nぶどう";
  assert.deepEqual(apply("number", v, 0, v.length), { value: "1. りんご\n\n2. みかん\n3. ぶどう", start: 0, end: 21 });
  assert.deepEqual(apply("bullet", "a\nb\n", 0, 4).value, "- a\n- b\n", "選んだ終わりが次の行の頭なら、その行は含めない");
  assert.equal(apply("bullet", "a\nb\nc", 0, 4).value, "- a\n- b\nc", "次の行に字が有っても、選んだ終わりが行の頭なら含めない");
});

test("D: 別の箇条書きの記号は付け替える(チェック ⇔ 記号 ⇔ 番号)", () => {
  assert.equal(apply("check", "- 項目", 0).value, "- [ ] 項目");
  assert.equal(apply("number", "- [x] 済み", 0).value, "1. 済み");
  assert.equal(apply("bullet", "3. 番号", 0).value, "- 番号");
  assert.equal(apply("bullet", "- [ ] チェック", 0).value, "- チェック", "チェック欄は記号の箇条書きとは別に数える");
  assert.equal(apply("quote", "- 項目", 0).value, "> - 項目", "引用は箇条書きを外さずに包む");
});

test("D: リンクは、文字を選べば URL の所を選び、URL を選べば名前の所にカーソルを置く", () => {
  const r = apply("link", "手順書を見る", 0, 3);
  assert.equal(r.value, "[手順書](https://)を見る");
  assert.equal(r.value.slice(r.start, r.end), "https://", "そのまま貼ると URL を書き換えられる");
  assert.deepEqual(apply("link", "https://example.com", 0, 19), { value: "[](https://example.com)", start: 1, end: 1 });
});

test("D: コードは1行なら `、何行かなら ``` で囲む。行の途中なら改行を足す", () => {
  assert.deepEqual(apply("code", "npm test を流す", 0, 8), { value: "`npm test` を流す", start: 1, end: 9 });
  const r = apply("code", "前の行\na\nb", 4, 7);
  assert.equal(r.value, "前の行\n```\na\nb\n```");
  assert.equal(r.value.slice(r.start, r.end), "a\nb");
  assert.equal(apply("code", "xa\nby", 1, 4).value, "x\n```\na\nb\n```\ny");
});

test("D: 選んだ所が欄の外を指していても、壊さない", () => {
  assert.equal(apply("bold", "abc", 10, 2).value, "ab**c**");
  assert.equal(apply("bullet", "abc", -5, -5).value, "- abc");
  assert.equal(apply("bold", "abc", -2, 1).value, "**a**bc", "始まりが欄の前を指す時は、欄の頭から");
});

test("AI への決まり: 効く書き方と、効かない書き方(HTML)を道具の説明に書く", () => {
  for (const w of ["**太字**", "「1. 」", "チェック欄", "「> 」", "[名前](URL)", "HTML"]) assert.ok(MD_HELP.includes(w), w);
});

/**
 * 手順の行の中の、リンクとコピーする物(#671)。
 * 人間は「登録手順はプレーンテキストだと使いづらい。コピーやリンクができるようにしてほしい」と言った。
 * 開く先は [名前](URL)、打つ物は ` で囲んで書く。画面は、押して開ける・押してコピーできる形で出す。
 * 字数は、画面に出る字で数える(URL と囲みの記号は数えない)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createStepProblems,
  shortUrl,
  STEP_GOOD,
  STEP_MAX_CHARS,
  STEP_MAX_RAW,
  STEP_RULES,
  STEP_RULES_BRIEF,
  STEPS_FIELD_HINT,
  stepParts,
  stepPlain,
  stepProblems,
  stepsPlain,
  stepsRejection,
  stepVisibleLength,
} from "../lib/stepRules";

test("行を分ける: 飾りの無い行は、文1つのまま", () => {
  assert.deepEqual(stepParts("届け先を入れて、「送る」を押す"), [{ kind: "text", text: "届け先を入れて、「送る」を押す" }]);
  assert.deepEqual(stepParts(""), []);
  // 番号(#605)は、文のまま渡す(画面が、タスクを開くリンクにする)
  assert.deepEqual(stepParts("タスク#605 の流れで会議をする"), [{ kind: "text", text: "タスク#605 の流れで会議をする" }]);
});

test("行を分ける: [名前](URL) は、名前のリンクにする。前後の文は、そのまま残す", () => {
  assert.deepEqual(stepParts("[A社の見本のページ](https://example.com/sample)を開き、「見本を頼む」を押す"), [
    { kind: "link", label: "A社の見本のページ", href: "https://example.com/sample" },
    { kind: "text", text: "を開き、「見本を頼む」を押す" },
  ]);
  // 1行に、2つ有ってもよい
  assert.deepEqual(stepParts("まず[A](http://a.example/x)、次に[B](https://b.example/y?z=1#top)を開く"), [
    { kind: "text", text: "まず" },
    { kind: "link", label: "A", href: "http://a.example/x" },
    { kind: "text", text: "、次に" },
    { kind: "link", label: "B", href: "https://b.example/y?z=1#top" },
    { kind: "text", text: "を開く" },
  ]);
  // URL の中の日本語と、1組の括弧は通す
  assert.deepEqual(stepParts("[東京の項](https://ja.wikipedia.org/wiki/東京_(曖昧さ回避))を読む"), [
    { kind: "link", label: "東京の項", href: "https://ja.wikipedia.org/wiki/東京_(曖昧さ回避)" },
    { kind: "text", text: "を読む" },
  ]);
  // 名前の前後の空白は落とす。名前が空白だけの時は、URL を短くした字を出す
  assert.deepEqual(stepParts("[ 見本 ](https://example.com/a)"), [{ kind: "link", label: "見本", href: "https://example.com/a" }]);
  assert.deepEqual(stepParts("[ ](https://example.com/a)"), [{ kind: "link", label: "example.com/a", href: "https://example.com/a" }]);
});

test("行を分ける: リンクにするのは http と https だけ。ほかの形は、文のまま出す", () => {
  for (const s of ["[押す](javascript:alert(1))", "[開く](data:text/html,x)", "[開く](/api/tasks)", "[開く](ftp://example.com/a)", "[開く](mailto:a@example.com)"]) {
    assert.deepEqual(stepParts(s), [{ kind: "text", text: s }], s);
  }
  // 空白の入った URL は、リンクにしない(中の URL だけが、そのままのリンクになる)
  const spaced = stepParts("[名前](https://example.com/a b)");
  assert.deepEqual(spaced.map((p) => p.kind), ["text", "link", "text"]);
  assert.equal(spaced[1].kind === "link" && spaced[1].href, "https://example.com/a");
});

test("行を分ける: そのまま書いた URL もリンクにする。半角の字だけを URL と読み、後ろの文と文末の点は入れない", () => {
  assert.deepEqual(stepParts("https://example.com/applyを開く"), [
    { kind: "link", label: "example.com/apply", href: "https://example.com/apply" },
    { kind: "text", text: "を開く" },
  ]);
  assert.deepEqual(stepParts("サイト(https://www.example.com/)を開く。"), [
    { kind: "text", text: "サイト(" },
    { kind: "link", label: "example.com", href: "https://www.example.com/" },
    { kind: "text", text: ")を開く。" },
  ]);
  assert.deepEqual(stepParts("See https://example.com/a.b, then stop."), [
    { kind: "text", text: "See " },
    { kind: "link", label: "example.com/a.b", href: "https://example.com/a.b" },
    { kind: "text", text: ", then stop." },
  ]);
  // 長い URL は、画面では切る。開く先は、切らない
  const long = `https://example.com/${"a".repeat(80)}`;
  const [part] = stepParts(long);
  assert.equal(part.kind === "link" && part.href, long);
  assert.equal(part.kind === "link" && [...part.label].length, 32);
  assert.equal(part.kind === "link" && part.label.endsWith("…"), true);
});

test("画面に出す URL: 頭の https:// と www. と、終わりの / を落とす。32字を超えたら切る", () => {
  assert.equal(shortUrl("https://www.example.com/"), "example.com");
  assert.equal(shortUrl("http://example.com/a/"), "example.com/a");
  assert.equal(shortUrl("https://sub.www.example.com/a"), "sub.www.example.com/a");
  assert.equal(shortUrl(`https://example.com/${"a".repeat(20)}`), `example.com/${"a".repeat(20)}`); // ちょうど32字
  assert.equal(shortUrl(`https://example.com/${"a".repeat(21)}`), `example.com/${"a".repeat(19)}…`);
});

test("行を分ける: ` で囲んだ物は、コピーする物にする。中の URL は、リンクにしない", () => {
  assert.deepEqual(stepParts("このタスクのコメントに `届いた` と書く"), [
    { kind: "text", text: "このタスクのコメントに " },
    { kind: "copy", text: "届いた" },
    { kind: "text", text: " と書く" },
  ]);
  assert.deepEqual(stepParts("Webhook URL に `https://example.com/tv/abc` を貼る"), [
    { kind: "text", text: "Webhook URL に " },
    { kind: "copy", text: "https://example.com/tv/abc" },
    { kind: "text", text: " を貼る" },
  ]);
  // 前後の空白は落とす。中が空白だけの時と、閉じていない時は、文のまま出す
  assert.deepEqual(stepParts("` fly deploy `を打つ"), [{ kind: "copy", text: "fly deploy" }, { kind: "text", text: "を打つ" }]);
  assert.deepEqual(stepParts("` ` を打つ"), [{ kind: "text", text: "` ` を打つ" }]);
  assert.deepEqual(stepParts("`閉じていない"), [{ kind: "text", text: "`閉じていない" }]);
  assert.deepEqual(stepParts("``"), [{ kind: "text", text: "``" }]);
});

test("字数: 画面に出る字で数える。リンクは名前だけ・コピーする物は中身だけ", () => {
  assert.equal(stepVisibleLength("届け先を入れる"), 7);
  assert.equal(stepVisibleLength("[見本](https://example.com/sample)を開く"), 5);
  assert.equal(stepVisibleLength("`届いた` と書く"), 7);
  assert.equal(stepVisibleLength("https://www.example.com/ を開く"), 11 + 4);
  assert.equal(stepVisibleLength("😀を[😀](https://example.com/)へ"), 4);
});

test("手順の形: URL の長さでは、はねない。名前と文で60字を超えたら、はねる", () => {
  const url = `https://example.com/${"a".repeat(200)}`;
  const label = "あ".repeat(STEP_MAX_CHARS - 3);
  assert.deepEqual(stepProblems([`[${label}](${url})を開く`]), []);
  const over = stepProblems([`[${label}あ](${url})を開く`]);
  assert.equal(over.length, 1);
  assert.match(over[0], /^1行目が長すぎます\(61字\)。1行は60字までです\(リンクの URL と、囲みの記号は数えない\)/);
  // コピーする物の囲みの記号も、数えない
  assert.deepEqual(stepProblems([`\`${"a".repeat(STEP_MAX_CHARS)}\``]), []);
  assert.equal(stepProblems([`\`${"a".repeat(STEP_MAX_CHARS + 1)}\``]).length, 1);
  // 良い例は、決まりを通る
  assert.deepEqual(stepProblems(STEP_GOOD), []);
  assert.deepEqual(createStepProblems({ actor: "ai:claude-code:test", assigneeType: "human", steps: STEP_GOOD }), []);
});

test("手順の形: 行の全部が400字を超える URL は、はねる。直し方を返す", () => {
  const fits = `[見本](https://example.com/${"a".repeat(STEP_MAX_RAW - 26)})`;
  assert.equal([...fits].length, STEP_MAX_RAW);
  assert.deepEqual(stepProblems([fits]), []);
  const over = stepProblems(["短い行", `[見本](https://example.com/${"a".repeat(STEP_MAX_RAW - 25)})`]);
  assert.equal(over.length, 1);
  assert.match(over[0], /^2行目の URL が長すぎます\(行の全部で401字\)。行の全部で400字までです。短い URL にするか、関連資料\(links\)に入れてください$/);
});

test("ふつうの文に戻す: リンクは「名前(URL)」、コピーする物は中身だけ。手順の全部は、番号つきで並べる", () => {
  assert.equal(stepPlain("[見本のページ](https://example.com/sample)を開く"), "見本のページ(https://example.com/sample)を開く");
  assert.equal(stepPlain("https://example.com/sample を開く"), "https://example.com/sample を開く");
  assert.equal(stepPlain("コメントに `届いた` と書く"), "コメントに 届いた と書く");
  assert.equal(stepPlain("タスク#605 を開く"), "タスク#605 を開く");
  assert.equal(
    stepsPlain(["[見本](https://example.com/s)を開く", "`届いた` と書く"]),
    "1. 見本(https://example.com/s)を開く\n2. 届いた と書く"
  );
  assert.equal(stepsPlain([]), "");
});

test("決まりの載せ方: リンクとコピーの書き方が、道具の説明・受け付けない時の文・引数の説明に入る", () => {
  const link = STEP_RULES.find((r) => r.includes("[開く先の名前](URL)"));
  const copy = STEP_RULES.find((r) => r.includes("` で囲む"));
  assert.ok(link && /リンクで書く/.test(link) && /名前を押すと開く/.test(link));
  assert.ok(copy && /人間が打つ物・貼る物/.test(copy) && /押すとコピーできる/.test(copy));
  for (const text of [STEP_RULES_BRIEF, stepsRejection(["x"])]) {
    assert.equal(text.includes(link), true);
    assert.equal(text.includes(copy), true);
  }
  assert.match(STEP_RULES_BRIEF, /1行は60字まで\(リンクの URL と、囲みの記号は数えない\)。頭の番号は付けない/);
  assert.match(STEPS_FIELD_HINT, /開く先は \[名前\]\(URL\) と書くとリンクになり、打つ物は ` で囲むとコピーの印が付く\(URL と囲みの記号は、字数に数えない。#671\)/);
  // 良い例は、リンクとコピーの形を1つずつ見せる
  assert.equal(STEP_GOOD.some((s) => stepParts(s).some((p) => p.kind === "link")), true);
  assert.equal(STEP_GOOD.some((s) => stepParts(s).some((p) => p.kind === "copy")), true);
});

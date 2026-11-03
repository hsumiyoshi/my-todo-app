/** #480 関連資料に説明を付ける。「[説明](パス/URL)」の1行と、説明・行き先の行き来 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatLink, parseLink } from "../lib/linkLabel";

test("parseLink: 説明を付けた行は説明と行き先に分け、説明の無い行は行き先だけ", () => {
  assert.deepEqual(parseLink("[見積書の控え](https://example.com/a)"), { label: "見積書の控え", target: "https://example.com/a" });
  assert.deepEqual(parseLink("https://example.com/a"), { label: null, target: "https://example.com/a" });
  // パスも同じ。空白を含むパスでも、括弧の中を行き先にする
  assert.deepEqual(parseLink("[議事録](C:\\Users\\me\\My Docs\\memo.txt)"), { label: "議事録", target: "C:\\Users\\me\\My Docs\\memo.txt" });
  // 行き先の中の「)」は、最後の「)」までを行き先にする
  assert.deepEqual(parseLink("[記事](https://ja.wikipedia.org/wiki/A_(B))"), { label: "記事", target: "https://ja.wikipedia.org/wiki/A_(B)" });
  // 前後の空白は落とす
  assert.deepEqual(parseLink("  [ 説明 ]( https://example.com )  "), { label: "説明", target: "https://example.com" });
});

test("parseLink: 形の崩れた行は、そのまま行き先として扱う(読めなくしない)", () => {
  for (const s of ["[説明]", "[説明]()", "[説明]( )", "[a]b](c)", "[](https://example.com)", "説明 https://example.com", "[a](b) c"]) {
    assert.deepEqual(parseLink(s), { label: null, target: s }, s);
  }
});

test("formatLink: 説明があれば「[説明](行き先)」、無ければ行き先だけ。説明の [ ] と改行は空白にする", () => {
  assert.equal(formatLink("見積書の控え", " https://example.com/a "), "[見積書の控え](https://example.com/a)");
  assert.equal(formatLink("  ", "https://example.com/a"), "https://example.com/a");
  assert.equal(formatLink("A [下書き]\n第2版", "/tmp/x"), "[A 下書き 第2版](/tmp/x)");
  // 作った行を読み直すと、同じ説明と行き先に戻る
  const line = formatLink("請求書 [11月]", "https://example.com/inv?id=1");
  assert.deepEqual(parseLink(line), { label: "請求書 11月", target: "https://example.com/inv?id=1" });
});

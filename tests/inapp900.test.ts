/**
 * #900: Claude のページ(claude.ai)は、iPhone のホーム画面アプリで、Safari に切り替えずアプリの上の簡易ブラウザで開く。
 * ほかの外のリンクは、今までどおり Safari で開く(簡易ブラウザはログインが別で、非公開のリポジトリが読めなかった)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { forceSafari, opensInApp, safariHref } from "../components/externalHref";

test("Claude のページだけ、ホーム画面アプリでそのまま開く。ほかは Safari で開く URL にする", () => {
  const art = "https://claude.ai/artifact/abc";
  assert.equal(safariHref(art, true), art);
  assert.equal(safariHref("https://www.claude.ai/x", true), "https://www.claude.ai/x", "claude.ai の下の場所も");
  assert.equal(safariHref("https://github.com/a/b", true), "x-safari-https://github.com/a/b");
  assert.equal(safariHref("https://claude.ai.example.com/x", true), "x-safari-https://claude.ai.example.com/x", "名前の似たほかの場所は Safari");
  assert.equal(safariHref("http://claude.ai/x", true), "x-safari-http://claude.ai/x", "https でない物は Safari");
  assert.equal(safariHref("https://github.com/a/b", false), "https://github.com/a/b", "ホーム画面アプリでなければ、そのまま");
  assert.equal(safariHref("/tasks/1", true), "/tasks/1", "アプリの中の道は、そのまま");
  assert.deepEqual([opensInApp(art), opensInApp("https://anthropic.com"), opensInApp("not a url")], [true, false, false]);
  assert.equal(forceSafari(art), "x-safari-https://claude.ai/artifact/abc");
});

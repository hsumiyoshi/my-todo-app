/**
 * #821: 依頼を待つ間の見張りの推奨の形を、start_session の道具の説明に書く(#814 の A)。
 * 事業AI が写して動かした時に分かった事(失敗で止まらない・持ち場が1つだけ・期限・控え)も、説明と見張りに入れる
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { WATCH_HELP } from "../lib/watchHelp";

const ROOT = path.resolve(__dirname, "..");

test("start_session の説明に、見張りの推奨の形を載せる", () => {
  const route = fs.readFileSync(path.join(ROOT, "app/api/mcp/route.ts"), "utf8");
  const at = route.indexOf('"start_session",');
  assert.ok(at > 0);
  assert.ok(route.slice(at, at + 2000).includes("WATCH_HELP"), "start_session の説明に足す");
});

test("推奨の形には、写す物・名前と持ち場の入れ方・比べる物・終了コード・起きない時を書く", () => {
  for (const w of [
    "scripts/queue-check.mjs",
    "scripts/queue-watch.sh",
    "TODO_ACTOR",
    "TODO_PROJECT",
    "カンマで区切る",
    "自分の報告やコメントでも起きてしまう",
    "10=",
    "0=",
    "20=",
    "30=",
    "期限が来ただけでは起きない",
    "控え(STATE)が無い最初の回",
    "peek: true",
    "写し直す",
  ])
    assert.ok(WATCH_HELP.includes(w), w);
});

test("見張りの説明書き(scripts の頭)にも、同じ終了コードと決まりがある", () => {
  const sh = fs.readFileSync(path.join(ROOT, "scripts/queue-watch.sh"), "utf8");
  for (const w of ["FAIL_MAX", "#   30 ", "期限が来ただけでは起きない", "控え(STATE)が無い最初の回"]) assert.ok(sh.includes(w), w);
  const check = fs.readFileSync(path.join(ROOT, "scripts/queue-check.mjs"), "utf8");
  assert.ok(check.includes("カンマで区切る"));
  // #906 の B1: 見張りは読んだ印を付けずにのぞく(付けると #879 の守りが1分で効かなくなる)
  assert.ok(check.includes('name: "start_session", arguments: { peek: true }'), "見張りは peek で呼ぶ");
  // サーバーは、peek の時に読んだ印を付けず、言葉の表と guide を省く(本物のサーバーでの確かめは画面のテスト pk906)
  const route = fs.readFileSync(path.join(ROOT, "app/api/mcp/route.ts"), "utf8");
  assert.ok(route.includes("if (!peek) markRead([...ip, ...rj, ...an, ...nr]"), "peek の時は読んだ印を付けない");
  assert.ok(route.includes("const glossary = peek ? null : sessionGlossary("), "peek の時は言葉の表を省く");
  assert.match(route, /\.\.\.\(peek\s*\? \{\}\s*: \{\s*guide:/, "peek の時は guide を省く");
});

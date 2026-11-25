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
  ])
    assert.ok(WATCH_HELP.includes(w), w);
});

test("見張りの説明書き(scripts の頭)にも、同じ終了コードと決まりがある", () => {
  const sh = fs.readFileSync(path.join(ROOT, "scripts/queue-watch.sh"), "utf8");
  for (const w of ["FAIL_MAX", "#   30 ", "期限が来ただけでは起きない", "控え(STATE)が無い最初の回"]) assert.ok(sh.includes(w), w);
  const check = fs.readFileSync(path.join(ROOT, "scripts/queue-check.mjs"), "utf8");
  assert.ok(check.includes("カンマで区切る"));
});

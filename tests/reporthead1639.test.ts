/**
 * #1639: 報告の頭だけを出す時の切り方。400字ちょうどで切り、表の途中で切れて「| 1/4〜3/25 |」と記号のまま出ていた
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { REPORT_HEAD, REPORT_REST_MIN, reportHead } from "../lib/reportHead";

const para = (n: number, c = "あ") => c.repeat(n);
const rows = (n: number) => ["| いつ | タスク |", "|---|---|", ...Array.from({ length: n }, (_, i) => `| ${i + 1}日 | ${para(20, "い")} |`)].join("\n");

test("短い報告は切らない。残りが少し(200字より短い)なら、切らずに全部出す", () => {
  const short = `${para(100)}\n${para(100)}`;
  assert.equal(reportHead(short), short);
  const almost = `${para(300)}\n${para(REPORT_HEAD + REPORT_REST_MIN - 302)}`;
  assert.equal(almost.length, REPORT_HEAD + REPORT_REST_MIN - 1);
  assert.equal(reportHead(almost), almost);
  // 1字長ければ切る
  assert.equal(reportHead(`${para(300)}\n${para(299)}`), para(300));
  // 切った残りが199字なら切らない
  const rest = `${para(REPORT_HEAD + 100)}\n${para(REPORT_REST_MIN - 1)}`;
  assert.equal(reportHead(rest), rest);
});

test("行の終わりで切る。目安の手前の、一番後ろの切れ目を使う", () => {
  const text = [para(150), para(150, "い"), para(150, "う"), para(300, "え")].join("\n");
  assert.equal(reportHead(text), [para(150), para(150, "い")].join("\n"));
});

test("表の途中では切らない", () => {
  // 表が目安をまたぐ: 表の前で切る
  const a = `${para(250)}\n\n${rows(12)}\n\n${para(300, "う")}`;
  assert.equal(reportHead(a), para(250));
  // 表の前が短すぎる: 表の終わりまで出す
  const b = `${para(50)}\n\n${rows(20)}\n\n${para(300, "う")}`;
  assert.equal(reportHead(b), `${para(50)}\n\n${rows(20)}`);
});

test("囲み(```)の途中と、見出しの直後では切らない", () => {
  const code = ["```", ...Array.from({ length: 20 }, () => para(30, "x")), "```"].join("\n");
  const a = `${para(50)}\n${code}\n${para(300, "う")}`;
  assert.equal(reportHead(a), `${para(50)}\n${code}`);
  const b = `${para(300)}\n\n## 次の話\n\n${para(500, "う")}`;
  assert.equal(reportHead(b), para(300), "見出しだけを最後に残さない");
});

test("切れ目の無い長い1行は、途中で切らずに全部出す", () => {
  const one = para(2000);
  assert.equal(reportHead(one), one);
});

/**
 * #464 写真の取り込みで、支払いの書類の金額は書き写す(人間が決めた)。カード番号・口座番号・パスワードは書き写さない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { CAPTURE_RULES, createCapture } from "../lib/attachments";
import { buildBriefing } from "../lib/briefing";

const jpeg = (n: number) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, n, 0xff, 0xd9]);

test("取り込みの作業指示書は、支払いの書類の金額を書き写す決まりになっている", () => {
  const { task } = createCapture({ note: "納付書", images: [{ data: jpeg(1), width: 1280, height: 1600 }] }, "human");
  const md = buildBriefing(task.id)?.markdown ?? "";
  assert.match(md, /支払いの書類\(納付書・請求書など\)の金額は、起票するタスクの説明に書き写す/);
  assert.match(md, /カード番号・口座番号・パスワードは書き写さない/);
  assert.doesNotMatch(md, /パスワード・金額は書き写さない/, "前の決まり(金額も書き写さない)は残さない");
  // MCP の get_attachments の説明も同じ決まりを使う
  assert.match(CAPTURE_RULES, /支払いの書類/);
});

// #576: 直している途中に取り込みを報告したら、人間に「作業中ならAIの番にすべき」と差し戻された
test("capture: 自分で続ける時は、作業が終わるまで取り込みを報告しないと決まりに書く", () => {
  assert.match(CAPTURE_RULES, /7\. 自分の担当で起票して自分で続ける時は、その作業が終わるまで取り込みを報告せず、作業中のまま持つ/);
});

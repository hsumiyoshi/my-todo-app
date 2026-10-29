/** #384 担当の付け替えを、履歴で誰にしたかまで言う(components/types.ts の describeUpdate) */
import { test } from "node:test";
import assert from "node:assert/strict";
import { describeAssignee, describeUpdate } from "../components/types";

test("担当の付け替えは、誰にしたかまで言う(「担当・担当AI」だけでは、AIに渡ったことに気づけなかった)", () => {
  // 呼び名を覚えていない端末では、セッション名で出す
  assert.equal(describeUpdate({ assigneeType: "ai", assigneeId: "claude-code:private" }), "担当をAI privateにした");
  assert.equal(describeUpdate({ assigneeType: "human", assigneeId: null }), "担当を自分に戻した");
  assert.equal(describeUpdate({ assigneeType: "ai", assigneeId: null }), "担当をAI(どれでも)にした");
  assert.equal(describeUpdate({ assigneeId: "claude-code:haruki" }), "担当をAI harukiにした", "AIから別のAIへ");
  assert.equal(describeUpdate({ assigneeId: null, reason: "auto_release" }), "担当AIの名指しを外した(共有プールへ戻した)");
});

test("ほかの欄と一緒の更新は、項目名に並べて最後に担当を言う。担当の無い更新はこれまでどおり", () => {
  assert.equal(describeUpdate({ priority: 1, assigneeType: "ai", assigneeId: "claude-code:private" }), "優先度・担当をAI privateにした");
  assert.equal(describeUpdate({ dueDate: "2026-11-06", scheduledDate: "2026-10-27" }), "締切・予定");
  assert.equal(describeUpdate({ timeBlockStart: "x", timeBlockEnd: "y" }), "時間枠");
  assert.equal(describeAssignee({ priority: 1 }), null);
});

/**
 * #906 の A4: 写真を添えた時の1行「📎 写真 1枚を添えました(get_attachments で from=1 から読む)」が、
 * 人間の画面にもそのまま出ていた。括弧の中は AI への読み方の案内なので、人間の画面では落とす。
 * 保存した文は変えない(AI は括弧の from から読む)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { attachmentNote } from "../lib/attachments";
import { hideAttachmentHint } from "../lib/attachmentNoteText";

test("attachmentNote が書く1行から、括弧だけを落とす", () => {
  const note = attachmentNote(2, 5);
  assert.equal(note, "📎 写真 2枚を添えました(get_attachments で from=5 から読む)", "AI には、今までどおり from を渡す");
  assert.equal(hideAttachmentHint(`色は青で\n\n${note}`), "色は青で\n\n📎 写真 2枚を添えました");
  assert.equal(hideAttachmentHint(`${attachmentNote(1, 1)} と ${attachmentNote(3, 2)}`), "📎 写真 1枚を添えました と 📎 写真 3枚を添えました", "何か所でも落とす");
});

test("ほかの括弧と、人間が書いた文は変えない", () => {
  for (const s of ["(get_attachments で from=1 から読む)", "写真 1枚を添えました(あとで)", "📎 写真 1枚を添えました(get_attachments で読む)"]) assert.equal(hideAttachmentHint(s), s);
});

test("人間の画面のコメントの部品と、続けての依頼の履歴で使う", () => {
  const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
  assert.match(read("components/CommentBody.tsx"), /splitLabel\(hideAttachmentHint\(text\)\)/);
  assert.match(read("components/CommentBody.tsx"), /splitTaskRefs\(hideAttachmentHint\(text\)\)/);
  for (const p of ["components/TaskDetail.tsx", "components/ActivityBell.tsx"]) assert.match(read(p), /hideAttachmentHint\(String\(detail\.reason\)\)/, p);
});

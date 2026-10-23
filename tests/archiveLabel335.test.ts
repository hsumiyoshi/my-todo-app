/**
 * #335 頭に記号を付けた「Archive する」の選択肢。
 * 「A. Archive する(推奨)」が質問の受付を通り、人間が選んでもタスクが片付かなかった
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ambiguousArchiveOption, createTask, getTask } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";

const AI1 = "ai:claude-code:t335";

test("頭に記号を付けた片付けの選択肢は、質問の受付で断る", () => {
  const t = createTask({ title: "335-ng", status: "todo", assigneeType: "ai" }, "human");
  for (const ng of [
    "A. Archive する(推奨)",
    "A. Archive する",
    "B) Archive する",
    "(A) Archive する",
    "【A】Archive する",
    "1. Archive する",
    "2) アーカイブする",
    "①Archive する",
    "Ａ．Archive する",
    "A: Archive する",
    "A案: Archive する",
    "案B: アーカイブしておく",
    "A このタスクをアーカイブする",
  ]) {
    assert.equal(ambiguousArchiveOption(ng), true, ng);
    assert.throws(() => askQuestion(t.id, "どうする?", [ng, "続ける"], AI1), /紛らわしい/, ng);
  }
});

test("記号付きでも、作業の中身・否定・ほかの選択肢は今まで通り通す", () => {
  const t = createTask({ title: "335-ok", status: "todo", assigneeType: "ai" }, "human");
  const ok = [
    "A. ログをアーカイブ形式で保存",
    "B. Archive しない",
    "1. 続ける",
    "A. Archive するファイルを選び直す",
    "2つ目をアーカイブする",
    "Archive する",
  ];
  for (const o of ok) assert.equal(ambiguousArchiveOption(o), false, o);
  const q = askQuestion(t.id, "どうする?", ok.slice(0, 3), AI1);
  assert.deepEqual(q.options, ok.slice(0, 3));
});

test("記号の無い「Archive する」なら、選ぶと片付く(#332 の聞き直し)", () => {
  const t = createTask({ title: "335-archive", status: "todo", assigneeType: "ai" }, "human");
  const q = askQuestion(t.id, "片付けますか?", ["Archive する", "続ける"], AI1);
  answerQuestion(q.id, "Archive する", "human");
  assert.equal(getTask(t.id)?.status, "archived");
});

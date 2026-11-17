/**
 * 書いて答える選択肢(#707)。「〜を書いて答える」のような選択肢を押すと、画面が書く欄を開く。
 * 回答は1行目に選択肢、2行目から書いた文。書かずに送ることもできる。
 * 片付け(「Archive する」)と担当を戻す(「自分でやる」)は、書いて答える選択肢に数えない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { isTakeBackAnswer, isWriteInOption, pickAnswerTarget, withWrittenText } from "../lib/answerTarget";
import { askQuestion, answerQuestion } from "../lib/questions";
import { createTask, getTask } from "../lib/tasks";

test("書いて答える選択肢を見分ける", () => {
  for (const o of [
    "別の置き場所を書いて答える",
    "直したい所を書いて回答する",
    "その他(書いて答える)",
    "日付を入力する",
    "理由を記入する",
    "別の案を教える",
    "自分で書く",
    "コメントで書く",
    "自由に答える",
    "金額は書いて伝える",
    "その他",
    "その他(具体的に)",
  ]) {
    assert.equal(isWriteInOption(o), true, o);
  }
  for (const o of [
    "作る(案のとおり)",
    "今の「作業中」で足りる",
    "Archive する",
    "自分でやる",
    "自分でやる(担当を戻す)",
    "続ける",
    "AIが書く",
    "AIに書いてもらう",
    "報告を書き直してほしい",
    "案に書いてある通りで良い",
    "書いた案で進める",
    // 「〜を書く」だけの物は、AIに書かせる選択肢がある(#693 の実例)ので、書く欄を開かない
    "報告にも金額を書く(口座・借入先・店名は書かない)",
    "金額は資料だけ(報告は割合と資料の場所)",
    "置き場所を書く",
    "その他の案で進める",
    "AIに入力してもらう",
  ]) {
    assert.equal(isWriteInOption(o), false, o);
  }
});

test("全角の英字と前後の空白は、見分けを変えない", () => {
  assert.equal(isWriteInOption("  理由を書いて答える  "), true);
  assert.equal(isWriteInOption("ＡＩに入力してもらう"), false, "全角の AI も、AIに書かせる選択肢と見る");
  assert.equal(isWriteInOption("その他（具体的に）"), true, "全角の括弧も同じに扱う");
});

test("答えの形: 1行目に選択肢、2行目から書いた文。書かなければ選択肢だけ", () => {
  assert.equal(withWrittenText("別の置き場所を書いて答える", "  サイドバーの下  "), "別の置き場所を書いて答える\nサイドバーの下");
  assert.equal(withWrittenText("別の置き場所を書いて答える", "1行目\n2行目"), "別の置き場所を書いて答える\n1行目\n2行目");
  assert.equal(withWrittenText("別の置き場所を書いて答える", "   "), "別の置き場所を書いて答える");
  assert.equal(withWrittenText("別の置き場所を書いて答える", ""), "別の置き場所を書いて答える");
});

test("書いた答えも、1行目の選択肢でどの質問への答えか分かる(コメント欄の回答先)", () => {
  const open = [
    { id: 1, options: ["はい", "いいえ"] },
    { id: 2, options: ["今のまま", "別の置き場所を書いて答える"] },
  ];
  assert.equal(pickAnswerTarget(open, withWrittenText("別の置き場所を書いて答える", "下の方"))?.id, 2);
  assert.equal(isTakeBackAnswer(withWrittenText("別の置き場所を書いて答える", "自分でやる")), false, "2行目の言葉で担当を戻さない");
});

test("台帳: 書いた答えはそのまま残り、片付けも担当の戻しも起きない", () => {
  const t = createTask({ title: "置き場所の相談", status: "todo", assigneeType: "ai", assigneeId: "claude-code:app-dev" }, "human");
  const q = askQuestion(t.id, "どこに置きますか", ["今のまま", "別の置き場所を書いて答える", "Archive する", "自分でやる"], "ai:claude-code:app-dev");
  const res = answerQuestion(q.id, withWrittenText("別の置き場所を書いて答える", "Archive する\n自分でやる"), "human");
  assert.equal(res.question.answer, "別の置き場所を書いて答える\nArchive する\n自分でやる");
  const after = getTask(t.id)!;
  assert.notEqual(after.status, "archived", "2行目の「Archive する」で片付けない");
  assert.equal(after.assigneeType, "ai", "2行目の「自分でやる」で担当を戻さない");
});

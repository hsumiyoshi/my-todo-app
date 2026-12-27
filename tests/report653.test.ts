/**
 * 報告の書き方の決まり(#653)。人間が「わかりやすい」と言った形を、MCP を使う AI が報告の前に読み、
 * 機械で確かめられる2つ(頭の「何の話か」と「あなたの分」)は、complete_task が確かめる
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTask } from "../lib/tasks";
import { buildBriefing } from "../lib/briefing";
import {
  REPORT_PART_LABEL,
  REPORT_RULES_ALWAYS,
  REPORT_REFUSED,
  REPORT_RULES_BRIEF,
  REPORT_RULES_DECIDING,
  REPORT_RULES_HANDS_ON,
  REPORT_TOPIC_LABEL,
  REPORT_TOPIC_WITHIN,
  reportProblems,
  reportRejection,
  reportRulesMarkdown,
} from "../lib/reportRules";

const SHORT = "## 何の話か\n止めてあった見張りを消す件です。消しました。\n\nあなたの分は、ありません。";

test("報告の形: 頭の「何の話か」と「あなたの分」の2つが有れば通す。短い報告でもよい", () => {
  assert.deepEqual(reportProblems(SHORT), []);
  // 人間の手が要る報告(見本の形)
  const hands = [
    "前の2回は、あなたが話の流れを覚えている前提で書いていました。書き直します。",
    "## 1. これは、何の話か",
    "- 盤面のページを、開くたびに最新にする話です",
    "## 2. なぜ、あなたの手が要るのか",
    "- 載せる命令は、あなたのパソコンからしか打てません",
    "## 3. あなたの分",
    "- 手順1: 黒い画面を開く",
  ].join("\n");
  assert.deepEqual(reportProblems(hands), []);
  // 前の空白は、頭の字数に数えない
  assert.deepEqual(reportProblems(`${" ".repeat(250)}\n${SHORT}  \n`), []);
});

test("報告の形: 足りない所を、直し方つきで返す", () => {
  // どちらも無い
  const both = reportProblems("直しました");
  assert.equal(both.length, 2);
  assert.match(both[0], /頭に「何の話か」が有りません/);
  assert.match(both[1], /「あなたの分」が有りません/);
  // 「あなたの分」だけ無い
  const noPart = reportProblems("何の話か: 見張りを消す件。消しました");
  assert.equal(noPart.length, 1);
  assert.match(noPart[0], /「あなたの分」が有りません.*無ければ「あなたの分は、ありません」と書いてください/);
  // 「何の話か」だけ無い
  const noTopic = reportProblems("消しました。あなたの分は、ありません");
  assert.equal(noTopic.length, 1);
  assert.match(noTopic[0], /頭に「何の話か」が有りません/);
});

test("報告の形: 「何の話か」は、頭の近くに書く。長い前置きの後ろでは、足りない事にする", () => {
  const pad = (n: number) => "あ".repeat(n);
  // 頭とみなすのは、初めの200字(短い前置きは置ける。長い前置きの後ろは、頭ではない)
  assert.equal(REPORT_TOPIC_WITHIN, 200);
  // 見出しの言葉が、頭から決めた字数の内に収まっていれば通す
  const edge = REPORT_TOPIC_WITHIN - REPORT_TOPIC_LABEL.length;
  assert.deepEqual(reportProblems(`${pad(edge)}${REPORT_TOPIC_LABEL}\n${REPORT_PART_LABEL}は、ありません`), []);
  // 1字でも後ろへ出たら、頭には無い事にする
  assert.equal(reportProblems(`${pad(edge + 1)}${REPORT_TOPIC_LABEL}\n${REPORT_PART_LABEL}は、ありません`).length, 1);
  // 「あなたの分」は、どこに有ってもよい
  assert.deepEqual(reportProblems(`${REPORT_TOPIC_LABEL}: 件名\n${pad(3000)}\n${REPORT_PART_LABEL}は、ありません`), []);
});

test("受け付けない時の文: 足りない所・書き直して呼び直す事・決まりの在りかを伝える", () => {
  const text = reportRejection(reportProblems("直しました"));
  assert.match(text, /^報告を受け付けませんでした/);
  assert.match(text, /タスクは作業中のままです/);
  assert.match(text, /書き直して、もう一度 complete_task を呼んでください/);
  assert.equal(text.split("\n").filter((l) => l.startsWith("- ")).length, 2);
  assert.match(text, /get_briefing の「報告の書き方」/);
});

test("決まりの載せ方: complete_task の説明と作業指示書に、人間が決めた決まりの全部が入る", () => {
  // どの報告にも要る7つ(#1742 で、表と題名の2つを足した)・人間の手が要る時の5つ・決めてもらう時の2つ
  assert.equal(REPORT_RULES_ALWAYS.length, 7);
  assert.equal(REPORT_RULES_DECIDING.length, 2);
  assert.equal(REPORT_RULES_HANDS_ON.length, 5);
  const md = reportRulesMarkdown();
  for (const rule of [...REPORT_RULES_ALWAYS, ...REPORT_RULES_HANDS_ON, ...REPORT_RULES_DECIDING, ...REPORT_REFUSED]) {
    assert.equal(REPORT_RULES_BRIEF.includes(rule), true, `説明に無い: ${rule}`);
    assert.equal(md.includes(rule), true, `作業指示書に無い: ${rule}`);
  }
  // 人間の言葉から書き出した要点
  for (const word of ["前のやり取りを覚えていない", "スマホで読む", "長さは問わない", "何の話か", "あなたの分", "なぜ、あなたの手が要るのか", "何が見えれば成功か", "終わると、何が出来るようになるか", "途中で止まった時", "心配しなくていい事", "やらなくていい事", "呼び名"]) {
    assert.equal(md.includes(word), true, `作業指示書に無い: ${word}`);
  }
  // 短い形でよい事と、受け付けない事も伝える
  for (const text of [REPORT_RULES_BRIEF, md]) {
    assert.match(text, /結果を伝えるだけの報告は、「何の話か」→ 結果 →「あなたの分は、ありません」の短い形でよい/);
    assert.match(text, /受け付けない/);
  }
  // 見出しは、人間が決めた事と、タスクの番号を示す
  assert.match(md, /^\n## 報告の書き方\(人間が決めた。#653\)\n/);
});

test("作業指示書: AI が着手の前に読む指示書の「進め方」の後ろに、報告の書き方が載る", () => {
  const t = createTask({ title: "見積りを返す", status: "todo", assigneeType: "ai" }, "human");
  const briefing = buildBriefing(t.id)!;
  const md = briefing.markdown;
  assert.equal(md.includes("## 報告の書き方(人間が決めた。#653)"), true);
  assert.equal(md.indexOf("## 進め方") < md.indexOf("## 報告の書き方"), true);
  for (const rule of REPORT_RULES_ALWAYS) assert.equal(md.includes(rule), true);
});

/**
 * #1742: 人間が答えやすい報告と質問にする決まり。何のため・決める事の背景・決めないとどうなるか・表の欄の長さを、道具で確かめる
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { composeReply, parseDecisions, readDecisions, type Decision } from "../lib/reportDecisions";
import {
  decisionProblems,
  PURPOSE_PROBLEM,
  QUESTION_RULES_BRIEF,
  questionRejection,
  REPORT_RULES_DECIDING,
  REPORT_RULES_DECISIONS,
  reportProblems,
  TABLE_CELL_MAX,
  tableProblems,
} from "../lib/reportRules";
import { tableCells } from "../lib/mdTable";

const parsed = (input: unknown): Decision[] => {
  const r = parseDecisions(input);
  assert.ok("decisions" in r, JSON.stringify(r));
  return r.decisions;
};
const D = { ask: "札の色は、どちらにするか", options: ["赤", "青"], background: "棚が2つに増え、色で分ける事になった", if_undecided: "月曜の貼り替えに間に合わない" };

test("決める事: 背景と、決めないとどうなるか を残し、記録から読み直せる", () => {
  const [d] = parsed([D]);
  assert.equal(d.background, D.background);
  assert.equal(d.undecided, D.if_undecided);
  assert.deepEqual(readDecisions(JSON.parse(JSON.stringify([d]))), [d]);
  // 前の記録(背景の無い物)も、今までどおり読める
  const old = { ask: "色", options: ["赤", "青"], pick: null, why: null };
  assert.deepEqual(readDecisions([old]), [old]);
  assert.deepEqual(readDecisions([{ ...old, background: 1, undecided: null }]), [old], "形の違う背景は捨てる");
  // AI へ返す短い返事は、変わらない
  assert.deepEqual(composeReply([d], [{ opt: 0 }]), composeReply([old as Decision].map((o) => ({ ...o, ask: D.ask })), [{ opt: 0 }]));
});

test("決める事: 背景は120字、決めないとどうなるかは80字まで", () => {
  assert.ok("decisions" in parseDecisions([{ ...D, background: "あ".repeat(120), if_undecided: "い".repeat(80) }]));
  assert.match((parseDecisions([{ ...D, background: "あ".repeat(121) }]) as { error: string }).error, /background は120字まで/);
  assert.match((parseDecisions([{ ...D, if_undecided: "い".repeat(81) }]) as { error: string }).error, /if_undecided は80字まで/);
});

test("決める事: 背景か、決めないとどうなるかが無ければ、どの決める事かを言って断る", () => {
  assert.deepEqual(decisionProblems(parsed([D])), []);
  assert.deepEqual(decisionProblems([]), []);
  const none = decisionProblems(parsed([D, { ask: "大きさは", options: ["大", "小"] }]));
  assert.equal(none.length, 2);
  assert.match(none[0], /^decisions の2つ目「大きさは」に、背景が有りません.*background に1行で/);
  assert.match(none[1], /^decisions の2つ目「大きさは」に、決めないとどうなるかが有りません.*if_undecided に1行で/);
});

test("決める事: 決めなくても何も起きない事は、聞かせない", () => {
  const ask = (if_undecided: string) => decisionProblems(parsed([{ ...D, if_undecided }]));
  for (const nothing of ["特になし", "とくに無い。", "何も起きない", "何も変わりません", "今は困らない", "影響はありません", "当面は問題ない", "なし"]) {
    assert.equal(ask(nothing).length, 1, nothing);
    assert.match(ask(nothing)[0], /決めなくても進む事です.*いつ決めるかだけを報告に書いてください/);
  }
  // 起きる事が書いてあれば通す
  for (const real of ["次の作業が止まる", "間に合わない", "見本を作れない", "値段が変わらないまま続く", "何も起きないまま、契約が切れる", "申し込みができない"]) {
    assert.deepEqual(ask(real), [], real);
  }
});

test("表: 1つの欄は30字まで。画面に出ない記号とリンクの先は数えず、区切りの行と ``` の中は見ない", () => {
  assert.equal(TABLE_CELL_MAX, 30);
  const table = (cell: string) => `| 名前 | 中身 |\n|---|---|\n| あ | ${cell} |`;
  assert.deepEqual(tableProblems(table("い".repeat(30))), []);
  const over = tableProblems(table("い".repeat(31)));
  assert.equal(over.length, 1);
  assert.match(over[0], /^表の欄が長すぎます\(30字を超えた欄が1個。例「い{20}…」\).*箇条書き/);
  assert.deepEqual(tableProblems(table(`**${"い".repeat(28)}** [図](https://example.com/${"a".repeat(80)})`)), []);
  assert.deepEqual(tableProblems(`|${"-".repeat(90)}|---|`), []);
  assert.deepEqual(tableProblems(`例です。\n\`\`\`\n${table("い".repeat(60))}\n\`\`\`\n終わり`), []);
  assert.deepEqual(tableProblems("い".repeat(200)), [], "表の外の長い文は見ない");
  // 何個あっても、いちばん長い物で1つだけ返す
  const two = tableProblems(`| ${"い".repeat(31)} | ${"う".repeat(40)} |`);
  assert.equal(two.length, 1);
  assert.match(two[0], /超えた欄が2個。例「う{20}…」/);
  assert.deepEqual(tableCells("前の文\n| a | **b** |\n|---|:--:|\n| c | `d` |"), ["a", "b", "c", "d"]);
});

test("表: 報告の形の確かめに入る。質問を断る時の文は、直す所と、呼び直す事を伝える", () => {
  const report = `## 何の話か\n棚の件です。\n\n| a | ${"い".repeat(31)} |\n\nあなたの分は、ありません。`;
  assert.equal(reportProblems(report).length, 1);
  const text = questionRejection([PURPOSE_PROBLEM]);
  assert.match(text, /^質問を受け付けませんでした.*もう一度 ask_human を呼んでください。\n- 何のためのタスクかが、まだどこにも有りません/);
});

test("決まりの載せ方: 質問の説明にも、背景と、今決めなくてよい事の決まりが載る", () => {
  for (const r of REPORT_RULES_DECIDING) assert.ok(QUESTION_RULES_BRIEF.includes(r), r);
  assert.match(QUESTION_RULES_BRIEF, /前のやり取りを覚えていない人間がスマホで読む前提/);
  assert.match(REPORT_RULES_DECISIONS, /background.*if_undecided/);
});

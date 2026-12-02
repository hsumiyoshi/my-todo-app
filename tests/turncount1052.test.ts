/**
 * #1052: あなたの番の数(/api/counts)を、AI の画面のタブと、質問の一覧に合わせる。
 * 答えの無いまま終わったタスク(done・archived)の質問は、一覧にも AI の画面にも出ない。数にも入れない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { tasks } from "../lib/schema";
import { createTask, updateTask } from "../lib/tasks";
import { askQuestion, listOpenQuestions, openQuestionTaskIds } from "../lib/questions";
import { aiFeedColumn } from "../lib/aiFeed";
import { yourTurnCounts } from "../lib/waitOn";
import { setAside } from "../lib/aside";

const ME = "claude-code:t1052";
const AI = `ai:${ME}`;
const mine = () => aiFeedColumn(ME, "数のAI").threads.filter((t) => ["ask", "review", "released"].includes(t.phase)).length;

function asked(title: string) {
  const t = createTask({ title, status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  updateTask(t.id, { status: "doing" }, AI);
  askQuestion(t.id, "何の話か: T1052 の件です。どちらにしますか", ["A", "B"], AI);
  return t;
}
/** 質問に答えないまま、タスクが終わった(どの道で終わっても、行の形は同じ) */
const closeWithoutAnswer = (id: string, status: "done" | "archived") =>
  getDb().update(tasks).set({ status }).where(eq(tasks.id, id)).run();

test("終わったタスクの質問は、あなたの番の数に入れない(一覧と AI の画面に合わせる)", () => {
  const before = yourTurnCounts().questions;
  const beforeMine = mine();
  const a = asked("T1052 答えの無いまま完了したタスク");
  const b = asked("T1052 答えの無いまま片付けたタスク");
  assert.equal(yourTurnCounts().questions, before + 2, "開いている間は数える");
  assert.equal(mine(), beforeMine + 2);
  closeWithoutAnswer(a.id, "done");
  closeWithoutAnswer(b.id, "archived");
  assert.equal(listOpenQuestions().some((q) => q.taskId === a.id || q.taskId === b.id), false, "一覧には出ない");
  assert.equal(mine(), beforeMine, "AI の画面のタブにも出ない");
  assert.equal(yourTurnCounts().questions, before, "数からも外れる");
});

test("あなたの番の数 = AI の画面のタブの数(質問・報告・しまった質問が混ざっても)", () => {
  const base = yourTurnCounts();
  const baseTotal = base.review + base.questions;
  const baseMine = mine();
  const open = asked("T1052 開いている質問");
  const put = asked("T1052 しまった質問");
  setAside(put.id, "human");
  const gone = asked("T1052 終わった質問");
  closeWithoutAnswer(gone.id, "done");
  const now = yourTurnCounts();
  assert.equal(now.review + now.questions - baseTotal, mine() - baseMine, "増えた数が同じ");
  assert.equal(mine() - baseMine, 1, "開いている質問だけが増える");
  assert.ok(openQuestionTaskIds().includes(open.id));
  assert.ok(openQuestionTaskIds().includes(put.id), "しまった質問は、質問としては開いたまま(数え分けは aside でする)");
  assert.equal(openQuestionTaskIds().includes(gone.id), false);
});

test("重ねた質問は、質問ごとに入る(前からの数え方)", () => {
  const before = yourTurnCounts().questions;
  const t = asked("T1052 重ねた質問");
  askQuestion(t.id, "何の話か: T1052 の続きです。もう1つ聞きます", ["はい", "いいえ"], AI);
  assert.equal(openQuestionTaskIds().filter((id) => id === t.id).length, 2);
  assert.equal(yourTurnCounts().questions, before + 2, "数も2つ増える");
});

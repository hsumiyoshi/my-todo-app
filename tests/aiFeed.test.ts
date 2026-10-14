/**
 * AI画面(#196): 呼び名での名指し、相談・調査の自動承認、AIごとのやりとりの一覧を固定する
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { addComment, completeTask, createTask, listUnreviewed, updateTask } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { aiMention, parseQuickInput } from "../lib/quickparse";
import { aiFeedColumn, feedAis, MAX_MESSAGES } from "../lib/aiFeed";

const BIZ = "claude-code:haruki";
const DEV = "claude-code:app-dev";
const ALIASES = { [BIZ]: "事業AI", [DEV]: "開発AI", "claude-code:private": "プライベートAI" };

test("@呼び名 で名指しする。末尾の AI を省いても、セッション名でもよい", () => {
  assert.equal(aiMention("@事業", ALIASES), BIZ);
  assert.equal(aiMention("@事業AI", ALIASES), BIZ);
  assert.equal(aiMention("@事業ai", ALIASES), BIZ);
  assert.equal(aiMention("@haruki", ALIASES), BIZ);
  assert.equal(aiMention("@プライベート", ALIASES), "claude-code:private");
  assert.equal(aiMention("@だれか", ALIASES), undefined);
  assert.equal(aiMention("@", ALIASES), undefined);

  const p = parseQuickInput("見積もりの相場を調べて @事業 #調査", "2031-03-12", ALIASES);
  assert.equal(p.title, "見積もりの相場を調べて");
  assert.equal(p.assigneeType, "ai");
  assert.equal(p.assigneeId, BIZ);
  assert.deepEqual(p.tags, ["調査"]);
  // 呼び名を渡さなければ、今までどおり題名に残す
  assert.equal(parseQuickInput("見積もり @事業", "2031-03-12").title, "見積もり @事業");
  // @ai は名指しなし(誰でも拾える)のまま
  const pool = parseQuickInput("見積もり @ai", "2031-03-12", ALIASES);
  assert.equal(pool.assigneeType, "ai");
  assert.equal(pool.assigneeId, undefined);
});

test("人間が #相談 #調査 で頼んだ物は、AIの完了で自動承認する", () => {
  const ask = createTask({ title: "保険の選び方を相談", status: "todo", assigneeType: "ai", assigneeId: BIZ, tags: ["相談"] }, "human");
  updateTask(ask.id, { status: "doing" }, `ai:${BIZ}`);
  const res = completeTask(ask.id, "おすすめはA。理由は…", `ai:${BIZ}`)!;
  assert.equal(res.autoApproved, true);
  assert.ok(!listUnreviewed().some((t) => t.id === ask.id));

  // タグの無い作業は、今までどおり人間が検収する
  const work = createTask({ title: "画面を直す", status: "todo", assigneeType: "ai", assigneeId: DEV }, "human");
  updateTask(work.id, { status: "doing" }, `ai:${DEV}`);
  assert.equal(completeTask(work.id, "直した", `ai:${DEV}`)?.autoApproved, false);

  // AIが自分で #調査 を付けて起票した物は、人間が一度は中身を見る
  const own = createTask({ title: "AIが自分で決めた調査", status: "todo", assigneeType: "ai", assigneeId: DEV, tags: ["調査"] }, `ai:${DEV}`);
  updateTask(own.id, { status: "doing" }, `ai:${DEV}`);
  assert.equal(completeTask(own.id, "調べた", `ai:${DEV}`)?.autoApproved, false);
});

test("作業中に人間が書いた指示に返さないまま完了した相談は、自動承認しない", () => {
  const ask = createTask({ title: "旅程を相談", status: "todo", assigneeType: "ai", assigneeId: BIZ, tags: ["相談"] }, "human");
  updateTask(ask.id, { status: "doing" }, `ai:${BIZ}`);
  addComment(ask.id, "ホテルは駅の近くで", "human");
  const res = completeTask(ask.id, "案を出した", `ai:${BIZ}`)!;
  assert.equal(res.autoApproved, false);
  assert.match(res.manualReviewReason ?? "", /返事が無いまま/);
});

test("AIの列: 人間の依頼・AIのコメント・質問を古い順に並べ、他のAIの物は入れない", () => {
  const req = createTask(
    { title: "競合の料金を調べて", description: "3社くらい", status: "todo", assigneeType: "ai", assigneeId: BIZ, tags: ["調査"] },
    "human"
  );
  addComment(req.id, "調べ始めました", `ai:${BIZ}`);
  askQuestion(req.id, "個人向けと法人向けのどちら?", ["個人", "法人"], `ai:${BIZ}`);
  const other = createTask({ title: "開発AIへの依頼", status: "todo", assigneeType: "ai", assigneeId: DEV }, "human");

  const col = aiFeedColumn(BIZ, "事業AI");
  const th = col.threads.find((t) => t.task.id === req.id)!;
  assert.ok(th, "依頼が事業AIの列にある");
  assert.ok(!col.threads.some((t) => t.task.id === other.id), "開発AIへの依頼は入らない");
  assert.deepEqual(
    th.messages.map((m) => m.kind),
    ["request", "comment", "question"]
  );
  assert.equal(th.messages[0].text, "競合の料金を調べて\n\n3社くらい");
  assert.deepEqual(th.messages[2].question?.options, ["個人", "法人"]);
  assert.equal(th.openQuestionId, th.messages[2].question?.id);
  assert.ok(th.lastAiAt);
});

test("AIの列: 回答は質問に添えて出し、回答のコメントは別に並べない", () => {
  const t = createTask({ title: "どちらにする?", status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  const q = askQuestion(t.id, "AとBのどちら?", ["A", "B"], `ai:${BIZ}`);
  answerQuestion(q.id, "A", "human");
  const th = aiFeedColumn(BIZ, "事業AI").threads.find((x) => x.task.id === t.id)!;
  assert.deepEqual(
    th.messages.map((m) => m.kind),
    ["request", "question"]
  );
  assert.equal(th.messages[1].question?.answer, "A");
  assert.equal(th.openQuestionId, null);
});

test("AIの列: 完了報告と検収待ちを示す。古いやりとりは数だけ返す", () => {
  const t = createTask({ title: "レビューして", status: "todo", assigneeType: "ai", assigneeId: DEV }, "human");
  for (let i = 0; i < MAX_MESSAGES + 2; i++) addComment(t.id, `途中経過 ${i}`, `ai:${DEV}`);
  updateTask(t.id, { status: "doing" }, `ai:${DEV}`);
  completeTask(t.id, "見た。直す所は2つ", `ai:${DEV}`);
  const th = aiFeedColumn(DEV, "開発AI").threads.find((x) => x.task.id === t.id)!;
  assert.equal(th.messages.length, MAX_MESSAGES);
  assert.equal(th.messages[th.messages.length - 1].kind, "report");
  assert.match(th.messages[th.messages.length - 1].text, /直す所は2つ/);
  assert.ok(th.earlier > 0);
  assert.equal(th.needsReview, true);
});

test("AIの列: Archive した物は出さない", () => {
  const t = createTask({ title: "やめた依頼", status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  updateTask(t.id, { status: "archived" }, "human");
  assert.ok(!aiFeedColumn(BIZ, "事業AI").threads.some((x) => x.task.id === t.id));
});

test("AIの並びは 事業・プライベート・開発 の順", () => {
  assert.deepEqual(
    feedAis().map((a) => a.id),
    [BIZ, "claude-code:private", DEV]
  );
});

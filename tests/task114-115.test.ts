/**
 * #114 AIの要約・現状(set_ai_digest)と、#115 AIの返信の通知の判定を固定する
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { addComment, addNote, claimTask, createTask, getTask, humanAwaitsReply, isPlaceholderTitle, setAiDigest, updateTask } from "../lib/tasks";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog } from "../lib/schema";
import { answerQuestion, askQuestion } from "../lib/questions";
import { buildBriefing } from "../lib/briefing";

const AI1 = "ai:claude-code:t114a";
const AI2 = "ai:claude-code:t114b";

test("#114 AIは要約・現状を3行まで保て、人間の題名と説明は変わらない", () => {
  const t = createTask({ title: "あとでよむ", description: "https://example.com/a", status: "todo", assigneeType: "ai" }, "human");
  const r = setAiDigest(t.id, "生成AIの価格競争の記事。要点は3つ\n2行目\n3行目", AI1)!;
  assert.equal(r.aiDigest, "生成AIの価格競争の記事。要点は3つ\n2行目\n3行目");
  assert.ok(r.aiDigestAt);
  const now = getTask(t.id)!;
  assert.equal(now.title, "あとでよむ");
  assert.equal(now.description, "https://example.com/a");
});

test("#114 要約の書き換えでは更新日時を動かさない(停滞の判定を延ばさない)", () => {
  const t = createTask({ title: "事業", status: "todo", assigneeType: "ai" }, "human");
  const before = getTask(t.id)!.updatedAt;
  setAiDigest(t.id, "現状1行", AI1);
  assert.equal(getTask(t.id)!.updatedAt, before);
});

test("#114 4行以上・1行101字以上・人間からの書き換えは断る。空文字で消せる", () => {
  const t = createTask({ title: "あとで読んでおいて", status: "todo", assigneeType: "ai" }, "human");
  assert.throws(() => setAiDigest(t.id, "1\n2\n3\n4", AI1), /3行まで/);
  assert.throws(() => setAiDigest(t.id, "あ".repeat(101), AI1), /100字まで/);
  assert.throws(() => setAiDigest(t.id, "人間が書く", "human"), /AI だけ/);
  setAiDigest(t.id, "要約", AI1);
  const cleared = setAiDigest(t.id, "  \n ", AI1)!;
  assert.equal(cleared.aiDigest, null);
  assert.equal(cleared.aiDigestAt, null);
});

test("#114 他のAIが作業中のタスクの要約は書き換えない", () => {
  const t = createTask({ title: "占有中", status: "todo", assigneeType: "ai" }, "human");
  claimTask(t.id, AI2);
  assert.throws(() => setAiDigest(t.id, "横から", AI1));
});

test("#114 作業指示書に要約・現状を出す", () => {
  const t = createTask({ title: "あとでよむ", status: "todo", assigneeType: "ai" }, "human");
  setAiDigest(t.id, "記事の要約", AI1);
  assert.match(buildBriefing(t.id)!.markdown, /AIの要約・現状[\s\S]*記事の要約/);
});

test("#115 人間のコメントの後のAIの発言は、通知の対象にする。続けて書いた2通目以降も(#278)", () => {
  const t = createTask({ title: "返信", status: "todo", assigneeType: "ai" }, "human");
  addComment(t.id, "これ調べて", "human");
  assert.equal(humanAwaitsReply(t.id), true);
  addNote(t.id, "📅 予定日を変えた", "human");
  assert.equal(humanAwaitsReply(t.id), true, "定型記録は飛ばす");
  addComment(t.id, "調べ始めました", AI1);
  assert.equal(humanAwaitsReply(t.id), true, "AIが返した後も、人間がまた書くまで対象にする");
  addComment(t.id, "【回答】Aです", AI1);
  assert.equal(humanAwaitsReply(t.id), true);
});

test("#115 選択肢を選んだだけの回答の後と、人間が書いていないタスクでは通知の対象にしない", () => {
  const t = createTask({ title: "回答", status: "todo", assigneeType: "ai" }, "human");
  assert.equal(humanAwaitsReply(t.id), false);
  const q = askQuestion(t.id, "形式は?", ["CSV", "JSON"], AI1);
  answerQuestion(q.id, "CSV", "human");
  assert.equal(humanAwaitsReply(t.id), false);
});

test("#278 回答欄に自分で書いた文(選択肢以外)の後のAIの発言は、通知の対象にする", () => {
  const t = createTask({ title: "回答欄の問い", status: "todo", assigneeType: "ai" }, "human");
  const q = askQuestion(t.id, "どの方法にしますか", ["A. 外部の字幕サービス", "B. 自前のパソコン"], AI1);
  answerQuestion(q.id, "今日はできないかも。今後も続けるなら自前のパソコンがいいか", "human");
  assert.equal(humanAwaitsReply(t.id), true);
  addComment(t.id, "途中の結果です", AI1);
  addComment(t.id, "【回答】自前のパソコンがおすすめです", AI1);
  assert.equal(humanAwaitsReply(t.id), true, "途中の結果の後の答えも知らせる");
});

test("#114 仮の題名(「あとでよむ」系・URLだけ)を見分ける", () => {
  for (const t of ["あとでよむ", "あとで読んでおいて", "後で読む。", "あとで見ておいて", "読んでおいて", "これあとで読む", "https://example.com/a?b=1"]) {
    assert.equal(isPlaceholderTitle(t), true, t);
  }
  for (const t of ["あとでよむ記事を整理する", "請求書を作る", "読む: 価格競争の記事", "https://example.com を見て感想を書く"]) {
    assert.equal(isPlaceholderTitle(t), false, t);
  }
});

test("#114 人間が付けた仮の題名は、AIが中身から付け直せる。元の題名を履歴に残す", () => {
  const t = createTask({ title: "あとでよむ", description: "https://example.com/a", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { title: "読む: 生成AIの価格競争の記事" }, AI1);
  assert.equal(getTask(t.id)!.title, "読む: 生成AIの価格競争の記事");
  const notes = getDb().select().from(activityLog).where(eq(activityLog.taskId, t.id)).all().filter((l) => (l.detail ?? "").includes("付け直した"));
  assert.equal(notes.length, 1);
  assert.match(notes[0].detail ?? "", /「あとでよむ」から/);
});

test("#114 付け直した後の題名や、普通の題名は、今どおりAIが変えられない", () => {
  const t = createTask({ title: "あとでよむ", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { title: "読む: 記事A" }, AI1);
  assert.throws(() => updateTask(t.id, { title: "読む: 記事B" }, AI1), /タイトルは変えられません/);
  const u = createTask({ title: "請求書を作る", status: "todo", assigneeType: "ai" }, "human");
  assert.throws(() => updateTask(u.id, { title: "請求書を送る" }, AI1), /タイトルは変えられません/);
});

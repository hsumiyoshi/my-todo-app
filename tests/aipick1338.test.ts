/**
 * #1338: 質問に「AI の案」の欄を足す。人間は #1334 で「AAAでいい」と決めた(1A = 開発AI に欄を足してもらう)。
 * 前は AI が選択肢の文に「(勧め)」と書いていて、付け忘れと案の無い質問の区別がつかなかった。
 * 欄にすると、人間は印と訳を見て押し、クローン(#1261)と各AIは、案と人間の答えの差を数えられる
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { createTask, getTask, ValidationError } from "../lib/tasks";
import { AI_PICK_REASON_MAX, answerIsOption, answerQuestion, askQuestion, listOpenQuestions, questionsForTask } from "../lib/questions";
import { aiFeedColumn } from "../lib/aiFeed";
import { draftTargets, recentHumanAnswers } from "../lib/clone/drafts";
import { draftsContext } from "../lib/clone/run";
import { POST as questionsPost } from "../app/api/questions/route";

const AI = "ai:claude-code:app-dev";
const throwsWith = (fn: () => unknown, re: RegExp) => assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));
const newTask = (title: string) => createTask({ title, status: "todo", assigneeType: "ai" }, AI);
const OPTS = ["窓口で出す", "郵送で出す", "別の出し方を書いて答える"];

test("案と訳を付けると、質問に残る。答えるまでは当たり外れを出さない", () => {
  const t = newTask("P1338 出し方");
  const q = askQuestion(t.id, "どちらで出しますか", OPTS, AI, { recommended: "  郵送で出す ", recommendedReason: "  締切まで5日あり、窓口は平日しか開いていないため  " });
  assert.equal(q.aiPick, "郵送で出す");
  assert.equal(q.aiPickReason, "締切まで5日あり、窓口は平日しか開いていないため");
  assert.equal(q.aiPickHit, undefined, "答える前は当たり外れを出さない");
  const open = listOpenQuestions().find((x) => x.id === q.id)!;
  assert.equal(open.aiPick, "郵送で出す", "質問箱の一覧にも出る");
  assert.equal(questionsForTask(t.id)[0].aiPickReason, "締切まで5日あり、窓口は平日しか開いていないため", "タスクの窓にも出る");
});

test("案どおりに答えたら当たり、違う答えなら外れ。書いて答える選択肢は1行目で比べる", () => {
  const same = newTask("P1338 当たり");
  const q1 = askQuestion(same.id, "どちらで出しますか", OPTS, AI, { recommended: "郵送で出す", recommendedReason: "早いため" });
  assert.equal(answerQuestion(q1.id, "郵送で出す", "human").question.aiPickHit, true);

  const other = newTask("P1338 外れ");
  const q2 = askQuestion(other.id, "どちらで出しますか", OPTS, AI, { recommended: "郵送で出す", recommendedReason: "早いため" });
  assert.equal(answerQuestion(q2.id, "窓口で出す", "human").question.aiPickHit, false);

  const free = newTask("P1338 自由に書いた");
  const q3 = askQuestion(free.id, "どちらで出しますか", OPTS, AI, { recommended: "郵送で出す", recommendedReason: "早いため" });
  assert.equal(answerQuestion(q3.id, "郵送で出す と思ったが、持って行く", "human").question.aiPickHit, false, "選択肢の文で始まるだけの自由な答えは、外れ");

  const writeIn = newTask("P1338 書いて答える");
  const q4 = askQuestion(writeIn.id, "どちらで出しますか", OPTS, AI, { recommended: "別の出し方を書いて答える", recommendedReason: "どちらも合わないため" });
  assert.equal(answerQuestion(q4.id, "別の出し方を書いて答える\n電子申請で出す", "human").question.aiPickHit, true);

  assert.equal(answerIsOption("A\n書いた文", "A"), true);
  assert.equal(answerIsOption("AB", "A"), false);
  assert.equal(answerIsOption("A", "A"), true);
});

test("案は任意。付けなければ欄は空で、答えても当たり外れを出さない", () => {
  const t = newTask("P1338 案なし");
  const q = askQuestion(t.id, "どちらで出しますか", OPTS, AI);
  assert.equal(q.aiPick, null);
  assert.equal(q.aiPickReason, null);
  assert.equal(answerQuestion(q.id, "窓口で出す", "human").question.aiPickHit, undefined);
  const blank = newTask("P1338 空の案");
  assert.equal(askQuestion(blank.id, "どちらで出しますか", OPTS, AI, { recommended: "  ", recommendedReason: "  " }).aiPick, null, "空白だけなら、付けない扱い");
});

test("選択肢に無い案・選択肢の無い質問・番号・訳だけ・案だけ・長い訳・改行は断る。断った時はタスクを判断待ちにしない", () => {
  const t = newTask("P1338 断る");
  throwsWith(() => askQuestion(t.id, "質問です", OPTS, AI, { recommended: "持って行く", recommendedReason: "早い" }), /options にありません/);
  throwsWith(() => askQuestion(t.id, "質問です", undefined, AI, { recommended: "郵送で出す", recommendedReason: "早い" }), /選択肢\(options\)のある質問/);
  throwsWith(() => askQuestion(t.id, "質問です", [], AI, { recommended: "郵送で出す", recommendedReason: "早い" }), /選択肢\(options\)のある質問/);
  throwsWith(() => askQuestion(t.id, "質問です", OPTS, AI, { recommended: 2, recommendedReason: "番号で送った" }), /番号ではなく文で/);
  throwsWith(() => askQuestion(t.id, "質問です", OPTS, AI, { recommendedReason: "訳だけ" }), /recommended には/);
  throwsWith(() => askQuestion(t.id, "質問です", OPTS, AI, { recommended: "郵送で出す" }), /recommended_reason に/);
  throwsWith(() => askQuestion(t.id, "質問です", OPTS, AI, { recommended: "郵送で出す", recommendedReason: "あ".repeat(AI_PICK_REASON_MAX + 1) }), /改行なしの120字まで/);
  throwsWith(() => askQuestion(t.id, "質問です", OPTS, AI, { recommended: "郵送で出す", recommendedReason: "1行目\n2行目" }), /改行なし/);
  assert.equal(getTask(t.id)!.status, "todo", "断った時は判断待ちにしない");
  assert.equal(questionsForTask(t.id).length, 0, "断った時は質問を残さない");
  const edge = askQuestion(t.id, "質問です", OPTS, AI, { recommended: "郵送で出す", recommendedReason: "あ".repeat(AI_PICK_REASON_MAX) });
  assert.equal(edge.aiPickReason?.length, AI_PICK_REASON_MAX, "上限ちょうどは通す");
});

test("選択肢の前後に空白があっても、案は空白を除いた文で選べる。残すのは選択肢の文そのまま", () => {
  const t = newTask("P1338 空白");
  const q = askQuestion(t.id, "どちらで出しますか", [" 窓口で出す ", "郵送で出す"], AI, { recommended: "窓口で出す", recommendedReason: "早いため" });
  assert.equal(q.aiPick, " 窓口で出す ", "押した時の答えと比べられるように、選択肢の文そのままで残す");
  assert.equal(answerQuestion(q.id, " 窓口で出す ", "human").question.aiPickHit, true);
});

test("道具の口(REST)でも、MCP と同じ名前で受ける", async () => {
  process.env.API_TOKEN = "ap-1338";
  try {
    const t = newTask("P1338 REST");
    const post = (body: Record<string, unknown>) =>
      questionsPost(
        new NextRequest("http://localhost/api/questions", {
          method: "POST",
          headers: { authorization: "Bearer ap-1338", "x-actor-id": "claude-code:app-dev", "content-type": "application/json" },
          body: JSON.stringify(body),
        })
      );
    const bad = await post({ taskId: t.id, text: "質問", options: OPTS, recommended: "郵送で出す" });
    assert.equal(bad.status, 400);
    const ok = await post({ taskId: t.id, text: "質問", options: OPTS, recommended: "郵送で出す", recommended_reason: "早いため" });
    assert.equal(ok.status, 201);
    const q = ((await ok.json()) as { question: { aiPick: string; aiPickReason: string } }).question;
    assert.deepEqual([q.aiPick, q.aiPickReason], ["郵送で出す", "早いため"]);
  } finally {
    delete process.env.API_TOKEN;
  }
});

test("AI の画面の質問にも、案と訳を渡す", () => {
  const t = newTask("P1338 AI の画面");
  const q = askQuestion(t.id, "どちらで出しますか", OPTS, AI, { recommended: "窓口で出す", recommendedReason: "その場で確かめられるため" });
  const col = aiFeedColumn("claude-code:app-dev", "開発AI");
  const msg = col.threads.flatMap((th) => th.messages).find((m) => m.question?.id === q.id);
  assert.ok(msg, "質問が AI の画面に出る");
  assert.deepEqual([msg!.question!.aiPick, msg!.question!.aiPickReason], ["窓口で出す", "その場で確かめられるため"]);
});

test("クローンは、下書きを作る時に AI の案を読み、前の答えでは案どおりか違ったかを読む", () => {
  const t = newTask("P1338 クローン");
  const q = askQuestion(t.id, "クローンが読む質問", ["A する", "B する"], AI, { recommended: "B する", recommendedReason: "前に B で決めたため" });
  const target = draftTargets(100).find((x) => x.target === "question" && x.id === q.id)!;
  assert.deepEqual([target.aiPick, target.aiPickReason], ["B する", "前に B で決めたため"]);
  const ctx = draftsContext(new Date(), "hourly", [target]);
  assert.match(ctx, /質問した AI の案: 「B する」\(前に B で決めたため\)/);

  answerQuestion(q.id, "A する", "human");
  const t2 = newTask("P1338 クローン 当たり");
  const q2 = askQuestion(t2.id, "クローンが読む2つ目の質問", ["A する", "B する"], AI, { recommended: "A する", recommendedReason: "簡単なため" });
  answerQuestion(q2.id, "A する", "human");
  const past = recentHumanAnswers(50);
  assert.equal(past.find((a) => a.question === "クローンが読む質問")!.aiPick, "B する");
  const ctx2 = draftsContext(new Date(), "hourly", []);
  assert.match(ctx2, /「クローンが読む質問」 → 「A する」\(AI の案「B する」と違う\)/);
  assert.match(ctx2, /「クローンが読む2つ目の質問」 → 「A する」\(AI の案「A する」どおり\)/);
});

test("3つの画面(質問箱・タスクの窓・AI の画面)が、案の1行と選択肢の印を出す", () => {
  for (const f of ["components/QuestionBell.tsx", "components/TaskDetail.tsx", "components/AiView.tsx"]) {
    const src = fs.readFileSync(path.join(process.cwd(), f), "utf8");
    assert.match(src, /<AiPickLine /, `${f} に案の1行`);
    assert.match(src, /<AiPickMark /, `${f} に選択肢の印`);
  }
  const mcp = fs.readFileSync(path.join(process.cwd(), "app/api/mcp/route.ts"), "utf8");
  assert.match(mcp, /recommended: z/);
  assert.match(mcp, /recommended_reason: z/);
});

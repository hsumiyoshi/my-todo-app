/**
 * AI画面(#196): 呼び名での名指し、相談・調査の報告(#268 で自動承認をやめた)、AIごとのやりとりの一覧を固定する
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { addComment, claimTask, completeTask, createTask, listUnreviewed, logActivity, reviewTask, SYSTEM_ACTOR, updateTask } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { aiMention, parseQuickInput } from "../lib/quickparse";
import { aiFeed, aiFeedColumn, feedAis, MAX_MESSAGES, MAX_THREADS } from "../lib/aiFeed";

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
  assert.equal(aiMention("＠事業", ALIASES), BIZ);
  assert.equal(aiMention("@開発AI。", ALIASES), DEV);
  assert.equal(aiMention("@事業、", ALIASES), BIZ);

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

test("#相談 #調査 の答えも自動承認しない。人間が「完了にする」「取り下げる」を選ぶまで報告として残る(#268)", () => {
  const ask = createTask({ title: "保険の選び方を相談", status: "todo", assigneeType: "ai", assigneeId: BIZ, tags: ["相談"] }, "human");
  updateTask(ask.id, { status: "doing" }, `ai:${BIZ}`);
  const res = completeTask(ask.id, "おすすめはA。理由は…", `ai:${BIZ}`)!;
  assert.equal(res.task.reviewedAt, null);
  assert.ok(listUnreviewed().some((t) => t.id === ask.id));
  reviewTask(ask.id, "approve", undefined, "human");
  assert.ok(!listUnreviewed().some((t) => t.id === ask.id));

  // タグの無い作業も同じ
  const work = createTask({ title: "画面を直す", status: "todo", assigneeType: "ai", assigneeId: DEV }, "human");
  updateTask(work.id, { status: "doing" }, `ai:${DEV}`);
  assert.equal(completeTask(work.id, "直した", `ai:${DEV}`)?.task.reviewedAt, null);

  // 取り下げると、完了にせず Archive へ片付け、人間の番から外す
  assert.equal(reviewTask(work.id, "withdraw", undefined, "human")?.status, "archived");
  assert.ok(!listUnreviewed().some((t) => t.id === work.id));
});

test("AIは 相談・調査 のタグを自分で付けられない(付けると検収を飛ばせた)", () => {
  const work = createTask({ title: "画面を直す(タグなし)", status: "todo", assigneeType: "ai", assigneeId: DEV }, "human");
  updateTask(work.id, { status: "doing" }, `ai:${DEV}`);
  assert.throws(() => updateTask(work.id, { tags: ["相談"] }, `ai:${DEV}`), /人間が付けます/);
  assert.throws(() => completeTask(work.id, "やった", `ai:${DEV}`, { fields: { tags: ["調査"] } }), /人間が付けます/);
  // ほかのタグは今までどおり付けられる。人間が付けた相談のタグを残したままの更新も通る
  updateTask(work.id, { tags: ["UI"] }, `ai:${DEV}`);
  const ask = createTask({ title: "相談(人間がタグ)", status: "todo", assigneeType: "ai", assigneeId: BIZ, tags: ["相談"] }, "human");
  updateTask(ask.id, { tags: ["相談", "保険"] }, `ai:${BIZ}`);
  // 人間はいつでも付けられる
  updateTask(work.id, { tags: ["UI", "相談"] }, "human");
});

test("作業中に人間が書いた指示に返さないまま完了した相談は、読み落としとしてAIに返す", () => {
  const ask = createTask({ title: "旅程を相談", status: "todo", assigneeType: "ai", assigneeId: BIZ, tags: ["相談"] }, "human");
  updateTask(ask.id, { status: "doing" }, `ai:${BIZ}`);
  addComment(ask.id, "ホテルは駅の近くで", "human");
  const res = completeTask(ask.id, "案を出した", `ai:${BIZ}`)!;
  assert.equal(res.unreadHumanComment, "ホテルは駅の近くで");
  assert.equal(res.task.reviewedAt, null);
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
  // 題名は見出しに出るので、依頼の吹き出しは説明だけ
  assert.equal(th.messages[0].text, "3社くらい");
  assert.deepEqual(th.messages[2].question?.options, ["個人", "法人"]);
  assert.equal(th.openQuestionId, th.messages[2].question?.id);
  assert.ok(th.lastAiAt);
});

test("AIの列: 回答は質問に添えて出し、回答のコメントは別に並べない", () => {
  const t = createTask({ title: "どちらにする?", status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  const q = askQuestion(t.id, "AとBのどちら?", ["A", "B"], `ai:${BIZ}`);
  answerQuestion(q.id, "A", "human");
  const th = aiFeedColumn(BIZ, "事業AI").threads.find((x) => x.task.id === t.id)!;
  // 説明の無い依頼は、題名(見出し)だけで吹き出しを出さない
  assert.deepEqual(
    th.messages.map((m) => m.kind),
    ["question"]
  );
  assert.equal(th.messages[0].question?.answer, "A");
  assert.equal(th.openQuestionId, null);
});

test("AIの列: 完了報告と、選ぶ前の報告であることを示す。古いやりとりは数だけ返す", () => {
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

test("AIの列: 人間が関わっていない物(AIが自分で起こして書いているだけ)は出さない", () => {
  const own = createTask({ title: "AIの自分用メモ", status: "todo", assigneeType: "ai", assigneeId: BIZ }, `ai:${BIZ}`);
  addComment(own.id, "途中経過", `ai:${BIZ}`);
  assert.ok(!aiFeedColumn(BIZ, "事業AI").threads.some((x) => x.task.id === own.id));
  // 人間がコメントすれば、やりとりとして出す
  addComment(own.id, "これはどうなった?", "human");
  assert.ok(aiFeedColumn(BIZ, "事業AI").threads.some((x) => x.task.id === own.id));
});

test("AIの列: AIが自分で起こした作業でも、選ぶ前の報告は出す。Archive へ片付ける(取り下げる)と出さない(#268・#459)", () => {
  const own = createTask({ title: "AIが自分で起こした作業", status: "todo", assigneeType: "ai", assigneeId: BIZ }, `ai:${BIZ}`);
  updateTask(own.id, { status: "doing" }, `ai:${BIZ}`);
  completeTask(own.id, "やった", `ai:${BIZ}`);
  const th = () => aiFeedColumn(BIZ, "事業AI").threads.find((x) => x.task.id === own.id);
  assert.equal(th()?.phase, "review");
  assert.equal(th()?.canReply, false, "選ぶ前の報告への返事は「続けて依頼する」で出す");
  updateTask(own.id, { status: "archived" }, "human");
  assert.equal(th(), undefined, "取り下げたら出さない");
});

test("AIの列: 呼び名の無いAIでも、選ぶ前の報告・未回答の質問があれば列を出す(#268)", () => {
  const NONAME = "claude-code:noname268";
  assert.ok(!aiFeed().some((c) => c.id === NONAME));
  const t = createTask({ title: "呼び名の無いAIの依頼", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, `ai:${NONAME}`);
  completeTask(t.id, "やった", `ai:${NONAME}`);
  const col = aiFeed().find((c) => c.id === NONAME);
  assert.equal(col?.label, "AI noname268");
  assert.equal(col?.threads.find((x) => x.task.id === t.id)?.phase, "review");
  reviewTask(t.id, "approve", undefined, "human");
  assert.ok(!aiFeed().some((c) => c.id === NONAME), "選び終えたら列を消す");
  // 名指しのあるタスクは、完了したAIでなく名指しのAIの列に出す(列を増やさない)
  const named = createTask({ title: "開発AIへの依頼", status: "todo", assigneeType: "ai", assigneeId: DEV }, "human");
  updateTask(named.id, { status: "doing" }, `ai:${NONAME}`);
  completeTask(named.id, "代わりにやった", `ai:${NONAME}`);
  assert.ok(!aiFeed().some((c) => c.id === NONAME));
  assert.ok(aiFeed().find((c) => c.id === DEV)?.threads.some((x) => x.task.id === named.id));
});

test("AIの列: 誰の番か(phase)と、返信が届くか(canReply)を返す", () => {
  const col = () => aiFeedColumn(DEV, "開発AI");
  const t = createTask({ title: "番の確認", status: "todo", assigneeType: "ai", assigneeId: DEV }, "human");
  let th = col().threads.find((x) => x.task.id === t.id)!;
  assert.equal(th.phase, "ai");
  assert.equal(th.started, false);
  assert.equal(th.canReply, true);
  claimTask(t.id, `ai:${DEV}`);
  const q = askQuestion(t.id, "AとB?", ["A", "B"], `ai:${DEV}`);
  th = col().threads.find((x) => x.task.id === t.id)!;
  assert.equal(th.phase, "ask");
  assert.equal(th.started, true);
  answerQuestion(q.id, "A", "human");
  th = col().threads.find((x) => x.task.id === t.id)!;
  assert.equal(th.phase, "ai");
  assert.ok(th.lastHumanAt && th.lastHumanAt >= th.lastAiAt!, "答えた後は人間の発言が新しい");
  updateTask(t.id, { status: "doing" }, `ai:${DEV}`);
  completeTask(t.id, "直した", `ai:${DEV}`);
  th = col().threads.find((x) => x.task.id === t.id)!;
  assert.equal(th.phase, "review");
  assert.equal(th.canReply, false);
  // 差し戻した直後は、AIがまた受け取るまで「受け取り待ち」
  reviewTask(t.id, "reject", "ここも直して", "human");
  th = col().threads.find((x) => x.task.id === t.id)!;
  assert.equal(th.phase, "ai");
  assert.equal(th.started, false);
  assert.equal(th.canReply, true);

  // 人間担当のタスクへのAIのコメントは出すが、返信はAIに届かない
  const mine = createTask({ title: "人間の作業", status: "todo" }, "human");
  addComment(mine.id, "手伝いました", `ai:${DEV}`);
  addComment(mine.id, "ありがとう", "human");
  th = col().threads.find((x) => x.task.id === mine.id)!;
  assert.equal(th.canReply, false);
});

test("AIの列: 未回答の質問は、後ろのコメントや上限に押し出されない", () => {
  const t = createTask({ title: "質問が埋もれる", status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  askQuestion(t.id, "どっち?", ["左", "右"], `ai:${BIZ}`);
  for (let i = 0; i < MAX_MESSAGES + 1; i++) addComment(t.id, `補足 ${i}`, i % 2 ? "human" : `ai:${BIZ}`);
  // 上限を超えるほど新しいやりとりを作る
  for (let i = 0; i < MAX_THREADS + 2; i++) {
    const x = createTask({ title: `新しい依頼 ${i}`, status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
    addComment(x.id, "見ます", `ai:${BIZ}`);
  }
  const col = aiFeedColumn(BIZ, "事業AI");
  assert.ok(col.threads.length <= MAX_THREADS);
  assert.ok(col.more > 0, "出さなかった数を返す");
  const th = col.threads.find((x) => x.task.id === t.id);
  assert.ok(th, "質問のあるスレッドは上限でも残る");
  assert.ok(th.messages.some((m) => m.kind === "question" && m.question?.answer === null), "質問の選択肢が見える");
  assert.equal(th.messages.length, MAX_MESSAGES);
});

test("AIの列: 名指しが外れた依頼と、共有プールから拾った依頼も出す", () => {
  const rel = createTask({ title: "来なかった依頼", status: "todo", assigneeType: "ai", assigneeId: DEV }, "human");
  updateTask(rel.id, { assigneeId: "" }, SYSTEM_ACTOR);
  logActivity(rel.id, SYSTEM_ACTOR, "release", { reason: "ai_unstarted", releasedAssignee: DEV, releasedClaim: null });
  const th = aiFeedColumn(DEV, "開発AI").threads.find((x) => x.task.id === rel.id);
  assert.ok(th, "名指しが外れても開発AIの列に残る");
  assert.equal(th.phase, "released");
  assert.ok(!aiFeedColumn(BIZ, "事業AI").threads.some((x) => x.task.id === rel.id));

  const pool = createTask({ title: "誰でも", status: "todo", assigneeType: "ai" }, "human");
  claimTask(pool.id, `ai:${BIZ}`);
  const p = aiFeedColumn(BIZ, "事業AI").threads.find((x) => x.task.id === pool.id);
  assert.ok(p, "拾ったAIの列に出す");
  assert.equal(p.canReply, true);
});

test("AIの列: 名指しが外れた依頼を人間が自分の担当にしたら、あなたの番から外す(#832)", () => {
  const t = createTask({ title: "部品を注文する(#832)", status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  addComment(t.id, "どうつなぐの?", "human");
  addComment(t.id, "線でつなぎます", `ai:${BIZ}`);
  updateTask(t.id, { assigneeId: "" }, SYSTEM_ACTOR);
  logActivity(t.id, SYSTEM_ACTOR, "release", { reason: "ai_unstarted", releasedAssignee: BIZ, releasedClaim: null });
  assert.equal(aiFeedColumn(BIZ, "事業AI").threads.find((x) => x.task.id === t.id)?.phase, "released", "外れた直後は、あなたの番");

  updateTask(t.id, { assigneeType: "human" }, "human");
  const th = aiFeedColumn(BIZ, "事業AI").threads.find((x) => x.task.id === t.id);
  assert.ok(th, "やりとりは事業AIの列に残る");
  assert.equal(th.phase, "yours", "自分で続けている物として出す");

  // 共有プールのまま(AIの担当で名指しが無い)なら、あなたの番に残る
  updateTask(t.id, { assigneeType: "ai" }, "human");
  assert.equal(aiFeedColumn(BIZ, "事業AI").threads.find((x) => x.task.id === t.id)?.phase, "released");
});

test("AIの列: 答えただけで担当が人間に戻った依頼は、名指し外れにしない(#823・#832)", () => {
  const t = createTask({ title: "質問のつもりで渡した(#832)", status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  addComment(t.id, "これはどういう意味?", "human");
  addComment(t.id, "答えます", `ai:${BIZ}`);
  // releaseStaleAssignments の戻し(#823)と同じ形
  updateTask(t.id, { assigneeType: "human", assigneeId: "" }, SYSTEM_ACTOR);
  logActivity(t.id, SYSTEM_ACTOR, "release", { reason: "ai_unstarted", releasedAssignee: BIZ, releasedClaim: null, returnedTo: "human" });
  const th = aiFeedColumn(BIZ, "事業AI").threads.find((x) => x.task.id === t.id);
  assert.ok(th, "事業AIの列に残る");
  assert.equal(th.phase, "yours");
});

test("AIの列: 名指しを別のAIへ替えた物は、新しい担当の列にだけ出す(#210)", () => {
  const t = createTask({ title: "家計チェック", status: "todo", assigneeType: "ai", assigneeId: DEV }, "human");
  addComment(t.id, "開発AIとしてやることはありません", `ai:${DEV}`);
  addComment(t.id, "情報最新化して", "human");
  updateTask(t.id, { assigneeId: BIZ }, "human");
  assert.ok(!aiFeedColumn(DEV, "開発AI").threads.some((x) => x.task.id === t.id), "前に書いた開発AIの列には出さない");
  assert.ok(aiFeedColumn(BIZ, "事業AI").threads.some((x) => x.task.id === t.id), "担当の事業AIの列に出す");

  // 担当の決まっていない物(人間の担当)は、書いたAIの列に出す
  const mine = createTask({ title: "人間の作業(#210)", status: "todo" }, "human");
  addComment(mine.id, "調べておきました", `ai:${DEV}`);
  addComment(mine.id, "ありがとう", "human");
  assert.ok(aiFeedColumn(DEV, "開発AI").threads.some((x) => x.task.id === mine.id));
});

test("AIの並びは 事業・プライベート・開発 の順", () => {
  assert.deepEqual(
    feedAis().map((a) => a.id),
    [BIZ, "claude-code:private", DEV]
  );
});

test("AIの列: やりとりの数は省いた古い物も数え、続けて依頼した数と質問の数を添える(#338)", () => {
  const t = createTask({ title: "数える依頼", description: "最初の依頼", status: "todo", assigneeType: "ai", assigneeId: DEV }, "human");
  for (let i = 0; i < MAX_MESSAGES + 1; i++) addComment(t.id, `途中経過 ${i}`, `ai:${DEV}`);
  const q = askQuestion(t.id, "どちら?", ["A", "B"], `ai:${DEV}`);
  answerQuestion(q.id, "A", "human");
  const th = aiFeedColumn(DEV, "開発AI").threads.find((x) => x.task.id === t.id)!;
  // 依頼1 + 途中経過5 + 質問1 = 7(回答は質問に添えるので数えない)
  assert.deepEqual(th.counts, { total: MAX_MESSAGES + 3, rejects: 0, questions: 1 });
  assert.equal(th.messages.length + th.earlier, th.counts.total);
});

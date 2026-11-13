/**
 * 手順の欄(#666)。AI が人間に渡すタスクには、人間がやる動作を、やる順に書かせる。
 * 機械で確かめるのは、有るか・数・長さ。足りなければ、MCP の create_task / update_task が受け付けない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { getDb } from "../lib/db";
import { tasks } from "../lib/schema";
import { createTask, getTask, listTasks, updateTask } from "../lib/tasks";
import { mergeTasks } from "../lib/merge";
import { buildBriefing } from "../lib/briefing";
import { CAPTURE_RULES } from "../lib/attachments";
import { consultText } from "../components/consultText";
import type { ApiTask } from "../components/types";
import {
  createStepProblems,
  normalizeSteps,
  STEP_BAD,
  STEP_GOOD,
  STEP_MAX_CHARS,
  STEP_RULES,
  STEP_RULES_BRIEF,
  STEPS_FIELD_HINT,
  STEPS_LABEL,
  STEPS_MAX,
  stepProblems,
  stepsNumbered,
  stepsRejection,
  stepsRequired,
  updateStepProblems,
} from "../lib/stepRules";

const AI = "ai:claude-code:haruki";
const GOOD = ["A社のサイトを開き、「見本を頼む」を押す", "届け先を入れて、「送る」を押す"];
const pad = (n: number) => "あ".repeat(n);

test("手順を整える: 前後の空白・空の行・頭の番号と記号を落とす。配列でない物は空にする", () => {
  assert.deepEqual(normalizeSteps(undefined), []);
  assert.deepEqual(normalizeSteps(null), []);
  assert.deepEqual(normalizeSteps("1. 文字列は受けない"), []);
  assert.deepEqual(normalizeSteps(["  サイトを開く  ", "", "   ", "「送る」を押す"]), ["サイトを開く", "「送る」を押す"]);
  // 頭の番号は、画面が振る。AI が付けて来ても落とす
  assert.deepEqual(normalizeSteps(["1. サイトを開く", "2) 届け先を入れる", "3、送る", "4: 待つ", "10．写真を撮る", "① 箱を開ける", "- 中を見る", "・ 表に書く"]), [
    "サイトを開く",
    "届け先を入れる",
    "送る",
    "待つ",
    "写真を撮る",
    "箱を開ける",
    "中を見る",
    "表に書く",
  ]);
  // 数字で始まる中身は、落とさない(数字の後ろに数字が続く物・記号の無い物)
  assert.deepEqual(normalizeSteps(["3.5時間寝る", "3、4日待つ", "2週間かけて売買する", "100円を入れる", "-5度まで冷やす"]), [
    "3.5時間寝る",
    "3、4日待つ",
    "2週間かけて売買する",
    "100円を入れる",
    "-5度まで冷やす",
  ]);
  // 行の中の改行は、空白にする(1行は1行のまま)
  assert.deepEqual(normalizeSteps(["サイトを開き、\n  「送る」を押す"]), ["サイトを開き、 「送る」を押す"]);
  assert.deepEqual(normalizeSteps([1, null, "押す"]), ["1", "押す"]);
});

test("手順の形: 1行以上・7行まで・1行は60字まで。足りない所を、直し方つきで返す", () => {
  assert.equal(STEPS_MAX, 7);
  assert.equal(STEP_MAX_CHARS, 60);
  assert.deepEqual(stepProblems(GOOD), []);
  assert.deepEqual(stepProblems(["牛乳を買う"]), [], "1つの動作で済むタスクは、1行でよい");
  // 無い
  const none = stepProblems([]);
  assert.equal(none.length, 1);
  assert.match(none[0], /^手順が有りません。steps に、人間がやる動作を、やる順に1行ずつ書いてください/);
  // 数
  assert.deepEqual(stepProblems(Array.from({ length: 7 }, (_, i) => `動作${i}`)), []);
  const many = stepProblems(Array.from({ length: 8 }, (_, i) => `動作${i}`));
  assert.equal(many.length, 1);
  assert.match(many[0], /^手順が8行あります。7行までにしてください。長い仕事は、タスクを分けるか/);
  // 長さ(ちょうど60字は通す。61字は、何行目かと字数を返す)
  assert.deepEqual(stepProblems([pad(60)]), []);
  const long = stepProblems(["押す", pad(61), pad(75)]);
  assert.equal(long.length, 2);
  assert.match(long[0], /^2行目が長すぎます\(61字\)。1行は60字までです\(リンクの URL と、囲みの記号は数えない\)。1行に1つの動作だけを書き、背景や決まりは説明に書いてください$/);
  assert.match(long[1], /^3行目が長すぎます\(75字\)/);
  // 字数は、見た目の字で数える(絵文字を2字に数えない)
  assert.deepEqual(stepProblems(["😀".repeat(60)]), []);
  assert.equal(stepProblems(["😀".repeat(61)]).length, 1);
  // 数と長さの両方
  assert.equal(stepProblems([...Array.from({ length: 7 }, () => "押す"), pad(61)]).length, 2);
});

test("手順が要るタスク: AI が作った物で、担当が人間の物だけ", () => {
  assert.equal(stepsRequired({ createdBy: AI, assigneeType: "human" }), true);
  assert.equal(stepsRequired({ createdBy: AI, assigneeType: "ai" }), false);
  assert.equal(stepsRequired({ createdBy: "human", assigneeType: "human" }), false);
  assert.equal(stepsRequired({ createdBy: "human", assigneeType: "ai" }), false);
});

test("作る時の確かめ: AI が人間に渡すタスクには手順が要る。人間が作る時と、AI の担当のタスクには求めない", () => {
  // 担当を付けない起票は、人間の担当になる
  assert.equal(createStepProblems({ actor: AI, assigneeType: undefined, steps: undefined }).length, 1);
  assert.equal(createStepProblems({ actor: AI, assigneeType: null, steps: [] }).length, 1);
  assert.equal(createStepProblems({ actor: AI, assigneeType: "human", steps: ["", "  "] }).length, 1, "空の行だけでは、書いた事にしない");
  assert.deepEqual(createStepProblems({ actor: AI, assigneeType: "human", steps: GOOD }), []);
  assert.deepEqual(createStepProblems({ actor: AI, assigneeType: undefined, steps: ["1. 窓口で、出欠票を出す"] }), []);
  // 形も確かめる
  assert.match(createStepProblems({ actor: AI, assigneeType: "human", steps: [pad(61)] })[0], /1行目が長すぎます/);
  // AI の担当のタスク: 無くてよい。書いた時は、形だけ確かめる
  assert.deepEqual(createStepProblems({ actor: AI, assigneeType: "ai", steps: undefined }), []);
  assert.deepEqual(createStepProblems({ actor: AI, assigneeType: "ai", steps: GOOD }), []);
  assert.equal(createStepProblems({ actor: AI, assigneeType: "ai", steps: [pad(61)] }).length, 1);
  // 人間が作る時は、何も求めない
  assert.deepEqual(createStepProblems({ actor: "human", assigneeType: "human", steps: undefined }), []);
  assert.deepEqual(createStepProblems({ actor: "human", assigneeType: "human", steps: [pad(200)] }), []);
});

test("直す時の確かめ: 手順は空にできない。手順の無い前のタスクは、説明を直す時・人間に渡す時に書かせる", () => {
  const mine = { createdBy: AI, assigneeType: "human", steps: GOOD };
  const legacy = { createdBy: AI, assigneeType: "human", steps: [] as string[] };
  // 手順を書いて来た時は、形を確かめる
  assert.deepEqual(updateStepProblems({ actor: AI, existing: mine, patch: { steps: ["窓口で、出欠票を出す"] } }), []);
  assert.match(updateStepProblems({ actor: AI, existing: mine, patch: { steps: [pad(61)] } })[0], /1行目が長すぎます/);
  // 要るタスクの手順を、空にはさせない
  const cleared = updateStepProblems({ actor: AI, existing: mine, patch: { steps: [] } });
  assert.equal(cleared.length, 1);
  assert.match(cleared[0], /^手順を空にはできません。AI が作って人間に渡したタスクには、手順が要ります/);
  assert.equal(updateStepProblems({ actor: AI, existing: mine, patch: { steps: [" "] } }).length, 1);
  // 手順が有るタスクは、説明だけを直せる
  assert.deepEqual(updateStepProblems({ actor: AI, existing: mine, patch: { description: "直した説明" } }), []);
  // 手順の無い前のタスク: 日付や置き場だけを直す時は、何も求めない
  assert.deepEqual(updateStepProblems({ actor: AI, existing: legacy, patch: {} }), []);
  assert.deepEqual(updateStepProblems({ actor: AI, existing: legacy, patch: { assigneeType: "human" } }), []);
  // 説明を直す時は、手順も書かせる(空の説明に直す時も)
  const edit = updateStepProblems({ actor: AI, existing: legacy, patch: { description: "書き足した説明" } });
  assert.equal(edit.length, 1);
  assert.match(edit[0], /^このタスクには、手順が有りません。説明を直す時は、steps に手順も書いてください/);
  assert.equal(updateStepProblems({ actor: AI, existing: legacy, patch: { description: "" } }).length, 1);
  assert.deepEqual(updateStepProblems({ actor: AI, existing: legacy, patch: { description: "書き足した説明", steps: GOOD } }), []);
  // AI の担当だった物を、人間に渡す時
  const aiOwned = { createdBy: AI, assigneeType: "ai", steps: [] as string[] };
  const hand = updateStepProblems({ actor: AI, existing: aiOwned, patch: { assigneeType: "human" } });
  assert.equal(hand.length, 1);
  assert.match(hand[0], /人間に渡す時は、steps に手順も書いてください/);
  assert.deepEqual(updateStepProblems({ actor: AI, existing: aiOwned, patch: { assigneeType: "human", steps: GOOD } }), []);
  assert.equal(updateStepProblems({ actor: AI, existing: aiOwned, patch: { assigneeType: "human", steps: [] } }).length, 1);
  // AI の担当のままなら、説明を直しても求めない。手順を空にもできる
  assert.deepEqual(updateStepProblems({ actor: AI, existing: aiOwned, patch: { description: "直した" } }), []);
  assert.deepEqual(updateStepProblems({ actor: AI, existing: { ...aiOwned, steps: GOOD }, patch: { steps: [] } }), []);
  // 人間に渡してあった物を、AI の担当に変える時は、求めない
  assert.deepEqual(updateStepProblems({ actor: AI, existing: legacy, patch: { assigneeType: "ai", description: "直した" } }), []);
  // 人間が作ったタスクには、求めない
  assert.deepEqual(updateStepProblems({ actor: AI, existing: { createdBy: "human", assigneeType: "human", steps: [] }, patch: { description: "直した" } }), []);
  assert.deepEqual(updateStepProblems({ actor: AI, existing: { createdBy: "human", assigneeType: "human", steps: GOOD }, patch: { steps: [] } }), []);
  // 人間が直す時は、何も求めない
  assert.deepEqual(updateStepProblems({ actor: "human", existing: mine, patch: { steps: [] } }), []);
  assert.deepEqual(updateStepProblems({ actor: "human", existing: legacy, patch: { description: "直した" } }), []);
});

test("受け付けない時の文: 足りない所・作られていない事・書き方・決まりの在りかを伝える", () => {
  const text = stepsRejection([...stepProblems([]), ...stepProblems([pad(61)])]);
  assert.match(text, /^受け付けませんでした。手順の欄の決まり\(#666\)に、足りない所があります/);
  assert.match(text, /タスクは、作られて\(直されて\)いません。書き直して、もう一度呼んでください/);
  assert.equal(text.split("\n").filter((l) => l.startsWith("- ")).length, 2);
  for (const rule of STEP_RULES) assert.equal(text.includes(rule), true, `書き方が無い: ${rule}`);
  assert.match(text, /決まりの全部は、create_task の説明に有ります/);
});

test("決まりの載せ方: create_task の説明に、形・書き方・良い例と悪い例の全部が入る", () => {
  assert.equal(STEPS_LABEL, "手順");
  assert.equal(STEP_RULES.length, 6); // 5つ目と6つ目は、リンクとコピーの書き方(#671)
  for (const rule of STEP_RULES) assert.equal(STEP_RULES_BRIEF.includes(rule), true, `説明に無い: ${rule}`);
  for (const s of [...STEP_GOOD, ...STEP_BAD]) assert.equal(STEP_RULES_BRIEF.includes(`「${s}」`), true, `例が無い: ${s}`);
  assert.match(STEP_RULES_BRIEF, /^【手順の欄\(人間が決めた。#666\)】/);
  assert.match(STEP_RULES_BRIEF, /人間の担当\(assigneeType を付けないか human\)のタスクを作る時は、steps に手順を必ず書く/);
  assert.match(STEP_RULES_BRIEF, /無いと受け付けない/);
  assert.match(STEP_RULES_BRIEF, /1行以上・7行まで・1行は60字まで\(リンクの URL と、囲みの記号は数えない\)。頭の番号は付けない/);
  assert.match(STEP_RULES_BRIEF, /手順の無いタスクは、説明を直す時に手順も足す。AI の担当のタスクには、要らない/);
  assert.match(STEPS_FIELD_HINT, /7行まで・1行は60字まで/);
  assert.match(STEPS_FIELD_HINT, /AI が人間の担当のタスクを作る時は必ず書く\(#666\)/);
  // 写真の取り込みから作るタスクも、人間の担当。作る前に知らせる
  assert.match(CAPTURE_RULES, /人間の担当のタスクには、steps に手順も書く/);
});

test("保存: 手順は、整えて持つ。空にすると消える。手順の中の語でも探せる", () => {
  const t = createTask({ title: "ST666 見本を取り寄せる", status: "todo", description: "送料は先方の負担", steps: ["1. A社のサイトで「見本」を押す", "", " 届け先を入れて送る "] }, AI);
  assert.deepEqual(t.steps, ["A社のサイトで「見本」を押す", "届け先を入れて送る"]);
  assert.deepEqual(getTask(t.id)!.steps, ["A社のサイトで「見本」を押す", "届け先を入れて送る"]);
  // 手順の無いタスクは、空の配列。列は NULL のまま
  const bare = createTask({ title: "ST666 手順なし", status: "todo" }, "human");
  assert.deepEqual(bare.steps, []);
  const rowOf = (id: string) => getDb().select().from(tasks).all().find((r) => r.id === id)!;
  assert.equal(rowOf(bare.id).steps, null);
  assert.equal(rowOf(t.id).steps, JSON.stringify(["A社のサイトで「見本」を押す", "届け先を入れて送る"]));
  // 直す・ほかの欄だけを直した時は残る・空にすると消える
  assert.deepEqual(updateTask(t.id, { steps: ["B社にも頼む"] }, AI)!.steps, ["B社にも頼む"]);
  assert.deepEqual(updateTask(t.id, { description: "直した説明" }, "human")!.steps, ["B社にも頼む"]);
  // 手順の中の語で探せる(題名にも説明にも無い語)
  assert.deepEqual(listTasks({ q: "B社にも" }).map((x) => x.id), [t.id]);
  assert.deepEqual(listTasks({ q: "ST666 B社" }).map((x) => x.id), [t.id], "題名の語と、手順の語の組み合わせ");
  assert.deepEqual(updateTask(t.id, { steps: [] }, "human")!.steps, []);
  assert.equal(rowOf(t.id).steps, null);
  assert.deepEqual(listTasks({ q: "B社にも" }), []);
});

test("繰り返し: 次の回にも、手順を写す", () => {
  const t = createTask({ title: "ST666 週の表を見る", status: "todo", recur: "week", steps: ["AI画面で、今週の表を開く", "損の線までの残りを見る"] }, AI);
  updateTask(t.id, { status: "done" }, "human");
  const next = getDb().select().from(tasks).all().filter((r) => r.recurFrom === t.id);
  assert.equal(next.length, 1);
  assert.deepEqual(getTask(next[0].id)!.steps, ["AI画面で、今週の表を開く", "損の線までの残りを見る"]);
});

test("まとめる: 残す1件の手順はそのまま。統合する物の手順は、説明の「#N から統合」の下に番号つきで残す", () => {
  const add = (title: string, o: Record<string, unknown> = {}) => createTask({ title, status: "todo", assigneeType: "human", ...o }, "human");
  const keep = add("ST666 歯医者の予約", { description: "前回は3月", steps: ["受付に電話する"] });
  const dup = add("ST666 歯医者を予約する", { description: "午前がよい", steps: ["診察券を出す", "午前の空きを聞く"] });
  const bare = add("ST666 歯医者");
  const { kept } = mergeTasks(keep.id, [keep.id, dup.id, bare.id], "human");
  assert.deepEqual(kept.steps, ["受付に電話する"]);
  assert.equal(
    kept.description,
    `前回は3月\n\n---\n#${dup.seq} から統合: ST666 歯医者を予約する\n手順:\n1. 診察券を出す\n2. 午前の空きを聞く\n午前がよい\n\n---\n#${bare.seq} から統合: ST666 歯医者`
  );
});

test("作業指示書と相談用のコピー: 手順を、番号つきで、説明より先に載せる。無い時は載せない", () => {
  assert.equal(stepsNumbered(GOOD), `1. ${GOOD[0]}\n2. ${GOOD[1]}`);
  const t = createTask({ title: "ST666 見積りを取る", status: "todo", description: "3社から取る", steps: GOOD }, AI);
  const md = buildBriefing(t.id)!.markdown;
  assert.equal(md.includes(`\n## 手順(人間の画面で、題名のすぐ下に出る。update_task の steps で直す)\n1. ${GOOD[0]}\n2. ${GOOD[1]}\n`), true);
  assert.equal(md.indexOf("## 手順") < md.indexOf("## 説明"), true);
  const bare = createTask({ title: "ST666 手順なしの指示書", status: "todo", description: "説明だけ" }, "human");
  assert.equal(buildBriefing(bare.id)!.markdown.includes("## 手順"), false);
  // 相談用のコピー(#435)
  const text = consultText({ task: getTask(t.id) as unknown as ApiTask });
  assert.equal(text, `タスク: ST666 見積りを取る\n\n【手順】\n1. ${GOOD[0]}\n2. ${GOOD[1]}\n\n【説明】\n3社から取る\n`);
  assert.equal(consultText({ task: getTask(bare.id) as unknown as ApiTask }), "タスク: ST666 手順なしの指示書\n\n【説明】\n説明だけ\n");
  // 手順の欄が無い古い形のタスク(保存済みの一覧など)でも、落ちない
  const { steps: _omit, ...old } = getTask(bare.id)!;
  void _omit;
  assert.equal(consultText({ task: old as unknown as ApiTask }).includes("【手順】"), false);
});

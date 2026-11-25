/**
 * #807: リファレンスが随所に出るのに素通りされていた。人間は「C と D」を選んだ。
 * C: AI が、質問に効く型を1つ選び、なぜ今効くかの1行を添える。D: 節目に型を並べる欄を画面から外す
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { createTask, ValidationError } from "../lib/tasks";
import { askQuestion, listOpenQuestions, PATTERN_NOTE_MAX, questionsForTask } from "../lib/questions";
import { deleteReferenceItems, getReference, setReference } from "../lib/reference";
import { POST as questionsPost } from "../app/api/questions/route";

const AI = "ai:claude-code:app-dev";
const throwsWith = (fn: () => unknown, re: RegExp) => assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));

setReference(
  [
    { no: 3, title: "決めるとき", items: [{ pattern: "戻れる扉か、戻れない扉か", note: "戻れる決定は速く" }, { pattern: "判断と決断を分ける", note: "情報で決まるものは判断" }] },
    { no: 5, title: "人に届けるとき", items: [{ pattern: "結論を先に", note: "最後に落とさない" }] },
  ],
  "ai:claude-code:haruki"
);
const idOf = (pattern: string) => getReference().scenes.flatMap((s) => s.items).find((i) => i.pattern === pattern)!.id;
const newTask = (title: string) => createTask({ title, status: "todo", assigneeType: "ai" }, AI);

test("C: 質問に型を添えると、型の名前・場面・AI の1行が質問に付く", () => {
  const t = newTask("R807 申込の出し方");
  const q = askQuestion(t.id, "窓口と郵送のどちらで出しますか", ["窓口", "郵送"], AI, { patternId: idOf("戻れる扉か、戻れない扉か"), patternNote: "  どちらを選んでも後で変えられるので、速く決めてよいです  " });
  assert.deepEqual(q.hint, { id: idOf("戻れる扉か、戻れない扉か"), scene: 3, sceneTitle: "決めるとき", pattern: "戻れる扉か、戻れない扉か", note: "どちらを選んでも後で変えられるので、速く決めてよいです" });
  assert.deepEqual(listOpenQuestions().find((x) => x.id === q.id)?.hint?.pattern, "戻れる扉か、戻れない扉か", "質問箱の一覧にも付く");
  assert.equal(questionsForTask(t.id)[0].hint?.scene, 3, "タスクの質問にも付く");
});

test("C: 型は任意。添えなければ hint は付かない", () => {
  const t = newTask("R807 型なし");
  const q = askQuestion(t.id, "どれにしますか", ["A", "B"], AI);
  assert.equal(q.hint, undefined);
  assert.equal(askQuestion(newTask("R807 空の型").id, "空の型", undefined, AI, { patternNote: "  " }).hint, undefined, "空の1行だけなら、添えない扱い");
});

test("C: 型の id だけ・1行だけ・無い型・長い1行・改行は断る。断った時はタスクを判断待ちにしない", () => {
  const t = newTask("R807 断る");
  throwsWith(() => askQuestion(t.id, "質問です", undefined, AI, { patternId: idOf("結論を先に") }), /pattern_note/);
  throwsWith(() => askQuestion(t.id, "質問です", undefined, AI, { patternNote: "効く理由" }), /pattern_id/);
  throwsWith(() => askQuestion(t.id, "質問です", undefined, AI, { patternId: "3", patternNote: "文字の id" }), /pattern_id/);
  throwsWith(() => askQuestion(t.id, "質問です", undefined, AI, { patternId: 999_999, patternNote: "無い型" }), /型はありません/);
  throwsWith(() => askQuestion(t.id, "質問です", undefined, AI, { patternId: idOf("結論を先に"), patternNote: "長".repeat(PATTERN_NOTE_MAX + 1) }), /80字/);
  throwsWith(() => askQuestion(t.id, "質問です", undefined, AI, { patternId: idOf("結論を先に"), patternNote: "1行目\n2行目" }), /改行/);
  assert.ok(askQuestion(t.id, "ちょうどの長さ", undefined, AI, { patternId: idOf("結論を先に"), patternNote: "長".repeat(PATTERN_NOTE_MAX) }).hint);
  assert.equal(questionsForTask(t.id).length, 1, "断った質問は残らない");
});

test("C: 型が後で消されたら、添えた印は出さない(質問は残る)", () => {
  const t = newTask("R807 消えた型");
  const q = askQuestion(t.id, "どちらですか", ["A", "B"], AI, { patternId: idOf("判断と決断を分ける"), patternNote: "情報で決まる部分は私が決めます" });
  assert.ok(q.hint);
  deleteReferenceItems([idOf("判断と決断を分ける")], "human");
  const again = questionsForTask(t.id).find((x) => x.id === q.id)!;
  assert.equal(again.hint, undefined);
  assert.equal(again.text, "どちらですか");
});

test("C: リファレンスに、型ごとの「質問に添えた回数」を出す", () => {
  const before = getReference().scenes.flatMap((s) => s.items).find((i) => i.pattern === "結論を先に")!.attached;
  askQuestion(newTask("R807 数える").id, "数える質問", undefined, AI, { patternId: idOf("結論を先に"), patternNote: "結論から読めるように並べました" });
  const items = getReference().scenes.flatMap((s) => s.items);
  assert.equal(items.find((i) => i.pattern === "結論を先に")!.attached, before + 1);
  assert.ok(items.every((i) => Number.isInteger(i.attached)));
});

test("C: 道具の口(REST)でも、MCP と同じ名前で受ける", async () => {
  process.env.API_TOKEN = "rf-807";
  try {
    const t = newTask("R807 REST");
    const post = (body: Record<string, unknown>) =>
      questionsPost(
        new NextRequest("http://localhost/api/questions", {
          method: "POST",
          headers: { authorization: "Bearer rf-807", "x-actor-id": "claude-code:app-dev", "content-type": "application/json" },
          body: JSON.stringify(body),
        })
      );
    const bad = await post({ taskId: t.id, text: "質問", pattern_id: idOf("結論を先に") });
    assert.equal(bad.status, 400);
    const ok = await post({ taskId: t.id, text: "質問", pattern_id: idOf("結論を先に"), pattern_note: "結論から書きました" });
    assert.equal(ok.status, 201);
    assert.equal(((await ok.json()) as { question: { hint?: { pattern: string } } }).question.hint?.pattern, "結論を先に");
  } finally {
    delete process.env.API_TOKEN;
  }
});

test("D: 節目に型を並べる欄は、どの画面にも出さない(リファレンスのページと検索は残す)", () => {
  const dir = path.join(__dirname, "..", "components");
  const files = fs.readdirSync(dir).filter((f) => /\.(tsx|ts)$/.test(f));
  assert.ok(!files.includes("ReferenceHint.tsx"), "欄の部品を消した");
  for (const f of files) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    assert.ok(!/ReferenceHint|ref-hint/.test(src), `${f} に欄が残っている`);
  }
  assert.ok(fs.readFileSync(path.join(dir, "ReferenceView.tsx"), "utf8").includes("useReference"), "ページは残す");
  assert.ok(fs.readFileSync(path.join(dir, "CommandPalette.tsx"), "utf8").includes("useReference"), "検索は残す");
});

/**
 * 26回目 QA: #268(報告を選ぶ・取り下げる)と、25回目の後に足した判定(写真の取り込み・計画・リファレンスの編集・ガント)の
 * 変異テストで素通りした壊し方を塞ぐ。いまの HEAD(82af138)で通る、今の振る舞いを固定するテスト。
 * tests/ に置いて `npx tsx --test tests/*.test.ts` で回す
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { tasks as T } from "../lib/schema";
import { AUTO_REVIEWER, completeTask, createTask, getTask, listUnreviewed, reviewTask, updateTask, ValidationError } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { computeStats } from "../lib/stats";
import { aiFeed, aiFeedColumn, MAX_THREADS } from "../lib/aiFeed";
import { createCapture, listAttachments, MAX_CAPTURE_IMAGES, MAX_IMAGE_BYTES, purgeCapturePhotos, sniffImage } from "../lib/attachments";
import { runningPlans } from "../lib/plans";
import { setPrerequisites } from "../lib/deps";
import {
  addReferenceItem,
  deleteReferenceItems,
  getReference,
  recordReferenceUse,
  restoreReferenceItems,
  setReference,
  updateReferenceItem,
} from "../lib/reference";
import { buildGantt, type GanttInput } from "../lib/gantt";

const DEV = "claude-code:app-dev";
const AI = "ai:claude-code:r26qa";
const throwsWith = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));

/** AIが完了して報告を出した、人間が選ぶ前のタスク */
const reported = (title: string, actor = AI, extra: Record<string, unknown> = {}) => {
  const t = createTask({ title, status: "todo", assigneeType: "ai", ...extra }, "human");
  updateTask(t.id, { status: "doing" }, actor);
  completeTask(t.id, "やりました", actor);
  return t;
};
// 同じミリ秒に並ぶと作った順が決まらないので、少し待つ
const tick = () => {
  const end = Date.now() + 3;
  while (Date.now() < end);
};

// 統計は台帳全体で数えるので、何も無い状態から測れるよう最初に置く
test("r26qa 数え方: 取り下げも判断までの時間に数え、「そのまま完了にした割合」の分母には入れない", () => {
  assert.equal(computeStats().kpis.reviewAvgHours30d, null, "まだ判断が無い");
  const w = reported("r26 数える取り下げ");
  reviewTask(w.id, "withdraw", undefined, "human");
  const k1 = computeStats().kpis;
  assert.equal(typeof k1.reviewAvgHours30d, "number", "取り下げまでの時間も、報告から判断までの時間に入る");
  assert.equal(k1.reviewPassRate30d, null, "取り下げだけでは割合を出さない");
  const a = reported("r26 数える完了");
  reviewTask(a.id, "approve", undefined, "human");
  assert.equal(computeStats().kpis.reviewPassRate30d, 1, "完了にする1・続けて依頼する0。取り下げは分母に入れない");
});

test("r26qa 取り消し: 完了にした後で片付けた報告は取り消せない。報告待ちを片付けた物は「取り下げる」として取り消せる(#459)", () => {
  // 完了にした後で Archive へ片付けた物は、選んだ後に動かした物なので取り消さない(状態は Archive のまま)
  const a = reported("r26 完了にして片付けた報告");
  reviewTask(a.id, "approve", undefined, "human");
  updateTask(a.id, { status: "archived" }, "human");
  throwsWith(() => reviewTask(a.id, "undo", undefined, "human"), /取り消せる承認/);
  assert.equal(getTask(a.id)?.status, "archived");
  // 報告待ちを片付けた物は「取り下げる」。取り消すと報告待ちへ戻り、取り下げの数も戻る
  const k0 = computeStats().kpis.reviewWithdrawn30d;
  const b = reported("r26 片付けただけの報告");
  updateTask(b.id, { status: "archived" }, "human");
  assert.equal(computeStats().kpis.reviewWithdrawn30d, k0 + 1);
  assert.equal(reviewTask(b.id, "undo", undefined, "human")?.status, "doing");
  assert.ok(listUnreviewed().some((x) => x.id === b.id), "選ぶ前の報告に戻る");
  assert.equal(computeStats().kpis.reviewWithdrawn30d, k0);
});

test("r26qa 前の自動承認(policy:auto)の完了は、どれも選び済み(#459。選べるのは報告待ちだけ)", () => {
  const t = reported("r26 前の自動承認");
  reviewTask(t.id, "approve", undefined, "human");
  getDb().update(T).set({ reviewedAt: new Date().toISOString(), reviewedBy: AUTO_REVIEWER }).where(eq(T.id, t.id)).run();
  throwsWith(() => reviewTask(t.id, "withdraw", undefined, "human"), /選び済み/);
  throwsWith(() => reviewTask(t.id, "approve", undefined, "human"), /選び済み/);
  throwsWith(() => reviewTask(t.id, "reject", "やり直して", "human"), /選び済み/);
  assert.equal(getTask(t.id)?.status, "done");
});

test("r26qa AI画面: 人間が自分で完了した物は、報告として人間の番に出さない", () => {
  const t = createTask({ title: "r26 人間が片付けた依頼", status: "todo", assigneeType: "ai", assigneeId: DEV }, "human");
  updateTask(t.id, { status: "done" }, "human");
  const th = aiFeedColumn(DEV, "開発AI").threads.find((x) => x.task.id === t.id)!;
  assert.equal(th.needsReview, false);
  assert.equal(th.phase, "done");
});

test("r26qa AI画面: 選ぶ前の報告は、21日より前の物でも出す", () => {
  const ME = "claude-code:r26old";
  const own = createTask({ title: "r26 古い報告", status: "todo", assigneeType: "ai" }, `ai:${ME}`);
  updateTask(own.id, { status: "doing" }, `ai:${ME}`);
  completeTask(own.id, "やった", `ai:${ME}`);
  const later = Date.now() + 30 * 86_400_000;
  assert.equal(aiFeedColumn(ME, "AI r26old", later).threads.find((x) => x.task.id === own.id)?.phase, "review");
});

test("r26qa AI画面: 呼び名のあるAIの報告で、列を二重に出さない。答え終えた質問だけのAIには列を出さない", () => {
  const t = reported("r26 開発AIの報告", `ai:${DEV}`, { assigneeId: DEV });
  const ids = aiFeed().map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, "列の id が重ならない");
  assert.ok(aiFeed().find((c) => c.id === DEV)?.threads.some((x) => x.task.id === t.id));
  const NONAME = "claude-code:r26asked";
  const q = createTask({ title: "r26 呼び名の無いAIの質問", status: "todo", assigneeType: "ai", assigneeId: NONAME }, `ai:${NONAME}`);
  updateTask(q.id, { status: "doing" }, `ai:${NONAME}`);
  const asked = askQuestion(q.id, "AとBのどちら?", ["A", "B"], `ai:${NONAME}`);
  assert.ok(aiFeed().some((c) => c.id === NONAME), "未回答の間は列を出す");
  answerQuestion(asked.id, "A", "human");
  assert.ok(!aiFeed().some((c) => c.id === NONAME), "答えたら人間の番は無いので列を消す");
});

test("r26qa AI画面: 選ぶ前の報告は、新しいやりとりが25件を超えても押し出さない", () => {
  const ME = "claude-code:r26pin";
  const old = reported("r26 押し出されない報告", `ai:${ME}`, { assigneeId: ME });
  for (let i = 0; i < MAX_THREADS + 2; i++) {
    tick();
    createTask({ title: `r26 新しい依頼${i}`, status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  }
  const col = aiFeedColumn(ME, "AI r26pin");
  assert.equal(col.threads.find((x) => x.task.id === old.id)?.phase, "review");
  assert.ok(col.more > 0, "上限で省いた物がある");
});

test("r26qa 取り込み: 写真の数と大きさは上限ちょうどまで通し、WebP でない RIFF は断る。一言は2000文字まで", () => {
  const jpeg = (n: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(Math.max(0, n - 4), 1)]);
  const eight = createCapture({ images: Array.from({ length: MAX_CAPTURE_IMAGES }, () => ({ data: jpeg(32) })) }, "human");
  assert.equal(eight.attachments.length, MAX_CAPTURE_IMAGES);
  const big = createCapture({ images: [{ data: jpeg(MAX_IMAGE_BYTES) }] }, "human");
  assert.equal(big.attachments[0].bytes, MAX_IMAGE_BYTES);
  throwsWith(() => createCapture({ images: [{ data: jpeg(MAX_IMAGE_BYTES + 1) }] }, "human"), /大きすぎます/);
  assert.equal(sniffImage(Buffer.from("RIFF0000WAVEfmt 0000")), null);
  assert.equal(sniffImage(Buffer.from("RIFF0000WEBPVP8 0000")), "image/webp");
  assert.ok(createCapture({ note: "あ".repeat(2000), images: [{ data: jpeg(32) }] }, "human").task.id);
  throwsWith(() => createCapture({ note: "あ".repeat(2001), images: [{ data: jpeg(32) }] }, "human"), /2000文字/);
});

test("r26qa 写真を消す日課: 30日は、最後に片付いた物から数える", () => {
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16, 2)]);
  const { task: intake } = createCapture({ images: [{ data: jpeg }] }, "human");
  const made = createTask({ title: "r26 写真から作った物", status: "inbox" }, "ai:claude-code:private", { sourceTaskId: intake.id });
  updateTask(intake.id, { status: "done" }, "human");
  updateTask(made.id, { status: "done" }, "human");
  // 取り込みは前に片付いていた(40日前)。作った物は今片付いた
  getDb().update(T).set({ completedAt: new Date(Date.now() - 40 * 86_400_000).toISOString() }).where(eq(T.id, intake.id)).run();
  purgeCapturePhotos(Date.now());
  assert.equal(listAttachments(intake.id).length, 1, "作った物が片付いてから30日たっていない");
  purgeCapturePhotos(Date.now() + 31 * 86_400_000);
  assert.equal(listAttachments(intake.id).length, 0);
});

test("r26qa 走っている計画: 段が1つの親子も出す。親子の次の段は前提待ちでも作った順の最初の段", () => {
  const one = createTask({ title: "r26 一段の計画", status: "todo" }, "human");
  createTask({ title: "r26 唯一の段", status: "todo", parentId: one.id }, "human");
  const p1 = runningPlans().find((x) => x.key === one.id);
  assert.deepEqual([p1?.total, p1?.next?.title], [1, "r26 唯一の段"]);

  const outside = createTask({ title: "r26 よその前提", status: "todo" }, "human");
  const p = createTask({ title: "r26 前提待ちの段がある親", status: "todo" }, "human");
  const s1 = createTask({ title: "r26 段1(前提待ち)", status: "todo", parentId: p.id }, "human");
  tick();
  createTask({ title: "r26 段2", status: "todo", parentId: p.id }, "human");
  setPrerequisites(s1.id, [outside.id], AI);
  const got = runningPlans().find((x) => x.key === p.id)!;
  assert.equal(got.steps[0].blocked, true);
  assert.equal(got.next?.title, "r26 段1(前提待ち)");
});

test("r26qa 走っている計画: 全段が前提待ちでも次の段を出し、Archive した前提では前提待ちにしない", () => {
  const gate = createTask({ title: "r26 門", status: "todo" }, "human");
  const a = createTask({ title: "【r26全部待ち】調べる", status: "todo" }, "human");
  tick();
  const b = createTask({ title: "【r26全部待ち】書く", status: "todo" }, "human");
  setPrerequisites(a.id, [gate.id], AI);
  setPrerequisites(b.id, [gate.id], AI);
  const all = runningPlans().find((x) => x.key === "label:r26全部待ち")!;
  assert.deepEqual(all.steps.map((s) => s.blocked), [true, true]);
  assert.equal(all.next?.title, "【r26全部待ち】調べる");

  const dropped = createTask({ title: "r26 やめた前提", status: "todo" }, "human");
  const c = createTask({ title: "【r26やめた前提】段1", status: "todo" }, "human");
  tick();
  const d = createTask({ title: "【r26やめた前提】段2", status: "todo" }, "human");
  setPrerequisites(d.id, [dropped.id], AI);
  updateTask(dropped.id, { status: "archived" }, "human");
  const pl = runningPlans().find((x) => x.key === "label:r26やめた前提")!;
  assert.deepEqual(pl.steps.map((s) => [s.id, s.blocked]), [
    [c.id, false],
    [d.id, false],
  ]);
});

const SCENES = [
  { no: 1, title: "着手", items: [{ pattern: "r26 同じ文言", note: "場面1" }, { pattern: "r26 型1", note: "x" }] },
  { no: 2, title: "決める", items: [{ pattern: "r26 同じ文言", note: "場面2" }] },
];
const itemOf = (scene: number, pattern: string) => getReference().scenes.find((s) => s.no === scene)!.items.find((i) => i.pattern === pattern)!;

test("r26qa リファレンス: 文言を直すと、その場面の使った回数だけを移す", () => {
  setReference(SCENES, AI, { replaceAll: true });
  recordReferenceUse(1, "r26 同じ文言", null, "human");
  recordReferenceUse(2, "r26 同じ文言", null, "human");
  updateReferenceItem(itemOf(1, "r26 同じ文言").id, { pattern: "r26 直した文言" }, "human");
  assert.equal(itemOf(1, "r26 直した文言").uses, 1);
  assert.equal(itemOf(2, "r26 同じ文言").uses, 1, "別の場面の同じ文言の回数は動かさない");
});

test("r26qa リファレンス: 消した型を戻す間に同じ文言が足されていたら重ねない。無い型を混ぜた削除は何も消さない", () => {
  setReference(SCENES, AI, { replaceAll: true });
  const del = deleteReferenceItems([itemOf(1, "r26 型1").id], "human");
  addReferenceItem(1, { pattern: "r26 型1", note: "足し直した" }, "human");
  assert.equal(restoreReferenceItems(JSON.parse(JSON.stringify(del)), "human"), 0);
  assert.equal(getReference().scenes.find((s) => s.no === 1)!.items.filter((i) => i.pattern === "r26 型1").length, 1);
  const keep = itemOf(2, "r26 同じ文言").id;
  throwsWith(() => deleteReferenceItems([keep, 999_999], "human"), /無い型/);
  assert.ok(itemOf(2, "r26 同じ文言"), "断った削除で、ある型を消さない");
});

test("r26qa リファレンス: 画面から足すのは場面の型の上限まで", () => {
  const items = Array.from({ length: 29 }, (_, i) => ({ pattern: `r26 上限の型${i}`, note: "n" }));
  setReference([{ no: 1, title: "着手", items }], AI, { replaceAll: true });
  addReferenceItem(1, { pattern: "r26 30件目", note: "n" }, "human");
  throwsWith(() => addReferenceItem(1, { pattern: "r26 31件目", note: "n" }, "human"), /30件まで/);
  assert.equal(getReference().scenes[0].items.length, 30);
});

test("r26qa ガント: Archive した物は終わった物として灰色で引き、締切超過にしない", () => {
  const archived: GanttInput = {
    id: "g1", seq: 1, title: "やめた物", status: "archived", project: null,
    scheduledDate: "2031-03-01", dueDate: "2031-03-05", timeBlockStart: null, doneDate: "2031-03-06",
  };
  const plan = buildGantt([archived], { from: "2031-03-03", days: 14, today: "2031-03-12", grouping: "none" });
  const [r] = plan.groups.flatMap((g) => g.rows);
  assert.equal(r.late, false);
  assert.deepEqual(r.segments.map((s) => s.tone), ["done"]);
});

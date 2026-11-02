/**
 * #279: 人の分が残るタスクで、AIの報告の後に「自分で続ける」を選べる。
 * #155 で、AIが書類の要否を調べ、住民票はハルキが取る依頼に、完了にする・続けて依頼する・取り下げるのどれも合わなかった
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { addComment, completeTask, createTask, getTask, listUnreviewed, reviewTask, updateTask, ValidationError } from "../lib/tasks";
import { sessionView } from "../lib/aiView";
import { computeStats } from "../lib/stats";
import { reportWithOpenNext } from "./reports";

const PRIV = "claude-code:private";
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE");

function reported(title: string, extra: Record<string, unknown> = {}) {
  const t = createTask({ title, status: "todo", assigneeType: "ai", assigneeId: PRIV, ...extra }, "human");
  updateTask(t.id, { status: "doing" }, `ai:${PRIV}`);
  completeTask(t.id, "続柄の書類は要る。残り(あなたの分): 住民票を取る", `ai:${PRIV}`);
  return t;
}

const inAnyBucket = (id: string) =>
  Object.values(sessionView(`ai:${PRIV}`).buckets).some((items) => items.some((v) => v.id === id));

test("自分で続けると、開いたまま自分の Todo に戻り、AIの名指しは外れる。報告は履歴に残り、AIの欄には出ない", () => {
  const before = computeStats().kpis.reviewTakenOver30d;
  const t = reported("R279 続柄の書類を確かめ、要るなら住民票を取る");
  const u = reviewTask(t.id, "takeover", undefined, "human")!;
  assert.equal(u.status, "todo");
  assert.equal(u.assigneeType, "human");
  assert.equal(u.assigneeId, null);
  assert.equal(u.completedAt, null);
  assert.ok(!listUnreviewed().some((x) => x.id === t.id), "人間の番(報告)から外れる");
  assert.ok(!inAnyBucket(t.id), "AIの欄(差し戻し・返信待ち・委任)にも出ない");
  assert.equal(computeStats().kpis.reviewTakenOver30d, before + 1);

  // 引き取った後の人間のコメントも、AIには届かない(人間の作業になった)
  addComment(t.id, "住民票を取りに行く", "human");
  assert.ok(!inAnyBucket(t.id));
  // 人間が自分で終えれば、ふつうの完了になる(報告には戻らない)
  assert.equal(updateTask(t.id, { status: "done" }, "human")?.completedBy, "human");
  assert.ok(!listUnreviewed().some((x) => x.id === t.id));
});

test("取り消すと、人間が選ぶ前の報告(報告待ち)へ戻る。報告したAIと名指しも戻る", () => {
  const before = computeStats().kpis.reviewTakenOver30d;
  const t = reported("R279 取り消す");
  const done = getTask(t.id)!;
  reviewTask(t.id, "takeover", undefined, "human");
  const back = reviewTask(t.id, "undo", undefined, "human")!;
  assert.equal(back.status, "doing");
  assert.equal(back.reportedBy, `ai:${PRIV}`);
  assert.equal(back.reportedAt, done.reportedAt);
  assert.equal(back.completedAt, null);
  assert.equal(back.assigneeType, "ai");
  assert.equal(back.assigneeId, PRIV);
  assert.equal(back.reviewedAt, null);
  assert.ok(listUnreviewed().some((x) => x.id === t.id), "報告として人間の番に戻る");
  assert.equal(computeStats().kpis.reviewTakenOver30d, before, "取り消した分は数えない");
  // 戻した後は、また選べる
  assert.equal(reviewTask(t.id, "approve", undefined, "human")?.reviewedBy, "human");
});

test("引き取った後に状態を動かした物は、取り消せない(人間の作業を消さない)", () => {
  const t = reported("R279 動かした後");
  reviewTask(t.id, "takeover", undefined, "human");
  updateTask(t.id, { status: "doing" }, "human");
  assert.throws(() => reviewTask(t.id, "undo", undefined, "human"), ValidationError);
  assert.equal(getTask(t.id)?.status, "doing");
});

test("次の回が開いた日課・Archive の報告・選び済みの報告・AIからは、自分で続けるを選べない", () => {
  // 次の回が開いたままの日課の報告(報告で完了にしていた頃の形)は、この回を開くと同じ日課が2本開く
  const daily = createTask({ title: "R279 日課", status: "todo", assigneeType: "ai", assigneeId: PRIV, recur: "day", scheduledDate: day(0) }, "human");
  updateTask(daily.id, { status: "doing" }, `ai:${PRIV}`);
  reportWithOpenNext(daily.id, `ai:${PRIV}`);
  assert.throws(() => reviewTask(daily.id, "takeover", undefined, "human"), /日課/);

  const archived = reported("R279 片付けた報告");
  updateTask(archived.id, { status: "archived" }, "human");
  assert.throws(() => reviewTask(archived.id, "takeover", undefined, "human"), ValidationError);

  const approved = reported("R279 完了にした");
  reviewTask(approved.id, "approve", undefined, "human");
  assert.throws(() => reviewTask(approved.id, "takeover", undefined, "human"), /選び済み/);

  const own = reported("R279 AIの自己判断");
  assert.throws(() => reviewTask(own.id, "takeover", undefined, `ai:${PRIV}`), ValidationError);
});

test("日課の報告も、次の回ができる前なら自分で続けられる(#459。次の回は自分で完了にした時にできる)", () => {
  const t = reported("R279 日課を引き取る", { recur: "day", scheduledDate: day(0) });
  const u = reviewTask(t.id, "takeover", undefined, "human")!;
  assert.equal(u.status, "todo");
  assert.equal(updateTask(t.id, { status: "done" }, "human")?.completedBy, "human");
});

test("人間担当のタスクをAIが報告した時も、自分で続けられる", () => {
  const t = createTask({ title: "R279 人間担当", status: "todo" }, "human");
  updateTask(t.id, { status: "doing" }, `ai:${PRIV}`);
  completeTask(t.id, "下書きを作った。残り(あなたの分): 送る", `ai:${PRIV}`);
  const u = reviewTask(t.id, "takeover", undefined, "human")!;
  assert.equal(u.status, "todo");
  assert.equal(u.assigneeType, "human");
});

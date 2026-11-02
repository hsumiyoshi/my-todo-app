/**
 * #458 先回りの下調べ。予定日が先のタスクの下調べだけを、AI 担当・予定日なしの子タスクにしてすぐ頼む。
 * 元のタスクは人間の担当に移し、予定日を人間の作業日として残す(AI 担当の予定日=着手日の決まりは変えない)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { activityFeed, addComment, completeTask, createTask, getTask, reviewTask, todayStr, updateTask, ValidationError } from "../lib/tasks";
import { sessionView } from "../lib/aiView";
import { PREP_TAG, prepReports, requestPrep } from "../lib/prep";
import { POST as prepRoute } from "../app/api/tasks/[id]/prep/route";
import { GET as taskRoute } from "../app/api/tasks/[id]/route";

const AI = "ai:claude-code:app-dev" as const;
const later = (n: number) => {
  const d = new Date(`${todayStr()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const delegated = () => sessionView(AI).buckets.delegatedTodo.map((i) => i.id);

test("AI に頼んだ予定日の先のタスク: 下調べの子タスクはすぐ AI に届き、元のタスクは予定日のまま人間の担当になる", () => {
  const work = later(8);
  const parent = createTask(
    {
      title: "旅行の行程を決める",
      description: "候補は京都と金沢",
      status: "todo",
      assigneeType: "ai",
      assigneeId: "claude-code:app-dev",
      scheduledDate: work,
      project: "private",
    },
    "human",
  );
  assert.ok(!delegated().includes(parent.id), "予定日が先なので、今は AI に届かない(前提)");
  const res = requestPrep(parent.id, "  移動時間を比べて  ", "human")!;
  assert.equal(res.created, true);
  const child = res.child;
  assert.equal(child.title, "下調べ: 旅行の行程を決める");
  assert.equal(child.assigneeType, "ai");
  assert.equal(child.assigneeId, "claude-code:app-dev", "名指しの AI に頼んでいた物は、同じ AI に頼む");
  assert.equal(child.parentId, parent.id);
  assert.deepEqual(child.tags, [PREP_TAG]);
  assert.equal(child.scheduledDate, null, "予定日なし = すぐ着手できる");
  assert.equal(child.dueDate, work, "下調べの締切は人間の作業日");
  assert.equal(child.project, "private");
  assert.equal(child.status, "todo");
  assert.match(child.description ?? "", new RegExp(`^#${parent.seq}「旅行の行程を決める」の下調べです。`));
  assert.match(child.description ?? "", /元のタスクの作業そのものは、しないでください。/);
  assert.match(child.description ?? "", /頼みたいこと: 移動時間を比べて/);
  assert.match(child.description ?? "", /元のタスクの説明:\n候補は京都と金沢/);
  assert.ok(delegated().includes(child.id), "下調べはすぐ AI に届く");
  const moved = getTask(parent.id)!;
  assert.equal(moved.assigneeType, "human");
  assert.equal(moved.assigneeId, null);
  assert.equal(moved.scheduledDate, work, "予定日は人間の作業日として残る");
  assert.equal(moved.status, "todo");
  const note = activityFeed(50).find((a) => a.taskId === parent.id && a.action === "comment");
  assert.ok(note && JSON.parse(note.detail ?? "{}").kind === "note", "元のタスクに定型記録を残す(AI への返信待ちにしない)");

  // 2度押しても増やさない
  const again = requestPrep(parent.id, undefined, "human")!;
  assert.equal(again.created, false);
  assert.equal(again.child.id, child.id);

  // AI が報告で閉じると、元のタスクの詳細に報告が出る
  assert.deepEqual(prepReports(parent.id), [{ id: child.id, seq: child.seq, status: "todo", report: null, at: null }]);
  completeTask(child.id, "京都は片道2時間15分、金沢は2時間30分", AI);
  const [r] = prepReports(parent.id);
  assert.equal(r.status, "doing", "報告待ち(#459)");
  assert.match(r.report ?? "", /京都は片道2時間15分/);
  // 報告待ちの間は、同じ下調べを返す。完了にした後は、もう一度頼める
  assert.equal(requestPrep(parent.id, undefined, "human")!.created, false);
  reviewTask(child.id, "approve", undefined, "human");
  assert.equal(prepReports(parent.id)[0].status, "done");
  assert.equal(requestPrep(parent.id, undefined, "human")!.created, true);
});

test("人間の担当のタスク: 担当は変えず、下調べは名指しなしで共有プールに出す", () => {
  const parent = createTask({ title: "見積りを出す", status: "todo", dueDate: later(5) }, "human");
  const { child } = requestPrep(parent.id, "", "human")!;
  assert.equal(getTask(parent.id)!.assigneeType, "human");
  assert.equal(child.assigneeType, "ai");
  assert.equal(child.assigneeId, null);
  assert.equal(child.dueDate, later(5), "予定日が無ければ締切を作業日とみなす");
  assert.doesNotMatch(child.description ?? "", /頼みたいこと/);
  // 別の下調べ(印の無い子タスク)は数えない
  createTask({ title: "ふつうの子", status: "todo", parentId: parent.id }, "human");
  assert.equal(prepReports(parent.id).length, 1);
});

test("頼む AI を選べる。空文字は名指しなし。選ばなければ元の名指しに合わせる", () => {
  const named = createTask(
    { title: "名指しの依頼", status: "todo", assigneeType: "ai", assigneeId: "claude-code:app-dev", scheduledDate: later(2) },
    "human",
  );
  assert.equal(
    requestPrep(named.id, undefined, "human", "claude-code:private")!.child.assigneeId,
    "claude-code:private",
    "別の AI を選べる",
  );
  const pool = createTask(
    { title: "どれでも", status: "todo", assigneeType: "ai", assigneeId: "claude-code:app-dev", scheduledDate: later(2) },
    "human",
  );
  assert.equal(requestPrep(pool.id, undefined, "human", "")!.child.assigneeId, null, "空文字は名指しなし");
  const mine = createTask({ title: "自分の物", status: "todo", scheduledDate: later(2) }, "human");
  assert.equal(
    requestPrep(mine.id, undefined, "human", "  claude-code:haruki  ")!.child.assigneeId,
    "claude-code:haruki",
    "前後の空白は外す",
  );
  const bad = createTask({ title: "名前が変", status: "todo", scheduledDate: later(2) }, "human");
  assert.throws(() => requestPrep(bad.id, undefined, "human", "ai:claude-code:private"), ValidationError, "ai: は付けない");
  assert.throws(() => requestPrep(bad.id, undefined, "human", "claude code"), ValidationError);
  assert.throws(() => requestPrep(bad.id, undefined, "human", "x".repeat(201)), ValidationError);
  assert.equal(getTask(bad.id)!.assigneeType, "human", "断った時は何も変えない");
});

test("終わったタスクには頼めない。無いタスクは null", () => {
  const t = createTask({ title: "済んだ物", status: "todo" }, "human");
  updateTask(t.id, { status: "done" }, "human");
  assert.throws(() => requestPrep(t.id, undefined, "human"), ValidationError);
  assert.equal(requestPrep("no-such-task", undefined, "human"), null);
  const open = createTask({ title: "長い頼み", status: "todo" }, "human");
  assert.throws(() => requestPrep(open.id, "あ".repeat(2001), "human"), ValidationError);
});

test("API: 人間だけが頼める。詳細の応答に下調べが載る", async () => {
  const parent = createTask({ title: "API で頼む", status: "todo", assigneeType: "ai", scheduledDate: later(3) }, "human");
  addComment(parent.id, "よろしく", "human");
  const req = (headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost/api/tasks/${parent.id}/prep`, {
      method: "POST",
      headers,
      body: JSON.stringify({ note: "相場を調べて", assigneeId: "claude-code:private" }),
    });
  const params = { params: Promise.resolve({ id: parent.id }) };
  process.env.API_TOKEN = "prep-458";
  try {
    const res = await prepRoute(req({ authorization: "Bearer prep-458", "x-actor-id": "claude-code:app-dev" }), params);
    assert.equal(res.status, 403, "AI は頼めない(元のタスクの担当を人間に移すため)");
  } finally {
    delete process.env.API_TOKEN;
  }
  const first = await prepRoute(req(), params);
  assert.equal(first.status, 201);
  const body = (await first.json()) as { child: { seq: number; description: string; assigneeId: string | null } };
  assert.match(body.child.description, /頼みたいこと: 相場を調べて/);
  assert.equal(body.child.assigneeId, "claude-code:private", "選んだ AI に頼む");
  assert.equal((await prepRoute(req(), params)).status, 200, "2度目は同じ下調べを返す");
  const missing = await prepRoute(req(), { params: Promise.resolve({ id: "no-such" }) });
  assert.equal(missing.status, 404);
  const detail = (await (await taskRoute(new NextRequest(`http://localhost/api/tasks/${parent.id}`), params)).json()) as {
    prep: { seq: number; report: string | null }[];
  };
  assert.deepEqual(
    detail.prep.map((p) => [p.seq, p.report]),
    [[body.child.seq, null]],
  );
});

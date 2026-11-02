/**
 * #457 サーバーの無駄な処理を減らす。数を数える所は行を読まずに数え、1件だけ確かめる所は全件を読まない。
 * どれも結果は前と同じであることを確かめる
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import {
  activityFeed,
  addComment,
  completeTask,
  countUnreviewed,
  createTask,
  latestCommentByTask,
  humanThreadByTask,
  listAnswered,
  listNeedsResponse,
  listUnreviewed,
  staleTasks,
  updateTask,
} from "../lib/tasks";
import { answerQuestion, askQuestion, countOpenQuestions, listOpenQuestions } from "../lib/questions";
import { addAttachments, listAttachments } from "../lib/attachments";
import { GET as countsRoute } from "../app/api/counts/route";
import { GET as activityRoute } from "../app/api/activity/route";
import { getLifelogDb } from "../lib/lifelog/db";
import { getVoiceDb } from "../lib/voice/db";
import { compactIfSparse } from "../lib/db";
import { listTasks } from "../lib/tasks";
import { GET as listRoute } from "../app/api/tasks/route";
import { runReminderJob } from "../lib/reminderJob";
import { attachments } from "../lib/schema";

const AI = "ai:claude-code:app-dev" as const;
const jpeg = (n: number) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, n, 0xff, 0xd9]);

test("未検収と判断待ちの数は、一覧の件数と同じ", () => {
  const a = createTask({ title: "AIの完了(未検収)", status: "todo", assigneeType: "ai", assigneeId: "claude-code:app-dev" }, "human");
  completeTask(a.id, "済ませました", AI);
  const b = createTask({ title: "人の完了", status: "todo" }, "human");
  updateTask(b.id, { status: "done" }, "human");
  const q1 = createTask({ title: "質問つき", status: "todo", assigneeType: "ai" }, "human");
  askQuestion(q1.id, "どちらにしますか?", ["A", "B"], AI);
  const q2 = createTask({ title: "答えた質問", status: "todo", assigneeType: "ai" }, "human");
  const asked = askQuestion(q2.id, "進めてよいですか?", undefined, AI);
  answerQuestion(asked.id, "どうぞ", "human");
  const q3 = createTask({ title: "閉じたタスクの質問", status: "todo", assigneeType: "ai" }, "human");
  askQuestion(q3.id, "まだ要りますか?", undefined, AI);
  updateTask(q3.id, { status: "archived" }, "human");
  assert.equal(countUnreviewed(), listUnreviewed().length);
  assert.equal(countUnreviewed(), 1);
  assert.equal(countOpenQuestions(), listOpenQuestions().length);
  assert.equal(countOpenQuestions(), 1);
});

test("/api/counts: stale=0 なら滞留を数えず、無ければ今までどおり返す", async () => {
  const full = (await (await countsRoute(new NextRequest("http://localhost/api/counts"))).json()) as Record<string, unknown>;
  assert.equal(full.stale, staleTasks().length);
  assert.equal(full.review, listUnreviewed().length);
  assert.equal(full.questions, listOpenQuestions().length);
  const lite = (await (await countsRoute(new NextRequest("http://localhost/api/counts?stale=0"))).json()) as Record<string, unknown>;
  assert.equal("stale" in lite, false);
  assert.deepEqual(lite.counts, full.counts);
  assert.equal(lite.review, full.review);
  assert.equal(lite.questions, full.questions);
});

test("滞留の判定は、閉じたタスクへの人間のコメントを数えなくても同じ", () => {
  const old = new Date(Date.now() - 30 * 86400_000).toISOString();
  const open = createTask({ title: "止まった Backlog", status: "backlog" }, "human");
  getDb().run(sql`UPDATE tasks SET updated_at = ${old} WHERE id = ${open.id}`);
  const closed = createTask({ title: "閉じた物", status: "todo" }, "human");
  addComment(closed.id, "メモ", "human");
  updateTask(closed.id, { status: "done" }, "human");
  const ids = staleTasks().map((s) => s.task.id);
  assert.ok(ids.includes(open.id), "触っていない Backlog は滞留に出る");
  assert.ok(!ids.includes(closed.id));
  // 人間がコメントすると、開いている物は滞留から外れる(更新日時が古いままでも、コメントの時刻で測る)
  addComment(open.id, "このまま寝かせる", "human");
  getDb().run(sql`UPDATE tasks SET updated_at = ${old} WHERE id = ${open.id}`);
  assert.ok(!staleTasks().some((s) => s.task.id === open.id));
});

test("通知の一覧: after を渡すと、その番号より後の行だけを新しい順に返す", async () => {
  const all = activityFeed(200);
  const pivot = all[3].id;
  const after = activityFeed(200, pivot);
  assert.deepEqual(
    after.map((a) => a.id),
    all.filter((a) => a.id > pivot).map((a) => a.id),
  );
  const t = createTask({ title: "あとから増えた行", status: "todo" }, "human");
  const fresh = activityFeed(100, all[0].id);
  assert.ok(fresh.length >= 1 && fresh.every((a) => a.id > all[0].id));
  assert.equal(fresh[0].taskId, t.id);
  const res = (await (await activityRoute(new NextRequest(`http://localhost/api/activity?limit=100&after=${all[0].id}`))).json()) as {
    activity: { id: number }[];
  };
  assert.deepEqual(
    res.activity.map((a) => a.id),
    fresh.map((a) => a.id),
  );
  // 数でない after は、全件の取得として扱う
  const bad = (await (await activityRoute(new NextRequest("http://localhost/api/activity?limit=5&after=x"))).json()) as {
    activity: unknown[];
  };
  assert.equal(bad.activity.length, 5);
});

test("回答の確かめ: 1件だけ渡しても、全件から選んだ時と同じ物を返す", () => {
  const t = createTask({ title: "回答待ち", status: "todo", assigneeType: "ai", assigneeId: "claude-code:app-dev" }, "human");
  const q = askQuestion(t.id, "色はどれにしますか?", ["青", "赤"], AI);
  answerQuestion(q.id, "青", "human");
  addComment(t.id, "濃いめで", "human");
  const other = createTask({ title: "別の回答待ち", status: "todo", assigneeType: "ai" }, "human");
  answerQuestion(askQuestion(other.id, "始めますか?", undefined, AI).id, "はい", "human");
  const one = listAnswered(t.id);
  assert.deepEqual(
    one,
    listAnswered().filter((a) => a.task.id === t.id),
  );
  assert.equal(one.length, 1);
  assert.equal(one[0].followUp, "濃いめで");
  assert.deepEqual(listAnswered("no-such-task"), []);
});

test("返信待ち: 作り済みの表を渡しても、自分で作った時と同じ", () => {
  const t = createTask({ title: "返事が要る", status: "todo", assigneeType: "ai", assigneeId: "claude-code:app-dev" }, "human");
  addComment(t.id, "これはどうなった?", "human");
  addComment(t.id, "急ぎです", "human");
  const pre = { latest: latestCommentByTask(), thread: humanThreadByTask() };
  assert.deepEqual(listNeedsResponse(pre), listNeedsResponse());
  assert.ok(listNeedsResponse(pre).some((n) => n.task.id === t.id && n.comments?.length === 2));
});

test("写真の一覧は、本体の後ろにある項目(添えた日時と人)を読まない", () => {
  const t = createTask({ title: "写真つき", status: "todo" }, "human");
  addAttachments(t.id, [{ data: jpeg(1) }, { data: jpeg(2) }], "human");
  const list = listAttachments(t.id);
  assert.equal(list.length, 2);
  for (const a of list) {
    assert.equal("createdAt" in a, false);
    assert.equal("createdBy" in a, false);
  }
});

test("索引と、読み込み置き場・WAL の上限を持つ", () => {
  const names = (table: string) => (getDb().all(sql.raw(`PRAGMA index_list(${table})`)) as { name: string }[]).map((r) => r.name);
  assert.ok(names("activity_log").includes("idx_activity_created"));
  assert.ok(names("activity_log").includes("idx_activity_action"));
  assert.ok(names("tasks").includes("idx_tasks_parent"));
  assert.deepEqual(getDb().all(sql`PRAGMA cache_size`), [{ cache_size: -4000 }]);
  assert.deepEqual(getDb().all(sql`PRAGMA journal_size_limit`), [{ journal_size_limit: 1048576 }]);
  // 通知の一覧は、表を全部読んで並べ替えずに索引で引く
  const plan = (
    getDb().all(sql`EXPLAIN QUERY PLAN SELECT id FROM activity_log ORDER BY created_at DESC, id DESC LIMIT 100`) as { detail: string }[]
  )
    .map((r) => r.detail)
    .join(" | ");
  assert.match(plan, /idx_activity_created/);
  assert.doesNotMatch(plan, /TEMP B-TREE/);
});

test("生活ログと音声の DB も、読み込み置き場と WAL の上限を持つ。生活ログは種類と時刻で引ける", () => {
  for (const db of [getLifelogDb(), getVoiceDb()]) {
    assert.deepEqual(db.all(sql`PRAGMA cache_size`), [{ cache_size: -1000 }]);
    assert.deepEqual(db.all(sql`PRAGMA journal_size_limit`), [{ journal_size_limit: 1048576 }]);
  }
  const plan = (
    getLifelogDb().all(
      sql`EXPLAIN QUERY PLAN SELECT at FROM lifelog_events WHERE kind IN ('location', 'web') AND at >= '2031-01-01' AND at < '2031-01-08'`,
    ) as { detail: string }[]
  )
    .map((r) => r.detail)
    .join(" | ");
  assert.match(plan, /idx_lifelog_kind/);
});

test("完了・Archive の一覧は、新しく閉じた順に件数を絞れる。開いている一覧と画面の種類には効かない", async () => {
  const stamp = (id: string, at: string) => getDb().run(sql`UPDATE tasks SET completed_at = ${at}, updated_at = ${at} WHERE id = ${id}`);
  const made: string[] = [];
  for (let i = 0; i < 5; i++) {
    const t = createTask({ title: `閉じた ${i}`, status: "todo" }, "human");
    updateTask(t.id, { status: "done" }, "human");
    made.push(t.id);
  }
  // 古く作った物を最後に閉じる(作った順でなく、閉じた順に並ぶこと)
  stamp(made[0], "2099-01-05T00:00:00.000Z");
  stamp(made[1], "2099-01-01T00:00:00.000Z");
  stamp(made[2], "2099-01-04T00:00:00.000Z");
  stamp(made[3], "2099-01-02T00:00:00.000Z");
  stamp(made[4], "2099-01-03T00:00:00.000Z");
  const top = listTasks({ statuses: ["done"], limit: 3 }).map((t) => t.id);
  assert.deepEqual(top, [made[0], made[2], made[4]]);
  const all = listTasks({ statuses: ["done"] });
  assert.ok(all.length >= 5, "件数を渡さなければ全件");
  const open = createTask({ title: "開いている", status: "todo" }, "human");
  assert.ok(listTasks({ statuses: ["todo"], limit: 1 }).length >= 1);
  assert.equal(listTasks({ statuses: ["todo"], limit: 1 }).length, listTasks({ statuses: ["todo"] }).length, "開いている一覧は絞らない");
  assert.ok(listTasks({ statuses: ["todo"] }).some((t) => t.id === open.id));
  const res = (await (await listRoute(new NextRequest("http://localhost/api/tasks?status=done&limit=2"))).json()) as {
    tasks: { id: string }[];
  };
  assert.deepEqual(
    res.tasks.map((t) => t.id),
    [made[0], made[2]],
  );
  const bad = (await (await listRoute(new NextRequest("http://localhost/api/tasks?status=done&limit=0"))).json()) as { tasks: unknown[] };
  assert.equal(bad.tasks.length, all.length, "1〜1000 でなければ絞らない");
});

test("空きが溜まったデータベースは、毎時の作業で詰める。空きが少なければ何もしない", async () => {
  assert.equal(compactIfSparse(), null, "まだ空きは無い");
  const t = createTask({ title: "大きな写真", status: "todo" }, "human");
  // JPEG の頭と終わりを付けた 2MB の写真を4枚(1枚 3MB まで)
  const photo = (i: number) =>
    Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2 * 1024 * 1024, 7), Buffer.from([i, 0xff, 0xd9])]);
  for (let i = 0; i < 4; i++) addAttachments(t.id, [{ data: photo(i) }], "human");
  getDb().delete(attachments).run();
  assert.equal(compactIfSparse(64 * 1024 * 1024), null, "決めた空きに届かなければ詰めない");
  const job = await runReminderJob();
  assert.ok(job.compacted, "毎時の作業が詰める");
  assert.ok(job.compacted!.after < job.compacted!.before - 4 * 1024 * 1024, JSON.stringify(job.compacted));
  assert.equal(compactIfSparse(), null, "詰めた後は空きが無い");
  assert.equal("compacted" in (await runReminderJob()), false);
});

test("start_session の履歴は、開いているタスクと選ぶ前の報告の分だけ読む(閉じたタスクの履歴を毎回読まない)", () => {
  const AI = "ai:claude-code:load457b";
  const open = createTask({ title: "開いている依頼", status: "todo", assigneeType: "ai" }, "human");
  addComment(open.id, "開いている物への指示", "human");
  const reported = createTask({ title: "選ぶ前の報告", status: "doing", assigneeType: "ai" }, "human");
  completeTask(reported.id, "報告", AI);
  addComment(reported.id, "報告への確認", "human");
  const closed = createTask({ title: "閉じた依頼", status: "todo", assigneeType: "ai" }, "human");
  addComment(closed.id, "閉じる前の指示", "human");
  updateTask(closed.id, { status: "done" }, "human");
  const latest = latestCommentByTask();
  const { threads } = humanThreadByTask();
  assert.equal(latest.get(open.id)?.text, "開いている物への指示");
  assert.equal(latest.get(reported.id)?.text, "報告への確認", "選ぶ前の報告への確認は返信待ちに要る");
  assert.ok(!latest.has(closed.id), "閉じたタスクは読まない");
  assert.ok(threads.has(open.id) && threads.has(reported.id) && !threads.has(closed.id));
  // 返信待ちの結果は前と同じ(開いている物と、選ぶ前の報告への確認が出る)
  const ids = listNeedsResponse().map((n) => n.task.id);
  assert.ok(ids.includes(open.id) && ids.includes(reported.id) && !ids.includes(closed.id));
});

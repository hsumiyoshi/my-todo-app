/** #359 今日の始め: 片付ける物の選び方(lib/dailyStart.ts)と、運用の点検(lib/nudges.ts・/api/nudges) */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { createTask, todayStr } from "../lib/tasks";
import { pickReason, pickRank, startOverdue, startPicks, PICK_LIMIT, type StartTask } from "../lib/dailyStart";
import { captureDrop, computeNudges, lastSeenDaysAgo, weeklyGap, WEEKLY_GAP_DAYS } from "../lib/nudges";
import { GET as nudgesRoute } from "../app/api/nudges/route";

const TODAY = "2026-10-27";
let n = 0;
const t = (o: Partial<StartTask>): StartTask => ({
  id: `t${++n}`,
  status: "todo",
  assigneeType: "human",
  waitingFor: null,
  dueDate: null,
  scheduledDate: null,
  priority: null,
  createdAt: `2026-10-0${(n % 9) + 1}T00:00:00Z`,
  ...o,
});

test("締切超過・持ち越し: 自分が動く物だけ。週次レビューの手順2と同じ顔ぶれ", () => {
  const due = t({ dueDate: "2026-10-26" });
  const carried = t({ scheduledDate: "2026-10-25" });
  const doingCarried = t({ status: "doing", scheduledDate: "2026-10-20" });
  const backlogDue = t({ status: "backlog", dueDate: "2026-10-01" });
  const list = [
    due,
    carried,
    doingCarried,
    backlogDue,
    t({ status: "backlog", scheduledDate: "2026-10-01" }), // Backlog の予定日は持ち越しではない
    t({ dueDate: "2026-10-27" }), // 今日が締切は過ぎていない
    t({ dueDate: "2026-10-26", assigneeType: "ai" }),
    t({ dueDate: "2026-10-26", waitingFor: "田中さん" }),
    t({ status: "inbox", dueDate: "2026-10-26" }),
  ];
  assert.deepEqual(new Set(startOverdue(list, TODAY).map((x) => x.id)), new Set([due.id, carried.id, doingCarried.id, backlogDue.id]));
  assert.equal(startOverdue(list, TODAY)[0].id, backlogDue.id, "日付の古い順");
  // 「質問:」で始まる待ちは他者待ちではない(判断待ちの印)
  assert.equal(startOverdue([t({ dueDate: "2026-10-26", waitingFor: "質問: どちらにしますか" })], TODAY).length, 1);
});

test("今日やる候補: 締切が近い物 → 作業中 → P0・P1 → 1週間以内の締切。3件まで", () => {
  const due2 = t({ dueDate: "2026-10-29" });
  const dueToday = t({ dueDate: "2026-10-27" });
  const doing = t({ status: "doing" });
  const p1 = t({ priority: 1 });
  const due6 = t({ dueDate: "2026-11-02" });
  const list = [due6, p1, doing, due2, dueToday];
  assert.deepEqual(startPicks(list, TODAY).map((x) => x.id), [dueToday.id, due2.id, doing.id]);
  assert.equal(PICK_LIMIT, 3);
  assert.deepEqual(startPicks(list, TODAY, 10).map((x) => x.id), [dueToday.id, due2.id, doing.id, p1.id, due6.id]);
  assert.equal(pickRank(t({ dueDate: "2026-11-04" }), TODAY), null, "締切が1週間より先は候補にしない");
  assert.equal(pickRank(t({ priority: 2 }), TODAY), null, "P2 は候補にしない");
  assert.equal(pickRank(t({ priority: 0 }), TODAY), 2);
});

test("今日やる候補に出さない物: やる日を決めた物・締切を過ぎた物・AI・他者待ち・Inbox・Backlog", () => {
  const list = [
    t({ dueDate: "2026-10-28", scheduledDate: "2026-10-27" }),
    t({ dueDate: "2026-10-28", scheduledDate: "2026-10-30" }),
    t({ dueDate: "2026-10-26" }),
    t({ dueDate: "2026-10-28", assigneeType: "ai" }),
    t({ dueDate: "2026-10-28", waitingFor: "田中さん" }),
    t({ status: "inbox", dueDate: "2026-10-28" }),
    t({ status: "backlog", dueDate: "2026-10-28" }),
  ];
  assert.deepEqual(startPicks(list, TODAY), []);
});

test("候補に挙げた理由の文", () => {
  assert.equal(pickReason(t({ dueDate: "2026-10-27" }), TODAY), "今日が締切");
  assert.equal(pickReason(t({ dueDate: "2026-11-02" }), TODAY), "締切 11/2");
  assert.equal(pickReason(t({ status: "doing" }), TODAY), "作業中");
  assert.equal(pickReason(t({ priority: 0 }), TODAY), "優先度 P0");
});

const NOW = new Date("2026-10-27T03:00:00Z");
const view = (at: string, path = "/") =>
  getDb().run(sql`INSERT INTO page_views (at, kind, path, device, app, sid) VALUES (${at}, 'view', ${path}, 'phone', 1, 'nudge1')`);

test("週次レビューの間: 8日以上空いたら知らせる。記録が8日に満たない間は知らせない", () => {
  getDb().run(sql`DELETE FROM page_views`);
  assert.equal(weeklyGap(NOW), null, "記録が無い");
  view("2026-10-24T03:00:00Z");
  assert.equal(weeklyGap(NOW), null, "記録を取り始めて3日");
  view("2026-10-10T03:00:00Z");
  assert.deepEqual(weeklyGap(NOW), { days: null }, "記録を取り始めて17日、一度も開いていない");
  view(`2026-10-${27 - WEEKLY_GAP_DAYS}T03:00:00Z`, "/weekly?step=2");
  assert.deepEqual(weeklyGap(NOW), { days: WEEKLY_GAP_DAYS });
  view("2026-10-20T03:00:00Z", "/weekly");
  assert.equal(weeklyGap(NOW), null, "7日前に開いた");
});

test("前に開いた日からの日数: 今日の記録は数えない", () => {
  getDb().run(sql`DELETE FROM page_views`);
  assert.equal(lastSeenDaysAgo(NOW), null);
  view("2026-10-23T03:00:00Z");
  view("2026-10-27T02:00:00Z");
  assert.equal(lastSeenDaysAgo(NOW), 4);
});

test("書き出しの減り: 直近7日が、前の4週の週平均の半分より少ない時だけ", () => {
  getDb().run(sql`DELETE FROM tasks`);
  const made = (days: number, count: number, actor: "human" | "ai:claude-code:app-dev" = "human") => {
    for (let i = 0; i < count; i++) {
      const task = createTask({ title: `書き出し ${days}-${i}` }, actor);
      const at = new Date(NOW.getTime() - days * 86400_000).toISOString();
      getDb().run(sql`UPDATE tasks SET created_at = ${at} WHERE id = ${task.id}`);
    }
  };
  made(10, 8);
  made(20, 8);
  made(30, 8); // 前の4週で24件 → 週6件
  made(2, 2);
  made(1, 5, "ai:claude-code:app-dev"); // AIの起票は数えない
  assert.deepEqual(captureDrop(NOW), { week: 2, usual: 6 });
  made(3, 1);
  assert.equal(captureDrop(NOW), null, "3件は週6件の半分なので減りではない");
  getDb().run(sql`DELETE FROM tasks`);
  made(10, 4);
  made(2, 0);
  assert.equal(captureDrop(NOW), null, "いつもが週1件では、減りを見ない");
});

test("ホームのカードの数: 締切超過・今日の候補・Inbox(7日より古い物)", async () => {
  getDb().run(sql`DELETE FROM tasks`);
  const today = todayStr();
  const before = (d: number) => {
    const x = new Date(`${today}T00:00:00`);
    x.setDate(x.getDate() + d);
    return x.toLocaleDateString("sv-SE");
  };
  createTask({ title: "過ぎた", status: "todo", dueDate: before(-1) }, "human");
  createTask({ title: "明日が締切", status: "todo", dueDate: before(1) }, "human");
  createTask({ title: "AIの", status: "todo", dueDate: before(1), assigneeType: "ai" }, "human");
  const old = createTask({ title: "古い Inbox", status: "inbox" }, "human");
  getDb().run(sql`UPDATE tasks SET created_at = ${new Date(Date.now() - 9 * 86400_000).toISOString()} WHERE id = ${old.id}`);
  createTask({ title: "新しい Inbox", status: "inbox" }, "human");
  const nd = computeNudges();
  assert.equal(nd.today, today);
  assert.equal(nd.overdue, 1);
  assert.equal(nd.picks, 1);
  assert.equal(nd.inbox, 2);
  assert.equal(nd.inboxOld, 1);
  const res = await nudgesRoute(new NextRequest("http://localhost/api/nudges"));
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as { overdue: number }).overdue, 1);
  process.env.APP_PASSWORD = "nudge-test-password";
  try {
    assert.equal((await nudgesRoute(new NextRequest("http://localhost/api/nudges"))).status, 401);
  } finally {
    delete process.env.APP_PASSWORD;
  }
});

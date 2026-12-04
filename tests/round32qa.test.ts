/**
 * 32回目のレビュー(QA)の壊し方を検出するテスト。
 * 31回目の後に足した物(#877・#879・#876・#893・#892・#906・#814)の、今のテストが素通りしそうな判定を固定する。
 * QA が考えた21個の壊し方(scripts/mutation.mjs の2314〜2334番)を、すべて検出する
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { completeTask, createTask, updateTask, claimTask, ValidationError } from "../lib/tasks";
import { unreadMessage } from "../lib/aiReads";
import { ALERT_LIMIT, alertsInWindow, markAlertSeen, raiseAlert } from "../lib/urgent";
import { addItem, cleanInterval, itemDetail, reviewItem, updateItem, viewOf, wakeRested, type LifeItem } from "../lib/items/store";
import { aiDisplayName } from "../lib/aiName";
import { maskDigits } from "../lib/trade/model";
import { readSummary, resetTradeCache, setTradeFetch } from "../lib/trade/client";
import { LAUNCH_BOOT, LAUNCH_DAY_KEY, NEW_VISIT_MS, VISIT_STATE_KEY } from "../lib/launch";
import { pagePath } from "../lib/pagePath";

const AI = "ai:claude-code:r32qa";

// ---- #879 断る文 ----

test("#879 断る文: 新しい5件を見せ、古い物の件数を添える。300字ちょうどは切らない", () => {
  const list = Array.from({ length: 7 }, (_, i) => ({ at: new Date(Date.UTC(2031, 2, 20, 1, i)).toISOString(), text: `コメント${i + 1}` }));
  const msg = unreadMessage(list);
  assert.ok(msg.includes("コメント7") && msg.includes("コメント3"), "新しい5件を見せる");
  assert.ok(!msg.includes("コメント1」") && !msg.includes("コメント2」"), "古い2件は見せない");
  assert.match(msg, /ほかに古い物が2件/);
  const five = unreadMessage(list.slice(0, 5));
  assert.doesNotMatch(five, /ほかに古い物/, "ちょうど5件なら、古い物の行を出さない");
  const exact = unreadMessage([{ at: list[0].at, text: "あ".repeat(300) }]);
  assert.ok(exact.includes(`「${"あ".repeat(300)}」`), "300字ちょうどは切らない");
  const over = unreadMessage([{ at: list[0].at, text: "あ".repeat(301) }]);
  assert.ok(over.includes(`「${"あ".repeat(300)}…」`), "301字は300字で切る");
});

// ---- #877 急ぎの知らせ ----

const alertTask = () => createTask({ title: "R32QA 知らせ", status: "todo", assigneeType: "ai" }, "human");

test("#877 24時間の数え方: ちょうど24時間前の物も数える。残りの数は使った後の数", () => {
  const t = alertTask();
  const now = new Date("2031-03-20T12:00:00Z");
  const who = "ai:claude-code:r32qa-window";
  const first = raiseAlert(t.id, "1件目", who as never, new Date(now.getTime() - 24 * 3600_000));
  assert.equal(first.remaining, ALERT_LIMIT - 1, "1件出したら、残りは4");
  assert.equal(alertsInWindow(who, now), 1, "ちょうど24時間前の物は、まだ数える");
  assert.equal(alertsInWindow(who, new Date(now.getTime() + 1)), 0, "1ミリ秒でも過ぎたら数えない");
});

test("#877 本文は前後の空白を落として残す。「見た」は1回だけ付く(2回目は時刻を変えない)", () => {
  const t = alertTask();
  const { alert } = raiseAlert(t.id, "  \n損の線まで残り20ドル\n  ", "ai:claude-code:r32qa-trim" as never);
  assert.equal(alert.text, "損の線まで残り20ドル");
  const row = () => getDb().get<{ text: string; seen_at: string | null }>(sql`SELECT text, seen_at FROM urgent_alerts WHERE id = ${alert.id}`)!;
  assert.equal(row().text, "損の線まで残り20ドル");
  assert.equal(markAlertSeen(alert.id, "human", new Date("2031-03-20T00:00:00Z")), true);
  assert.equal(markAlertSeen(alert.id, "human", new Date("2031-03-21T00:00:00Z")), false, "2回目は付けない");
  assert.equal(row().seen_at, "2031-03-20T00:00:00.000Z", "最初に見た時刻のまま");
});

// ---- #876 報告待ちの写し ----

test("#876 報告したAIでも、説明と一緒にほかの欄を送ると全体を断る(説明も変えない)", () => {
  const t = createTask({ title: "R32QA 報告待ち", status: "todo", assigneeType: "ai", description: "前の説明" }, "human");
  claimTask(t.id, AI as never);
  updateTask(t.id, { status: "doing" }, AI as never);
  completeTask(t.id, "何の話か: R32QA の報告です。\nあなたの分は、ありません。", AI as never);
  assert.ok(getDb().get<{ r: string | null }>(sql`SELECT reported_by AS r FROM tasks WHERE id = ${t.id}`)!.r === AI, "報告待ちになった");
  assert.throws(() => updateTask(t.id, { description: "新しい説明", dueDate: "2031-04-01" } as never, AI as never), /報告済み/);
  const cur = getDb().get<{ description: string | null; due: string | null }>(sql`SELECT description, due_date AS due FROM tasks WHERE id = ${t.id}`)!;
  assert.deepEqual([cur.description, cur.due], ["前の説明", null]);
  assert.equal(updateTask(t.id, { description: "新しい説明" } as never, AI as never)?.description, "新しい説明", "説明だけなら通る");
});

// ---- #814 呼び名 ----

test("#814 子の呼び名は、いちばん長く重なる親の呼び名に札を添える", () => {
  const aliases = { "ai:claude-code:app": "アプリAI", "ai:claude-code:app-dev": "開発AI" };
  assert.equal(aiDisplayName("ai:claude-code:app-dev-w1", aliases), "開発AI(w1)");
  assert.equal(aiDisplayName("ai:claude-code:app-x", aliases), "アプリAI(x)");
});

// ---- #893 もの・こと・人 ----

const TODAY = "2031-03-20";
const base = (o: Partial<LifeItem> = {}): LifeItem => ({
  id: 1,
  name: "母",
  category: "家族",
  kind: "人",
  what: null,
  want: null,
  measure: null,
  now: null,
  intervalDays: null,
  relation: null,
  nextMove: null,
  refs: [],
  dates: [],
  fields: [],
  plan: [],
  state: "active",
  restUntil: null,
  skipDate: null,
  createdAt: "2031-03-01T00:00:00.000Z",
  createdBy: "human",
  updatedAt: "2031-03-01T00:00:00.000Z",
  updatedBy: "human",
  ...o,
});

test("#893 項目の日付: 今日の日も次の日付に出す。近いは今日を含めて14日の内(14日目まで)", () => {
  const today = viewOf(base({ dates: [{ label: "誕生日", date: TODAY }] }), [], [], TODAY);
  assert.deepEqual([today.next?.date, today.soon], [TODAY, true], "今日の日");
  assert.equal(viewOf(base({ dates: [{ label: "車検", date: "2031-04-02" }] }), [], [], TODAY).soon, true, "13日先(14日目)は近い");
  assert.equal(viewOf(base({ dates: [{ label: "車検", date: "2031-04-03" }] }), [], [], TODAY).soon, false, "14日先(15日目)は近くない");
});

test("#893 間は1日から。0 や負の数は断る", () => {
  assert.equal(cleanInterval(1), 1);
  assert.equal(cleanInterval("14"), 14);
  assert.throws(() => cleanInterval(0));
  assert.throws(() => cleanInterval(-3));
});

test("#893 寝かせる: 間が無ければ30日。期限の日はまだ寝かせたまま。次の日に戻す。見ている物に戻すと期限を外す", () => {
  const it = addItem({ name: "R32QA 寝かせる" }, "human");
  const r = reviewItem(it.id, "rest", "human", TODAY);
  assert.deepEqual([r.item.state, r.item.restUntil], ["resting", "2031-04-19"], "間が無ければ30日");
  wakeRested("2031-04-19");
  assert.equal(itemDetail(it.id, "2031-04-19")!.item.state, "resting", "期限の日は寝かせたまま");
  wakeRested("2031-04-20");
  assert.deepEqual([itemDetail(it.id, "2031-04-20")!.item.state, itemDetail(it.id, "2031-04-20")!.item.restUntil], ["active", null]);
  const b = addItem({ name: "R32QA 戻す" }, "human");
  reviewItem(b.id, "rest", "human", TODAY);
  const back = updateItem(b.id, { state: "active" }, "ai:claude-code:r32qa");
  assert.equal(back.restUntil, null, "見ている物に戻したら、寝かせる期限を外す");
});

test("#893 段取りのタスクは、台帳に有る物だけを残す", () => {
  const t = createTask({ title: "R32QA 段取りのタスク", status: "todo" }, "human");
  const it = addItem({ name: "R32QA 段取り", plan: [{ text: "有る", taskId: t.id }, { text: "無い", taskId: "no-such-task" }] }, "ai:claude-code:r32qa");
  assert.deepEqual(
    it.plan.map((s) => s.taskId),
    [t.id, null]
  );
});

test("#893 準備する: 次の日付がタスクの物では選べない(同じ準備のタスクを2つ作らない)", () => {
  const it = addItem({ name: "R32QA 準備", dates: [{ label: "車検", date: "2031-03-25" }] }, "human");
  const first = reviewItem(it.id, "prepare", "human", TODAY);
  assert.ok(first.task, "1回目はタスクを起こす");
  assert.throws(() => reviewItem(it.id, "prepare", "human", TODAY), /項目の日付/, "2回目は、次の日付が準備のタスクなので断る");
  const n = getDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM item_links WHERE item_id = ${it.id}`)!.n;
  assert.equal(n, 1);
});

// ---- #892 トレード ----

test("#892 口座の番号: 5桁から伏せ、4桁は残す", () => {
  assert.equal(maskDigits("12345"), "…345");
  assert.equal(maskDigits("1234"), "1234");
  assert.equal(maskDigits("口座 10000123 の知らせ"), "口座 …123 の知らせ");
});

test("#892 30秒ちょうどで読み直す(30秒の内だけ持つ)", async () => {
  process.env.DUO_VIEW_KEY = "k";
  resetTradeCache();
  let calls = 0;
  setTradeFetch(async () => {
    calls++;
    return Response.json({ received: false });
  });
  const t = Date.parse("2031-03-20T00:00:00Z");
  await readSummary(t);
  await readSummary(t + 29_999);
  assert.equal(calls, 1, "30秒の内は読み直さない");
  await readSummary(t + 30_000);
  assert.equal(calls, 2, "30秒ちょうどで読み直す");
  setTradeFetch(null);
  resetTradeCache();
});

// ---- #906 A1・A2・A6 ----

function boot(seenAgoMs: number, path = "/todo") {
  const NOW = Date.parse("2031-03-20T03:00:00Z");
  const local = new Map<string, string>([[LAUNCH_DAY_KEY, "2031-03-20"]]);
  const session = new Map<string, string>([[VISIT_STATE_KEY, JSON.stringify({ sid: "abc123", path: "/x", since: 0, seen: NOW - seenAgoMs, hidden: true })]]);
  const store = (m: Map<string, string>) => ({ getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => m.set(k, v) });
  let replaced: string | null = null;
  const window = {
    matchMedia: () => ({ matches: true }),
    navigator: {},
    location: { pathname: path, search: "", replace: (to: string) => (replaced = to) },
    localStorage: store(local),
    sessionStorage: store(session),
  };
  const RealDate = Date;
  class FixedDate extends RealDate {
    static now() {
      return NOW;
    }
  }
  vm.runInNewContext(LAUNCH_BOOT, { window, Date: FixedDate, Intl, URLSearchParams, JSON, RegExp });
  return replaced === "/";
}

test("#906 A1: ちょうど30分の開き直しは、同じ利用の続き(components/PageLog.tsx と同じ <=)", () => {
  assert.equal(boot(NEW_VISIT_MS), false, "ちょうど30分はそのまま");
  assert.equal(boot(NEW_VISIT_MS + 1), true, "30分を過ぎたらホームへ");
});

test("#906 A6: 画面の中の印は1桁だけ残す。番号は伏せる", () => {
  assert.equal(pagePath("/weekly?step=2"), "/weekly?step=2");
  assert.equal(pagePath("/weekly?step=12"), "/weekly");
  assert.equal(pagePath("/items/12"), "/items/:id");
  assert.equal(pagePath("/items/abc"), "/other");
});

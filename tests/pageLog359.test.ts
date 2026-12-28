/** #359 画面の行き来の記録(lib/pagePath.ts・lib/pageLog.ts・/api/page-log・通知の src) */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { TASK_STATUSES } from "../lib/schema";
import { KNOWN_PAGES, OTHER_PAGE, pagePath, STATUS_PAGES } from "../lib/pagePath";
import { appendPageLog, cleanPageEvent, PAGE_LOG_KEEP_DAYS, recentPageEvents, usageSummary } from "../lib/pageLog";
import { pushSource, withPushSource } from "../lib/push";
import { POST as pageLogRoute } from "../app/api/page-log/route";

// 日本時間でも UTC でも同じ日になる時刻(03:00〜12:00 UTC)で書く
const NOW = new Date("2026-10-27T12:00:00Z");
const at = (h: number, m = 0, day = 27) => new Date(Date.UTC(2026, 9, day, h, m)).toISOString();
const ev = (o: Record<string, unknown>) => ({ at: at(3), kind: "view", path: "/", device: "phone", app: true, sid: "abc123", ...o });
const clear = () => getDb().run(sql`DELETE FROM page_views`);

test("画面の道: タスクの番号とタグの名前を伏せ、知らない道はまとめる", () => {
  assert.equal(pagePath("/tasks/fd849480-a7a5-4d3f-848b-b117acd47738"), "/tasks/:id");
  assert.equal(pagePath("/tags/%E5%AE%B6%E4%BA%8B"), "/tags/:tag");
  assert.equal(pagePath("/inbox"), "/inbox");
  assert.equal(pagePath("/waiting_ext/"), "/waiting_ext", "末尾の / は外す");
  assert.equal(pagePath("/"), "/");
  assert.equal(pagePath("/weekly?step=2"), "/weekly?step=2");
  assert.equal(pagePath("/weekly?step=家事"), "/weekly", "決めた形でない引数は外す");
  assert.equal(pagePath("/timeline?mode=week&q=1"), "/timeline?mode=week");
  assert.equal(pagePath("/ai?task=fd849480-a7a5-4d3f-848b-b117acd47738"), "/ai", "タスクの番号の引数は残さない");
  assert.equal(pagePath("/?q=12&src=push-question"), "/");
  assert.equal(pagePath("/tasks/1/edit"), OTHER_PAGE);
  assert.equal(pagePath("/家計の明細"), OTHER_PAGE);
  assert.equal(pagePath("/login"), OTHER_PAGE, "ログインの画面は記録しない");
  assert.equal(pagePath("//evil.example/x"), OTHER_PAGE);
  assert.deepEqual(STATUS_PAGES, [...TASK_STATUSES], "ステータス別リストの道は TASK_STATUSES と同じ");
  assert.ok(KNOWN_PAGES.includes("/weekly") && KNOWN_PAGES.includes("/tasks/:id") && !KNOWN_PAGES.includes("/login"));
  // #906 の A6: テーマ・言葉の表・作業の画面が、記録に出ていなかった。名前と番号は伏せる
  assert.equal(pagePath("/glossary"), "/glossary");
  assert.equal(pagePath("/themes"), "/themes");
  assert.equal(pagePath("/themes/ロボット"), "/themes/:id");
  assert.equal(pagePath("/work/12"), "/work/:id");
  assert.equal(pagePath("/paths/3#step-2"), "/paths/:id", "道筋(#1757)。段の番号も残さない");
});

test("アプリの画面(app の page.tsx)は、ログインを除いて、すべて記録に出る(#906 の A6。足した画面を書き忘れない)", () => {
  const app = path.join(__dirname, "../app");
  const pages: string[] = [];
  const walk = (dir: string, route: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory() && e.name !== "api") walk(path.join(dir, e.name), `${route}/${e.name}`);
      else if (e.name === "page.tsx") pages.push(route || "/");
    }
  };
  walk(app, "");
  // [status] は状態の名前、ほかの [x] は番号か名前に置き換えて試す
  const sample = (r: string) => r.replace("[status]", "todo").replace(/\[[^\]]+\]/g, "12");
  const missing = pages.filter((r) => r !== "/login" && pagePath(sample(r)) === OTHER_PAGE);
  assert.deepEqual(missing, [], "記録に出ない画面");
  for (const r of pages.filter((r) => r !== "/login")) assert.ok(KNOWN_PAGES.includes(pagePath(sample(r)).split("?")[0]), `${r} を KNOWN_PAGES に`);
});

test("記録の1件: 道は伏せ直し、読めない物は捨てる", () => {
  const e = cleanPageEvent(ev({ path: "/tasks/xyz", from: "/tags/秘密", stayMs: 1234.6, src: "push-daily-digest", title: "タスクの題名" }), NOW);
  assert.deepEqual(e, { at: at(3), kind: "view", path: "/tasks/:id", from: "/tags/:tag", stayMs: 1235, src: "push-daily-digest", device: "phone", app: true, sid: "abc123" });
  assert.equal(cleanPageEvent(ev({ stayMs: 3 * 3600_000 }), NOW)?.stayMs, null, "2時間より長い滞在は数えない");
  assert.equal(cleanPageEvent(ev({ stayMs: -5 }), NOW)?.stayMs, null);
  assert.equal(cleanPageEvent(ev({ src: "https://evil.example" }), NOW)?.src, null, "通知の種類の形でない src は捨てる");
  assert.equal(cleanPageEvent(ev({ device: "tablet", app: "yes" }), NOW)?.device, "pc");
  assert.equal(cleanPageEvent(ev({ device: "tablet", app: "yes" }), NOW)?.app, false);
  assert.equal(cleanPageEvent(ev({ kind: "click" }), NOW), null);
  assert.equal(cleanPageEvent(ev({ sid: "<x>" }), NOW), null);
  assert.equal(cleanPageEvent(ev({ path: 12 }), NOW), null);
  assert.equal(cleanPageEvent(ev({ path: "/" + "a".repeat(400) }), NOW), null);
  assert.equal(cleanPageEvent(ev({ at: "2026-10-01T00:00:00Z" }), NOW), null, "1週間より前");
  assert.equal(cleanPageEvent(ev({ at: "2026-10-27T12:10:00Z" }), NOW), null, "5分より先");
  assert.equal(cleanPageEvent(null, NOW), null);
});

test("記録は1回に50件まで受け取り、180日より古い物は消す", () => {
  clear();
  assert.equal(appendPageLog("not a list", NOW), 0);
  const many = Array.from({ length: 60 }, (_, i) => ev({ at: new Date(NOW.getTime() - (60 - i) * 1000).toISOString() }));
  assert.equal(appendPageLog(many, NOW), 50, "多すぎる分は古い方を捨てる");
  assert.equal(recentPageEvents(1)[0].at, many[59].at, "新しい方が残る");
  // 古い記録を直に入れ、次に受け取った時に消えることを見る
  const old = new Date(NOW.getTime() - (PAGE_LOG_KEEP_DAYS + 1) * 86400_000).toISOString();
  getDb().run(sql`INSERT INTO page_views (at, kind, path, device, app, sid) VALUES (${old}, 'view', '/', 'pc', 0, 'old111')`);
  appendPageLog([ev({})], NOW);
  assert.equal(getDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM page_views WHERE sid = 'old111'`)!.n, 0);
  assert.equal(recentPageEvents(200).length, 51);
});

test("使われ方のまとめ: 開いた回数・滞在・移り・入口・通知・使っていない画面", () => {
  clear();
  appendPageLog(
    [
      // 1回目: 通知からホームを開き、Inbox 整理へ、AI へ。離れる
      ev({ at: at(3, 0), path: "/", src: "push-daily-digest", sid: "visit1" }),
      ev({ at: at(3, 1), path: "/process", from: "/", stayMs: 60_000, sid: "visit1" }),
      ev({ at: at(3, 3), kind: "modal", path: "/tasks/:id", from: "/process", sid: "visit1" }),
      ev({ at: at(3, 4), path: "/ai", from: "/process", stayMs: 180_000, sid: "visit1" }),
      ev({ at: at(3, 5), kind: "leave", path: "/ai", stayMs: 30_000, sid: "visit1" }),
      // 2回目(前の日。PC): ホーム → Inbox 整理
      ev({ at: at(5, 0, 26), path: "/", device: "pc", app: false, sid: "visit2" }),
      ev({ at: at(5, 2, 26), path: "/process", from: "/", stayMs: 120_000, device: "pc", app: false, sid: "visit2" }),
    ],
    NOW
  );
  const s = usageSummary(7, NOW);
  assert.equal(s.from, "2026-10-21");
  assert.equal(s.to, "2026-10-27");
  assert.deepEqual(s.totals, { views: 5, visits: 2, activeDays: 2, modals: 1 });
  assert.equal(s.byDay.length, 7);
  assert.deepEqual(s.byDay.at(-1), { date: "2026-10-27", visits: 1, views: 3 });
  assert.deepEqual(s.byDay.at(-2), { date: "2026-10-26", visits: 1, views: 2 });
  assert.deepEqual(s.pages.find((p) => p.path === "/"), { path: "/", views: 2, avgStaySec: 90, phone: 1, pc: 1 }, "ホームの滞在は 60秒と120秒の平均");
  assert.equal(s.pages.find((p) => p.path === "/ai")?.avgStaySec, 30, "離れた時の滞在も数える");
  assert.equal(s.pages.find((p) => p.path === "/process")?.avgStaySec, 180);
  assert.deepEqual(s.transitions[0], { from: "/", to: "/process", count: 2 });
  assert.deepEqual(s.entrances, [{ path: "/", count: 2 }]);
  assert.deepEqual(s.modalsFrom, [{ path: "/process", count: 1 }]);
  assert.deepEqual(s.pushOpens, [{ src: "push-daily-digest", count: 1 }]);
  assert.ok(s.unused.includes("/gantt") && s.unused.includes("/weekly"));
  assert.ok(!s.unused.includes("/process") && !s.unused.includes("/"));
  assert.ok(!s.unused.includes("/tasks/:id"), "一覧の上でタスクを開いていれば、タスクの画面は使っている");
  assert.equal(usageSummary(1, NOW).totals.visits, 1, "期間の外の記録は数えない");
});

test("記録の API は人間の画面だけが送れる", async () => {
  clear();
  const post = (headers: Record<string, string> = {}, body = JSON.stringify({ entries: [ev({ at: new Date().toISOString() })] })) =>
    pageLogRoute(new NextRequest("http://localhost/api/page-log", { method: "POST", headers: { "content-type": "application/json", ...headers }, body }));
  const ok = await post();
  assert.equal(ok.status, 200);
  assert.equal(((await ok.json()) as { saved: number }).saved, 1);
  assert.equal((await post({}, "{")).status, 400);
  assert.equal((await post({}, "x".repeat(40_000))).status, 413);
  process.env.API_TOKEN = "pl-359";
  try {
    const ai = await post({ authorization: "Bearer pl-359", "x-actor-id": "claude-code:app-dev" });
    assert.equal(ai.status, 403, "AIの鍵では書けない");
  } finally {
    delete process.env.API_TOKEN;
  }
  process.env.APP_PASSWORD = "pl-test-password";
  try {
    assert.equal((await post()).status, 401, "ログインしていなければ断る");
  } finally {
    delete process.env.APP_PASSWORD;
  }
});

test("通知を押して開く道に、通知の種類を付ける", () => {
  assert.equal(pushSource("daily-digest"), "push-daily-digest");
  assert.equal(pushSource("ai-dispatch-fd849480-a7a5-4d3f-848b-b117acd47738"), "push-ai-dispatch", "タスクの番号は外す");
  assert.equal(pushSource("question-12"), "push-question");
  assert.equal(pushSource("security-login_fail"), "push-security-login_fail");
  assert.equal(pushSource(undefined), "push-other");
  assert.equal(withPushSource("/", "daily-digest"), "/?src=push-daily-digest");
  assert.equal(withPushSource("/?q=12", "question-12"), "/?q=12&src=push-question");
  assert.equal(withPushSource("/ai?task=x#reply", "reply-x"), "/ai?task=x&src=push-reply-x#reply");
  // 付けた src は、記録の形として受け取れる
  assert.notEqual(cleanPageEvent(ev({ src: pushSource("security-login_fail") }), NOW)?.src, null);
});

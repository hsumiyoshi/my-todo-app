/**
 * #1122 の A: おかえりのまとめ。人間は「間が空くと状況を忘れる」と書いた。
 * 12時間以上あけて開くと、前に開いた時からの変化と、最後に触っていたタスクを、ホームの一番上に出す(lib/welcomeBack.ts)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { completeTask, createTask } from "../lib/tasks";
import { issueSession, SESSION_COOKIE } from "../lib/auth";
import { AWAY_MS, awayGap, dismissWelcome, SHOW_MS, shouldShow, welcomeCard } from "../lib/welcomeBack";
import { GET as welcomeRoute } from "../app/api/welcome-back/route";

const H = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

test("12時間以上あいた所を探す。今の利用の記録がまだ無ければ、今を戻った時刻にする", () => {
  const now = Date.parse("2031-03-15T09:00:00Z");
  // 前の日の夜に使い、今朝開いた(今の利用の記録はまだ届いていない)
  const gap = awayGap([iso(now - 26 * H), iso(now - 14 * H)], new Date(now));
  assert.deepEqual(gap, { since: iso(now - 14 * H), back: iso(now) });
  // 今の利用の記録が届いた後は、その最初の時刻が戻った時刻
  const gap2 = awayGap([iso(now - 14 * H), iso(now - 30 * 60_000), iso(now - 10 * 60_000)], new Date(now));
  assert.deepEqual(gap2, { since: iso(now - 14 * H), back: iso(now - 30 * 60_000) });
});

test("12時間より短い間は、同じ利用とみなす。前の利用が無ければ出さない", () => {
  const now = Date.parse("2031-03-15T09:00:00Z");
  assert.equal(awayGap([iso(now - 11 * H), iso(now - 2 * H)], new Date(now)), null, "11時間あけただけ");
  assert.equal(awayGap([], new Date(now)), null, "初めて使う");
  // ちょうど12時間は、あけた事にする
  assert.ok(awayGap([iso(now - AWAY_MS)], new Date(now)));
  // 11時間ずつ並んだ使い方は、ずっと同じ利用
  assert.equal(awayGap([iso(now - 33 * H), iso(now - 22 * H), iso(now - 11 * H)], new Date(now)), null);
});

test("戻ってから3時間だけ出す。戻った後に閉じたら出さない", () => {
  const now = Date.parse("2031-03-15T09:00:00Z");
  const gap = { since: iso(now - 20 * H), back: iso(now - H) };
  assert.equal(shouldShow(gap, new Date(now), null), true);
  assert.equal(shouldShow({ ...gap, back: iso(now - SHOW_MS - 60_000) }, new Date(now), null), false, "戻ってから3時間を過ぎた");
  assert.equal(shouldShow(gap, new Date(now), iso(now - 30 * 60_000)), false, "戻った後に閉じた");
  assert.equal(shouldShow(gap, new Date(now), iso(now - 30 * H)), true, "閉じたのは前の時");
  assert.equal(shouldShow(null, new Date(now), null), false);
});

const view = (at: string) =>
  getDb().run(sql`INSERT INTO page_views (at, kind, path, from_path, stay_ms, src, device, app, sid) VALUES (${at}, 'view', '/', NULL, NULL, NULL, 'phone', 1, 's1')`);
const touch = (taskId: string, at: string) =>
  getDb().run(sql`INSERT INTO activity_log (task_id, actor, action, detail, created_at) VALUES (${taskId}, 'human', 'update', NULL, ${at})`);

test("まとめの中身: 前に開いた後の AI の報告・あなたの番・近づいた締切・最後に触っていたタスク", () => {
  const now = new Date();
  const since = iso(now.getTime() - 20 * H);
  view(iso(now.getTime() - 22 * H));
  view(since);
  const today = now.toLocaleDateString("sv-SE");
  const shift = (days: number) => {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };
  // 前に開いた後に、AI が報告した
  const asked = createTask({ title: "WB 見積りを集める", status: "todo", assigneeType: "ai" }, "human");
  completeTask(asked.id, "集めました", "ai:claude-code:wb");
  // 締切: 過ぎた物・2日後・10日後(出さない)・済んだ物(出さない)・AI の物(出さない)
  const late = createTask({ title: "WB 過ぎた締切", status: "todo", dueDate: shift(-1) }, "human");
  createTask({ title: "WB 2日後の締切", status: "todo", dueDate: shift(2) }, "human");
  createTask({ title: "WB 10日後の締切", status: "todo", dueDate: shift(10) }, "human");
  createTask({ title: "WB 済んだ締切", status: "done", dueDate: shift(1) }, "human");
  createTask({ title: "WB AI の締切", status: "todo", assigneeType: "ai", dueDate: shift(1) }, "human");
  // 前の利用で触ったタスク(離れる前)。済んだ物は出さない。離れた後に触った物は「前の利用」ではない
  const a = createTask({ title: "WB 書類を書く", status: "doing" }, "human");
  const b = createTask({ title: "WB 部品を選ぶ", status: "todo" }, "human");
  const c = createTask({ title: "WB 済んだ作業", status: "done" }, "human");
  getDb().run(sql`UPDATE tasks SET ai_digest = ${"見積りは2社まで集めた\n残りは1社"} WHERE id = ${a.id}`);
  touch(b.id, iso(now.getTime() - 23 * H));
  touch(a.id, iso(now.getTime() - 21 * H));
  touch(c.id, iso(now.getTime() - 20.5 * H));
  touch(late.id, iso(now.getTime() - H));

  const card = welcomeCard(now, today);
  assert.ok(card, "20時間あけて開いたので出す");
  assert.equal(card.since, since);
  assert.ok(card.reports.count >= 1);
  assert.ok(card.reports.items.some((t) => t.title === "WB 見積りを集める"));
  assert.ok(card.turn.review >= 1, "報告はあなたの番に数える");
  assert.deepEqual(
    card.due.filter((t) => t.title.startsWith("WB ")).map((t) => t.title),
    ["WB 過ぎた締切", "WB 2日後の締切"]
  );
  assert.deepEqual(
    card.touched.map((t) => t.title),
    ["WB 書類を書く", "WB 部品を選ぶ"],
    "新しい順。済んだ物と、離れた後に触った物は入れない"
  );
  assert.equal(card.touched[0].digest, "見積りは2社まで集めた", "AI の要約の1行目を添える");
  assert.equal(card.touched[0].status, "doing");

  // 閉じると、次に12時間以上あけて開くまで出さない
  dismissWelcome(now);
  assert.equal(welcomeCard(now, today), null);
  // 今の利用の記録がまだ届いていない間に、閉じて開き直しても出さない(戻った時刻を「今」と数え、もう一度出していた)
  assert.equal(welcomeCard(new Date(now.getTime() + 2_000), today), null, "閉じた2秒後に開き直した");
  assert.equal(welcomeCard(new Date(now.getTime() + 11 * H), today), null, "閉じてから12時間たっていない");
  // 閉じた後にまた12時間以上あければ出す。前に開いたのは、閉じた時刻
  assert.equal(welcomeCard(new Date(now.getTime() + 13 * H), today)?.since, iso(now.getTime()));
});

test("まとめを読むのは人間だけ", async () => {
  process.env.API_TOKEN = "wb-1122";
  try {
    const ai = await welcomeRoute(new NextRequest("http://localhost/api/welcome-back", { headers: { authorization: "Bearer wb-1122", "x-actor-id": "claude-code:app-dev" } }));
    assert.equal(ai.status, 403);
    const human = await welcomeRoute(
      new NextRequest("http://localhost/api/welcome-back", { headers: { origin: "http://localhost", cookie: `${SESSION_COOKIE}=${issueSession()}` } })
    );
    assert.equal(human.status, 200);
    assert.ok("card" in (await human.json()));
  } finally {
    delete process.env.API_TOKEN;
  }
});

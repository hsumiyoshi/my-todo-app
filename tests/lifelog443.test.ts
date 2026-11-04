/**
 * #443 記録庫: 受け口の様子を、AIにも見せる(MCP の lifelog_intake)。人間が「どのAIでも読めてよい」と選んだ。
 * 見せるのは、種類ごとの最後に受けた時刻と件数、健康を受けた日付、最後に断った時刻と理由だけ。中身は見せない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getLifelogDb } from "../lib/lifelog/db";
import { INTAKE_HEALTH_DAYS, intakeSummary, noteIntakeRefused, receive } from "../lib/lifelog/store";

const reset = () => {
  getLifelogDb().run(sql`DELETE FROM lifelog_events`);
  getLifelogDb().run(sql`DELETE FROM lifelog_meta`);
};
const T1 = new Date("2031-07-10T00:00:00Z");
const T2 = new Date("2031-07-10T03:00:00Z");
const point = (min: number, n: number) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: [139.7 + n * 0.001, 35.66] },
  properties: { timestamp: new Date(T1.getTime() - min * 60_000).toISOString(), horizontal_accuracy: 10 },
});

test("受けた物が無い時は、種類ごとに時刻なし・0件を返す", () => {
  reset();
  const s = intakeSummary(T2);
  assert.deepEqual(
    s.kinds.map((k) => [k.kind, k.lastReceivedAt, k.lastBatch, k.last24h]),
    [
      ["location", null, 0, 0],
      ["payment", null, 0, 0],
      ["app", null, 0, 0],
      ["health", null, 0, 0],
      ["web", null, 0, 0],
      ["mood", null, 0, 0],
    ]
  );
  assert.deepEqual(s.healthDays, []);
  assert.equal(s.lastRefused, null);
});

test("種類ごとに、最後に受けた時刻・その送りの件数・24時間に受けた件数を返す", () => {
  reset();
  // 1回目: 位置3点(Overland)。2回目: 位置1点と決済1件
  receive({ locations: [point(30, 0), point(20, 1), point(10, 2)] }, T1);
  receive({ events: [{ type: "location", at: "2031-07-10T11:50:00+09:00", lat: 35.67, lon: 139.71 }, { type: "payment", at: "2031-07-10T11:55:00+09:00", merchant: "テストの店", amount: 300 }] }, T2);
  const byKind = Object.fromEntries(intakeSummary(T2).kinds.map((k) => [k.kind, k]));
  assert.deepEqual(byKind.location, { kind: "location", lastReceivedAt: T2.toISOString(), lastBatch: 1, last24h: 4 });
  assert.deepEqual(byKind.payment, { kind: "payment", lastReceivedAt: T2.toISOString(), lastBatch: 1, last24h: 1 });
  assert.equal(byKind.app.lastReceivedAt, null);
  // 24時間より前に受けた分は、24時間の件数に入れない(最後に受けた時刻は残す)
  const later = new Date(T1.getTime() + 25 * 3_600_000);
  const after = Object.fromEntries(intakeSummary(later).kinds.map((k) => [k.kind, k]));
  assert.deepEqual([after.location.last24h, after.location.lastBatch], [1, 1]);
});

test("健康は、受けた日付と受けた時刻を新しい日から返す。14日より前の日は返さない", () => {
  reset();
  const now = new Date("2031-07-20T03:00:00Z"); // 日本時間 7/20 12:00
  receive({ type: "health", date: "2031-07-19", steps: 8000 }, now);
  receive({ type: "health", date: "2031-07-07", steps: 6000 }, now); // 14日前(7/7)は入る
  receive({ type: "health", date: "2031-07-06", steps: 5000 }, now); // 15日前は入らない
  const s = intakeSummary(now);
  assert.equal(INTAKE_HEALTH_DAYS, 14);
  assert.deepEqual(s.healthDays, [
    { day: "2031-07-19", receivedAt: now.toISOString(), read: ["steps"], unread: [] },
    { day: "2031-07-07", receivedAt: now.toISOString(), read: ["steps"], unread: [] },
  ]);
});

test("最後に断った時刻と理由を返す。中身(歩数・位置・店・金額・URL)は返さない", () => {
  reset();
  receive({ type: "health", date: "2031-07-10", steps: 8123 }, T2);
  receive({ events: [{ type: "location", at: "2031-07-10T11:50:00+09:00", lat: 35.6789, lon: 139.7654 }, { type: "payment", at: "2031-07-10T11:55:00+09:00", merchant: "テストの店", amount: 777 }, { type: "web", at: "2031-07-10T11:56:00+09:00", url: "https://example.com/secret-page", title: "見たページ" }, { type: "app", at: "2031-07-10T11:57:00+09:00", app: "テストのアプリ", action: "open" }] }, T2);
  noteIntakeRefused(400, "at の時刻が範囲の外です", T2);
  const s = intakeSummary(T2);
  assert.deepEqual(s.lastRefused, { at: T2.toISOString(), status: 400, reason: "at の時刻が範囲の外です" });
  const text = JSON.stringify(s);
  for (const secret of ["8123", "35.6789", "139.7654", "テストの店", "777", "example.com", "見たページ", "テストのアプリ"]) {
    assert.ok(!text.includes(secret), `中身を返していない: ${secret}`);
  }
});

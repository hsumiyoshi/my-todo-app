/**
 * #445 記録庫: 健康の値に単位が付いていても読む。ショートカットの「統計を計算」の結果は、文字に入れると「8,123 歩」のように単位が付く。
 * 読めなかった値は、送られた文字と一緒に残して画面で見せる。受け口の様子(lifelog_intake)には、読めた値と読めなかった値の名前だけを出す
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getLifelogDb } from "../lib/lifelog/db";
import { intakeSummary, listDay, receive } from "../lib/lifelog/store";

const NOW = new Date("2031-08-02T03:00:00Z");
const DAY = "2031-08-01";
const reset = () => {
  getLifelogDb().run(sql`DELETE FROM lifelog_events`);
  getLifelogDb().run(sql`DELETE FROM lifelog_meta`);
};
const health = (values: Record<string, unknown>) => {
  reset();
  receive({ type: "health", date: DAY, ...values }, NOW);
  return listDay(DAY).health;
};

test("単位の付いた値を読む(歩・km・階。カンマと空白も外す)", () => {
  assert.deepEqual(health({ steps: "8,123 歩", distance_km: "5.62 km", floors: "12 階" }), { steps: 8123, distanceKm: 5.62, floors: 12 });
  assert.deepEqual(health({ steps: "8123歩", distance_km: "5.6km", floors: "12階" }), { steps: 8123, distanceKm: 5.6, floors: 12 });
  // 英語の表示の端末と、全角の数字・「㎞」
  assert.deepEqual(health({ steps: "8,123 Steps", distance_km: "3.5 mi", floors: "4 floors" }), { steps: 8123, distanceKm: 5.63, floors: 4 });
  assert.deepEqual(health({ steps: "８１２３ 歩", distance_km: "５.６ ㎞" }), { steps: 8123, distanceKm: 5.6 });
});

test("距離が m(メートル)で届いたら km に直す", () => {
  assert.deepEqual(health({ distance_km: "5,620 m" }), { distanceKm: 5.62 });
  assert.deepEqual(health({ distance_km: "830メートル" }), { distanceKm: 0.83 });
});

test("単位なし・数のままの値は、今までどおり読む", () => {
  assert.deepEqual(health({ steps: 8123, distance_km: "5.6", floors: "12" }), { steps: 8123, distanceKm: 5.6, floors: 12 });
});

test("読めなかった値は、送られた文字と一緒に残す。読めた値は残す", () => {
  assert.deepEqual(health({ steps: "8,123 歩", distance_km: "5.6 km", floors: "たくさん" }), {
    steps: 8123,
    distanceKm: 5.6,
    unread: [{ field: "floors", raw: "たくさん" }],
  });
  // 送る名前と合わない単位・負の数・数でない形も、読めなかった値にする
  assert.deepEqual(health({ steps: "5.6 km", distance_km: -1, floors: { value: 3 } }), {
    unread: [
      { field: "steps", raw: "5.6 km" },
      { field: "distance_km", raw: "-1" },
      { field: "floors", raw: '{"value":3}' },
    ],
  });
});

test("空の値は、送られなかった物として扱う(読めなかった値にしない)", () => {
  assert.deepEqual(health({ steps: "8123", distance_km: "", floors: null }), { steps: 8123 });
});

test("送られた文字は40字までにし、長い数字の並びは下4桁だけ残す", () => {
  const h = health({ steps: "あ".repeat(50), floors: "12345678901234 階段" });
  assert.equal(h?.unread?.[0].raw, "あ".repeat(40));
  assert.equal(h?.unread?.[1].raw, "****1234 階段");
});

test("受け口の様子には、読めた値と読めなかった値の名前だけを出す。数と送られた文字は出さない", () => {
  reset();
  receive({ type: "health", date: DAY, steps: "8,123 歩", distance_km: "5.6 km", floors: "たくさん" }, NOW);
  receive({ type: "health", date: "2031-07-31", steps: 7001 }, NOW);
  const s = intakeSummary(NOW);
  assert.deepEqual(s.healthDays, [
    { day: DAY, receivedAt: NOW.toISOString(), read: ["steps", "distance_km"], unread: ["floors"] },
    { day: "2031-07-31", receivedAt: NOW.toISOString(), read: ["steps"], unread: [] },
  ]);
  const text = JSON.stringify(s);
  for (const secret of ["8123", "8,123", "5.6", "7001", "たくさん"]) assert.ok(!text.includes(secret), `中身を出していない: ${secret}`);
});

test("前に値を捨てて data={} で残った日は、読めた値も読めなかった値も空で出す", () => {
  reset();
  getLifelogDb().run(
    sql`INSERT INTO lifelog_events (kind, at, day, data, dedupe_key, received_at) VALUES ('health', '2031-07-31T15:00:00.000Z', ${DAY}, '{}', ${`health:${DAY}`}, ${NOW.toISOString()})`
  );
  assert.deepEqual(intakeSummary(NOW).healthDays, [{ day: DAY, receivedAt: NOW.toISOString(), read: [], unread: [] }]);
  assert.deepEqual(listDay(DAY).health, {});
});

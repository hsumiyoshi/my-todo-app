/**
 * #439 記録庫: 店名が空の決済も受けて残す。
 * ウォレットの取引の作動で、店名が空のまま届くことがある。断ると、その決済は時刻も金額も残らなかった
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getLifelogDb } from "../lib/lifelog/db";
import { listDay, receive, type PaymentData } from "../lib/lifelog/store";

const NOW = new Date("2031-06-02T03:00:00Z");
const DAY = "2031-06-02";
const reset = () => getLifelogDb().run(sql`DELETE FROM lifelog_events`);
const payments = () =>
  listDay(DAY)
    .events.filter((e) => e.kind === "payment")
    .map((e) => e.data as PaymentData);

test("店名が空・空白・無い決済も受け、時刻と金額を残す(店名は持たない)", () => {
  reset();
  const r1 = receive({ type: "payment", at: "2031-06-02T08:00:00+09:00", merchant: "", amount: 480 }, NOW);
  const r2 = receive({ type: "payment", at: "2031-06-02T08:10:00+09:00", merchant: "  ", amount: "¥1,200", card: "テストカード" }, NOW);
  const r3 = receive({ type: "payment", at: "2031-06-02T08:20:00+09:00", merchant: null }, NOW);
  const r4 = receive({ type: "payment", at: "2031-06-02T08:30:00+09:00" }, NOW);
  assert.deepEqual([r1.added, r2.added, r3.added, r4.added], [1, 1, 1, 1]);
  const got = payments();
  assert.equal(got.length, 4);
  // 古い順に並ぶ
  assert.deepEqual(got, [{ amount: 480 }, { amount: 1200, card: "テストカード" }, {}, {}]);
  assert.ok(got.every((d) => !("merchant" in d)), "空の店名は持たない(画面は「店名なし」と出す)");
});

test("店名の無い決済も、同じ時刻・同じ金額の送り直しは1件にまとめ、金額が違えば別に残す", () => {
  reset();
  const at = "2031-06-02T09:00:00+09:00";
  const a = receive({ type: "payment", at, merchant: "", amount: 300 }, NOW);
  const again = receive({ type: "payment", at, amount: 300 }, NOW);
  const other = receive({ type: "payment", at, merchant: "", amount: 500 }, NOW);
  assert.deepEqual([a.added, again.duplicates, other.added], [1, 1, 1]);
  // 同じ時刻・金額でも、店名がある決済は別に残す(店名の空の送りと取り違えない)
  const named = receive({ type: "payment", at, merchant: "テストの店", amount: 300 }, NOW);
  assert.equal(named.added, 1);
  assert.equal(payments().length, 3);
});

test("店名がある決済は今までどおり残す。文字でない店名は断る", () => {
  reset();
  receive({ type: "payment", at: "2031-06-02T10:00:00+09:00", merchant: "  テストの店  ", amount: 100 }, NOW);
  assert.deepEqual(payments(), [{ merchant: "テストの店", amount: 100 }]);
  assert.throws(() => receive({ type: "payment", at: "2031-06-02T10:05:00+09:00", merchant: 123 }, NOW), /店名は文字で/);
});

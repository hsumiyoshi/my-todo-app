/**
 * #446 記録庫: 同じアプリの「閉じた」が、開かないまま続いたら2つ目から出さない。
 * iPhone のショートカットの「閉じた時」は、裏に行った時と、アプリの一覧から払って消した時の両方で動き、閉じた数が多く見えた
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getLifelogDb } from "../lib/lifelog/db";
import { listDay, receive, type AppData } from "../lib/lifelog/store";

const NOW = new Date("2031-09-02T12:00:00Z");
const DAY = "2031-09-02";
const reset = () => {
  getLifelogDb().run(sql`DELETE FROM lifelog_events`);
  getLifelogDb().run(sql`DELETE FROM lifelog_meta`);
};
const app = (hhmmss: string, name: string, action: string) => receive({ type: "app", at: `${DAY}T${hhmmss}+09:00`, app: name, action }, NOW);
const shown = () => {
  const d = listDay(DAY);
  return { lines: d.events.map((e) => `${e.at.slice(11, 19)} ${(e.data as AppData).app} ${(e.data as AppData).action}`), hidden: d.hiddenCloses };
};

test("開いた→閉じた→閉じたは、最初の閉じただけを出す", () => {
  reset();
  app("13:03:10", "LINE", "open");
  app("13:03:40", "LINE", "close");
  app("13:03:55", "LINE", "close");
  assert.deepEqual(shown(), { lines: ["04:03:10 LINE open", "04:03:40 LINE close"], hidden: 1 });
});

test("次に開く前に届いた閉じたも出さない。開くと、また閉じたを1つ出す", () => {
  reset();
  app("13:03:10", "LINE", "open");
  app("13:03:40", "LINE", "close");
  app("13:45:01", "LINE", "close");
  app("13:45:05", "LINE", "open");
  app("13:45:30", "LINE", "close");
  app("14:19:00", "LINE", "close");
  assert.deepEqual(shown(), {
    lines: ["04:03:10 LINE open", "04:03:40 LINE close", "04:45:05 LINE open", "04:45:30 LINE close"],
    hidden: 2,
  });
});

test("アプリごとに見る。別のアプリの閉じたは、続いた閉じたに数えない", () => {
  reset();
  app("09:00:00", "LINE", "open");
  app("09:01:00", "LINE", "close");
  app("09:02:00", "Safari", "close");
  app("09:03:00", "Safari", "close");
  assert.deepEqual(shown(), { lines: ["00:00:00 LINE open", "00:01:00 LINE close", "00:02:00 Safari close"], hidden: 1 });
});

test("開いたが続いても、閉じたが1つずつでも、そのまま出す。アプリ以外の記録はそのまま", () => {
  reset();
  app("09:00:00", "LINE", "open");
  app("09:05:00", "LINE", "open");
  app("09:06:00", "LINE", "close");
  receive({ type: "payment", at: `${DAY}T09:07:00+09:00`, merchant: "テストの店", amount: 100 }, NOW);
  app("09:08:00", "LINE", "open");
  app("09:09:00", "LINE", "close");
  const d = listDay(DAY);
  assert.equal(d.hiddenCloses, 0);
  assert.deepEqual(d.events.map((e) => e.kind), ["app", "app", "app", "payment", "app", "app"]);
});

test("記録は消さない。除くのは見せる時だけ", () => {
  reset();
  app("13:03:10", "LINE", "open");
  app("13:03:40", "LINE", "close");
  app("13:03:55", "LINE", "close");
  assert.equal(getLifelogDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM lifelog_events WHERE kind = 'app'`)!.n, 3);
});

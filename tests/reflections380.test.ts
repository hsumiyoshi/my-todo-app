/** #380 週次レビューの最初に、自分の言葉で書く答え(lib/reflections.ts・/api/reflections) */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { cleanAnswers, REFLECTION_MAX, reflectionsFor, reflectionWeek, saveReflection, targetWeek } from "../lib/reflections";
import { GET as getRoute, PUT as putRoute } from "../app/api/reflections/route";

const clear = () => getDb().run(sql`DELETE FROM reflections`);
const A = (concern: string, wish = "", letGo = "") => ({ concern, wish, letGo });

test("週の頭は日曜(画面のカレンダーと同じ)", () => {
  assert.equal(reflectionWeek("2026-10-25"), "2026-10-25", "日曜はその日");
  assert.equal(reflectionWeek("2026-10-26"), "2026-10-25", "月曜は前の日曜");
  assert.equal(reflectionWeek("2026-10-31"), "2026-10-25", "土曜も同じ週");
  assert.equal(reflectionWeek("2026-11-01"), "2026-11-01");
  assert.equal(reflectionWeek("2027-01-02"), "2026-12-27", "年をまたぐ");
});

test("書き込む週: 画面が読んだ週が今週か先週なら、その週に書く", () => {
  // 土曜の夜に書き始め、日曜になってから送った
  assert.equal(targetWeek("2026-10-25", "2026-11-01"), "2026-10-25");
  assert.equal(targetWeek("2026-11-01", "2026-11-01"), "2026-11-01");
  // 2週より前・先の週・形の違う物は、今週に書く
  assert.equal(targetWeek("2026-10-18", "2026-11-01"), "2026-11-01");
  assert.equal(targetWeek("2026-11-08", "2026-11-01"), "2026-11-01");
  assert.equal(targetWeek("2026-10-26", "2026-10-29"), "2026-10-25", "日曜でない日は、その週の扱いにしない");
  assert.equal(targetWeek(undefined, "2026-10-29"), "2026-10-25");
  assert.equal(targetWeek("x", "2026-10-29"), "2026-10-25");
});

test("答えの確かめ: 前後の空白は落とし、長すぎる物や文字でない物は断る(黙って切らない)", () => {
  assert.deepEqual(cleanAnswers({ concern: "  引っ越し  ", wish: "決める\n", letGo: "" }), A("引っ越し", "決める"));
  assert.deepEqual(cleanAnswers({ concern: "a" }), A("a"), "書いていない問いは空");
  assert.deepEqual(cleanAnswers({ concern: "x".repeat(REFLECTION_MAX) })?.concern.length, REFLECTION_MAX);
  assert.equal(cleanAnswers({ concern: "x".repeat(REFLECTION_MAX + 1) }), null);
  assert.equal(cleanAnswers({ wish: 3 }), null);
  assert.equal(cleanAnswers(null), null);
  assert.equal(cleanAnswers("text"), null);
});

test("週ごとに1件残し、書き直すと上書きし、前回は前の週の一番新しい物", () => {
  clear();
  saveReflection("2026-10-11", A("二つ前"), new Date("2026-10-12T00:00:00Z"));
  saveReflection("2026-10-18", A("先週の気がかり", "先週の望み", "先週やめる"), new Date("2026-10-19T00:00:00Z"));
  saveReflection("2026-10-25", A("今週"), new Date("2026-10-26T00:00:00Z"));
  saveReflection("2026-10-25", A("今週・書き直し", "決める"), new Date("2026-10-27T00:00:00Z"));
  const r = reflectionsFor("2026-10-29");
  assert.equal(r.week, "2026-10-25");
  assert.deepEqual(r.current, { week: "2026-10-25", ...A("今週・書き直し", "決める"), updatedAt: "2026-10-27T00:00:00.000Z" });
  assert.equal(r.previous?.week, "2026-10-18");
  assert.equal(r.previous?.letGo, "先週やめる");
  // まだ書いていない週: 今週は空で、前回は書いた週
  const next = reflectionsFor("2026-11-02");
  assert.equal(next.current, null);
  assert.equal(next.previous?.week, "2026-10-25");
  // 一度も書いていない
  clear();
  assert.deepEqual(reflectionsFor("2026-10-29"), { week: "2026-10-25", current: null, previous: null });
});

test("3つとも空にすると、その週の答えを消す(空の記録を残さない)", () => {
  clear();
  saveReflection("2026-10-25", A("書いた"));
  assert.equal(saveReflection("2026-10-25", A("")), null);
  assert.equal(reflectionsFor("2026-10-29").current, null);
  assert.equal(getDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM reflections`)!.n, 0);
});

test("API は人間の画面だけが読み書きでき、AIの鍵では読めない", async () => {
  clear();
  const req = (method: string, headers: Record<string, string> = {}, body?: string) =>
    new NextRequest("http://localhost/api/reflections", { method, headers: { "content-type": "application/json", ...headers }, body });
  const put = await putRoute(req("PUT", {}, JSON.stringify(A("引っ越しの段取り", "今週中に業者を決める"))));
  assert.equal(put.status, 200);
  const saved = (await put.json()) as { week: string; current: { concern: string } };
  assert.equal(saved.current.concern, "引っ越しの段取り");
  const got = (await (await getRoute(req("GET"))).json()) as { week: string; current: { wish: string } | null };
  assert.equal(got.week, saved.week);
  assert.equal(got.current?.wish, "今週中に業者を決める");
  assert.equal((await putRoute(req("PUT", {}, "{"))).status, 400);
  assert.equal((await putRoute(req("PUT", {}, JSON.stringify({ concern: "x".repeat(REFLECTION_MAX + 1) })))).status, 400);
  assert.equal((await putRoute(req("PUT", {}, "x".repeat(20_000)))).status, 413);
  process.env.API_TOKEN = "rf-380";
  try {
    const ai = { authorization: "Bearer rf-380", "x-actor-id": "claude-code:app-dev" };
    assert.equal((await getRoute(req("GET", ai))).status, 403, "AIの鍵では読めない");
    assert.equal((await putRoute(req("PUT", ai, JSON.stringify(A("AIが書く"))))).status, 403, "AIの鍵では書けない");
  } finally {
    delete process.env.API_TOKEN;
  }
  assert.equal(reflectionsFor(saved.week).current?.concern, "引っ越しの段取り", "断った書き込みは残らない");
  process.env.APP_PASSWORD = "rf-test-password";
  try {
    assert.equal((await getRoute(req("GET"))).status, 401, "ログインしていなければ断る");
  } finally {
    delete process.env.APP_PASSWORD;
  }
});

/**
 * 「今週の目標を選ぶ」の欄を閉じた印をデータベースに残す(#1496 の A)。
 * 人間は「今週の目標が、スマホとWebで同期していないように見える」と書いた。調べると「決めた」「あとで」が押した端末にだけ残り、
 * 押していない端末では選ぶ欄が出続けていた。直し方 A(データベースに残し、全部の端末で閉じる)を選んだ
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { saveFrameSettings } from "../lib/frames";
import { threeOverview } from "../lib/three/overview";
import { hideWeekPrompt, weekPromptHidden } from "../lib/three/promptHide";
import { POST as promptPost } from "../app/api/three/prompt/route";

const SUN = "2026-12-13"; // 週の始め(日曜。#1164)
const THU = "2026-12-17";
const SAT = "2026-12-19";
const NEXT_SUN = "2026-12-20";

const reset = () => {
  const db = getDb();
  db.run(sql`DELETE FROM meta WHERE key LIKE 'three.%'`);
  db.run(sql`DELETE FROM tasks`);
  db.run(sql`DELETE FROM goals`);
  saveFrameSettings({ categories: [{ id: "robot", name: "ロボット" }], restId: null, rules: [], slots: [] });
};

test("決めた: その週(日曜〜土曜)の間は、どの日でも選ぶ欄を出さない。次の週はまた出す", () => {
  reset();
  assert.ok(threeOverview(THU, false).weekPrompt, "押す前は、日中に出す");
  hideWeekPrompt("week", THU);
  for (const d of [SUN, THU, SAT]) assert.equal(threeOverview(d, false).weekPrompt, null, `${d} は同じ週なので出さない`);
  assert.equal(threeOverview(SUN, true).weekPrompt, null, "日曜の夜も出さない");
  assert.ok(threeOverview(NEXT_SUN, false).weekPrompt, "次の週は、また選べる");
  assert.ok(threeOverview(NEXT_SUN, true).weekPrompt, "次の週の日曜の夜も選べる");
});

test("あとで: その日だけ閉じる。次の日はまた出す", () => {
  reset();
  hideWeekPrompt("today", THU);
  assert.equal(weekPromptHidden(THU), true);
  assert.equal(threeOverview(THU, false).weekPrompt, null);
  assert.equal(weekPromptHidden("2026-12-18"), false);
  assert.ok(threeOverview("2026-12-18", false).weekPrompt, "次の日は出す");
});

test("2回押しても1つの印。おかしい送り物は断る", () => {
  reset();
  hideWeekPrompt("week", THU, new Date("2026-12-17T01:00:00Z"));
  hideWeekPrompt("week", SAT, new Date("2026-12-17T02:00:00Z"));
  const rows = getDb().all<{ key: string; value: string }>(sql`SELECT key, value FROM meta WHERE key LIKE 'three.%'`);
  assert.deepEqual(rows, [{ key: `three.week_done.${SUN}`, value: "2026-12-17T02:00:00.000Z" }], "同じ週は、週の始めの日の1行");
  assert.throws(() => hideWeekPrompt("month", THU), /scope は week か today/);
  assert.throws(() => hideWeekPrompt("week", "12-17"), /YYYY-MM-DD/);
  assert.throws(() => hideWeekPrompt("week", "2026-13-40"), /YYYY-MM-DD/);
});

test("口(/api/three/prompt): 人間だけ。押すと、ほかの端末の読み直しでも選ぶ欄が消える", async () => {
  reset();
  const req = (body: unknown, headers: Record<string, string> = {}) =>
    new NextRequest("http://localhost/api/three/prompt", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  assert.equal((await promptPost(req({ scope: "week" }))).status, 400, "日付が無い");
  const ok = await promptPost(req({ scope: "week", date: THU }));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { hidden: { scope: "week", date: THU } });
  assert.equal(threeOverview(THU, false).weekPrompt, null, "別の端末が読んでも、出さない");
  process.env.API_TOKEN = "three-1496";
  try {
    const ai = { authorization: "Bearer three-1496", "x-actor-id": "claude-code:app-dev" };
    assert.equal((await promptPost(req({ scope: "today", date: "2026-12-18" }, ai))).status, 403, "AI は押せない");
    assert.equal(weekPromptHidden("2026-12-25"), false);
  } finally {
    delete process.env.API_TOKEN;
  }
});

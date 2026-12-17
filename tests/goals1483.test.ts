/**
 * ホームの今週の目標を目立たせる(#1483 の A)。
 * 人間は「今週の目標に存在感が無い」と書き、見本から A(目標の欄を強め、今日やるの数を添える)を選んだ(質問652)。
 * サーバーは、今日やるの各タスクに分野(テーマ)を添え、分野の名前も返す。画面は分野ごとに数える
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { createTask, updateTask } from "../lib/tasks";
import { saveFrameSettings } from "../lib/frames";
import { setToday, todayTasks } from "../lib/todayMark";
import { themeCounts } from "../lib/todayMarkRules";
import { GET as todayGet } from "../app/api/today/route";

const S = {
  categories: [
    { id: "work", name: "仕事" },
    { id: "home", name: "家のこと" },
    { id: "rest", name: "その他" },
  ],
  restId: "rest",
  rules: [
    { kind: "plan", value: "提案1483", categoryId: "work" },
    { kind: "tag", value: "家", categoryId: "home" },
  ],
  slots: [],
};
const reset = () => {
  const db = getDb();
  db.run(sql`DELETE FROM tasks`);
  db.run(sql`DELETE FROM meta WHERE key = 'frames.settings'`);
  saveFrameSettings(S);
};
const now = new Date("2026-12-17T10:00:00+09:00");
const flag = (title: string, extra: Record<string, unknown> = {}, at = now) => {
  const t = createTask({ title, status: "todo", ...extra }, "human");
  setToday(t.id, true, "human", at);
  return t;
};

test("今日やるの各タスクに、分野(予定の札・タグの決まり。どれにも当たらなければ残りの分野)を添える", () => {
  reset();
  const a = flag("【提案1483】資料を直す");
  const b = flag("押し入れの片付け", { tags: ["家"] });
  const c = flag("名前の決まっていない用事");
  const byId = Object.fromEntries(todayTasks(now).map((t) => [t.id, t.todayTheme]));
  assert.deepEqual(byId, { [a.id]: "work", [b.id]: "home", [c.id]: "rest" });
});

test("分野ごとの数: 済んだ物も数え、済みの数を添える。分野の無い物は数えない", () => {
  const list = [
    { todayTheme: "work", status: "todo" },
    { todayTheme: "work", status: "done" },
    { todayTheme: "home", status: "doing" },
    { todayTheme: null, status: "todo" },
    { status: "todo" },
  ];
  assert.deepEqual(themeCounts(list), { work: { total: 2, done: 1 }, home: { total: 1, done: 0 } });
  assert.deepEqual(themeCounts([]), {});
});

test("一覧の口(GET /api/today)は、分野の名前(themes)と、各タスクの分野を返す", async () => {
  reset();
  // 一覧の口は今の時計で読むので、旗も今の時計で付ける
  const a = flag("【提案1483】見積を出す", {}, new Date());
  updateTask(a.id, { status: "done" }, "human");
  const res = await todayGet(new NextRequest("http://localhost/api/today"));
  assert.equal(res.status, 200);
  const body = (await res.json()) as { themes: { id: string; name: string }[]; tasks: { id: string; todayTheme: string | null; status: string }[] };
  assert.deepEqual(body.themes, [
    { id: "work", name: "仕事" },
    { id: "home", name: "家のこと" },
    { id: "rest", name: "その他" },
  ]);
  assert.deepEqual(body.tasks.map((t) => [t.todayTheme, t.status]), [["work", "done"]]);
  assert.deepEqual(themeCounts(body.tasks), { work: { total: 1, done: 1 } });
});

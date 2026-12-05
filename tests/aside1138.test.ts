/**
 * #1138: タスクの窓にも「あとで」を付けた(人間が「窓にも付ける」を選んだ)。
 * 窓に出すかの決まり(lib/asideRule.ts)と、しまっているかを読む口(GET /api/tasks/:id/aside)を確かめる。
 * しまい方・戻り方は #998 と同じ(tests/aside998.test.ts)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { addComment, createTask } from "../lib/tasks";
import { asideUntil, setAside } from "../lib/aside";
import { backAtLabel, canAside } from "../lib/asideRule";
import { issueSession, SESSION_COOKIE } from "../lib/auth";
import { GET as asideGet } from "../app/api/tasks/[id]/aside/route";

test("窓に出すか: AI の担当・判断待ち・報告のある物。終わった物と、人間だけのタスクには出さない", () => {
  assert.equal(canAside({ status: "todo", assigneeType: "ai" }), true, "AI の番");
  assert.equal(canAside({ status: "doing", assigneeType: "ai", reportedAt: "2031-01-01T00:00:00Z" }), true, "報告を選ぶ番");
  assert.equal(canAside({ status: "waiting", assigneeType: "human" }), true, "AI の質問に答える番(人間の担当でも)");
  assert.equal(canAside({ status: "doing", assigneeType: "human", reportedAt: "2031-01-01T00:00:00Z" }), true, "人間の担当への AI の報告");
  assert.equal(canAside({ status: "todo", assigneeType: "human" }), false, "人間だけのタスク");
  assert.equal(canAside({ status: "done", assigneeType: "ai" }), false);
  assert.equal(canAside({ status: "archived", assigneeType: "ai", reportedAt: "2031-01-01T00:00:00Z" }), false);
});

test("戻る時刻の書き方: 今日・明日はそう書き、それより先は日付。分からなければ「次の朝」", () => {
  const now = new Date(2031, 2, 10, 20, 0);
  assert.equal(backAtLabel(new Date(2031, 2, 10, 23, 5).toISOString(), now), "今日 23:05 ");
  assert.equal(backAtLabel(new Date(2031, 2, 11, 7, 0).toISOString(), now), "明日 7:00 ");
  assert.equal(backAtLabel(new Date(2031, 2, 13, 7, 0).toISOString(), now), "3/13 7:00 ");
  assert.equal(backAtLabel(null, now), "次の朝");
});

test("しまっているかを読む口: しまった物は戻る時刻、書いた後は null。人間の画面だけ", async () => {
  const t = createTask({ title: "AS1138 窓からしまう", status: "todo", assigneeType: "ai" }, "human");
  const get = (headers: Record<string, string>) => asideGet(new NextRequest(`http://localhost/api/tasks/${t.id}/aside`, { headers }), { params: Promise.resolve({ id: t.id }) });
  const human = { origin: "http://localhost", cookie: `${SESSION_COOKIE}=${issueSession()}` };
  assert.deepEqual(await (await get(human)).json(), { aside: null });
  // 1分前が朝(7時)の前だと、しまった直後に戻ってしまう(tests/aside998.test.ts と同じ)。またぐ時は1秒前にしまう
  let at = Date.now() - 60_000;
  if (new Date(asideUntil(new Date(at).toISOString())).getTime() <= Date.now() + 60_000) at = Date.now() - 1000;
  const { until } = setAside(t.id, "human", at)!;
  const body = (await (await get(human)).json()) as { aside: { at: string; until: string } | null };
  assert.equal(body.aside?.until, until);
  addComment(t.id, "AI から返事", "ai:claude-code:as1138");
  assert.deepEqual(await (await get(human)).json(), { aside: null }, "書いたら戻る");
  process.env.API_TOKEN = "as-1138";
  try {
    assert.equal((await get({ authorization: "Bearer as-1138", "x-actor-id": "claude-code:as1138" })).status, 403);
  } finally {
    delete process.env.API_TOKEN;
  }
});

/** #333 画面の測り値をサーバーにも残す(lib/viewportLog.ts・/api/viewport-log) */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { appendViewportLog, cleanEntry, readViewportLog, VIEWPORT_LOG_KEEP, viewportLogAround } from "../lib/viewportLog";
import { POST as viewportLogRoute } from "../app/api/viewport-log/route";

const NOW = new Date("2026-10-23T23:00:00Z");
const entry = (i: number, extra: Record<string, unknown> = {}) => ({ at: new Date(NOW.getTime() - 1000 * (1000 - i)).toISOString(), why: `tick`, ih: 596, ...extra });

test("記録の1件: 数字は丸め、知らない項目と長すぎる値は落とす", () => {
  const e = cleanEntry({ at: NOW.toISOString(), why: "path:/+300", ih: 596.4, fab: 612.6, kb: false, el: "input:text", title: "タスクの題名", vh: 1e9, sy: "12" }, NOW);
  assert.deepEqual(e, { at: NOW.toISOString(), why: "path:/+300", ih: 596, fab: 613, kb: false, el: "input:text" });
});

test("記録の1件: 読めない時刻・理由は捨てる", () => {
  assert.equal(cleanEntry({ at: "yesterday", why: "tick" }, NOW), null);
  assert.equal(cleanEntry({ at: "2026-10-01T00:00:00Z", why: "tick" }, NOW), null, "1週間より前");
  assert.equal(cleanEntry({ at: "2026-10-24T00:00:00Z", why: "tick" }, NOW), null, "5分より先");
  assert.equal(cleanEntry({ at: NOW.toISOString(), why: "<script>" }, NOW), null);
  assert.equal(cleanEntry({ at: NOW.toISOString(), why: "" }, NOW), null);
  assert.equal(cleanEntry(null, NOW), null);
});

test("記録は1回に40件まで受け取り、新しい方から400件だけ残す", () => {
  assert.equal(appendViewportLog("not a list", NOW), 0);
  assert.equal(appendViewportLog(Array.from({ length: 50 }, (_, i) => entry(i)), NOW), 40, "多すぎる分は古い方を捨てる");
  for (let round = 0; round < 12; round++) appendViewportLog(Array.from({ length: 40 }, (_, i) => entry(100 + round * 40 + i)), NOW);
  const log = readViewportLog();
  assert.equal(log.length, VIEWPORT_LOG_KEEP);
  assert.equal(log.at(-1)?.at, entry(100 + 11 * 40 + 39).at, "最後に足した物が残る");
});

test("測り値の API は人間の画面だけが送れる", async () => {
  // 口は今の時刻で1週間より前を捨てる。固定の NOW で作ると、日がたつと落ちる(2026-10-31 に落ちた)
  const fresh = { at: new Date().toISOString(), why: "tick", ih: 596 };
  const post = (headers: Record<string, string> = {}, body = JSON.stringify({ entries: [fresh] })) =>
    viewportLogRoute(new NextRequest("http://localhost/api/viewport-log", { method: "POST", headers: { "content-type": "application/json", ...headers }, body }));
  // 開発モード(APP_PASSWORD 無し)は人間として通る
  const ok = await post();
  assert.equal(ok.status, 200);
  assert.equal(((await ok.json()) as { saved: number }).saved, 1);
  assert.equal((await post({}, "{")).status, 400);
  assert.equal((await post({}, "x".repeat(40_000))).status, 413);
  process.env.API_TOKEN = "vv-333";
  try {
    const ai = await post({ authorization: "Bearer vv-333", "x-actor-id": "claude-code:app-dev" });
    assert.equal(ai.status, 403, "AIの鍵では書けない");
  } finally {
    delete process.env.API_TOKEN;
  }
  process.env.APP_PASSWORD = "vv-test-password";
  try {
    assert.equal((await post()).status, 401, "ログインしていなければ断る");
  } finally {
    delete process.env.APP_PASSWORD;
  }
});

test("開発AIが読む記録: スクショの時刻の前後だけを返す(#342)", () => {
  // ほかのテストの記録(NOW の前後)と混ざらない時刻にする
  const shot = new Date("2026-10-27T09:32:00Z");
  const at = (min: number) => new Date(shot.getTime() + min * 60_000).toISOString();
  appendViewportLog([{ at: at(-90), why: "tick", ih: 932 }, { at: at(-10), why: "focusout+300", ih: 596 }, { at: at(5), why: "tick", ih: 596 }], new Date(shot.getTime() + 6 * 60_000));
  const near = viewportLogAround(shot.toISOString(), 30);
  assert.deepEqual(near.entries.map((e) => e.why), ["focusout+300", "tick"]);
  assert.ok(near.total >= 3);
  assert.equal(viewportLogAround(undefined, 30, 2).entries.length, 2, "時刻が無ければ新しい方から");
  assert.equal(viewportLogAround("not a time", 30, 1).entries.at(-1)?.at, at(5));
});

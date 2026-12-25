/** #1215 きのうの会話を思い出す札と、自分だけの日記(lib/recall.ts・/api/recall) */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { getVoiceDb } from "../lib/voice/db";
import { addDigest } from "../lib/voice/store";
import { listDayNotes, markRecall, NOTE_MAX, recallCard, recallDay, saveDayNote } from "../lib/recall";
import { issueSession, SESSION_COOKIE } from "../lib/auth";
import { GET, POST, PUT } from "../app/api/recall/route";
import { GET as digestsRoute } from "../app/api/voice/digests/route";
import { todayStr } from "../lib/tasks";

const reset = () => {
  getDb().run(sql`DELETE FROM day_recalls`);
  getVoiceDb().run(sql`DELETE FROM voice_digests`);
};
// 1日のまとめには、印か「行は無し」の1行が要る(#1716)。「行は無し」は人間に見せないので、札の文は text のまま
const digest = (kind: "day" | "week", start: string, text: string) => addDigest({ kind, period_start: start, text: kind === "day" ? `${text}\n(タスク無し)の行は無し` : text }, "ai:claude-code:voice", new Date("2031-05-20T00:00:00Z"));

test("きのうのまとめがある時だけ出す。会話の無い日・まとめがまだの時は出さない", () => {
  reset();
  assert.equal(recallCard("2031-05-13"), null, "まとめが無い");
  digest("day", "2031-05-12", "月曜の話");
  digest("week", "2031-05-12", "週のふり返り");
  assert.deepEqual(recallCard("2031-05-13"), { day: "2031-05-12", text: "月曜の話", note: "", seen: false }, "週の物でなく、1日の物を出す");
  assert.equal(recallCard("2031-05-12"), null, "今日の分はまだ出さない");
  assert.equal(recallCard("2031-05-14"), null, "見なかった日の分は溜めない");
  // 月と年をまたぐ
  digest("day", "2030-12-31", "大みそか");
  assert.equal(recallCard("2031-01-01")?.text, "大みそか");
});

test("1度見たら印が付く。閉じたら、その日の分はもう出さない。次の日の分は出る", () => {
  reset();
  digest("day", "2031-05-12", "月曜の話");
  digest("day", "2031-05-13", "火曜の話");
  markRecall("2031-05-12", "seen", new Date("2031-05-13T00:00:00Z"));
  assert.equal(recallCard("2031-05-13")?.seen, true);
  markRecall("2031-05-12", "closed", new Date("2031-05-13T01:00:00Z"));
  assert.equal(recallCard("2031-05-13"), null);
  assert.equal(recallCard("2031-05-14")?.text, "火曜の話");
  // 見た印だけが後から届いても、閉じた事は消えない。最初の時刻を残す
  markRecall("2031-05-12", "seen", new Date("2031-05-13T02:00:00Z"));
  assert.equal(recallCard("2031-05-13"), null);
  const r = getDb().get<{ seen_at: string; closed_at: string }>(sql`SELECT seen_at, closed_at FROM day_recalls WHERE day = '2031-05-12'`);
  assert.deepEqual({ ...r }, { seen_at: "2031-05-13T00:00:00.000Z", closed_at: "2031-05-13T01:00:00.000Z" });
});

test("日記: 書き直せる。空にすると消える。閉じた印とは別に残る", () => {
  reset();
  digest("day", "2031-05-12", "月曜の話");
  assert.equal(saveDayNote("2031-05-12", "  思い出した  "), "思い出した");
  assert.deepEqual(recallCard("2031-05-13"), { day: "2031-05-12", text: "月曜の話", note: "思い出した", seen: false }, "書いただけでは、見た印を付けない");
  markRecall("2031-05-12", "closed");
  assert.deepEqual(listDayNotes().map((n) => [n.day, n.note]), [["2031-05-12", "思い出した"]], "札を閉じても、日記は残る");
  saveDayNote("2031-05-14", "水曜");
  saveDayNote("2031-05-13", "火曜");
  assert.deepEqual(listDayNotes().map((n) => n.day), ["2031-05-14", "2031-05-13", "2031-05-12"], "新しい日から");
  saveDayNote("2031-05-12", "");
  assert.deepEqual(listDayNotes().map((n) => n.day), ["2031-05-14", "2031-05-13"], "空にした日は並べない");
  assert.equal(recallCard("2031-05-13"), null, "一言を消しても、閉じた札は戻らない");
  assert.equal(saveDayNote("2031-05-12", "あ".repeat(NOTE_MAX)).length, NOTE_MAX);
  assert.throws(() => saveDayNote("2031-05-12", "あ".repeat(NOTE_MAX + 1)), /1000字まで/);
  assert.throws(() => saveDayNote("2031-05-12", 5), /文字で/);
});

test("日付: 実在する日で、今日まで", () => {
  assert.equal(recallDay("2031-05-13", "2031-05-13"), "2031-05-13", "今日の分は書ける");
  assert.throws(() => recallDay("2031-05-14", "2031-05-13"), /先の日/);
  for (const bad of ["2031-02-30", "2031-5-1", "", null, "2031-05-12x"]) assert.throws(() => recallDay(bad, "2031-05-13"), /YYYY-MM-DD/);
});

const human = (method: string, body?: unknown, raw?: string) =>
  new NextRequest("http://localhost/api/recall", {
    method,
    headers: { origin: "http://localhost", cookie: `${SESSION_COOKIE}=${issueSession()}`, "content-type": "application/json" },
    ...(method === "GET" ? {} : { body: raw ?? JSON.stringify(body) }),
  });

test("口: 人間だけが読み書きできる。AIの鍵では、読む事も書く事も断る", async () => {
  reset();
  process.env.API_TOKEN = "rc-1215";
  try {
    const ai = (method: string) =>
      new NextRequest("http://localhost/api/recall", { method, headers: { authorization: "Bearer rc-1215", "x-actor-id": "claude-code:private" }, ...(method === "GET" ? {} : { body: "{}" }) });
    for (const [m, f] of [["GET", GET], ["POST", POST], ["PUT", PUT]] as const) {
      assert.equal((await f(ai(m))).status, 403, m);
      assert.equal((await f(new NextRequest("http://localhost/api/recall", { method: m, headers: { authorization: "Bearer wrong" }, ...(m === "GET" ? {} : { body: "{}" }) }))).status, 401, m);
    }
    const day = todayStr();
    assert.deepEqual(await (await PUT(human("PUT", { day, note: "今日の事" }))).json(), { day, note: "今日の事" });
    assert.equal((await POST(human("POST", { day, what: "seen" }))).status, 200);
    assert.equal((await POST(human("POST", { day, what: "open" }))).status, 400, "知らない印");
    assert.equal((await POST(human("POST", { day: "x", what: "seen" }))).status, 400);
    assert.equal((await PUT(human("PUT", { day, note: 1 }))).status, 400);
    assert.equal((await PUT(human("PUT", null, "{"))).status, 400);
    assert.equal((await PUT(human("PUT", null, "null"))).status, 400);
    assert.equal((await PUT(human("PUT", { day, note: "あ".repeat(9000) }))).status, 413);
    assert.deepEqual(await (await GET(human("GET"))).json(), { card: null });
    // 聞き取りの画面は、書いた日記も受け取る
    const d = (await (await digestsRoute(new NextRequest("http://localhost/api/voice/digests", { headers: { origin: "http://localhost", cookie: `${SESSION_COOKIE}=${issueSession()}` } }))).json()) as { notes: { day: string }[] };
    assert.deepEqual(d.notes.map((n) => n.day), [day]);
  } finally {
    delete process.env.API_TOKEN;
  }
});

test("AI に渡る道(MCP・書き出し・秘書の道具・窓の秘書)は、日記の表を読まない", () => {
  for (const f of ["app/api/mcp/route.ts", "app/api/export/route.ts", "lib/clone/tools.ts", "lib/chat/tools.ts", "lib/chat/reads.ts", "lib/voice/mcp.ts", "lib/lifelog/week.ts"]) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
    assert.ok(!/day_recalls|lib\/recall|\/recall"/.test(src), f);
  }
});

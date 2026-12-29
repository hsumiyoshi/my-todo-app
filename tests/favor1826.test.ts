/**
 * #1826: 人から受けた頼み事を、少ない操作で秘書に渡す。
 * 1通(文か写真)か「頼まれた」の印を受け、続けて渡された物をまとめて札にする。タスクになるのは、人間が押した時だけ。
 * Claude API は偽のモデル(setFavorModelForTest)で受ける。本物には送らない
 */
import "./setup";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { createTask, getTask, getTaskActivity, updateTask, ValidationError } from "../lib/tasks";
import { listAttachments } from "../lib/attachments";
import { scrubChatSecrets } from "../lib/chat/settings";
import { favorMonthlyCap, recordUsage } from "../lib/chat/cost";
import { CHAT_MODEL, type ModelCall, type ModelReply } from "../lib/chat/turn";
import { setPushTransport } from "../lib/pushQueue";
import { runReminderJob } from "../lib/reminderJob";
import type { PushPayload } from "../lib/push";
import {
  addItems,
  addMark,
  dropFavor,
  favorBox,
  favorCount,
  favorIntake,
  favorKey,
  favorKeyMatches,
  favorSpend,
  favorToLikeTask,
  favorToTask,
  FAVOR_KEEP_DAYS,
  FAVOR_TEXT_MAX,
  itemPhoto,
  mergeFavor,
  openFavors,
  purgeFavors,
  redoFavor,
  rotateFavorKey,
  splitFavor,
  waitingItems,
} from "../lib/favor/store";
import { FAVOR_SYSTEM, favorSkip, MAX_WAIT_MS, PAGE_WAIT_MS, QUIET_MS, setFavorModelForTest, startMs } from "../lib/favor/sort";
import { askMarks, busyUntil, favorHourly, favorTick, sortedPush, STAY_MS, stayStream } from "../lib/favor/soon";
import { POST as inPost } from "../app/api/favors/in/route";
import { GET as boxGet, POST as boxPost } from "../app/api/favors/route";
import { POST as oneT } from "../app/api/favors/[id]/route";
import { GET as photoGet } from "../app/api/favors/photo/[id]/route";
import { GET as setGet, POST as setPost } from "../app/api/favors/settings/route";
import { GET as stayGet } from "../app/api/favors/stay/route";
import { GET as countsGet } from "../app/api/counts/route";

const NOW = new Date("2031-01-08T03:00:00Z"); // 日本時間 1/8(水) 12:00
const at = (sec: number) => new Date(NOW.getTime() + sec * 1000);
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const USAGE = { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

interface CardIn {
  into?: number;
  from: number[];
  ask?: string;
  what: string;
  due?: string;
  when?: string;
  lack?: string[];
  say?: string;
  quote?: string;
  same?: number;
}
const reply = (cards: CardIn[] | null, stop = "tool_use"): ModelReply => ({
  content: cards ? [{ type: "tool_use", id: "t1", name: "put_favors", input: { favors: cards.map((c) => ({ ask: "yes", when: "", lack: [], say: "", ...c })) } }] : [{ type: "text", text: "読みました", citations: null }],
  stop_reason: stop,
  model: CHAT_MODEL,
  usage: USAGE,
});
type Sent = { model: string; tools: { name: string; strict: boolean }[]; system: { text: string }[]; messages: { content: { type: string; text?: string; source?: { media_type: string } }[] }[] };
const said = (s: Sent) => s.messages[0].content.map((b) => b.text ?? `(${b.type})`).join("\n");
/** 偽のモデル。呼ばれるたびに answers を順に返す。関数なら、送った物を見て返す */
function fake(...answers: (ModelReply | ((s: Sent) => ModelReply) | Error)[]) {
  const sent: Sent[] = [];
  const call: ModelCall = async (params) => {
    sent.push(params as unknown as Sent);
    const a = answers[Math.min(sent.length - 1, answers.length - 1)];
    if (a instanceof Error) throw a;
    return typeof a === "function" ? a(params as unknown as Sent) : a;
  };
  setFavorModelForTest(call);
  return sent;
}
let pushed: PushPayload[] = [];
beforeEach(() => {
  const db = getDb();
  for (const t of ["favors", "favor_items", "favor_links", "chat_usage", "chat_settings", "push_log"]) db.run(sql.raw(`DELETE FROM ${t}`));
  db.run(sql`DELETE FROM meta WHERE key LIKE 'favor%'`);
  setFavorModelForTest(null);
  pushed = [];
  setPushTransport({ enabled: () => true, send: async (p) => (pushed.push(p), 1) });
  delete process.env.FAVOR_MONTHLY_CAP_USD;
  delete process.env.FLY_APP_NAME;
});
/** 渡し終えて、待つ間も過ぎた事にして動かす */
const tick = (d = NOW) => favorTick(() => new Date(d.getTime() + MAX_WAIT_MS));
const only = () => {
  const list = openFavors();
  assert.equal(list.length, 1, JSON.stringify(list.map((f) => f.what)));
  return list[0];
};
const phone = (text: string, now = NOW) => addItems({ text, via: "phone" }, now)[0];

// ---- 受ける ----

test("待つ間: 続けて渡されると、最後の1通から数え直す。ただし、1通目から1分までで読み始める", () => {
  const T = NOW.getTime();
  assert.equal(startMs(T), null, "渡された物が無ければ動かない");
  phone("電球が切れたみたい");
  assert.equal(startMs(T), T + QUIET_MS);
  assert.equal(startMs(at(5).getTime()), T + QUIET_MS, "何度見ても、時刻は延びない");
  phone("2つお願い", at(10));
  assert.equal(startMs(at(10).getTime()), at(10).getTime() + QUIET_MS);
  phone("明日でもいい", at(55));
  assert.equal(startMs(at(55).getTime()), T + MAX_WAIT_MS, "待ち続けない");
  assert.equal(startMs(at(300).getTime()), at(300).getTime(), "過ぎていれば、すぐ読む");
  addItems({ text: "画面から", via: "page" }, at(30));
  assert.equal(startMs(at(30).getTime()), at(30).getTime() + PAGE_WAIT_MS, "画面の前では短く待つ");
});

test("続けて渡している途中では読まない: 前の回の終わり・毎時の処理・画面の操作が重なっても、まとめて1回で読む", async () => {
  const a = phone("牛乳を買ってきて");
  let n = 0;
  let clock = at(12);
  const sent = fake((s) => {
    if (n++ === 0) {
      // 読んでいる間に、続きを2通渡した
      phone("卵も", at(13));
      phone("パンも", at(20));
      clock = at(21);
      return reply([{ from: [a], what: "牛乳を買う" }]);
    }
    return reply([{ from: waitingItems().map((i) => i.id), what: said(s).includes("卵") && said(s).includes("パン") ? "卵とパンを買う" : "ばらばら" }]);
  });
  await favorTick(() => clock);
  assert.equal(sent.length, 1, "続きの2通は、まだ読まない");
  assert.equal(waitingItems().length, 2);
  await favorHourly(() => at(25));
  assert.equal(sent.length, 1);
  await favorTick(() => at(32));
  assert.equal(sent.length, 2);
  assert.ok(openFavors().some((f) => f.what === "卵とパンを買う"));
  assert.equal(pushed.length, 2);
});

test("受ける物: 空・長すぎる文・知らない種類は断る。同じ物を続けて渡しても1つ", () => {
  assert.throws(() => addItems({ text: "  ", via: "phone" }, NOW), ValidationError);
  assert.throws(() => addItems({ text: "あ".repeat(FAVOR_TEXT_MAX + 1), via: "phone" }, NOW), /長すぎます/);
  assert.equal(addItems({ text: "あ".repeat(FAVOR_TEXT_MAX), via: "phone" }, NOW).length, 1, "ちょうどの長さは受ける");
  assert.throws(() => addMark("たのまれた", NOW), ValidationError);
  assert.equal(addItems({ text: "牛乳を買ってきて", via: "phone" }, NOW).length, 1);
  assert.equal(addItems({ text: "牛乳を買ってきて", via: "phone" }, at(60)).length, 0, "押し直し");
  assert.equal(addItems({ text: "牛乳を買ってきて", via: "phone" }, at(3600)).length, 1, "1時間後は、別の1通");
  assert.equal(addItems({ images: [{ data: PNG }], via: "phone" }, NOW).length, 1);
  assert.equal(addItems({ images: [{ data: PNG }], via: "phone" }, at(5)).length, 0);
});

// ---- まとめる ----

test("続けて渡した物: 1回で読み、同じ話は1枚に、別の用事は分ける。通知は1通", async () => {
  const a = phone("電球が切れたみたい");
  const b = phone("2つお願い", at(8));
  const c = phone("土曜の歯医者、予約できる?", at(16));
  const sent = fake(
    reply([
      { from: [a, b], what: "台所の電球を2つ買う", lack: ["どの部屋の電球か"], say: "どの部屋の?" },
      { from: [c], what: "歯医者を予約する", due: "2031-01-11", when: "土曜" },
    ])
  );
  await tick(at(30));
  assert.equal(sent.length, 1, "3通でも、読むのは1回");
  assert.equal(waitingItems().length, 0);
  const list = openFavors();
  assert.deepEqual(
    list.map((f) => [f.what, f.items.map((i) => i.id), f.due, f.when, f.lack, f.say]),
    [
      ["歯医者を予約する", [c], "2031-01-11", "土曜", [], ""],
      ["台所の電球を2つ買う", [a, b], null, "", ["どの部屋の電球か"], "どの部屋の?"],
    ]
  );
  assert.equal(pushed.length, 1);
  assert.match(pushed[0].title!, /頼み事が 2つ/);
  assert.equal(pushed[0].tag, "favor");
  // 渡した物と、今日の日付が伝わっている
  const t = said(sent[0]);
  assert.match(t, /今は 2031-01-08\(水\) 12:01/);
  assert.match(t, /2031-01-11\(土\).*2031-01-21\(火\)\n/, "曜日を数え違えないよう、2週間の日付を渡す");
  for (const w of ["電球が切れたみたい", "2つお願い", "歯医者"]) assert.ok(t.includes(w), w);
  assert.equal(sent[0].model, CHAT_MODEL);
  assert.deepEqual(sent[0].tools.map((x) => [x.name, x.strict]), [["put_favors", true]], "札を出す道具だけを渡す");
  assert.equal(sent[0].system[0].text, FAVOR_SYSTEM);
});

test("後から来た続き: 前の札に足して書き直す。前の札の中身を、番号と一緒に渡す", async () => {
  const a = phone("牛乳を買ってきて");
  fake(reply([{ from: [a], what: "牛乳を買う" }]));
  await tick();
  const first = only();
  const b = phone("やっぱり2本で", at(600));
  const sent = fake(reply([{ into: first.id, from: [b], what: "牛乳を2本買う" }]));
  await tick(at(620));
  assert.match(said(sent[0]), new RegExp(`札 ${first.id}: 牛乳を買う`));
  const f = only();
  assert.equal(f.id, first.id);
  assert.equal(f.what, "牛乳を2本買う");
  assert.deepEqual(f.items.map((i) => i.text), ["牛乳を買ってきて", "やっぱり2本で"]);
  assert.equal(pushed.length, 2);
  assert.equal(pushed[1].url, `/favors?id=${f.id}`);
});

test("前の札として渡すのは、7日の間に動いた物だけ", async () => {
  const day = 86_400;
  const a = phone("牛乳を買ってきて");
  fake(reply([{ from: [a], what: "牛乳を買う" }]));
  await tick();
  const ask = async (text: string, sec: number) => {
    const id = phone(text, at(sec));
    const sent = fake(reply([{ from: [id], what: text }]));
    await tick(at(sec + 20));
    return said(sent[0]);
  };
  assert.match(await ask("卵も", 6 * day), /牛乳を買う/);
  assert.doesNotMatch(await ask("パンも", 8 * day), /牛乳を買う/);
});

test("前の札の取り消し: 「ちがう」と読まれても、一覧に残す", async () => {
  const a = phone("牛乳を買ってきて");
  fake(reply([{ from: [a], what: "牛乳を買う" }]));
  await tick();
  const id = only().id;
  const b = phone("さっきのは要らないや", at(600));
  fake(reply([{ into: id, from: [b], ask: "no", what: "(取り消し)牛乳は要らない" }]));
  await tick(at(620));
  assert.equal(only().isAsk, "unsure");
  assert.equal(favorCount(), 1);
});

test("1通に用事が2つ: 2枚の札から、同じ文へつながる。片方を消しても、もう片方の文は残る", async () => {
  const a = phone("牛乳を買って、帰りに荷物も出してきて");
  fake(reply([{ from: [a], what: "牛乳を買う" }, { from: [a], what: "荷物を出す" }]));
  await tick();
  const [x, y] = openFavors();
  assert.deepEqual([x.items[0].id, y.items[0].id], [a, a]);
  dropFavor(x.id);
  assert.deepEqual(only().items.map((i) => i.id), [a]);
  dropFavor(y.id);
  assert.equal(getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM favor_items`)!.n, 0, "最後の札を消すと、元の文も消える");
});

test("読み残し・知らない番号・片付いた札: 渡した物は、必ずどこかの札に残る", async () => {
  const a = phone("荷物を出してきて");
  const b = phone("あと、窓の件もよろしく", at(5));
  fake(reply([{ from: [a, 9999], into: 777, what: "荷物を出す" }, { from: [8888], what: "幻の用事" }]));
  await tick(at(20));
  const list = openFavors();
  assert.equal(list.length, 2);
  const left = list.find((f) => f.items[0].id === b)!;
  assert.equal(left.what, "あと、窓の件もよろしく");
  assert.match(left.plain!, /文のまま/);
  assert.equal(list.find((f) => f.items[0].id === a)!.what, "荷物を出す");
});

test("同じ回で、1つの前の札に2度は足さない(2度目は新しい札にし、中身を上書きしない)", async () => {
  const a = phone("牛乳を買ってきて");
  fake(reply([{ from: [a], what: "牛乳を買う" }]));
  await tick();
  const id = only().id;
  const b = phone("2本で", at(100));
  const c = phone("洗剤もお願い", at(105));
  fake(reply([{ into: id, from: [b], what: "牛乳を2本買う" }, { into: id, from: [c], what: "洗剤を買う" }]));
  await tick(at(130));
  assert.deepEqual(openFavors().map((f) => f.what).sort(), ["洗剤を買う", "牛乳を2本買う"].sort());
});

test("読んでいる間に渡された物・足す先を消された物も、その回の続きで片付く", async () => {
  const a = phone("牛乳を買ってきて");
  let b = 0;
  const sent = fake(
    () => {
      b = phone("卵も", at(20));
      return reply([{ from: [a], what: "牛乳を買う" }]);
    },
    () => reply([{ from: [b], what: "卵を買う" }])
  );
  await tick(at(15));
  assert.equal(sent.length, 2);
  assert.equal(openFavors().length, 2);
  const id = openFavors()[0].id;
  addItems({ text: "3つ", via: "page", target: id }, at(60));
  fake(() => {
    dropFavor(id);
    return reply([{ from: [1], what: "消した札" }]);
  });
  await tick(at(61));
  assert.equal(waitingItems().length, 0);
  assert.equal(openFavors().length, 1, "読んでいる間に消した札は、戻らない");
  assert.equal(getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM favor_items`)!.n, 1, "消した札に足す途中だった文も消える");
});

test("読んでいる間に、続きの相手の札が片付いても、渡した物は新しい札に残る", async () => {
  const a = phone("牛乳を買ってきて");
  fake(reply([{ from: [a], what: "牛乳を買う" }]));
  await tick();
  const id = only().id;
  const b = phone("2本ね", at(100));
  fake(() => {
    favorToTask(id, at(115));
    return reply([{ into: id, from: [b], what: "牛乳を2本買う" }]);
  });
  await tick(at(120));
  assert.deepEqual([only().what, only().items.map((i) => i.text)], ["牛乳を2本買う", ["2本ね"]]);
});

test("同時に2回は読まない: 読んでいる間に、もう1度始めても、呼ぶのは1回", async () => {
  const a = phone("牛乳を買ってきて");
  const sent = fake(reply([{ from: [a], what: "牛乳を買う" }]));
  await Promise.all([tick(), tick()]);
  assert.equal(sent.length, 1);
  assert.equal(openFavors().length, 1);
});

test("通知するかどうか: 画面から渡した物だけなら知らせない。iPhone からの物が混ざれば知らせる", async () => {
  const a = addItems({ text: "牛乳を買う", via: "page" }, NOW)[0];
  fake(reply([{ from: [a], what: "牛乳を買う" }]));
  await tick(at(2));
  assert.equal(pushed.length, 0);
  const b = addItems({ text: "卵を買う", via: "page" }, at(100))[0];
  const c = phone("荷物を出してきて", at(101));
  fake(reply([{ from: [b], what: "卵を買う" }, { from: [c], what: "荷物を出す" }]));
  await tick(at(120));
  assert.deepEqual(pushed.map((x) => x.title), ["荷物を出す"], "画面から渡した分は、混ぜない");
});

test("頼み事でない物: 数えず、7日で消す。通知で、そう伝える", async () => {
  const a = phone("今日は寒いね");
  fake(reply([{ from: [a], ask: "no", what: "寒いという話" }]));
  await tick();
  assert.equal(favorCount(), 0);
  assert.match(pushed[0].title!, /見つかりませんでした/);
  assert.equal(purgeFavors(new Date(NOW.getTime() + (FAVOR_KEEP_DAYS - 1) * 86_400_000)), 0);
  assert.equal(purgeFavors(new Date(NOW.getTime() + (FAVOR_KEEP_DAYS + 1) * 86_400_000)), 1);
  assert.equal(getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM favor_items`)!.n, 0);
  // 開いている頼み事は、古くても消さない
  const b = phone("荷物を出してきて");
  fake(reply([{ from: [b], what: "荷物を出す" }]));
  await tick();
  assert.equal(purgeFavors(new Date(NOW.getTime() + 90 * 86_400_000)), 0);
});

test("札の中身: 形の違う日付・長い文・多すぎる確認は、整えて残す。同じ用事のタスクは、開いている物だけ", async () => {
  const open = createTask({ title: "台所の電球を替える" }, "human");
  const done = createTask({ title: "玄関の電球を替える" }, "human");
  updateTask(done.id, { status: "done" }, "human");
  const a = phone("電球お願い");
  const sent = fake(reply([{ from: [a], what: `電球を\n買う${"あ".repeat(100)}`, due: "2031-02-30", lack: ["1", "2", "3", "4"], say: "い".repeat(200), same: open.seq! }]));
  await tick();
  let f = only();
  assert.equal(f.due, null);
  assert.equal(f.lack.length, 3);
  assert.ok(f.what.length <= 61 && f.what.startsWith("電球を 買う") && f.what.endsWith("…"), f.what);
  assert.ok(f.say.length <= 101);
  assert.equal(f.like?.id, open.id);
  assert.ok(said(sent[0]).includes(`#${open.seq} 台所の電球を替える`));
  assert.ok(!said(sent[0]).includes("玄関の電球"), "終わったタスクは渡さない");
  updateTask(open.id, { status: "done" }, "human");
  f = only();
  assert.equal(f.like, null, "終わったら、足す先に出さない");
  assert.throws(() => favorToLikeTask(f.id), /もう開いていません/);
});

// ---- Claude に頼めない時 ----

test("鍵が無い・上限・断り・失敗: 文のまま札に残し、訳を書く。渡した物は消えない", async () => {
  phone("牛乳を買ってきて");
  await tick();
  assert.match(only().plain!, /鍵がまだ無い/);
  assert.equal(only().what, "牛乳を買ってきて");
  assert.equal(pushed.length, 1);

  const cases: [Parameters<typeof fake>[0], RegExp, number][] = [
    [reply(null, "refusal"), /読みませんでした/, 1],
    [reply(null, "end_turn"), /うまく整えられなかった/, 2],
    [reply([{ from: [1], what: "途中" }], "max_tokens"), /うまく整えられなかった/, 2],
    [new Error("boom"), /文のまま残しました/, 1],
  ];
  for (const [answer, why, calls] of cases) {
    dropFavor(only().id);
    phone("牛乳を買ってきて");
    const sent = fake(answer);
    await tick();
    assert.match(only().plain!, why);
    assert.equal(sent.length, calls);
  }
});

test("費用: 頼み事だけの上限(5ドル)で止め、文のまま残す。近づいた時と届いた時に、月に1回ずつ知らせる", async () => {
  assert.equal(favorMonthlyCap(), 5);
  const spend = (usd: number) => recordUsage({ at: NOW.toISOString(), conversationId: null, model: CHAT_MODEL, tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, usd, source: "favor" });
  const go = async (n: number) => {
    const id = phone(`用事${n}`, at(n * 700));
    const sent = fake(reply([{ from: [id], what: `用事${n}をする` }]));
    await tick(at(n * 700));
    return sent.length;
  };
  // ほかの使い道の費用は、頼み事の上限に数えない
  recordUsage({ at: NOW.toISOString(), conversationId: null, model: CHAT_MODEL, tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, usd: 30, source: "chat" });
  assert.equal(await go(1), 1);
  assert.ok(Math.abs(favorSpend(NOW).usd - 0.014) < 1e-9, "使った分を書く");
  assert.equal(favorSpend(NOW).near, false);
  spend(4);
  pushed = [];
  assert.equal(await go(2), 1);
  assert.deepEqual(pushed.map((p) => p.tag), ["favor", "favor-spend"]);
  assert.match(pushed[1].title!, /4\.0ドル/);
  pushed = [];
  await go(3);
  assert.deepEqual(pushed.map((p) => p.tag), ["favor"], "同じ知らせは、月に1回");
  spend(0.9);
  pushed = [];
  assert.equal(await go(4), 0, "上限に届いたら、呼ばない");
  assert.match(favorSkip(NOW)!, /5ドル/);
  assert.match(openFavors().find((f) => f.what === "用事4")!.plain!, /上限/);
  assert.match(pushed[1].title!, /届きました/);
  process.env.FAVOR_MONTHLY_CAP_USD = "10";
  assert.equal(await go(5), 1, "上限を上げると、また動く");
  // 秘書の全部の費用が、月の上限(200ドル)に届いた時も止まる
  recordUsage({ at: NOW.toISOString(), conversationId: null, model: CHAT_MODEL, tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, usd: 200, source: "chat" });
  assert.equal(await go(6), 0);
  assert.match(openFavors().find((f) => f.what === "用事6")!.plain!, /200ドル/);
});

test("秘密らしき物: パスワードの入った1通は Claude に送らず、文のまま残す。ほかの1通は読む", async () => {
  phone("パスワードは hogehoge99 だよ、入っておいて");
  const b = phone("牛乳を買ってきて", at(5));
  const sent = fake(reply([{ from: [b], what: "牛乳を買う" }]));
  await tick(at(20));
  assert.ok(!said(sent[0]).includes("hogehoge99"));
  const list = openFavors();
  const locked = list.find((f) => f.what === "パスワードか番号らしき物のある頼み事")!;
  assert.match(locked.plain!, /送らず/);
  assert.deepEqual(list.map((f) => f.secret).sort(), [false, true]);
  assert.ok(!JSON.stringify(pushed).includes("hogehoge99"), "通知にも出さない");
  // 後の1通を読む時も、前の札としては見せない
  const c = phone("卵も", at(100));
  const again = fake(reply([{ from: [c], what: "卵を買う" }]));
  await tick(at(120));
  assert.ok(!said(again[0]).includes("hogehoge99"));
  // 秘書が写そうとしても、札には残さない
  const d = phone("例の件よろしく", at(900));
  fake(reply([{ from: [d], what: "例の件をする", lack: ["暗証番号は 1234 でよいか"], say: "口座番号 1234567 だね" }]));
  await tick(at(920));
  const f = openFavors().find((x) => x.what === "例の件をする")!;
  assert.deepEqual([f.lack, f.say], [[], ""]);
  // 一言足した文にパスワードが有る時も、その札を送らない
  addItems({ text: "パスワードは hogehoge99 だって", via: "page", target: f.id }, at(1000));
  const third = fake(reply([{ from: [d], what: "x" }]));
  await tick(at(1002));
  assert.equal(third.length, 0);
  assert.match(openFavors().find((x) => x.id === f.id)!.plain!, /送らず/);
});

test("秘密らしき物: タスクの題名に有っても、Claude には渡さない", async () => {
  createTask({ title: "パスワードは hogehoge99 に変える" }, "human");
  createTask({ title: "本棚を片付ける" }, "human");
  const a = phone("牛乳を買ってきて");
  const sent = fake(reply([{ from: [a], what: "牛乳を買う" }]));
  await tick();
  assert.ok(said(sent[0]).includes("本棚を片付ける"));
  assert.ok(!said(sent[0]).includes("hogehoge99"));
});

test("失敗した後の渡し直し: 同じ文をもう一度渡すと、文のままの札を読み直す。整っている札は、読み直さない", async () => {
  const a = phone("牛乳を買ってきて");
  fake(new Error("boom"));
  await tick();
  assert.match(only().plain!, /^[^。]+。文のまま残しました。少し待って「もう一度読んでもらう」を押すと、読み直します$/);
  assert.equal(addItems({ text: "牛乳を買ってきて", via: "phone" }, at(120)).length, 0);
  const sent = fake(reply([{ from: [a], what: "牛乳を買う" }]));
  await tick(at(130));
  assert.equal(sent.length, 1);
  assert.deepEqual([only().what, only().plain, only().items.length], ["牛乳を買う", null, 1]);
  addItems({ text: "牛乳を買ってきて", via: "phone" }, at(140));
  await tick(at(150));
  assert.equal(sent.length, 1, "整っている札は、そのまま");
});

test("読ませる回数: 読んだ後の書き込みに失敗し続けても、3回で止め、文のまま残す", async () => {
  const db = getDb();
  const a = phone("牛乳を買ってきて");
  const sent = fake(reply([{ from: [a], what: "牛乳を買う" }]));
  db.run(sql.raw("CREATE TRIGGER favor_stop BEFORE INSERT ON favors WHEN NEW.plain IS NULL BEGIN SELECT RAISE(ABORT, 'stop'); END"));
  try {
    for (let i = 0; i < 3; i++) await assert.rejects(() => tick(at(i)));
    assert.equal(sent.length, 3);
    await tick(at(10));
    assert.equal(sent.length, 3, "4回目は呼ばない");
    assert.match(only().plain!, /何度か読みましたが/);
  } finally {
    db.run(sql.raw("DROP TRIGGER favor_stop"));
  }
  // 整え直しも同じ
  const id = only().id;
  db.run(sql.raw("CREATE TRIGGER favor_stop BEFORE UPDATE OF what ON favors BEGIN SELECT RAISE(ABORT, 'stop'); END"));
  try {
    redoFavor(id);
    for (let i = 0; i < 3; i++) await assert.rejects(() => tick(at(20 + i)));
    await tick(at(30));
    assert.equal(sent.length, 6);
    assert.equal(favorBox(at(30)).waiting, 0);
  } finally {
    db.run(sql.raw("DROP TRIGGER favor_stop"));
  }
  redoFavor(id);
  await tick(at(40));
  assert.deepEqual([sent.length, only().what], [7, "牛乳を買う"], "止まった後に頼み直すと、また読む");
});

test("頼み直しの前にも、上限を見る", async () => {
  phone("牛乳を買ってきて");
  const sent = fake(() => {
    recordUsage({ at: NOW.toISOString(), conversationId: null, model: CHAT_MODEL, tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, usd: 4.9, source: "favor" });
    return reply(null, "end_turn");
  });
  await tick();
  assert.equal(sent.length, 1);
  assert.match(only().plain!, /上限/);
});

test("1通に用事が2つの札を1枚だけ読み直す: ほかの札の用事を伝え、同じ中身にしない。タスクにした後も同じ", async () => {
  const a = phone("牛乳を買って、帰りに荷物も出してきて");
  fake(reply([{ from: [a], what: "牛乳を買う" }, { from: [a], what: "荷物を出す" }]));
  await tick();
  const [milk, parcel] = ["牛乳を買う", "荷物を出す"].map((w) => openFavors().find((f) => f.what === w)!.id);
  addItems({ text: "2つね", via: "page", target: milk }, at(100));
  let sent = fake(reply([{ from: [a], what: "牛乳を2つ買う" }]));
  await tick(at(101));
  assert.match(said(sent[0]), /この札は、今「牛乳を買う」と読んでいます/);
  assert.match(said(sent[0]), /ほかの札も出来ています: 「荷物を出す」。その用事は、この札に入れない/);
  favorToTask(milk, at(110));
  assert.deepEqual(only().items.map((i) => i.text), ["牛乳を買って、帰りに荷物も出してきて"], "片方をタスクにしても、もう片方の元の文は残る");
  redoFavor(parcel);
  sent = fake(reply([{ from: [a], what: "荷物を出す" }]));
  await tick(at(120));
  assert.match(said(sent[0]), /「牛乳を2つ買う」。その用事は/);
  favorToTask(parcel, at(130));
  const n = (t: string) => getDb().get<{ n: number }>(sql.raw(`SELECT count(*) AS n FROM ${t}`))!.n;
  assert.deepEqual([n("favor_items"), n("favor_links")], [0, 0], "両方が片付いたら、元の文は残さない");
});

// ---- 印 ----

test("「頼まれた」の印: すぐ札になり、10分後に中身を聞く。来た中身は、その札に入る", async () => {
  const id = addMark("買う", NOW);
  assert.equal(only().mark, "買う");
  assert.equal(favorCount(), 1);
  assert.equal(await askMarks(at(9 * 60)), 0, "10分までは聞かない");
  assert.equal(await askMarks(at(10 * 60)), 1);
  assert.match(pushed[0].title!, /中身は/);
  assert.match(pushed[0].body!, /12:00 に「買う」/);
  assert.equal(pushed[0].url, `/favors?id=${id}`);
  assert.equal(await askMarks(at(3600)), 0, "聞くのは1回だけ");
  const again = addMark("連絡する", at(3700));
  assert.equal(addMark("連絡する", at(3730)), again, "続けて押し直しても、1つ");
  assert.notEqual(addMark("買う", at(3731)), again);
  const later = addMark("連絡する", at(3700 + 61));
  assert.notEqual(later, again, "1分たてば、別の印");
  for (const f of openFavors()) if (f.id !== id) dropFavor(f.id);
  const a = phone("電球を2つね", at(700));
  const sent = fake(reply([{ into: id, from: [a], what: "電球を2つ買う" }]));
  await tick(at(720));
  assert.match(said(sent[0]), new RegExp(`札 ${id}: .*「買う」とだけ残した印`));
  assert.deepEqual([only().id, only().what, only().mark], [id, "電球を2つ買う", "買う"]);
});

test("印の中身が先に届いたら、もう聞かない。夜の間に当たる時は、朝に聞く", async () => {
  const id = addMark("連絡する", NOW);
  const a = phone("山田さんに電話して", at(60));
  fake(reply([{ into: id, from: [a], what: "山田さんに電話する" }]));
  await tick(at(80));
  pushed = [];
  assert.equal(await askMarks(at(3600)), 0);
  delete process.env.NIGHT_HOLD;
  try {
    addMark("買う", new Date(2031, 0, 8, 23, 55));
    assert.equal(await askMarks(new Date(2031, 0, 9, 6, 59)), 0);
    assert.equal(await askMarks(new Date(2031, 0, 9, 7, 0)), 1, "朝7時に聞く");
  } finally {
    process.env.NIGHT_HOLD = "off";
  }
});

test("一言足す: 決まった札に入れて、1枚だけを読み直す。画面から足した時は、通知しない", async () => {
  const id = addMark("あとで思い出す", NOW);
  addItems({ text: "回覧板を隣に渡す", via: "page", target: id }, at(60));
  const sent = fake(reply([{ from: [1], ask: "no", what: "回覧板を隣に渡す" }]));
  await tick(at(62));
  assert.match(said(sent[0]), /全部で1枚の札の物/);
  assert.doesNotMatch(said(sent[0]), /と読んでいます|ほかの札も/, "中身の無い印は、題名を渡さない");
  assert.match(said(sent[0]), /あとで思い出す/);
  const f = only();
  assert.deepEqual([f.id, f.what, f.isAsk, f.items.length], [id, "回覧板を隣に渡す", "unsure", 1]);
  assert.equal(pushed.length, 0);
  // Claude に頼めない時も、足した文は札に残る
  setFavorModelForTest(null);
  addItems({ text: "木曜までに", via: "page", target: id }, at(700));
  await tick(at(702));
  assert.equal(only().what, "回覧板を隣に渡す", "前に整えた題名は残す");
  assert.deepEqual(only().items.map((i) => i.text), ["回覧板を隣に渡す", "木曜までに"]);
  assert.match(only().plain!, /鍵/);
  // 印だけの札に足した時は、足した文を題名にする
  dropFavor(id);
  const m = addMark("買う", at(800));
  addItems({ text: "電球を2つ", via: "page", target: m }, at(810));
  await tick(at(812));
  assert.equal(only().what, "電球を2つ");
  assert.throws(() => addItems({ text: "x", via: "page", target: 999_999 }, NOW), /片付いて/);
});

test("一言足した直後に片付けても、足した文は消えない: タスクには写し、まとめた時は移した先に足す", async () => {
  const a = phone("牛乳を買ってきて");
  const b = phone("荷物を出してきて", at(1));
  fake(reply([{ from: [a], what: "牛乳を買う" }, { from: [b], what: "荷物を出す" }]));
  await tick(at(20));
  const [milk, parcel] = ["牛乳を買う", "荷物を出す"].map((w) => openFavors().find((f) => f.what === w)!.id);
  addItems({ text: "低脂肪のほう", via: "page", target: milk }, at(30));
  assert.ok(getTask(favorToTask(milk, at(31)).id)!.description!.includes("> 低脂肪のほう"));
  assert.equal(waitingItems().length, 0, "写した物は、もう読まない");
  // 読んでいる間にタスクにした時も、同じ
  const c = phone("洗剤を買ってきて", at(40));
  fake(reply([{ from: [c], what: "洗剤を買う" }]));
  await tick(at(60));
  const soap = openFavors().find((f) => f.what === "洗剤を買う")!.id;
  addItems({ text: "詰め替えの物", via: "page", target: soap }, at(70));
  let task = "";
  fake(() => {
    task = favorToTask(soap, at(71)).id;
    return reply([{ from: [c], what: "詰め替えの洗剤を買う" }]);
  });
  await tick(at(72));
  assert.ok(getTask(task)!.description!.includes("> 詰め替えの物"));
  assert.equal(only().id, parcel);
  // まとめる
  const m = addMark("買う", at(80));
  addItems({ text: "切手も", via: "page", target: m }, at(81));
  mergeFavor(m, parcel);
  assert.deepEqual(waitingItems().map((i) => i.target), [parcel]);
  fake(reply([{ from: [b], what: "荷物を出し、切手を買う" }]));
  await tick(at(83));
  assert.deepEqual([only().id, only().mark, only().items.map((i) => i.text)], [parcel, "買う", ["荷物を出してきて", "切手も"]]);
  // 足す先が、読んでいる間にほかの札へまとまった時: 移した先で、もう一度読む
  const d = phone("パンを買ってきて", at(90));
  fake(reply([{ from: [d], what: "パンを買う" }]));
  await tick(at(110));
  const bread = openFavors().find((f) => f.what === "パンを買う")!.id;
  addItems({ text: "食パンね", via: "page", target: bread }, at(120));
  let n = 0;
  const sent = fake(() => {
    if (n++ === 0) mergeFavor(bread, parcel);
    return reply([{ from: [d], what: `まとめた${n}` }]);
  });
  await tick(at(121));
  assert.ok(sent.length >= 2);
  assert.equal(only().id, parcel);
  assert.deepEqual(only().items.map((i) => i.text).sort(), ["荷物を出してきて", "切手も", "パンを買ってきて", "食パンね"].sort());
  assert.match(only().what, /^まとめた[23]$/);
  assert.equal(favorBox(at(122)).waiting, 0);
});

test("まとめる時の印: 先の印は残し、無ければ移す。文のまままとめた印の札に、もう中身を聞かない", async () => {
  const a = phone("牛乳を買ってきて");
  await tick(at(20)); // 鍵が無いので、文のまま
  const plain = only().id;
  const buy = addMark("買う", at(21));
  mergeFavor(plain, buy);
  await tick(at(22));
  assert.deepEqual([only().id, only().mark, only().items.map((i) => i.id)], [buy, "買う", [a]]);
  assert.match(only().plain!, /鍵/);
  assert.equal(await askMarks(at(3600)), 0);
  const call = addMark("連絡する", at(30));
  mergeFavor(call, buy);
  assert.equal(only().mark, "買う");
});

test("整え直し: 印だけの札には掛けない。読んでいる間にまた頼まれたら、もう一度読む。すぐ始める", async () => {
  const m = addMark("買う", NOW);
  redoFavor(m);
  assert.equal(favorBox(NOW).waiting, 0);
  dropFavor(m);
  const a = phone("牛乳を買ってきて");
  fake(reply([{ from: [a], what: "牛乳を買う" }]));
  await tick(at(20));
  const id = only().id;
  redoFavor(id);
  assert.equal(startMs(at(30).getTime()), at(30).getTime());
  assert.ok(busyUntil(at(30).getTime()));
  let n = 0;
  const sent = fake(() => {
    if (n++ === 0) redoFavor(id);
    return reply([{ from: [a], what: `直した${n}` }]);
  });
  await tick(at(31));
  assert.equal(sent.length, 2);
  assert.equal(only().what, "直した2");
  assert.equal(startMs(at(40).getTime()), null);
});

// ---- 人間の直し ----

test("分ける・まとめる・整え直す: 元の文ごとに動かし、動いた札を読み直す", async () => {
  const a = phone("牛乳を買ってきて");
  const b = phone("荷物も出してきて", at(5));
  fake(reply([{ from: [a, b], what: "牛乳と荷物" }]));
  await tick(at(20));
  const id = only().id;
  assert.throws(() => splitFavor(id, 9999), ValidationError);
  splitFavor(id, b, at(30));
  assert.deepEqual(openFavors().map((f) => f.what).sort(), ["牛乳を買ってきて", "荷物も出してきて"].sort(), "読み直すまでは、文を題名にする");
  assert.equal(favorBox(at(30)).waiting, 2, "分けた2枚を読み直す");
  const byText = (s: Sent) => (said(s).includes("荷物も出してきて") ? reply([{ from: [b], what: "荷物を出す" }]) : reply([{ from: [a], what: "牛乳を買う" }]));
  let sent = fake(byText);
  await tick(at(31));
  assert.equal(sent.length, 2);
  assert.deepEqual(openFavors().map((f) => [f.what, f.items.length]).sort(), [["牛乳を買う", 1], ["荷物を出す", 1]].sort());
  assert.throws(() => splitFavor(id, a, at(32)), /分けられる物/);
  const other = openFavors().find((f) => f.id !== id)!;
  assert.throws(() => mergeFavor(id, id), /同じ/);
  mergeFavor(other.id, id);
  assert.equal(only().what, "牛乳を買う、荷物を出す", "読み直すまでも、両方の用事が見える");
  sent = fake(reply([{ from: [a, b], what: "牛乳を買い、荷物を出す" }]));
  await tick(at(40));
  assert.equal(sent.length, 1);
  assert.deepEqual([only().id, only().items.length, only().what], [id, 2, "牛乳を買い、荷物を出す"]);
  redoFavor(id);
  sent = fake(reply([{ from: [a, b], what: "整え直した" }]));
  await tick(at(50));
  assert.equal(only().what, "整え直した");
  await tick(at(60));
  assert.equal(sent.length, 1, "整え直しは1回だけ");
  assert.equal(favorBox(at(60)).waiting, 0);
});

test("タスクにする: 期日・確認・返す一言・元の文・写真を写し、こちらの元の文と写真は消す", async () => {
  const a = phone("土曜までに電球お願い\nこれと同じの");
  const [p] = addItems({ images: [{ data: PNG }], via: "phone" }, at(5));
  const sent = fake(reply([{ from: [a, p], what: "電球を買う", due: "2031-01-11", when: "土曜まで", lack: ["何個か"], say: "何個いる?" }]));
  await tick(at(20));
  assert.ok(sent[0].messages[0].content.some((b) => b.type === "image" && b.source?.media_type === "image/png"), "写真も見せる");
  const f = only();
  const task = favorToTask(f.id, at(30));
  const saved = getTask(task.id)!;
  assert.deepEqual([saved.title, saved.dueDate, saved.createdBy, saved.assigneeType], ["電球を買う", "2031-01-11", "human", "human"]);
  for (const w of ["> 土曜までに電球お願い\n> これと同じの", "- 何個か", "> 何個いる?", "元の写真: 1枚", "いつまで: 土曜まで"]) assert.ok(saved.description!.includes(w), w);
  assert.equal(listAttachments(task.id).length, 1);
  assert.equal(itemPhoto(p), null);
  assert.equal(getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM favor_items`)!.n, 0);
  assert.equal(favorCount(), 0);
  const box = favorBox(at(40));
  assert.deepEqual(box.favors.map((x) => [x.state, x.task?.id]), [["tasked", task.id]]);
  assert.throws(() => favorToTask(f.id), /片付いて/, "2回押しても、2つ作らない");
  assert.equal(purgeFavors(new Date(NOW.getTime() + 8 * 86_400_000)), 1);
});

test("似たタスクに足す: 新しいタスクを作らず、元の文をコメントに写す", async () => {
  const like = createTask({ title: "台所の電球を替える" }, "human");
  const a = phone("電球、2つだって");
  const [p] = addItems({ images: [{ data: PNG }], via: "phone" }, at(5));
  fake(reply([{ from: [a, p], what: "電球を2つにする", same: like.seq! }]));
  await tick();
  const before = getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM tasks`)!.n;
  favorToLikeTask(only().id, at(30));
  assert.equal(getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM tasks`)!.n, before);
  const c = getTaskActivity(like.id).find((x) => x.action === "comment")!;
  assert.match(JSON.stringify(c.detail), /電球、2つだって/);
  assert.equal(listAttachments(like.id).length, 1);
  assert.equal(favorCount(), 0);
});

// ---- 口 ----

const B = "http://localhost";
const send = (body: BodyInit, headers: Record<string, string> = {}, key = favorKey()) =>
  inPost(new NextRequest(`${B}/api/favors/in`, { method: "POST", headers: { "x-favor-key": key, ...headers }, body, duplex: "half" } as never));

test("受け口: 鍵が要る。断った訳は、通知に出せる文で返し、画面でも見える", async () => {
  const key = favorKey();
  assert.equal(favorKey(), key);
  assert.ok(key.length >= 30);
  assert.ok(!favorKeyMatches("") && !favorKeyMatches(null) && !favorKeyMatches("x") && favorKeyMatches(key));
  const ng = await send("牛乳", {}, "bad");
  assert.equal(ng.status, 401);
  assert.match(await ng.text(), /渡せませんでした: 鍵が違います/);
  assert.match(favorIntake().lastRefused!.reason, /鍵/);
  assert.equal(waitingItems().length, 0);
  assert.ok(!favorKeyMatches(null));
  const ok = await send("牛乳を買ってきて");
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), "渡しました");
  assert.match(ok.headers.get("content-type")!, /text\/plain/);
  assert.ok(favorIntake().lastOk);
  assert.equal(await (await send("牛乳を買ってきて")).text(), "同じ物を、もう受け取っています");
  const bearer = await inPost(new NextRequest(`${B}/api/favors/in`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: "卵も" }));
  assert.equal(bearer.status, 200);
  const next = rotateFavorKey();
  assert.notEqual(next, key);
  assert.equal((await send("前の鍵", {}, key)).status, 401);
});

test("受け口: 文・写真・JSON・フォームのどれでも受け、中身で見分ける。読めない物は断る", async () => {
  await send(PNG, { "content-type": "text/plain" });
  await send(Buffer.from("本文で送った文"), { "content-type": "application/octet-stream" });
  await send(JSON.stringify({ text: "JSON の文" }), { "content-type": "application/json" });
  const form = new FormData();
  form.set("any", "欄の文");
  form.set("file", new Blob([new Uint8Array(PNG), "x"]), "a.bin");
  await send(form);
  await send(new URLSearchParams({ text: "フォームの文" }));
  const items = waitingItems();
  assert.deepEqual(items.map((i) => i.text || i.mime), ["image/png", "本文で送った文", "JSON の文", "欄の文", "image/png", "フォームの文"]);
  assert.ok(items.every((i) => i.via === "phone"));
  for (const [body, type, why] of [
    [Buffer.from([0xff, 0xfe, 0x00, 0xd8]), "text/plain", /JPEG/],
    ["{\\rtf1 abc}", "text/plain", /書式の付いた/],
    ["{壊れた", "application/json", /JSON/],
    ["{}", "application/json", /ありません/],
    ["", "text/plain", /ありません/],
    [JSON.stringify({ mark: "なにか" }), "application/json", /種類/],
  ] as [BodyInit, string, RegExp][]) {
    const r = await send(body, { "content-type": type });
    assert.equal(r.status, 400, String(why));
    assert.match(await r.text(), why);
  }
  assert.equal((await send("x", { "content-length": "99999999" })).status, 413);
  const mark = await send(JSON.stringify({ mark: "買う" }), { "content-type": "application/json" });
  assert.match(await mark.text(), /10分ほど後/);
  assert.equal(openFavors()[0].mark, "買う");
});

test("受け口: fly の上では、平文の送りを断る", async () => {
  process.env.FLY_APP_NAME = "x";
  assert.equal((await send("牛乳")).status, 403);
  assert.equal(waitingItems().length, 0);
});

const human = (url: string, init: { method?: string; body?: unknown } = {}) =>
  new NextRequest(`${B}${url}`, { method: init.method ?? "GET", headers: { "content-type": "application/json" }, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}) } as never);
const p = (id: unknown) => ({ params: Promise.resolve({ id: String(id) }) });
/** この中だけ、AI の鍵で呼んだ事にする */
async function asAi<T>(f: (h: Record<string, string>) => Promise<T>): Promise<T> {
  process.env.API_TOKEN = "k-test";
  try {
    return await f({ authorization: "Bearer k-test", "x-actor-id": "claude-code:someone" });
  } finally {
    delete process.env.API_TOKEN;
  }
}

test("読む・動かす口は、人間の画面だけ。AI の鍵では断り、件数も渡さない", async () => {
  phone("牛乳を買ってきて");
  await tick();
  const id = only().id;
  await asAi(async (headers) => {
    const req = (url: string, method = "GET") => new NextRequest(`${B}${url}`, { method, headers, ...(method === "POST" ? { body: "{}" } : {}) });
    const all = [
      boxGet(req("/api/favors")),
      boxPost(req("/api/favors", "POST")),
      oneT(req(`/api/favors/${id}`, "POST"), p(id)),
      photoGet(req("/api/favors/photo/1"), p(1)),
      setGet(req("/api/favors/settings")),
      setPost(req("/api/favors/settings", "POST")),
    ];
    for (const r of await Promise.all(all)) assert.equal(r.status, 403);
    assert.equal((await (await countsGet(req("/api/counts"))).json()).favors, undefined);
  });
  assert.equal(openFavors().length, 1);
  assert.equal((await (await countsGet(human("/api/counts"))).json()).favors, 1);
});

test("画面の口: 渡す・印・足す・片付けるを、1つずつ返す", async () => {
  const post = async (body: unknown) => boxPost(human("/api/favors", { method: "POST", body }));
  const act = async (id: number, body: unknown) => oneT(human(`/api/favors/${id}`, { method: "POST", body }), p(id));
  assert.equal((await post({ text: "" })).status, 400);
  assert.equal((await post({ mark: "買う" })).status, 200);
  const twice = await post({ text: "同じ文" }).then((r) => r.json());
  assert.deepEqual([twice.same, (await post({ text: "同じ文" }).then((r) => r.json())).same], [false, true], "もう受け取った物は、画面に伝える");
  getDb().run(sql`DELETE FROM favor_items`);
  const m = only().id;
  assert.equal((await post({ text: "電球を2つ", target: m })).status, 200);
  assert.equal((await post({ text: "x", target: "abc" })).status, 400);
  const form = new FormData();
  form.set("text", "写真のとおり");
  form.append("images", new Blob([new Uint8Array(PNG)]), "a.png");
  const r = await boxPost(new NextRequest(`${B}/api/favors`, { method: "POST", body: form }));
  assert.equal(((await r.json()) as { waiting: number }).waiting, 3);
  await tick(new Date());
  assert.equal(pushed.length, 0, "画面から渡した物は、通知しない");
  const list = openFavors();
  const photo = list.flatMap((f) => f.items).find((i) => i.photo)!;
  const img = await photoGet(human(`/api/favors/photo/${photo.id}`), p(photo.id));
  assert.deepEqual([img.status, img.headers.get("content-type"), img.headers.get("x-content-type-options")], [200, "image/png", "nosniff"]);
  assert.equal((await photoGet(human("/x"), p("zz"))).status, 404);
  assert.equal((await act(m, { action: "nazo" })).status, 400);
  assert.equal((await act(m, { action: "redo" })).status, 200);
  const made = (await (await act(m, { action: "task" })).json()) as { task: { id: string }; favors: unknown[] };
  assert.equal(getTask(made.task.id)!.title, "電球を2つ");
  for (const f of openFavors()) assert.equal((await act(f.id, { action: "drop" })).status, 200);
  assert.equal(favorCount(), 0);
  const s = (await (await setGet(human("/api/favors/settings"))).json()) as { key: string };
  assert.equal(s.key, favorKey());
  await setPost(human("/api/favors/settings", { method: "POST" }));
  assert.notEqual(favorKey(), s.key);
});

// ---- 起きておく・毎時・控え ----

// ---- 画面の写し ----

/** 画面の写しを渡す。n で中身を変える(同じ写しは、2度受けないため) */
const shot = (n = 0, now = NOW) => addItems({ images: [{ data: Buffer.concat([PNG, Buffer.from([n])]) }], via: "phone", screen: true }, now)[0];
const photos = () => getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM favor_items WHERE data IS NOT NULL`)!.n;
const loose = () => getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM favor_links WHERE item_id NOT IN (SELECT id FROM favor_items)`)!.n;

test("画面の写し: 頼み事の文だけを書き写して残し、写しは消す。1枚に2つ写っていれば、2枚の札にする", async () => {
  const id = shot();
  const sent = fake(
    reply([
      { from: [id], what: "空気入れを借りる", quote: " 空気入れ、日曜までに借りといてー\nなければいいよ " },
      { from: [id], what: "米を炊く", quote: "あと、お米お願い" },
    ])
  );
  await tick();
  assert.match(said(sent[0]), new RegExp(`\\[${id}\\] .* の画面の写し:\\n\\(image\\)`));
  assert.equal(said(sent[0]).includes("の写真"), false);
  const [rice, pump] = openFavors();
  assert.deepEqual([pump.what, rice.what], ["空気入れを借りる", "米を炊く"]);
  assert.deepEqual(pump.items.map((i) => [i.text, i.photo, i.screen, i.at]), [["空気入れ、日曜までに借りといてー\nなければいいよ", false, true, NOW.toISOString()]]);
  assert.deepEqual(rice.items.map((i) => i.text), ["あと、お米お願い"], "ほかの札の文は入れない");
  assert.equal(photos(), 0, "写しは残さない");
  assert.equal(loose(), 0);
  assert.equal(waitingItems().length, 0);
  assert.equal(pushed.length, 1);
  const task = favorToTask(pump.id, NOW);
  assert.match(task.description!, /> 空気入れ、日曜までに借りといてー/);
  assert.equal(listAttachments(task.id).length, 0);
});

test("画面の写し: 頼み事が無ければ、写しを消し、見つからなかった事だけを残す。会話の中身は残さない", async () => {
  const id = shot();
  fake(reply([]));
  await tick();
  const lost = only();
  assert.deepEqual([lost.isAsk, lost.items.length, lost.mark], ["no", 0, null]);
  assert.match(lost.plain!, /写しは消しました/);
  assert.equal(photos(), 0);
  assert.equal(favorCount(), 0);
  assert.deepEqual([pushed[0].title, pushed[0].body], ["頼み事は、見つかりませんでした", lost.plain]);
  dropFavor(lost.id);
  // 「頼み事ではない」と読んだ会話も、札にしない
  const b = shot(1);
  assert.notEqual(b, id);
  fake(reply([{ from: [b], ask: "no", what: "晩ごはんの感想", quote: "おいしかったね" }]));
  await tick();
  assert.equal(only().what, lost.what);
  assert.equal(JSON.stringify(favorBox()).includes("おいしかった"), false);
  // その札は、続きの相手として渡さない
  const c = phone("牛乳お願い");
  const sent = fake(reply([{ from: [c], what: "牛乳を買う" }]));
  await tick();
  assert.match(said(sent[0]), /前の札\(まだ片付いていない物\)\n\(ありません\)/);
});

test("画面の写し: 文や、続けて撮った写しと一緒に読む。読んだ写しは全部消し、1枚の札に文は1つ", async () => {
  const [a, b] = [shot(0), shot(1, at(3))];
  const t = phone("これ、金曜でいいって", at(6));
  const c = shot(2, at(8));
  fake(reply([{ from: [a, b, t], what: "本を返す", quote: "本返しといて" }]));
  await tick();
  const [lost, book] = openFavors().sort((x, y) => (x.isAsk === "no" ? -1 : 1));
  assert.ok(c);
  assert.equal(lost.isAsk, "no", "頼み事の無かった写しが有った事も、残す");
  assert.deepEqual(book.items.map((i) => [i.text, i.screen]), [["これ、金曜でいいって", false], ["本返しといて", true]]);
  assert.equal(book.items[1].at, at(3).toISOString(), "その札の、最後の写しの時刻");
  assert.equal(photos(), 0);
  // 文が混ざった回では、空の返事を受けず、頼み直す
  const d = phone("洗剤お願い");
  shot(4);
  const sent = fake(reply([]), reply([{ from: [d], what: "洗剤を買う" }]));
  await tick();
  assert.equal(sent.length, 2);
});

test("画面の写し: 前の札の続きなら、その札に文を足す。同じ所をもう一度撮っても、同じ文は増えない", async () => {
  const a = shot(0);
  fake(reply([{ from: [a], what: "本を返す", quote: "本返しといて" }]));
  await tick();
  const id = only().id;
  // 読み終えた札の整え直しは、書き写した文から、1枚のまま読む
  redoFavor(id);
  const again = fake(reply([{ from: [1], what: "本を返す" }]));
  await tick();
  assert.match(said(again[0]), /"本返しといて"/);
  assert.deepEqual([only().id, only().items.map((i) => [i.text, i.screen])], [id, [["本返しといて", true]]]);
  const b = shot(1);
  fake(reply([{ into: id, from: [b], what: "本を返す(金曜)", quote: "本返しといて" }]));
  await tick();
  assert.deepEqual([only().what, only().items.map((i) => i.text)], ["本を返す(金曜)", ["本返しといて"]]);
  const c = shot(2);
  // 取り消しを「ちがう」と読んでも、前の札に足した物は残す
  fake(reply([{ into: id, from: [c], ask: "no", what: "(取り消し)本を返す", quote: "やっぱりいいや" }]));
  await tick();
  assert.deepEqual([only().isAsk, only().items.map((i) => i.text)], ["unsure", ["本返しといて", "やっぱりいいや"]]);
});

test("画面の写し: 書き写しが無い・秘密らしき物が有る・長すぎる時も、札は崩れない", async () => {
  const [a, b, c] = [shot(0), shot(1), shot(2)];
  fake(
    reply([
      { from: [a], what: "本を返す" },
      { from: [b], what: "会員の手続きをする", quote: "パスワードは hogehoge99 だよ" },
      { from: [c], what: "長い頼み", quote: "あ".repeat(FAVOR_TEXT_MAX + 10) },
    ])
  );
  await tick();
  const by = (w: string) => openFavors().find((f) => f.what === w)!.items[0].text;
  assert.equal(by("本を返す"), "本を返す");
  assert.equal(by("会員の手続きをする"), "(パスワードか番号らしき物があるので、書き写していません)");
  assert.equal(by("長い頼み").length, FAVOR_TEXT_MAX);
});

test("画面の写し: 読めなかった時は写しを残す。もう一度読む時は、1枚から何枚でも札を作り、通知しない", async () => {
  const id = shot();
  fake(new Error("boom"));
  await tick();
  const raw = only();
  assert.deepEqual([raw.what, raw.items[0].photo, raw.items[0].screen], ["画面の写しの頼み事", true, true]);
  assert.ok(raw.plain);
  assert.equal(photos(), 1);
  // 読む前の写しは、タスクに写さない(ほかの会話も写っているため)
  getDb().run(sql`UPDATE favor_items SET tries = 3`);
  pushed = [];
  redoFavor(raw.id);
  const sent = fake(
    reply([
      { from: [id], what: "本を返す", quote: "本返しといて" },
      { from: [id], what: "米を炊く", quote: "お米お願い" },
    ])
  );
  await tick();
  assert.equal(sent.length, 1);
  assert.equal(said(sent[0]).includes("全部で1枚の札の物"), false);
  assert.deepEqual(openFavors().map((f) => f.what).sort(), ["本を返す", "米を炊く"]);
  assert.equal(photos(), 0);
  assert.equal(loose(), 0);
  assert.equal(pushed.length, 0, "画面で押した物は、画面に出る");
});

test("画面の写し: 読めずに残した札に一言足すと、写しと一緒に1枚として読み、写しを消す。印の札は、1枚のまま読む", async () => {
  const id = shot();
  fake(new Error("boom"));
  await tick();
  const card = only();
  addItems({ text: "金曜でいいって", via: "page", target: card.id }, NOW);
  const sent = fake(reply([{ from: [id], what: "本を返す", quote: "本返しといて" }]));
  await tick();
  assert.match(said(sent[0]), /全部で1枚の札の物/);
  assert.equal(only().id, card.id);
  assert.deepEqual(only().items.map((i) => i.text).sort(), ["本返しといて", "金曜でいいって"]);
  assert.equal(photos(), 0);
  assert.equal(loose(), 0);
  dropFavor(card.id);
  // 「頼まれた」の印にまとめた写しは、印の札のまま読み直す
  const m = addMark("買う", NOW);
  shot(1);
  fake(new Error("boom"));
  await tick();
  mergeFavor(openFavors().find((f) => f.id !== m)!.id, m);
  fake(reply([{ from: [1], what: "電池を買う", quote: "電池お願い" }]));
  await tick();
  assert.deepEqual([only().id, only().mark, only().what, photos()], [m, "買う", "電池を買う", 0]);
});

test("画面の写し: 読む前にタスクにすると、写しを入れず、その事を書く。ふつうの写真は入れる", async () => {
  shot();
  fake(new Error("boom"));
  await tick();
  const card = only();
  addItems({ images: [{ data: PNG }], via: "page", target: card.id }, NOW);
  const task = favorToTask(card.id, NOW);
  assert.equal(listAttachments(task.id).length, 1);
  assert.match(task.description!, /元の写真: 1枚/);
  assert.match(task.description!, /ほかの会話も写っているので、ここには入れていません/);
  assert.equal(photos(), 0);
});

test("画面の写し: 続けて渡した写しが大きくても、見せていない物を消さない。入り切らない分は、次の回に読む", async () => {
  const big = (n: number) => addItems({ images: [{ data: Buffer.concat([PNG, Buffer.alloc(2_900_000, n)]) }], via: "phone", screen: true }, at(n))[0];
  const ids = [big(1), big(2), big(3), big(4), phone("5合ね", at(5))];
  const sent = fake(reply([{ from: ids.slice(0, 2), what: "本を返す", quote: "本返しといて" }]), reply([{ from: ids.slice(2), what: "米を炊く", quote: "お米お願い" }]));
  await tick();
  assert.equal(sent.length, 2);
  assert.equal(sent.some((p) => said(p).includes("ここでは見せられない")), false);
  assert.equal(said(sent[0]).includes("5合ね"), false, "渡した順のまま読む");
  assert.match(said(sent[1]), new RegExp(`\\[${ids[2]}\\][\\s\\S]*\\[${ids[3]}\\]`));
  assert.deepEqual(openFavors().map((f) => f.what).sort(), ["本を返す", "米を炊く"]);
  assert.equal(photos(), 0);
  // 1枚の札にまとめて足した時は、1回では見せ切れない。見せていない写しは、札に残す
  const card = openFavors()[0].id;
  for (const n of [5, 6, 7]) addItems({ images: [{ data: Buffer.concat([PNG, Buffer.alloc(2_900_000, n)]) }], via: "page", target: card, screen: true }, at(n));
  const more = fake(reply([{ from: [1], what: "米を2合炊く", quote: "2合ね" }]));
  await tick();
  assert.match(said(more[0]), /ここでは見せられない/);
  assert.equal(photos(), 1);
});

test("画面の写し: 受け口は ?as=screen の時だけ、写しとして受ける。決まりを秘書に渡す", async () => {
  const send = (q: string, body: Buffer) => inPost(new NextRequest(`http://x/api/favors/in${q}`, { method: "POST", headers: { "x-favor-key": favorKey() }, body: new Uint8Array(body) }));
  assert.equal(await (await send("?as=screen", PNG)).text(), "渡しました");
  assert.equal((await send("", Buffer.concat([PNG, Buffer.from([1])]))).status, 200);
  assert.equal((await send("?as=screen", Buffer.from("本返しといて"))).status, 200);
  assert.deepEqual(waitingItems().map((i) => [i.text, i.screen]), [["", 1], ["", 0], ["本返しといて", 0]]);
  for (const w of ["画面の写し", "quote", "届いた日から数えます", "favors を空にして"]) assert.ok(FAVOR_SYSTEM.includes(w), w);
});

test("起きておく: 用がある間だけ流し、済むと閉じる。鍵が無いと断る", async (t) => {
  // 流す側のタイマーは、サーバーを引き止めない形(unref)。本番ではつながりが引き止める。ここには無いので、試験の間だけ引き止める
  const hold = setInterval(() => {}, 1000);
  t.after(() => clearInterval(hold));
  assert.equal(busyUntil(Date.now()), false);
  const read = async () => {
    const reader = stayStream(5).getReader();
    let n = 0;
    while (!(await reader.read()).done) {
      n++;
      if (n === 3) getDb().run(sql`DELETE FROM favors`);
    }
    return n;
  };
  assert.equal(await read(), 0);
  phone("牛乳を買ってきて", new Date());
  assert.equal(busyUntil(Date.now()), true, "まだ読んでいない物がある間は、起きておく");
  getDb().run(sql`DELETE FROM favor_items`);
  addMark("買う", new Date());
  assert.equal(busyUntil(Date.now()), true);
  assert.equal(busyUntil(Date.now() - STAY_MS), false, "まだ先の印では、起きておかない");
  assert.equal(await read(), 3);
  addMark("買う", new Date());
  assert.equal((await stayStream(5, Date.now() - STAY_MS - 1).getReader().read()).done, true, "長くても15分");
  assert.equal((await stayGet(new NextRequest(`${B}/api/favors/stay`))).status, 401);
});

test("毎時の処理: 眠っていた間の物を整え、印の中身を聞き、古い物を消す", async () => {
  const old = phone("今日は寒いね", at(-8 * 86_400));
  fake(reply([{ from: [old], ask: "no", what: "寒いという話" }]));
  await tick(at(-8 * 86_400));
  setFavorModelForTest(null);
  pushed = [];
  addMark("買う", NOW);
  phone("荷物を出してきて", at(100));
  await favorHourly(() => at(3600));
  assert.ok(!openFavors().some((f) => f.isAsk === "no"));
  assert.equal(waitingItems().length, 0);
  assert.deepEqual(pushed.map((x) => x.tag).sort(), ["favor", `favor-mark-${openFavors().find((f) => f.mark)!.id}`].sort());
});

test("毎時の仕事: 頼み事の片付けを後ろで動かし、Claude の返事を待たない", async () => {
  const a = phone("荷物を出してきて", new Date(Date.now() - 300_000));
  let free = () => {};
  const held = new Promise<void>((r) => (free = r));
  setFavorModelForTest(async () => (await held, reply([{ from: [a], what: "荷物を出す" }])));
  await runReminderJob();
  assert.equal(waitingItems().length, 1, "返事の前に、毎時の仕事は終わる");
  free();
  for (let i = 0; i < 200 && waitingItems().length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(only().what, "荷物を出す");
});

test("控え: 送るだけの鍵は、控えの写しに残さない", () => {
  const key = favorKey();
  const file = path.join(path.dirname(process.env.DATABASE_PATH!), "copy.db");
  getDb().run(sql.raw(`VACUUM INTO '${file}'`));
  assert.ok(fs.readFileSync(file).includes(key), "写した直後は入っている");
  scrubChatSecrets(file);
  assert.ok(!fs.readFileSync(file).includes(key));
});

test("通知の文: 1つなら中身を、いくつかなら数を出す", () => {
  const base = { id: 3, state: "open" as const, mark: null, isAsk: "yes" as const, what: "牛乳を買う", due: null, when: "", lack: [], say: "", plain: null, secret: false, like: null, task: null, createdAt: "", updatedAt: "", items: [] };
  assert.deepEqual(sortedPush([base]), { title: "牛乳を買う", body: "いつまで: 書いていません", url: "/favors?id=3", tag: "favor" });
  assert.equal(sortedPush([{ ...base, when: "土曜まで", lack: ["何本か", "銘柄"] }]).body, "いつまで: 土曜まで\n確認する事: 何本か");
  assert.equal(sortedPush([{ ...base, plain: "文のまま残しました" }]).body, "文のまま残しました");
  const no = { ...base, id: 4, isAsk: "no" as const };
  assert.equal(sortedPush([base, no]).title, "牛乳を買う");
  assert.match(sortedPush([base, no]).body!, /\nほかに、頼み事ではないと読んだ物が1つあります$/, "読み違いに気づける");
  assert.match(sortedPush([base, { ...base, id: 5 }, no]).body!, /牛乳を買う \/ 牛乳を買う\nほかに、/);
});

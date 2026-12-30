/**
 * #1825: Claude アプリの AI と話した事の要約を、秘書に渡す。受け口(live_end と、add_comment の id「talk」)・
 * 秘書が読む文・秘書の窓のカードと、ふつうの道具で変えた物の「戻す」を確かめる。画面の側は scripts/e2e/lv1825.mjs
 */
import "./setup";
import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { POST as mcp } from "../app/api/mcp/route";
import { getDay } from "../lib/chat/reads";
import { chatView, conversationForTurn } from "../lib/chat/store";
import { getDb } from "../lib/db";
import { undoAct } from "../lib/live/acts";
import { APP_HINT, APP_HINT_SHORT, isAppActor, isTalkId } from "../lib/live/app";
import { noteAppChange } from "../lib/live/changes";
import { talkDigest } from "../lib/live/digest";
import { ABOUT_MAX, ABOUT_PIECE, SUMMARY_TOTAL, TALK_GAP_MIN, talkKey } from "../lib/live/rules";
import { endTalk, noteStart } from "../lib/live/talks";
import { addComment, createTask, deleteTask, getTask, getTaskActivity, updateTask } from "../lib/tasks";

const APP = "ai:ClaudeTalk";
const NOW = new Date(2031, 1, 3, 10, 0, 0);
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);
const ALL = "2000-01-01";

function reset() {
  const db = getDb();
  for (const t of ["live_acts", "live_talks", "ai_changes", "chat_proposals", "chat_messages", "chat_conversations", "questions", "activity_log", "tasks"]) db.run(sql.raw(`DELETE FROM ${t}`));
  db.run(sql`DELETE FROM meta WHERE key = 'live.last_start'`);
}
const tell = (about: string, at: Date, actor = APP) => endTalk({ about }, actor, at);
const cards = () => (chatView().conversation?.items ?? []).flatMap((i) => (i.kind === "talk" ? [i] : []));
const acts = () => cards().flatMap((c) => c.acts);
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE");

// ---- 相手の見分け ----

test("Claude アプリの AI だけを見分ける。作業のセッションと、ほかの AI は入らない", () => {
  for (const a of ["ai:ClaudeTalk", "ai:claude-voice", "ai:claude"]) assert.equal(isAppActor(a), true, a);
  for (const a of ["ai:claude-code:app-dev", "ai:Claude-Code:x", "ai:VoiceTalk", "human", "clone"]) assert.equal(isAppActor(a), false, a);
  assert.deepEqual([isTalkId("talk"), isTalkId(" Talk "), isTalkId("talks"), isTalkId("")], [true, true, false, false]);
});

// ---- 受け口 ----

test("要約は、届いた順に1枚へ足す。最後に届いてから60分を過ぎたら、別の会話", () => {
  reset();
  assert.match(tell("花壇の柵は、木か金属かで迷っている", NOW), /秘書に渡しました/);
  tell("- 木にする事にした\n\n ・ 塗り直しは2年に1回  ", later(TALK_GAP_MIN));
  assert.deepEqual(cards().map((c) => c.about), [["花壇の柵は、木か金属かで迷っている", "木にする事にした", "塗り直しは2年に1回"]]);
  tell("別の話", later(TALK_GAP_MIN * 2 + 1));
  assert.deepEqual(cards().map((c) => c.about.length), [3, 1]);
  // ほかの相手の会話には混ぜない
  tell("会議の話", later(TALK_GAP_MIN * 2 + 2), "ai:claude-voice");
  assert.deepEqual([cards().length, new Date(cards()[2].startedAt).getTime()], [3, later(TALK_GAP_MIN * 2 + 2).getTime()]);
  reset();
});

test("印が無くても、少し前に live_start で始めた会話に入る。印があれば、その会話に入る", () => {
  reset();
  noteStart(APP, NOW);
  tell("一つ目", later(30));
  endTalk({ talk: talkKey(NOW), about: "二つ目" }, APP, later(31));
  assert.deepEqual(cards().map((c) => c.about), [["一つ目", "二つ目"]]);
  assert.equal(new Date(cards()[0].startedAt).getTime(), NOW.getTime());
  // 始め直したら、新しい会話
  noteStart(APP, later(40));
  tell("三つ目", later(41));
  assert.equal(cards().length, 2);
  // ほかの相手が始めた時刻は使わない
  noteStart("ai:claude-voice", later(50));
  tell("四つ目", later(51));
  assert.deepEqual(cards()[1].about, ["三つ目", "四つ目"]);
  assert.throws(() => endTalk({ talk: "t0", about: "五つ目" }, APP, later(52)), /talk/);
  // 始め直した後でも、印で前の会話に書き足したら、その続きは前の会話に入る
  noteStart(APP, later(51));
  endTalk({ talk: talkKey(NOW), about: "前の話の続き" }, APP, later(52));
  tell("そのまた続き", later(53));
  assert.deepEqual(cards().at(-1)!.about, ["一つ目", "二つ目", "前の話の続き", "そのまた続き"]);
  // 始めてから60分を過ぎた印は、当てにしない
  reset();
  noteStart(APP, NOW);
  tell("遅い話", later(TALK_GAP_MIN + 1));
  assert.equal(new Date(cards()[0].startedAt).getTime(), later(TALK_GAP_MIN + 1).getTime());
  reset();
});

test("決まった事などは、足していく。同じ文は1回だけ。多すぎたら、新しい方を残す", () => {
  reset();
  endTalk({ about: "柵の話", decided: ["木にする"], ideas: ["花台も作る"] }, APP, NOW);
  endTalk({ about: "柵の話\n板の話", decided: ["木にする", "板は2枚"], next: ["寸法を測る"] }, APP, later(5));
  const [c] = cards();
  assert.deepEqual(c.about, ["柵の話", "板の話"]);
  assert.deepEqual(c.summary, { decided: ["木にする", "板は2枚"], ideas: ["花台も作る"], next: ["寸法を測る"] });
  for (let i = 0; i < 5; i++) endTalk({ decided: [1, 2, 3, 4, 5].map((n) => `決め${i}-${n}`) }, APP, later(6 + i));
  const { decided } = cards()[0].summary;
  assert.deepEqual([decided.length, decided[0], decided.at(-1)], [SUMMARY_TOTAL, "決め1-1", "決め4-5"]);
  reset();
});

test("断る物: 長すぎる物・作業のセッション。空なら書かない。パスワードと番号の行は残さない", () => {
  reset();
  assert.match(tell(" \n ", NOW), /書きませんでした/);
  assert.throws(() => tell("あ".repeat(ABOUT_PIECE + 1), NOW), /要約は1回2000字まで/);
  assert.throws(() => tell("柵の話", NOW, "ai:claude-code:app-dev"), /声の会話だけ/);
  assert.equal(cards().length, 0);
  endTalk({ about: "合言葉を変えたい\nパスワードは abcd1234 にした", decided: ["口座番号: 1234567 を使う"] }, APP, NOW);
  const kept = JSON.stringify(cards()[0]);
  assert.deepEqual([kept.includes("abcd1234"), kept.includes("1234567"), cards()[0].about.length, cards()[0].about[0]], [false, false, 2, "合言葉を変えたい"]);
  // 1つの会話の合計にも、上限がある
  reset();
  for (let i = 0; i < ABOUT_MAX / ABOUT_PIECE; i++) tell(String.fromCharCode(0x3042 + i).repeat(ABOUT_PIECE), later(i));
  assert.throws(() => tell("続き", later(20)), /いっぱい/);
  assert.equal(cards()[0].about.join("").length, ABOUT_MAX);
  reset();
});

// ---- 秘書が読む文 ----

test("秘書には、前に話した後に届いた会話が渡る。前の日の分は get_day で読める", () => {
  reset();
  tell("花壇の柵は木にする", NOW);
  endTalk({ about: "寸法は明日測る", next: ["メジャーを探す"] }, APP, later(10));
  const [line, ...rest] = talkDigest(ALL);
  assert.equal(rest.length, 0);
  assert.match(line, /^- 人間が Claude アプリの AI と話した\(.*\)。話した事の要約: 花壇の柵は木にする \/ 寸法は明日測る。次の一歩: メジャーを探す$/);
  // 会話の途中で秘書と話していても、その後に届いた物があれば渡る
  assert.equal(talkDigest(later(5).toISOString()).length, 1);
  assert.deepEqual(talkDigest(later(11).toISOString()), []);
  assert.ok(getDay({ date: "2031-02-03" }, NOW.getTime()).includes("花壇の柵は木にする"));
  assert.ok(!getDay({ date: "2031-02-04" }, NOW.getTime()).includes("花壇"));
  assert.ok(!getDay({ date: "2031-02-02" }, NOW.getTime()).includes("花壇"));
  // 新しい方から3つまで。古い順に並べる
  for (let i = 1; i <= 4; i++) tell(`話${i}`, later(i * 100));
  assert.deepEqual(talkDigest(ALL).map((l) => l.at(-1)), ["2", "3", "4"]);
  reset();
});

test("窓の話が替わった時、まだ話していない分のカードは、新しい話へ移る", () => {
  reset();
  tell("一つ目", NOW);
  const old = chatView().conversation!.id;
  getDb().run(sql`INSERT INTO chat_messages (conversation_id, role, content, text, created_at) VALUES (${old}, 'user', '[]', '窓の話', ${later(5).toISOString()})`);
  tell("二つ目", later(10));
  const next = conversationForTurn(later(60 * 24)).id;
  assert.notEqual(next, old);
  assert.equal(cards().length, 1, "最後に届いた時刻が、窓の発言より後");
  reset();
});

// ---- ふつうの道具で変えた物 ----

test("Claude アプリの AI が日を変えると、カードに出て、1回で戻せる。締切は動かさない", () => {
  reset();
  const t = createTask({ title: "柵の板を選ぶ", status: "todo", scheduledDate: day(1), dueDate: day(3) }, "human");
  updateTask(t.id, { scheduledDate: day(2) }, APP);
  const [a] = acts();
  assert.deepEqual([acts().length, a.said, a.canUndo, a.open, a.taskId], [1, "", true, true, t.id]);
  assert.match(a.text, /「柵の板を選ぶ」の予定日を .* にした/);
  assert.match(talkDigest(ALL)[0], /変えた物: .*予定日を/);
  undoAct(a.id);
  assert.deepEqual([getTask(t.id)!.scheduledDate, getTask(t.id)!.dueDate, acts()[0].undone], [day(1), day(3), true]);
  // 人間が戻した事は、AI が変えた物ではない
  assert.equal(acts().length, 1);
  // 空だった欄は、空に戻る
  updateTask(t.id, { description: "厚さは2センチ", priority: 1, tags: ["庭"], timeBlockStart: `${day(1)}T10:00`, timeBlockEnd: `${day(1)}T10:30` }, APP);
  undoAct(acts()[1].id);
  const back = getTask(t.id)!;
  assert.deepEqual([back.description || null, back.priority ?? null, back.tags, back.timeBlockStart || null, back.timeBlockEnd || null, back.scheduledDate, back.dueDate], [null, null, [], null, null, day(1), day(3)]);
  // 締切が前にある日へ戻す時も、締切は動かさない
  const s = createTask({ title: "板を切る", status: "todo", scheduledDate: day(5) }, "human");
  updateTask(s.id, { scheduledDate: day(1) }, APP);
  updateTask(s.id, { dueDate: day(3) }, "human");
  undoAct(acts().at(-1)!.id);
  assert.deepEqual([getTask(s.id)!.scheduledDate, getTask(s.id)!.dueDate], [day(5), day(3)]);
  // 後で人間が直していたら、上書きしない
  updateTask(t.id, { priority: 1 }, APP);
  updateTask(t.id, { priority: 2 }, "human");
  assert.throws(() => undoAct(acts()[3].id), /同じ所が変わっています/);
  assert.equal(getTask(t.id)!.priority, 2);
  reset();
});

test("足したタスクは、手が入る前なら戻せる。消したタスクは、戻せない", () => {
  reset();
  const a = createTask({ title: "ペンキを買う", status: "todo" }, APP);
  const b = createTask({ title: "はけを買う", status: "todo" }, APP);
  const c = createTask({ title: "軍手を買う", status: "todo" }, APP);
  assert.deepEqual(acts().map((x) => /を足した/.test(x.text)), [true, true, true]);
  undoAct(acts()[0].id);
  assert.equal(getTask(a.id), null);
  assert.deepEqual([acts()[0].undone, acts()[0].open], [true, false]);
  assert.equal(undoAct(acts()[0].id).undone, true, "2回押しても、断らない");
  addComment(b.id, "太いのがいい", "human");
  assert.throws(() => undoAct(acts()[1].id), /もう書き込みがあります/);
  updateTask(c.id, { status: "doing" }, "human");
  assert.throws(() => undoAct(acts()[2].id), /もう始めています/);
  const d = createTask({ title: "手袋を買う", status: "todo" }, APP);
  deleteTask(d.id, APP);
  const gone = acts().at(-1)!;
  assert.deepEqual([/を消した/.test(gone.text), gone.canUndo, gone.open], [true, false, false]);
  assert.throws(() => undoAct(gone.id), /戻せません/);
  reset();
});

test("カードに出さない物: ほかの AI・AI の担当のタスク・毎日同じ名前で作る物", () => {
  reset();
  const t = createTask({ title: "板を測る", status: "todo" }, "human");
  updateTask(t.id, { scheduledDate: day(2) }, "ai:claude-code:app-dev");
  updateTask(t.id, { scheduledDate: day(3) }, "ai:VoiceTalk");
  const own = createTask({ title: "調べ物", status: "todo", assigneeType: "ai", assigneeId: "claude-code:business" }, "human");
  updateTask(own.id, { scheduledDate: day(2) }, APP);
  assert.equal(cards().length, 0);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  getDb().run(sql`INSERT INTO ai_changes (at, actor, kind, task_id, seq, title) VALUES (${yesterday}, ${APP}, 'task_add', 'x', 1, '2/2 の朝の一覧')`);
  const daily = createTask({ title: "2/3 の朝の一覧", status: "todo" }, APP);
  assert.equal(cards().length, 0, "時刻で動く仕事");
  // その物を、話の中で変えた時は出す
  updateTask(daily.id, { scheduledDate: day(1) }, APP);
  assert.equal(acts().length, 1);
  // 同じ日の2件目は、毎日の物ではない
  createTask({ title: "2/3 の買い物", status: "todo" }, APP);
  createTask({ title: "2/3 の買い物", status: "todo" }, APP);
  assert.equal(acts().length, 3);
  noteAppChange({ kind: "task_delete", actor: "human", taskId: "x", title: "x" });
  assert.equal(acts().length, 3);
  reset();
});

// ---- 口 ----

const TOKEN = "tok-talk1825";
type Reply = { content: { type: string; text: string }[]; isError?: boolean };
const call = async (actor: string, name: string, args: unknown): Promise<Reply> => {
  process.env.API_TOKEN = TOKEN;
  try {
    const res = await mcp(
      new NextRequest("http://localhost/api/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "x-actor-id": actor, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      })
    );
    const text = await res.text();
    return JSON.parse(text.startsWith("{") ? text : /^data: (.*)$/m.exec(text)![1]).result as Reply;
  } finally {
    delete process.env.API_TOKEN;
  }
};

test("前からある道具だけでも渡せる: 決まりが返事に付き、add_comment の id「talk」で秘書に届く", async () => {
  reset();
  const t = createTask({ title: "板を測る", status: "todo" }, "human");
  const read = await call("ClaudeTalk", "list_tasks", { q: "板" });
  assert.equal(read.content.length, 2);
  assert.equal(read.content[1].text, APP_HINT);
  assert.match(APP_HINT, /add_comment を id「talk」/);
  assert.equal((await call("ClaudeTalk", "list_tasks", { q: "板" })).content[1].text, APP_HINT_SHORT, "続けて呼ぶ間は、短い形(#1860)");
  const other = await call("claude-code:app-dev", "list_tasks", { q: "板" });
  assert.equal(other.content.length, 1);
  const sent = await call("ClaudeTalk", "add_comment", { id: "talk", text: "板は2枚でいい事にした\n釘の長さは迷っている" });
  assert.match(sent.content[0].text, /秘書に渡しました/);
  assert.deepEqual(cards()[0].about, ["板は2枚でいい事にした", "釘の長さは迷っている"]);
  assert.equal(getTaskActivity(t.id).filter((a) => a.action === "comment").length, 0);
  const worker = await call("claude-code:app-dev", "add_comment", { id: "talk", text: "板" });
  assert.equal(worker.isError, true);
  const more = await call("ClaudeTalk", "live_end", { about: "釘は3センチにする", decided: ["板は2枚"] });
  assert.match(more.content[0].text, /秘書に渡しました/);
  assert.deepEqual([cards().length, cards()[0].about.length, cards()[0].summary.decided], [1, 3, ["板は2枚"]]);
  reset();
});

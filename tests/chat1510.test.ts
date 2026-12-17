/**
 * #1510: 受付の札で、タスクに時刻(始まりと終わり)を入れる。
 * 人間が「12/19 10:00-11:00 ピアノ」と言っても、札には予定日と見積もりしか入らなかった(#1509)。
 * 札の欄は1つ(time)。strict の道具の省ける欄は上限24(#1163)で、始まりと終わりを分けると25になるため。
 * 見積もりとの食い違いは、アプリの決まり(見積もりと時間枠の長さは同じ値。lib/tasks.ts の syncEstimateWithBlock)に揃える。
 * Claude API は偽のモデル(setChatModelForTest)で受ける。本物には送らない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { createTask, getTask, updateTask, type Task } from "../lib/tasks";
import { applyChange, chatView, taskFromProposal, type ChatItem } from "../lib/chat/store";
import { CHAT_TOOLS, runChatTool } from "../lib/chat/tools";
import { CHAT_SYSTEM } from "../lib/chat/prompt";
import { getDay } from "../lib/chat/reads";
import { runChatTurn, setChatModelForTest, type ModelCall, type ModelReply } from "../lib/chat/turn";
import { assertEstimateFits, blockText, parseSlot, slotBlock, stretchBlock } from "../lib/chat/slot";

const USAGE = { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 };
const reply = (content: unknown[], stop: string = "end_turn"): ModelReply => ({ content, stop_reason: stop, model: "claude-opus-5-5", usage: USAGE });
const text = (t: string) => ({ type: "text", text: t, citations: null });
const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });

type Sent = { messages: { role: string; content: { type: string; text?: string; content?: string }[] }[] };
function script(replies: ModelReply[]): { call: ModelCall; sent: Sent[] } {
  const sent: Sent[] = [];
  let i = 0;
  const call: ModelCall = async (params, on) => {
    sent.push(JSON.parse(JSON.stringify(params)));
    const r = replies[Math.min(i++, replies.length - 1)];
    for (const b of r.content) if ((b as { type: string }).type === "text") on.text((b as { text: string }).text);
    for (const b of r.content) if ((b as { type: string }).type === "tool_use") on.tool((b as { name: string }).name);
    return r;
  };
  return { call, sent };
}
const toolResult = (sent: Sent[], at = 1, n = 0) => String(sent[at].messages.at(-1)!.content[n].content ?? "");

function reset() {
  const db = getDb();
  for (const t of ["chat_messages", "chat_proposals", "chat_conversations", "chat_usage"]) db.run(sql.raw(`DELETE FROM ${t}`));
  setChatModelForTest(null);
}

const BY_AI = "ai:claude-code:e1510";
const mine = (title: string, extra: Partial<Parameters<typeof createTask>[0]> = {}): Task =>
  createTask({ title, status: "todo", assigneeType: "human", ...extra }, BY_AI);
const proposalCards = () => (chatView().conversation?.items ?? []).filter((i): i is Extract<ChatItem, { kind: "proposal" }> => i.kind === "proposal");
const changeCards = () => (chatView().conversation?.items ?? []).filter((i): i is Extract<ChatItem, { kind: "change" }> => i.kind === "change");
const card = { title: "T1510 札", description: "札の説明", assignee: "human" };
const linesOf = (c: { lines: { field: string; fromText: string; toText: string }[] } | undefined) => (c?.lines ?? []).map((l) => [l.field, l.fromText, l.toText]);

// ---- 時刻を読む ----

test("時刻を読む: 「10:00-11:00」と始まりだけの「10:00」。全角・「〜」・空白・「時」の揺れも読む", () => {
  assert.deepEqual(parseSlot("10:00-11:00"), { start: 600, end: 660 });
  assert.deepEqual(parseSlot("9:05"), { start: 545, end: null });
  assert.deepEqual(parseSlot("１０：００〜１１：３０"), { start: 600, end: 690 });
  assert.deepEqual(parseSlot("10:00 ~ 11:00"), { start: 600, end: 660 });
  assert.deepEqual(parseSlot("10時-11時"), { start: 600, end: 660 });
  assert.deepEqual(parseSlot("14時"), { start: 840, end: null });
  assert.deepEqual(parseSlot("23:00-24:00"), { start: 1380, end: 1440 });
  assert.deepEqual(parseSlot("0:00-0:05"), { start: 0, end: 5 });
});

test("時刻を読む: 読めない形・ありえない時刻・終わりが始まり以前は、受付が直せる訳を付けて断る", () => {
  for (const bad of ["abc", "10", "10:0", "25:00", "24:00", "10:60", "10:00-24:01", "10:00-24:30", "10:00-11:60", "10:00-", "-11:00", "10:00-11:00-12:00"]) {
    assert.throws(() => parseSlot(bad), /「10:00-11:00」か、始まりだけの「10:00」/, bad);
  }
  assert.throws(() => parseSlot("11:00-10:00"), /終わりが始まりより前/);
  assert.throws(() => parseSlot("10:00-10:00"), /終わりが始まりより前/);
});

test("時間枠を決める: 終わりがあれば見積もりは枠の長さ。始まりだけなら、見積もりで終わりを決める(24:00で頭打ち)。無ければ始まりだけ", () => {
  assert.deepEqual(slotBlock("2026-12-19", { start: 600, end: 660 }, null), { start: "2026-12-19T10:00:00", end: "2026-12-19T11:00:00", estimate: 60 });
  assert.deepEqual(slotBlock("2026-12-19", { start: 600, end: 660 }, 30), { start: "2026-12-19T10:00:00", end: "2026-12-19T11:00:00", estimate: 60 });
  assert.deepEqual(slotBlock("2026-12-19", { start: 600, end: null }, 45), { start: "2026-12-19T10:00:00", end: "2026-12-19T10:45:00", estimate: 45 });
  assert.deepEqual(slotBlock("2026-12-19", { start: 1410, end: null }, 60), { start: "2026-12-19T23:30:00", end: "2026-12-19T24:00:00", estimate: 30 });
  assert.deepEqual(slotBlock("2026-12-19", { start: 600, end: null }, null), { start: "2026-12-19T10:00:00", end: null, estimate: null });
  assert.deepEqual(slotBlock("2026-12-19", { start: 600, end: null }, 0), { start: "2026-12-19T10:00:00", end: null, estimate: 0 });
  assert.equal(stretchBlock("2026-12-19T10:00:00", 30), "2026-12-19T10:30:00");
  assert.equal(stretchBlock("2026-12-19T23:00:00", 90), "2026-12-19T24:00:00");
  assert.equal(blockText("2026-12-09T09:05:00", "2026-12-09T10:00:00"), "12/9 09:05〜10:00");
  assert.equal(blockText("2026-12-19T10:00:00", null), "12/19 10:00〜");
  assert.doesNotThrow(() => assertEstimateFits({ start: 600, end: 660 }, 60));
  assert.doesNotThrow(() => assertEstimateFits({ start: 600, end: 660 }, undefined));
  assert.doesNotThrow(() => assertEstimateFits({ start: 600, end: null }, 30));
  assert.throws(() => assertEstimateFits({ start: 600, end: 660 }, 30), /時刻の長さ\(60分\)と見積もり\(30分\)が違います/);
});

// ---- タスクの札 ----

test("タスクの札の時刻: 札に「12/19 10:00〜11:00」と見積もり60分を出し、押すと時間枠つきのタスクになる(人間の操作)。get_day に時刻つきで出る", async () => {
  reset();
  const s = script([
    reply([use("tu_a", "propose_task", { title: "T1510A ピアノ", description: "子どものピアノの付き添い", assignee: "human", scheduled_date: "2026-12-19", time: "10:00-11:00" })], "tool_use"),
    reply([text("札を出しました。押すとタスクになります。")]),
  ]);
  setChatModelForTest(s.call);
  await runChatTurn("12/19 10:00-11:00 ピアノ", () => {});
  assert.equal(toolResult(s.sent), "札を出しました(担当: あなた・時刻 12/19 10:00〜11:00・見積もり 60分)。人間が押すとタスクになります。まだタスクではありません。");
  const [c] = proposalCards();
  assert.equal(c.timeStart, "2026-12-19T10:00:00");
  assert.equal(c.timeEnd, "2026-12-19T11:00:00");
  assert.equal(c.estimateMin, 60);
  assert.equal(c.scheduledDate, "2026-12-19");
  const t = taskFromProposal(c.id);
  assert.equal(t.timeBlockStart, "2026-12-19T10:00:00");
  assert.equal(t.timeBlockEnd, "2026-12-19T11:00:00");
  assert.equal(t.scheduledDate, "2026-12-19");
  assert.equal(t.estimateMin, 60);
  assert.equal(t.createdBy, "human");
  assert.match(getDay({ date: "2026-12-19" }), new RegExp(`10:00〜11:00 #${t.seq} T1510A ピアノ`));
  const again = proposalCards()[0];
  assert.equal(again.task?.seq, t.seq);
  assert.equal(again.timeStart, "2026-12-19T10:00:00", "押した後も、札に時刻を出す");
});

test("タスクの札の時刻: 始まりだけなら、見積もりで終わりを決める。見積もりも無ければ始まりだけ置く。時刻の無い札は時間枠を付けない", async () => {
  reset();
  const withEst = await runChatTool("propose_task", { ...card, title: "T1510B 散髪", scheduled_date: "2026-12-20", time: "14:30", estimate_min: 45 });
  assert.equal(withEst.isError, false, withEst.content);
  assert.match(withEst.content, /時刻 12\/20 14:30〜15:15・見積もり 45分/);
  assert.deepEqual(withEst.proposal?.block, { start: "2026-12-20T14:30:00", end: "2026-12-20T15:15:00" });
  assert.equal(withEst.proposal?.estimate_min, 45);
  const bare = await runChatTool("propose_task", { ...card, title: "T1510C 電話", scheduled_date: "2026-12-20", time: "9:00" });
  assert.equal(bare.isError, false, bare.content);
  assert.match(bare.content, /時刻 12\/20 09:00〜\)/);
  assert.deepEqual(bare.proposal?.block, { start: "2026-12-20T09:00:00", end: null });
  assert.equal(bare.proposal?.estimate_min, undefined);
  const none = await runChatTool("propose_task", { ...card, title: "T1510D 時刻なし", scheduled_date: "2026-12-20" });
  assert.equal(none.proposal?.block, undefined);
  assert.ok(!none.content.includes("時刻"), none.content);

  // 押すと、始まりだけの時間枠のタスクになる
  const s = script([reply([use("tu_b", "propose_task", { ...card, title: "T1510C2 電話", scheduled_date: "2026-12-20", time: "9:00" })], "tool_use"), reply([text("札を出しました。")])]);
  setChatModelForTest(s.call);
  await runChatTurn("12/20 9時に電話", () => {});
  const [c] = proposalCards();
  assert.equal(c.timeStart, "2026-12-20T09:00:00");
  assert.equal(c.timeEnd, null);
  assert.equal(c.estimateMin, null);
  const t = taskFromProposal(c.id);
  assert.equal(t.timeBlockStart, "2026-12-20T09:00:00");
  assert.equal(t.timeBlockEnd, null);
  assert.equal(t.estimateMin, null);
});

test("タスクの札の時刻の断り: やる日の無い時刻・読めない時刻・時刻の長さと違う見積もり。長さと同じ見積もりは通す", async () => {
  const noDay = await runChatTool("propose_task", { ...card, title: "T1510E 日なし", time: "10:00-11:00" });
  assert.equal(noDay.isError, true);
  assert.equal(noDay.content, "札を出せませんでした。時刻には、やる日(scheduled_date)も入れてください。");
  const bad = await runChatTool("propose_task", { ...card, title: "T1510E 読めない", scheduled_date: "2026-12-19", time: "朝" });
  assert.equal(bad.isError, true);
  assert.match(bad.content, /^札を出せませんでした。時刻「朝」を読めません。/);
  const late = await runChatTool("propose_task", { ...card, title: "T1510E 逆", scheduled_date: "2026-12-19", time: "11:00-10:00" });
  assert.match(late.content, /^札を出せませんでした。時刻「11:00-10:00」は、終わりが始まりより前です/);
  const diff = await runChatTool("propose_task", { ...card, title: "T1510E 合わない", scheduled_date: "2026-12-19", time: "10:00-11:00", estimate_min: 30 });
  assert.equal(diff.isError, true);
  assert.match(diff.content, /時刻の長さ\(60分\)と見積もり\(30分\)が違います/);
  const same = await runChatTool("propose_task", { ...card, title: "T1510E 合う", scheduled_date: "2026-12-19", time: "10:00-11:00", estimate_min: 60 });
  assert.equal(same.isError, false, same.content);
  const long = await runChatTool("propose_task", { ...card, title: "T1510E 長い", scheduled_date: "2026-12-19", time: "9:00-18:00" });
  assert.equal(long.isError, false, long.content);
  assert.equal(long.proposal?.estimate_min, 540, "見積もりの上限(480分)より長い時刻も置ける。見積もりは時刻の長さ");
  const tooLong = await runChatTool("propose_task", { ...card, title: "T1510E 長すぎ", scheduled_date: "2026-12-19", time: "10:00-11:00-12:00-13:00-14:00" });
  assert.equal(tooLong.isError, true, "21字より長い時刻は、形で断る");
});

// ---- 直す札 ----

test("直す札の時刻: 「時刻: なし → 12/19 14:00〜15:30」と見積もりを出し、押すと時間枠と見積もりが付く(人間の操作)", async () => {
  reset();
  const t = mine("T1510F 歯医者", { scheduledDate: "2026-12-19" });
  const s = script([reply([use("tu_c", "propose_change", { seq: t.seq, time: "14:00-15:30" })], "tool_use"), reply([text("直す札を出しました。")])]);
  setChatModelForTest(s.call);
  await runChatTurn("歯医者は14時から15時半", () => {});
  assert.equal(toolResult(s.sent), `#${t.seq} を直す札を出しました(時刻: なし → 12/19 14:00〜15:30、見積もり: なし → 90分)。人間が押すと直ります。まだ直していません。`);
  const [c] = changeCards();
  assert.deepEqual(linesOf(c), [
    ["time_block", "なし", "12/19 14:00〜15:30"],
    ["estimate_min", "なし", "90分"],
  ]);
  assert.equal(getTask(t.id)!.timeBlockStart, null, "札を出しただけでは付かない");
  const fixed = applyChange(c.id);
  assert.equal(fixed.timeBlockStart, "2026-12-19T14:00:00");
  assert.equal(fixed.timeBlockEnd, "2026-12-19T15:30:00");
  assert.equal(fixed.estimateMin, 90);
  assert.equal(fixed.scheduledDate, "2026-12-19");
  assert.equal(fixed.updatedBy, "human");
  assert.match(getDay({ date: "2026-12-19" }), new RegExp(`14:00〜15:30 #${t.seq} T1510F 歯医者`));
});

test("直す札の時刻: やる日は札の予定日・今の予定日・今の時間枠の日の順。どれも無ければ断る", async () => {
  const none = mine("T1510G 日なし");
  const noDay = await runChatTool("propose_change", { seq: none.seq, time: "10:00-11:00" });
  assert.equal(noDay.isError, true);
  assert.equal(noDay.content, `#${none.seq} には予定日がありません。時刻と一緒に、やる日(scheduled_date)も入れてください`);
  const withDay = await runChatTool("propose_change", { seq: none.seq, time: "10:00-11:00", scheduled_date: "2026-12-21" });
  assert.deepEqual(linesOf(withDay.change), [
    ["scheduled_date", "なし", "12/21"],
    ["time_block", "なし", "12/21 10:00〜11:00"],
    ["estimate_min", "なし", "60分"],
  ]);
  const moved = applyChange(await saveChange(withDay));
  assert.equal(moved.scheduledDate, "2026-12-21");
  assert.equal(moved.timeBlockStart, "2026-12-21T10:00:00");

  // 予定日が無く、時間枠だけがある物は、その日に置き直す
  const blockOnly = mine("T1510G 枠だけ", { timeBlockStart: "2026-12-22T08:00:00", timeBlockEnd: "2026-12-22T08:30:00" });
  getDb().run(sql`UPDATE tasks SET scheduled_date = NULL WHERE id = ${blockOnly.id}`);
  const re = await runChatTool("propose_change", { seq: blockOnly.seq, time: "9:00-9:30" });
  assert.equal(re.isError, false, re.content);
  assert.deepEqual(linesOf(re.change), [
    ["time_block", "12/22 08:00〜08:30", "12/22 09:00〜09:30"],
    ["estimate_min", "なし", "30分"],
  ]);

  // 札の予定日は、今の予定日より先に見る
  const dated = mine("T1510G 予定日あり", { scheduledDate: "2026-12-23" });
  const other = await runChatTool("propose_change", { seq: dated.seq, time: "10:00", scheduled_date: "2026-12-24" });
  assert.deepEqual(linesOf(other.change), [
    ["scheduled_date", "12/23", "12/24"],
    ["time_block", "なし", "12/24 10:00〜"],
  ]);
});

/** 道具の結果の直す札を、受付の返事と同じ形で残す(押すのを試すため) */
async function saveChange(o: Awaited<ReturnType<typeof runChatTool>>): Promise<number> {
  reset();
  const s = script([reply([use("tu_s", "propose_change", { seq: o.change!.seq, ...rawOf(o) })], "tool_use"), reply([text("出しました。")])]);
  setChatModelForTest(s.call);
  await runChatTurn("直して", () => {});
  return changeCards().at(-1)!.id;
}
/** 直す札の行から、道具の入力を作り直す(時刻・予定日だけ) */
function rawOf(o: Awaited<ReturnType<typeof runChatTool>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const l of o.change!.lines) {
    if (l.field === "scheduled_date") out.scheduled_date = l.to;
    if (l.field === "time_block") {
      const [s, e] = l.to.split("~");
      out.time = `${s.slice(11, 16)}${e ? `-${e.slice(11, 16)}` : ""}`;
    }
  }
  return out;
}

test("直す札の時刻: 始まりだけなら、今の見積もりで終わりを決める(見積もりの行は出さない)。札の見積もりがあればそれで決める。見積もりが無ければ今の枠の長さ", async () => {
  const t = mine("T1510H 会議", { scheduledDate: "2026-12-19", estimateMin: 30 });
  const r = await runChatTool("propose_change", { seq: t.seq, time: "13:00" });
  assert.deepEqual(linesOf(r.change), [["time_block", "なし", "12/19 13:00〜13:30"]]);
  const r2 = await runChatTool("propose_change", { seq: t.seq, time: "13:00", estimate_min: 45 });
  assert.deepEqual(linesOf(r2.change), [
    ["time_block", "なし", "12/19 13:00〜13:45"],
    ["estimate_min", "30分", "45分"],
  ]);
  const bare = mine("T1510H 見積もりなし", { scheduledDate: "2026-12-19" });
  const r3 = await runChatTool("propose_change", { seq: bare.seq, time: "13:00" });
  assert.deepEqual(linesOf(r3.change), [["time_block", "なし", "12/19 13:00〜"]]);
  const fixed = applyChange(await saveChange(r3));
  assert.equal(fixed.timeBlockStart, "2026-12-19T13:00:00");
  assert.equal(fixed.timeBlockEnd, null);
  assert.equal(fixed.estimateMin, null);
  // 見積もりが無く、時間枠がある物は、今の枠の長さのまま動かす
  const blockOnly = mine("T1510H 枠だけ", { timeBlockStart: "2026-12-19T08:00:00", timeBlockEnd: "2026-12-19T08:45:00" });
  const r4 = await runChatTool("propose_change", { seq: blockOnly.seq, time: "10:00" });
  assert.deepEqual(linesOf(r4.change), [
    ["time_block", "12/19 08:00〜08:45", "12/19 10:00〜10:45"],
    ["estimate_min", "なし", "45分"],
  ]);
});

test("直す札の時刻: none で外す(押すと始まりも終わりも消え、見積もりは残る)。時間枠の無い物に none は変わる所が無い", async () => {
  const t = mine("T1510I 外す", { timeBlockStart: "2026-12-19T10:00:00", timeBlockEnd: "2026-12-19T11:00:00", estimateMin: 60 });
  const r = await runChatTool("propose_change", { seq: t.seq, time: "none" });
  assert.equal(r.isError, false, r.content);
  assert.deepEqual(linesOf(r.change), [["time_block", "12/19 10:00〜11:00", "なし"]]);
  const r2 = await runChatTool("propose_change", { seq: t.seq, time: "NONE" });
  assert.deepEqual(linesOf(r2.change), [["time_block", "12/19 10:00〜11:00", "なし"]], "大文字でも外す");
  reset();
  const s = script([reply([use("tu_n", "propose_change", { seq: t.seq, time: "none" })], "tool_use"), reply([text("出しました。")])]);
  setChatModelForTest(s.call);
  await runChatTurn("時刻はやめた", () => {});
  const cleared = applyChange(changeCards()[0].id);
  assert.equal(cleared.timeBlockStart, null);
  assert.equal(cleared.timeBlockEnd, null);
  assert.equal(cleared.estimateMin, 60);
  assert.equal(cleared.scheduledDate, "2026-12-19", "予定日は残す");
  const again = await runChatTool("propose_change", { seq: t.seq, time: "none" });
  assert.equal(again.isError, true);
  assert.match(again.content, /変わる所がありません/);
});

test("直す札の時刻: 今と同じ時刻は行にしない。時刻の長さと違う見積もりは断る", async () => {
  const t = mine("T1510J 同じ", { timeBlockStart: "2026-12-19T10:00:00", timeBlockEnd: "2026-12-19T11:00:00", estimateMin: 60 });
  const same = await runChatTool("propose_change", { seq: t.seq, time: "10:00-11:00" });
  assert.equal(same.isError, true);
  assert.match(same.content, /変わる所がありません/);
  const diff = await runChatTool("propose_change", { seq: t.seq, time: "10:00-11:00", estimate_min: 30 });
  assert.equal(diff.isError, true);
  assert.match(diff.content, /時刻の長さ\(60分\)と見積もり\(30分\)が違います/);
  const bad = await runChatTool("propose_change", { seq: t.seq, time: "10:00-25:00" });
  assert.equal(bad.isError, true);
  assert.match(bad.content, /時刻「10:00-25:00」を読めません/);
});

test("直す札の見積もりだけ: 時間枠のある物は、終わりが動く事を「時刻」の行でも出す。押した後は、アプリが自分で揃えた時と同じ", async () => {
  const t = mine("T1510K 見積もりだけ", { timeBlockStart: "2026-12-19T10:00:00", timeBlockEnd: "2026-12-19T11:00:00", estimateMin: 60 });
  const twin = mine("T1510K 双子", { timeBlockStart: "2026-12-19T10:00:00", timeBlockEnd: "2026-12-19T11:00:00", estimateMin: 60 });
  const r = await runChatTool("propose_change", { seq: t.seq, estimate_min: 30 });
  assert.equal(r.isError, false, r.content);
  assert.deepEqual(linesOf(r.change), [
    ["time_block", "12/19 10:00〜11:00", "12/19 10:00〜10:30"],
    ["estimate_min", "60分", "30分"],
  ]);
  reset();
  const s = script([reply([use("tu_k", "propose_change", { seq: t.seq, estimate_min: 30 })], "tool_use"), reply([text("出しました。")])]);
  setChatModelForTest(s.call);
  await runChatTurn("30分で済む", () => {});
  const fixed = applyChange(changeCards()[0].id);
  const app = updateTask(twin.id, { estimateMin: 30 }, "human")!;
  assert.equal(fixed.timeBlockEnd, "2026-12-19T10:30:00");
  assert.deepEqual([fixed.timeBlockStart, fixed.timeBlockEnd, fixed.estimateMin], [app.timeBlockStart, app.timeBlockEnd, app.estimateMin]);

  // 予定日も動かす時は、その日へ移した枠で数える
  const u = mine("T1510K 日も", { scheduledDate: "2026-12-19", timeBlockStart: "2026-12-19T10:00:00", timeBlockEnd: "2026-12-19T11:00:00", estimateMin: 60 });
  const r2 = await runChatTool("propose_change", { seq: u.seq, estimate_min: 90, scheduled_date: "2026-12-20" });
  assert.deepEqual(linesOf(r2.change), [
    ["scheduled_date", "12/19", "12/20"],
    ["time_block", "12/19 10:00〜11:00", "12/20 10:00〜11:30"],
    ["estimate_min", "60分", "90分"],
  ]);
  // 終わりが同じになる見積もりは、時刻の行を出さない(始まりだけの枠に見積もりを付ける時は、終わりが付く)
  const v = mine("T1510K 始まりだけ", { timeBlockStart: "2026-12-19T10:00:00" });
  const r3 = await runChatTool("propose_change", { seq: v.seq, estimate_min: 20 });
  assert.deepEqual(linesOf(r3.change), [
    ["time_block", "12/19 10:00〜", "12/19 10:00〜10:20"],
    ["estimate_min", "なし", "20分"],
  ]);
  // 時間枠の無い物は、見積もりの行だけ
  const w = mine("T1510K 枠なし");
  const r4 = await runChatTool("propose_change", { seq: w.seq, estimate_min: 20 });
  assert.deepEqual(linesOf(r4.change), [["estimate_min", "なし", "20分"]]);
});

// ---- 道具の形と決まり文 ----

test("道具の形: propose_task と propose_change に、省ける time の欄が1つずつ(文字)。strict の道具の省ける欄は23(上限24)", () => {
  type Schema = { type?: unknown; properties?: Record<string, Schema>; required?: string[]; items?: Schema; description?: string };
  for (const name of ["propose_task", "propose_change"]) {
    const tool = CHAT_TOOLS.find((t) => t.name === name) as { strict?: boolean; input_schema: Schema } | undefined;
    assert.ok(tool?.strict, name);
    const time = tool!.input_schema.properties?.time;
    assert.equal(time?.type, "string", name);
    assert.ok(!(tool!.input_schema.required ?? []).includes("time"), name);
    assert.match(time?.description ?? "", /「10:00-11:00」か、始まりだけの「10:00」/, name);
    assert.match(time?.description ?? "", /終わりまで書くと、見積もりは時刻の長さになる/, name);
  }
  const change = CHAT_TOOLS.find((t) => t.name === "propose_change") as unknown as { input_schema: Schema; description: string };
  assert.match(change.input_schema.properties!.time.description!, /時刻を外す時は none/);
  assert.match(change.description, /見積もり・時刻を変え/);
  const task = CHAT_TOOLS.find((t) => t.name === "propose_task") as unknown as { input_schema: Schema };
  assert.match(task.input_schema.properties!.time.description!, /scheduled_date も入れる/);
  const optional = (s: Schema): number =>
    Object.entries(s.properties ?? {}).reduce((n, [k, p]) => n + ((s.required ?? []).includes(k) ? 0 : 1) + optional(p), 0) + (s.items ? optional(s.items) : 0);
  const strict = CHAT_TOOLS.filter((t) => (t as { strict?: boolean }).strict === true);
  assert.equal(strict.reduce((n, t) => n + optional(t.input_schema as unknown as Schema), 0), 23);
});

test("決まり文: 時刻は time に1つ。新しいタスクはやる日も入れる。終わりまで書けば見積もりは長さ。none で外す", () => {
  assert.ok(CHAT_SYSTEM.includes("# 時刻(time)"));
  assert.ok(CHAT_SYSTEM.includes("propose_task の time。やる日(scheduled_date)も必ず入れる"));
  assert.ok(CHAT_SYSTEM.includes("propose_change の time"));
  assert.ok(CHAT_SYSTEM.includes("終わりまで書くと、見積もりは時刻の長さになる"));
  assert.ok(CHAT_SYSTEM.includes("始まりだけの時は、見積もりがあれば、終わりは始まり + 見積もりになる"));
  assert.ok(CHAT_SYSTEM.includes("propose_change の time に none と書く"));
});

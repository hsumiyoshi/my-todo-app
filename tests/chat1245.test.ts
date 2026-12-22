/**
 * #1245: 受付のチャットで、タスクに見積もり(分)を付ける。
 * 1か月の下書き(#1228)は、見積もりの無い物を60分で置く。人間の Todo の多くには見積もりが無かった(68件中54件)。
 * 人間は「受付が札で出し、押した物だけに付く」を選んだ。押すまで、タスクは変わらない。
 * Claude API は偽のモデル(setChatModelForTest)で受ける。本物には送らない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { createTask, deleteTask, getTask, updateTask, type Task } from "../lib/tasks";
import { applyChange, applyEstimates, chatView, dismissProposal, saveSkillFromProposal, taskFromProposal, type ChatItem } from "../lib/chat/store";
import { CHAT_TOOLS, runChatTool, type ToolOutcome } from "../lib/chat/tools";
import { CHAT_SYSTEM } from "../lib/chat/prompt";
import { runChatTurn, setChatModelForTest, type ChatEvent, type ModelCall, type ModelReply } from "../lib/chat/turn";
import { POST as proposalPost } from "../app/api/chat/proposals/[id]/route";

const USAGE = { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 };
const reply = (content: unknown[], stop: string = "end_turn"): ModelReply => ({ content, stop_reason: stop, model: "claude-opus-5-6", usage: USAGE });
const text = (t: string) => ({ type: "text", text: t, citations: null });
const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });

type Sent = { messages: { role: string; content: { type: string; text?: string; content?: string }[] }[] };
/** 決めた返事を順に返す偽のモデル(tests/chat1156.test.ts と同じ形)。送られた形を残す */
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

async function turn(t: string): Promise<ChatEvent[]> {
  const events: ChatEvent[] = [];
  await runChatTurn(t, (e) => events.push(e));
  return events;
}

/** 最後に送った人間の発言の【アプリ】の文 */
const appLine = (sent: Sent[]) => {
  const last = sent.at(-1)!.messages.filter((m) => m.role === "user" && m.content[0]?.type === "text").at(-1)!;
  return last.content[0].text ?? "";
};
/** 道具の結果(最後に送った発言の頭) */
const toolResult = (sent: Sent[], at = 1) => String(sent[at].messages.at(-1)!.content[0].content ?? "");

function reset() {
  const db = getDb();
  for (const t of ["chat_messages", "chat_proposals", "chat_conversations", "chat_usage"]) db.run(sql.raw(`DELETE FROM ${t}`));
  setChatModelForTest(null);
}

/** AI が作った、人間の分のタスク(押した後に updatedBy が human へ変わるのを見るため) */
const BY_AI = "ai:claude-code:e1245";
const mine = (title: string, extra: Partial<Parameters<typeof createTask>[0]> = {}): Task =>
  createTask({ title, status: "todo", assigneeType: "human", ...extra }, BY_AI);

const estimateCards = () => (chatView().conversation?.items ?? []).filter((i): i is Extract<ChatItem, { kind: "estimates" }> => i.kind === "estimates");
const proposalCards = () => (chatView().conversation?.items ?? []).filter((i): i is Extract<ChatItem, { kind: "proposal" }> => i.kind === "proposal");
const changeCards = () => (chatView().conversation?.items ?? []).filter((i): i is Extract<ChatItem, { kind: "change" }> => i.kind === "change");
const search = async (input: unknown) => (await runChatTool("search_tasks", input)).content;

// ---- 読む道具 ----

test("search_tasks・get_task の行: 見積もりのある物は「見積もり N分」と書く。無い物と0分には書かない", async () => {
  const a = mine("E1245L 長さあり", { estimateMin: 45 });
  const b = mine("E1245L 長さなし");
  const z = mine("E1245L 長さゼロ", { estimateMin: 0 });
  const lines = (await search({ query: "E1245L" })).split("\n");
  const of = (t: Task) => lines.find((l) => l.startsWith(`#${t.seq} `)) ?? "";
  assert.match(of(a), / \/ 見積もり 45分$/);
  assert.ok(!of(b).includes("見積もり"), of(b));
  assert.ok(!of(z).includes("見積もり"), of(z));
  const one = (await runChatTool("get_task", { seq: a.seq })).content;
  assert.ok(one.split("\n")[0].includes("見積もり 45分"), one);
});

test("scope=no_estimate: 人間本人が担当の Todo と作業中で、見積もりの無い物だけ。件数を頭に書く", async () => {
  const todo = mine("E1245S Todo 見積もりなし");
  const doing = mine("E1245S 作業中 見積もりなし", { status: "doing" });
  const zero = mine("E1245S 見積もり0分", { estimateMin: 0 });
  const has = mine("E1245S 見積もりあり", { estimateMin: 30 });
  const ai = createTask({ title: "E1245S AI の分", status: "todo", assigneeType: "ai", assigneeId: "claude-code:app-dev" }, "human");
  const done = mine("E1245S 終わった物");
  updateTask(done.id, { status: "done" }, "human");
  const inbox = mine("E1245S 未整理", { status: "inbox" });
  const backlog = mine("E1245S いつか", { status: "backlog" });
  const out = await search({ scope: "no_estimate", query: "E1245S" });
  const lines = out.split("\n");
  assert.equal(lines[0], "見積もりの無い物(人間本人が担当の Todo と作業中。3件)");
  const seqs = lines.slice(1).map((l) => Number(/^#(\d+) /.exec(l)?.[1]));
  assert.deepEqual([...seqs].sort((x, y) => x - y), [todo.seq, doing.seq, zero.seq].sort((x, y) => x! - y!));
  for (const t of [has, ai, done, inbox, backlog]) assert.ok(!out.includes(`#${t.seq} `), `${t.title} は入れない`);
  assert.equal(await search({ scope: "no_estimate", query: "E1245S 無い言葉" }), "見積もりの無い物に、合う物は見つかりませんでした。");
});

test("scope=no_estimate: 20件より多ければ20件だけ返し、残りの数と、押した後に読み直す事を書く", async () => {
  for (let i = 1; i <= 22; i++) mine(`E1245M ${i}`);
  const out = await search({ scope: "no_estimate", query: "E1245M" });
  const lines = out.split("\n");
  assert.equal(lines[0], "見積もりの無い物(人間本人が担当の Todo と作業中。22件)");
  assert.equal(lines.filter((l) => l.startsWith("#")).length, 20);
  assert.equal(lines.at(-1), "(ほかに 2件。札を押して付けた後に読み直すと、続きが出ます)");
});

// ---- タスクの札・直す札の estimate_min ----

test("estimate_min の形: 5〜480 の5刻みの整数だけ。タスクの札と直す札の両方で確かめる", async () => {
  const t = mine("E1245V 形を確かめる");
  const card = { title: "E1245V 新しい用事", description: "形を確かめる札", assignee: "human" };
  for (const bad of [0, 3, 7, 33, 485, 490, 30.5, -5, "30"]) {
    const p = await runChatTool("propose_task", { ...card, estimate_min: bad });
    assert.equal(p.isError, true, `propose_task ${bad}`);
    assert.match(p.content, /入力が決まりと違います: estimate_min/);
    const c = await runChatTool("propose_change", { seq: t.seq, estimate_min: bad });
    assert.equal(c.isError, true, `propose_change ${bad}`);
    assert.match(c.content, /入力が決まりと違います: estimate_min/);
  }
  for (const ok of [5, 30, 480]) {
    const p = await runChatTool("propose_task", { ...card, estimate_min: ok });
    assert.equal(p.isError, false, `propose_task ${ok}: ${p.content}`);
    assert.equal(p.proposal?.estimate_min, ok);
    assert.ok(p.content.includes(`見積もり ${ok}分`), p.content);
    const c = await runChatTool("propose_change", { seq: t.seq, estimate_min: ok });
    assert.equal(c.isError, false, `propose_change ${ok}: ${c.content}`);
  }
  const plain = await runChatTool("propose_task", card);
  assert.equal(plain.isError, false);
  assert.ok(!plain.content.includes("見積もり"), "見積もりを渡さない札には書かない");
});

test("タスクの札の見積もり: 札に出し、押すと見積もりの付いたタスクになる(人間の操作)。無い札は付けない", async () => {
  reset();
  const s = script([
    reply(
      [
        use("tu_a", "propose_task", { title: "E1245T 請求書を書く", description: "今月分の請求書を作って送る", assignee: "human", estimate_min: 45 }),
        use("tu_b", "propose_task", { title: "E1245T 本を返す", description: "図書館へ本を返しに行く", assignee: "human" }),
      ],
      "tool_use"
    ),
    reply([text("札を出しました。押すとタスクになります。")]),
  ]);
  setChatModelForTest(s.call);
  await turn("請求書は45分くらいで書ける。あと本を返す");
  assert.match(toolResult(s.sent), /担当: あなた・見積もり 45分/);
  const [withEst, without] = proposalCards();
  assert.equal(withEst.estimateMin, 45);
  assert.equal(without.estimateMin, null);
  const t = taskFromProposal(withEst.id);
  assert.equal(t.estimateMin, 45);
  assert.equal(t.createdBy, "human");
  assert.equal(taskFromProposal(without.id).estimateMin, null);
});

test("直す札の見積もり: 「見積もり: なし → 30分」を出し、押すと付く(人間の操作)。同じ値なら札にしない", async () => {
  reset();
  const t = mine("E1245C 資料を読む");
  const s = script([reply([use("tu_c", "propose_change", { seq: t.seq, estimate_min: 30 })], "tool_use"), reply([text("直す札を出しました。")])]);
  setChatModelForTest(s.call);
  await turn("資料を読むのは30分");
  assert.equal(toolResult(s.sent), `#${t.seq} を直す札を出しました(見積もり: なし → 30分)。人間が押すと直ります。まだ直していません。`);
  const [card] = changeCards();
  assert.deepEqual(
    card.lines.map((l) => [l.field, l.label, l.fromText, l.toText]),
    [["estimate_min", "見積もり", "なし", "30分"]]
  );
  assert.equal(getTask(t.id)!.estimateMin, null, "札を出しただけでは付かない");
  const fixed = applyChange(card.id);
  assert.equal(fixed.estimateMin, 30);
  assert.equal(fixed.updatedBy, "human");
  const again = await runChatTool("propose_change", { seq: t.seq, estimate_min: 30 });
  assert.equal(again.isError, true);
  assert.match(again.content, /変わる所がありません/);
  const more = await runChatTool("propose_change", { seq: t.seq, estimate_min: 60 });
  assert.equal(more.change?.lines[0].fromText, "30分", "今の見積もりを「前」に出す");
  assert.equal(more.change?.lines[0].toText, "60分");
});

// ---- 見積もりの札 ----

test("propose_estimates の断り: 空・21件・同じ番号・無い番号・もう見積もりのある物・分の形・欄の無い形", async () => {
  const a = mine("E1245E 一つ目");
  const b = mine("E1245E 二つ目");
  const has = mine("E1245E 見積もりあり", { estimateMin: 20 });
  const run = (input: unknown) => runChatTool("propose_estimates", input);
  const empty = await run({ items: [] });
  assert.equal(empty.isError, true);
  assert.match(empty.content, /^見積もりの札を出せませんでした。入力が決まりと違います: items。items は1〜20件、minutes は5〜480の5刻みです。$/);
  const many = Array.from({ length: 21 }, (_, i) => mine(`E1245E 多い ${i}`)).map((t) => ({ seq: t.seq!, minutes: 30 }));
  assert.equal((await run({ items: many })).isError, true, "21件は断る");
  assert.equal((await run({ items: many.slice(0, 20) })).isError, false, "20件は出せる");
  const twice = await run({ items: [{ seq: a.seq, minutes: 30 }, { seq: b.seq, minutes: 15 }, { seq: a.seq, minutes: 45 }] });
  assert.equal(twice.isError, true);
  assert.equal(twice.content, `見積もりの札を出せませんでした。同じ番号が2回あります: #${a.seq}。1つの番号に1行にしてください。`);
  const unknown = await run({ items: [{ seq: a.seq, minutes: 30 }, { seq: 999999, minutes: 30 }] });
  assert.equal(unknown.isError, true);
  assert.equal(unknown.content, "見積もりの札を出せませんでした。見つからない番号があります: #999999。search_tasks で番号を確かめてください。");
  const already = await run({ items: [{ seq: a.seq, minutes: 30 }, { seq: has.seq, minutes: 30 }] });
  assert.equal(already.isError, true);
  assert.match(already.content, new RegExp(`もう見積もりのあるタスクがあります: #${has.seq}\\(20分\\)。.*propose_change の estimate_min`));
  for (const minutes of [0, 3, 7, 485, 12.5]) {
    const r = await run({ items: [{ seq: a.seq, minutes }] });
    assert.equal(r.isError, true, `minutes ${minutes}`);
    assert.match(r.content, /入力が決まりと違います: items\.0\.minutes/);
  }
  assert.equal((await run({ items: [{ seq: a.seq }] })).isError, true, "minutes の無い行");
  assert.equal((await run({})).isError, true, "items が無い");
  assert.equal((await run({ items: [{ seq: 0, minutes: 30 }] })).isError, true, "番号は1から");
  const ok = await run({ items: [{ seq: b.seq, minutes: 15 }, { seq: a.seq, minutes: 480 }] });
  assert.equal(ok.isError, false);
  assert.equal(ok.content, "見積もりの札を出しました(2件)。人間が行を選んで押した物だけに付きます。まだ付けていません。");
  assert.deepEqual(
    ok.estimates?.map((i) => [i.taskId, i.seq, i.title, i.minutes]),
    [
      [b.id, b.seq, b.title, 15],
      [a.id, a.seq, a.title, 480],
    ],
    "出した順に、タスクと題名を添えて残す"
  );
});

test("見積もりの札: 札に全部の行を出す。押すまでタスクは変わらない。押すと選んだ行だけに付け、受付に伝える", async () => {
  reset();
  const a = mine("E1245P 一つ目");
  const b = mine("E1245P 二つ目");
  const c = mine("E1245P 三つ目");
  const items = [
    { seq: a.seq, minutes: 30 },
    { seq: b.seq, minutes: 60 },
    { seq: c.seq, minutes: 15 },
  ];
  const s = script([reply([text("札を出します。"), use("tu_e", "propose_estimates", { items })], "tool_use"), reply([text("札を出しました。選んで押すと付きます。")]), reply([text("はい。")])]);
  setChatModelForTest(s.call);
  const events = await turn("見積もりを付けて");
  assert.ok(events.some((e) => e.type === "proposal"));
  assert.match(toolResult(s.sent), /見積もりの札を出しました\(3件\)/);
  const [card] = estimateCards();
  assert.deepEqual(
    card.rows.map((r) => [r.seq, r.title, r.minutes, r.task?.id, r.result]),
    [
      [a.seq, a.title, 30, a.id, null],
      [b.seq, b.title, 60, b.id, null],
      [c.seq, c.title, 15, c.id, null],
    ]
  );
  assert.equal(card.applied, false);
  for (const t of [a, b, c]) assert.equal(getTask(t.id)!.estimateMin, null, "札を出しただけでは付かない");
  // ほかの札の押し方では動かない
  assert.throws(() => taskFromProposal(card.id), /見積もりの札です/);
  assert.throws(() => applyChange(card.id), /直す札が見つかりません/);
  assert.throws(() => saveSkillFromProposal(card.id), /頼みの札が見つかりません/);
  // 二つ目を外して押す
  const rows = applyEstimates(card.id, [a.seq, c.seq]);
  assert.deepEqual(
    rows.map((r) => [r.seq, r.result]),
    [
      [a.seq, "set"],
      [b.seq, "unchecked"],
      [c.seq, "set"],
    ]
  );
  assert.equal(getTask(a.id)!.estimateMin, 30);
  assert.equal(getTask(b.id)!.estimateMin, null, "外した行には付けない");
  assert.equal(getTask(c.id)!.estimateMin, 15);
  assert.equal(getTask(a.id)!.updatedBy, "human", "人間の操作として付ける");
  assert.equal(getTask(b.id)!.updatedBy, BY_AI);
  const after = estimateCards()[0];
  assert.equal(after.applied, true);
  assert.deepEqual(
    after.rows.map((r) => r.result),
    ["set", "unchecked", "set"]
  );
  // 押し直しても、二度は付けない(人間が後で直した値を戻さない)
  updateTask(a.id, { estimateMin: 90 }, "human");
  assert.deepEqual(applyEstimates(card.id, [a.seq, b.seq, c.seq]), rows);
  assert.equal(getTask(a.id)!.estimateMin, 90);
  assert.equal(getTask(b.id)!.estimateMin, null);
  assert.throws(() => dismissProposal(card.id), /もう見積もりを付けた札です/);
  // 受付には、次の発言の【アプリ】の文で伝える
  await turn("ありがとう");
  const line = appLine(s.sent);
  assert.ok(line.includes(`見積もりの札は、人間が押して2件に付けました(#${a.seq} 30分・#${c.seq} 15分)。人間が外した行: #${b.seq}(付けていません)。`), line);
});

test("見積もりの札を押す: 押す前に見積もりが付いた行と、無くなったタスクの行は飛ばし、訳を残す", async () => {
  reset();
  const a = mine("E1245K 先に付いた");
  const b = mine("E1245K 消えた");
  const c = mine("E1245K 付ける");
  const s = script([
    reply([use("tu_k", "propose_estimates", { items: [{ seq: a.seq, minutes: 30 }, { seq: b.seq, minutes: 30 }, { seq: c.seq, minutes: 25 }] })], "tool_use"),
    reply([text("出しました。")]),
    reply([text("はい。")]),
  ]);
  setChatModelForTest(s.call);
  await turn("見積もりを付けて");
  updateTask(a.id, { estimateMin: 15 }, "human");
  assert.ok(deleteTask(b.id, "human"));
  const [card] = estimateCards();
  const rows = applyEstimates(card.id, [a.seq, b.seq, c.seq]);
  assert.deepEqual(
    rows.map((r) => [r.seq, r.result, r.had ?? null]),
    [
      [a.seq, "estimated", 15],
      [b.seq, "missing", null],
      [c.seq, "set", null],
    ]
  );
  assert.equal(getTask(a.id)!.estimateMin, 15, "人間が先に付けた見積もりは変えない");
  assert.equal(getTask(c.id)!.estimateMin, 25);
  const shown = estimateCards()[0].rows;
  assert.deepEqual(
    shown.map((r) => [r.result, r.had]),
    [
      ["estimated", 15],
      ["missing", null],
      ["set", null],
    ]
  );
  assert.equal(shown[1].task, null, "消えたタスクは開けない");
  await turn("ありがとう");
  const line = appLine(s.sent);
  assert.ok(line.includes(`見積もりの札は、人間が押して1件に付けました(#${c.seq} 25分)。`), line);
  assert.ok(line.includes(`もう見積もりがあった行は、そのままです: #${a.seq}(15分)。`), line);
  assert.ok(line.includes(`タスクが見つからず飛ばした行: #${b.seq}。`), line);
});

test("見積もりの札を押す時の断り: 行を選ばない・番号の並びでない・札に無い番号・外した札。外すと受付に伝える", async () => {
  reset();
  const a = mine("E1245R 一つ目");
  const b = mine("E1245R 二つ目");
  const s = script([reply([use("tu_r", "propose_estimates", { items: [{ seq: a.seq, minutes: 30 }, { seq: b.seq, minutes: 45 }] })], "tool_use"), reply([text("出しました。")]), reply([text("はい。")])]);
  setChatModelForTest(s.call);
  await turn("見積もりを付けて");
  const [card] = estimateCards();
  assert.throws(() => applyEstimates(card.id, []), /付ける行を1つ以上選んでください/);
  assert.throws(() => applyEstimates(card.id, undefined), /数の並びで送ってください/);
  assert.throws(() => applyEstimates(card.id, [String(a.seq)]), /数の並びで送ってください/);
  assert.throws(() => applyEstimates(card.id, [a.seq, 999999]), /札に無い番号です: #999999/);
  assert.equal(getTask(a.id)!.estimateMin, null, "断った時は1つも付けない");
  assert.throws(() => applyEstimates(9_999_999, [a.seq]), /見積もりの札が見つかりません/);
  dismissProposal(card.id);
  assert.throws(() => applyEstimates(card.id, [a.seq]), /外した札です/);
  assert.equal(estimateCards()[0].dismissed, true);
  await turn("やっぱりいい");
  assert.ok(appLine(s.sent).includes("見積もりの札(2件)は、人間が外しました(付けない)。"));
});

test("見積もりの札の重なり: 同じ返事・この話のまだ押されていない同じ中身の札は断る。分が違う札と外した札とは比べない", async () => {
  reset();
  const a = mine("E1245D 一つ目");
  const b = mine("E1245D 二つ目");
  const items = [
    { seq: a.seq, minutes: 30 },
    { seq: b.seq, minutes: 45 },
  ];
  const first = await runChatTool("propose_estimates", { items });
  const inReply = await runChatTool("propose_estimates", { items: [...items].reverse() }, { earlier: [first] as ToolOutcome[] });
  assert.equal(inReply.isError, true);
  assert.equal(inReply.content, "見積もりの札を出せませんでした。同じ中身の見積もりの札を、もう出しています(まだ押されていません)。出し直さず、人間が押すのを待ってください。");
  const s = script([reply([use("tu_d", "propose_estimates", { items })], "tool_use"), reply([text("出しました。")])]);
  setChatModelForTest(s.call);
  await turn("見積もりを付けて");
  const convId = chatView().conversation!.id;
  const again = await runChatTool("propose_estimates", { items: [...items].reverse() }, { conversationId: convId });
  assert.equal(again.isError, true, "並びが違っても、同じ中身なら断る");
  assert.match(again.content, /同じ中身の見積もりの札を、もう出しています/);
  const other = await runChatTool("propose_estimates", { items: [{ seq: a.seq, minutes: 30 }, { seq: b.seq, minutes: 60 }] }, { conversationId: convId });
  assert.equal(other.isError, false, "分が違えば出せる");
  const part = await runChatTool("propose_estimates", { items: [{ seq: a.seq, minutes: 30 }] }, { conversationId: convId });
  assert.equal(part.isError, false, "行の数が違えば出せる");
  dismissProposal(estimateCards()[0].id);
  assert.equal((await runChatTool("propose_estimates", { items }, { conversationId: convId })).isError, false, "外した札とは比べない");
});

test("札の口: estimates で選んだ行だけに付ける。AI の鍵は断る。action の一覧に estimates がある", async () => {
  reset();
  const a = mine("E1245A 一つ目");
  const b = mine("E1245A 二つ目");
  const s = script([reply([use("tu_x", "propose_estimates", { items: [{ seq: a.seq, minutes: 30 }, { seq: b.seq, minutes: 45 }] })], "tool_use"), reply([text("出しました。")])]);
  setChatModelForTest(s.call);
  await turn("見積もりを付けて");
  const [card] = estimateCards();
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    proposalPost(
      new NextRequest(`http://localhost/api/chat/proposals/${card.id}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }),
      { params: Promise.resolve({ id: String(card.id) }) }
    );
  process.env.API_TOKEN = "sk-1245";
  try {
    const ai = await post({ action: "estimates", seqs: [a.seq] }, { authorization: "Bearer sk-1245", "x-actor-id": "claude-code:e1245" });
    assert.equal(ai.status, 403);
  } finally {
    delete process.env.API_TOKEN;
  }
  assert.equal(getTask(a.id)!.estimateMin, null);
  const none = await post({ action: "estimates", seqs: [] });
  assert.equal(none.status, 400);
  const res = await post({ action: "estimates", seqs: [b.seq] });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { estimates: { seq: number; result: string }[] };
  assert.deepEqual(
    body.estimates.map((r) => [r.seq, r.result]),
    [
      [a.seq, "unchecked"],
      [b.seq, "set"],
    ]
  );
  assert.equal(getTask(a.id)!.estimateMin, null);
  assert.equal(getTask(b.id)!.estimateMin, 45);
  const bad = await post({ action: "x" });
  assert.match(((await bad.json()) as { error: string }).error, /task・apply・save・dismiss・estimates/);
});

// ---- 道具の形と決まり文 ----

test("道具の形: propose_estimates は strict で、欄は items だけ(必ず書く)。行の欄も必ず書く。省ける欄は23(#1510 で2つ足した)。名前の順", () => {
  type Schema = { type?: unknown; properties?: Record<string, Schema>; required?: string[]; items?: Schema; additionalProperties?: boolean; enum?: string[] };
  const optional = (s: Schema): number =>
    Object.entries(s.properties ?? {}).reduce((n, [name, p]) => n + ((s.required ?? []).includes(name) ? 0 : 1) + optional(p), 0) + (s.items ? optional(s.items) : 0);
  const strict = CHAT_TOOLS.filter((t) => (t as { strict?: boolean }).strict === true);
  assert.equal(
    strict.reduce((n, t) => n + optional(t.input_schema as unknown as Schema), 0),
    23,
    "strict の道具の省ける欄は23(上限24。#1163)"
  );
  assert.ok(strict.length <= 20);
  const tool = CHAT_TOOLS.find((t) => t.name === "propose_estimates") as { strict?: boolean; input_schema: Schema } | undefined;
  assert.equal(tool?.strict, true);
  const schema = tool!.input_schema;
  assert.deepEqual(Object.keys(schema.properties!), ["items"]);
  assert.deepEqual(schema.required, ["items"]);
  assert.equal(schema.additionalProperties, false);
  const items = schema.properties!.items;
  assert.equal(items.type, "array");
  assert.deepEqual(Object.keys(items.items!.properties!), ["seq", "minutes"]);
  assert.deepEqual(items.items!.required, ["seq", "minutes"]);
  assert.equal(items.items!.additionalProperties, false);
  assert.equal(items.items!.properties!.seq.type, "integer");
  assert.equal(items.items!.properties!.minutes.type, "integer");
  for (const name of ["propose_task", "propose_change"]) {
    const t = CHAT_TOOLS.find((x) => x.name === name) as unknown as { input_schema: Schema };
    assert.equal(t.input_schema.properties!.estimate_min?.type, "integer", `${name} に estimate_min`);
    assert.ok(!(t.input_schema.required ?? []).includes("estimate_min"), `${name} の estimate_min は省ける`);
  }
  const search = CHAT_TOOLS.find((t) => t.name === "search_tasks") as unknown as { input_schema: Schema };
  assert.ok(search.input_schema.properties!.scope.enum!.includes("no_estimate"));
  const names = CHAT_TOOLS.map((t) => t.name);
  assert.deepEqual(names, [...names].sort(), "名前の順(毎回同じ並び)");
});

test("決まり文: 見積もりは終えるのに要る分。長さを言われた時と頼まれた時だけ。no_estimate で読み、1枚20件。押すまで付いたと言わない", () => {
  assert.ok(CHAT_SYSTEM.includes("見積もりは、そのタスクを人間が自分の手で終えるのに要る時間(分)。あなたがやった時の時間ではない"));
  assert.ok(CHAT_SYSTEM.includes("付けるのは、人間が長さを言った時(「30分で済む」など)と、見積もりを頼まれた時だけ"));
  assert.ok(CHAT_SYSTEM.includes("search_tasks の scope=no_estimate で読む。propose_estimates で、1枚に20件まで出す"));
  assert.ok(CHAT_SYSTEM.includes("札を出しても「付けました」と言わない。人間が押すまで、見積もりは付かない"));
  assert.ok(CHAT_SYSTEM.includes("propose_task の estimate_min") && CHAT_SYSTEM.includes("propose_change の estimate_min"));
});

/**
 * #1226: 受付のチャットから、人間が「あとで」(#998)にしまったタスクを読む。
 * search_tasks の scope=aside で、しまっている物だけを、しまった時刻と戻る時刻つきで読む。
 * ほかの読む道具(search_tasks・get_task・get_day)の結果にも「あとで」の印を付ける。
 * 報告して人間が選ぶ前の物は、状態を「報告待ち」と書く(作業中のままのため)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { completeTask, createTask, updateTask } from "../lib/tasks";
import { asideUntil, setAside } from "../lib/aside";
import { CHAT_TOOLS, runChatTool, SearchInput } from "../lib/chat/tools";
import { CHAT_SYSTEM } from "../lib/chat/prompt";
import { nowLabel } from "../lib/chat/time";
import { runChatTurn, setChatModelForTest, type ModelCall } from "../lib/chat/turn";

const ME = "claude-code:c1226";
const AI = `ai:${ME}`;
// 作る時刻(今)より後の、決まった時刻にしまう。しまった後の発言は、この時刻より後に書いた形にする
const AT = "2031-07-09T12:00:00.000Z";
const UNTIL = asideUntil(AT);
const BEFORE_BACK = new Date(UNTIL).getTime() - 60_000;

const reset = () => getDb().run(sql`DELETE FROM ai_aside`);

function reported(title: string) {
  const t = createTask({ title, status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  updateTask(t.id, { status: "doing" }, AI);
  completeTask(t.id, "何の話か: 試しの報告です。あなたの分は、ありません", AI);
  return t;
}

const search = async (input: unknown, now = BEFORE_BACK) => (await runChatTool("search_tasks", input, { now })).content;

test("道具の形: search_tasks の scope に aside がある。決まり文に使い方がある", () => {
  const tool = CHAT_TOOLS.find((t) => t.name === "search_tasks")!;
  const scope = (tool.input_schema.properties as unknown as Record<string, { enum?: string[] }>).scope;
  assert.deepEqual(scope.enum, ["open", "done", "all", "aside", "no_estimate"]);
  assert.ok(SearchInput.safeParse({ scope: "aside" }).success);
  assert.ok(CHAT_SYSTEM.includes("scope=aside"));
  assert.ok(CHAT_SYSTEM.includes("「あとで」にしまう・戻すのは人間だけ"));
});

test("scope=aside: しまっている物だけを、新しくしまった順に、しまった時刻と戻る時刻つきで返す", async () => {
  reset();
  const a = reported("C1226 あとで 一つ目の報告");
  const b = reported("C1226 あとで 二つ目の報告");
  const c = reported("C1226 あとで しまっていない報告");
  const later = new Date(new Date(AT).getTime() + 30 * 60_000).toISOString();
  setAside(a.id, "human", new Date(AT).getTime());
  setAside(b.id, "human", new Date(later).getTime());
  const out = await search({ scope: "aside", query: "C1226" }, new Date(asideUntil(later)).getTime() - 60_000);
  assert.ok(out.startsWith("「あとで」にしまっている物(2件)"), out);
  const lines = out.split("\n").slice(1);
  assert.equal(lines.length, 2);
  assert.ok(lines[0].startsWith(`#${b.seq} `), "新しくしまった方が先");
  assert.ok(lines[1].startsWith(`#${a.seq} `));
  assert.ok(lines[1].includes(`あとで: しまった ${nowLabel(new Date(AT))}・戻る ${nowLabel(new Date(UNTIL))}`), lines[1]);
  assert.ok(lines[1].includes("[報告待ち]"), "選ぶ前の報告は「報告待ち」と書く");
  assert.ok(!out.includes(`#${c.seq} `), "しまっていない物は入れない");
  const one = await search({ scope: "aside", query: "二つ目" }, new Date(asideUntil(later)).getTime() - 60_000);
  assert.ok(one.startsWith("「あとで」にしまっている物(1件)") && one.includes(`#${b.seq} `), "言葉で絞る");
});

test("scope=aside: 次の朝(7時)を過ぎた物・しまった後に誰かが書いた物・終わった物は入れない", async () => {
  reset();
  const back = reported("C1226 朝に戻る報告");
  const said = reported("C1226 書いて戻る報告");
  const done = reported("C1226 終わった報告");
  for (const t of [back, said, done]) setAside(t.id, "human", new Date(AT).getTime());
  assert.equal((await search({ scope: "aside", query: "C1226" })).split("\n").length, 4, "3件とも、しまっている");
  // しまった後に AI がコメントを書いた
  getDb().run(
    sql`INSERT INTO activity_log (task_id, actor, action, detail, created_at) VALUES (${said.id}, ${AI}, 'comment', ${JSON.stringify({ text: "続きです" })}, ${new Date(new Date(AT).getTime() + 1000).toISOString()})`
  );
  updateTask(done.id, { status: "done" }, "human");
  const now = await search({ scope: "aside", query: "C1226" });
  assert.ok(now.includes(`#${back.seq} `));
  assert.ok(!now.includes(`#${said.seq} `), "書いた物は戻る");
  assert.ok(!now.includes(`#${done.seq} `), "終わった物は入れない");
  assert.equal(await search({ scope: "aside", query: "C1226" }, new Date(UNTIL).getTime()), "「あとで」にしまっている物に、合う物は見つかりませんでした。", "7時ちょうどで戻る");
  reset();
  assert.equal(await search({ scope: "aside" }), "「あとで」にしまっている物はありません。");
});

test("ほかの読む道具にも「あとで」の印: search_tasks・get_task・get_day。終わった物には付けない", async () => {
  reset();
  const day = "2031-07-10";
  const t = createTask({ title: "C1226 印 しまった物", status: "todo", scheduledDate: day }, "human");
  const u = createTask({ title: "C1226 印 しまっていない物", status: "todo", scheduledDate: day }, "human");
  // 終わった物は、時間枠がある時だけその日の予定に出る
  const d = createTask({ title: "C1226 印 終わった物", status: "todo", scheduledDate: day, timeBlockStart: `${day}T10:00:00`, timeBlockEnd: `${day}T11:00:00` }, "human");
  setAside(t.id, "human", new Date(AT).getTime());
  setAside(d.id, "human", new Date(AT).getTime());
  updateTask(d.id, { status: "done" }, "human");
  const mark = `あとで(戻る ${nowLabel(new Date(UNTIL))})`;

  const lines = (await search({ query: "C1226 印", scope: "all" })).split("\n");
  assert.ok(lines.find((l) => l.startsWith(`#${t.seq} `))!.endsWith(` / ${mark}`));
  assert.ok(!lines.find((l) => l.startsWith(`#${u.seq} `))!.includes("あとで"));
  assert.ok(!lines.find((l) => l.startsWith(`#${d.seq} `))!.includes("あとで"), "終わった物には付けない");

  const got = (await runChatTool("get_task", { seq: t.seq }, { now: BEFORE_BACK })).content;
  assert.ok(got.includes(mark) && got.includes(`人間が「あとで」にしまっています(しまった ${nowLabel(new Date(AT))})。`), got);
  assert.ok(!(await runChatTool("get_task", { seq: u.seq }, { now: BEFORE_BACK })).content.includes("あとで"));
  assert.ok(!(await runChatTool("get_task", { seq: d.seq }, { now: BEFORE_BACK })).content.includes("あとで"), "終わった物には付けない");
  assert.ok(!(await runChatTool("get_task", { seq: t.seq }, { now: new Date(UNTIL).getTime() })).content.includes("あとで"), "戻った後は付けない");

  const dayOut = (await runChatTool("get_day", { date: day }, { now: BEFORE_BACK })).content.split("\n");
  assert.ok(dayOut.find((l) => l.includes(`#${t.seq} `))!.endsWith("(予定日・あとで)"));
  assert.ok(dayOut.find((l) => l.includes(`#${u.seq} `))!.endsWith("(予定日)"));
  assert.ok(dayOut.find((l) => l.includes(`#${d.seq} `))!.endsWith("(予定日)"), "終わった物には付けない");
  const dayBack = (await runChatTool("get_day", { date: day }, { now: new Date(UNTIL).getTime() })).content;
  assert.ok(!dayBack.includes("あとで"), "戻った後は付けない");
});

test("話しかけ: 道具には、話しかけの時刻を渡す(戻ったかを、その時刻で決める)", async () => {
  reset();
  for (const t of ["chat_messages", "chat_proposals", "chat_conversations", "chat_usage"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
  const t = reported("C1226 話しかけ しまった報告");
  setAside(t.id, "human", new Date(AT).getTime());
  const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  const results: string[] = [];
  let n = 0;
  const call: ModelCall = async (params) => {
    const msgs = (params as { messages: { content: unknown }[] }).messages;
    const last = msgs[msgs.length - 1].content as { type: string; content?: string }[];
    for (const b of last) if (b.type === "tool_result") results.push(String(b.content));
    return n++ === 0
      ? { content: [{ type: "tool_use", id: "u1", name: "search_tasks", input: { scope: "aside", query: "C1226 話しかけ" } }], stop_reason: "tool_use", model: "claude-opus-5-5", usage }
      : { content: [{ type: "text", text: "ありません", citations: null }], stop_reason: "end_turn", model: "claude-opus-5-5", usage };
  };
  setChatModelForTest(call);
  try {
    await runChatTurn("あとでの物は?", () => {}, new Date(UNTIL));
  } finally {
    setChatModelForTest(null);
  }
  assert.equal(results.length, 1);
  assert.ok(results[0].includes("見つかりませんでした"), `話しかけの時刻(7時)には戻っている: ${results[0]}`);
});

test("報告待ち: 報告して人間が選ぶ前の物だけ。ふつうの作業中は Doing のまま", async () => {
  reset();
  const r = reported("C1226 状態 報告した物");
  const w = createTask({ title: "C1226 状態 作業中の物", status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  updateTask(w.id, { status: "doing" }, AI);
  const lines = (await search({ query: "C1226 状態" })).split("\n");
  assert.ok(lines.find((l) => l.startsWith(`#${r.seq} `))!.includes("[報告待ち]"));
  assert.ok(lines.find((l) => l.startsWith(`#${w.seq} `))!.includes("[Doing]"));
});

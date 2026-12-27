/**
 * 今日の現況(#1531)。今日やるの行に、今どこまで進んだかの1行を出す(質問675 の A「1行で上書きする」)。
 * - 人間・各 AI・秘書の誰でも書ける。書いた人と時刻を残す。書くたびに上書き。60字まで。空で消える
 * - 今日の旗の物だけ。朝4時の区切りで、前の日の現況は出さない
 * - 人間は /api/today の { status }。AI は MCP の add_comment・complete_task の today_status。
 *   今日やるのタスクに添え忘れたら、次から添えるよう一言を返す。今日やるに無ければ書かずに訳を返す(報告・コメントは残る)
 * - 秘書は受付の窓の現況の札(propose_status)。押すと秘書の名で書く
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { claimTask, createTask, getTask, getTaskActivity } from "../lib/tasks";
import { setToday, setTodayStatus, TODAY_STATUS_NUDGE, todayStatusFromAi } from "../lib/todayMark";
import { TODAY_STATUS_MAX, TODAY_STATUS_RULE, todayForAi, todayKey, todayStatusOf } from "../lib/todayMarkRules";
import { buildBriefing } from "../lib/briefing";
import { applyChange, chatView, type ChatItem } from "../lib/chat/store";
import { CHAT_TOOLS, runChatTool } from "../lib/chat/tools";
import { CHAT_SYSTEM } from "../lib/chat/prompt";
import { runChatTurn, setChatModelForTest, type ModelCall, type ModelReply } from "../lib/chat/turn";
import { POST as todayPost } from "../app/api/today/route";
import { POST as mcpRoute } from "../app/api/mcp/route";

const TOKEN = "ts1531-token";
const AI = "ai:claude-code:app-dev";
const clear = () => getDb().run(sql`DELETE FROM tasks`);
const req = (body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest("http://localhost/api/today", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

/** MCP の道具を、HTTP の口(app/api/mcp)から1回呼ぶ */
async function mcp(actor: string, name: string, args: Record<string, unknown>): Promise<{ isError?: boolean; data: Record<string, unknown> }> {
  process.env.API_TOKEN = TOKEN;
  try {
    const res = await mcpRoute(
      new NextRequest("http://localhost/api/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "x-actor-id": actor.replace(/^ai:/, ""),
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      })
    );
    const body = await res.text();
    const msg = (res.headers.get("content-type") ?? "").includes("text/event-stream")
      ? JSON.parse(
          body
            .split("\n")
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5).trim())
            .filter(Boolean)
            .pop() ?? "null"
        )
      : JSON.parse(body);
    const text = String(msg.result?.content?.[0]?.text ?? "");
    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(text);
    } catch {
      data = { text };
    }
    return { isError: msg.result?.isError, data };
  } finally {
    delete process.env.API_TOKEN;
  }
}

/** 報告の形(#653)を満たす完了報告 */
const REPORT = "【何の話か】見積もりを集める件。3社の値段がそろいました。\n\n【あなたの分】ありません。";

test("現況は今日の旗の物だけ。1行にそろえ、60字まで。誰でも書け、書いた人と時刻を残す。空で3つとも消える。更新に数えない", () => {
  clear();
  const now = new Date();
  const t = createTask({ title: "見積もりを集める", status: "todo" }, "human");
  assert.throws(() => setTodayStatus(t.id, "2社から届いた", "human", now), /今日やるのタスクだけに書けます/);
  setToday(t.id, true, "human");
  const before = getTask(t.id)!;
  const logs = getTaskActivity(t.id).length;
  const w = setTodayStatus(t.id, "  2社から\n届いた。  残りはC社だけ ", AI, now)!;
  assert.equal(w.todayStatus, "2社から 届いた。 残りはC社だけ");
  assert.equal(w.todayStatusBy, AI);
  assert.equal(w.todayStatusAt, now.toISOString());
  assert.deepEqual(todayStatusOf(getTask(t.id)!, todayKey(now)), { text: "2社から 届いた。 残りはC社だけ", by: AI, at: now.toISOString() });
  assert.equal(getTask(t.id)!.updatedAt, before.updatedAt, "更新に数えない");
  assert.equal(getTaskActivity(t.id).length, logs, "履歴に残さない(AI はコメントにも書く)");
  // 上書き。書いた人も入れ替わる
  const later = new Date(now.getTime() + 60_000);
  assert.equal(setTodayStatus(t.id, "電話した", "human", later)!.todayStatusBy, "human");
  assert.equal(getTask(t.id)!.todayStatus, "電話した");
  // 長さ。ちょうど60字は書け、61字は断る
  assert.equal(setTodayStatus(t.id, "あ".repeat(TODAY_STATUS_MAX), "human", later)!.todayStatus, "あ".repeat(60));
  assert.throws(() => setTodayStatus(t.id, "あ".repeat(61), "human", later), /現況は60字までです\(今は61字\)/);
  assert.throws(() => setTodayStatus(t.id, 3, "human", later), /文字で送ってください/);
  // 空で消える
  const cleared = setTodayStatus(t.id, "  ", "human", later)!;
  assert.equal(cleared.todayStatus, null);
  assert.equal(cleared.todayStatusAt, null);
  assert.equal(cleared.todayStatusBy, null);
  assert.equal(setTodayStatus("nope", "x", "human", later), null);
});

test("前の日の現況は出さない(朝4時の区切り)。旗を外すと出さない", () => {
  const day = "2026-12-18";
  const base = { todayOn: day, todayStatus: "2社から届いた", todayStatusBy: "human" };
  // 朝4時より前は前の日。12/18 3:59(日本)に書いた物は 12/17 の現況
  assert.equal(todayStatusOf({ ...base, todayStatusAt: new Date(2026, 11, 18, 3, 59).toISOString() }, day), null);
  assert.equal(todayStatusOf({ ...base, todayStatusAt: new Date(2026, 11, 18, 4, 0).toISOString() }, day)?.text, "2社から届いた");
  assert.equal(todayStatusOf({ ...base, todayStatusAt: new Date(2026, 11, 19, 3, 59).toISOString() }, day)?.text, "2社から届いた", "夜中も同じ日");
  assert.equal(todayStatusOf({ ...base, todayStatusAt: new Date(2026, 11, 18, 9, 0).toISOString() }, "2026-12-19"), null, "次の日は出さない");
  assert.equal(todayStatusOf({ ...base, todayOn: null, todayStatusAt: new Date(2026, 11, 18, 9, 0).toISOString() }, day), null, "旗が無ければ出さない");
  assert.equal(todayStatusOf({ ...base, todayStatus: null, todayStatusAt: new Date(2026, 11, 18, 9, 0).toISOString() }, day), null);
  assert.equal(todayStatusOf({ ...base, todayStatusAt: null }, day), null);
  assert.equal(todayStatusOf({ ...base, todayStatusBy: null, todayStatusAt: new Date(2026, 11, 18, 9, 0).toISOString() }, day)?.by, "unknown");
  // 前の日に書いた物を、次の日に旗を付け直しても、書き直すまでは出ない
  clear();
  const t = createTask({ title: "宿の候補をしぼる", status: "todo" }, "human");
  setToday(t.id, true, "human");
  const yesterday = new Date(Date.now() - 86_400_000);
  getDb().run(sql`UPDATE tasks SET today_status = ${"昨日の現況"}, today_status_at = ${yesterday.toISOString()}, today_status_by = ${"human"} WHERE id = ${t.id}`);
  assert.equal(todayStatusOf(getTask(t.id)!, todayKey()), null);
});

test("AI に見せる今日やるの様子: 旗の物だけ。今日やりたい事・現況・書き方の1文", () => {
  const day = "2026-12-18";
  assert.equal(todayForAi({ todayOn: "2026-12-17" }, day), null);
  const at = new Date(2026, 11, 18, 14, 20).toISOString();
  assert.deepEqual(todayForAi({ todayOn: day, todayNote: "3社の値段をそろえる", todayStatus: "2社から届いた", todayStatusAt: at, todayStatusBy: AI }, day), {
    note: "3社の値段をそろえる",
    status: { text: "2社から届いた", by: AI, at },
    rule: TODAY_STATUS_RULE,
  });
  assert.match(TODAY_STATUS_RULE, /today_status に現況の1行\(今どこまで進んだか。60字まで\)も添える/);
  // 作業指示書の頭にも出す
  clear();
  const t = createTask({ title: "見積もりを集める", status: "todo", assigneeType: "ai" }, "human");
  assert.doesNotMatch(buildBriefing(t.id)!.markdown, /今日やるに入れています/);
  setToday(t.id, true, "human");
  assert.match(buildBriefing(t.id)!.markdown, /> このタスクは、人間が今日やるに入れています。現況はまだありません。報告・コメントを書く時は、today_status に/);
  setTodayStatus(t.id, "2社から届いた", "human");
  assert.match(buildBriefing(t.id)!.markdown, /今の現況は「2社から届いた」。/);
});

test("AI の報告・コメントに添えた現況: 書けた時は null。今日やるに無い・長すぎる時は訳。添え忘れは今日やるの物だけに一言", () => {
  clear();
  const t = createTask({ title: "見積もりを集める", status: "todo" }, "human");
  assert.equal(todayStatusFromAi(t.id, undefined, AI), null, "今日やるでなく、添えてもいない");
  assert.match(todayStatusFromAi(t.id, "2社から届いた", AI)!, /^現況は残しませんでした: 現況は、今日やるのタスクだけに書けます/);
  setToday(t.id, true, "human");
  assert.equal(todayStatusFromAi(t.id, undefined, AI), TODAY_STATUS_NUDGE);
  assert.equal(todayStatusFromAi(t.id, "2社から届いた", AI), null);
  assert.equal(getTask(t.id)!.todayStatusBy, AI);
  assert.match(todayStatusFromAi(t.id, "あ".repeat(61), AI)!, /現況は60字までです/);
  assert.equal(getTask(t.id)!.todayStatus, "2社から届いた", "書けなかった時は前の現況のまま");
  assert.equal(todayStatusFromAi("nope", undefined, AI), null);
});

test("MCP: add_comment と complete_task の today_status で書く。今日やるに無ければ訳を返し、コメント・報告は残る", async () => {
  clear();
  const t = createTask({ title: "見積もりを集める", status: "todo", assigneeType: "ai", assigneeId: "claude-code:app-dev" }, "human");
  // 今日やるに無い: コメントは残り、訳が返る
  const off = await mcp(AI, "add_comment", { id: t.id, text: "A社から届きました", today_status: "1社から届いた" });
  assert.equal(off.isError, undefined, JSON.stringify(off.data));
  assert.match(String(off.data.todayStatusNote), /^現況は残しませんでした: 現況は、今日やるのタスクだけに書けます/);
  assert.ok(getTaskActivity(t.id).some((a) => a.action === "comment" && (a.detail ?? "").includes("A社から届きました")));
  assert.equal(getTask(t.id)!.todayStatus, null);
  setToday(t.id, true, "human");
  // get_task は今日やるの様子を添える
  const got = await mcp(AI, "get_task", { id: t.id });
  assert.equal((got.data.today as { rule: string }).rule, TODAY_STATUS_RULE);
  // 添え忘れ: 一言が返る
  const forgot = await mcp(AI, "add_comment", { id: t.id, text: "B社にも頼みました" });
  assert.equal(forgot.data.todayStatusNote, TODAY_STATUS_NUDGE);
  // 添えて書く
  const ok = await mcp(AI, "add_comment", { id: t.id, text: "B社から届きました", today_status: "2社から届いた。残りはC社だけ" });
  assert.equal(ok.data.ok, true);
  assert.equal(ok.data.todayStatusNote, undefined);
  assert.equal(getTask(t.id)!.todayStatus, "2社から届いた。残りはC社だけ");
  assert.equal(getTask(t.id)!.todayStatusBy, AI);
  // 報告と一緒に書き直す
  claimTask(t.id, AI);
  const done = await mcp(AI, "complete_task", { id: t.id, report: REPORT, purpose: "屋根の直しを頼む先を決めるため", today_status: "3社そろった。報告を見てください" });
  assert.equal(done.isError, undefined, JSON.stringify(done.data));
  assert.equal(done.data.todayStatusNote, undefined);
  assert.equal(getTask(t.id)!.todayStatus, "3社そろった。報告を見てください");
  // 形の悪い報告は、現況も書かない
  const u = createTask({ title: "宿の候補をしぼる", status: "todo", assigneeType: "ai", assigneeId: "claude-code:app-dev" }, "human");
  setToday(u.id, true, "human");
  claimTask(u.id, AI);
  const bad = await mcp(AI, "complete_task", { id: u.id, report: "済み", today_status: "済んだ" });
  assert.equal(bad.isError, true);
  assert.equal(getTask(u.id)!.todayStatus, null);
  // 添え忘れの報告にも一言
  const forgotDone = await mcp(AI, "complete_task", { id: u.id, report: REPORT, purpose: "春の旅の宿を決めるため" });
  assert.equal(forgotDone.data.todayStatusNote, TODAY_STATUS_NUDGE);
});

test("REST: status で人間が書く(上書き・空で消す)。形の違う物・旗の無い物・AI は断る", async () => {
  clear();
  const t = createTask({ title: "歯医者を予約する", status: "todo" }, "human");
  assert.equal((await todayPost(req({ status: { id: t.id, text: "電話した" } }))).status, 400, "旗が無い");
  setToday(t.id, true, "human");
  const w = await todayPost(req({ status: { id: t.id, text: "電話した。折り返し待ち" } }));
  assert.equal(w.status, 200);
  assert.equal(((await w.json()) as { task: { todayStatus: string } }).task.todayStatus, "電話した。折り返し待ち");
  assert.equal(getTask(t.id)!.todayStatusBy, "human");
  assert.equal((await todayPost(req({ status: { id: t.id, text: "あ".repeat(61) } }))).status, 400);
  assert.equal((await todayPost(req({ status: { id: t.id, text: 5 } }))).status, 400);
  assert.equal((await todayPost(req({ status: { id: "nope", text: "x" } }))).status, 404);
  assert.equal((await todayPost(req({ status: { id: t.id, text: "" } }))).status, 200);
  assert.equal(getTask(t.id)!.todayStatus, null, "空で消える");
  const other = await todayPost(req({ other: true }));
  assert.equal(other.status, 400);
  assert.match(((await other.json()) as { error: string }).error, /clearNumbers・note・status・prep/);
  process.env.API_TOKEN = "today-1531-route";
  try {
    const ai = { authorization: "Bearer today-1531-route", "x-actor-id": "claude-code:app-dev" };
    assert.equal((await todayPost(req({ status: { id: t.id, text: "AI" } }, ai))).status, 403, "AI は MCP から書く");
  } finally {
    delete process.env.API_TOKEN;
  }
});

// ---- 秘書の現況の札 ----

const USAGE = { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 };
const reply = (content: unknown[], stop: string = "end_turn"): ModelReply => ({ content, stop_reason: stop, model: "claude-opus-5-6", usage: USAGE });
const text = (t: string) => ({ type: "text", text: t, citations: null });
const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });
type Sent = { messages: { content: { content?: unknown }[] }[] };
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
function resetChat() {
  const db = getDb();
  for (const t of ["chat_messages", "chat_proposals", "chat_conversations", "chat_usage"]) db.run(sql.raw(`DELETE FROM ${t}`));
  setChatModelForTest(null);
}
const changeCards = () => (chatView().conversation?.items ?? []).filter((i): i is Extract<ChatItem, { kind: "change" }> => i.kind === "change");

test("秘書の現況の札: 今日やるの物だけ。押すと秘書の名で上書きする。同じ文・旗の無い物・長すぎる物は断る", async () => {
  clear();
  resetChat();
  const t = createTask({ title: "見積もりを集める", status: "todo" }, "human");
  const off = await runChatTool("propose_status", { seq: t.seq, text: "2社から届いた" });
  assert.equal(off.isError, true);
  assert.equal(off.content, `#${t.seq} は今日やるに入っていないので、現況は書けません。今日やるの旗は、人間がタスクの画面で付けます。`);
  setToday(t.id, true, "human");
  assert.equal((await runChatTool("propose_status", { seq: 999999, text: "x" })).content, "#999999 のタスクは見つかりませんでした。");
  const long = await runChatTool("propose_status", { seq: t.seq, text: "あ".repeat(61) });
  assert.equal(long.isError, true);
  assert.match(long.content, /現況は1〜60字の1行で書きます/);
  assert.equal((await runChatTool("propose_status", { seq: t.seq, text: "  " })).isError, true, "空は札にしない");
  // 札を出す(受付の返事と一緒に残る)
  const s = script([reply([use("tu_s", "propose_status", { seq: t.seq, text: " 2社から\n届いた " })], "tool_use"), reply([text("現況の札を出しました。押すと出ます。")])]);
  setChatModelForTest(s.call);
  await runChatTurn("見積もり、2社から届いた", () => {});
  assert.equal(
    String(s.sent[1].messages.at(-1)!.content[0].content),
    `#${t.seq} の現況を書く札を出しました(2社から 届いた)。人間が押すと、今日やるの行に出ます。まだ書いていません。`
  );
  const [c] = changeCards();
  assert.deepEqual(
    c.lines.map((l) => [l.field, l.label, l.fromText, l.toText]),
    [["today_status", "現況", "なし", "2社から 届いた"]]
  );
  assert.equal(getTask(t.id)!.todayStatus, null, "札を出しただけでは書かない");
  // 同じ札は重ねない
  const again = await runChatTool("propose_status", { seq: t.seq, text: "2社から 届いた" }, { conversationId: chatView().conversation!.id });
  assert.equal(again.isError, true);
  assert.match(again.content, /同じ中身で直す札を、もう出しています/);
  // 押すと、秘書の名で書く。ほかの欄は変えない
  const before = getTask(t.id)!;
  const applied = applyChange(c.id);
  assert.equal(applied.todayStatus, "2社から 届いた");
  assert.equal(applied.todayStatusBy, "clone", "書いた人は秘書(人間の書き込みと取り違えない)");
  assert.equal(applied.title, before.title);
  assert.equal(applied.updatedAt, before.updatedAt, "タスクの更新に数えない");
  assert.equal(applyChange(c.id).todayStatus, "2社から 届いた", "押し直しても同じ");
  // 今の現況と同じ文は断る
  const same = await runChatTool("propose_status", { seq: t.seq, text: "2社から 届いた" });
  assert.equal(same.content, `#${t.seq} の現況は、もう同じ文です。札は出しません。`);
  // 前の現況は札の「前」に出る
  const next = await runChatTool("propose_status", { seq: t.seq, text: "3社そろった" });
  assert.deepEqual(next.change!.lines.map((l) => [l.fromText, l.toText]), [["2社から 届いた", "3社そろった"]]);
});

test("秘書の現況の札: 押す前に今日やるから外れていたら、断って書かない", async () => {
  clear();
  resetChat();
  const t = createTask({ title: "宿の候補をしぼる", status: "todo" }, "human");
  setToday(t.id, true, "human");
  const s = script([reply([use("tu_s", "propose_status", { seq: t.seq, text: "1つ満室" })], "tool_use"), reply([text("出しました。")])]);
  setChatModelForTest(s.call);
  await runChatTurn("宿、1つ満室だった", () => {});
  const [c] = changeCards();
  setToday(t.id, false, "human");
  assert.throws(() => applyChange(c.id), /今日やるのタスクだけに書けます/);
  assert.equal(getTask(t.id)!.todayStatus, null);
  assert.equal(changeCards()[0].applied, false, "押せなかった札は、押していない札のまま");
});

test("秘書の get_task は、今日やるの物に今日やりたい事と現況を書く", async () => {
  clear();
  const t = createTask({ title: "見積もりを集める", status: "todo" }, "human");
  assert.doesNotMatch((await runChatTool("get_task", { seq: t.seq })).content, /今日やるに入っています/);
  setToday(t.id, true, "human");
  assert.match((await runChatTool("get_task", { seq: t.seq })).content, /今日やるに入っています。現況: まだありません/);
  getDb().run(sql`UPDATE tasks SET today_note = ${"3社の値段をそろえる"} WHERE id = ${t.id}`);
  setTodayStatus(t.id, "2社から届いた", AI);
  assert.match((await runChatTool("get_task", { seq: t.seq })).content, /今日やるに入っています。今日やりたい事: 3社の値段をそろえる。現況: 2社から届いた\(/);
});

test("道具の形と決まり文: propose_status は省ける欄なし(strict の省ける欄は23のまま)。道具は20まで", () => {
  const tool = CHAT_TOOLS.find((t) => t.name === "propose_status") as unknown as {
    strict: boolean;
    description: string;
    input_schema: { required: string[]; properties: Record<string, { type: string }> };
  };
  assert.ok(tool.strict);
  assert.deepEqual(tool.input_schema.required, ["seq", "text"]);
  assert.deepEqual(Object.keys(tool.input_schema.properties), ["seq", "text"]);
  assert.match(tool.description, /今日やるに入っているタスクだけ/);
  assert.match(tool.description, /60字まで/);
  assert.ok(CHAT_TOOLS.length <= 20, `道具は20まで(今 ${CHAT_TOOLS.length})`);
  assert.ok(CHAT_SYSTEM.includes("# 今日の現況(propose_status)"));
  assert.ok(CHAT_SYSTEM.includes("propose_status で現況の札を出す"));
  assert.ok(CHAT_SYSTEM.includes("「現況の札を出しました。押すと出ます」と言う"));
});

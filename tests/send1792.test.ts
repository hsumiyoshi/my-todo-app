/**
 * #1792: コメントの送り方を「AI に送る」と「自分用の覚え書き」の2つにまとめる。
 * 前は、同じ「AI に読んでほしい」でも、担当と状態ごとに押す物が違い、押し間違えるとどの AI にも届かなかった。
 * 担当を変えるか・完了から戻すかは、AI が作業を始めた時に決まる。題名と文は作り物
 */
import "./setup";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { addComment, addMemo, claimTask, completeTask, createTask, getTask, getTaskActivity, listTasks, markReadOnly, nextRound, releaseStaleAssignments, reviewTask, updateTask, type Task } from "../lib/tasks";
import { askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";
import { aiFeedColumn } from "../lib/aiFeed";
import { buildBriefing } from "../lib/briefing";
import { replyFrom, sendInfo, writeHumanComment } from "../lib/reach";
import { memoLine, movesToAi, picksTo, sendCase, sendLine, type SendTask } from "../lib/sendRules";
import { pendingSends } from "../lib/sent";
import { eveningContext } from "../lib/evening/draft";
import { stallContext } from "../lib/chief/stallDraft";
import { progressOf, type Stalled } from "../lib/chief/stall";
import { runChatTool } from "../lib/chat/tools";
import { POST } from "../app/api/tasks/[id]/comments/route";
import { GET } from "../app/api/tasks/[id]/route";
import { POST as mcpRoute } from "../app/api/mcp/route";
import { isSentComment } from "../components/continueReport";

const BIZ = "claude-code:haruki";
const DEV = "claude-code:app-dev";
const PRIV = "claude-code:private";
const AS_AI = { "x-actor-id": BIZ, authorization: "Bearer sk-1792" };
/** AI として口を呼ぶ間だけ、鍵を置く(置いたままだと、人間として呼べない) */
const asAi = async <R>(run: () => Promise<R>): Promise<R> => {
  process.env.API_TOKEN = "sk-1792";
  try {
    return await run();
  } finally {
    delete process.env.API_TOKEN;
  }
};
const REPORT = "何の話か: 練習です。あなたの分は、ありません";

beforeEach(() => {
  for (const t of ["urgent_alerts", "questions", "activity_log", "ai_reads", "tasks"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
});

const mk = (extra: Record<string, unknown> = {}, by = "human"): Task => createTask({ title: "棚を直す", status: "todo", assigneeType: "human", ...extra }, by as "human");
const buckets = (ai: string) => sessionView(`ai:${ai}`).buckets as unknown as Record<string, { id: string; detail?: Record<string, unknown> }[]>;
const inbox = (ai: string, id: string) => buckets(ai).needsResponse.find((v) => v.id === id);
const send = (id: string, text: string, to: string) => writeHumanComment(getTask(id)!, text, to);
const claim = (id: string, ai: string) => claimTask(id, `ai:${ai}`);
const now = (id: string) => {
  const t = getTask(id)!;
  return [t.assigneeType, t.assigneeId, t.status];
};
const done = (t: Task) => {
  updateTask(t.id, { status: "done" }, "human");
  // 完了と同じ時刻に書いた文は、完了の前の物と見分けられない
  getDb().run(sql`UPDATE tasks SET completed_at = ${new Date(Date.now() - 60_000).toISOString()} WHERE id = ${t.id}`);
};
const post = async (id: string, body: unknown, headers: Record<string, string> = {}) => {
  const res = await POST(new NextRequest(`http://localhost/api/tasks/${id}/comments`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

// ---- 決まり(画面とサーバーで同じ) ----

const T = (x: Partial<SendTask> = {}): SendTask => ({ status: "todo", assigneeType: "human", assigneeId: null, steps: [], ...x });

test("様子: どのタスクでも、送った文がどう届くかが1つに決まる", () => {
  const c = (x: Partial<SendTask>, o: { pending?: boolean; holder?: string | null; next?: boolean } = {}) => sendCase(T(x), { to: BIZ, ...o });
  for (const status of ["inbox", "backlog", "todo", "doing"]) assert.equal(c({ status }), "mine", status);
  assert.equal(c({ steps: ["棚を外す"] }), "keep", "手順のある物は、人間が手を動かす");
  assert.equal(c({ recur: "week" }), "keep", "繰り返し");
  assert.equal(c({ waitingFor: "店の返事" }), "keep", "相手を待っている物");
  assert.equal(c({ assigneeType: "ai", assigneeId: BIZ }), "ai");
  assert.equal(c({ assigneeType: "ai", assigneeId: null }), "ai", "名指しの無い委任");
  assert.equal(c({ assigneeType: "ai", assigneeId: DEV }), "other");
  assert.equal(c({ status: "doing" }, { holder: BIZ }), "ai", "作業中の AI あて");
  assert.equal(c({ status: "doing", steps: ["棚を外す"] }, { holder: DEV }), "other");
  assert.equal(c({ status: "doing", assigneeType: "ai", assigneeId: BIZ }, { pending: true, holder: BIZ }), "report");
  assert.equal(c({ status: "waiting" }), "question");
  assert.equal(c({ status: "done" }), "done");
  assert.equal(c({ status: "done", recur: "week" }, { next: true }), "next");
  assert.equal(c({ status: "archived" }, { next: true }), "closed");
});

test("送り先: 質問の答え・報告への返事・作業中の AI がいる物は、相手が決まっている", () => {
  for (const c of ["mine", "keep", "ai", "other", "done", "next"] as const) assert.equal(picksTo(c), true, c);
  for (const c of ["question", "report", "closed"] as const) assert.equal(picksTo(c), false, c);
  assert.equal(picksTo("ai", BIZ), false);
});

test("1行の説明: 担当が変わるか・完了から戻るか・取り消せないかを、送る前に言う", () => {
  assert.match(sendLine("mine", "事業AI"), /作業を始めた時だけ、担当が事業AIに変わります/);
  assert.match(sendLine("keep", "事業AI"), /担当は、ずっとあなたのまま/);
  assert.match(sendLine("other", "事業AI", "開発AI"), /担当は、開発AIのまま/);
  assert.match(sendLine("done", "事業AI"), /完了から戻して続けます/);
  assert.match(sendLine("next", "事業AI"), /次の回に届きます/);
  assert.match(sendLine("question", "事業AI"), /質問への答え.*取り消せません/);
  assert.match(sendLine("report", "事業AI"), /続けて依頼する/);
  for (const c of ["mine", "keep", "ai", "other", "done", "next", "question", "report", "closed"] as const) assert.match(memoLine(c), /^自分用の覚え書きです。AI は呼びません/, c);
  assert.match(memoLine("question"), /質問は、答え待ちのまま/);
  assert.match(memoLine("report"), /報告は、まだ選んでいないまま/);
});

// ---- 送る → 読む → 始める ----

test("人間の担当: 送ると、その AI だけに届く。担当は変わらない。始めると、担当がその AI に変わる", () => {
  const t = mk({ status: "backlog" });
  assert.deepEqual(send(t.id, "寸法を調べて", BIZ), { sentTo: "事業AI" });
  assert.deepEqual(now(t.id), ["human", null, "backlog"], "送っただけでは変わらない");
  const row = inbox(BIZ, t.id)!;
  assert.deepEqual([row.detail!.sentByHuman, row.detail!.canStart, row.detail!.onClaim, row.detail!.comments], [true, false, "take", ["寸法を調べて"]]);
  assert.equal(inbox(DEV, t.id), undefined);
  assert.throws(() => claim(t.id, DEV), /claim できません/, "送っていない AI は、取れない");
  assert.equal(claim(t.id, BIZ).ok, true);
  assert.deepEqual(now(t.id), ["ai", BIZ, "todo"]);
  assert.equal(getTask(t.id)!.claimedBy, `ai:${BIZ}`);
  assert.equal(sendInfo(getTask(t.id)!).taken, true, "1回で自分に戻せる印");
  updateTask(t.id, { assigneeType: "human", assigneeId: "" }, "human");
  assert.deepEqual([...now(t.id), getTask(t.id)!.claimedBy], ["human", null, "todo", null]);
  assert.equal(sendInfo(getTask(t.id)!).taken, false);
  // 人間が戻した後は、前に送った文では、もう取れない
  claim(t.id, BIZ);
  assert.equal(getTask(t.id)!.assigneeType, "human");
});

test("始める: claim を呼ばずに「作業中」にした時も、担当が変わる", () => {
  const t = mk({ status: "inbox" });
  send(t.id, "寸法を調べて", BIZ);
  updateTask(t.id, { status: "doing" }, `ai:${BIZ}`);
  assert.deepEqual([...now(t.id), getTask(t.id)!.claimedBy], ["ai", BIZ, "doing", `ai:${BIZ}`]);
});

test("答えるだけ: 返事を書くと一覧から消え、担当は人間のまま", () => {
  const t = mk();
  send(t.id, "これは何色?", BIZ);
  addComment(t.id, "白です", `ai:${BIZ}`);
  assert.equal(inbox(BIZ, t.id), undefined);
  assert.deepEqual(now(t.id), ["human", null, "todo"]);
});

test("手順のある物・繰り返し・相手を待っている物: AI が着手しても、担当は人間のまま", () => {
  const steps = mk({ steps: ["棚を外す"] });
  send(steps.id, "先に寸法を調べて", BIZ);
  assert.equal(inbox(BIZ, steps.id)!.detail!.onClaim, undefined);
  assert.equal(claim(steps.id, BIZ).ok, true);
  assert.equal(getTask(steps.id)!.assigneeType, "human");
  const recur = mk({ recur: "week" });
  send(recur.id, "先に寸法を調べて", BIZ);
  claim(recur.id, BIZ);
  assert.equal(getTask(recur.id)!.assigneeType, "human");
  const waits = mk({ waitingFor: "店の返事" });
  send(waits.id, "先に寸法を調べて", BIZ);
  assert.throws(() => claim(waits.id, BIZ), /claim できません/);
  assert.equal(getTask(waits.id)!.waitingFor, "店の返事", "待ち相手の印は消えない");
  assert.equal(movesToAi(T({ waitingFor: "質問: 色" })), true, "判断待ちの印は、待ち相手ではない");
});

test("作業用の子が始めた時: 担当は、送り先の親の名前にする", () => {
  const t = mk();
  send(t.id, "寸法を調べて", BIZ);
  claimTask(t.id, `ai:${BIZ}-work`);
  assert.deepEqual([getTask(t.id)!.assigneeId, getTask(t.id)!.claimedBy], [BIZ, `ai:${BIZ}-work`]);
});

test("AI が24時間止まった時: 送った文で変わった担当は、人間に戻す(共有プールに流さない)", () => {
  const t = mk();
  send(t.id, "寸法を調べて", BIZ);
  claim(t.id, BIZ);
  updateTask(t.id, { status: "doing" }, `ai:${BIZ}`);
  const old = new Date(Date.now() - 30 * 3600_000).toISOString();
  getDb().run(sql`UPDATE tasks SET claimed_at = ${old}, updated_at = ${old} WHERE id = ${t.id}`);
  releaseStaleAssignments();
  assert.deepEqual([...now(t.id), getTask(t.id)!.claimedBy], ["human", null, "todo", null]);
  assert.ok(getTaskActivity(t.id).some((a) => (a.detail ?? "").includes("担当をあなたに戻した")));
});

// ---- 完了したタスク ----

test("完了したタスク: 完了のまま届き、答えるだけなら完了のまま。始めると、完了から戻って報告できる", () => {
  const t = mk({ steps: ["棚を外す"] });
  done(t);
  send(t.id, "色も直して", BIZ);
  const row = inbox(BIZ, t.id)!;
  assert.deepEqual([row.detail!.onClaim, row.detail!.canStart], ["reopen", false]);
  assert.equal(getTask(t.id)!.status, "done");
  assert.throws(() => claim(t.id, DEV), /完了/);
  assert.equal(claim(t.id, BIZ).ok, true);
  assert.deepEqual([...now(t.id), getTask(t.id)!.completedAt], ["ai", BIZ, "todo", null]);
  updateTask(t.id, { status: "doing" }, `ai:${BIZ}`);
  assert.ok(completeTask(t.id, REPORT, `ai:${BIZ}`));
  const other = mk();
  done(other);
  send(other.id, "何色にした?", BIZ);
  addComment(other.id, "白です", `ai:${BIZ}`);
  assert.equal(getTask(other.id)!.status, "done");
  assert.equal(inbox(BIZ, other.id), undefined);
});

test("完了の前に送った文では、完了から戻せない。Archive した物にも届かない", () => {
  const t = mk();
  send(t.id, "色も直して", BIZ);
  updateTask(t.id, { status: "done" }, "human");
  getDb().run(sql`UPDATE tasks SET completed_at = ${new Date(Date.now() + 1000).toISOString()} WHERE id = ${t.id}`);
  assert.equal(inbox(BIZ, t.id), undefined);
  assert.throws(() => claim(t.id, BIZ), /完了/);
  const a = mk();
  send(a.id, "色も直して", BIZ);
  updateTask(a.id, { status: "archived" }, "human");
  assert.equal(inbox(BIZ, a.id), undefined);
  assert.throws(() => claim(a.id, BIZ), /アーカイブ/);
});

test("アプリや秘書が完了にした物も、完了の前に送った文では戻せない", () => {
  const t = mk();
  send(t.id, "色を決めて", BIZ);
  updateTask(t.id, { status: "done" }, "system");
  getDb().run(sql`UPDATE activity_log SET created_at = ${new Date(Date.now() - 60_000).toISOString()} WHERE task_id = ${t.id}`);
  assert.throws(() => claim(t.id, BIZ), /完了/);
  assert.equal(getTask(t.id)!.status, "done");
});

test("始めた後は、送った文を1か所にだけ出す。AI が自分で変えた担当は、送った文で変わった物と見ない", () => {
  const t = mk();
  send(t.id, "色を決めて", BIZ);
  claim(t.id, BIZ);
  assert.equal(buckets(BIZ).needsResponse.filter((v) => v.id === t.id).length, 1);
  assert.deepEqual(pendingSends(t.id), [], "担当の AI の物は、ふつうの返信待ちが受け持つ");
  assert.equal(sendInfo(getTask(t.id)!).taken, true);
  const own = mk({}, `ai:${BIZ}`);
  updateTask(own.id, { assigneeType: "ai", assigneeId: BIZ }, `ai:${BIZ}`);
  assert.equal(getTask(own.id)!.assigneeType, "ai");
  assert.equal(sendInfo(getTask(own.id)!).taken, false);
});

test("完了した繰り返し: 送った文と写真は、開いている次の回に届く。この回は開き直さない", async () => {
  const t = mk({ recur: "week", scheduledDate: "2026-12-21" });
  updateTask(t.id, { status: "done" }, "human");
  const next = nextRound(t.id)!;
  assert.ok(next && next.id !== t.id);
  assert.equal(sendInfo(getTask(t.id)!).next, next.seq);
  const res = await post(t.id, { text: "次は早めに", to: BIZ });
  assert.deepEqual(res, { status: 201, body: { ok: true, sentTo: "事業AI", next: next.seq } });
  assert.ok(inbox(BIZ, next.id));
  assert.equal(inbox(BIZ, t.id), undefined);
  assert.equal(getTask(t.id)!.status, "done");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const form = new FormData();
  form.append("text", "写真も見て");
  form.append("to", BIZ);
  form.append("images", new File([new Uint8Array(png)], "a.png", { type: "image/png" }));
  const r2 = await POST(new NextRequest(`http://localhost/api/tasks/${t.id}/comments`, { method: "POST", body: form }), { params: Promise.resolve({ id: t.id }) });
  assert.equal(r2.status, 201, await r2.clone().text());
  const at = getDb().all<{ taskId: string }>(sql`SELECT task_id AS taskId FROM attachments`);
  assert.deepEqual(at, [{ taskId: next.id }]);
});

// ---- 担当でない AI あて ----

test("AI の担当のタスクで、ほかの AI に送る: 送り先だけに届き、担当は変わらない。片方の返事で、もう片方の返事待ちは消えない", () => {
  const t = mk({ assigneeType: "ai", assigneeId: DEV });
  addComment(t.id, "進みはどう?", "human");
  send(t.id, "店の番号を教えて", BIZ);
  assert.deepEqual(inbox(DEV, t.id)!.detail!.comments, ["進みはどう?"], "担当には、担当あての文だけ");
  assert.deepEqual(inbox(BIZ, t.id)!.detail!.comments, ["店の番号を教えて"]);
  assert.deepEqual(replyFrom(getTask(t.id)!).map((w) => w.name).sort(), ["事業AI", "開発AI"].sort());
  addComment(t.id, "半分です", `ai:${DEV}`);
  assert.equal(inbox(DEV, t.id), undefined);
  assert.ok(inbox(BIZ, t.id), "担当の AI が書いても、送った相手の返事待ちは残る");
  addComment(t.id, "進みはどう?(2)", "human");
  addComment(t.id, "番号は1番です", `ai:${BIZ}`);
  assert.equal(inbox(BIZ, t.id), undefined);
  assert.ok(inbox(DEV, t.id), "送った相手が書いても、担当の返事待ちは残る");
  assert.deepEqual(now(t.id), ["ai", DEV, "todo"]);
});

test("担当の AI が作業中でも、送り先の返事は、申し送りでなく人間への返事として残る", () => {
  const t = mk({ assigneeType: "ai", assigneeId: DEV });
  send(t.id, "店の番号を教えて", BIZ);
  claim(t.id, DEV);
  assert.ok(inbox(BIZ, t.id));
  addComment(t.id, "番号は1番です", `ai:${BIZ}`);
  const d = JSON.parse(getTaskActivity(t.id).find((a) => a.actor === `ai:${BIZ}` && a.action === "comment")!.detail!);
  assert.deepEqual([d.relay, d.kind, d.cross], [undefined, undefined, true]);
  assert.deepEqual(replyFrom(getTask(t.id)!), []);
  addComment(t.id, "手がかりです", `ai:${PRIV}`);
  const relay = JSON.parse(getTaskActivity(t.id).find((a) => a.actor === `ai:${PRIV}`)!.detail!);
  assert.equal(relay.relay, true, "送っていない AI の文は、今までどおり申し送り");
});

test("担当の AI あてに送った物には、印を付けない(今までの返信待ちに出る)", () => {
  const t = mk({ assigneeType: "ai", assigneeId: DEV });
  assert.deepEqual(send(t.id, "進みはどう?", DEV), { sentTo: "開発AI" });
  assert.equal(pendingSends(t.id).length, 0);
  assert.equal(inbox(DEV, t.id)!.detail!.sentByHuman, undefined);
  assert.equal(inbox(DEV, t.id)!.detail!.canStart, true);
});

test("2人の AI に続けて送ると、両方に届く。質問で返した時も、返した事に数える", () => {
  const t = mk();
  send(t.id, "寸法を調べて", BIZ);
  send(t.id, "色を決めて", PRIV);
  assert.ok(inbox(BIZ, t.id));
  assert.ok(inbox(PRIV, t.id));
  askQuestion(t.id, "どの棚ですか", ["上", "下"], `ai:${BIZ}`);
  assert.deepEqual(pendingSends(t.id).map((p) => p.to), [PRIV]);
});

// ---- 自分用の覚え書き ----

test("覚え書き: どの様子のタスクでも、AI を呼ばない。質問の答え・報告への返事にもならない", async () => {
  const mine = mk({ steps: ["このタスクのコメントに `始める` と書く"] });
  const ai = mk({ assigneeType: "ai", assigneeId: BIZ });
  const asked = mk({ assigneeType: "ai", assigneeId: BIZ });
  askQuestion(asked.id, "色は?", ["白", "黒"], `ai:${BIZ}`);
  const reported = mk({ assigneeType: "ai", assigneeId: BIZ });
  updateTask(reported.id, { status: "doing" }, `ai:${BIZ}`);
  completeTask(reported.id, REPORT, `ai:${BIZ}`);
  const finished = mk();
  done(finished);
  const gone = mk({ status: "archived" });
  for (const t of [mine, ai, asked, reported, finished, gone]) {
    const before = getTask(t.id)!;
    assert.deepEqual(await post(t.id, { text: "白", memo: true, continue: true, to: BIZ }), { status: 201, body: { ok: true, memo: true } });
    const after = getTask(t.id)!;
    assert.deepEqual([after.status, after.assigneeType, after.reportedAt, after.updatedAt], [before.status, before.assigneeType, before.reportedAt, before.updatedAt]);
    assert.equal(inbox(BIZ, t.id), undefined, before.status);
    assert.deepEqual(replyFrom(after), []);
  }
  assert.equal(buckets(BIZ).answered.length + buckets(BIZ).rejected.length, 0);
  assert.equal(getDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM questions WHERE answered_at IS NULL`)!.n, 1);
});

test("覚え書き: 書けるのは人間だけ。AI がタスクを開いた時は、あなたあてではないと分かる形で読める。探す時にも出る", async () => {
  const t = mk();
  assert.equal((await asAi(() => post(t.id, { text: "x", memo: true }, AS_AI))).status, 403);
  addMemo(t.id, "鍵は引き出しの中");
  const md = buildBriefing(t.id)!.markdown;
  assert.match(md, /人間の自分用の覚え書き\(あなたあてではない。返事はしない\)\n- 鍵は引き出しの中/);
  assert.deepEqual(listTasks({ q: "引き出し" }).map((x) => x.id), [t.id]);
  assert.equal(addMemo("no-such", "x"), false);
  assert.throws(() => addMemo(t.id, "  "));
});

test("覚え書き: 秘書が読む記録では、AI への頼みと取り違えない名前にする。「読みました」は混ぜない", async () => {
  const t = mk({ assigneeType: "ai", assigneeId: BIZ });
  addComment(t.id, "進みはどう?", "human");
  getDb().run(sql`INSERT OR REPLACE INTO ai_reads (task_id, actor, at) VALUES (${t.id}, ${`ai:${BIZ}`}, ${new Date(Date.now() + 1000).toISOString()})`);
  markReadOnly(t.id, `ai:${BIZ}`);
  const evening = () => eveningContext(new Date(), [{ task: getTask(t.id)!, score: 0, waits: null, behind: 0, today: false, daily: false }]);
  assert.match(evening(), /人間: 進みはどう\?/, "「読みました」でなく、人間の文が出る");
  addMemo(t.id, "鍵は引き出しの中");
  const stall = stallContext(new Date(), [{ task: getTask(t.id)!, line: "5日動いていない", turn: "ai", progress: { materials: 0 }, plan: null } as unknown as Stalled]);
  for (const text of [evening(), stall, (await runChatTool("get_task", { seq: t.seq })).content]) assert.match(text, /人間\(自分用の覚え書き\): 鍵は引き出しの中/);
  assert.doesNotMatch(stall, /読みました/);
});

// ---- 読みました ----

test("「読みました」: 返事待ちから消えるが、人間に知らせる返事にはしない。返事を待つ文が無い時は断る", () => {
  const t = mk();
  assert.throws(() => markReadOnly(t.id, `ai:${BIZ}`), /ありません/);
  send(t.id, "ありがとう", BIZ);
  assert.throws(() => markReadOnly(t.id, `ai:${DEV}`), /ありません|届いて/, "送り先でない AI は付けない");
});

test("「読みました」: 送り先の AI が付けると、一覧と返事待ちから消える。タスクは変わらない", () => {
  const t = mk();
  send(t.id, "ありがとう", BIZ);
  assert.equal(replyFrom(getTask(t.id)!)[0].name, "事業AI");
  inbox(BIZ, t.id);
  // 一覧で読んだ後に付ける(読まずに付けると断る。#879)
  getDb().run(sql`INSERT OR REPLACE INTO ai_reads (task_id, actor, at) VALUES (${t.id}, ${`ai:${BIZ}`}, ${new Date(Date.now() + 1000).toISOString()})`);
  assert.equal(markReadOnly(t.id, `ai:${BIZ}`), true);
  assert.equal(inbox(BIZ, t.id), undefined);
  assert.deepEqual(replyFrom(getTask(t.id)!), []);
  assert.deepEqual(now(t.id), ["human", null, "todo"]);
  assert.throws(() => markReadOnly(t.id, "human"), /AI が付けます/);
});

test("「読みました」: AI の担当のコメントにも付けられる。AI の画面では、返事の吹き出しにしない", () => {
  const t = mk({ assigneeType: "ai", assigneeId: BIZ });
  addComment(t.id, "了解", "human");
  getDb().run(sql`INSERT OR REPLACE INTO ai_reads (task_id, actor, at) VALUES (${t.id}, ${`ai:${BIZ}`}, ${new Date(Date.now() + 1000).toISOString()})`);
  markReadOnly(t.id, `ai:${BIZ}`);
  assert.equal(inbox(BIZ, t.id), undefined);
  const col = aiFeedColumn(BIZ, "事業AI");
  const th = col.threads.find((x) => x.task.id === t.id)!;
  assert.deepEqual(th.messages.map((m) => m.text), ["了解"]);
  assert.equal(th.started, true, "受け取り済み");
  assert.equal(col.waiting, null, "返事を待たせている物に数えない");
});

// ---- AI の画面 ----

test("AI の画面: 送った物は、担当や完了に関わらず、返すまで送り先の「AIの番」に出る", () => {
  const mine = mk();
  send(mine.id, "寸法を調べて", BIZ);
  const fin = mk();
  done(fin);
  send(fin.id, "色も直して", BIZ);
  const dev = mk({ assigneeType: "ai", assigneeId: DEV });
  send(dev.id, "店の番号を教えて", BIZ);
  const phase = (ai: string, id: string) => aiFeedColumn(ai, ai).threads.find((x) => x.task.id === id)?.phase;
  assert.deepEqual([phase(BIZ, mine.id), phase(BIZ, fin.id), phase(BIZ, dev.id)], ["ai", "ai", "ai"]);
  for (const t of [mine, fin, dev]) addComment(t.id, "返事です", `ai:${BIZ}`);
  assert.deepEqual([phase(BIZ, mine.id), phase(BIZ, fin.id), phase(BIZ, dev.id)], ["yours", "done", undefined]);
});

// ---- 画面に渡す物 ----

test("送り先の初めの値: 担当の AI → 前に送った相手 → 書いた AI・作った AI → 持ち場の AI", () => {
  const to = (t: Task) => sendInfo(getTask(t.id)!).ai;
  assert.equal(to(mk({ assigneeType: "ai", assigneeId: PRIV })), PRIV);
  assert.equal(to(mk({}, `ai:${PRIV}`)), PRIV, "作った AI");
  assert.equal(to(mk({ project: "my-todo-app" })), DEV);
  assert.equal(to(mk({ project: "private" })), PRIV);
  assert.equal(to(mk()), BIZ);
  const t = mk({ project: "private" });
  send(t.id, "調べて", DEV);
  assert.equal(to(t), DEV, "続けて書く時は、前に送った相手");
});

test("報告への返事の送り先は、担当が別の AI に変わっていても、報告した AI", () => {
  const t = mk({ assigneeType: "ai", assigneeId: BIZ });
  claim(t.id, BIZ);
  completeTask(t.id, REPORT, `ai:${BIZ}`);
  getDb().run(sql`UPDATE tasks SET assignee_id = ${DEV} WHERE id = ${t.id}`);
  assert.equal(sendInfo(getTask(t.id)!).ai, BIZ);
});

test("覚え書きを書いた物は、人間が進めた物と数える(秘書が「止まっている」と出さない)", () => {
  const t = mk();
  getDb().run(sql`UPDATE tasks SET created_at = '2026-01-01T00:00:00.000Z' WHERE id = ${t.id}`);
  const at = () => progressOf([getTask(t.id)!]).get(t.id)!.at;
  assert.equal(at(), "2026-01-01T00:00:00.000Z");
  addMemo(t.id, "板は届いた");
  assert.ok(at() > "2026-06-01");
});

test("送り先の初めの値: 質問した AI・報告した AI・作業中の AI がいれば、その AI", () => {
  const asked = mk({ assigneeType: "human" }, `ai:${PRIV}`);
  askQuestion(asked.id, "色は?", ["白"], `ai:${DEV}`);
  assert.equal(sendInfo(getTask(asked.id)!).ai, DEV);
  const held = mk({ steps: ["棚を外す"] });
  claim(held.id, DEV);
  assert.deepEqual([sendInfo(getTask(held.id)!).ai, sendInfo(getTask(held.id)!).holder], [DEV, DEV]);
  const rep = mk({ assigneeType: "ai", assigneeId: PRIV });
  updateTask(rep.id, { status: "doing" }, `ai:${PRIV}`);
  completeTask(rep.id, REPORT, `ai:${PRIV}`);
  assert.deepEqual([sendInfo(getTask(rep.id)!).ai, sendInfo(getTask(rep.id)!).holder], [PRIV, null]);
  reviewTask(rep.id, "reject", "もう少し", "human");
  assert.deepEqual(replyFrom(getTask(rep.id)!), [], "続けての依頼は、別の印で分かる");
});

test("口: 人間には送り先と返事待ちを返す。AI には返さない", async () => {
  const t = mk();
  await post(t.id, { text: "寸法を調べて", to: BIZ });
  const get = async (headers: Record<string, string> = {}) => (await (await GET(new NextRequest(`http://localhost/api/tasks/${t.id}`, { headers }), { params: Promise.resolve({ id: t.id }) })).json()) as { send?: { ai: string; waiting: { name: string }[] } };
  const v = (await get()).send!;
  assert.deepEqual([v.ai, v.waiting.map((w) => w.name)], [BIZ, ["事業AI"]]);
  assert.equal((await asAi(() => get(AS_AI))).send, undefined);
});

test("応答が切れた後の確かめ: 覚え書きも、送った文と同じに照合する", () => {
  assert.equal(isSentComment("鍵は引き出しの中", "鍵は引き出しの中"), true);
});

// ---- AI の口(MCP) ----

async function mcp(ai: string, name: string, args: Record<string, unknown>): Promise<{ isError?: boolean; text: string }> {
  return asAi(async () => {
    const res = await mcpRoute(
      new NextRequest("http://localhost/api/mcp", {
        method: "POST",
        headers: { authorization: "Bearer sk-1792", "x-actor-id": ai, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      })
    );
    const body = await res.text();
    const data = JSON.parse(body.includes("data:") ? body.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).filter(Boolean).pop()! : body);
    return { isError: data.result?.isError, text: data.result?.content?.[0]?.text ?? JSON.stringify(data.error) };
  });
}

test("MCP: 送った物に、始めると何が変わるかの案内が付く。mark_read で消え、claim_task で担当が変わる", async () => {
  const open = mk();
  const fin = mk();
  done(fin);
  const steps = mk({ steps: ["棚を外す"] });
  for (const t of [open, fin, steps]) send(t.id, "お願いします", BIZ);
  type Row = { task: { id: string }; hint?: string; onClaim?: string; sentByHuman?: boolean };
  const rows = async (tool: string) => {
    const v = JSON.parse((await mcp(BIZ, tool, {})).text) as { needsResponse?: Row[]; replies?: Row[] };
    return new Map((v.needsResponse ?? v.replies ?? []).map((r) => [r.task.id, r]));
  };
  const got = await rows("start_session");
  assert.deepEqual([got.get(open.id)?.onClaim, got.get(fin.id)?.onClaim, got.get(steps.id)?.onClaim], ["take", "reopen", undefined]);
  assert.match(got.get(open.id)!.hint!, /担当が人間からあなたに変わる/);
  assert.match(got.get(fin.id)!.hint!, /完了から戻り/);
  assert.match(got.get(steps.id)!.hint!, /担当と状態は変えません/);
  const next = await mcp(BIZ, "next_ai_tasks", {});
  assert.match(next.text, /mark_read/);
  const ok = await mcp(BIZ, "mark_read", { id: steps.id });
  assert.ok(!ok.isError, ok.text);
  assert.equal((await rows("start_session")).has(steps.id), false);
  assert.equal((await mcp(BIZ, "mark_read", { id: steps.id })).isError, true, "2回目は、待つ文が無いので断る");
  assert.ok(!(await mcp(BIZ, "claim_task", { task_id: open.id })).isError);
  assert.deepEqual(now(open.id), ["ai", BIZ, "todo"]);
});

test("MCP: 読まずに mark_read を呼ぶと断り、届いた文を返す(#879 と同じ)", async () => {
  const t = mk();
  send(t.id, "ありがとう。あと、色も見て", BIZ);
  const r = await mcp(BIZ, "mark_read", { id: t.id });
  assert.equal(r.isError, true);
  assert.match(r.text, /あと、色も見て/);
  assert.ok(inbox(BIZ, t.id), "一覧に残る");
});

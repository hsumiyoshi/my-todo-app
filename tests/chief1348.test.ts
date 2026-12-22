/**
 * #1348: 秘書長の作る順の3(振り分け・順番決め・催促)と、動画の3つの考え(今の詰まり・つつく・具体提案)。
 * 人間が質問621で決めた形: 今の詰まりは計画ごとに1つ(人間が1回押して決める)・つつくのは詰まりだけで24時間に1回まで・
 * 2回つついても動かなければ具体提案(秘書長の判断の札)・振り分けと順番の札(「秘書長が決めた」の印と「違う」)・
 * 10件のうち9件がそのままなら「任せますか」。
 * Claude API は偽のモデル(受付は setChatModelForTest、クローンは setCloneModelForTest)で受ける。本物には送らない
 */
import "./setup";
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { addComment, createTask, getTask, humanAwaitsReply, updateTask, ValidationError, type Task } from "../lib/tasks";
import { askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";
import { setPrerequisites } from "../lib/deps";
import { ASIDE_MORNING_HOUR, setAside } from "../lib/aside";
import { runningPlans, type RunningPlan } from "../lib/plans";
import { buildBriefing } from "../lib/briefing";
import { suggest } from "../lib/todayThree";
import { CHAT_TOOLS } from "../lib/chat/tools";
import { CHAT_SYSTEM } from "../lib/chat/prompt";
import { runChatTurn, setChatModelForTest, type ChatEvent, type ModelCall, type ModelReply } from "../lib/chat/turn";
import { chatView, conversationForTurn, dismissProposal, takeDecisions, taskFromProposal, type ChatItem } from "../lib/chat/store";
import { runReceptionTool } from "../lib/chat/chief";
import { listNotes } from "../lib/clone/store";
import { setCloneModelForTest, startButtonRun, proposeDue } from "../lib/clone/run";
import { CLONE_PROPOSE_SYSTEM } from "../lib/clone/prompt";
import { PROPOSE_NEXT, PROPOSE_TOOLS } from "../lib/clone/tools";
import { CHIEF_ACTOR, CHIEF_WHY_MAX, ORDER_ITEMS_MAX, PROPOSE_NEXT_MAX, PROPOSE_PICK_MAX } from "../lib/clone/chiefRules";
import { cloneState } from "../lib/clone/state";
import {
  activeBottlenecks,
  bottleneckCandidate,
  bottleneckOfTask,
  clearBottleneck,
  getBottleneck,
  movedSince,
  ownerOf,
  resolveFinished,
  setBottleneck,
} from "../lib/chief/bottleneck";
import {
  DUE_SOON_DAYS,
  humanNudgeLine,
  markNudgeWrong,
  missingOf,
  NUDGE_IDLE_MS,
  NUDGE_MAX_UNANSWERED,
  NUDGE_SPACING_MS,
  nudgeCounts,
  nudgeHold,
  nudgesOf,
  planTaskIds,
  runChiefNudges,
  unansweredNudges,
} from "../lib/chief/nudge";
import { familyMatter, modelTargets, PROPOSE_AFTER_NUDGES, proposeFamilyCards, proposeTargets, proposeWhat } from "../lib/chief/propose";
import {
  applyChiefCard,
  CHIEF_OFFER_USED,
  CHIEF_OFFER_WINDOW,
  chiefKindEnabled,
  chiefKindStats,
  differChiefCard,
  humanChoseAssignee,
  orderRefusal,
  routeRefusal,
  setChiefKind,
} from "../lib/chief/cards";
import { bottlenecksForAi, plansWithChief } from "../lib/chief/view";
import { chiefLog } from "../lib/chief/log";
import { runChiefHourly } from "../lib/chief/hourly";
import { bottleneckReasons } from "../lib/three/overview";
import { aiFamilyRoot } from "../lib/aliases";
import { POST as proposalPost } from "../app/api/chat/proposals/[id]/route";
import { POST as bottleneckPost } from "../app/api/chief/bottleneck/route";
import { POST as kindsPost } from "../app/api/chief/kinds/route";
import { POST as nudgePost } from "../app/api/chief/nudges/[id]/route";
import { GET as plansGet } from "../app/api/plans/route";
import { POST as runPost } from "../app/api/clone/run/route";

const BIZ = "claude-code:haruki";
const DEV = "claude-code:app-dev";
const USAGE = { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const reply = (content: unknown[], stop = "tool_use"): ModelReply => ({ content, stop_reason: stop, model: "claude-opus-5-6", usage: USAGE });
const text = (t: string) => ({ type: "text", text: t, citations: null });
const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });
const throwsWith = (fn: () => unknown, re: RegExp) => assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));

type Sent = { system: { text: string }[]; tools: { name: string }[]; messages: { role: string; content: { type: string; text?: string }[] }[] };
function fake(handler: (p: Sent, i: number) => ModelReply): { call: ModelCall; sent: Sent[] } {
  const sent: Sent[] = [];
  const call: ModelCall = async (params, on) => {
    const p = JSON.parse(JSON.stringify(params)) as Sent;
    sent.push(p);
    const r = handler(p, sent.length - 1);
    for (const b of r.content) if ((b as { type: string }).type === "text") on.text((b as { text: string }).text);
    return r;
  };
  return { call, sent };
}
const firstText = (p: Sent) => p.messages[0].content[0].text ?? "";

function reset() {
  const db = getDb();
  for (const t of ["chat_messages", "chat_proposals", "chat_conversations", "chat_usage", "clone_runs", "clone_kinds", "clone_notes", "clone_wants", "chief_bottlenecks", "chief_nudges", "ai_aside"])
    db.run(sql.raw(`DELETE FROM ${t}`));
  db.run(sql`UPDATE tasks SET status = 'archived' WHERE status <> 'archived'`);
  setChatModelForTest(null);
  setCloneModelForTest(null);
}

const req = (url: string, init: { method?: string; body?: unknown; ai?: boolean } = {}) =>
  new NextRequest(`http://localhost${url}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...(init.ai ? { authorization: "Bearer sk-1348", "x-actor-id": "claude-code:c1348" } : {}) },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
const params = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });
const card = (id: number, body: Record<string, unknown>, ai = false) => proposalPost(req(`/api/chat/proposals/${id}`, { method: "POST", body, ai }), params(id));
const withToken = async (fn: () => Promise<void>) => {
  process.env.API_TOKEN = "sk-1348";
  try {
    await fn();
  } finally {
    delete process.env.API_TOKEN;
  }
};
async function turn(t: string, now?: Date): Promise<ChatEvent[]> {
  const events: ChatEvent[] = [];
  await runChatTurn(t, (e) => events.push(e), now);
  return events;
}
/** 受付の話しかけを1回、偽のモデルで。道具を1回呼び、続けて文を返す */
async function turnWithTool(name: string, input: unknown, said = "振り分けて") {
  const f = fake((_p, i) => (i === 0 ? reply([use("t1", name, input)]) : reply([text("札を出しました。")], "end_turn")));
  setChatModelForTest(f.call);
  await turn(said);
  setChatModelForTest(null);
  return f;
}
const items = (): ChatItem[] => chatView().conversation?.items ?? [];
const lastCard = <K extends ChatItem["kind"]>(kind: K) => items().filter((i): i is Extract<ChatItem, { kind: K }> => i.kind === kind).at(-1)!;

const T0 = Date.now();
const at = (h: number) => new Date(T0 + h * 3_600_000);
/** その時刻に起きた事にして動かす(人間と AI の書き込みの時刻を、つついた後にする) */
function later<T>(h: number, fn: () => T): T {
  mock.timers.enable({ apis: ["Date"], now: at(h) });
  try {
    return fn();
  } finally {
    mock.timers.reset();
  }
}
let n = 0;

/** 題名の頭の【名前】の計画を作る。段は作った順 */
function makePlan(steps: { title: string; ai?: string | null; status?: string; project?: string; description?: string; acceptance?: string; steps?: string[]; due?: string }[]) {
  const label = `CB${++n}`;
  const tasks = steps.map((s) =>
    createTask(
      {
        title: `【${label}】${s.title}`,
        status: s.status ?? "todo",
        assigneeType: s.ai !== undefined ? "ai" : "human",
        ...(s.ai ? { assigneeId: s.ai } : {}),
        ...(s.project ? { project: s.project } : {}),
        ...(s.description ? { description: s.description } : {}),
        ...(s.acceptance ? { acceptance: s.acceptance } : {}),
        ...(s.steps ? { steps: s.steps } : {}),
        ...(s.due ? { dueDate: s.due } : {}),
      },
      "human"
    )
  );
  const plan = () => runningPlans().find((p) => p.key === `label:${label}`)!;
  return { key: `label:${label}`, label, tasks, plan };
}
const count = (t: string) => getDb().get<{ n: number }>(sql.raw(`SELECT count(*) AS n FROM ${t}`))!.n;

// ---- 表と道具 ----

test("表の形: 今の詰まり(計画ごとに active は1つ)と、つついた記録", () => {
  reset();
  const cols = (t: string) => getDb().all<{ name: string }>(sql.raw(`PRAGMA table_info(${t})`)).map((c) => c.name);
  for (const c of ["id", "plan_key", "plan_title", "task_id", "status", "set_at", "ended_at", "quiet_at"]) assert.ok(cols("chief_bottlenecks").includes(c), c);
  for (const c of ["id", "bottleneck_id", "task_id", "owner", "line", "missing", "at", "wrong_at"]) assert.ok(cols("chief_nudges").includes(c), c);
  getDb().run(sql`INSERT INTO chief_bottlenecks (plan_key, plan_title, task_id, set_at) VALUES ('label:X', 'X', 't1', '2026-12-11')`);
  assert.throws(() => getDb().run(sql`INSERT INTO chief_bottlenecks (plan_key, plan_title, task_id, set_at) VALUES ('label:X', 'X', 't2', '2026-12-11')`), "同じ計画に active は2つ置けない");
  getDb().run(sql`INSERT INTO chief_bottlenecks (plan_key, plan_title, task_id, status, set_at) VALUES ('label:X', 'X', 't3', 'cleared', '2026-12-11')`);
});

test("受付の道具: 振り分けと順番の札を足しても、名前の順・strict・省ける欄は増えない(今は23。#1510 で2つ足した)・道具は20まで。決まり文に秘書長の線を書いた", () => {
  type Schema = { properties?: Record<string, Schema>; required?: string[]; items?: Schema };
  const optional = (s: Schema): number =>
    Object.entries(s.properties ?? {}).reduce((acc, [k, p]) => acc + ((s.required ?? []).includes(k) ? 0 : 1) + optional(p), 0) + (s.items ? optional(s.items) : 0);
  const names = CHAT_TOOLS.map((t) => t.name);
  assert.deepEqual(names, [...names].sort());
  const strict = CHAT_TOOLS.filter((t) => (t as { strict?: boolean }).strict === true);
  assert.ok(strict.length <= 20, String(strict.length));
  assert.equal(
    strict.reduce((acc, t) => acc + optional(t.input_schema as unknown as Schema), 0),
    23
  );
  const tool = (nm: string) => CHAT_TOOLS.find((t) => t.name === nm) as unknown as { strict: boolean; description: string; input_schema: Schema };
  assert.deepEqual(tool("propose_route").input_schema.required, ["seq", "assignee", "why"]);
  assert.deepEqual(tool("propose_order").input_schema.required, ["items", "why"]);
  assert.deepEqual(tool("propose_order").input_schema.properties!.items.items!.required, ["seq", "priority"]);
  assert.deepEqual((tool("propose_route").input_schema.properties!.assignee as unknown as { enum: string[] }).enum, ["business", "private", "dev"], "人間には渡さない");
  for (const nm of ["propose_route", "propose_order"]) assert.equal(tool(nm).strict, true);
  for (const s of [
    "人間が担当を決めた物と、人間の Todo は渡さない",
    "人間の担当のタスクは入れない",
    "札には「秘書が決めた」の印が付く",
    "決める・外すのは人間だけ",
    "あなたは、反映の許可・送る・払う・予約・消す・片付けをしない。報告を選ばない。人間の担当のタスクを変えない",
  ])
    assert.ok(CHAT_SYSTEM.includes(s), s);
  assert.ok(!/haruki|ハルキ/i.test(CHAT_SYSTEM + JSON.stringify(CHAT_TOOLS) + CLONE_PROPOSE_SYSTEM));
  // 提案の回: 読む道具と propose_next(名前の順)。決まり文に、本人だけ・家族・しない事
  assert.ok(PROPOSE_TOOLS.some((t) => t.name === "propose_next"));
  assert.ok(!PROPOSE_TOOLS.some((t) => t.name === "propose_task" || t.name === "propose_route"), "書く道具は渡さない");
  assert.deepEqual(PROPOSE_NEXT.input_schema.required, ["pick", "next", "why"]);
  for (const s of ["pick は「家族に聞く」にする", "本人だけの事", "propose_next を1回だけ呼んで終わる", "本番に出す許可・送る・払う・予約・消す・片付けを、あなたがするとは書かない"])
    assert.ok(CLONE_PROPOSE_SYSTEM.includes(s), s);
  assert.equal(PROPOSE_PICK_MAX + "。次は ".length + PROPOSE_NEXT_MAX <= 120, true, "札の選ぶ物(120字)に収まる");
});

// ---- 今の詰まり ----

test("詰まりの候補: ほかの段が前提で待つ段(自分の前提が済んだ物を先に)。無ければ止まっている段の最初。どちらも無ければ無い", () => {
  reset();
  const p = makePlan([{ title: "仕様を決める" }, { title: "作る" }, { title: "出す" }]);
  const [a, b, c] = p.tasks;
  setPrerequisites(b.id, [a.id], "human");
  setPrerequisites(c.id, [b.id], "human");
  assert.equal(bottleneckCandidate(p.plan())!.id, a.id, "前提で待たれていて、自分の前提が済んだ段");
  assert.equal(bottleneckCandidate(p.plan(), a.id)!.id, b.id, "外した段の次は、待たれている段");
  // 前提の無い計画: 止まっている段(他者待ち)
  const q = makePlan([{ title: "見積もりを取る" }, { title: "返事を待つ" }]);
  updateTask(q.tasks[1].id, { waitingFor: "工務店" }, "human");
  assert.equal(bottleneckCandidate(q.plan())!.id, q.tasks[1].id);
  const r = makePlan([{ title: "読む" }, { title: "書く" }]);
  assert.equal(bottleneckCandidate(r.plan()), null);
  // 待たれている段が自分も前提を待つ時は、その前提の段(自分の前提が済んだ物)を先にする
  const s = makePlan([{ title: "作る" }, { title: "仕様を決める" }, { title: "出す" }]);
  setPrerequisites(s.tasks[0].id, [s.tasks[1].id], "human");
  setPrerequisites(s.tasks[2].id, [s.tasks[0].id], "human");
  assert.equal(bottleneckCandidate(s.plan())!.id, s.tasks[1].id, "段の順では「作る」が先でも、前提の済んだ「仕様を決める」");
});

test("詰まりを決める・外すのは人間だけ(AI の鍵は 403)。決め直すと前の物を外す。済んだ段は選べない", async () => {
  reset();
  const p = makePlan([{ title: "A" }, { title: "B" }, { title: "C", status: "done" }]);
  const [a, b, c] = p.tasks;
  const post = (body: unknown, ai = false) => bottleneckPost(req("/api/chief/bottleneck", { method: "POST", body, ai }));
  await withToken(async () => {
    assert.equal((await post({ action: "set", plan: p.key, task: a.id }, true)).status, 403);
    assert.equal(activeBottlenecks().length, 0);
    const r = await post({ action: "set", plan: p.key, task: a.id });
    assert.equal(r.status, 200);
    const first = ((await r.json()) as { bottleneck: { id: number; taskId: string; planTitle: string } }).bottleneck;
    assert.deepEqual([first.taskId, first.planTitle], [a.id, p.label]);
    // 同じ段なら、何も変えない
    assert.equal(((await (await post({ action: "set", plan: p.key, task: a.id })).json()) as { bottleneck: { id: number } }).bottleneck.id, first.id);
    // 決め直すと、前の物は cleared
    await post({ action: "set", plan: p.key, task: b.id });
    assert.equal(getBottleneck(first.id)!.status, "cleared");
    assert.equal(bottleneckOfTask(b.id)!.planKey, p.key);
    assert.equal((await post({ action: "set", plan: p.key, task: c.id })).status, 400, "済んだ段は選べない");
    assert.equal((await post({ action: "set", plan: "label:無い計画", task: a.id })).status, 400);
    assert.equal((await post({ action: "clear", plan: p.key }, true)).status, 403);
    assert.equal((await post({ action: "clear", plan: p.key })).status, 200);
    assert.equal(activeBottlenecks().length, 0);
    assert.equal((await post({ action: "clear", plan: p.key })).status, 400, "無い物は外せない");
    assert.equal((await post({ action: "nope", plan: p.key })).status, 400);
  });
  throwsWith(() => setBottleneck(p.key, "無いタスク"), /計画の段ではありません/);
});

test("解けたか: 詰まりのタスクが済んだ・片付いたら resolved にし、次の候補を「解けました」と出す。人間が外した計画には候補を出さない", async () => {
  reset();
  const p = makePlan([{ title: "A" }, { title: "B" }, { title: "C" }, { title: "D" }]);
  const [a, b, c, d] = p.tasks;
  setPrerequisites(b.id, [a.id], "human");
  setPrerequisites(c.id, [b.id], "human");
  let row = plansWithChief([p.plan()]).at(0)!.chief;
  assert.equal(row.bottleneck, null);
  assert.equal(row.candidate!.id, a.id, "決める前は候補");
  const neck = setBottleneck(p.key, a.id);
  row = plansWithChief([p.plan()]).at(0)!.chief;
  assert.equal(row.bottleneck!.taskId, a.id);
  assert.equal(row.candidate, null, "決めている間は候補を出さない");
  updateTask(a.id, { status: "done" }, "human");
  assert.equal(resolveFinished(), 1);
  assert.equal(getBottleneck(neck.id)!.status, "resolved");
  row = plansWithChief([p.plan()]).at(0)!.chief;
  assert.equal(row.bottleneck, null);
  assert.equal(row.resolved!.seq, a.seq, "前の詰まりが解けた事を出す");
  assert.equal(row.candidate!.id, b.id, "次の候補");
  // 片付けても解ける
  setBottleneck(p.key, b.id);
  updateTask(b.id, { status: "archived" }, "human");
  resolveFinished();
  assert.equal(activeBottlenecks().length, 0);
  // 人間が外したら、候補は出さない(段の一覧の「詰まりにする」で、また決められる)
  setBottleneck(p.key, c.id);
  updateTask(d.id, { waitingFor: "工務店" }, "human");
  assert.equal(bottleneckCandidate(p.plan(), c.id)!.id, d.id, "外した後も、候補になる段はある");
  clearBottleneck(p.key);
  row = plansWithChief([p.plan()]).at(0)!.chief;
  assert.deepEqual([row.bottleneck, row.candidate], [null, null]);
});

test("計画の口(GET /api/plans): 計画ごとに chief を返す。AI の鍵でも読める(決めるのは人間だけ)", async () => {
  reset();
  const p = makePlan([{ title: "A", ai: BIZ }, { title: "B" }]);
  setBottleneck(p.key, p.tasks[0].id);
  await withToken(async () => {
    const r = await plansGet(req("/api/plans", { ai: true }));
    assert.equal(r.status, 200);
    const plan = ((await r.json()) as { plans: (RunningPlan & { chief: { bottleneck: { taskId: string; owner: string } } })[] }).plans.find((x) => x.key === p.key)!;
    assert.deepEqual([plan.chief.bottleneck.taskId, plan.chief.bottleneck.owner], [p.tasks[0].id, "ai"]);
  });
});

test("AI が読む: get_briefing の1行・start_session の自分の担当の詰まり(つついた回数つき)。ほかの AI の詰まりは載せない", () => {
  reset();
  const p = makePlan([{ title: "事業の段", ai: BIZ }, { title: "開発の段", ai: DEV }]);
  setBottleneck(p.key, p.tasks[0].id, at(0));
  assert.ok(buildBriefing(p.tasks[0].id)!.markdown.includes(`このタスクは、計画「${p.label}」の今の詰まりです(人間が決めた)`));
  assert.ok(!buildBriefing(p.tasks[1].id)!.markdown.includes("今の詰まり"));
  assert.deepEqual(bottlenecksForAi(`ai:${BIZ}`, aiFamilyRoot), [{ seq: p.tasks[0].seq, title: p.tasks[0].title, plan: p.label }]);
  assert.deepEqual(bottlenecksForAi(`ai:${BIZ}-work`, aiFamilyRoot).length, 1, "作業用の子は受付の親に数える");
  assert.deepEqual(bottlenecksForAi(`ai:${DEV}`, aiFamilyRoot), []);
  runChiefNudges(at(25));
  assert.equal(bottlenecksForAi(`ai:${BIZ}`, aiFamilyRoot)[0].asked, 1);
  // 秘書長のコメントは、人間のコメントではないと書いて渡す
  assert.ok(buildBriefing(p.tasks[0].id)!.markdown.includes("### [秘書(人間のコメントではない。聞かれた事は add_comment で返す)]"));
});

// ---- つつく ----

test("つつく(AI の番): 24時間動かないと、秘書長がタスクにコメント(actor chief)。人間のコメントにも AI の返事にも数えない。24時間に1回まで", () => {
  reset();
  const p = makePlan([{ title: "調べる", ai: BIZ, due: at(24).toLocaleDateString("sv-SE") }, { title: "まとめる" }]);
  const t = p.tasks[0];
  const b = setBottleneck(p.key, t.id, at(0));
  assert.equal(runChiefNudges(at(23)).length, 0, "決めてから24時間は、つつかない");
  assert.equal(nudgeHold(b, getTask(t.id), [t.id], at(23)), "24時間の内に動いた");
  // つついた時刻に書いた事にする(秘書長のコメントの時刻を、つついた時刻にそろえる)
  const done = later(25, () => runChiefNudges(at(25)));
  assert.equal(done.length, 1);
  assert.equal(done[0].owner, "ai");
  assert.deepEqual(done[0].missing, ["due", "acceptance"], "期限が2日の内・終わりの条件が無い");
  assert.ok(done[0].line.startsWith("止まって 1日・期限"), done[0].line);
  const c = getDb().get<{ actor: string; detail: string }>(sql`SELECT actor, detail FROM activity_log WHERE task_id = ${t.id} AND action = 'comment' ORDER BY id DESC LIMIT 1`)!;
  assert.equal(c.actor, CHIEF_ACTOR);
  const d = JSON.parse(c.detail) as { text: string; kind: string; chief: boolean };
  assert.deepEqual([d.kind, d.chief], ["note", true]);
  assert.ok(d.text.startsWith("秘書より(人間のコメントではありません)"), d.text);
  assert.ok(d.text.includes(`#${t.seq}「${t.title}」は、計画「${p.label}」の今の詰まりです`));
  assert.ok(d.text.includes("足りない物: 期限") && d.text.includes("終わりの条件が無い"));
  assert.equal(humanNudgeLine(b, getTask(t.id), at(25)), null, "AI の番では、人間の1行を出さない");
  // 人間のコメントに数えない(AI の返事待ちにも、通知の元にもしない)
  assert.equal(humanAwaitsReply(t.id), false);
  assert.ok(!sessionView(`ai:${BIZ}`).buckets.needsResponse.some((v) => v.id === t.id), "返信待ちの欄に出さない");
  // 24時間に1回まで
  assert.equal(runChiefNudges(at(30)).length, 0);
  assert.equal(later(50, () => runChiefNudges(at(50))).length, 1, "24時間たてば、もう一度");
  assert.equal(unansweredNudges(b).length, 2, "秘書長のコメントは、動いた事に数えない");
  // AI が返すと(動くと)、答えの無いつつきは0に戻る
  later(50.5, () => addComment(t.id, "明日、A 社に聞きます", `ai:${BIZ}`));
  assert.equal(unansweredNudges(b).length, 0);
  assert.equal(nudgeHold(b, getTask(t.id), [t.id], at(51)), "24時間の内につついた");
  assert.equal(NUDGE_SPACING_MS, 24 * 3_600_000);
  assert.equal(NUDGE_IDLE_MS, 24 * 3_600_000);
  // 前から動いていないタスクでも、詰まりに決めてから24時間はつつかない(決めた時刻から数える)
  const old = makePlan([{ title: "古い段", ai: BIZ }, { title: "次" }]);
  const ob = setBottleneck(old.key, old.tasks[0].id, at(200));
  assert.equal(movedSince(ob), at(200).toISOString());
  assert.equal(nudgeHold(ob, getTask(old.tasks[0].id), [], at(210)), "24時間の内に動いた");
  // 通知は送らない(通知の記録が増えない)
  assert.equal(count("push_pending"), 0);
});

test("つつく(人間の番): 通知もコメントも出さず、計画の行と今日の3つに「止まって N日・資料が無い」の1行を出す", () => {
  reset();
  const p = makePlan([{ title: "書類を集める" }, { title: "出す" }]);
  const t = p.tasks[0];
  const b = setBottleneck(p.key, t.id, at(0));
  const comments = () => getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM activity_log WHERE task_id = ${t.id} AND action = 'comment'`)!.n;
  const before = comments();
  assert.equal(humanNudgeLine(b, getTask(t.id), at(1)), null, "つつく前は出さない");
  const done = runChiefNudges(at(49));
  assert.equal(done[0].owner, "human");
  assert.equal(comments(), before, "人間の番ではコメントを書かない");
  assert.deepEqual(done[0].missing, ["material"]);
  assert.equal(done[0].line, "止まって 2日・資料が無い");
  assert.equal(humanNudgeLine(b, getTask(t.id), at(49)), "止まって 2日・資料が無い");
  // 今日の3つ: 今の詰まりを先に、つつきの1行を理由に
  assert.equal(bottleneckReasons(at(49))[t.id], "今の詰まり・止まって 2日・資料が無い");
  const three = suggest(
    [
      { id: "x", seq: 1, title: "締切の物", status: "todo", assigneeType: "human", waitingFor: null, dueDate: "2000-01-01", scheduledDate: null, timeBlockStart: null, priority: null, createdAt: "2026-01-01" },
      { id: t.id, seq: t.seq, title: t.title, status: "todo", assigneeType: "human", waitingFor: null, dueDate: null, scheduledDate: null, timeBlockStart: null, priority: null, createdAt: "2026-01-02" },
    ],
    { date: "2026-12-11", leftover: [], weekGoals: [], dumps: [], categoryOf: () => null, bottlenecks: { [t.id]: "今の詰まり" } }
  );
  assert.deepEqual([three.picks[0].taskId, three.picks[0].reason], [t.id, "今の詰まり"], "締切の物より先");
  // 資料(手順・リンク)があれば、資料は足りている
  later(49.5, () => updateTask(t.id, { steps: ["役所で住民票を取る"] }, "human"));
  assert.deepEqual(missingOf(getTask(t.id)!).map((m) => m.key), []);
  // 人間が動いたら、1行は消える
  assert.equal(humanNudgeLine(b, getTask(t.id), at(50)), null);
  // AI の質問に答えるのを待つ AI の段は、人間の番
  assert.equal(ownerOf({ status: "waiting", assigneeType: "ai" }), "human");
  assert.equal(ownerOf({ status: "doing", assigneeType: "ai", reportedAt: "x" }), "human");
  assert.equal(ownerOf({ status: "todo", assigneeType: "ai" }), "ai");
  assert.equal(ownerOf({ status: "backlog", assigneeType: "ai" }), "human", "AI へ出していない物は、人間が出す番");
  assert.equal(ownerOf({ status: "inbox", assigneeType: "ai" }), "human");
  assert.equal(ownerOf({ status: "doing", assigneeType: "human" }), "human");
  assert.equal(DUE_SOON_DAYS, 2);
  // 期限: 過ぎた・2日の内は入れる。3日先は入れない。期限が無ければ予定日で見る
  const base = { id: "x", assigneeType: "ai", steps: [], links: [], acceptance: "済んだら報告", scheduledDate: null };
  assert.deepEqual(missingOf({ ...base, dueDate: "2026-12-13" }, "2026-12-11").map((m) => m.label), ["期限 12/13"]);
  assert.deepEqual(missingOf({ ...base, dueDate: "2026-12-14" }, "2026-12-11"), []);
  assert.deepEqual(missingOf({ ...base, dueDate: "2026-12-10" }, "2026-12-11").map((m) => m.label), ["期限 12/10 を過ぎた"]);
  assert.deepEqual(missingOf({ ...base, dueDate: null, scheduledDate: "2026-12-12" }, "2026-12-11").map((m) => m.label), ["予定日 12/12"]);
});

test("つつかない時: 趣味の計画(#1339。段の1つでも)・他者待ち・「あとで」・待ちにした・本人だけの質問・「違う」と言われた詰まり", () => {
  reset();
  const plans: { key: string; t: Task; why: string }[] = [];
  const hobby = makePlan([{ title: "模型を作る", project: "hobby" }, { title: "塗る" }]);
  plans.push({ key: hobby.key, t: hobby.tasks[0], why: "趣味の計画(#1339)" });
  const hobbySib = makePlan([{ title: "道具を選ぶ" }, { title: "組む", project: "hobby" }]);
  plans.push({ key: hobbySib.key, t: hobbySib.tasks[0], why: "趣味の計画(#1339)" });
  const waiting = makePlan([{ title: "返事を待つ" }, { title: "決める" }]);
  updateTask(waiting.tasks[0].id, { waitingFor: "管理会社" }, "human");
  plans.push({ key: waiting.key, t: waiting.tasks[0], why: "他者待ち" });
  const aside = makePlan([{ title: "あとで見る", ai: BIZ, status: "doing" }, { title: "次" }]);
  plans.push({ key: aside.key, t: aside.tasks[0], why: "「あとで」にしまってある" });
  const pre = makePlan([{ title: "前提を待つ" }, { title: "次" }]);
  const proc = createTask({ title: "手続きが済む", status: "todo" }, "human");
  setPrerequisites(pre.tasks[0].id, [proc.id], "human");
  plans.push({ key: pre.key, t: pre.tasks[0], why: "待ちにしてある(前提が済んでいない)" });
  const only = makePlan([{ title: "本人が決める", ai: BIZ }, { title: "次" }]);
  askQuestion(only.tasks[0].id, "どちらの口座から払いますか", ["A", "B"], `ai:${BIZ}`, { humanOnly: true });
  plans.push({ key: only.key, t: only.tasks[0], why: "本人だけの質問がある" });
  for (const x of plans) setBottleneck(x.key, x.t.id, at(0));
  // しまった時刻と確かめる時刻の間に、朝の切れ目(ASIDE_MORNING_HOUR)を挟まない。
  // 前は 24.5時間後にしまっていたので、テストを UTC 6:00〜6:30 に流すと、確かめる前に朝7時で切れて落ちた
  const morning = new Date(at(25));
  morning.setHours(ASIDE_MORNING_HOUR, 0, 0, 0);
  if (morning.getTime() > at(25).getTime()) morning.setDate(morning.getDate() - 1);
  setAside(aside.tasks[0].id, "human", Math.max(at(24.5).getTime(), morning.getTime()));
  const all = runningPlans();
  for (const x of plans) {
    const b = bottleneckOfTask(x.t.id)!;
    assert.equal(nudgeHold(b, getTask(x.t.id), planTaskIds(b, all), at(25)), x.why, x.t.title);
  }
  assert.equal(runChiefNudges(at(25)).length, 0);
  // 「違う」と言われた詰まりは、もうつつかない
  const q = makePlan([{ title: "ふつうの段", ai: BIZ }, { title: "次" }]);
  const b = setBottleneck(q.key, q.tasks[0].id, at(0));
  const [nudge] = runChiefNudges(at(25));
  assert.equal(nudge.bottleneckId, b.id);
  const wrong = markNudgeWrong(nudge.id, at(26));
  assert.ok(wrong.wrongAt);
  assert.ok(getBottleneck(b.id)!.quietAt);
  throwsWith(() => markNudgeWrong(nudge.id), /もう「違う」を押してあります/);
  assert.equal(nudgeHold(getBottleneck(b.id)!, getTask(q.tasks[0].id), [], at(60)), "人間が「違う」と言った詰まり");
  assert.ok(!runChiefNudges(at(60)).some((x) => x.bottleneckId === b.id));
});

test("つつく: 答えの無いつつきが3つたまったら、動くまでつつかない(コメントで埋めない)。つついた数を数える", () => {
  reset();
  const p = makePlan([{ title: "止まった段", ai: BIZ, acceptance: "報告がある" }, { title: "次" }]);
  const b = setBottleneck(p.key, p.tasks[0].id, at(0));
  for (const h of [25, 50, 75, 100, 125]) runChiefNudges(at(h));
  assert.equal(NUDGE_MAX_UNANSWERED, 3);
  assert.equal(nudgesOf(b.id).length, 3);
  assert.equal(nudgeHold(b, getTask(p.tasks[0].id), [], at(150)), "答えの無いつつきが3つたまった");
  assert.deepEqual(nudgeCounts(at(130)), { total: 3, ai: 3, human: 0, week: 3 });
  // つつきの「違う」は人間だけ(AI の鍵は 403)
  return withToken(async () => {
    const id = nudgesOf(b.id)[0].id;
    assert.equal((await nudgePost(req(`/api/chief/nudges/${id}`, { method: "POST", body: { action: "wrong" }, ai: true }), params(id))).status, 403);
    assert.equal((await nudgePost(req(`/api/chief/nudges/${id}`, { method: "POST", body: { action: "nope" } }), params(id))).status, 400);
    assert.equal((await nudgePost(req(`/api/chief/nudges/${id}`, { method: "POST", body: { action: "wrong" } }), params(id))).status, 200);
    assert.equal((await nudgePost(req(`/api/chief/nudges/${id}`, { method: "POST", body: { action: "wrong" } }), params(id))).status, 400, "2回目は断る");
  });
});

// ---- 具体提案 ----

async function proposeRun(input: unknown, now: Date) {
  const f = fake(() => reply([use("p1", "propose_next", input)]));
  setCloneModelForTest(f.call);
  const { run, done } = startButtonRun(now, "propose");
  const out = run.status === "running" ? await done : run;
  setCloneModelForTest(null);
  return { run: out, sent: f.sent };
}

test("具体提案: 2回つついても動かない詰まりに、秘書長の判断の札(「A。次は B」)を受付の窓に出す。動くまで2枚目は出さない", async () => {
  reset();
  const p = makePlan([{ title: "見積もりを集める", ai: BIZ, description: "2社から取る" }, { title: "決める" }]);
  const t = p.tasks[0];
  const b = setBottleneck(p.key, t.id, at(0));
  runChiefNudges(at(25));
  assert.equal(proposeTargets(at(26)).length, 0, "1回では出さない");
  runChiefNudges(at(50));
  assert.equal(PROPOSE_AFTER_NUDGES, 2);
  assert.equal(modelTargets(at(51)).length, 1);
  assert.equal(proposeDue(at(51)), true);
  const { run, sent } = await proposeRun({ pick: "A 社に絞る", next: "事業AI が A 社に問い合わせ文を下書きする", why: "#12 のコメント" }, at(51));
  assert.equal(run.status, "ok", run.error ?? "");
  assert.equal(run.kind, "propose");
  const first = firstText(sent[0]);
  for (const s of ["今の詰まりへ、具体的な提案を1つ作る回です", `計画「${p.label}」の #${t.seq}`, "答えの無いつつき: 2回", "2社から取る", "## 計画の段", "← 今の詰まり"]) assert.ok(first.includes(s), s);
  assert.equal(sent[0].system[0].text, CLONE_PROPOSE_SYSTEM);
  const c = lastCard("judgment");
  assert.deepEqual([c.what, c.pick, c.why, c.chief?.id], [proposeWhat(t), "A 社に絞る。次は 事業AI が A 社に問い合わせ文を下書きする", "#12 のコメント", t.id]);
  assert.equal(proposeTargets(at(52)).length, 0, "答える前は、2枚目を出さない");
  assert.equal(plansWithChief([p.plan()])[0].chief.bottleneck!.proposalId, c.id, "計画の行から札へ行ける");
  // 受付には、次の話しかけの【アプリ】の文で1回だけ伝える
  const f = fake(() => reply([text("はい。")], "end_turn"));
  setChatModelForTest(f.call);
  await turn("この札は?");
  await turn("ありがとう");
  setChatModelForTest(null);
  const apps = f.sent.map((s) => s.messages.filter((m) => m.role === "user").at(-1)!.content[0].text ?? "");
  assert.ok(apps[0].includes("窓の外で、今の詰まりへの判断の札を出しました"), apps[0]);
  assert.ok(!apps[1].includes("窓の外で、今の詰まり"), "2回目は伝えない");
  // 人間が答えると、判断の答えとして伝える。札は何も変えない
  assert.equal((await card(c.id, { action: "agree" })).status, 200);
  assert.equal(getTask(t.id)!.assigneeId, BIZ);
  assert.ok(takeDecisions(chatView().conversation!.id).some((l) => l.includes("「そのとおり」と答えました")));
  // 答えた後も、動くまでは出さない。動いた後に2回つつくと、また出せる
  assert.equal(proposeTargets(at(60)).length, 0);
  assert.equal(lastCard("judgment").chief?.id, t.id, "答えた後も、秘書長の札の印は残る");
  later(61, () => addComment(t.id, "A 社に聞きます", `ai:${BIZ}`));
  for (const h of [100, 125]) runChiefNudges(at(h));
  assert.equal(proposeTargets(at(126)).length, 1);
  assert.equal(b.id, proposeTargets(at(126))[0].b.id);
});

test("具体提案: 形の違う答え(お金の額・秘密・2行・長さ)は断って出し直させる。提案する詰まりが無ければ Claude API を呼ばない", async () => {
  reset();
  const none = await proposeRun({ pick: "x", next: "y", why: "z" }, at(1));
  assert.equal(none.run.status, "ok");
  assert.equal(none.sent.length, 0, "呼ばない");
  assert.ok((none.run.summary ?? "").includes("提案する詰まりはありませんでした"));
  const p = makePlan([{ title: "段", ai: BIZ }, { title: "次" }]);
  setBottleneck(p.key, p.tasks[0].id, at(0));
  runChiefNudges(at(25));
  runChiefNudges(at(50));
  const answers = [
    { pick: "3万円の方にする", next: "頼む", why: "訳" },
    { pick: "パスワード: hunter22 を使う", next: "頼む", why: "訳" },
    { pick: "A\nB", next: "頼む", why: "訳" },
    { pick: "あ".repeat(PROPOSE_PICK_MAX + 1), next: "頼む", why: "訳" },
    { pick: "A にする", next: "い".repeat(PROPOSE_NEXT_MAX + 1), why: "訳" },
    { pick: "A にする。", next: "事業AI に頼む。", why: "訳" },
  ];
  const f = fake((_p, i) => reply([use(`p${i}`, "propose_next", answers[i])]));
  setCloneModelForTest(f.call);
  const { run, done } = startButtonRun(at(51), "propose");
  const out = run.status === "running" ? await done : run;
  setCloneModelForTest(null);
  assert.equal(out.status, "ok", out.error ?? "");
  assert.equal(f.sent.length, answers.length);
  const results = f.sent.slice(1).map((s) => JSON.stringify(s.messages.at(-1)!.content));
  assert.ok(results[0].includes("お金の額"), results[0]);
  assert.ok(results[1].includes("パスワード"), results[1]);
  assert.ok(results[2].includes("1行"), results[2]);
  assert.ok(results[3].includes(`${PROPOSE_PICK_MAX}字まで`), results[3]);
  assert.ok(results[4].includes(`${PROPOSE_NEXT_MAX}字まで`), results[4]);
  assert.equal(lastCard("judgment").pick, "A にする。次は 事業AI に頼む", "終わりの句点はそろえる");
  // 答えていない札がある間は、動いた後でも2枚目を出さない
  later(60, () => addComment(p.tasks[0].id, "進めます", `ai:${BIZ}`));
  runChiefNudges(at(85));
  runChiefNudges(at(110));
  assert.equal(unansweredNudges(activeBottlenecks()[0]).length, 2);
  assert.equal(proposeTargets(at(111)).length, 0);
  // 口: 人間だけ
  await withToken(async () => {
    assert.equal((await runPost(req("/api/clone/run", { method: "POST", body: { kind: "propose" }, ai: true }))).status, 403);
  });
});

test("具体提案: 家族の事は Claude API を呼ばずに「家族に聞く」の札(#1339)。趣味・本人だけの詰まりには出さない", async () => {
  reset();
  const fam = makePlan([{ title: "妻と旅行の宿を決める", ai: BIZ }, { title: "予約" }]);
  const hob = makePlan([{ title: "模型", ai: BIZ, project: "hobby" }, { title: "塗る" }]);
  const only = makePlan([{ title: "口座を決める", ai: BIZ }, { title: "次" }]);
  for (const x of [fam, hob, only]) setBottleneck(x.key, x.tasks[0].id, at(0));
  assert.equal(familyMatter(fam.tasks[0]), true);
  assert.equal(familyMatter({ title: "工夫して大丈夫か確かめる", description: null }), false, "「夫」1字では見ない");
  runChiefNudges(at(25));
  askQuestion(only.tasks[0].id, "どちらの口座にしますか", ["A", "B"], `ai:${BIZ}`, { humanOnly: true });
  runChiefNudges(at(50));
  const targets = proposeTargets(at(51));
  assert.deepEqual(
    targets.map((t) => [t.task.id, t.family]),
    [[fam.tasks[0].id, true]],
    "趣味と本人だけは入らない"
  );
  assert.equal(modelTargets(at(51)).length, 0, "家族の事は Claude API に回さない");
  const ids = proposeFamilyCards(at(51));
  assert.equal(ids.length, 1);
  const c = lastCard("judgment");
  assert.deepEqual([c.pick, c.why], ["家族に聞く", "家族と決める事は、秘書が代わりに決めない(#1339)"]);
  assert.equal(proposeFamilyCards(at(52)).length, 0, "同じ詰まりに2枚出さない");
  // 毎時の仕事は、つつきと家族の札だけ(Claude API は使わない)
  const hourly = runChiefHourly(at(80));
  assert.equal(hourly.family, 0);
});

test("秘書長の札は、話が替わっても新しい話へ移す(閉じた話に残すと消える)", async () => {
  reset();
  const f = fake(() => reply([text("はい。")], "end_turn"));
  setChatModelForTest(f.call);
  await turn("こんにちは", at(0));
  setChatModelForTest(null);
  const old = chatView().conversation!.id;
  const p = makePlan([{ title: "段", ai: BIZ }, { title: "次" }]);
  setBottleneck(p.key, p.tasks[0].id, at(0));
  runChiefNudges(at(25));
  runChiefNudges(at(50));
  await proposeRun({ pick: "A", next: "B", why: "C" }, at(51));
  const id = lastCard("judgment").id;
  const next = conversationForTurn(at(60));
  assert.equal(next.rolled, "idle");
  assert.notEqual(next.id, old);
  assert.equal(getDb().get<{ c: number }>(sql`SELECT conversation_id AS c FROM chat_proposals WHERE id = ${id}`)!.c, next.id);
  assert.equal(lastCard("judgment").id, id, "新しい話に出る");
});

// ---- 振り分けと順番の札 ----

test("振り分けの札: Inbox の物(人間が担当を決めていない)と、担当の AI が決まっていない物だけ。人間が決めた物・人間の Todo・名指しの物は断る", async () => {
  reset();
  const inbox = createTask({ title: "CB 振り分け Inbox", status: "inbox" }, "human");
  const pool = createTask({ title: "CB 振り分け 共有", status: "todo", assigneeType: "ai" }, "human");
  const todo = createTask({ title: "CB 振り分け 人間の Todo", status: "todo" }, "human");
  const chosen = createTask({ title: "CB 振り分け 人間が決めた", status: "inbox", assigneeType: "ai", assigneeId: BIZ }, "human");
  updateTask(chosen.id, { assigneeType: "human", assigneeId: "" }, "human");
  const named = createTask({ title: "CB 振り分け 名指し", status: "todo", assigneeType: "ai", assigneeId: DEV }, "human");
  assert.equal(humanChoseAssignee(chosen.id), true);
  assert.equal(humanChoseAssignee(inbox.id), false);
  assert.equal(routeRefusal(getTask(inbox.id)), null);
  assert.equal(routeRefusal(getTask(pool.id)), null);
  assert.equal(routeRefusal(getTask(todo.id)), "人間の担当のタスクです(Inbox の物だけを振り分けます)");
  assert.equal(routeRefusal(getTask(chosen.id)), "人間が担当を決めたタスクです");
  assert.equal(routeRefusal(getTask(named.id)), "担当の AI が、もう決まっています");
  assert.equal(routeRefusal(null), "タスクが見つかりません");
  const r = await runReceptionTool("propose_route", { seq: todo.seq, assignee: "business", why: "訳" });
  assert.equal(r.isError, true);
  assert.ok(r.content.includes("人間の担当のタスクです"));
  for (const bad of [
    { seq: inbox.seq, assignee: "human", why: "訳" },
    { seq: inbox.seq, assignee: "business", why: "1行目\n2行目" },
    { seq: inbox.seq, assignee: "business", why: "あ".repeat(CHIEF_WHY_MAX + 1) },
    { seq: inbox.seq, assignee: "business", why: "1万円かかる" },
  ])
    assert.equal((await runReceptionTool("propose_route", bad)).isError, true, JSON.stringify(bad));
  const ok = await runReceptionTool("propose_route", { seq: inbox.seq, assignee: "business", why: "会社の調べ物" });
  assert.equal(ok.isError, false, ok.content);
  assert.equal(ok.route!.to, "business");
  assert.ok(ok.content.includes("まだ渡していません"));
});

test("振り分けの札: 押すと人間の操作で渡す(Inbox は Todo へ)。渡す先を変えると edited。「違う」は渡さず、書いた文を覚える。外せない", async () => {
  reset();
  const a = createTask({ title: "CB 調べ物", status: "inbox" }, "human");
  await turnWithTool("propose_route", { seq: a.seq, assignee: "business", why: "会社の調べ物" });
  const c = lastCard("route");
  assert.deepEqual([c.seq, c.to, c.outcome, c.why], [a.seq, "business", null, "会社の調べ物"]);
  assert.deepEqual(
    c.choices.map((x) => x.to),
    ["business", "private", "dev"]
  );
  throwsWith(() => dismissProposal(c.id), /秘書の札は外せません/);
  throwsWith(() => taskFromProposal(c.id), /秘書の札です/);
  await withToken(async () => {
    assert.equal((await card(c.id, { action: "apply" }, true)).status, 403, "AI の鍵は断る");
  });
  assert.equal(getTask(a.id)!.assigneeType, "human", "押すまでは渡さない");
  const r = await card(c.id, { action: "apply", to: "dev" });
  assert.equal(r.status, 200);
  const t = getTask(a.id)!;
  assert.deepEqual([t.assigneeType, t.assigneeId, t.status], ["ai", DEV, "todo"]);
  assert.equal(lastCard("route").outcome, "edited");
  const log = getDb().get<{ actor: string }>(sql`SELECT actor FROM activity_log WHERE task_id = ${a.id} AND action = 'update' ORDER BY id DESC LIMIT 1`)!;
  assert.equal(log.actor, "human", "押したのは人間");
  assert.equal((await card(c.id, { action: "differ" })).status, 400, "答えた札に「違う」は送れない");
  // そのまま当てると used。「違う」は渡さずに閉じ、書いた文を覚える
  const b = createTask({ title: "CB 家の調べ物", status: "inbox" }, "human");
  const fb = await turnWithTool("propose_route", { seq: b.seq, assignee: "private", why: "暮らしの事" });
  const c2 = lastCard("route");
  assert.equal((await card(c2.id, { action: "differ", text: "家の調べ物は自分でやる" })).status, 200);
  assert.equal(getTask(b.id)!.assigneeType, "human");
  assert.deepEqual([lastCard("route").outcome, lastCard("route").answer], ["differed", "家の調べ物は自分でやる"]);
  assert.ok(listNotes("adopted").some((x) => x.text === "家の調べ物は自分でやる" && x.source === "judgment"));
  assert.equal((await card(c2.id, { action: "apply" })).status, 400, "「違う」と答えた札は当てない");
  const d = createTask({ title: "CB 開発の物", status: "inbox" }, "human");
  const fd = await turnWithTool("propose_route", { seq: d.seq, assignee: "dev", why: "アプリの直し" });
  assert.equal((await card(lastCard("route").id, { action: "apply" })).status, 200);
  assert.equal(lastCard("route").outcome, "used");
  // 受付には、次の話しかけの【アプリ】の文で伝える
  const app = (f: { sent: Sent[] }) => f.sent[0].messages.filter((m) => m.role === "user").at(-1)!.content[0].text ?? "";
  assert.ok(app(fb).includes("人間が渡す先を") && app(fb).includes("変えて渡しました"), app(fb));
  assert.ok(app(fd).includes("人間が「違う」と答えました(渡していません)"), app(fd));
  assert.ok(takeDecisions(chatView().conversation!.id).some((l) => l.includes("人間が押して渡しました")));
});

test("順番の札: AI の担当の物だけ。押すと優先度を変える(人間の操作)。AI の担当でなくなった行は飛ばす", async () => {
  reset();
  const a = createTask({ title: "CB 順番 A", status: "todo", assigneeType: "ai", assigneeId: BIZ, priority: 3 }, "human");
  const b = createTask({ title: "CB 順番 B", status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  const mine = createTask({ title: "CB 順番 人間", status: "todo" }, "human");
  assert.equal(orderRefusal(getTask(mine.id)), "人間の担当のタスクです(順番は AI の担当の物だけ)");
  assert.equal(orderRefusal(getTask(a.id)), null);
  const refuse = await runReceptionTool("propose_order", { items: [{ seq: a.seq, priority: 0 }, { seq: mine.seq, priority: 1 }], why: "訳" });
  assert.equal(refuse.isError, true);
  assert.ok(refuse.content.includes("人間の担当のタスクです"));
  assert.equal((await runReceptionTool("propose_order", { items: [{ seq: a.seq, priority: 3 }], why: "訳" })).isError, true, "変わる所が無い");
  assert.equal((await runReceptionTool("propose_order", { items: [{ seq: a.seq, priority: 0 }, { seq: a.seq, priority: 1 }], why: "訳" })).isError, true, "同じ番号");
  assert.equal((await runReceptionTool("propose_order", { items: [{ seq: a.seq, priority: 4 }], why: "訳" })).isError, true, "優先度は0〜3");
  assert.equal(
    (await runReceptionTool("propose_order", { items: Array.from({ length: ORDER_ITEMS_MAX + 1 }, (_, i) => ({ seq: 100000 + i, priority: 1 })), why: "訳" })).isError,
    true
  );
  await turnWithTool("propose_order", { items: [{ seq: a.seq, priority: 0 }, { seq: b.seq, priority: 1 }], why: "今週は #A を先に" }, "順番を決めて");
  const c = lastCard("order");
  assert.deepEqual(
    c.rows.map((r) => [r.seq, r.from, r.to]),
    [
      [a.seq, 3, 0],
      [b.seq, null, 1],
    ]
  );
  updateTask(b.id, { assigneeType: "human", assigneeId: "" }, "human");
  assert.equal((await card(c.id, { action: "apply" })).status, 200);
  assert.equal(getTask(a.id)!.priority, 0);
  assert.equal(getTask(b.id)!.priority, null, "人間の担当になった行は変えない");
  assert.deepEqual(
    lastCard("order").rows.map((r) => r.result),
    ["set", "skipped"]
  );
  assert.ok(takeDecisions(chatView().conversation!.id).some((l) => l.includes("飛ばしました")));
});

test("任せますか: 直近10件のうち9件がそのままなら聞く。「まだ」の後は数え直す。任せるのは人間だけ", async () => {
  reset();
  assert.deepEqual([CHIEF_OFFER_WINDOW, CHIEF_OFFER_USED], [10, 9]);
  const route = async (outcome: "apply" | "differ") => {
    const t = createTask({ title: `CB 任せる ${++n}`, status: "inbox" }, "human");
    await turnWithTool("propose_route", { seq: t.seq, assignee: "business", why: "会社の調べ物" });
    assert.equal((await card(lastCard("route").id, { action: outcome })).status, 200);
  };
  await route("differ");
  await route("differ");
  for (let i = 0; i < 7; i++) await route("apply");
  let s = chiefKindStats().find((k) => k.kind === "route")!;
  assert.deepEqual([s.recent.judged, s.recent.used, s.offer], [9, 7, false], "9件ではまだ聞かない");
  await route("apply");
  s = chiefKindStats().find((k) => k.kind === "route")!;
  assert.deepEqual([s.recent.judged, s.recent.used, s.offer], [10, 8, false], "10件のうち8件では聞かない");
  await route("apply");
  s = chiefKindStats().find((k) => k.kind === "route")!;
  assert.deepEqual([s.recent.judged, s.recent.used, s.offer], [10, 9, true], "古い1件が外れ、直近10件のうち9件");
  assert.equal(cloneState().chief.offers.length, 1);
  assert.equal(chiefKindEnabled("route"), false, "アプリは自分で任せない");
  await withToken(async () => {
    assert.equal((await kindsPost(req("/api/chief/kinds", { method: "POST", body: { kind: "route", action: "enable" }, ai: true }))).status, 403);
  });
  assert.equal((await kindsPost(req("/api/chief/kinds", { method: "POST", body: { kind: "route", action: "decline" } }))).status, 200);
  assert.equal(chiefKindStats().find((k) => k.kind === "route")!.offer, false, "「まだ」の後は、その後の10件で数え直す");
  assert.equal((await kindsPost(req("/api/chief/kinds", { method: "POST", body: { kind: "nope", action: "enable" } }))).status, 400);
  throwsWith(() => setChiefKind("order", "enable"), /まだ札を出していない種類です/);
});

test("任せた種類: 秘書長が札をそのまま当てる(actor chief・印つき)。人間が決めた物は当てない。「違う」で元に戻し、任せるのをやめる", async () => {
  reset();
  const first = createTask({ title: "CB 任せた 1", status: "inbox" }, "human");
  await turnWithTool("propose_route", { seq: first.seq, assignee: "business", why: "訳" });
  setChiefKind("route", "enable");
  assert.equal(chiefKindEnabled("route"), true);
  const t = createTask({ title: "CB 任せた 2", status: "inbox" }, "human");
  const f = await turnWithTool("propose_route", { seq: t.seq, assignee: "business", why: "会社の調べ物" });
  const result = JSON.stringify(f.sent[1].messages.at(-1)!.content);
  assert.ok(result.includes("任されているので、あなたが"), result);
  const c = lastCard("route");
  assert.equal(c.outcome, "direct");
  const after = getTask(t.id)!;
  assert.deepEqual([after.assigneeType, after.assigneeId, after.status], ["ai", BIZ, "todo"]);
  const log = getDb().get<{ actor: string }>(sql`SELECT actor FROM activity_log WHERE task_id = ${t.id} AND action = 'update' ORDER BY id DESC LIMIT 1`)!;
  assert.equal(log.actor, CHIEF_ACTOR, "当てたのは秘書長(人間の操作にしない)");
  assert.ok(chiefLog().some((x) => x.key === `card:${c.id}` && x.canWrong && x.state === "任されて、秘書が当てた"));
  assert.equal(chiefKindStats().find((k) => k.kind === "route")!.direct, 1);
  // 任されていても、当てる前にもう一度確かめる(人間が担当を決めた物は渡さない)
  const u = createTask({ title: "CB 任せた 3", status: "inbox" }, "human");
  await turnWithTool("propose_route", { seq: u.seq, assignee: "business", why: "訳" });
  const c3 = lastCard("route");
  // 2枚目は当て済み。人間が決めた後の札を、秘書長は当てない
  getDb().run(sql`UPDATE chat_proposals SET applied_at = NULL, changes = json_remove(changes, '$.outcome', '$.applied') WHERE id = ${c3.id}`);
  updateTask(u.id, { assigneeType: "human", assigneeId: "", status: "inbox" }, "human");
  throwsWith(() => applyChiefCard(c3.id, "chief"), /秘書は渡しません: 人間が担当を決めたタスクです/);
  // 「違う」: 元に戻し、任せるのをやめる。2回目は断る
  const r = differChiefCard(c.id, "");
  assert.deepEqual([r.outcome, r.reverted], ["wrong", true]);
  const back = getTask(t.id)!;
  assert.deepEqual([back.assigneeType, back.assigneeId, back.status], ["human", null, "inbox"]);
  assert.equal(chiefKindEnabled("route"), false);
  throwsWith(() => differChiefCard(c.id, ""), /もう答えてあります/);
  assert.ok(takeDecisions(chatView().conversation!.id).some((l) => l.includes("振り分けを任せるのは、やめました")));
});

test("任せた順番: 秘書長が当て、「違う」で元の優先度に戻す(その後に人間が変えた行は触らない)", async () => {
  reset();
  const a = createTask({ title: "CB 任せた順 A", status: "todo", assigneeType: "ai", assigneeId: BIZ, priority: 2 }, "human");
  const b = createTask({ title: "CB 任せた順 B", status: "todo", assigneeType: "ai", assigneeId: BIZ, priority: 3 }, "human");
  await turnWithTool("propose_order", { items: [{ seq: a.seq, priority: 1 }], why: "訳" }, "順番");
  setChiefKind("order", "enable");
  await turnWithTool("propose_order", { items: [{ seq: a.seq, priority: 0 }, { seq: b.seq, priority: 1 }], why: "今の詰まりを先に" }, "順番");
  const c = lastCard("order");
  assert.equal(c.outcome, "direct");
  assert.deepEqual([getTask(a.id)!.priority, getTask(b.id)!.priority], [0, 1]);
  updateTask(b.id, { priority: 2 }, "human");
  // 画面(クローンの画面)の「違う」は、書く文なしで送る
  const r = await card(c.id, { action: "differ", text: "" });
  assert.equal(r.status, 200);
  assert.deepEqual([getTask(a.id)!.priority, getTask(b.id)!.priority], [2, 2], "人間が変えた B は触らない");
  assert.equal(chiefKindEnabled("order"), false);
  assert.equal(lastCard("order").outcome, "wrong");
});

test("守る線: 秘書長の札は、状態を完了・Archive にしない。振り分けは担当と状態(Inbox → Todo)だけ、順番は優先度だけを変える", async () => {
  reset();
  const a = createTask({ title: "CB 守る線", status: "inbox", dueDate: "2026-12-31" }, "human");
  await turnWithTool("propose_route", { seq: a.seq, assignee: "private", why: "暮らしの事" });
  await card(lastCard("route").id, { action: "apply" });
  const t = getTask(a.id)!;
  assert.deepEqual([t.status, t.dueDate, t.title], ["todo", "2026-12-31", "CB 守る線"]);
  const changed = getDb()
    .all<{ detail: string }>(sql`SELECT detail FROM activity_log WHERE task_id = ${a.id} AND action = 'update'`)
    .flatMap((r) => Object.keys(JSON.parse(r.detail) as object));
  assert.ok(changed.every((k) => ["assigneeType", "assigneeId", "project"].includes(k)), changed.join(","));
  const statusTo = getDb()
    .all<{ detail: string }>(sql`SELECT detail FROM activity_log WHERE task_id = ${a.id} AND action = 'status_change'`)
    .map((r) => (JSON.parse(r.detail) as { to: string }).to);
  assert.deepEqual(statusTo, ["todo"]);
});

test("クローンの画面: 秘書長がした事(つつき・提案・振り分け・順番)を、印と「違う」つきで並べる", async () => {
  reset();
  const p = makePlan([{ title: "段", ai: BIZ }, { title: "次" }]);
  setBottleneck(p.key, p.tasks[0].id, at(0));
  runChiefNudges(at(25));
  const st = cloneState();
  assert.equal(st.chief.nudges.total, 1);
  assert.equal(st.chief.log[0].kind, "nudge");
  assert.equal(st.chief.log[0].canWrong, true);
  assert.equal(st.chief.log[0].state, "AI にコメントした");
  assert.deepEqual(
    st.chief.kinds.map((k) => k.kind),
    ["route", "order"]
  );
  assert.ok(movedSince(getBottleneck(activeBottlenecks()[0].id)!) >= activeBottlenecks()[0].setAt);
});

// ---- 見直しで直した所(#1348 のレビュー) ----

test("前提のつながりの計画: いちばん古い段を片付けるとキーが変わる。詰まりは段のタスクでも探し、外す・決め直すができる。active は計画に1つ", async () => {
  reset();
  const a = createTask({ title: "CB つながり A", status: "todo" }, "human");
  const b = createTask({ title: "CB つながり B", status: "todo" }, "human");
  const c = createTask({ title: "CB つながり C", status: "todo" }, "human");
  setPrerequisites(b.id, [a.id], "human");
  setPrerequisites(c.id, [b.id], "human");
  const oldKey = `deps:${a.seq}`;
  const newKey = `deps:${b.seq}`;
  assert.ok(runningPlans().some((p) => p.key === oldKey));
  const first = setBottleneck(oldKey, b.id, at(0));
  updateTask(a.id, { status: "archived" }, "human");
  assert.ok(runningPlans().some((p) => p.key === newKey), "キーが変わった");
  const shown = plansWithChief(runningPlans()).find((p) => p.key === newKey)!;
  assert.equal(shown.chief.bottleneck?.taskId, b.id, "画面は段のタスクで見つける");
  const activeRows = () => getDb().all<{ id: number; plan_key: string; task_id: string }>(sql`SELECT id, plan_key, task_id FROM chief_bottlenecks WHERE status = 'active'`);
  // 同じ段を今のキーで決め直す: 2つ目を作らず、キーを直す
  const same = setBottleneck(newKey, b.id, at(1));
  assert.equal(same.id, first.id);
  assert.deepEqual(activeRows(), [{ id: first.id, plan_key: newKey, task_id: b.id }]);
  // キーが変わる前の詰まりが残っていても、別の段に決め直すと前の物を外す(active は1つ)
  getDb().run(sql`UPDATE chief_bottlenecks SET plan_key = ${oldKey} WHERE id = ${first.id}`);
  const post = (body: unknown) => bottleneckPost(req("/api/chief/bottleneck", { method: "POST", body }));
  assert.equal((await post({ action: "set", plan: newKey, task: c.id })).status, 200);
  const rows = activeRows();
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.deepEqual([rows[0].plan_key, rows[0].task_id], [newKey, c.id]);
  assert.equal(getBottleneck(first.id)!.status, "cleared");
  // キーが変わる前の詰まりが残っていても、今のキーで外せる。両方を外す
  getDb().run(sql`INSERT INTO chief_bottlenecks (plan_key, plan_title, task_id, status, set_at) VALUES (${oldKey}, 'つながり', ${b.id}, 'active', ${at(1).toISOString()})`);
  assert.equal(activeRows().length, 2);
  assert.equal((await post({ action: "clear", plan: newKey })).status, 200);
  assert.equal(activeRows().length, 0);
  assert.equal((await post({ action: "clear", plan: newKey })).status, 400);
  // 人間が外した計画には、候補を出さない。外した詰まりがキーの変わる前の物でも、段のタスクで見つける
  getDb().run(sql`UPDATE chief_bottlenecks SET plan_key = ${oldKey}`);
  const cleared = plansWithChief(runningPlans()).find((p) => p.key === newKey)!.chief;
  assert.deepEqual([cleared.bottleneck, cleared.candidate], [null, null]);
  // キーが変わる前の詰まりだけでも、今のキーで外せる(400 にしない)
  const only = setBottleneck(newKey, c.id, at(4));
  getDb().run(sql`UPDATE chief_bottlenecks SET plan_key = ${oldKey} WHERE id = ${only.id}`);
  assert.equal((await post({ action: "clear", plan: newKey })).status, 200);
  assert.equal(activeRows().length, 0);
  // 計画が無くなったキーは、キーだけで探す
  const p2 = makePlan([{ title: "残り" }, { title: "次" }]);
  setBottleneck(p2.key, p2.tasks[0].id, at(2));
  assert.equal(clearBottleneck(p2.key, at(3), []).status, "cleared");
});

test("任せますか: 秘書長が当てた札に「違う」と言い、任せるのをやめたら、やめた後の札だけで数え直す", async () => {
  reset();
  const route = async (outcome: "apply" | "differ") => {
    const t = createTask({ title: `CB 数え直し ${++n}`, status: "inbox" }, "human");
    await turnWithTool("propose_route", { seq: t.seq, assignee: "business", why: "会社の調べ物" });
    assert.equal((await card(lastCard("route").id, { action: outcome })).status, 200);
  };
  await route("differ");
  for (let i = 0; i < 9; i++) await route("apply");
  const stat = () => chiefKindStats().find((k) => k.kind === "route")!;
  assert.equal(stat().offer, true);
  const offered = () => getDb().get<{ offered_at: string | null; disabled_at: string | null }>(sql`SELECT offered_at, disabled_at FROM clone_kinds WHERE kind = 'chief|route'`)!;
  const firstOffer = offered().offered_at!;
  setChiefKind("route", "enable");
  const t = createTask({ title: "CB 数え直し 任せた", status: "inbox" }, "human");
  await turnWithTool("propose_route", { seq: t.seq, assignee: "business", why: "訳" });
  const c = lastCard("route");
  assert.equal(c.outcome, "direct");
  assert.equal((await card(c.id, { action: "differ", text: "" })).status, 200);
  assert.equal(chiefKindEnabled("route"), false);
  const s = stat();
  assert.deepEqual([s.recent.judged, s.offer], [0, false], "やめる前の10件では、すぐに聞き直さない");
  assert.equal(cloneState().chief.offers.length, 0);
  assert.equal(offered().offered_at, firstOffer, "聞いた時刻も変えない");
  // やめた後に、また10件のうち9件がそのままなら、聞き直す(聞いた時刻を新しくする)
  await route("differ");
  for (let i = 0; i < 9; i++) await route("apply");
  assert.equal(stat().offer, true);
  const o = offered();
  assert.ok(o.offered_at! > o.disabled_at!, `${o.offered_at} > ${o.disabled_at}`);
});

test("振り分けの札: 押した時にもう一度確かめる。札を出した後にタスクが変わっていたら、上書きせず、訳を札に出す", async () => {
  reset();
  const t1 = createTask({ title: "CB 古い札 1", status: "inbox" }, "human");
  await turnWithTool("propose_route", { seq: t1.seq, assignee: "business", why: "訳" });
  const c1 = lastCard("route");
  // AI が先に作業を始めた(占有)
  getDb().run(sql`UPDATE tasks SET claimed_by = ${DEV} WHERE id = ${t1.id}`);
  const r = await card(c1.id, { action: "apply" });
  assert.equal(r.status, 400);
  assert.match(((await r.json()) as { error: string }).error, /渡しませんでした: AI が作業中です。札を出した後に、タスクが変わっています/);
  const after = getTask(t1.id)!;
  assert.deepEqual([after.assigneeType, after.status], ["human", "inbox"], "上書きしない");
  const shown = lastCard("route");
  assert.deepEqual([shown.outcome, shown.stale], [null, "AI が作業中です"]);
  assert.ok(chiefLog().some((x) => x.key === `card:${c1.id}` && x.state.startsWith("当てていない: AI が作業中です")));
  // 古くなった札は、同じタスクの札の出し直しを止めない。占有が外れれば、押して渡せる(訳は消える)
  getDb().run(sql`UPDATE tasks SET claimed_by = NULL WHERE id = ${t1.id}`);
  const again = await turnWithTool("propose_route", { seq: t1.seq, assignee: "private", why: "訳" });
  assert.ok(!JSON.stringify(again.sent[1].messages.at(-1)!.content).includes("もう出しています"));
  assert.equal((await card(c1.id, { action: "apply" })).status, 200);
  const done1 = items().find((i): i is Extract<ChatItem, { kind: "route" }> => i.kind === "route" && i.id === c1.id)!;
  assert.deepEqual([done1.outcome, done1.stale], ["used", null]);
  // 人間がその後に担当を決めた・終わった
  const t2 = createTask({ title: "CB 古い札 2", status: "inbox" }, "human");
  await turnWithTool("propose_route", { seq: t2.seq, assignee: "business", why: "訳" });
  const c2 = lastCard("route");
  updateTask(t2.id, { assigneeType: "ai", assigneeId: DEV }, "human");
  throwsWith(() => applyChiefCard(c2.id, "human"), /渡しませんでした: 担当の AI が、もう決まっています/);
  assert.equal(getTask(t2.id)!.assigneeId, DEV);
  const t3 = createTask({ title: "CB 古い札 3", status: "inbox" }, "human");
  await turnWithTool("propose_route", { seq: t3.seq, assignee: "business", why: "訳" });
  const c3 = lastCard("route");
  updateTask(t3.id, { status: "done" }, "human");
  throwsWith(() => applyChiefCard(c3.id, "human"), /渡しませんでした: 終わったタスクです/);
  assert.equal(getTask(t3.id)!.assigneeType, "human");
});

test("任された札を当てられなかった時: 道具の答えは「渡せませんでした」と訳。札は人間が押せるまま残す", async () => {
  reset();
  const first = createTask({ title: "CB 当てられない 0", status: "inbox" }, "human");
  await turnWithTool("propose_route", { seq: first.seq, assignee: "business", why: "訳" });
  setChiefKind("route", "enable");
  const t = createTask({ title: "CB 当てられない 1", status: "inbox" }, "human");
  // 当てる時に、タスクの更新が断られるようにする(時間枠の終わりが始まりより前)
  getDb().run(sql`UPDATE tasks SET time_block_start = '2026-12-20T10:00', time_block_end = '2026-12-20T09:00' WHERE id = ${t.id}`);
  const f = await turnWithTool("propose_route", { seq: t.seq, assignee: "business", why: "訳" });
  const result = JSON.stringify(f.sent[1].messages.at(-1)!.content);
  assert.ok(result.includes("渡せませんでした(タイムブロックの終了は開始より後にしてください)"), result);
  assert.ok(result.includes("まだ渡していません") && !result.includes("渡しました"), result);
  const c = lastCard("route");
  assert.equal(c.outcome, null, "札のまま");
  assert.equal(getTask(t.id)!.assigneeType, "human");
  // 人間が直して押せば、渡せる
  getDb().run(sql`UPDATE tasks SET time_block_start = NULL, time_block_end = NULL WHERE id = ${t.id}`);
  assert.equal((await card(c.id, { action: "apply" })).status, 200);
  assert.equal(getTask(t.id)!.assigneeId, BIZ);
  // 当てられた時は「渡しました」
  const ok = createTask({ title: "CB 当てられない 2", status: "inbox" }, "human");
  const g = await turnWithTool("propose_route", { seq: ok.seq, assignee: "business", why: "訳" });
  assert.ok(JSON.stringify(g.sent[1].messages.at(-1)!.content).includes(`あなたが #${ok.seq} を事業AIに渡しました`));
  // 順番も同じ
  const a = createTask({ title: "CB 当てられない 順", status: "todo", assigneeType: "ai", assigneeId: BIZ, priority: 2 }, "human");
  await turnWithTool("propose_order", { items: [{ seq: a.seq, priority: 1 }], why: "訳" }, "順番");
  setChiefKind("order", "enable");
  getDb().run(sql`UPDATE tasks SET time_block_start = '2026-12-20T10:00', time_block_end = '2026-12-20T09:00' WHERE id = ${a.id}`);
  const h = await turnWithTool("propose_order", { items: [{ seq: a.seq, priority: 0 }], why: "訳" }, "順番");
  const res = JSON.stringify(h.sent[1].messages.at(-1)!.content);
  assert.ok(res.includes("当てられませんでした(タイムブロックの終了は開始より後にしてください)") && res.includes("まだ変えていません"), res);
  assert.equal(lastCard("order").outcome, null);
  assert.equal(getTask(a.id)!.priority, 2);
});

test("「違う(戻す)」: AI が作業を始めた・状態が動いた時は戻さない(訳を出す)。「違う」の印と、任せるのをやめる事は残す", async () => {
  reset();
  const first = createTask({ title: "CB 戻さない 0", status: "inbox" }, "human");
  await turnWithTool("propose_route", { seq: first.seq, assignee: "business", why: "訳" });
  const direct = async (title: string) => {
    setChiefKind("route", "enable");
    const t = createTask({ title, status: "inbox" }, "human");
    await turnWithTool("propose_route", { seq: t.seq, assignee: "business", why: "訳" });
    const c = lastCard("route");
    assert.equal(c.outcome, "direct");
    return { t, c };
  };
  // AI が作業を始めた(占有)
  const x = await direct("CB 戻さない 1");
  getDb().run(sql`UPDATE tasks SET claimed_by = ${BIZ} WHERE id = ${x.t.id}`);
  const r = await card(x.c.id, { action: "differ", text: "" });
  assert.equal(r.status, 200);
  const body = (await r.json()) as { chief: { outcome: string; reverted: boolean; why: string | null } };
  assert.deepEqual([body.chief.outcome, body.chief.reverted, body.chief.why], ["wrong", false, "AI が作業を始めています"]);
  const kept = getTask(x.t.id)!;
  assert.deepEqual([kept.assigneeType, kept.assigneeId, kept.status], ["ai", BIZ, "todo"], "戻さない");
  assert.equal(chiefKindEnabled("route"), false, "任せるのはやめる");
  const shown = items().find((i): i is Extract<ChatItem, { kind: "route" }> => i.kind === "route" && i.id === x.c.id)!;
  assert.deepEqual([shown.outcome, shown.revertNote], ["wrong", "AI が作業を始めています"]);
  assert.ok(chiefLog().some((l) => l.key === `card:${x.c.id}` && l.state.includes("元には戻していない(AI が作業を始めています)")));
  assert.ok(takeDecisions(chatView().conversation!.id).some((l) => l.includes("元には戻していません(AI が作業を始めています)")));
  // 状態が動いた(作業中)
  const y = await direct("CB 戻さない 2");
  getDb().run(sql`UPDATE tasks SET status = 'doing' WHERE id = ${y.t.id}`);
  const ry = differChiefCard(y.c.id, "");
  assert.deepEqual([ry.reverted, ry.why], [false, "状態が変わっています(Todo → Doing)"]);
  assert.equal(getTask(y.t.id)!.assigneeId, BIZ);
  // 報告待ち
  const z = await direct("CB 戻さない 3");
  getDb().run(sql`UPDATE tasks SET status = 'doing', reported_at = ${new Date().toISOString()} WHERE id = ${z.t.id}`);
  assert.deepEqual([differChiefCard(z.c.id, "").why], ["状態が変わっています(Todo → 報告待ち)"]);
  // 動いていなければ戻す
  const w = await direct("CB 戻さない 4");
  const rw = differChiefCard(w.c.id, "");
  assert.deepEqual([rw.reverted, rw.why], [true, null]);
  assert.deepEqual([getTask(w.t.id)!.assigneeType, getTask(w.t.id)!.status], ["human", "inbox"]);
});

test("家族の言葉: 1字の言葉は使わない(分母・酵母・父兄・弟子・姉妹店に当てない)。母親・両親・妻・兄弟などで見る", () => {
  const fam = (title: string) => familyMatter({ title, description: null });
  for (const s of ["分母をそろえる", "酵母を買う", "父兄会の案内を読む", "弟子入りの手紙", "姉妹店の売上", "姉妹校の資料", "稲妻の写真", "責任転嫁しない", "工夫して大丈夫か確かめる", "兄弟子に聞く"])
    assert.equal(fam(s), false, s);
  for (const s of ["母親の誕生日", "両親と相談", "妻と旅行の宿を決める", "息子の塾", "兄弟で集まる", "姉妹で出かける", "実家の片付け", "父の日の贈り物", "お母さんに電話", "義母の通院"])
    assert.equal(fam(s), true, s);
  assert.equal(familyMatter({ title: "姉妹店の件", description: "妻にも聞く" }), true, "外す語の後にも家族の言葉があれば見る");
});

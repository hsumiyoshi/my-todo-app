/**
 * #1625 の2つ目の段: 報告の「決める事」に、秘書が選び方の案を付ける。
 * - 案は、選択肢の番号で出す。足りない選択肢は、決める事1つに1つまで足せる。人間は、足した選択肢も押せる
 * - 報告・質問が届いたら、毎時の回を待たずに作り始める。月の上限($50)は変えず、日割りより多く使った時は毎時に戻す
 * - 人間は案を1回で消せる。押して返した時は、案と違っても、後から訳を聞かない
 * Claude API は偽のモデルで受ける。本物には送らない
 */
import "./setup";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { completeTask, createTask, getTaskActivity, updateTask, type Task } from "../lib/tasks";
import { askQuestion } from "../lib/questions";
import { cloneMonthlyCap, recordUsage } from "../lib/chat/cost";
import { CHAT_MODEL, type ModelCall, type ModelReply } from "../lib/chat/turn";
import { draftsForTask, draftTargets, getDraft, kindStats, proposeDrafts, recentOutcomes, recentReportChoices, type Draft } from "../lib/clone/drafts";
import { dismissDraft, pendingExtras } from "../lib/clone/outcome";
import { ASK_DIFF_GRACE_MS, askDiffs } from "../lib/clone/asks";
import { CLONE_DRAFTS_SYSTEM } from "../lib/clone/prompt";
import { PROPOSE_DRAFTS } from "../lib/clone/tools";
import { draftsContext, draftsDue, hourlyInFlight, kickDrafts, setCloneModelForTest, skipReason, soonAllowed } from "../lib/clone/run";
import { claimRun, finishRun } from "../lib/clone/store";
import { draftsSoon, setSoonForTest, SOON_MS, SOON_TRIES } from "../lib/clone/soon";
import { isTapped, OPTION_MAX, OPTIONS_MAX, parseDecisions, parseSuggestion, pickWords, replyInWords, withExtras, type Decision } from "../lib/reportDecisions";
import { GET as feedGet } from "../app/api/ai-feed/route";
import { POST as reviewPost } from "../app/api/review/[id]/route";
import { POST as dismissPost } from "../app/api/clone/drafts/[id]/dismiss/route";

process.env.API_TOKEN = "sk-1625b";
process.env.ANTHROPIC_API_KEY = "test-key";
const BIZ = "claude-code:haruki";
const REPORT = "## 何の話か\n見出しを2つ作りました。\n\n## あなたの分\n決める事が2つあります。";
const WHY = "前に同じ形で決めた(#12 の答え)";
const TWO = [
  { ask: "見出しは、どちらにするか", options: ["小さな力で動かす", "毎日を軽くする"], recommended: "小さな力で動かす", recommended_reason: "名前の由来と合うため" },
  { ask: "写真を撮り直すか", options: ["今の写真で出す", "撮り直す", "写真を外す"] },
];
const parsed = (v: unknown): Decision[] => {
  const r = parseDecisions(v);
  assert.ok("decisions" in r, JSON.stringify(r));
  return r.decisions;
};
const D = parsed(TWO);
const FOUR = parsed([{ ask: "色", options: ["赤", "青", "緑", "白"] }]);

function reset() {
  for (const t of ["clone_wants", "clone_notes", "clone_runs", "chat_usage", "clone_drafts", "clone_kinds", "clone_answers", "clone_asks"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
  getDb().run(sql`UPDATE tasks SET status = 'archived' WHERE status <> 'archived'`);
  setCloneModelForTest(null);
  setSoonForTest(null);
}
after(() => setSoonForTest(null));

let n = 0;
function report(decisions: Decision[] | null = D): Task {
  const task = createTask({ title: `SG1625 報告 ${++n}`, status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  updateTask(task.id, { status: "doing" }, `ai:${BIZ}`);
  return completeTask(task.id, REPORT, `ai:${BIZ}`, decisions ? { decisions } : {})!.task;
}
const propose = (t: Task, x: Record<string, unknown>) => proposeDrafts([{ target: "report", id: t.seq, reason: WHY, ...x }], draftTargets(), null);
const made = (t: Task, x: Record<string, unknown>): Draft => {
  const o = propose(t, x);
  assert.equal(o.added.length, 1, JSON.stringify(o));
  return o.added[0];
};
const post = async (t: Task, body: unknown) => {
  const r = await reviewPost(new NextRequest(`http://localhost/api/review/${t.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), {
    params: Promise.resolve({ id: t.id }),
  });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const dismiss = async (id: unknown, headers: Record<string, string>) => {
  const r = await dismissPost(new NextRequest(`http://localhost/api/clone/drafts/${id}/dismiss`, { method: "POST", headers }), { params: Promise.resolve({ id: String(id) }) });
  return r.status;
};
const lastReject = (t: Task) => {
  const a = getTaskActivity(t.id).find((x) => x.action === "comment" && (x.detail ?? "").includes('"kind":"reject"'));
  return a ? (JSON.parse(a.detail!) as { text: string }).text : "";
};
const feedOf = async (t: Task) => {
  const r = await feedGet(new NextRequest("http://localhost/api/ai-feed"));
  const j = (await r.json()) as { columns: { threads: { task: { id: string }; draft?: unknown }[] }[] };
  return j.columns.flatMap((c) => c.threads).find((x) => x.task.id === t.id);
};
const USAGE = { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
/** 渡された報告と質問の全部に、下書きを1つずつ作る偽のモデル */
function fakeModel() {
  const sent: string[] = [];
  const call: ModelCall = async (params) => {
    const first = (params as unknown as { messages: { content: { text?: string }[] }[] }).messages[0].content[0].text ?? "";
    sent.push(first);
    const items = [...first.matchAll(/### \[(質問 q|報告 #)(\d+)\]/g)].map((m) =>
      m[1] === "報告 #" ? { target: "report", id: Number(m[2]), action: "reject", picks: [2, 1], reason: WHY } : { target: "question", id: Number(m[2]), option: 1, reason: WHY }
    );
    return { content: [{ type: "tool_use", id: "d", name: "propose_drafts", input: { items } }], stop_reason: "tool_use", model: CHAT_MODEL, usage: USAGE } as ModelReply;
  };
  setCloneModelForTest(call);
  return sent;
}
const until = async (fn: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!fn() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  return fn();
};

// ---- 形 ----

test("足した選択肢は最後に付き、前の番号は変わらない。4つある所には付かない", () => {
  const full = withExtras(D, [{ no: 1, option: "知人に頼む" }]);
  assert.deepEqual(full[1].options, ["今の写真で出す", "撮り直す", "写真を外す", "知人に頼む"]);
  assert.equal(full[1].added, 3);
  assert.equal(full[0].added, undefined);
  assert.deepEqual(full[0].options, D[0].options);
  assert.deepEqual(D[1].options.length, 3, "元の物は変えない");
  assert.deepEqual(withExtras(FOUR, [{ no: 0, option: "黒" }])[0].options.length, OPTIONS_MAX);
  assert.deepEqual(withExtras(D, null), D);
});

test("秘書の選び方: 決める事の全部に1つずつ。足した選択肢も選べて、選ばなくても残る", () => {
  assert.deepEqual(parseSuggestion(D, [1, 0], undefined), { picks: [1, 0], extras: [] });
  assert.deepEqual(parseSuggestion(D, [2, 0], [{ no: 0, option: " 2つとも\n載せる " }]), { picks: [2, 0], extras: [{ no: 0, option: "2つとも 載せる" }] });
  assert.deepEqual(parseSuggestion(D, [0, 0], [{ no: 0, option: "2つとも載せる" }])?.extras.length, 1);
  assert.deepEqual(parseSuggestion(D, [0, 0], [{ no: 0, option: "あ".repeat(OPTION_MAX) }])?.extras.length, 1);
  const bad: [unknown, unknown, string][] = [
    [[1], undefined, "数が足りない"],
    [[1, 0, 0], undefined, "数が多い"],
    [[2, 0], undefined, "無い番号"],
    [[-1, 0], undefined, "0より小さい"],
    [["1", 0], undefined, "文字"],
    ["1", undefined, "配列でない"],
    [[0, 0], "x", "足す物が配列でない"],
    [[0, 0], [null], "足す物が空"],
    [[0, 0], [{ no: 5, option: "x" }], "無い決める事"],
    [[0, 0], [{ no: 0.5, option: "x" }], "番号が整数でない"],
    [[0, 0], [{ no: 0, option: " " }], "文が空"],
    [[0, 0], [{ no: 0, option: "毎日を軽くする" }], "同じ選択肢"],
    [[0, 0], [{ no: 0, option: "あ".repeat(OPTION_MAX + 1) }], "長い"],
    [[0, 0], [{ no: 0, option: "本番に出す" }], "本番の話"],
    [[0, 0], [{ no: 0, option: "x" }, { no: 0, option: "y" }], "同じ決める事に2つ"],
  ];
  for (const [picks, extras, why] of bad) assert.equal(parseSuggestion(D, picks, extras), null, why);
  assert.equal(parseSuggestion(FOUR, [0], [{ no: 0, option: "黒" }]), null, "もう4つある");
  assert.equal(parseSuggestion([], [], undefined), null, "決める事が無い");
});

test("押して返した文を、選んだ選択肢の文にする", () => {
  assert.equal(pickWords(D, [1, 2]), "「毎日を軽くする」「写真を外す」");
  const text = "1ア 2「違いは何?」 3あとで\n色は青で\n\n【記号の意味】\n1. A → B は? → ア「小さな力で動かす」で進める\n2. 写真 → 聞き返し「違いは何?」。まだ決めていない。答えてから、もう一度選んでもらう\n3. 色 → あとで決める。この件は進めず、次の報告でもう一度出す";
  assert.equal(isTapped(text), true);
  assert.equal(replyInWords(text), "「小さな力で動かす」 聞き返し「違いは何?」 あとで決める 色は青で");
  assert.equal(replyInWords("このまま進めて"), "このまま進めて");
  assert.equal(isTapped("このまま進めて"), false);
});

// ---- 案を作る ----

test("決める事のある報告は、番号つきの選択肢と、報告した AI の勧めを秘書に渡す", () => {
  reset();
  const t = report();
  const targets = draftTargets();
  assert.deepEqual(targets.map((x) => x.decisions?.length), [2]);
  const ctx = draftsContext(new Date(), "hourly", targets);
  assert.match(ctx, /決める事1\. 見出しは、どちらにするか\n {2}1\. 小さな力で動かす\(報告した AI の勧め: 名前の由来と合うため\)\n {2}2\. 毎日を軽くする\n決める事2\. 写真を撮り直すか\n {2}1\. 今の写真で出す/);
  assert.ok(ctx.includes(`[報告 #${t.seq}]`));
  reset();
  report(null);
  assert.equal(draftTargets()[0].decisions, undefined);
  assert.ok(!draftsContext(new Date(), "hourly", draftTargets()).includes("決める事1."));
  const props = PROPOSE_DRAFTS.input_schema.properties.items.items.properties as Record<string, unknown>;
  assert.ok(props.picks && props.extras);
  assert.match(CLONE_DRAFTS_SYSTEM, /picks に、決める事の順の選択肢の番号を入れる/);
});

test("案は番号(1から)で受け、短い返事と選択肢の文で残す。決める事のある報告に、文だけの続けて依頼するは受けない", () => {
  reset();
  const t = report();
  assert.equal(propose(t, { action: "reject", reject_text: "見出しを直して" }).invalid, 1, "文だけ");
  assert.equal(propose(t, { action: "reject", picks: [1, 1], reject_text: "見出しを直して" }).invalid, 1, "文と番号");
  assert.equal(propose(t, { action: "approve", picks: [1, 1] }).invalid, 1, "完了にするに番号");
  assert.equal(propose(t, { action: "reject", picks: [0, 1] }).invalid, 1, "番号は1から");
  assert.equal(propose(t, { action: "reject", picks: [1, 4] }).invalid, 1, "無い番号");
  assert.equal(propose(t, { action: "reject", extras: [{ decision: 1, option: "x" }] }).invalid, 1, "足すだけ");
  assert.equal(propose(t, { action: "reject", picks: [1, 1], extras: [{ decision: 0, option: "x" }] }).invalid, 1, "決める事の番号も1から");
  assert.equal(propose(t, { action: "reject", picks: [1, 1], extras: [{ decision: 1, option: "3万円で頼む" }] }).invalid, 1, "金額");
  const d = made(t, { action: "reject", picks: [2, 4], extras: [{ decision: 2, option: "知人に頼む" }] });
  assert.deepEqual(d.body, { action: "reject", rejectText: "1イ 2エ", picks: [1, 3], extras: [{ no: 1, option: "知人に頼む" }], words: "「毎日を軽くする」「知人に頼む」" });
  assert.deepEqual(getDraft(d.id)!.body, d.body);
  const view = draftsForTask(t.id).report!;
  assert.deepEqual([view.picks, view.extras], [[1, 3], [{ no: 1, option: "知人に頼む" }]]);
  reset();
  const plain = report(null);
  assert.equal(propose(plain, { action: "reject", picks: [1] }).invalid, 1, "決める事の無い報告に番号");
  const p = made(plain, { action: "reject", reject_text: "見出しを直して" });
  assert.equal(draftsForTask(plain.id).report!.picks, undefined);
  assert.deepEqual(p.body, { action: "reject", rejectText: "見出しを直して" });
  reset();
  const closing = report();
  assert.deepEqual(made(closing, { action: "approve" }).body, { action: "approve", rejectText: null });
});

// ---- 人間が返す ----

test("秘書が足した選択肢を押すと、意味も AI に届く。案と同じなら「そのまま」と数える", async () => {
  reset();
  const t = report();
  const d = made(t, { action: "reject", picks: [1, 4], extras: [{ decision: 2, option: "知人に頼む" }] });
  assert.deepEqual(pendingExtras(t.id, t.reportedAt!), [{ no: 1, option: "知人に頼む" }]);
  const r = await post(t, { action: "reject", picks: [{ opt: 0 }, { opt: 3 }], note: "急がない", reportedAt: t.reportedAt });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.match(lastReject(t), /1ア 2エ\n急がない[\s\S]*2\. 写真を撮り直すか → エ「知人に頼む」で進める/);
  assert.equal(getDraft(d.id)!.status, "used");
  assert.equal(getDraft(d.id)!.humanChoice, "続けて依頼する: 「小さな力で動かす」 「知人に頼む」 急がない");
  assert.equal(r.json.differedDraft ?? null, null);
});

test("案と違う物を押しても、後から訳を聞かない。秘書には、選んだ選択肢の文で伝わる", async () => {
  reset();
  const t = report();
  const d = made(t, { action: "reject", picks: [2, 1] });
  const r = await post(t, { action: "reject", picks: [{ opt: 0 }, { later: true }], reportedAt: t.reportedAt });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(getDraft(d.id)!.status, "other");
  assert.equal(r.json.differedDraft ?? null, null, "一言の訳の欄を出さない");
  const later = new Date(Date.now() + ASK_DIFF_GRACE_MS + 1000);
  assert.deepEqual(askDiffs(later), [], "「決め手は何ですか」も作らない");
  assert.equal(recentReportChoices()[0].reason, "「小さな力で動かす」 あとで決める");
  const ctx = draftsContext(new Date(), "hourly", []);
  assert.match(ctx, /下書き「続けて依頼する: 「毎日を軽くする」「今の写真で出す」」 → 人間「続けて依頼する: 「小さな力で動かす」 あとで決める」\(ほかの答え\)/);
});

test("文を打って返した時は、今までどおり、案と違えば訳を聞ける", async () => {
  reset();
  const t = report();
  const d = made(t, { action: "reject", picks: [2, 1] });
  const r = await post(t, { action: "reject", reason: "見出しは2つとも載せて" });
  assert.equal(r.json.differedDraft, d.id);
  const diffs = askDiffs(new Date(Date.now() + ASK_DIFF_GRACE_MS + 1000));
  assert.equal(diffs.length, 1);
  assert.match(diffs[0].line, /あなたの下書き「続けて依頼する: 「毎日を軽くする」「今の写真で出す」」 → 人間「続けて依頼する: 見出しは2つとも載せて」/);
});

// ---- 消す ----

test("案は人間だけが消せる。消した案は、画面にも割合にも出さず、作り直さない。足した選択肢も押せなくなる", async () => {
  reset();
  const t = report();
  const d = made(t, { action: "reject", picks: [1, 4], extras: [{ decision: 2, option: "知人に頼む" }] });
  assert.equal(await dismiss(d.id, { authorization: "Bearer wrong" }), 401);
  assert.equal(await dismiss(d.id, { authorization: "Bearer sk-1625b", "x-actor-id": BIZ }), 403);
  assert.equal(await dismiss("x", {}), 400);
  assert.equal(getDraft(d.id)!.status, "pending");
  assert.ok((await feedOf(t))?.draft);
  assert.equal(await dismiss(d.id, {}), 200);
  assert.equal(await dismiss(d.id, {}), 409, "2回目");
  const got = getDraft(d.id)!;
  assert.deepEqual([got.status, !!got.resolvedAt], ["dismissed", true]);
  assert.equal(draftsForTask(t.id).report, null);
  assert.equal((await feedOf(t))?.draft, undefined);
  assert.equal(draftTargets().length, 0, "同じ報告に作り直さない");
  assert.deepEqual(recentOutcomes(), []);
  assert.ok(kindStats().every((k) => k.pending === 0 && k.used + k.edited + k.other === 0), JSON.stringify(kindStats()));
  const refused = await post(t, { action: "reject", picks: [{ opt: 0 }, { opt: 3 }], reportedAt: t.reportedAt });
  assert.equal(refused.status, 400);
  const r = await post(t, { action: "reject", picks: [{ opt: 0 }, { opt: 1 }], reportedAt: t.reportedAt });
  assert.equal(r.status, 200);
  assert.equal(getDraft(d.id)!.status, "dismissed", "返した後も、消した印のまま");
  assert.equal(dismissDraft(d.id, new Date().toISOString()), false);
});

// ---- 早く作る ----

test("今日までの日割りより使っていない時だけ、早く動かす", () => {
  reset();
  const cap = cloneMonthlyCap();
  assert.equal(cap, 50, "上限は変えない");
  const day = new Date(2026, 5, 3, 12); // 30日の月の3日
  const spend = (usd: number) => recordUsage({ at: new Date(2026, 5, 2, 9).toISOString(), conversationId: null, model: "m", tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, usd, source: "clone" });
  assert.equal(soonAllowed(new Date(2026, 5, 1, 0, 5)), true, "月の初めも動く");
  spend(4.9);
  assert.equal(soonAllowed(day), true);
  spend(0.1);
  assert.equal(soonAllowed(day), false, "50ドル × 3日 ÷ 30日 = 5ドル");
  assert.equal(soonAllowed(new Date(2026, 5, 4, 0, 1)), true, "次の日になれば戻る");
  assert.equal(soonAllowed(new Date(2026, 6, 1, 1)), true, "次の月は0から");
});

test("早い回: 作る物が無い・費用が多い時は動かず、ほかの回の間は待つ", async () => {
  reset();
  const o = { evenInTests: true };
  const now = new Date();
  assert.equal(kickDrafts(now, o), "no", "作る物が無い");
  const t = report();
  assert.equal(kickDrafts(now), "no", "テストの中では自分から動かない");
  const run = claimRun("wants", "button", now)!;
  assert.equal(kickDrafts(now, o), "busy");
  finishRun(run.id, { status: "ok", summary: "済み" }, now);
  recordUsage({ at: now.toISOString(), conversationId: null, model: "m", tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, usd: 60, source: "clone" });
  assert.equal(kickDrafts(now, o), "no", "費用");
  assert.equal(draftsDue(now), true, "毎時の回は残る");
  // 月の上限にはまだ遠いが、今日までの日割りを越えた時も、早い回だけを止める
  getDb().run(sql`DELETE FROM chat_usage`);
  const day = new Date(2026, 5, 3, 12);
  recordUsage({ at: new Date(2026, 5, 2, 9).toISOString(), conversationId: null, model: "m", tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, usd: 6, source: "clone" });
  assert.equal(skipReason(day), null, "毎時の回は動ける");
  assert.equal(kickDrafts(day, o), "no", "日割りを越えた");
  getDb().run(sql`DELETE FROM chat_usage`);
  const sent = fakeModel();
  assert.equal(kickDrafts(now, o), "started");
  assert.equal(kickDrafts(now, o), "busy", "動いている間");
  await hourlyInFlight();
  assert.equal(sent.length, 1);
  assert.deepEqual(draftsForTask(t.id).report?.picks, [1, 0]);
  assert.equal(kickDrafts(now, o), "no", "もう案がある");
});

test("報告と質問が届くと、少し待って1回で作る。続けて届いた物はまとめる", async () => {
  reset();
  assert.equal(SOON_MS, 60_000);
  assert.ok(SOON_TRIES >= 5);
  assert.equal(draftsSoon(), false, "テストの中では動かない");
  const sent = fakeModel();
  setSoonForTest(150);
  const a = report();
  const b = report();
  const task = createTask({ title: "SG1625 質問", status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  askQuestion(task.id, "会議はいつにしますか", ["朝", "夕方"], `ai:${BIZ}`);
  assert.equal(draftsSoon(), false, "もう待っている");
  assert.equal(sent.length, 0, "すぐには動かさない");
  assert.ok(await until(() => !!draftsForTask(a.id).report && !!draftsForTask(b.id).report && Object.keys(draftsForTask(task.id).questions).length === 1));
  await hourlyInFlight();
  assert.equal(sent.length, 1);
});

test("質問だけでも早く動く。本人だけの質問では動かさない", async () => {
  reset();
  setSoonForTest(60_000);
  const mk = () => createTask({ title: "SG1625 質問", status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  askQuestion(mk().id, "会議はいつにしますか", ["朝", "夕方"], `ai:${BIZ}`, { humanOnly: true });
  assert.equal(draftsSoon(), true, "まだ誰も待っていない");
  setSoonForTest(null);
  setSoonForTest(60_000);
  askQuestion(mk().id, "会議はいつにしますか", ["朝", "夕方"], `ai:${BIZ}`);
  assert.equal(draftsSoon(), false, "質問が掛けた");
  setSoonForTest(null);
});

test("ほかの回の間に届いたら、終わってから作る", async () => {
  reset();
  const sent = fakeModel();
  const now = new Date();
  const run = claimRun("wants", "button", now)!;
  setSoonForTest(40);
  const t = report();
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(sent.length, 0);
  finishRun(run.id, { status: "ok", summary: "済み" }, new Date());
  assert.ok(await until(() => !!draftsForTask(t.id).report));
  await hourlyInFlight();
  setSoonForTest(null);
});

/**
 * #1625: AI の報告の「決める事」を、文を打たずに押して返す。
 * 選択肢は報告した AI が付ける。人間には「1ア 2イ」の短い返事だけを見せ、AI には記号の意味も渡す。
 * 題名の上に「何のため」の1行を出す
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { eq, sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { tasks } from "../lib/schema";
import { completeTask, createTask, getTask, getTaskActivity, reviewTask, spawnNextRecurrence, updateTask, type Task } from "../lib/tasks";
import { askQuestion } from "../lib/questions";
import { aiFeed } from "../lib/aiFeed";
import { buildBriefing } from "../lib/briefing";
import { setPlanNote } from "../lib/planNotes";
import { purposeLine, purposesOf } from "../lib/purpose";
import { latestDecisions } from "../lib/reportReply";
import {
  ASK_BACK,
  ASK_MAX,
  composeReply,
  DECISIONS_MAX,
  LEGEND_HEAD,
  longestPick,
  NOTE_MAX,
  OPTION_MAX,
  parseDecisions,
  parsePurpose,
  pickText,
  PURPOSE_MAX,
  readDecisions,
  recommendedPicks,
  replyWords,
  shortReply,
  stripLegend,
  validPick,
  WHY_MAX,
  type Decision,
  type Pick,
} from "../lib/reportDecisions";
import { REPORT_RULES_BRIEF, REPORT_RULES_DECISIONS, reportRulesMarkdown } from "../lib/reportRules";
import { POST as reviewPost } from "../app/api/review/[id]/route";
import { GET as taskGet, PATCH as taskPatch } from "../app/api/tasks/[id]/route";
import { GET as questionsGet } from "../app/api/questions/route";
import { POST as mcpRoute } from "../app/api/mcp/route";

process.env.API_TOKEN = "sk-1625";
const BIZ = "claude-code:haruki";
const REPORT = "## 何の話か\n見出しを2つ作りました。\n\n## あなたの分\n決める事が2つあります。";
const TWO = [
  { ask: "見出しは、どちらにするか", options: ["小さな力で動かす", "毎日を軽くする"], recommended: "小さな力で動かす", recommended_reason: "名前の由来と合うため" },
  { ask: "写真を撮り直すか", options: ["今の写真で出す", "撮り直す", "写真を外す"] },
];
const parsed = (v: unknown): Decision[] => {
  const r = parseDecisions(v);
  assert.ok("decisions" in r, JSON.stringify(r));
  return r.decisions;
};
const refused = (v: unknown, re: RegExp) => {
  const r = parseDecisions(v);
  assert.ok("error" in r, `断るはず: ${JSON.stringify(v)}`);
  assert.match(r.error, re);
};
const one = (patch: object) => [{ ...TWO[0], ...patch }];

let n = 0;
function reported(decisions?: unknown, extra: { purpose?: string; parentId?: string; title?: string; recur?: string } = {}): Task {
  const task = createTask(
    { title: extra.title ?? `DC1625 ${++n}`, status: "todo", assigneeType: "ai", assigneeId: BIZ, parentId: extra.parentId, ...(extra.recur ? { recur: extra.recur, scheduledDate: "2026-12-22" } : {}) },
    "human"
  );
  updateTask(task.id, { status: "doing" }, `ai:${BIZ}`);
  return completeTask(task.id, REPORT, `ai:${BIZ}`, { decisions: decisions ? parsed(decisions) : [], purpose: extra.purpose })!.task;
}
const req = (url: string, init: { method?: string; body?: unknown; ai?: boolean } = {}) =>
  new NextRequest(`http://localhost${url}`, {
    method: init.method ?? "POST",
    headers: { "content-type": "application/json", ...(init.ai ? { authorization: "Bearer sk-1625", "x-actor-id": BIZ } : {}) },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const review = async (id: string, body: unknown, ai = false) => {
  const r = await reviewPost(req(`/api/review/${id}`, { body, ai }), params(id));
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const lastReject = (id: string) => {
  const a = getTaskActivity(id).find((x) => x.action === "comment" && (x.detail ?? "").includes('"kind":"reject"'));
  return a ? (JSON.parse(a.detail!) as { text: string; picks?: Pick[] }) : null;
};

test("決める事の形: 勧めは番号で持ち、改行は1行にまとめる。渡さない時は空", () => {
  const d = parsed([{ ...TWO[0], ask: " 見出しは、\n どちらにするか " }, TWO[1]]);
  assert.deepEqual(d[0], { ask: "見出しは、 どちらにするか", options: ["小さな力で動かす", "毎日を軽くする"], pick: 0, why: "名前の由来と合うため" });
  assert.deepEqual([d[1].pick, d[1].why, d[1].options.length], [null, null, 3]);
  assert.equal(parsed(one({ recommended: "毎日を軽くする" }))[0].pick, 1);
  for (const v of [undefined, null, []]) assert.deepEqual(parsed(v), []);
});

test("決める事の形: 合わない物は、直し方つきで断る", () => {
  refused("x", /配列/);
  refused(Array.from({ length: DECISIONS_MAX + 1 }, () => TWO[1]), /5つまで/);
  assert.equal(parsed(Array.from({ length: DECISIONS_MAX }, () => TWO[1])).length, DECISIONS_MAX);
  refused([null], /1つ目: ask/);
  refused([TWO[0], { ask: " ", options: ["a", "b"] }], /2つ目: ask/);
  refused(one({ ask: "あ".repeat(ASK_MAX + 1) }), /80字まで/);
  assert.equal(parsed(one({ ask: "あ".repeat(ASK_MAX) })).length, 1);
  refused([{ ask: "a", options: ["1つだけ"] }], /2〜4個/);
  refused([{ ask: "a", options: ["1", "2", "3", "4", "5"] }], /2〜4個/);
  assert.equal(parsed([{ ask: "a", options: ["1", "2", "3", "4"] }])[0].options.length, 4);
  refused([{ ask: "a", options: ["b", " "] }], /空の選択肢/);
  refused([{ ask: "a", options: ["b", "い".repeat(OPTION_MAX + 1)] }], /60字まで/);
  assert.equal(parsed([{ ask: "a", options: ["b", "い".repeat(OPTION_MAX)] }]).length, 1);
  refused([{ ask: "a", options: ["A案", "Ａ案"] }], /同じ選択肢/);
  refused(one({ recommended_reason: undefined }), /一緒に/);
  refused(one({ recommended: undefined }), /一緒に/);
  refused(one({ recommended: "無い案" }), /同じ文/);
  refused(one({ recommended_reason: "う".repeat(WHY_MAX + 1) }), /80字まで/);
});

test("本番に出す許可は、報告の選択肢では聞けない(選択肢にあっても、決める事にあっても断る)", () => {
  refused([{ ask: "本番に出してよいか", options: ["はい", "いいえ"] }], /ask_human/);
  refused([{ ask: "次はどうするか", options: ["ＤＥＰＬＯＹする", "待つ"] }], /ask_human/);
  assert.equal(parsed([{ ask: "本番の撮影は、いつにするか", options: ["今週", "来週"] }]).length, 1);
});

test("残した物を読む: 形の違う記録は捨て、勧めの番号が外れていれば勧めなしにする", () => {
  const d = parsed(TWO);
  assert.deepEqual(readDecisions(JSON.parse(JSON.stringify(d))), d);
  for (const v of [undefined, "x", [null], [{ ask: 1, options: ["a", "b"] }], [{ ask: "a", options: ["b"] }], [{ ask: "a", options: ["b", 2] }], [{ ask: "a", options: ["1", "2", "3", "4", "5"] }]]) assert.deepEqual(readDecisions(v), []);
  assert.equal(readDecisions([{ ask: "a", options: ["b", "c"], pick: 2, why: 3 }])[0].pick, null);
  assert.equal(readDecisions([{ ask: "a", options: ["b", "c"], pick: -1 }])[0].pick, null);
  assert.equal(readDecisions([{ ask: "a", options: ["b", "c"], pick: 1, why: 3 }])[0].why, null);
});

test("押した物: 選択肢・聞き返す・あとで の1つだけ。範囲の外は合わない", () => {
  const d = parsed(TWO)[1];
  for (const p of [{ opt: 0 }, { opt: 2 }, { back: 0 }, { back: ASK_BACK.length - 1 }, { later: true }]) assert.equal(validPick(d, p), true, JSON.stringify(p));
  for (const p of [null, 0, {}, { opt: 3 }, { opt: -1 }, { opt: 0.5 }, { opt: "0" }, { back: ASK_BACK.length }, { back: -1 }, { later: false }, { opt: 0, later: true }]) assert.equal(validPick(d, p), false, JSON.stringify(p));
});

test("短い返事: 押した順でなく、決める事の番号の順。まだの物は飛ばす", () => {
  assert.equal(shortReply([{ opt: 0 }, { opt: 1 }]), "1ア 2イ");
  assert.equal(shortReply([null, { opt: 3 }]), "2エ");
  assert.equal(shortReply([{ back: 1 }, { later: true }]), "1「違いは何?」 2あとで");
});

test("勧めのとおり: 全部に勧めがある時だけ、まとめて送れる", () => {
  const d = parsed(TWO);
  assert.equal(recommendedPicks(d), null);
  assert.deepEqual(recommendedPicks([d[0]]), [{ opt: 0 }]);
  assert.equal(recommendedPicks([]), null);
});

test("AI へ渡す文: 1行目は短い返事、添えた文、下に記号の意味", () => {
  const d = parsed(TWO);
  assert.deepEqual(composeReply(d, [{ opt: 1 }, { opt: 2 }], " 色は青で "), {
    text: `1イ 2ウ\n色は青で\n\n${LEGEND_HEAD}\n1. 見出しは、どちらにするか → イ「毎日を軽くする」で進める\n2. 写真を撮り直すか → ウ「写真を外す」で進める`,
  });
  const t = composeReply(d, [{ back: 0 }, { later: true }]);
  assert.ok("text" in t);
  assert.match(t.text, /^1「もっと分かりやすく」 2あとで\n\n/);
  assert.match(t.text, /聞き返し「もっと分かりやすく」。まだ決めていない。答えてから/);
  assert.match(t.text, /あとで決める。この件は進めず、次の報告でもう一度出す/);
  for (const bad of [undefined, [{ opt: 0 }], [{ opt: 0 }, null], [{ opt: 0 }, { opt: 3 }], [{ opt: 0 }, { opt: 0 }, { opt: 0 }]]) assert.ok("error" in composeReply(d, bad), JSON.stringify(bad));
  assert.ok("error" in composeReply([], []));
  assert.ok("error" in composeReply(d, [{ opt: 0 }, { opt: 0 }], "あ".repeat(NOTE_MAX + 1)));
});

test("人間の画面: 記号の意味だけを外し、添えた文と、後から足された行は残す", () => {
  const d = parsed(TWO);
  const t = composeReply(d, [{ opt: 0 }, { opt: 0 }], "1. 色は青 → 濃い方");
  assert.ok("text" in t);
  assert.equal(stripLegend(t.text), "1ア 2ア\n1. 色は青 → 濃い方");
  assert.equal(stripLegend(`🔙 差し戻し: ${t.text}\n(やり直しは次回分 #9 に引き継いだ)`), "🔙 差し戻し: 1ア 2ア\n1. 色は青 → 濃い方\n(やり直しは次回分 #9 に引き継いだ)");
  for (const same of ["ふつうの文", `見出しだけ\n${LEGEND_HEAD}\nほかの文`, `${LEGEND_HEAD}\n1. a → b`]) assert.equal(stripLegend(same), same);
});

test("報告と一緒に残り、AI の画面と報告の記録から読める。付けない報告には出ない", () => {
  const t = reported(TWO);
  assert.deepEqual(latestDecisions(t.id), parsed(TWO));
  const th = aiFeed().flatMap((c) => c.threads).find((x) => x.task.id === t.id)!;
  assert.deepEqual(th.messages.find((m) => m.kind === "report")!.decisions, parsed(TWO));
  const plain = reported();
  assert.deepEqual(latestDecisions(plain.id), []);
  const row = getTaskActivity(plain.id).find((a) => (a.detail ?? "").includes('"kind":"report"'))!;
  assert.equal("decisions" in JSON.parse(row.detail!), false);
  assert.deepEqual(latestDecisions("無いタスク"), []);
});

test("押して返す: 続けて依頼した事になり、AI には意味つき、人間の画面には短い返事だけが出る", async () => {
  const t = reported(TWO);
  const r = await review(t.id, { action: "reject", picks: [{ opt: 0 }, { back: 1 }], note: "急がない", reportedAt: t.reportedAt });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(getTask(t.id)!.status, "todo");
  const rej = lastReject(t.id)!;
  assert.match(rej.text, /^🔙 差し戻し: 1ア 2「違いは何\?」\n急がない\n\n【記号の意味】\n1\. 見出しは、どちらにするか → ア「小さな力で動かす」で進める\n2\. /);
  assert.deepEqual(rej.picks, [{ opt: 0 }, { back: 1 }]);
  // AI が読む指示書には、意味が付く
  assert.match(buildBriefing(t.id)!.markdown, /ア「小さな力で動かす」で進める/);
  // 人間の画面には付かない
  const th = aiFeed().flatMap((c) => c.threads).find((x) => x.task.id === t.id)!;
  assert.equal(th.messages.find((m) => m.kind === "reject")!.text, "🔙 差し戻し: 1ア 2「違いは何?」\n急がない");
});

test("押して返す: 見ていた報告が古い時・形が違う時・AI の鍵・ほかの選び方では断り、報告は待ったまま", async () => {
  const t = reported(TWO);
  const ok = { action: "reject", picks: [{ opt: 0 }, { opt: 0 }], reportedAt: t.reportedAt };
  assert.match(String((await review(t.id, { ...ok, reportedAt: "2020-01-01T00:00:00.000Z" })).json.error), /報告が新しく/);
  assert.equal((await review(t.id, { ...ok, reportedAt: undefined })).status, 400);
  assert.equal((await review(t.id, { ...ok, picks: [{ opt: 0 }] })).status, 400);
  assert.equal((await review(t.id, { ...ok, picks: null })).status, 400);
  assert.equal((await review(t.id, { ...ok, action: "approve" })).status, 400);
  assert.equal((await review(t.id, ok, true)).status, 403);
  assert.equal((await review("無いタスク", ok)).status, 404);
  assert.equal(getTask(t.id)!.reportedAt, t.reportedAt);
  assert.equal(lastReject(t.id), null);
  assert.equal((await review(t.id, ok)).status, 200);
  // 返した後の2回目は断る
  assert.equal((await review(t.id, ok)).status, 400);
});

test("文で返す・選択肢の無い報告は、今までどおり(記録に picks を付けない)", async () => {
  const t = reported(TWO);
  assert.equal((await review(t.id, { action: "reject", reason: "別の形で" })).status, 200);
  const rej = lastReject(t.id)!;
  assert.equal(rej.text, "🔙 差し戻し: 別の形で");
  assert.equal("picks" in rej, false);
  const plain = reported();
  assert.match(String((await review(plain.id, { action: "reject", picks: [], reportedAt: plain.reportedAt })).json.error), /選ぶ物がありません/);
});

test("次の報告: 前の報告の選択肢は残さない", () => {
  const t = reported(TWO);
  reviewTask(t.id, "reject", "続けて", "human");
  updateTask(t.id, { status: "doing" }, `ai:${BIZ}`);
  completeTask(t.id, REPORT, `ai:${BIZ}`);
  assert.deepEqual(latestDecisions(t.id), []);
});

test("AI が REST で報告する時も、同じ形で受けて、同じ訳で断る", async () => {
  const mk = () => {
    const t = createTask({ title: `DC1625 rest ${++n}`, status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
    updateTask(t.id, { status: "doing" }, `ai:${BIZ}`);
    return t;
  };
  const patch = async (id: string, body: unknown) => {
    const r = await taskPatch(req(`/api/tasks/${id}`, { method: "PATCH", body, ai: true }), params(id));
    return { status: r.status, json: (await r.json()) as { error?: string } };
  };
  const t = mk();
  assert.match((await patch(t.id, { status: "done", report: REPORT, decisions: [{ ask: "a", options: ["b"] }] })).json.error!, /2〜4個/);
  assert.match((await patch(t.id, { status: "done", report: REPORT, purpose: "あ".repeat(PURPOSE_MAX + 1) })).json.error!, /60字まで/);
  assert.equal(getTask(t.id)!.reportedAt, null);
  assert.equal((await patch(t.id, { status: "done", report: REPORT, decisions: TWO, purpose: "春に公開するため" })).status, 200);
  assert.deepEqual(latestDecisions(t.id), parsed(TWO));
  assert.equal(getTask(t.id)!.purpose, "春に公開するため");
  const g = (await (await taskGet(req(`/api/tasks/${t.id}`, { method: "GET" }), params(t.id))).json()) as { purposeLine: string | null };
  assert.equal(g.purposeLine, "春に公開するため");
});

test("何のため: 計画の目的 → AI の1行 → 親の題名 の順。無ければ出さない", () => {
  assert.equal(purposeLine(reported()), null);
  assert.equal(purposeLine(reported(undefined, { purpose: "春に公開するため" })), "春に公開するため");
  const parent = createTask({ title: "会社のページを作る", status: "todo", assigneeType: "human" }, "human");
  const bare = reported(undefined, { parentId: parent.id });
  assert.equal(purposeLine(bare), "「会社のページを作る」の一部");
  const own = reported(undefined, { parentId: parent.id, purpose: "春に公開するため" });
  assert.equal(purposeLine(own), "春に公開するため");
  setPlanNote(parent.id, { purpose: "お客さんに仕事を知ってもらう" }, "human");
  assert.equal(purposeLine(own), "会社のページを作る: お客さんに仕事を知ってもらう");
  assert.equal(purposeLine(getTask(parent.id)!), "お客さんに仕事を知ってもらう");
  setPlanNote(parent.id, { name: "会社のページ" }, "human");
  assert.equal(purposeLine(own), "会社のページ: お客さんに仕事を知ってもらう");
  const labeled = reported(undefined, { parentId: parent.id, title: "【DC展示会】案内を作る" });
  setPlanNote("label:DC展示会", { purpose: "見本を見てもらう" }, "human");
  assert.equal(purposeLine(labeled), "見本を見てもらう");
  const many = purposesOf([own.id, labeled.id, own.id]);
  assert.deepEqual([many.size, many.get(own.id), many.get(labeled.id)], [2, "会社のページ: お客さんに仕事を知ってもらう", "見本を見てもらう"]);
  assert.equal(purposesOf([]).size, 0);
  assert.equal(aiFeed().flatMap((c) => c.threads).find((x) => x.task.id === labeled.id)!.purpose, "見本を見てもらう");
});

test("何のため: 書かない報告では前の1行を残し、日課の次の回へ写す", () => {
  const t = reported(undefined, { purpose: "毎週の記録を残すため", recur: "week" });
  reviewTask(t.id, "reject", "続けて", "human");
  updateTask(t.id, { status: "doing" }, `ai:${BIZ}`);
  completeTask(t.id, REPORT, `ai:${BIZ}`);
  assert.equal(getTask(t.id)!.purpose, "毎週の記録を残すため");
  spawnNextRecurrence(getDb().select().from(tasks).where(eq(tasks.id, t.id)).get()!);
  assert.equal(getDb().get<{ p: string }>(sql`SELECT purpose AS p FROM tasks WHERE recur_from = ${t.id}`)!.p, "毎週の記録を残すため");
});

test("何のため: 質問と一緒に書け、質問の一覧に出る。長すぎれば、判断待ちに変えずに断る", async () => {
  const t = createTask({ title: `DC1625 質問 ${++n}`, status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  assert.throws(() => askQuestion(t.id, "どちらにしますか", ["A", "B"], `ai:${BIZ}`, { purpose: "あ".repeat(PURPOSE_MAX + 1) }), /60字まで/);
  assert.equal(getTask(t.id)!.status, "todo");
  askQuestion(t.id, "どちらにしますか", ["A", "B"], `ai:${BIZ}`, { purpose: "春に公開するため" });
  const list = ((await (await questionsGet(req("/api/questions", { method: "GET" }))).json()) as { questions: { taskId: string; purpose?: string }[] }).questions;
  assert.equal(list.find((q) => q.taskId === t.id)!.purpose, "春に公開するため");
  assert.deepEqual(parsePurpose(undefined), { purpose: undefined });
  assert.deepEqual(parsePurpose(" a\n b "), { purpose: "a b" });
  assert.ok("error" in parsePurpose("  "));
});

test("報告の書き方の決まりに、選択肢を付ける事が載る", () => {
  assert.ok(REPORT_RULES_BRIEF.includes(REPORT_RULES_DECISIONS));
  assert.ok(reportRulesMarkdown().includes(REPORT_RULES_DECISIONS));
});

/** 背景と、決めないとどうなるか を付けた決める事(#1742) */
const GROUNDED = TWO.map((d) => ({ ...d, background: "写真の色が2とおり届いた", if_undecided: "印刷の締切に間に合わない" }));

/** MCP の道具を、HTTP の口から1回呼ぶ */
async function mcp(name: string, args: Record<string, unknown>): Promise<{ isError?: boolean; text: string }> {
  const res = await mcpRoute(
    new NextRequest("http://localhost/api/mcp", {
      method: "POST",
      headers: { authorization: "Bearer sk-1625", "x-actor-id": BIZ, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    })
  );
  const body = await res.text();
  const data = JSON.parse(body.includes("data:") ? body.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).filter(Boolean).pop()! : body);
  return { isError: data.result?.isError, text: data.result?.content?.[0]?.text ?? JSON.stringify(data.error) };
}

test("MCP: complete_task に選択肢と「何のため」を付けられ、形が違えば報告を受け付けない。「何のため」がどこにも無い報告と質問も、受け付けない(#1742)", async () => {
  const mk = () => {
    const t = createTask({ title: `DC1625 mcp ${++n}`, status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
    updateTask(t.id, { status: "doing" }, `ai:${BIZ}`);
    return t;
  };
  const t = mk();
  const bad = await mcp("complete_task", { id: t.id, report: REPORT, decisions: [{ ask: "本番に出すか", options: ["出す", "待つ"] }] });
  assert.equal(bad.isError, true);
  assert.match(bad.text, /報告を受け付けませんでした。[\s\S]*ask_human で聞いてください/);
  assert.equal((await mcp("complete_task", { id: t.id, report: REPORT, purpose: " " })).isError, true);
  assert.equal(getTask(t.id)!.reportedAt, null);
  // 背景と、決めないとどうなるかの無い決める事(#1742)
  const groundless = await mcp("complete_task", { id: t.id, report: REPORT, decisions: TWO, purpose: "春に公開するため" });
  assert.equal(groundless.isError, true);
  assert.match(groundless.text, /decisions の1つ目[^\n]*背景が有りません/);
  assert.equal(getTask(t.id)!.reportedAt, null);
  const good = await mcp("complete_task", { id: t.id, report: REPORT, decisions: GROUNDED, purpose: "春に公開するため" });
  assert.ok(!good.isError, good.text);
  assert.deepEqual(latestDecisions(t.id), parsed(GROUNDED));
  assert.equal(latestDecisions(t.id)[0].background, "写真の色が2とおり届いた");
  assert.equal(getTask(t.id)!.purpose, "春に公開するため");
  // どこにも無い時は受け付けない。計画や親から出せる時と、前に書いてある時は、書かなくてよい
  const bare = mk();
  const refused = await mcp("complete_task", { id: bare.id, report: REPORT });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /何のためのタスクかが、まだどこにも有りません。purpose に/);
  assert.equal(getTask(bare.id)!.reportedAt, null);
  const child = mk();
  updateTask(child.id, { parentId: t.id }, "human");
  assert.ok(!(await mcp("complete_task", { id: child.id, report: REPORT })).isError, "親の題名から出せる");
  // 見つからないタスクは、「何のため」でなく、見つからない事を返す
  assert.doesNotMatch((await mcp("complete_task", { id: "nope", report: REPORT })).text, /何のため/);
  const silent = await mcp("ask_human", { task_id: bare.id, question: "どちらにしますか", options: ["A", "B"] });
  assert.equal(silent.isError, true);
  assert.match(silent.text, /質問を受け付けませんでした。[\s\S]*purpose に/);
  assert.equal(getTask(bare.id)!.status, "doing", "断った質問で、判断待ちに変わらない");
  const q = mk();
  assert.ok(!(await mcp("ask_human", { task_id: q.id, question: "どちらにしますか", options: ["A", "B"], purpose: "秋の展示のため" })).isError);
  assert.equal(getTask(q.id)!.purpose, "秋の展示のため");
});

test("#1788 人間に見せる所では、記号でなく選んだ文を出す", () => {
  const [head, photo] = parsed(TWO);
  assert.equal(pickText(head, { opt: 1 }), "毎日を軽くする");
  assert.equal(pickText(head, { back: 1 }), `聞き返す「${ASK_BACK[1]}」`);
  assert.equal(pickText(head, { later: true }), "あとで決める");
  // 1つなら文だけ。2つ以上は、どの問いへの答えかが分かるように番号を付ける
  assert.equal(replyWords([head], [{ opt: 0 }]), "小さな力で動かす");
  assert.equal(replyWords([head, photo], [{ opt: 0 }, { opt: 2 }]), "1. 小さな力で動かす 2. 写真を外す");
  // AI へ送る文は、短い形のまま
  const sent = composeReply([head, photo], [{ opt: 0 }, { opt: 2 }]);
  assert.ok("text" in sent && sent.text.startsWith("1ア 2ウ\n"));
});

test("#1788 並びの場所は、いちばん長くなる中身に合わせて取る", () => {
  const long = "写真を全部撮り直してから、次の週に出す";
  assert.equal(longestPick(parsed([{ ask: "写真", options: ["今のまま", long] }])[0]), long);
  // 選択肢が短い時は、聞き返す言葉のほうが長い
  const short = longestPick(parsed([{ ask: "色", options: ["赤", "青"] }])[0]);
  assert.ok(ASK_BACK.some((_, back) => pickText({ ask: "色", options: ["赤", "青"], pick: null, why: null }, { back }) === short));
  assert.ok(short.length >= "まだ選んでいません".length);
});

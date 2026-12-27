/**
 * #1524 ホームの計画カードを分かりやすくする。1枚に出すのは「今の1件」と「その次」だけで、同じタスクは1回だけ出す。
 * 人間は見本を見て「この案で作る」を選んだ(質問670)。決まりは components/planCard.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { afterOf, idleTag, moreYours, neckWhy, nowStep, reportLine, shortName, turnOf, waitAfter, type CardPlan, type CardStep } from "../components/planCard";
import { actorInfo } from "../components/types";

let n = 0;
function st(title: string, over: Partial<CardStep> = {}): CardStep {
  n++;
  return {
    id: `s${n}`,
    seq: 900 + n,
    title,
    step: n,
    status: "todo",
    assigneeType: "human",
    assigneeId: null,
    claimedBy: null,
    dueDate: null,
    blocked: false,
    openPrereqs: [],
    waitingOn: null,
    waitingFor: null,
    ...over,
  };
}
function plan(steps: CardStep[], over: Partial<CardPlan> = {}): CardPlan {
  return { kind: "parent", steps, next: steps[0] ?? null, after: steps[1] ?? null, stuck: [], chief: null, ...over };
}

const NOW = new Date("2031-03-10T12:00:00Z");

test("今の1件: 人間が決めた詰まりを先に選び、詰まりの印を付ける", () => {
  const a = st("1-4 腕3台を並べて比べる");
  const b = st("2-1 仕様を表で並べる");
  const rep = st("M2c カメラの絵を保存する", { status: "doing", waitingOn: "report" });
  const p = plan([a, b, rep], { next: a, after: b, stuck: [rep], chief: { bottleneck: { taskId: b.id, seq: b.seq, title: b.title, dueDate: null } } });
  assert.deepEqual(nowStep(p), { step: b, neck: true }, "あなたの番の段があっても、決めた詰まりが先");
});

test("今の1件: 詰まりの段が段の一覧に無い時は、詰まりの欄から段の形を作る", () => {
  const a = st("段A");
  const p = plan([a], {
    chief: { bottleneck: { taskId: "gone", seq: 77, title: "外の段", dueDate: "2031-03-12", status: "doing", assigneeType: "ai", assigneeId: "claude-code:x", claimedBy: "ai:claude-code:x" } },
  });
  const r = nowStep(p)!;
  assert.equal(r.neck, true);
  assert.equal(r.step.id, "gone");
  assert.equal(r.step.title, "外の段");
  assert.equal(r.step.seq, 77);
  assert.equal(r.step.dueDate, "2031-03-12");
  assert.equal(r.step.status, "doing");
  assert.equal(r.step.assigneeType, "ai");
  assert.equal(r.step.claimedBy, "ai:claude-code:x");
  assert.equal(r.step.blocked, false);
  assert.deepEqual(r.step.openPrereqs, []);
  // 欄が足りない詰まりは、人間の Todo として見る
  const bare = nowStep(plan([a], { chief: { bottleneck: { taskId: "g2", seq: null, title: "t", dueDate: null } } }))!;
  assert.deepEqual([bare.step.status, bare.step.assigneeType, bare.step.assigneeId, bare.step.claimedBy], ["todo", null, null, null]);
});

test("今の1件: 詰まりが無ければ、あなたの番で止まっている段(報告・質問)。他者待ちは選ばない", () => {
  const a = st("次の段");
  const other = st("管理会社に聞く", { waitingOn: "other", waitingFor: "管理会社" });
  const q = st("質問の段", { status: "waiting", waitingOn: "question" });
  const p = plan([a, other, q], { next: a, stuck: [other, q] });
  assert.deepEqual(nowStep(p), { step: q, neck: false }, "他者待ちを飛ばして、あなたの番の段");
  const p2 = plan([a, other], { next: a, stuck: [other] });
  assert.deepEqual(nowStep(p2), { step: a, neck: false }, "あなたの番が無ければ次の段");
  assert.equal(nowStep(plan([], { next: null, after: null })), null, "次の段も無ければ出さない");
  assert.deepEqual(nowStep(plan([a], { stuck: undefined, chief: undefined })), { step: a, neck: false }, "止まっている段の欄が無い時も次の段");
});

test("その次: 今の1件が次の段ならその次の段、違えば次の段。今の1件と同じ段は出さない", () => {
  const a = st("A");
  const b = st("B");
  const c = st("C");
  const p = plan([a, b, c], { next: a, after: b });
  assert.equal(afterOf(p, a), b, "次の段が今の1件なら、その次");
  assert.equal(afterOf(p, c), a, "今の1件がほかの段なら、次の段");
  assert.equal(afterOf(plan([a, b], { next: b, after: b }), b), null, "その次が今の1件と同じなら出さない");
  assert.equal(afterOf(plan([a], { next: a, after: null }), a), null, "その次が無い");
  assert.equal(afterOf(p, null), null, "今の1件が無ければ出さない");
  assert.equal(afterOf(plan([a, b], { next: null, after: b }), a), b, "次の段が無い時は、その次を出す");
});

test("段の短い呼び名: 題名の頭の符号。無ければ #番号、どちらも無ければ題名の頭", () => {
  assert.equal(shortName({ title: "1-4 SO-101 と形の違う腕3台を比べる", seq: 952 }), "1-4");
  assert.equal(shortName({ title: "M2c 手首と真上にカメラを付ける", seq: 1270 }), "M2c");
  assert.equal(shortName({ title: "【MuJoCo 実務】M7v 学習を回す", seq: 1271 }, "label"), "M7v", "計画の名前の【】を外してから見る");
  assert.equal(shortName({ title: "【MuJoCo 実務】M7v 学習を回す", seq: 1271 }, "parent"), "#1271", "【】を外さない計画では、頭は符号でない");
  assert.equal(shortName({ title: "Setup 環境を作る", seq: 5 }), "#5", "数字の無い英単語は符号にしない");
  assert.equal(shortName({ title: "T5 申し込む", seq: 6 }), "T5");
  assert.equal(shortName({ title: "ABCDEFG1 長すぎる符号", seq: 7 }), "#7", "7字より長い頭は符号にしない");
  assert.equal(shortName({ title: "書類を集めて管理会社に送る", seq: null }), "書類を集めて管理会社…", "番号も無ければ題名の頭10字");
  assert.equal(shortName({ title: "書類を集める", seq: null }), "書類を集める");
  assert.equal(shortName({ title: "12345678901", seq: null }), "1234567890…", "空白の無い数字の題名は符号にしない");
});

test("前提の呼び名: 計画の中の前提の符号。2つ以上は「ほかN件」。計画の外だけなら「ほかのタスク」", () => {
  const a = st("1-4 比べる");
  const b = st("1-5 選ぶ");
  const c = st("2-1 並べる", { blocked: true, openPrereqs: [a.id] });
  const d = st("2-2 買う", { blocked: true, openPrereqs: [a.id, b.id] });
  const e = st("外待ち", { blocked: true, openPrereqs: ["outside"] });
  const f = st("外と中", { blocked: true, openPrereqs: ["outside", b.id] });
  const p = plan([a, b, c, d, e, f]);
  assert.equal(waitAfter(p, a), null, "前提が無い");
  assert.equal(waitAfter(p, c), "1-4");
  assert.equal(waitAfter(p, d), "1-4 ほか1件");
  assert.equal(waitAfter(p, e), "ほかのタスク");
  assert.equal(waitAfter(p, f), "1-5 ほか1件", "計画の中の前提を名前に使い、外の前提は数に入れる");
});

test("頭の札: 誰の番か", () => {
  const a = st("1-4 比べる");
  const p = plan([a]);
  assert.deepEqual(turnOf(p, st("x", { status: "doing", waitingOn: "report" })), { text: "あなたの番: 報告を読む", tone: "you" });
  assert.deepEqual(turnOf(p, st("x", { status: "waiting", waitingOn: "question" })), { text: "あなたの番: 質問に答える", tone: "you" });
  assert.deepEqual(turnOf(p, st("x", { waitingOn: "other", waitingFor: "管理会社" })), { text: "管理会社の返事待ち", tone: "wait" });
  assert.deepEqual(turnOf(p, st("x", { waitingOn: "other", waitingFor: "" })), { text: "ほかの人の返事待ち", tone: "wait" });
  assert.deepEqual(turnOf(p, st("x", { blocked: true, openPrereqs: [a.id] })), { text: "1-4 の後に始める", tone: "wait" });
  // 前提を待つ印だけあって、前提の番号が無い時は、誰がやるかで書く
  assert.deepEqual(turnOf(p, st("x", { blocked: true, openPrereqs: [] })), { text: "あなたがやる", tone: "you" });
  const ai = { assigneeType: "ai", assigneeId: "claude-code:business" } as const;
  const label = actorInfo("ai:claude-code:business").label;
  assert.deepEqual(turnOf(p, st("x", { ...ai, status: "doing" })), { text: `${label} が作業中`, tone: "ai" });
  assert.deepEqual(turnOf(p, st("x", { ...ai, claimedBy: "ai:claude-code:business" })), { text: `${label} が作業中`, tone: "ai" }, "占有していれば作業中");
  assert.deepEqual(turnOf(p, st("x", { ...ai })), { text: `${label} の番`, tone: "ai" }, "まだ取りかかっていない");
  assert.deepEqual(turnOf(p, st("x", { status: "doing" })), { text: "あなたがやる", tone: "you" });
  assert.deepEqual(turnOf(p, st("x", { ...ai, status: "doing", reportedAt: "x", waitingOn: "report" })).tone, "you", "AI の段でも、報告待ちはあなたの番");
});

test("報告した AI と日: 今日・昨日・N日前に。報告待ちでなければ出さない", () => {
  const label = actorInfo("ai:claude-code:business").label;
  const r = (at: string, by: string | null = "ai:claude-code:business") => reportLine(st("x", { status: "doing", waitingOn: "report", reportedAt: at, reportedBy: by }), NOW);
  assert.equal(r("2031-03-10T03:00:00Z"), `${label} が今日報告`);
  assert.equal(r("2031-03-09T05:00:00Z"), `${label} が昨日報告`);
  assert.equal(r("2031-03-07T05:00:00Z"), `${label} が3日前に報告`);
  assert.equal(r("2031-03-10T03:00:00Z", null), "AI が今日報告", "報告した AI が分からない時");
  assert.equal(reportLine(st("x", { waitingOn: "question", reportedAt: "2031-03-10T03:00:00Z" }), NOW), null, "質問待ちには出さない");
  assert.equal(reportLine(st("x", { waitingOn: "report", reportedAt: null }), NOW), null, "報告の時刻が無い");
});

test("動きなしの札: 今日は出さない。1日から薄く、7日から赤", () => {
  assert.equal(idleTag(null, NOW), null);
  assert.equal(idleTag(undefined, NOW), null);
  assert.equal(idleTag("2031-03-10T03:00:00Z", NOW), null, "今日動いた");
  assert.deepEqual(idleTag("2031-03-09T05:00:00Z", NOW), { text: "1日 動きなし", warn: false });
  assert.deepEqual(idleTag("2031-03-04T05:00:00Z", NOW), { text: "6日 動きなし", warn: false });
  assert.deepEqual(idleTag("2031-03-03T05:00:00Z", NOW), { text: "7日 動きなし", warn: true }, "7日で赤");
  assert.deepEqual(idleTag("2031-02-26T05:00:00Z", NOW), { text: "12日 動きなし", warn: true });
});

test("ほかに あなたの番: 今の1件を除いた、報告・質問を待つ段の数。他者待ちは数えない", () => {
  const r1 = st("r1", { waitingOn: "report" });
  const r2 = st("r2", { waitingOn: "question" });
  const o = st("o", { waitingOn: "other" });
  const p = plan([r1, r2, o], { stuck: [r1, r2, o] });
  assert.equal(moreYours(p, r1.id), 1);
  assert.equal(moreYours(p, "none"), 2);
  assert.equal(moreYours(p, null), 2);
  assert.equal(moreYours(plan([r1], { stuck: undefined }), null), 0);
});

test("今の詰まりの訳から、カードの締切の札と重なる所を外す", () => {
  assert.equal(neckWhy("締切 12/20 を過ぎた・後ろで8件が待つ・6日 進んでいない"), "後ろで8件が待つ・6日 進んでいない");
  assert.equal(neckWhy("締切が今日"), null);
  assert.equal(neckWhy("予定日 12/20 を過ぎた・予定日を4回動かした"), "予定日 12/20 を過ぎた・予定日を4回動かした");
  assert.equal(neckWhy(null), null);
  assert.equal(neckWhy(undefined), null);
  assert.equal(neckWhy(""), null);
});

test("今の1件: 秘書が選んだ詰まりより、あなたの番の段(報告・質問)を先に出す。人間が決めた詰まりは、いちばん先(#1754)", () => {
  const neck = st("詰まりの段");
  const yours = st("報告を読む段", { waitingOn: "report" });
  const next = st("次の段");
  const p = (setBy: "chief" | "human", stuck: CardStep[]): CardPlan => ({
    kind: "label",
    steps: [neck, yours, next],
    next,
    after: null,
    stuck,
    chief: { bottleneck: { taskId: neck.id, seq: neck.seq, title: neck.title, dueDate: null, setBy } },
  });
  assert.deepEqual([nowStep(p("chief", [yours]))!.step.id, nowStep(p("chief", [yours]))!.neck], [yours.id, false]);
  assert.deepEqual([nowStep(p("chief", []))!.step.id, nowStep(p("chief", []))!.neck], [neck.id, true]);
  assert.deepEqual([nowStep(p("human", [yours]))!.step.id, nowStep(p("human", [yours]))!.neck], [neck.id, true]);
  // 詰まりの段そのものがあなたの番なら、詰まりの印を付けて出す
  const both = { ...p("chief", [{ ...neck, waitingOn: "question" as const }]) };
  assert.deepEqual([nowStep(both)!.step.id, nowStep(both)!.neck], [neck.id, true]);
});

/**
 * 文の中のタスクの番号に、今の題名と状態を添える(#1753)。番号を押した時の小さな窓の3行は、頭の地図(#1744)と同じ
 */
import "./setup";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { addNote, completeTask, createTask, getTask, reviewTask, reviewTaskWithDraft, updateTask } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { setPrerequisites } from "../lib/deps";
import { askLine, decidedOf, gistsOf, maybeOld, needsDecided, nextOf, plainFirstLine, rowsBySeq } from "../lib/gist";
import { refState } from "../lib/refState";
import { shortRefTitle, thisTitleNear } from "../lib/taskRefs";
import { chosenWords, composeReply, parseDecided, parseDecisions, readDecided, DECIDED_MAX, DECIDED_NONE } from "../lib/reportDecisions";
import { replyFromPicks } from "../lib/reportReply";
import { issueSession, SESSION_COOKIE } from "../lib/auth";
import { GET } from "../app/api/tasks/ref/route";
import { PATCH as taskPatch } from "../app/api/tasks/[id]/route";
import { POST as mcpRoute } from "../app/api/mcp/route";
import { TaskRefView } from "../components/TaskRefLink";
import CommentBody, { newRefSeen, refNodes, TextWithTaskRefs } from "../components/CommentBody";

const AI = "ai:claude-code:haruki";
const REPORT = "## 何の話か\n棚を選ぶ件です。\n\n## あなたの分\nあなたの分は、ありません";
const mk = (title: string, extra = {}) => createTask({ title, status: "todo", assigneeType: "ai", ...extra }, "human");
const decisions = (parseDecisions([
  { ask: "棚の色", options: ["白", "黒"], background: "2色で迷った", if_undecided: "注文できない" },
  { ask: "いつ買うか", options: ["今週", "来週"], background: "売り切れが近い", if_undecided: "注文できない" },
]) as { decisions: never[] }).decisions;

beforeEach(() => {
  for (const t of ["task_deps", "questions", "activity_log", "tasks"]) getDb().run(sql`DELETE FROM ${sql.raw(t)}`);
});
/** 記録の時刻をずらす(同じミリ秒に並ぶと、前後が決まらない) */
const tick = () => {
  const until = Date.now() + 3;
  while (Date.now() < until);
};

test("状態の言葉: 済んだ物・人間の番・AI の番・待つ物を分ける", () => {
  const base = { status: "todo", assigneeType: "human" };
  const say = (x: object) => refState({ ...base, ...x }, "2026-12-27").label;
  assert.equal(say({ status: "done" }), "済み");
  assert.equal(say({ status: "archived" }), "片付けた");
  assert.equal(say({ status: "waiting" }), "あなたの番");
  assert.equal(say({ status: "doing", assigneeType: "ai", reportedAt: "x" }), "あなたの番");
  assert.equal(say({ status: "doing", assigneeType: "ai" }), "AIが作業中");
  assert.equal(say({ status: "doing" }), "あなたが作業中");
  assert.equal(say({ waitingFor: "店" }), "返事待ち");
  assert.equal(say({ scheduledDate: "2027-01-05" }), "1/5から");
  assert.equal(say({ scheduledDate: "2026-12-27" }), "あなたがやる", "今日の物は、もう始められる");
  assert.equal(say({ assigneeType: "ai" }), "AIの番");
  assert.equal(say({ status: "backlog" }), "いつか");
  assert.equal(say({ status: "inbox" }), "未整理");
  const blocked = (x: object) => refState({ ...base, ...x }, "2026-12-27", true).label;
  assert.equal(blocked({ assigneeType: "ai" }), "前提待ち", "前提が済むまで、AI も動けない");
  assert.equal(blocked({}), "前提待ち");
  assert.equal(blocked({ status: "waiting" }), "あなたの番", "先に、あなたの答えを待っている");
  assert.equal(blocked({ status: "doing", assigneeType: "ai" }), "AIが作業中", "もう始めた物は、始めたと出す");
});

test("題名を切る時は、頭の計画の名前から落とす", () => {
  const [a, b] = ["【確かめ用の計画】棚の幅を測って紙に書く", "【確かめ用の計画】棚の色を3つから選ぶ"];
  assert.equal(shortRefTitle(a, 10), "棚の幅を測って紙に書…");
  assert.equal(shortRefTitle(b, 10), "棚の色を3つから選ぶ", "落として収まれば、切らない");
  assert.equal(shortRefTitle("【棚】幅を測る", 10), "【棚】幅を測る", "切らずに済む時は、残す");
});

test("取り下げた質問は、決まった事に数えない", () => {
  const t = mk("棚を買う");
  askQuestion(t.id, "白と黒のどちらにしますか", ["白", "黒"], AI);
  updateTask(t.id, { status: "todo" }, "human");
  assert.equal(getDb().get<{ a: string }>(sql`SELECT answer AS a FROM questions WHERE task_id = ${t.id}`)!.a.startsWith("(取り下げ:"), true);
  assert.equal(decidedOf([t.id]).size, 0);
});

test("質問は、経緯でなく、決めてほしい事の1文を出す", () => {
  assert.equal(askLine("## 何の話か\n棚を置く件です。店は決まりました。\n\n## あなたの分\n棚の色は、白と黒のどちらにしますか。白を勧めます"), "棚の色は、白と黒のどちらにしますか");
  assert.equal(askLine("棚の件です。どの店で買いますか?"), "どの店で買いますか?");
  assert.equal(askLine("1. 白にしてよいですか"), "白にしてよいですか");
  assert.equal(askLine("棚の色を選んでください"), "棚の色を選んでください", "問いの形が無ければ、最初の行");
  assert.equal(askLine("| 幅は足りるか |\n棚の件です"), "| 幅は足りるか |", "表の行は、問いに数えない");
});

test("報告に書いた決まった事: 「なし」は出さない", () => {
  assert.equal(readDecided("幅は90cm"), "幅は90cm");
  for (const v of [undefined, null, "", 1, DECIDED_NONE]) assert.equal(readDecided(v), null);
});

test("題名が番号の横に、かっこ無しで書いてあれば、重ねない", () => {
  assert.ok(thisTitleNear("棚の色を3つから選ぶ", "", " 棚の色を3つから選ぶ を先に"));
  assert.ok(thisTitleNear("棚の色を3つから選ぶ", "", ": 棚の色を3つから…"), "途中で切って書いた物");
  assert.ok(thisTitleNear("棚を買う", "次は棚を買う(", ")"));
  assert.ok(!thisTitleNear("棚の色を3つから選ぶ", "", " の棚を先に"));
  assert.ok(!thisTitleNear("棚を買う", "棚を選ぶ(", ")"));
});

const linkText = (html: string) => [...html.matchAll(/<span[^>]*class="task-ref"[^>]*>((?:[^<]|<span[^>]*>[^<]*<\/span>)*)<\/span>/g)].map((m) => m[1].replace(/<[^>]+>/g, ""));

test("画面: 同じ文の2回目からと、表の中は番号だけ。番号の多い行は、題名を短く切る", () => {
  const refs = Object.fromEntries([1, 2, 3, 4].map((n) => [String(n), { id: `id${n}`, title: `${n}番の${"あ".repeat(30)}` }]));
  const one = renderToStaticMarkup(React.createElement(TextWithTaskRefs, { text: "#1 と #2。#1 をもう一度", refs }));
  assert.deepEqual(linkText(one), [`#1「1番の${"あ".repeat(17)}…」`, `#2「2番の${"あ".repeat(17)}…」`, "#1"]);
  const many = renderToStaticMarkup(React.createElement(TextWithTaskRefs, { text: "#1 #2 #3 #4", refs }));
  assert.deepEqual(linkText(many), [1, 2, 3, 4].map((n) => `#${n}「${n}番の${"あ".repeat(7)}…」`));
  // いくつかの行に分けて出す所(AIの要約・現状)でも、2回目は番号だけ
  const seen = newRefSeen();
  const lines = renderToStaticMarkup(React.createElement(React.Fragment, null, refNodes("#1 を先に", seen, refs), refNodes("続きも #1", seen, refs)));
  assert.deepEqual(linkText(lines), [`#1「1番の${"あ".repeat(17)}…」`, "#1"]);
});

test("画面: 飾りの中の番号も、外に書いた題名を見る。リンクの名前の中の番号は、押せる物にしない", () => {
  const html = renderToStaticMarkup(React.createElement(CommentBody, { text: "**#1**「棚を買う」と [#2 の紙](https://example.com/a)" }));
  assert.deepEqual(linkText(html), ["#1"]);
  assert.match(html, /<strong><span role="button"/);
});

test("画面: 番号の札に、今の題名と状態が付く。題名が横に書いてあれば番号だけ。無い番号は、ただの文字", () => {
  const info = { id: "id12", title: "棚を買う", label: "済み", tone: "done" as const };
  const view = (props: object) => renderToStaticMarkup(React.createElement(TaskRefView, { seq: 12, info, ...props }));
  assert.deepEqual(linkText(view({})), ["#12「棚を買う」(済み)"]);
  assert.deepEqual(linkText(view({ title: "前の題名" })), ["#12「棚を買う」(済み)"], "今の題名を先に使う");
  assert.deepEqual(linkText(view({ info: undefined, title: "前の題名" })), ["#12「前の題名」"], "引けるまでは、添えてあった題名");
  assert.deepEqual(linkText(view({ after: "「本棚の件」を先に" })), ["#12"], "別の呼び名でも、横に書いてあれば重ねない");
  assert.deepEqual(linkText(view({ after: " 棚を買う を先に" })), ["#12"]);
  assert.deepEqual(linkText(view({ bare: true })), ["#12"]);
  assert.equal(view({ info: null }), "#12");
});

const HUMAN = () => ({ Cookie: `${SESSION_COOKIE}=${issueSession()}` });
test("受け口: 番号ごとの今の題名と状態を、まとめて返す。人間の画面だけ", async () => {
  const [a, b] = [mk("棚を買う"), mk("机を買う")];
  updateTask(b.id, { status: "done" }, "human");
  updateTask(a.id, { title: "棚の色を選ぶ" }, "human");
  process.env.API_TOKEN = "sk-1753";
  process.env.APP_PASSWORD = "pw-1753";
  try {
    const get = async (q: string, headers: Record<string, string> = HUMAN()) => {
      const r = await GET(new NextRequest(`http://x/api/tasks/ref${q}`, { headers }));
      return { status: r.status, json: await r.json() };
    };
    const refs = (await get(`?ns=${a.seq},${b.seq},99999,x,${a.seq}`)).json.refs;
    assert.deepEqual(refs, {
      [a.seq!]: { id: a.id, title: "棚の色を選ぶ", label: "AIの番", tone: "ai" },
      [b.seq!]: { id: b.id, title: "机を買う", label: "済み", tone: "done" },
    });
    assert.deepEqual((await get("?ns=")).json, { refs: {} });
    const peek = (await get(`?peek=${b.seq}`)).json.peek;
    assert.deepEqual(peek, { id: b.id, seq: b.seq, title: "机を買う", label: "済み", tone: "done", purpose: null, decided: null, next: null });
    for (const bad of ["99999", "x", ""]) assert.equal((await get(`?peek=${bad}`)).status, 404, bad);
    const key = { Authorization: "Bearer sk-1753", "X-Actor-Id": "claude-code:haruki" };
    for (const q of [`?ns=${a.seq}`, `?peek=${a.seq}`]) {
      assert.equal((await get(q, key)).status, 403, q);
      assert.equal((await get(q, {})).status, 401, q);
    }
    assert.equal((await get(`?n=${a.seq}`, key)).status, 200, "番号から ID を引く口は、今までどおり");
  } finally {
    delete process.env.API_TOKEN;
    delete process.env.APP_PASSWORD;
  }
});

test("受け口: 夜に預かっている物の番号には「朝に届く」とだけ添え、小さな窓にも質問の文を出さない", async (ctx) => {
  ctx.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 11, 28, 1, 0) });
  process.env.APP_PASSWORD = "pw-1753";
  delete process.env.NIGHT_HOLD;
  try {
    const t = mk("棚を買う");
    askQuestion(t.id, "夜の色はどれですか", ["白", "黒"], AI);
    const get = async (q: string) => (await GET(new NextRequest(`http://x/api/tasks/ref${q}`, { headers: HUMAN() }))).json();
    const seen = async () => [(await get(`?ns=${t.seq}`)).refs[t.seq!].label, (await get(`?peek=${t.seq}`)).peek.label, (await get(`?peek=${t.seq}`)).peek.next];
    assert.deepEqual(await seen(), ["朝に届く", "朝に届く", null]);
    ctx.mock.timers.setTime(new Date(2026, 11, 28, 7, 0).getTime());
    assert.deepEqual(await seen(), ["あなたの番", "あなたの番", "夜の色はどれですか(あなたが答える)"]);
  } finally {
    process.env.NIGHT_HOLD = "off";
    delete process.env.APP_PASSWORD;
  }
});

const row = (t: { seq: number | null }) => rowsBySeq([t.seq!])[0];

test("最後に決まった事: AI の1行と、人間の答えの、新しい方", () => {
  const t = mk("棚を買う");
  const said = () => decidedOf([t.id]).get(t.id)?.text ?? null;
  assert.equal(said(), null);
  const q = askQuestion(t.id, "## 何の話か\n棚の件です。どちらにしますか", ["白にする", "黒にする"], AI);
  assert.equal(said(), null, "聞いただけでは、決まっていない");
  answerQuestion(q.id, "白にする", "human");
  assert.equal(said(), "あなたの答え: 白にする");
  tick();
  completeTask(t.id, REPORT, AI, { decisions, decided: "棚は白にする。黒は買わない" });
  assert.equal(said(), "棚は白にする。黒は買わない");
  tick();
  const reply = replyFromPicks(t.id, { picks: [{ opt: 1 }, { later: true }], reportedAt: getTask(t.id)!.reportedAt });
  reviewTaskWithDraft(t.id, "reject", reply.text, "human", { picks: reply.picks });
  assert.equal(said(), "あなたの答え: 黒", "「あとで」は、決まった事に入れない");
});

test("選んだ選択肢の文だけを取り出す。聞き返しと「あとで」は入れない", () => {
  const text = (picks: unknown[]) => (composeReply(decisions, picks) as { text: string }).text;
  assert.deepEqual(chosenWords(text([{ opt: 0 }, { opt: 1 }])), ["白", "来週"]);
  assert.deepEqual(chosenWords(text([{ back: 0 }, { later: true }])), []);
  assert.deepEqual(chosenWords("白でお願いします"), []);
});

test("報告に「最後に決まった事」が要るのは、前の報告の後に人間が書いた時だけ", () => {
  const t = mk("棚を買う");
  const need = () => needsDecided(t.id);
  assert.equal(need(), false);
  addNote(t.id, "📅 予定を動かした", "human");
  assert.equal(need(), false, "定型の記録は、言葉に数えない");
  answerQuestion(askQuestion(t.id, "どちらにしますか", ["白", "黒"], AI).id, "白", "human");
  assert.equal(need(), true, "質問の答え");
  tick();
  completeTask(t.id, REPORT, AI, {});
  assert.equal(need(), false, "前の報告より前の言葉は、数えない");
  tick();
  reviewTask(t.id, "reject", "もう少し調べて", "human");
  assert.equal(need(), true, "文で書いた返事");
  tick();
  completeTask(t.id, REPORT, AI, { decided: DECIDED_NONE });
  assert.equal(need(), false);
  assert.equal(decidedOf([t.id]).get(t.id)?.text, "あなたの答え: 白", "「なし」は、前に決まった事を残す");
});

test("古いかもしれない印: 決まった事の後に、人間が別の言葉を書いた時だけ", () => {
  const t = mk("棚を買う");
  const at = (sec: number) => new Date(Date.UTC(2026, 11, 27, 1, 0, sec)).toISOString();
  const say = (sec: number, actor: string, detail: object) =>
    getDb().run(sql`INSERT INTO activity_log (task_id, actor, action, detail, created_at) VALUES (${t.id}, ${actor}, 'comment', ${JSON.stringify(detail)}, ${at(sec)})`);
  const old = () => maybeOld([t.id], at(10));
  assert.equal(old(), false);
  say(11, "human", { text: "💬 回答: 白" });
  assert.equal(old(), false, "答えの記録は、同じ答えなので数えない");
  say(20, AI, { text: "調べました" });
  assert.equal(old(), false, "AI の言葉は、数えない");
  say(30, "human", { text: "やっぱり黒かも" });
  assert.equal(old(), true);
  say(40, AI, { kind: "report", text: REPORT });
  assert.equal(old(), true, "決まった事に触れない報告では、消えない");
  say(50, AI, { kind: "report", text: REPORT, decided: DECIDED_NONE });
  assert.equal(old(), false, "AI が「なし」と確かめたら、消える");
});

test("AI の口: 人間が返事をした後の報告は、「最後に決まった事」が無ければ断る。REST の報告でも残る", async () => {
  const saved = [process.env.API_TOKEN, process.env.APP_PASSWORD];
  process.env.API_TOKEN = "sk-1753";
  process.env.APP_PASSWORD = "pw-1753";
  try {
    const json = { "Content-Type": "application/json", authorization: "Bearer sk-1753", "x-actor-id": "claude-code:haruki" };
    const report = async (id: string, extra = {}) => {
      const res = await mcpRoute(
        new NextRequest("http://localhost/api/mcp", {
          method: "POST",
          headers: { ...json, Accept: "application/json, text/event-stream" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "complete_task", arguments: { id, report: REPORT, purpose: "本を片付けるため", ...extra } } }),
        })
      );
      const body = await res.text();
      const line = body.split("\n").find((l) => l.startsWith("data:"));
      return JSON.parse(line ? line.slice(5) : body).result as { isError?: boolean; content: { text: string }[] };
    };
    const t = mk("棚を買う");
    answerQuestion(askQuestion(t.id, "どちらにしますか", ["白", "黒"], AI).id, "白", "human");
    const refused = await report(t.id);
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /decided/);
    assert.equal(getTask(t.id)?.reportedAt, null, "断った時は、報告を残さない");
    assert.ok(!(await report(t.id, { decided: "棚は白にする" })).isError);
    assert.equal(decidedOf([t.id]).get(t.id)?.text, "棚は白にする");
    const u = mk("机を買う");
    const res = await taskPatch(
      new NextRequest("http://localhost/", { method: "PATCH", headers: json, body: JSON.stringify({ status: "done", report: REPORT, decided: "机は木にする" }) }),
      { params: Promise.resolve({ id: u.id }) }
    );
    assert.equal(res.status, 200);
    assert.equal(decidedOf([u.id]).get(u.id)?.text, "机は木にする");
  } finally {
    if (saved[0] === undefined) delete process.env.API_TOKEN;
    else process.env.API_TOKEN = saved[0];
    if (saved[1] === undefined) delete process.env.APP_PASSWORD;
    else process.env.APP_PASSWORD = saved[1];
  }
});

test("「最後に決まった事」は1行・60字まで", () => {
  assert.deepEqual(parseDecided(undefined), { decided: undefined });
  assert.deepEqual(parseDecided(" 白にする "), { decided: "白にする" });
  assert.deepEqual(parseDecided("あ".repeat(DECIDED_MAX)), { decided: "あ".repeat(DECIDED_MAX) });
  for (const bad of ["", " ", 3, "あ".repeat(DECIDED_MAX + 1)]) assert.ok("error" in parseDecided(bad), String(bad));
});

test("次に決まれば進む事: 質問 → 報告の決める事 → 待っている相手 → 前提の順", () => {
  const t = mk("棚を買う");
  const next = () => nextOf(row(t));
  assert.equal(next(), null);
  const pre = mk("棚の幅を測る");
  const pre2 = mk("棚の店を探す");
  setPrerequisites(t.id, [pre.id, pre2.id], "human");
  assert.equal(next(), `#${pre.seq}「棚の幅を測る」ほか1件が済む事`);
  updateTask(pre.id, { status: "done" }, "human");
  assert.equal(next(), `#${pre2.seq}「棚の店を探す」が済む事`, "済んだ前提は、もう待っていない");
  updateTask(t.id, { waitingFor: "店" }, "human");
  assert.equal(next(), "店 の返事");
  updateTask(t.id, { waitingFor: "" }, "human");
  setPrerequisites(t.id, [], "human");
  const q = askQuestion(t.id, "## 何の話か\n**棚の件**です。どちらにしますか", ["白", "黒"], AI);
  assert.equal(next(), "どちらにしますか(あなたが答える)");
  answerQuestion(q.id, "白", "human");
  completeTask(t.id, REPORT, AI, { decisions });
  assert.equal(next(), "棚の色(ほか1つ。あなたが決める)");
  updateTask(t.id, { status: "done" }, "human");
  assert.equal(next(), null, "済んだ物には出さない");
  const u = mk("机を買う");
  completeTask(u.id, REPORT, AI, {});
  assert.equal(nextOf(row(u)), "あなたが報告を読んで、選ぶ");
  assert.equal(nextOf({ ...row(u), status: "archived", reportedAt: null, waitingFor: "店" }), null, "片付けた物にも出さない");
});

test("3行は、いくつかのタスクを一度に読める。質問の最初の行は、見出しと飾りを除く", () => {
  const a = mk("棚を買う");
  completeTask(a.id, REPORT, AI, { purpose: "部屋を片付けるため" });
  const b = mk("机を買う");
  const g = gistsOf([row(a), row(b)]);
  assert.deepEqual(g.get(a.id), { purpose: "部屋を片付けるため", decided: null, next: "あなたが報告を読んで、選ぶ" });
  assert.deepEqual(g.get(b.id), { purpose: null, decided: null, next: null });
  assert.equal(plainFirstLine("## 何の話か\n\n- [棚の紙](https://example.com) を `見る`"), "棚の紙 を 見る");
  assert.equal(plainFirstLine("**何の話か**: 棚の件です"), "棚の件です");
  assert.equal(plainFirstLine("## 見出しだけ"), "");
});

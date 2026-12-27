/**
 * 話が題名からそれた時(#1743)。報告に付ける「題名の案」と「合流した元のタスク」を確かめる。
 * 決まりの文は lib/topicRules.ts、使う所は lib/tidy.ts
 */
import "./setup";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { completeTask, createTask, getTask, getTaskActivity, reviewTask, updateTask } from "../lib/tasks";
import { aiFeed } from "../lib/aiFeed";
import { buildBriefing } from "../lib/briefing";
import { issueSession, SESSION_COOKIE } from "../lib/auth";
import { applyTitleIdea, closeMerged, parseTidy, reopenMerged, tidyForTask, tidyView } from "../lib/tidy";
import { MERGED_MAX, parseTitleIdea, readTidy, TITLE_IDEA_MAX, TOPIC_CHOICES, TOPIC_RULES_BRIEF, topicRulesMarkdown } from "../lib/topicRules";
import { POST } from "../app/api/tasks/[id]/tidy/route";
import { GET as taskGet, PATCH as taskPatch } from "../app/api/tasks/[id]/route";
import { setNightOn } from "../lib/night";
import { prerequisitesOf, setPrerequisites } from "../lib/deps";
import { runningPlans } from "../lib/plans";

const AI = "ai:claude-code:haruki";
const REPORT = "## 何の話か\n棚を選ぶ件です。\n\n## あなたの分\nあなたの分は、ありません";
const byHuman = (title: string, extra = {}) => createTask({ title, status: "todo", assigneeType: "ai", ...extra }, "human");
const byAi = (title: string, extra = {}) => createTask({ title, status: "todo", assigneeType: "ai", ...extra }, AI);

beforeEach(() => {
  for (const t of ["questions", "activity_log", "tasks"]) getDb().run(sql`DELETE FROM ${sql.raw(t)}`);
  // 夜の決まり(#1748)で、AI の画面から報告が消えないように
  setNightOn(false);
});

/** AI が、2つの欄を付けて報告する(MCP と同じ順) */
function report(id: string, input: { title_idea?: unknown; merged_from?: unknown }) {
  const t = parseTidy(id, input);
  if ("error" in t) throw new Error(t.error);
  return completeTask(id, REPORT, AI, { tidy: t.tidy, ...(t.rename ? { fields: { title: t.rename } } : {}) });
}
const post = async (id: string, body: unknown, headers: Record<string, string>) => {
  const r = await POST(new NextRequest("http://x/", { method: "POST", headers, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
  return { status: r.status, json: await r.json() };
};
process.env.API_TOKEN = "sk-1743";
process.env.APP_PASSWORD = "pw-1743";
const HUMAN = { Cookie: `${SESSION_COOKIE}=${issueSession()}` };
const KEY = { Authorization: "Bearer sk-1743", "X-Actor-Id": "claude-code:haruki" };

test("題名の案は、1行・60字まで。付けない時は無し", () => {
  assert.deepEqual(parseTitleIdea(undefined), { title: null });
  assert.deepEqual(parseTitleIdea("  棚の色を選ぶ "), { title: "棚の色を選ぶ" });
  assert.deepEqual(parseTitleIdea("あ".repeat(TITLE_IDEA_MAX)), { title: "あ".repeat(TITLE_IDEA_MAX) });
  for (const bad of ["", "  ", 3, "あ".repeat(TITLE_IDEA_MAX + 1), "1行目\n2行目"]) assert.ok("error" in parseTitleIdea(bad), JSON.stringify(bad));
});

test("記録の形が違っても、画面を壊さない", () => {
  for (const bad of [undefined, null, 1, "x", [], { titleIdea: 1, merged: "x" }, { titleIdea: "", merged: [1, ""] }]) assert.deepEqual(readTidy(bad), {});
  assert.deepEqual(readTidy({ titleIdea: "A", merged: ["a", 2] }), { titleIdea: "A", merged: ["a"] });
});

test("人間が書いた題名は案として残り、人間が押すと直る", () => {
  const t = byHuman("棚を買う");
  report(t.id, { title_idea: "棚の色を選ぶ" });
  assert.equal(getTask(t.id)!.title, "棚を買う");
  assert.deepEqual(tidyView(getTask(t.id)!), { titleIdea: "棚の色を選ぶ", merged: [] });
  // 別の端末の古い画面が見ていた案では、直さない
  assert.throws(() => applyTitleIdea(t.id, "前の案", "human"), /新しくなっています/);
  assert.throws(() => applyTitleIdea(t.id, "棚の色を選ぶ", AI), /人間だけ/);
  assert.equal(getTask(t.id)!.title, "棚を買う");
  assert.equal(applyTitleIdea(t.id, "棚の色を選ぶ", "human").title, "棚の色を選ぶ");
  assert.equal(tidyView(getTask(t.id)!), null, "直した後は、もう出さない");
  assert.ok(tidyForTask(getTask(t.id)!) === null && getTask(t.id)!.reportedAt, "報告は、待ったまま残る");
});

test("AI が作った題名は、案にせず、報告と一緒に直る。人間が直した後は案になる", () => {
  const t = byAi("棚を調べる");
  report(t.id, { title_idea: "棚の色を選ぶ" });
  assert.equal(getTask(t.id)!.title, "棚の色を選ぶ");
  assert.equal(tidyView(getTask(t.id)!), null);
  const u = byAi("机を調べる");
  updateTask(u.id, { title: "机を買う" }, "human");
  report(u.id, { title_idea: "机の幅を決める" });
  assert.equal(getTask(u.id)!.title, "机を買う");
  assert.equal(tidyView(getTask(u.id)!)!.titleIdea, "机の幅を決める");
});

test("今と同じ題名は、案に数えない", () => {
  const t = byHuman("棚を買う");
  assert.deepEqual(parseTidy(t.id, { title_idea: "棚を買う" }), { tidy: {}, rename: null });
  report(t.id, { title_idea: "棚を買う" });
  assert.equal(tidyView(getTask(t.id)!), null);
});

test("合流した元のタスク: 無い番号・自分自身・多すぎる数は断り、閉じた物は数えない", () => {
  const keep = byHuman("棚を買う");
  const a = byHuman("棚の幅を測る");
  const done = byHuman("棚の店を探す");
  updateTask(done.id, { status: "done" }, "human");
  assert.match((parseTidy(keep.id, { merged_from: [99999] }) as { error: string }).error, /見つかりません: 99999/);
  assert.match((parseTidy(keep.id, { merged_from: [keep.seq] }) as { error: string }).error, /自身/);
  assert.match((parseTidy(keep.id, { merged_from: "12" }) as { error: string }).error, /配列/);
  assert.match((parseTidy(keep.id, { merged_from: [null] }) as { error: string }).error, /見つかりません/);
  assert.match((parseTidy(keep.id, { merged_from: Array(MERGED_MAX + 1).fill(a.seq) }) as { error: string }).error, /10件まで/);
  assert.deepEqual(parseTidy(keep.id, { merged_from: [a.seq, `#${a.seq}`, done.seq] }), { tidy: { merged: [a.id] }, rename: null });
  assert.deepEqual(parseTidy(keep.id, {}), { tidy: {}, rename: null });
});

test("まとめて完了にする: 報告待ちも、ふつうの物も閉じ、記録に残る。取り消すと元の所へ戻る", () => {
  const keep = byHuman("棚を買う");
  const waiting = byHuman("棚の幅を測る");
  const open = byHuman("棚の店を探す");
  const other = byHuman("関係ないタスク");
  completeTask(waiting.id, REPORT, AI);
  report(keep.id, { merged_from: [waiting.seq, open.seq] });
  assert.deepEqual(tidyView(getTask(keep.id)!), {
    titleIdea: null,
    merged: [
      { id: waiting.id, seq: waiting.seq, title: "棚の幅を測る" },
      { id: open.id, seq: open.seq, title: "棚の店を探す" },
    ],
  });
  assert.throws(() => closeMerged(keep.id, [waiting.id], AI), /人間だけ/);
  assert.throws(() => closeMerged(keep.id, [waiting.id, other.id], "human"), /新しくなっています/);
  for (const bad of [[], undefined, "x", [1]]) assert.throws(() => closeMerged(keep.id, bad, "human"), /新しくなっています/);
  assert.equal(getTask(waiting.id)!.status, "doing", "混じっていたら、1件も閉じない");

  const closed = closeMerged(keep.id, [waiting.id, open.id], "human");
  assert.deepEqual(closed, [waiting.id, open.id]);
  assert.deepEqual([waiting, open, other, keep].map((t) => getTask(t.id)!.status), ["done", "done", "todo", "doing"]);
  assert.ok(getTask(waiting.id)!.reviewedAt, "報告待ちは「完了にする」と同じ扱い");
  assert.ok(getTaskActivity(waiting.id).some((a) => a.action === "review" && (a.detail ?? "").includes("approve")));
  assert.ok(getTaskActivity(open.id).some((a) => (a.detail ?? "").includes(`#${keep.seq}「棚を買う」に合流した`)));
  assert.equal(tidyView(getTask(keep.id)!), null);
  assert.deepEqual(closeMerged(keep.id, [waiting.id], "human"), [], "2回押しても、2回は閉じない");

  assert.throws(() => reopenMerged(keep.id, closed, AI), /人間だけ/);
  updateTask(other.id, { status: "done" }, "human");
  assert.deepEqual(reopenMerged(keep.id, [...closed, other.id], "human"), closed);
  assert.deepEqual([waiting, open, other].map((t) => getTask(t.id)!.status), ["doing", "todo", "done"], "合流していない物は戻さない");
  assert.ok(getTask(waiting.id)!.reportedAt && !getTask(waiting.id)!.reviewedAt, "報告待ちに戻る");
});

test("新しい報告を出すと、前の題名の案は消える。合流した元のタスクは、書き忘れても引き継ぎ、空の並びでやめる", () => {
  const t = byHuman("棚を買う");
  const old = byHuman("棚の幅を測る");
  report(t.id, { title_idea: "棚の色を選ぶ", merged_from: [old.seq] });
  reviewTask(t.id, "reject", "続けて", "human");
  report(t.id, {});
  assert.deepEqual(tidyView(getTask(t.id)!), { titleIdea: null, merged: [{ id: old.id, seq: old.seq, title: old.title }] });
  assert.throws(() => applyTitleIdea(t.id, "棚の色を選ぶ", "human"), /新しくなっています/);
  reviewTask(t.id, "reject", "続けて", "human");
  report(t.id, { merged_from: [] });
  assert.equal(tidyView(getTask(t.id)!), null);
  assert.throws(() => closeMerged(t.id, [old.id], "human"), /新しくなっています/);
});

test("出す所: 選ぶ前は両方。返した後は、開いている元のタスクだけ", () => {
  const t = byHuman("棚を買う");
  const old = byHuman("棚の幅を測る");
  assert.equal(tidyForTask(getTask(t.id)!), null);
  report(t.id, { title_idea: "棚の色を選ぶ", merged_from: [old.seq] });
  const thread = () => aiFeed().flatMap((c) => c.threads).find((x) => x.task.id === t.id);
  assert.deepEqual(thread()!.tidy, tidyForTask(getTask(t.id)!));
  assert.equal(thread()!.tidy!.titleIdea, "棚の色を選ぶ");
  reviewTask(t.id, "approve", undefined, "human");
  assert.deepEqual(tidyForTask(getTask(t.id)!), { titleIdea: null, merged: [{ id: old.id, seq: old.seq, title: old.title }] });
  updateTask(old.id, { status: "archived" }, "human");
  assert.equal(tidyForTask(getTask(t.id)!), null);
  const u = byHuman("机を買う");
  report(u.id, { title_idea: "机の幅を決める" });
  reviewTask(u.id, "reject", "続けて", "human");
  assert.equal(tidyForTask(getTask(u.id)!), null, "題名の案は、返した後は出さない");
  const v = byHuman("机を買う");
  const src = byHuman("机の幅を測る");
  report(v.id, { merged_from: [src.seq] });
  reviewTask(v.id, "takeover", undefined, "human");
  assert.deepEqual(tidyForTask(getTask(v.id)!)?.merged.map((m) => m.id), [src.id], "自分で続けても、元のタスクを閉じる所は残る");
  updateTask(v.id, { status: "archived" }, "human");
  assert.equal(tidyForTask(getTask(v.id)!), null);
});

test("API: 人間だけが使える。タスクの GET に付き、AI の PATCH の報告でも受ける", async () => {
  const t = byHuman("棚を買う");
  const old = byHuman("棚の幅を測る");
  const params = { params: Promise.resolve({ id: t.id }) };
  const patch = (body: unknown) => taskPatch(new NextRequest("http://x/", { method: "PATCH", headers: KEY, body: JSON.stringify(body) }), params);
  assert.equal((await patch({ status: "done", report: REPORT, title_idea: "長".repeat(61) })).status, 400);
  assert.equal(getTask(t.id)!.reportedAt, null, "形が違えば、報告も残さない");
  assert.equal((await patch({ status: "done", report: REPORT, title_idea: "棚の色を選ぶ", merged_from: [old.seq] })).status, 200);
  const got = await (await taskGet(new NextRequest("http://x/", { headers: HUMAN }), params)).json();
  assert.deepEqual(got.tidy, { titleIdea: "棚の色を選ぶ", merged: [{ id: old.id, seq: old.seq, title: old.title }] });

  assert.equal((await post(t.id, { action: "title", title: "棚の色を選ぶ" }, {})).status, 401);
  assert.equal((await post(t.id, { action: "title", title: "棚の色を選ぶ" }, KEY)).status, 403);
  assert.equal((await post(t.id, { action: "x" }, HUMAN)).status, 400);
  assert.equal((await post(t.id, { action: "title", title: "違う案" }, HUMAN)).status, 400);
  assert.equal((await post(t.id, { action: "title", title: "棚の色を選ぶ" }, HUMAN)).json.task.title, "棚の色を選ぶ");
  assert.deepEqual((await post(t.id, { action: "close", ids: [old.id] }, HUMAN)).json, { closed: [old.id] });
  assert.deepEqual((await post(t.id, { action: "reopen", ids: [old.id] }, HUMAN)).json, { reopened: [old.id] });
  assert.equal((await post("no-such-task", { action: "close", ids: [old.id] }, HUMAN)).status, 400);
});

test("決まりは、作業指示書と、道具の説明の文に載る", () => {
  const t = byHuman("棚を買う");
  const md = buildBriefing(t.id)!.markdown;
  for (const c of TOPIC_CHOICES) {
    assert.ok(md.includes(c), c);
    assert.ok(TOPIC_RULES_BRIEF.includes(c), c);
  }
  assert.ok(topicRulesMarkdown().includes("終わりの形"));
  for (const s of ["title_idea", "merged_from", "閉じるのは、人間だけ"]) assert.ok(md.includes(s) && TOPIC_RULES_BRIEF.includes(s), s);
});

const waits = (id: string) => prerequisitesOf(id).map((p) => p.id).sort();
const same = (got: string[], want: string[]) => assert.deepEqual(got, [...want].sort());

test("合流した元を閉じても、それを待っていた物は動き出さない。合流先を待つ(36回目のレビュー)", () => {
  const keep = byHuman("棚を買う");
  const color = byHuman("色を決める");
  const size = byHuman("幅を測る");
  const cloth = byHuman("色に合わせて布を注文する");
  const both = byHuman("布を縫う");
  const finished = byHuman("前に済んだ物");
  setPrerequisites(cloth.id, [color.id, size.id], "human");
  // 前から合流先も待っている物・もう済んだ物には、何も足さない
  setPrerequisites(both.id, [color.id, keep.id], "human");
  setPrerequisites(finished.id, [color.id], "human");
  updateTask(finished.id, { status: "done" }, "human");
  report(keep.id, { merged_from: [color.seq] });
  closeMerged(keep.id, [color.id], "human");
  same(waits(cloth.id), [color.id, size.id, keep.id]);
  same(waits(both.id), [color.id, keep.id]);
  same(waits(finished.id), [color.id]);
  assert.ok(getTaskActivity(color.id).some((a) => a.action === "deps" && (a.detail ?? "").includes(`このタスクを待っていた1件は、#${keep.seq} も待つ形にした`)));

  // 取り消すと、足した前提だけを外す。前から待っていた物は残す
  assert.deepEqual(reopenMerged(keep.id, [color.id], "human"), [color.id]);
  same(waits(cloth.id), [color.id, size.id]);
  same(waits(both.id), [color.id, keep.id]);
});

test("一緒に閉じる物・合流先・輪になる物には、前提を足さない(36回目のレビュー)", () => {
  const keep = byHuman("棚を買う");
  const a = byHuman("色を決める");
  const b = byHuman("色の見本を取り寄せる");
  const before = byHuman("部屋を片付ける");
  setPrerequisites(b.id, [a.id], "human");
  // 合流先は片付けを待ち、片付けは色を待つ。片付けに合流先を待たせると、輪になる
  setPrerequisites(keep.id, [a.id, before.id], "human");
  setPrerequisites(before.id, [a.id], "human");
  report(keep.id, { merged_from: [a.seq, b.seq] });
  assert.deepEqual(closeMerged(keep.id, [a.id, b.id], "human"), [a.id, b.id], "輪になっても、閉じる事は止めない");
  same(waits(b.id), [a.id]);
  same(waits(before.id), [a.id]);
  same(waits(keep.id), [a.id, before.id]);
});

test("題名の案は、計画の【名前】を引き継ぐ。段が計画から落ちない(36回目のレビュー)", () => {
  const one = byHuman("【棚】色を決める");
  byHuman("【棚】棚を買う");
  const plans = () => runningPlans().filter((p) => p.kind === "label").map((p) => p.steps.length);
  assert.deepEqual(plans(), [2]);
  report(one.id, { title_idea: "色と幅を決める" });
  assert.equal(tidyView(getTask(one.id)!)!.titleIdea, "【棚】色と幅を決める", "押す前から、直した後の題名を見せる");
  applyTitleIdea(one.id, "【棚】色と幅を決める", "human");
  assert.deepEqual(plans(), [2]);
  // 別の【名前】を書いた案は、移すつもりなので、そのまま使う
  assert.deepEqual(parseTidy(one.id, { title_idea: "【台所】色を決める" }), { tidy: { titleIdea: "【台所】色を決める" }, rename: null });
  // 【名前】を足すと今の題名と同じになる案は、無いのと同じ
  assert.deepEqual(parseTidy(one.id, { title_idea: "色と幅を決める" }), { tidy: {}, rename: null });
  // AI が作った題名は、押さなくても直る。同じく引き継ぐ
  const made = byAi("【棚】板を切る");
  assert.equal(parseTidyRename(made.id, "板を切って磨く"), "【棚】板を切って磨く");
});
const parseTidyRename = (id: string, idea: string) => {
  const r = parseTidy(id, { title_idea: idea });
  return "error" in r ? r.error : r.rename;
};

/**
 * 頭の地図(#1744)。テーマの下に計画を並べ、計画ごとに、思い出すための3行を出す
 */
import "./setup";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { completeTask, createTask, getTask, reviewTask, updateTask } from "../lib/tasks";
import { setPrerequisites } from "../lib/deps";
import { answerQuestion, askQuestion } from "../lib/questions";
import { setPlanNote } from "../lib/planNotes";
import { setBottleneck } from "../lib/chief/bottleneck";
import type { FrameSettings } from "../lib/frameRules";
import { decidedOf, nextOf } from "../lib/gist";
import { mindMap, type MapBranch } from "../lib/mindMap";
import { nightView } from "../lib/night";
import { parseSplitFrom, recordSplit } from "../lib/topicLinks";
import { issueSession, SESSION_COOKIE } from "../lib/auth";
import { GET } from "../app/api/themes/map/route";

const AI = "ai:claude-code:haruki";
const REPORT = "## 何の話か\n棚の件です。\n\n## あなたの分\nあなたの分は、ありません";
const settings: FrameSettings = {
  categories: [
    { id: "home", name: "家" },
    { id: "work", name: "仕事" },
  ],
  restId: null,
  rules: [
    { kind: "tag", value: "house", categoryId: "home" },
    { kind: "tag", value: "work", categoryId: "work" },
  ],
  slots: [],
};
const mk = (title: string, extra = {}) => createTask({ title, status: "todo", assigneeType: "ai", tags: ["house"], ...extra }, "human");
const map = () => mindMap(settings);
const plan = (name: string): MapBranch => map().flatMap((t) => t.branches).find((b) => b.name === name)!;

beforeEach(() => {
  process.env.NIGHT_HOLD = "off";
  for (const t of ["chief_bottlenecks", "plan_notes", "task_deps", "questions", "activity_log", "tasks"]) getDb().run(sql`DELETE FROM ${sql.raw(t)}`);
});

test("テーマの下に計画が並ぶ。並びは番号順で、締切を変えても動かない。計画の外のタスクは件数だけ", () => {
  const a = mk("【棚】幅を測る");
  mk("【棚】板を買う");
  const b = mk("【机】色を選ぶ", { dueDate: "2026-12-28" });
  mk("【机】届いた机を組む");
  mk("電球を替える");
  mk("報告書を書く", { tags: ["work"] });
  const view = () => map().map((t) => [t.name, t.branches.map((x) => x.name), t.singles, `${t.done}/${t.total}`]);
  const want = [["家", ["棚", "机"], 1, "0/4"], ["仕事", [], 1, "0/0"]];
  assert.deepEqual(view(), want);
  updateTask(a.id, { dueDate: "2027-03-01" }, "human");
  updateTask(b.id, { status: "done" }, "human");
  assert.deepEqual(view(), [["家", ["棚", "机"], 1, "1/4"], ["仕事", [], 1, "0/0"]], "場所は変わらない");
  assert.deepEqual(plan("机").leaves.map((l) => l.title), ["届いた机を組む"], "済んだタスクは、数だけ。題名の頭の計画の名前は繰り返さない");
  assert.equal(plan("机").done, 1);
});

test("畳んだ行: 誰の番かと、次に決まれば進む事", () => {
  const a = mk("【棚】幅を測る");
  const b = mk("【棚】板を買う", { assigneeType: "human" });
  const row = () => { const p = plan("棚"); return [p.who.label, p.who.tone, p.who.decide, p.next?.text, p.next?.seq]; };
  assert.deepEqual(row(), ["AIの番", "ai", false, "幅を測る", a.seq]);
  updateTask(a.id, { status: "done" }, "human");
  assert.deepEqual(row(), ["あなたがやる", "you", false, "板を買う", b.seq]);
  const c = mk("【棚】色を決める");
  askQuestion(c.id, "白と黒のどちらにしますか", ["白", "黒"], AI);
  assert.deepEqual(row(), ["あなたが決める", "you", true, "白と黒のどちらにしますか(あなたが答える)", c.seq], "あなたの答えを待つ物を、先に出す");
});

test("今の詰まりは、印を付けた1件。あなたの答えを待つ物が無ければ、次に決まれば進む事もその1件", () => {
  mk("【棚】幅を測る");
  const b = mk("【棚】板を買う");
  assert.equal(plan("棚").stuck, null);
  setBottleneck("label:棚", b.id);
  assert.deepEqual(plan("棚").stuck, { id: b.id, seq: b.seq, title: "板を買う" });
  assert.equal(plan("棚").next?.seq, b.seq);
  updateTask(b.id, { status: "done" }, "human");
  assert.equal(plan("棚").stuck, null, "済んだ物は、詰まりに出さない");
});

test("開いた時の3行: 目的は計画のメモ、決まった事は段の中で最も新しい物", () => {
  const a = createTask({ title: "【棚】幅を測る", status: "todo", assigneeType: "ai", tags: ["house"] }, "human", { purpose: "部屋を片付けるため" });
  const b = mk("【棚】板を買う");
  assert.equal(plan("棚").purpose, "部屋を片付けるため", "メモが無ければ、段に書いた1行");
  setPlanNote("label:棚", { purpose: "本を全部しまうため" }, AI);
  assert.equal(plan("棚").purpose, "本を全部しまうため");
  assert.equal(plan("棚").decided, null);
  completeTask(a.id, REPORT, AI, { decided: "幅は90cmにする" });
  updateTask(a.id, { status: "done" }, "human");
  assert.deepEqual([plan("棚").decided?.text, plan("棚").decided?.seq, plan("棚").decided?.old], ["幅は90cmにする", a.seq, false], "済んだ段で決まった事も出す");
  const until = Date.now() + 3;
  while (Date.now() < until);
  answerQuestion(askQuestion(b.id, "色はどちらにしますか", ["白", "黒"], AI).id, "白", "human");
  assert.deepEqual([plan("棚").decided?.text, plan("棚").decided?.seq], ["あなたの答え: 白", b.seq]);
  const later = new Date(Date.now() + 60_000).toISOString();
  getDb().run(sql`INSERT INTO activity_log (task_id, actor, action, detail, created_at) VALUES (${b.id}, 'human', 'comment', '{"text":"やっぱり黒"}', ${later})`);
  assert.equal(plan("棚").decided?.old, true);
});

test("親子の計画は、親のタスクで決まった事も見る", () => {
  const parent = createTask({ title: "棚を作る", status: "todo", assigneeType: "ai", tags: ["house"] }, "human", { purpose: "本をしまうため" });
  mk("幅を測る", { parentId: parent.id });
  mk("板を買う", { parentId: parent.id });
  completeTask(parent.id, REPORT, AI, { decided: "棚は1つだけ作る" });
  const p = plan("棚を作る");
  assert.deepEqual([p.purpose, p.decided?.text], ["本をしまうため", "棚は1つだけ作る"]);
  assert.deepEqual([p.who.label, p.who.decide, p.next?.seq, p.leaves.map((l) => l.label)], ["あなたが決める", true, parent.seq, ["あなたの番", "AIの番", "AIの番"]], "親のタスクの報告も、あなたの番に数える");
  reviewTask(parent.id, "reject", "続けて", "human");
  assert.deepEqual([plan("棚を作る").who.label, plan("棚を作る").leaves.length], ["AIの番", 2]);
});

test("いま動ける段を先に見る。前提待ち・先の予定日・いつかの段は、その後", () => {
  const a = mk("【棚】幅を測る", { scheduledDate: "2099-01-05" });
  const b = mk("【棚】色を選ぶ", { assigneeType: "human" });
  const c = mk("【棚】板を買う");
  setPrerequisites(c.id, [b.id], "human");
  assert.deepEqual([plan("棚").who.label, plan("棚").next?.seq], ["あなたがやる", b.seq]);
  assert.deepEqual(plan("棚").leaves.map((l) => l.label), ["1/5から", "あなたがやる", "前提待ち"]);
  updateTask(b.id, { status: "backlog" }, "human");
  assert.deepEqual([plan("棚").who.tone, plan("棚").next?.seq], ["rest", a.seq], "動ける段が無ければ、次の段をそのまま出す");
});

test("片付けた段で決まった事・目的・場所は、残る", () => {
  const a = createTask({ title: "【棚】幅を測る", status: "todo", assigneeType: "ai", tags: ["house"] }, "human", { purpose: "部屋を片付けるため" });
  mk("【机】色を選ぶ");
  mk("【机】組む");
  mk("【棚】板を買う");
  mk("【棚】組む");
  completeTask(a.id, REPORT, AI, { decided: "幅は90cmにする" });
  const see = () => [map()[0].branches.map((x) => x.name), plan("棚").purpose, plan("棚").decided?.text, plan("棚").decided?.seq];
  const want = [["棚", "机"], "部屋を片付けるため", "幅は90cmにする", a.seq];
  updateTask(a.id, { status: "done" }, "human");
  assert.deepEqual(see(), want);
  updateTask(a.id, { status: "archived" }, "human");
  assert.deepEqual(see(), want);
  assert.equal(plan("棚").leaves.length, 2);
});

test("計画の外で、あなたの答えを待つ物は、数を添える", () => {
  mk("電球を替える");
  const t = mk("鍵を直す");
  assert.deepEqual([map()[0].singles, map()[0].singlesYours], [2, 0]);
  askQuestion(t.id, "店はどこにしますか", ["A", "B"], AI);
  assert.deepEqual([map()[0].singles, map()[0].singlesYours], [2, 1]);
});

test("夜に預かった報告は、朝まで地図にも出さない", (ctx) => {
  delete process.env.NIGHT_HOLD;
  ctx.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 11, 28, 1, 0) });
  const a = mk("【棚】幅を測る");
  mk("【棚】板を買う");
  const lone = mk("鍵を直す");
  completeTask(a.id, REPORT, AI, { decided: "幅は90cmにする" });
  completeTask(lone.id, REPORT, AI);
  const p = plan("棚");
  assert.deepEqual([p.who.decide, p.decided, p.leaves[0].label, map()[0].singlesYours], [false, null, "朝に届く", 0]);
  ctx.mock.timers.setTime(new Date(2026, 11, 28, 7, 1).getTime());
  const q = plan("棚");
  assert.deepEqual([q.who.decide, q.decided?.text, q.leaves[0].label, map()[0].singlesYours], [true, "幅は90cmにする", "あなたの番", 1]);
});

test("夜の間も、昼に決まった事と昼の質問は地図に残る。夜の質問と、夜に決まった事だけを伏せる", (ctx) => {
  delete process.env.NIGHT_HOLD;
  ctx.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 11, 27, 20, 0) });
  const a = mk("【棚】幅を測る");
  const b = mk("【机】色を選ぶ");
  mk("【机】届いた机を組む");
  mk("【棚】板を買う");
  completeTask(a.id, REPORT, AI, { decided: "幅は90cmにする" });
  reviewTask(a.id, "reject", "板も見てください", "human");
  askQuestion(b.id, "昼の色はどれですか", ["白", "黒"], AI);
  ctx.mock.timers.setTime(new Date(2026, 11, 28, 1, 0).getTime());
  completeTask(a.id, REPORT, AI, { decided: "板は松にする", decisions: [{ ask: "板はどれにするか", options: ["松", "杉"], pick: null, why: null }] });
  askQuestion(b.id, "夜の色はどれですか", ["赤", "青"], AI);
  const lines = (n: string) => [plan(n).decided?.text, plan(n).next?.text, plan(n).leaves[0].label];
  assert.deepEqual(lines("棚"), ["幅は90cmにする", "板を買う", "朝に届く"], "預かっている段より、動ける段を先に出す");
  assert.deepEqual(lines("机"), [undefined, "昼の色はどれですか(あなたが答える)", "あなたの番"]);
  // 番号の小さな窓も同じ
  const night = nightView();
  assert.deepEqual([nextOf(getTask(a.id)! as never, night.from), decidedOf([a.id], night.from).get(a.id)?.text], [null, "幅は90cmにする"]);
  ctx.mock.timers.setTime(new Date(2026, 11, 28, 7, 1).getTime());
  assert.deepEqual(lines("棚"), ["板は松にする", "板はどれにするか(あなたが決める)", "あなたの番"]);
  assert.deepEqual(lines("机"), [undefined, "夜の色はどれですか(あなたが答える)", "あなたの番"]);
});

test("合流をやめた報告の後は、つながりの文も消える。もう閉じた元のタスクは、合流し終えた話なので残る", () => {
  const a = mk("【棚】幅を測る");
  mk("【棚】板を買う");
  const [paint, lamp] = [mk("棚の色を考える"), mk("明かりを選ぶ")];
  const again = (merged: string[]) => {
    reviewTask(a.id, "reject", "続けてください", "human");
    completeTask(a.id, REPORT, AI, { tidy: { merged } });
  };
  completeTask(a.id, REPORT, AI, { tidy: { merged: [paint.id, lamp.id] } });
  updateTask(lamp.id, { status: "done" }, "human");
  assert.deepEqual(plan("棚").links, [`#${paint.seq} の話が合流した`, `#${lamp.seq} の話が合流した`]);
  again([]);
  assert.deepEqual(plan("棚").links, [`#${lamp.seq} の話が合流した`]);
});

test("分かれた話と合流した話: 外の話とのつながりだけを、文で出す", () => {
  const a = mk("【棚】幅を測る");
  const b = mk("【棚】板を買う");
  const lamp = mk("明かりを選ぶ");
  recordSplit(getTask(a.id)!, getTask(lamp.id)!);
  recordSplit(getTask(a.id)!, getTask(b.id)!);
  assert.deepEqual(plan("棚").links, [`#${lamp.seq} の話が分かれた`], "同じ計画の中のつながりは、出さない");
  const paint = mk("棚の色を考える");
  completeTask(b.id, REPORT, AI, { tidy: { merged: [paint.id] } });
  assert.deepEqual(plan("棚").links, [`#${lamp.seq} の話が分かれた`, `#${paint.seq} の話が合流した`]);
  mk("【明かり】店を探す");
  const c = mk("【明かり】買う");
  recordSplit(getTask(b.id)!, getTask(c.id)!);
  assert.deepEqual(plan("明かり").links, [`#${b.seq} から分かれた話`]);
  completeTask(lamp.id, REPORT, AI, { tidy: { merged: [c.id] } });
  assert.deepEqual(plan("明かり").links, [`#${b.seq} から分かれた話`, `#${lamp.seq} に合流した`]);
});

test("分ける元: 番号で渡す。無い番号は、作る前に断る。両方のタスクに相手の番号が残る", () => {
  const [a, b] = [mk("棚を買う"), mk("机を買う")];
  assert.deepEqual(parseSplitFrom(undefined), { from: null });
  assert.equal((parseSplitFrom(`#${a.seq}`) as { from: { id: string } }).from.id, a.id);
  assert.ok("error" in parseSplitFrom("#99999"));
  recordSplit(getTask(a.id)!, getTask(b.id)!);
  const notes = (id: string) =>
    getDb().all<{ text: string; kind: string }>(sql`SELECT json_extract(detail, '$.text') AS text, json_extract(detail, '$.kind') AS kind FROM activity_log WHERE task_id = ${id} AND action = 'comment'`);
  assert.deepEqual(notes(a.id), [{ text: `🌿 #${b.seq}「机を買う」を、別の話に分けた`, kind: "note" }]);
  assert.deepEqual(notes(b.id), [{ text: `🌿 #${a.seq}「棚を買う」から分けた話`, kind: "note" }]);
});

test("受け口: 人間の画面だけ", async () => {
  process.env.API_TOKEN = "sk-1744";
  process.env.APP_PASSWORD = "pw-1744";
  try {
    const status = async (headers: Record<string, string>) => (await GET(new NextRequest("http://x/api/themes/map", { headers }))).status;
    assert.equal(await status({}), 401);
    assert.equal(await status({ Authorization: "Bearer sk-1744", "X-Actor-Id": "claude-code:haruki" }), 403);
    assert.equal(await status({ Cookie: `${SESSION_COOKIE}=${issueSession()}` }), 200);
  } finally {
    delete process.env.API_TOKEN;
    delete process.env.APP_PASSWORD;
  }
});

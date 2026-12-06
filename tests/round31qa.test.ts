/**
 * 31回目のレビュー(QA)の壊し方を検出するテスト。
 * 30回目の後に足した物(#705・#707・#713・#714・#730・#736・#743・#752・#766・#790)の、今のテストが素通りしそうな判定を固定する。
 * 31回目に取り込んだ。tests/ の1本として npm test で流れる
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import {
  addComment,
  awaitingAiReply,
  completeTask,
  createTask,
  getTask,
  logActivity,
  SYSTEM_ACTOR,
  updateTask,
  ValidationError,
} from "../lib/tasks";
import {
  addTerm,
  cleanFormer,
  deleteTerms,
  getTerm,
  GlossaryInputError,
  listTerms,
  LIMITS,
  proposeTerms,
  resolveKbForHuman,
  restoreTerms,
  searchTerms,
  sessionGlossary,
} from "../lib/glossary/store";
import { saveFrameSettings } from "../lib/frames";
import type { FrameSettings } from "../lib/frameRules";
import { leavePlan, setTaskTheme, undoFix } from "../lib/themeFixActions";
import { readThemeFixes } from "../lib/themeFixes";
import { closeDay, decideDay, setGoal } from "../lib/three/store";
import { rankOf } from "../lib/todayThree";
import { requestPrep } from "../lib/prep";
import { nextWorkTask, type WorkTask } from "../lib/workMode";
import { MAX_IMAGE_BYTES, typedImages } from "../lib/attachments";
import { pinnedTasks, setPinned } from "../lib/pins";

const A = "ai:claude-code:r31a";
const B = "ai:claude-code:r31b";
const clearGlossary = () => getDb().run(sql`DELETE FROM glossary_terms`);
const clearTasks = () => getDb().run(sql`DELETE FROM tasks`);

const S: FrameSettings = {
  categories: [
    { id: "robot", name: "ロボット" },
    { id: "home", name: "家のこと" },
    { id: "other", name: "その他" },
  ],
  restId: "other",
  rules: [{ kind: "plan", value: "展示会", categoryId: "robot" }],
  slots: [],
};

// --- 言葉の表(#766) -----------------------------------------------------------

test("#766 1回の案に同じ言葉が2回あれば断り、どれも書かない", () => {
  clearGlossary();
  assert.throws(
    () =>
      proposeTerms(
        [
          { term: "報告待ち", means: "AI が報告した物" },
          { term: "報告待ち", means: "別の書き方" },
        ],
        A
      ),
    (e: unknown) => e instanceof GlossaryInputError && /2回あります/.test(e.message)
  );
  assert.equal(listTerms().length, 0, "1語目も書かない");
});

test("#766 表の上限(案を含む)。自分の案の書き換えは数を増やさないので、上限でも通る", () => {
  clearGlossary();
  const own = "claude-code:r31a";
  for (let k = 0; k < LIMITS.perKb / LIMITS.perCall; k++) {
    proposeTerms(
      Array.from({ length: LIMITS.perCall }, (_, i) => ({ term: `語${k}-${i}`, means: "埋める" })),
      A
    );
  }
  assert.equal(listTerms({ kb: own }).length, LIMITS.perKb);
  const r = proposeTerms([{ term: "語0-0", means: "書き換えた" }], A);
  assert.equal(r.proposed[0].updated, true, "自分の案を書き換える");
  assert.throws(() => proposeTerms([{ term: "新しい語", means: "あふれる" }], A), /200語/);
});

test("#766 start_session の「自分の承認前の案の数」は、自分が出した物だけ", () => {
  clearGlossary();
  proposeTerms([{ term: "甲", means: "a" }], A);
  proposeTerms([{ term: "乙", means: "b" }, { term: "丙", means: "c" }, { term: "丁", means: "d", kb: "common" }], B);
  assert.equal(sessionGlossary(A)?.myDrafts, 1);
  assert.equal(sessionGlossary(B)?.myDrafts, 3);
});

test("#766 消す: 無い言葉が1つでも混ざれば、どれも消さない", () => {
  clearGlossary();
  const t = addTerm({ kb: "common", term: "台帳", means: "タスクのデータベース" }, "human");
  assert.throws(() => deleteTerms([t.id, 99999]), GlossaryInputError);
  assert.ok(getTerm(t.id), "先の1つも残る");
});

test("#766 戻す: 2回戻しても、2回目は何も足さずに 0 を返す(落ちない)", () => {
  clearGlossary();
  const t = addTerm({ kb: "common", term: "占有", means: "AI が作業中と名乗った印" }, "human");
  const rows = deleteTerms([t.id]);
  assert.equal(restoreTerms(rows), 1);
  assert.equal(restoreTerms(rows), 0);
  assert.equal(listTerms().length, 1);
  // 承認前の案も同じ(同じ言葉の承認済みがあっても戻せる形なので、id で飛ばす)
  const d = proposeTerms([{ term: "占有", means: "直す案" }], A).proposed[0];
  const drows = deleteTerms([d.id]);
  assert.equal(restoreTerms(drows), 1);
  assert.equal(restoreTerms(drows), 0, "2回目は飛ばす(落ちない)");
});

test("#766 探す: 同じ順位の中は、足した順が後でも共通の表を先に出す", () => {
  clearGlossary();
  proposeTerms([{ term: "締切", means: "AIの表の定義" }], A);
  getDb().run(sql`UPDATE glossary_terms SET status = 'approved'`);
  addTerm({ kb: "common", term: "締切", means: "共通の定義" }, "human");
  const hits = searchTerms("締切");
  assert.deepEqual(hits.map((h) => h.kb), ["common", "claude-code:r31a"]);
});

test("#766 人間は、表を呼び名(事業AI など)でも選べる", () => {
  assert.equal(resolveKbForHuman("共通"), "common");
  assert.equal(resolveKbForHuman("事業AI"), "claude-code:haruki");
  assert.throws(() => resolveKbForHuman("無い表"), GlossaryInputError);
});

test("#766 名前を変える案で、新しい名前が旧称にあれば、案の旧称から外す", () => {
  clearGlossary();
  const t = addTerm({ kb: "common", term: "検収待ち", means: "AI が報告した物", former: ["報告待ち", "承認待ち"] }, "human");
  const r = proposeTerms([{ term: "報告待ち", means: "AI が報告した物", replaces: t.id, kb: "common" }], A);
  const d = getTerm(r.proposed[0].id)!;
  assert.deepEqual(d.former, ["承認待ち"], "新しい名前は旧称に残さない");
});

test("#766 旧称: 言葉そのもの・重なり・空は落とす", () => {
  assert.deepEqual(cleanFormer("報告待ち、検収待ち、、検収待ち", "報告待ち"), ["検収待ち"]);
});

// --- テーマの手直し(#752) ------------------------------------------------------

test("#752 計画から外す: 人間が前に付けたテーマは上書きせず、戻しても消さない", () => {
  clearTasks();
  getDb().run(sql`DELETE FROM meta WHERE key = 'themes.fixes'`);
  saveFrameSettings(S);
  const a = createTask({ title: "【展示会】ブースを決める", status: "todo" }, "human");
  createTask({ title: "【展示会】申し込む", status: "todo" }, "human");
  setTaskTheme(a.id, "home");
  leavePlan(a.id, "label:展示会");
  assert.equal(readThemeFixes().tasks[a.id], "home", "人間の直しのまま");
  undoFix("plan", a.id);
  assert.equal(readThemeFixes().tasks[a.id], "home", "戻しても人間の直しは残る");
  assert.equal(getTask(a.id)!.title, "【展示会】ブースを決める");
});

// --- 今日の3つ・目標(#730) -------------------------------------------------------

test("#730 案の境目: 締切は3日後までが「締切が近い」。優先度は P1 まで", () => {
  const base = {
    id: "x",
    seq: 1,
    title: "x",
    status: "todo",
    assigneeType: "human",
    waitingFor: null,
    dueDate: null as string | null,
    scheduledDate: null,
    timeBlockStart: null,
    priority: null as number | null,
    createdAt: "2026-11-01T00:00:00Z",
  };
  const d = "2026-11-23";
  assert.equal(rankOf({ ...base, dueDate: "2026-11-26" }, d, new Set(), [])?.rank, 0);
  assert.equal(rankOf({ ...base, dueDate: "2026-11-27" }, d, new Set(), [])?.rank, 6);
  assert.equal(rankOf({ ...base, dueDate: "2026-11-30" }, d, new Set(), [])?.rank, 6);
  assert.equal(rankOf({ ...base, dueDate: "2026-12-01" }, d, new Set(), []), null);
  assert.equal(rankOf({ ...base, priority: 1 }, d, new Set(), [])?.rank, 5);
  assert.equal(rankOf({ ...base, priority: 2 }, d, new Set(), []), null);
});

test("#730 今週の目標は、日曜の日付でだけ書ける(#1164 で月曜から日曜に変えた)", () => {
  saveFrameSettings(S);
  assert.throws(() => setGoal({ kind: "week", period: "2026-11-24", category: "robot", text: "展示会の申し込み" }), ValidationError);
  assert.throws(() => setGoal({ kind: "week", period: "2026-11-23", category: "robot", text: "展示会の申し込み" }), ValidationError, "月曜");
  assert.equal(setGoal({ kind: "week", period: "2026-11-22", category: "robot", text: "展示会の申し込み" })?.period, "2026-11-22");
});

test("#730 しめる: その日の3つでないタスクの行き先は変えられない", () => {
  clearTasks();
  const mine = createTask({ title: "見積りを出す", status: "todo" }, "human");
  const other = createTask({ title: "ほかの物", status: "todo" }, "human");
  decideDay("2026-11-20", [{ taskId: mine.id, title: mine.title }]);
  assert.throws(() => closeDay("2026-11-20", { moves: [{ taskId: other.id, to: "drop" }] }), ValidationError);
  assert.equal(getTask(other.id)!.status, "todo");
});

// --- 下調べ(#458・#790) --------------------------------------------------------

test("#790 下調べが済んだ後は、もう一度頼むと新しく作る", () => {
  clearTasks();
  const p = createTask({ title: "旅行の宿を決める", status: "todo" }, "human");
  const first = requestPrep(p.id, undefined, "human")!;
  assert.equal(first.created, true);
  updateTask(first.child.id, { status: "done" }, "human");
  const again = requestPrep(p.id, "別の地域も", "human")!;
  assert.equal(again.created, true, "済んだ下調べを返さない");
  assert.notEqual(again.child.id, first.child.id);
});

test("#458 頼む AI の名前に空白があれば断る", () => {
  clearTasks();
  const p = createTask({ title: "車検の店を選ぶ", status: "todo" }, "human");
  assert.throws(() => requestPrep(p.id, undefined, "human", "claude code"), ValidationError);
});

// --- 報告に返した後の AI の番(#714) -------------------------------------------------

test("#714 人間が返した後の台帳(system)の書き込みでは、AIの番を外さない", () => {
  clearTasks();
  const t = createTask({ title: "R31 文言", status: "todo", assigneeType: "ai", assigneeId: "claude-code:r31a" }, "human");
  updateTask(t.id, { status: "doing" }, A);
  completeTask(t.id, "何の話か: 文言を直した件です。\n\nあなたの分は、ありません。", A);
  addComment(t.id, "もう少し短くできる?", "human");
  logActivity(t.id, SYSTEM_ACTOR, "comment", { text: "台帳の記録" });
  assert.ok(awaitingAiReply([t.id]).has(t.id));
});

// --- 作業モード(#743) ----------------------------------------------------------------

test("#743 次のタスク: AIの報告待ち(作業中+報告)は、人間の担当でも飛ばす", () => {
  const w = (id: string, extra: Partial<WorkTask>): WorkTask => ({
    id,
    seq: Number(id.slice(1)),
    status: "todo",
    assigneeType: "human",
    scheduledDate: "2026-11-23",
    dueDate: null,
    timeBlockStart: null,
    priority: null,
    ...extra,
  });
  const list = [w("t1", {}), w("t2", { status: "doing", reportedAt: "2026-11-23T01:00:00Z" })];
  assert.equal(nextWorkTask(list, "2026-11-23", "t1"), null);
});

// --- コメント欄の画像(#713) ------------------------------------------------------------

test("#713 1枚の上限ちょうどは通し、1バイト超えは断る", () => {
  const jpeg = (n: number) => {
    const b = Buffer.alloc(n);
    b[0] = 0xff;
    b[1] = 0xd8;
    b[2] = 0xff;
    return b;
  };
  assert.equal(typedImages([{ data: jpeg(MAX_IMAGE_BYTES) }])[0].mime, "image/jpeg");
  assert.throws(() => typedImages([{ data: jpeg(MAX_IMAGE_BYTES + 1) }]), ValidationError);
});

// --- ピン(#705) -----------------------------------------------------------------------

test("#705 ピンの列は付けた順(古い物が先)", async () => {
  clearTasks();
  const a = createTask({ title: "先に付ける", status: "todo" }, "human");
  const b = createTask({ title: "後に付ける", status: "todo" }, "human");
  setPinned(b.id, true, "human");
  await new Promise((r) => setTimeout(r, 5));
  setPinned(a.id, true, "human");
  assert.deepEqual(
    pinnedTasks().map((p) => p.id),
    [b.id, a.id]
  );
});

/**
 * 29回目のレビューの QA。今のテストが素通りしそうな判定(#459・#427/#440・#493〜#496・#518・#448・#458)を、
 * 許す側と断る側の対で固定する
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks } from "../lib/schema";
import { completeTask, createTask, getTask, listUnreviewed, logActivity, reviewTask, updateTask, ValidationError } from "../lib/tasks";
import { releasedRecently } from "../lib/reminderJob";
import { addAttachments, listAttachments, MAX_CAPTURE_IMAGES, MAX_IMAGE_BYTES, typedImages } from "../lib/attachments";
import { addPerson, cleanPerson } from "../lib/lifeplan/store";
import { adultYear, ageOn, placementOf } from "../lib/lifeplan/model";
import { saveQuestions, setAnswer } from "../lib/lifeplan/review";
import { registerBookmarkTools } from "../lib/bookmarks/mcp";
import { cleanUrl } from "../lib/bookmarks/model";
import { forAi } from "../lib/lifelog/week";
import type { WeekSummary } from "../lib/lifelog/model";
import { requestPrep } from "../lib/prep";
import { startPicks, startOverdue } from "../lib/dailyStart";
import { askQuestion } from "../lib/questions";
import { openPrerequisiteMap, setPrerequisites } from "../lib/deps";
import { sessionView } from "../lib/aiView";

const AI = "ai:claude-code:qa29";
const ME = "claude-code:qa29";
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE");
const jpeg = (n: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(Math.max(0, n - 4))]);
const reviews = (id: string) =>
  getDb()
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "review")))
    .all()
    .map((l) => JSON.parse(l.detail ?? "{}").result);

/** AIが着手して報告した、人間が選ぶ前のタスク */
function reported(title: string, extra: Record<string, unknown> = {}) {
  const t = createTask({ title, status: "todo", assigneeType: "ai", assigneeId: ME, ...extra }, "human");
  updateTask(t.id, { status: "doing" }, AI);
  completeTask(t.id, "やりました", AI);
  return t;
}

test("選ぶ報告の一覧は、待たせている順(報告の古い順)に並べる", () => {
  const older = reported("QA29 先の報告");
  getDb().update(tasks).set({ reportedAt: new Date(Date.now() - 3 * 3600_000).toISOString() }).where(eq(tasks.id, older.id)).run();
  const newer = reported("QA29 後の報告");
  const ids = listUnreviewed().map((t) => t.id).filter((id) => id === older.id || id === newer.id);
  assert.deepEqual(ids, [older.id, newer.id]);
});

test("次の回が開いている日課の報告(#459 より前の形)には「自分で続ける」を選べない。次の回が無ければ選べる", () => {
  const r = reported("QA29 日課の報告", { recur: "day", scheduledDate: day(0) });
  createTask({ title: "QA29 日課の報告", status: "backlog", scheduledDate: day(1), recur: "day", assigneeType: "ai" }, "system", { recurFrom: r.id });
  assert.throws(() => reviewTask(r.id, "takeover", undefined, "human"), /自分で続ける/);
  const single = reported("QA29 単発の報告");
  assert.equal(reviewTask(single.id, "takeover", undefined, "human")!.status, "todo");
  assert.ok(reviews(single.id).includes("takeover"));
});

test("共有プールへ戻した知らせ: 戻した後に拾われて報告待ちになった物は数えない。戻したままの物は数える", () => {
  const back = createTask({ title: "QA29 戻したまま", status: "todo", assigneeType: "ai" }, "human");
  logActivity(back.id, "system", "release", { reason: "ai_unstarted", releasedAssignee: ME, releasedClaim: null });
  const picked = createTask({ title: "QA29 戻した後に報告", status: "todo", assigneeType: "ai" }, "human");
  logActivity(picked.id, "system", "release", { reason: "ai_unstarted", releasedAssignee: ME, releasedClaim: null });
  updateTask(picked.id, { status: "doing" }, AI);
  completeTask(picked.id, "拾ってやりました", AI);
  const ids = releasedRecently().map((t) => t.id);
  assert.ok(ids.includes(back.id));
  assert.ok(!ids.includes(picked.id), "報告待ちは人間の番なので、戻した知らせに数えない");
});

test("写真: 1回8枚ちょうど・1枚 3,000,000バイトちょうどは受ける。9枚・1バイト超は断る", () => {
  assert.equal(MAX_CAPTURE_IMAGES, 8);
  assert.equal(typedImages(Array.from({ length: 8 }, () => ({ data: jpeg(10) }))).length, 8);
  assert.throws(() => typedImages(Array.from({ length: 9 }, () => ({ data: jpeg(10) }))), /8枚まで/);
  assert.equal(typedImages([{ data: jpeg(MAX_IMAGE_BYTES) }]).length, 1);
  assert.throws(() => typedImages([{ data: jpeg(MAX_IMAGE_BYTES + 1) }]), /大きすぎ/);
});

test("返信に添えた写真の番号は、そのタスクの写真の続きから振る(1から振り直さない)", () => {
  const t = createTask({ title: "QA29 写真の番号", status: "todo", assigneeType: "ai" }, "human");
  addAttachments(t.id, [{ data: jpeg(10) }, { data: jpeg(10) }], "human");
  const second = addAttachments(t.id, [{ data: jpeg(10) }], "human");
  assert.deepEqual(second.map((m) => m.position), [3]);
  assert.deepEqual(listAttachments(t.id).map((m) => m.position), [1, 2, 3]);
});

test("ライフプランの家族: 今年生まれ・31日生まれは受ける。来年生まれ・32日は断る", () => {
  const y = new Date().getFullYear();
  assert.equal(cleanPerson({ name: "赤ちゃん", relation: "子", birthYm: `${y}-01` }, true, y).birthYm, `${y}-01`);
  assert.throws(() => cleanPerson({ name: "まだ", relation: "子", birthYm: `${y + 1}-01` }, true, y), /今年まで/);
  assert.equal(cleanPerson({ birthDay: 31 }, false, y).birthDay, 31);
  assert.throws(() => cleanPerson({ birthDay: 32 }, false, y), /1〜31/);
  assert.throws(() => cleanPerson({ birthDay: 0 }, false, y), /1〜31/);
});

test("ライフプラン: 成人の年(2001年生まれは20歳、2002年生まれは2022年)・誕生日の当日に年を取る・2月29日の締切の1年前", () => {
  assert.equal(adultYear({ birthYm: "2001-06" }), 2021);
  assert.equal(adultYear({ birthYm: "2002-06" }), 2022);
  assert.equal(adultYear({ birthYm: "2004-03" }), 2022);
  assert.equal(adultYear({ birthYm: "2005-06" }), 2023);
  assert.equal(ageOn({ birthYm: "2000-11", birthDay: 8 }, "2026-11-08"), 26, "誕生日の当日に年を取る");
  assert.equal(ageOn({ birthYm: "2000-11", birthDay: 8 }, "2026-11-07"), 25);
  assert.deepEqual(placementOf("2032-02-29", "2026-11-08"), { status: "backlog", scheduledDate: "2031-02-28" });
});

test("棚卸し: 本人と配偶者は答えられる。子は答えられない", () => {
  const now = new Date().toISOString();
  const y = new Date().getFullYear();
  const me = addPerson({ name: "QA本人", relation: "本人", birthYm: "1990-05" }, now, y);
  const spouse = addPerson({ name: "QA配偶者", relation: "配偶者", birthYm: "1991-05" }, now, y);
  const child = addPerson({ name: "QA子", relation: "子", birthYm: "2020-05" }, now, y);
  const [q] = saveQuestions([{ text: "QA29 今年いちばん良かったことは" }], now);
  setAnswer({ year: y, personId: me.id, questionId: q.id, answer: "旅" }, now);
  setAnswer({ year: y, personId: spouse.id, questionId: q.id, answer: "庭" }, now);
  assert.throws(() => setAnswer({ year: y, personId: child.id, questionId: q.id, answer: "公園" }, now), /本人と配偶者/);
});

test("ブックマークの bookmark_add: ほかのAIが足した同じ URL は、題名と説明を返さない", async () => {
  getDb().run(sql`DELETE FROM bookmarks`);
  const tools = new Map<string, (a: Record<string, unknown>) => Promise<{ isError?: boolean; content: { text: string }[] }>>();
  const server = { registerTool: (name: string, _m: unknown, fn: never) => tools.set(name, fn) };
  const call = async (actor: string, name: string, args: Record<string, unknown>) => {
    tools.clear();
    registerBookmarkTools(server as never, { actor: () => actor });
    const r = await tools.get(name)!(args);
    return JSON.parse(r.content[0].text) as Record<string, unknown>;
  };
  await call("ai:claude-code:other", "bookmark_add", { title: "他のAIの私用の題名", url: "https://example.com/qa29", note: "私用の説明" });
  const r = await call(AI, "bookmark_add", { title: "x", url: "https://example.com/qa29" });
  assert.equal(r.existing, true);
  assert.equal(r.bookmark, undefined, "ほかのAIの物は1件ごと返さない");
  assert.ok(!JSON.stringify(r).includes("私用"));
  // URL の途中の制御文字(ベル・削除)は貼り間違いとして断る
  for (const v of ["https://example.com/\u0007x", "https://example.com/\u007fx", "https://example.com/\u001fx"]) assert.throws(() => cleanUrl(v), /http:\/\/ か https:\/\//, JSON.stringify(v));
});

test("AIの読む口(forAi): 日ごと・平均・日数のどこにも気分を出さない", () => {
  const s = {
    weekStart: "2026-11-02",
    weekEnd: "2026-11-08",
    method: "m",
    placeNames: [],
    days: [{ date: "2026-11-02", mood: 4, future: false }],
    total: {},
    average: { mood: 4, sleepMin: null },
    averageOver: { mood: 1, sleep: 0 },
  } as unknown as WeekSummary;
  const out = forAi(s, true) as unknown as { days: Record<string, unknown>[]; average: Record<string, unknown>; averageOver: Record<string, unknown> };
  assert.ok(!("mood" in out.days[0]));
  assert.ok(!("mood" in out.average));
  assert.ok(!("mood" in out.averageOver));
  assert.equal(out.days[0].date, "2026-11-02");
});

test("下調べ(#458): 名指しなし(空文字)を選ぶと、元のタスクが名指しでも共有プールに出す", () => {
  const parent = createTask({ title: "QA29 下調べの元", status: "todo", assigneeType: "ai", assigneeId: "claude-code:haruki", scheduledDate: day(5) }, "human");
  const res = requestPrep(parent.id, undefined, "human", "")!;
  assert.equal(res.child.assigneeId, null, "空文字は名指しなし");
  const parent2 = createTask({ title: "QA29 下調べの元2", status: "todo", assigneeType: "ai", assigneeId: "claude-code:haruki", scheduledDate: day(5) }, "human");
  assert.equal(requestPrep(parent2.id, undefined, "human")!.child.assigneeId, "claude-code:haruki", "選ばなければ元の名指し");
});

test("人間が報告待ちでない物を Archive にしても、判断の記録(reviewedAt)を付けない。報告待ちの取り下げには付ける", () => {
  const plain = createTask({ title: "QA29 ふつうの Archive", status: "todo" }, "human");
  updateTask(plain.id, { status: "archived" }, "human");
  const row = getDb().select().from(tasks).where(eq(tasks.id, plain.id)).get()!;
  assert.equal(row.reviewedAt, null);
  assert.equal(row.reviewedBy, null);
  const pend = reported("QA29 取り下げ");
  reviewTask(pend.id, "withdraw", undefined, "human");
  assert.equal(getDb().select().from(tasks).where(eq(tasks.id, pend.id)).get()!.reviewedBy, "human");
});

test("報告待ちの予定日を人間が先へ動かしても、作業中と報告の印を残す。ふつうの作業中は Todo に戻す", () => {
  const pend = reported("QA29 報告待ちの先送り");
  updateTask(pend.id, { scheduledDate: day(3) }, "human");
  const after = getTask(pend.id)!;
  assert.equal(after.status, "doing");
  assert.ok(after.reportedAt);
  const plain = createTask({ title: "QA29 作業中の先送り", status: "doing" }, "human");
  assert.equal(updateTask(plain.id, { scheduledDate: day(3) }, "human")!.status, "todo");
});

test("今日の始め: 報告待ちは自分の物に数えない(選ぶ報告の行に出る)", () => {
  const pend = { ...reported("QA29 今日の始めの報告待ち", { assigneeType: "human", dueDate: day(-1) }) };
  const row = getTask(pend.id)!;
  assert.equal(row.status, "doing");
  const plain = createTask({ title: "QA29 今日の始めのふつう", status: "todo", dueDate: day(-1) }, "human");
  const list = [row, getTask(plain.id)!];
  const today = day(0);
  assert.deepEqual(startOverdue(list, today).map((t) => t.id), [plain.id]);
  assert.ok(!startPicks(list, today, 10).some((t) => t.id === row.id));
});

test("報告待ちには ask_human を断る(報告と違う中身を人間が選ぶことになる)", () => {
  const pend = reported("QA29 報告待ちの質問");
  assert.throws(() => askQuestion(pend.id, "追加で聞きたい", undefined, AI), (e: unknown) => e instanceof ValidationError && /報告/.test((e as Error).message));
});

test("前提待ちの番号: 終わった後続には付けない。開いた後続には付ける", () => {
  const pre = createTask({ title: "QA29 前提", status: "todo" }, "human");
  const open = createTask({ title: "QA29 開いた後続", status: "todo" }, "human");
  const closed = createTask({ title: "QA29 終わった後続", status: "todo" }, "human");
  setPrerequisites(open.id, [pre.id], "human");
  setPrerequisites(closed.id, [pre.id], "human");
  updateTask(closed.id, { status: "done" }, "human");
  const map = openPrerequisiteMap();
  assert.ok(map.has(open.id));
  assert.ok(!map.has(closed.id));
});

test("占有の無い報告待ちを、着手できる委任(delegatedTodo)に入れない", () => {
  const pend = reported("QA29 占有の無い報告待ち");
  const row = getDb().select().from(tasks).where(eq(tasks.id, pend.id)).get()!;
  assert.equal(row.claimedBy, null);
  const v = sessionView(AI).buckets;
  assert.ok(!v.delegatedTodo.some((x) => x.id === pend.id));
});

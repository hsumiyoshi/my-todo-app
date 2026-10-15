/**
 * #239: 写真からタスクを取り込む。取り込みのタスクと写真、作ったタスクのつながり、写真を消す日課
 * #246: 声で取り込む(話した内容だけを送る)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { tasks as tasksT } from "../lib/schema";
import { claimTask, completeTask, createTask, deleteTask, getTask, updateTask, ValidationError } from "../lib/tasks";
import {
  captureInfo,
  captureReaders,
  captureTitle,
  createCapture,
  listAttachments,
  MAX_CAPTURE_IMAGES,
  purgeCapturePhotos,
  sniffImage,
} from "../lib/attachments";
import { buildBriefing } from "../lib/briefing";

const READER = "ai:claude-code:private";
const jpeg = (n = 1) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16 + n, n)]);
const png = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
const throwsWith = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));
const capture = (note = "", n = 2) => createCapture({ note, images: Array.from({ length: n }, (_, i) => ({ data: jpeg(i), width: 1280, height: 1600 })) }, "human");

test("取り込み: 写真を付けた AI担当の取り込みタスクを作る(既定はプライベートAI、#取り込み)", () => {
  const { task, attachments } = capture("PTAのプリント。提出物と締切だけ拾って", 3);
  assert.equal(task.title, "写真から取り込む: PTAのプリント。提出物と締切だけ拾って");
  assert.equal(task.status, "todo");
  assert.equal(task.assigneeType, "ai");
  assert.equal(task.assigneeId, "claude-code:private");
  assert.equal(task.project, "private");
  assert.deepEqual(task.tags, ["取り込み"]);
  assert.match(task.description ?? "", /AIへの一言: PTAのプリント/);
  assert.deepEqual(attachments.map((a) => [a.position, a.mime, a.width]), [[1, "image/jpeg", 1280], [2, "image/jpeg", 1280], [3, "image/jpeg", 1280]]);
  assert.equal(listAttachments(task.id).length, 3);
  assert.equal(captureTitle("", 2), "写真から取り込む(2枚)");
});

test("取り込み: 読むAIを選べる(開発AIも選べる。#241)。呼び名の無いAIは選べない", () => {
  const { task } = createCapture({ reader: "claude-code:haruki", images: [{ data: png() }] }, "human");
  assert.equal(task.assigneeId, "claude-code:haruki");
  assert.equal(task.project, "company");
  const dev = createCapture({ reader: "claude-code:app-dev", images: [{ data: png() }] }, "human").task;
  assert.equal(dev.assigneeId, "claude-code:app-dev");
  assert.equal(dev.project, "my-todo-app");
  assert.deepEqual(captureReaders().map((r) => r.label), ["プライベートAI", "事業AI", "開発AI"]);
  throwsWith(() => createCapture({ reader: "claude-code:nobody", images: [{ data: jpeg() }] }, "human"), /読むAIが見つかりません/);
});

test("取り込み: 写真が無い・多すぎる・画像でない物は断り、タスクを残さない", () => {
  const before = getDb().select().from(tasksT).all().length;
  throwsWith(() => createCapture({ images: [] }, "human"), /写真がありません/);
  throwsWith(() => createCapture({ images: Array.from({ length: MAX_CAPTURE_IMAGES + 1 }, () => ({ data: jpeg() })) }, "human"), /8枚まで/);
  throwsWith(() => createCapture({ images: [{ data: jpeg() }, { data: Buffer.from("<html>not an image</html>") }] }, "human"), /2枚目は画像ではありません/);
  assert.equal(getDb().select().from(tasksT).all().length, before);
  assert.equal(sniffImage(Buffer.from("RIFF0000WEBPVP8 ")), "image/webp");
});

test("取り込み: 作ったタスクは取り込みを指し、取り込みの詳細から作ったタスクを辿れる", () => {
  const { task: intake } = capture("", 1);
  const made = createTask({ title: "出欠票を出す", status: "inbox", dueDate: "2026-10-20" }, READER, { sourceTaskId: intake.id });
  assert.equal(made.sourceTaskId, intake.id);
  const info = captureInfo(intake.id);
  assert.deepEqual(info.derived.map((d) => d.title), ["出欠票を出す"]);
  assert.equal(info.attachments.length, 1);
  const back = captureInfo(made.id);
  assert.equal(back.source?.id, intake.id);
  assert.equal(back.source?.photos, 1);
  // 取り込みでないタスクは取り込み元にできない(番号の打ち間違いで関係の無いタスクを指さない)
  const plain = createTask({ title: "ふつうのタスク" }, "human");
  throwsWith(() => createTask({ title: "x" }, READER, { sourceTaskId: plain.id }), /取り込み\(#取り込み/);
  throwsWith(() => createTask({ title: "x" }, READER, { sourceTaskId: "no-such-id" }), /not found/);
});

test("取り込み: AIが完了すると自動で承認する(作ったタスクは Inbox の整理で見る)", () => {
  const { task } = capture("", 1);
  claimTask(task.id, READER);
  updateTask(task.id, { status: "doing" }, READER);
  const r = completeTask(task.id, "3件を Inbox に入れました", READER)!;
  assert.equal(r.autoApproved, true);
  // AIが自分で #取り込み を付けて検収を飛ばすことはできない
  const own = createTask({ title: "AIの起票", status: "todo", assigneeType: "ai" }, READER);
  throwsWith(() => updateTask(own.id, { tags: ["取り込み"] }, READER), /人間が付けます/);
});

test("写真を消す日課: 取り込みと作ったタスクが全部片付いて30日たったら消し、履歴に残す", () => {
  const { task: intake } = capture("", 2);
  const made = createTask({ title: "上履きを持ち帰らせる", status: "inbox" }, READER, { sourceTaskId: intake.id });
  updateTask(intake.id, { status: "done" }, "human");
  const now = Date.now();
  // 作ったタスクが残っている間は消さない
  assert.equal(purgeCapturePhotos(now + 40 * 86_400_000) >= 0, true);
  assert.equal(listAttachments(intake.id).length, 2);
  updateTask(made.id, { status: "done" }, "human");
  // 片付いて30日たつまでは消さない
  purgeCapturePhotos(now + 10 * 86_400_000);
  assert.equal(listAttachments(intake.id).length, 2);
  purgeCapturePhotos(now + 31 * 86_400_000);
  assert.equal(listAttachments(intake.id).length, 0);
  assert.ok(getTask(intake.id));
});

test("取り込みを消すと、付けた写真も消える", () => {
  const { task } = capture("", 2);
  assert.equal(listAttachments(task.id).length, 2);
  deleteTask(task.id, "human");
  assert.equal(listAttachments(task.id).length, 0);
  assert.equal(getDb().select().from(tasksT).where(eq(tasksT.id, task.id)).get(), undefined);
});

test("指示書: 取り込みには写真の枚数と読む決まり、作ったタスクには元の写真を出す", () => {
  const { task: intake } = capture("", 2);
  const made = createTask({ title: "授業参観の予定を入れる", status: "inbox" }, READER, { sourceTaskId: intake.id });
  const b1 = buildBriefing(intake.id)!.markdown;
  assert.match(b1, /## 写真\(2枚。get_attachments で読む\)/);
  assert.match(b1, /sourceTaskId にこの取り込みのタスクID/);
  assert.match(b1, /## この取り込みから作ったタスク\n- #\d+ 授業参観の予定を入れる/);
  const b2 = buildBriefing(made.id)!.markdown;
  assert.match(b2, /## 元の写真\n#\d+ 写真から取り込む\(2枚\) から作った。写真 2枚/);
  assert.doesNotMatch(buildBriefing(createTask({ title: "ふつう" }, "human").id)!.markdown, /写真/);
});

const speak = (text: string, extra: { note?: string; reader?: string } = {}) => createCapture({ text, ...extra }, "human");

test("声で取り込む(#246): 話した内容だけで取り込みを作り、説明に話した内容を入れる。写真は付けない", () => {
  const { task, attachments } = speak("明日までに見積もりを出す。金曜に歯医者を予約する。田中さんに資料の返事を催促する");
  assert.equal(task.title, "声で取り込む: 明日までに見積もりを出す…");
  assert.equal(task.status, "todo");
  assert.equal(task.assigneeId, "claude-code:private");
  assert.deepEqual(task.tags, ["取り込み"]);
  assert.match(task.description ?? "", /^話した内容:\n明日までに見積もりを出す。金曜に歯医者を予約する。/);
  assert.match(task.description ?? "", /AIが話した内容を読み、やることを1件ずつ Inbox に起票する/);
  assert.doesNotMatch(task.description ?? "", /get_attachments/);
  assert.equal(attachments.length, 0);
  assert.equal(listAttachments(task.id).length, 0);
  assert.equal(captureInfo(task.id).spoken, true);
  // 開発AIにも頼める(アプリの不具合を話して頼む)
  assert.equal(speak("取り込み画面のボタンがずれる", { reader: "claude-code:app-dev" }).task.project, "my-todo-app");
});

test("声で取り込む(#246): 題名は最初の一文。一文だけなら「…」を付けない。長い一文は30文字で切る", () => {
  assert.equal(captureTitle("", 0, "牛乳を買う"), "声で取り込む: 牛乳を買う");
  assert.equal(captureTitle("", 0, "牛乳を買う。"), "声で取り込む: 牛乳を買う");
  assert.equal(captureTitle("", 0, "牛乳を買う\n卵を買う"), "声で取り込む: 牛乳を買う…");
  assert.equal(captureTitle("", 0, "あ".repeat(40)), `声で取り込む: ${"あ".repeat(30)}…`);
  assert.equal(captureTitle("会社の件", 0, "見積もりを出す"), "声で取り込む: 会社の件");
  assert.equal(captureTitle("", 0, "。。"), "声で取り込む");
  // 写真の題名は変わらない
  assert.equal(captureTitle("", 3, "話した内容"), "写真から取り込む(3枚)");
});

test("声で取り込む(#246): 空・長すぎる話した内容は断り、タスクを残さない", () => {
  const before = getDb().select().from(tasksT).all().length;
  throwsWith(() => speak("   \n "), /写真がありません/);
  throwsWith(() => speak("あ".repeat(4001)), /4000文字まで/);
  assert.equal(getDb().select().from(tasksT).all().length, before);
  assert.equal(speak("あ".repeat(4000)).task.tags[0], "取り込み");
});

test("声で取り込む(#246): 作ったタスクは声の取り込みを指せる。指示書は話した内容を読む決まりと元の取り込みを出す", () => {
  const { task: intake } = speak("保育園の申込書を出す。来週の水曜までに");
  const made = createTask({ title: "保育園の申込書を出す", status: "inbox" }, READER, { sourceTaskId: intake.id });
  assert.equal(made.sourceTaskId, intake.id);
  assert.deepEqual(captureInfo(intake.id).derived.map((d) => d.title), ["保育園の申込書を出す"]);
  const back = captureInfo(made.id).source!;
  assert.deepEqual([back.id, back.photos, back.spoken], [intake.id, 0, true]);
  const b1 = buildBriefing(intake.id)!.markdown;
  assert.match(b1, /## 説明\n話した内容:\n保育園の申込書を出す/);
  assert.match(b1, /## 声の取り込み\(話した内容は上の説明にある\)/);
  assert.match(b1, /聞き違いの誤字は意味をくんで直す/);
  assert.doesNotMatch(b1, /## 写真/);
  const b2 = buildBriefing(made.id)!.markdown;
  assert.match(b2, /## 元の取り込み\n#\d+ 声で取り込む: 保育園の申込書を出す… から作った。話した内容は #\d+ の説明にある/);
  assert.doesNotMatch(b2, /## 元の写真/);
});

test("声で取り込む(#246): 写真の取り込みの写真が消えた後も、取り込みとして指せる。話した内容が無い物は声とみなさない", () => {
  const { task: intake } = capture("", 1);
  updateTask(intake.id, { status: "done" }, "human");
  purgeCapturePhotos(Date.now() + 31 * 86_400_000);
  assert.equal(listAttachments(intake.id).length, 0);
  const made = createTask({ title: "後から拾った物" }, READER, { sourceTaskId: intake.id });
  assert.equal(captureInfo(intake.id).spoken, false);
  assert.match(buildBriefing(made.id)!.markdown, /## 元の取り込み\n.*写真は片付いた後に消した/);
});

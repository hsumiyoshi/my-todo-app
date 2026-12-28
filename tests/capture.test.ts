/**
 * #239: 写真からタスクを取り込む。取り込みのタスクと写真、作ったタスクのつながり、写真を消す日課
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq, sql } from "drizzle-orm";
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
  addAttachments,
  nextPosition,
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
  // 写真の無いタスクは取り込み元にできない(番号の打ち間違いで関係の無いタスクを指さない)
  const plain = createTask({ title: "ふつうのタスク" }, "human");
  throwsWith(() => createTask({ title: "x" }, READER, { sourceTaskId: plain.id }), /写真の付いた取り込み/);
  throwsWith(() => createTask({ title: "x" }, READER, { sourceTaskId: "no-such-id" }), /not found/);
});

test("取り込み: AIの完了も自動承認しない(人間が報告を見て完了にする。#268)", () => {
  const { task } = capture("", 1);
  claimTask(task.id, READER);
  updateTask(task.id, { status: "doing" }, READER);
  const r = completeTask(task.id, "3件を Inbox に入れました", READER)!;
  assert.equal(r.task.reviewedAt, null);
  // AIが自分で #取り込み を付けることはできない(人間の頼み方を表すタグ)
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

test("写真を消す日課: 前に片付いたタスクに後から添えた写真は、添えてから30日残す。消した番号は使い回さない(#1794)", () => {
  const { task } = capture("", 2);
  updateTask(task.id, { status: "done" }, "human");
  const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
  getDb().run(sql`UPDATE attachments SET created_at = ${day(60)} WHERE task_id = ${task.id}`);
  getDb().run(sql`UPDATE tasks SET completed_at = ${day(45)} WHERE id = ${task.id}`);
  addAttachments(task.id, [{ data: jpeg(9) }], "human");
  purgeCapturePhotos();
  assert.deepEqual(listAttachments(task.id).map((a) => a.position), [3]);
  getDb().run(sql`UPDATE attachments SET created_at = ${day(31)} WHERE task_id = ${task.id}`);
  purgeCapturePhotos();
  assert.equal(listAttachments(task.id).length, 0);
  assert.equal(nextPosition(task.id), 4);
  assert.equal(addAttachments(task.id, [{ data: jpeg(9) }], "human")[0].position, 4);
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

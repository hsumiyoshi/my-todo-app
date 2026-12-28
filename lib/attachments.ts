import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, lte, max } from "drizzle-orm";
import type { Actor } from "./auth";
import { getAiAliases } from "./aliases";
import { getDb } from "./db";
import { purgedUpTo } from "./purgeMark";
import { attachments, tasks } from "./schema";
import { createTask, findTaskByClientId, logActivity, SYSTEM_ACTOR, ValidationError, type Task } from "./tasks";

/**
 * 写真からタスクを取り込む(#239)。
 * メールや紙に書かれたやることを、文字に起こさずに取り込むための仕組み。
 * 人間が写真を送ると「取り込み」のタスク(AI担当・#取り込み)を作って写真を付ける。
 * AIセッションが get_attachments で写真を読み、やることを1件ずつ Inbox に起票する(sourceTaskId で元を指す)。
 * 元の写真は、取り込みと作ったタスクが全部片付いて30日たったら消す(purgeCapturePhotos)
 */

export const CAPTURE_TAG = "取り込み";
/** 1回に送れる写真の数(縦長のスクショは区切って数枚になる) */
export const MAX_CAPTURE_IMAGES = 8;
/** 1枚の上限。スマホで幅 1280px の JPEG に縮めてから送るので、ふつうは数百KB */
export const MAX_IMAGE_BYTES = 3_000_000;
/** 片付いてから写真を残す日数 */
export const PHOTO_KEEP_DAYS = 30;
/** 写真を読んだAIの決まり。MCP の get_attachments の説明と、取り込みの指示書に出す */
export const CAPTURE_RULES = [
  "写真に書かれたやることを、1件ずつ create_task で起票する。",
  "1. やること1件につきタスク1件。sourceTaskId にこの取り込みのタスクID。既定は status=inbox・担当は人間(assigneeType は付けない)",
  // 人間に渡すタスクには、手順が要る(#666)。無いと create_task が受け付けないので、先に知らせる
  "2. 題名は「出欠票を出す」のように動詞で終える。人間の担当のタスクには、steps に手順も書く(どこで・何をするか。1つの動作で済む物は、1行でよい)",
  "3. 締切・日付は、写真に書いてある時だけ dueDate・scheduledDate に入れる",
  "4. 相手の返事を待つ物は、status=waiting_ext と waitingFor を入れる",
  // 支払いの書類の金額は書き写す。人間が決めた(#464。納付書から起票した支払いに金額が無く、書き足しを頼まれた)
  "5. 支払いの書類(納付書・請求書など)の金額は、起票するタスクの説明に書き写す(例: 金額 12,345円)。それ以外の金額と、カード番号・口座番号・パスワードは書き写さない",
  "6. 読めない所や迷う所は ask_human で聞く。説明の先頭に「AIへの一言」があれば従う(「直して」なら自分の担当で起票する、など)",
  // 人間が決めた(#576。直している途中に取り込みを報告したら「作業中ならAIの番にすべき」と差し戻された)
  "7. 自分の担当で起票して自分で続ける時は、その作業が終わるまで取り込みを報告せず、作業中のまま持つ(報告すると、途中なのに人間の番になる)。終わった時にまとめて報告する",
  "終わったら complete_task の report に、作ったタスクの番号と題名を並べる(やることが無ければ、そう書く)。",
].join("\n");

/** 読むAIの既定(プライベートの書類・メールが多い) */
export const DEFAULT_READER = "claude-code:private";

const TYPES: { mime: string; test: (b: Buffer) => boolean }[] = [
  { mime: "image/jpeg", test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: "image/png", test: (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: "image/webp", test: (b) => b.length > 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP" },
];

/** 中身から画像の種類を決める。画像でなければ null(送られた種類名は信じない) */
export function sniffImage(data: Buffer): string | null {
  return TYPES.find((t) => t.test(data))?.mime ?? null;
}

export interface CaptureImage {
  data: Buffer;
  width?: number | null;
  height?: number | null;
}

export interface AttachmentMeta {
  id: string;
  taskId: string;
  position: number;
  mime: string;
  width: number | null;
  height: number | null;
  bytes: number;
}

/**
 * 一覧で読む項目。添えた日時と人(created_at・created_by)は読まない。表では写真の本体の後ろにあり、
 * 読むと本体の続き(1枚で百頁ほど)まで読むため(#457。画面も AI も使っていない)
 */
const META = {
  id: attachments.id,
  taskId: attachments.taskId,
  position: attachments.position,
  mime: attachments.mime,
  width: attachments.width,
  height: attachments.height,
  bytes: attachments.bytes,
};

/**
 * 読むAIとして選べるセッション(呼び名のあるAI)。
 * 開発AIも選べる(アプリの画面のスクショを送って直してもらうため。#241。最初は外していた)
 */
export function captureReaders(): { id: string; label: string }[] {
  const aliases = getAiAliases();
  const ids = Object.keys(aliases);
  // 既定の読み手を先頭に
  ids.sort((a, b) => Number(b === DEFAULT_READER) - Number(a === DEFAULT_READER));
  return ids.map((id) => ({ id, label: aliases[id] }));
}

const READER_PROJECT: Record<string, string> = {
  "claude-code:private": "private",
  "claude-code:haruki": "company",
  "claude-code:app-dev": "my-todo-app",
};

/** 題名: 一言があればその1行目、無ければ枚数 */
export function captureTitle(note: string, count: number): string {
  const line = note.trim().split("\n").find((l) => l.trim())?.trim() ?? "";
  if (!line) return `写真から取り込む(${count}枚)`;
  return `写真から取り込む: ${line.length > 30 ? `${line.slice(0, 30)}…` : line}`;
}

/** 写真を送って、取り込みのタスクを作る。写真は取り込みに付ける */
export function createCapture(
  input: { note?: string; reader?: string; images: CaptureImage[]; clientId?: string },
  actor: Actor
): { task: Task; attachments: AttachmentMeta[] } {
  // 同じ clientId の2回目は作らずに返す(応答が切れて押し直すと、取り込みが2件できていた。26回目)
  if (input.clientId) {
    const prior = findTaskByClientId(input.clientId);
    if (prior) return { task: prior, attachments: listAttachments(prior.id) };
  }
  const images = input.images ?? [];
  if (images.length === 0) throw new ValidationError("写真がありません。撮るか選んでから送ってください");
  const typed = typedImages(images);
  const reader = (input.reader ?? "").trim().replace(/^ai:/, "") || DEFAULT_READER;
  if (!captureReaders().some((r) => r.id === reader)) throw new ValidationError(`読むAIが見つかりません: ${reader}`);
  const note = (input.note ?? "").trim();
  if (note.length > 2000) throw new ValidationError("AIへの一言は2000文字までです");

  const db = getDb();
  return db.transaction(() => {
    const task = createTask(
      {
        title: captureTitle(note, typed.length),
        description: [
          note ? `AIへの一言: ${note}` : "",
          `写真 ${typed.length}枚。AIが get_attachments で読み、やることを1件ずつ Inbox に起票する(sourceTaskId にこのタスクのIDを入れる)。`,
        ]
          .filter(Boolean)
          .join("\n\n"),
        status: "todo",
        assigneeType: "ai",
        assigneeId: reader,
        tags: [CAPTURE_TAG],
        ...(READER_PROJECT[reader] ? { project: READER_PROJECT[reader] } : {}),
      },
      actor,
      input.clientId ? { clientId: input.clientId } : {}
    );
    const now = new Date().toISOString();
    const metas: AttachmentMeta[] = typed.map((img, i) => {
      const row = {
        id: randomUUID(),
        taskId: task.id,
        position: i + 1,
        mime: img.mime,
        width: Number.isFinite(img.width) ? Math.round(img.width as number) : null,
        height: Number.isFinite(img.height) ? Math.round(img.height as number) : null,
        bytes: img.data.length,
        createdAt: now,
        createdBy: actor,
      };
      db.insert(attachments).values({ ...row, data: img.data }).run();
      return row;
    });
    return { task, attachments: metas };
  });
}

/** 写真の種類を確かめる(送られた種類名は信じない)。並びは送った順 */
export function typedImages(images: CaptureImage[]): (CaptureImage & { mime: string })[] {
  if (images.length > MAX_CAPTURE_IMAGES) throw new ValidationError(`写真は1回に${MAX_CAPTURE_IMAGES}枚までです`);
  return images.map((img, i) => {
    if (img.data.length > MAX_IMAGE_BYTES) throw new ValidationError(`${i + 1}枚目が大きすぎます(1枚 ${MAX_IMAGE_BYTES / 1_000_000}MB まで)`);
    const mime = sniffImage(img.data);
    if (!mime) throw new ValidationError(`${i + 1}枚目は画像ではありません(JPEG・PNG・WebP を送ってください)`);
    return { ...img, mime };
  });
}

/**
 * 頼む欄・返信に添えた写真を、タスクに足す(#427)。番号は、そのタスクの写真の続きから振る。
 * 送る前に確かめるので、画像でない物・大きすぎる物があれば1枚も足さない
 */
export function addAttachments(taskId: string, images: CaptureImage[], actor: Actor): AttachmentMeta[] {
  const typed = typedImages(images);
  const db = getDb();
  return db.transaction(() => {
    const from = nextPosition(taskId);
    const now = new Date().toISOString();
    return typed.map((img, i) => {
      const row = {
        id: randomUUID(),
        taskId,
        position: from + i,
        mime: img.mime,
        width: Number.isFinite(img.width) ? Math.round(img.width as number) : null,
        height: Number.isFinite(img.height) ? Math.round(img.height as number) : null,
        bytes: img.data.length,
        createdAt: now,
        createdBy: actor,
      };
      db.insert(attachments).values({ ...row, data: img.data }).run();
      return row;
    });
  });
}

/** 足した写真を消す(写真の後のコメントや依頼が断られた時に、写真だけ残さない) */
export function removeAttachments(ids: string[]): void {
  if (ids.length) getDb().delete(attachments).where(inArray(attachments.id, ids)).run();
}

/** 頼む欄・返信に添えた写真を、AIに知らせる1行(#427)。AIは get_attachments の from で、その写真から読む */
export function attachmentNote(count: number, from: number): string {
  return count > 0 ? `📎 写真 ${count}枚を添えました(get_attachments で from=${from} から読む)` : "";
}
// 人間の画面で、この行の括弧(AI への読み方の案内)を落とすのは lib/attachmentNoteText.ts(#906 の A4)

/** 次に足す写真の番号。30日たって消した物の番号も、使い回さない(#1794) */
export const nextPosition = (taskId: string) => Math.max(listAttachments(taskId).at(-1)?.position ?? 0, purgedUpTo(taskId, "photosUpTo")) + 1;

export function listAttachments(taskId: string): AttachmentMeta[] {
  return getDb().select(META).from(attachments).where(eq(attachments.taskId, taskId)).orderBy(asc(attachments.position)).all();
}

export function getAttachment(id: string): (AttachmentMeta & { data: Buffer }) | null {
  const row = getDb().select().from(attachments).where(eq(attachments.id, id)).get();
  return row ? { ...row, data: Buffer.from(row.data) } : null;
}

/** 写真の数(タスクごと)。一覧の札・指示書に使う */
export function attachmentCounts(taskIds: string[]): Map<string, number> {
  const out = new Map<string, number>();
  if (!taskIds.length) return out;
  for (const r of getDb().select({ taskId: attachments.taskId }).from(attachments).where(inArray(attachments.taskId, taskIds)).all()) {
    out.set(r.taskId, (out.get(r.taskId) ?? 0) + 1);
  }
  return out;
}

export interface CaptureInfo {
  attachments: AttachmentMeta[];
  /** この取り込みから作ったタスク */
  derived: { id: string; seq: number | null; title: string; status: string }[];
  /** このタスクの元の取り込み(写真から作ったタスクの時) */
  source: { id: string; seq: number | null; title: string; photos: number } | null;
}

/** タスクの詳細に出す、写真と取り込みのつながり */
export function captureInfo(taskId: string): CaptureInfo {
  const db = getDb();
  const self = db.select({ sourceTaskId: tasks.sourceTaskId }).from(tasks).where(eq(tasks.id, taskId)).get();
  const derived = db
    .select({ id: tasks.id, seq: tasks.seq, title: tasks.title, status: tasks.status })
    .from(tasks)
    .where(eq(tasks.sourceTaskId, taskId))
    .orderBy(asc(tasks.createdAt), asc(tasks.seq))
    .all();
  let source: CaptureInfo["source"] = null;
  if (self?.sourceTaskId) {
    const s = db.select({ id: tasks.id, seq: tasks.seq, title: tasks.title }).from(tasks).where(eq(tasks.id, self.sourceTaskId)).get();
    if (s) source = { ...s, photos: listAttachments(s.id).length };
  }
  return { attachments: listAttachments(taskId), derived, source };
}

const CLOSED = ["done", "archived"];

/**
 * 元の写真を消す日課。取り込みと、そこから作ったタスクが全部片付いて30日たったら、写真を消す。
 * 写真は領域(1GB)を使うので、要らなくなった物から消す。消した旨は取り込みの履歴に残す
 */
export function purgeCapturePhotos(now = Date.now(), days = PHOTO_KEEP_DAYS): number {
  const db = getDb();
  const cutoff = new Date(now - days * 86_400_000).toISOString();
  const ids = [...new Set(db.select({ taskId: attachments.taskId }).from(attachments).all().map((r) => r.taskId))];
  let purged = 0;
  for (const id of ids) {
    const intake = db.select().from(tasks).where(eq(tasks.id, id)).get();
    if (!intake) {
      // 取り込みが消えた写真(消す前の版で残った物)
      purged += db.delete(attachments).where(eq(attachments.taskId, id)).run().changes;
      continue;
    }
    const derived = db.select().from(tasks).where(eq(tasks.sourceTaskId, id)).all();
    const all = [intake, ...derived];
    if (!all.every((t) => CLOSED.includes(t.status))) continue;
    const lastClosed = all.map((t) => t.completedAt ?? t.updatedAt).sort().at(-1)!;
    if (lastClosed > cutoff) continue;
    // 片付いた後に添えた物は、添えてから数える(前に片付いたタスクに添えると、AI が読む前に消えていた。#1794)
    const old = and(eq(attachments.taskId, id), lte(attachments.createdAt, cutoff));
    const upTo = db.select({ n: max(attachments.position) }).from(attachments).where(old).get()?.n ?? 0;
    const n = db.delete(attachments).where(old).run().changes;
    if (n > 0) {
      purged += n;
      logActivity(id, SYSTEM_ACTOR, "comment", {
        kind: "note",
        text: `🗑 写真 ${n}枚を消しました(${derived.length ? "取り込みと作ったタスクが" : ""}片付いて${days}日たったため)`,
        photosUpTo: upTo,
      });
    }
  }
  return purged;
}

/** 写真を付けたタスクか(指示書・一覧で使う) */
export function hasAttachments(taskId: string): boolean {
  return !!getDb().select({ id: attachments.id }).from(attachments).where(eq(attachments.taskId, taskId)).get();
}

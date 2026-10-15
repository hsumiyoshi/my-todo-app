import { randomUUID } from "node:crypto";
import { asc, eq, inArray } from "drizzle-orm";
import type { Actor } from "./auth";
import { getAiAliases } from "./aliases";
import { getDb } from "./db";
import { attachments, tasks } from "./schema";
import { createTask, logActivity, SYSTEM_ACTOR, ValidationError, type Task } from "./tasks";

/**
 * 写真や声からタスクを取り込む(#239・#246)。
 * メールや紙に書かれたやること、思いつくまま話したやることを、1件ずつ打ち込まずに取り込むための仕組み。
 * 人間が送ると「取り込み」のタスク(AI担当・#取り込み)を作る。写真は取り込みに付け、話した内容は説明に入れる。
 * AIセッションが写真(get_attachments)や話した内容を読み、やることを1件ずつ Inbox に起票する(sourceTaskId で元を指す)。
 * 元の写真は、取り込みと作ったタスクが全部片付いて30日たったら消す(purgeCapturePhotos)
 */

export const CAPTURE_TAG = "取り込み";
/** 1回に送れる写真の数(縦長のスクショは区切って数枚になる) */
export const MAX_CAPTURE_IMAGES = 8;
/** 1枚の上限。スマホで幅 1280px の JPEG に縮めてから送るので、ふつうは数百KB */
export const MAX_IMAGE_BYTES = 3_000_000;
/** 片付いてから写真を残す日数 */
export const PHOTO_KEEP_DAYS = 30;
/** 話した内容の上限(キーボードの音声入力で数分話した量) */
export const MAX_CAPTURE_TEXT = 4000;
/** 取り込みの説明で、話した内容の前に置く見出し。これがあれば声の取り込み */
export const SPOKEN_LABEL = "話した内容:";
/** 取り込みを読んだAIの決まり。MCP の get_attachments の説明と、取り込みの指示書に出す */
export const CAPTURE_RULES = [
  "写真や話した内容にある、やることを1件ずつ create_task で起票する。",
  "1. やること1件につきタスク1件。sourceTaskId にこの取り込みのタスクID。既定は status=inbox・担当は人間(assigneeType は付けない)",
  "2. 題名は「出欠票を出す」のように動詞で終える",
  "3. 締切・日付は、写真や話した内容にある時だけ dueDate・scheduledDate に入れる",
  "4. 相手の返事を待つ物は、status=waiting_ext と waitingFor を入れる",
  "5. カード番号・口座番号・パスワード・金額は書き写さない",
  "6. 読めない所や迷う所は ask_human で聞く。説明の先頭に「AIへの一言」があれば従う(「直して」なら自分の担当で起票する、など)",
  "7. 話した内容は、キーボードの音声入力で文字にした物。聞き違いの誤字は意味をくんで直す",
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
  createdAt: string;
  createdBy: string;
}

const META = {
  id: attachments.id,
  taskId: attachments.taskId,
  position: attachments.position,
  mime: attachments.mime,
  width: attachments.width,
  height: attachments.height,
  bytes: attachments.bytes,
  createdAt: attachments.createdAt,
  createdBy: attachments.createdBy,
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

const firstLine = (s: string) => s.trim().split("\n").find((l) => l.trim())?.trim() ?? "";
const cut = (s: string) => (s.length > 30 ? `${s.slice(0, 30)}…` : s);

/**
 * 題名。写真は一言の1行目か枚数。
 * 話した内容だけの時は、一言か話した内容の最初の一文(#246。音声入力は改行が無く、句点で区切られる)
 */
export function captureTitle(note: string, count: number, text = ""): string {
  if (count === 0) {
    const src = (firstLine(note) ? note : text).trim();
    const head = (firstLine(src).split("。").find((x) => x.trim()) ?? "").trim();
    if (!head) return "声で取り込む";
    // 続きがあれば「…」を付ける(題名だけ見て、全部入ったと思わないように)
    const more = src.replace(/[。\s]+$/, "").length > head.length;
    return `声で取り込む: ${head.length > 30 ? `${head.slice(0, 30)}…` : more ? `${head}…` : head}`;
  }
  const line = firstLine(note);
  if (!line) return `写真から取り込む(${count}枚)`;
  return `写真から取り込む: ${cut(line)}`;
}

/** 声の取り込み(説明に話した内容がある)か */
export function isSpoken(description: string | null | undefined): boolean {
  return !!description && description.split("\n").some((l) => l === SPOKEN_LABEL);
}

/** 写真や話した内容を送って、取り込みのタスクを作る。写真は取り込みに付け、話した内容は説明に入れる */
export function createCapture(
  input: { note?: string; text?: string; reader?: string; images?: CaptureImage[] },
  actor: Actor
): { task: Task; attachments: AttachmentMeta[] } {
  const images = input.images ?? [];
  const text = (input.text ?? "").trim();
  if (images.length === 0 && !text) throw new ValidationError("写真がありません。撮るか選んでから送ってください(話して入れる時は、話した内容を入れてください)");
  if (text.length > MAX_CAPTURE_TEXT) throw new ValidationError(`話した内容は${MAX_CAPTURE_TEXT}文字までです(今は${text.length}文字)。分けて送ってください`);
  if (images.length > MAX_CAPTURE_IMAGES) throw new ValidationError(`写真は1回に${MAX_CAPTURE_IMAGES}枚までです`);
  const typed = images.map((img, i) => {
    if (img.data.length > MAX_IMAGE_BYTES) throw new ValidationError(`${i + 1}枚目が大きすぎます(1枚 ${MAX_IMAGE_BYTES / 1_000_000}MB まで)`);
    const mime = sniffImage(img.data);
    if (!mime) throw new ValidationError(`${i + 1}枚目は画像ではありません(JPEG・PNG・WebP を送ってください)`);
    return { ...img, mime };
  });
  const reader = (input.reader ?? "").trim().replace(/^ai:/, "") || DEFAULT_READER;
  if (!captureReaders().some((r) => r.id === reader)) throw new ValidationError(`読むAIが見つかりません: ${reader}`);
  const note = (input.note ?? "").trim();
  if (note.length > 2000) throw new ValidationError("AIへの一言は2000文字までです");

  const db = getDb();
  return db.transaction(() => {
    const task = createTask(
      {
        title: captureTitle(note, typed.length, text),
        description: [
          note ? `AIへの一言: ${note}` : "",
          text ? `${SPOKEN_LABEL}\n${text}` : "",
          typed.length
            ? `写真 ${typed.length}枚。AIが get_attachments で読み、やることを1件ずつ Inbox に起票する(sourceTaskId にこのタスクのIDを入れる)。`
            : "AIが話した内容を読み、やることを1件ずつ Inbox に起票する(sourceTaskId にこのタスクのIDを入れる)。",
        ]
          .filter(Boolean)
          .join("\n\n"),
        status: "todo",
        assigneeType: "ai",
        assigneeId: reader,
        tags: [CAPTURE_TAG],
        ...(READER_PROJECT[reader] ? { project: READER_PROJECT[reader] } : {}),
      },
      actor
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
  /** 声の取り込み(話した内容は説明にある。#246) */
  spoken: boolean;
  /** この取り込みから作ったタスク */
  derived: { id: string; seq: number | null; title: string; status: string }[];
  /** このタスクの元の取り込み(写真や声から作ったタスクの時) */
  source: { id: string; seq: number | null; title: string; photos: number; spoken: boolean } | null;
}

/** タスクの詳細に出す、写真と取り込みのつながり */
export function captureInfo(taskId: string): CaptureInfo {
  const db = getDb();
  const self = db.select({ sourceTaskId: tasks.sourceTaskId, description: tasks.description }).from(tasks).where(eq(tasks.id, taskId)).get();
  const derived = db
    .select({ id: tasks.id, seq: tasks.seq, title: tasks.title, status: tasks.status })
    .from(tasks)
    .where(eq(tasks.sourceTaskId, taskId))
    .orderBy(asc(tasks.createdAt), asc(tasks.seq))
    .all();
  let source: CaptureInfo["source"] = null;
  if (self?.sourceTaskId) {
    const s = db
      .select({ id: tasks.id, seq: tasks.seq, title: tasks.title, description: tasks.description })
      .from(tasks)
      .where(eq(tasks.id, self.sourceTaskId))
      .get();
    if (s) source = { id: s.id, seq: s.seq, title: s.title, photos: listAttachments(s.id).length, spoken: isSpoken(s.description) };
  }
  return { attachments: listAttachments(taskId), spoken: isSpoken(self?.description), derived, source };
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
    const n = db.delete(attachments).where(eq(attachments.taskId, id)).run().changes;
    if (n > 0) {
      purged += n;
      logActivity(id, SYSTEM_ACTOR, "comment", {
        kind: "note",
        text: `🗑 写真 ${n}枚を消しました(取り込みと作ったタスクが片付いて${days}日たったため)`,
      });
    }
  }
  return purged;
}

/** 写真を付けたタスクか(指示書・一覧で使う) */
export function hasAttachments(taskId: string): boolean {
  return !!getDb().select({ id: attachments.id }).from(attachments).where(eq(attachments.taskId, taskId)).get();
}

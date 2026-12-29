import { NextResponse } from "next/server";
import { addAttachments, attachmentNote, nextPosition, removeAttachments, type CaptureImage, type PhotoUpload } from "./attachments";
import type { Actor } from "./auth";
import { cleanName, fileNote } from "./fileRules";
import { addBigFiles, addFiles, nextFilePosition, removeFiles, undoBigFiles, type BigFile, type FileMeta, type NewFile } from "./files";
import { assertRoom } from "./room";
import { ValidationError } from "./tasks";

/**
 * 人間が送る文(コメント・返信・答え・続けての依頼・新しい依頼)に添えた写真とファイルを、タスクに付ける(#427・#1794)。
 * どの受け口も同じ決まりにする: 添えるのは人間だけ・全部付くか1つも付かないか・文が断られたら添えた物も戻す
 */

export interface Sent {
  images: CaptureImage[];
  /** 先に送り終えた写真。images の後に並べる(1回に送る写真が多い時。#1818) */
  photoUploads: PhotoUpload[];
  /** PDF・文字のファイル */
  files: NewFile[];
  /** 先に送り終えた、動画・zip・音声・Office と、大きい PDF・文字 */
  big: BigFile[];
}

export interface Attached {
  /** 文の末尾に付ける知らせ。AI は、この行から読む番号を知る */
  note: string;
  /** 受け口の返事に入れる数。無い物は入れない */
  counts: { photos?: number; files?: number };
  /** 文が断られた時に、添える前に戻す(添えた物だけが残ると、AI が読む手がかりが無い)。先に送り終えた物は残す */
  undo: () => void;
}

const NONE: Attached = { note: "", counts: {}, undo: () => {} };

const photosIn = (s: Sent) => s.images.length + s.photoUploads.length;
export const sentCount = (s: Sent | null): number => (s ? photosIn(s) + s.files.length + s.big.length : 0);

/** 送った物を読めなかった時の返事。readPhotoForm の catch に渡す */
export function unreadable(err: unknown): NextResponse {
  if (err instanceof ValidationError) return NextResponse.json({ error: err.message }, { status: 413 });
  return NextResponse.json({ error: "写真を multipart/form-data で送ってください" }, { status: 400 });
}

/** 添えた物があるのに人間でない時の断り。無ければ null */
export function notByHuman(sent: Sent | null, actor: Actor): NextResponse | null {
  return sentCount(sent) > 0 && actor !== "human" ? NextResponse.json({ error: "写真とファイルは、人間が添えます" }, { status: 403 }) : null;
}

/** 新しく作るタスクの説明に付ける知らせ。番号は、どちらも 1 から始まる */
export function firstNote(sent: Sent): string {
  return [attachmentNote(photosIn(sent), 1), fileNote([...sent.files, ...sent.big].map((f) => cleanName(f.name)), 1)].filter(Boolean).join("\n\n");
}

/** 文と知らせをつなぐ。文が空なら、知らせだけにする */
export const withNote = (text: string, note: string): string => [text.trim(), note].filter(Boolean).join("\n\n");

/** 添えた物を付ける。1つでも受け取れなければ、何も付けずに断る */
export function attachAll(taskId: string, sent: Sent | null, actor: Actor): Attached {
  if (!sent || sentCount(sent) === 0) return NONE;
  assertRoom(
    [...sent.images, ...sent.files].reduce((n, f) => n + f.data.length, 0),
    [...sent.photoUploads, ...sent.big].map((u) => u.id)
  );
  const from = nextPosition(taskId);
  const fileFrom = nextFilePosition(taskId);
  let photos: string[] = [];
  let small: FileMeta[] = [];
  let big: FileMeta[] = [];
  const undo = () => {
    removeAttachments(photos, sent.photoUploads);
    removeFiles(small.map((f) => f.id));
    undoBigFiles(big, sent.big);
  };
  try {
    if (photosIn(sent)) photos = addAttachments(taskId, sent.images, actor, sent.photoUploads).map((m) => m.id);
    if (sent.files.length) small = addFiles(taskId, sent.files, actor);
    if (sent.big.length) big = addBigFiles(taskId, sent.big, actor);
  } catch (err) {
    undo();
    throw err;
  }
  const files = [...small, ...big];
  return {
    note: [attachmentNote(photos.length, from), fileNote(files.map((f) => f.name), fileFrom)].filter(Boolean).join("\n\n"),
    counts: { ...(photos.length ? { photos: photos.length } : {}), ...(files.length ? { files: files.length } : {}) },
    undo,
  };
}

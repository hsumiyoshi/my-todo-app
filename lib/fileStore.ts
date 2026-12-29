import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * 大きいファイル(zip・動画・音声・Office と、大きい PDF・文字。#1794・#1818)の置き場。データベースと同じディスクの、別のフォルダに置く。
 * データベースに入れると、週1回の控えとメモリが重くなる。サーバーのメモリの空きは約250MB なので、少しずつ書き、少しずつ読む。
 * - up-<id>: 送っている途中の物。コメントを送ると <id> になる。1日たっても送られなければ消す
 * - <id>: タスクに添えた物。名前と種類は、データベース(task_files)が持つ
 * - <id>.<番号>.jpg: 動画の場面の絵
 */

/** ディスクに、いつも残しておく空き。データベースが書けなくなると、アプリ全体が止まる */
export const KEEP_FREE_BYTES = 150_000_000;
/** 送りかけの物と、持ち主のいない物を残す長さ */
export const STALE_MS = 86_400_000;
/** 送りかけが、この長さ動かなければ、止まったと見なす。画面は、電波が切れても長くて4分ほどで送り直しを諦める */
export const IDLE_MS = 300_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function dir(): string {
  const d = process.env.TASK_FILES_DIR ?? path.join(path.dirname(process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "todo.db")), "task-files");
  fs.mkdirSync(d, { recursive: true });
  return d;
}

/** 番号の形でない物は、道に入れない(「../」で、ほかのファイルを開かせない) */
function at(id: string, prefix = "", suffix = ""): string | null {
  return UUID.test(id) ? path.join(dir(), `${prefix}${id}${suffix}`) : null;
}

const sizeOf = (p: string | null): number | null => {
  try {
    return p ? fs.statSync(p).size : null;
  } catch {
    return null;
  }
};

/** ディスクの空きから、いつも残す分を引いた数。足りない時は、負になる */
function spare(): number {
  const s = fs.statfsSync(dir());
  return s.bavail * s.bsize - KEEP_FREE_BYTES;
}

/** 送りかけの物(古い順)。idle は、止まった物。動画を送る途中で画面を閉じると、空きを使ったまま残る */
function uploads(): { id: string; bytes: number; idle: boolean }[] {
  const now = Date.now();
  return fs
    .readdirSync(dir())
    .filter((f) => f.startsWith("up-"))
    .map((f) => ({ id: f.slice(3), s: fs.statSync(path.join(dir(), f)) }))
    .sort((a, b) => a.s.mtimeMs - b.s.mtimeMs)
    .map(({ id, s }) => ({ id, bytes: s.size, idle: now - s.mtimeMs >= IDLE_MS }));
}

/** あと何バイト置けるか。止まった送りかけの分も数える(要る時に消す)。添えられる物の限りは、ここだけ(#1818) */
export function roomBytes(): number {
  return Math.max(0, spare() + uploads().reduce((n, u) => n + (u.idle ? u.bytes : 0), 0));
}

/** 動いている送りかけが使っている大きさ。やめた物なら、IDLE_MS の後に空く。mine は、これから添える自分の物なので数えない */
export function heldBytes(mine: string[] = []): number {
  return uploads().reduce((n, u) => n + (u.idle || mine.includes(u.id) ? 0 : u.bytes), 0);
}

/** bytes を置けるように、足りない分だけ、止まった送りかけを古い順に消す。roomBytes に入る大きさを渡す */
export function makeRoom(bytes: number): void {
  let free = spare();
  for (const u of uploads()) {
    if (bytes <= Math.max(0, free)) return;
    if (!u.idle) continue;
    dropUpload(u.id);
    free += u.bytes;
  }
}

/** これから添える自分の送りかけを、動いた事にする。止まったと見なして消さないため */
export function touchUploads(ids: string[]): void {
  const now = new Date();
  for (const id of ids) if (uploadSize(id) !== null) fs.utimesSync(at(id, "up-")!, now, now);
}

/** 送り始める。空の入れ物を作って、番号を返す */
export function newUpload(): string {
  const id = randomUUID();
  fs.writeFileSync(at(id, "up-")!, "");
  return id;
}

/** 送りかけの物が、どこまで届いているか。無ければ null */
export const uploadSize = (id: string): number | null => sizeOf(at(id, "up-"));

/**
 * 続きを書き足す。今の終わり(from)と合わない時は、書かずに今の大きさを返す(電波が切れて、同じ切れを送り直した時)。
 * 途中までしか書けなかった時は、書く前の長さに戻す
 */
export function appendUpload(id: string, from: number, data: Buffer): { ok: boolean; size: number } | null {
  const p = at(id, "up-");
  const size = sizeOf(p);
  if (p === null || size === null) return null;
  if (size !== from) return { ok: false, size };
  try {
    fs.appendFileSync(p, data);
  } catch (err) {
    fs.truncateSync(p, from);
    throw err;
  }
  return { ok: true, size: from + data.length };
}

/** 送り終えた物を、添えた物にする(名前を替えるだけ。写さない) */
export function adoptUpload(uploadId: string, fileId: string): void {
  fs.renameSync(at(uploadId, "up-")!, at(fileId)!);
}

/** コメントが断られた時に、送り終えた物に戻す(大きい物を、もう一度送らせない) */
export function returnUpload(fileId: string, uploadId: string): void {
  if (sizeOf(at(fileId)) !== null) fs.renameSync(at(fileId)!, at(uploadId, "up-")!);
}

/** 送る前に外した物の、送りかけを消す(残すと、1日の間、空きを使う) */
export function dropUpload(id: string): void {
  const p = at(id, "up-");
  if (p) fs.rmSync(p, { force: true });
}

/** 文と一緒に届いた物を、ディスクに置く */
export function saveStored(id: string, data: Buffer): void {
  fs.writeFileSync(at(id)!, data);
}

export const uploadPath = (id: string): string | null => (uploadSize(id) === null ? null : at(id, "up-"));
export const storedPath = (id: string): string | null => (sizeOf(at(id)) === null ? null : at(id));

export function saveScene(id: string, n: number, data: Buffer): void {
  fs.writeFileSync(at(id, "", `.${n}.jpg`)!, data);
}

export function readScene(id: string, n: number): Buffer | null {
  const p = Number.isInteger(n) ? at(id, "", `.${n}.jpg`) : null;
  return sizeOf(p) === null ? null : fs.readFileSync(p!);
}

/** 一部だけを読む(頭の印・zip の一覧・AI に渡す1切れ) */
export function readPart(p: string, from: number, length: number): Buffer {
  const fd = fs.openSync(p, "r");
  try {
    const buf = Buffer.alloc(length);
    let n = 0;
    while (n < length) {
      const got = fs.readSync(fd, buf, n, length - n, from + n);
      if (!got) break;
      n += got;
    }
    return buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

/** 1回に読んで送り出す大きさ */
const CHUNK = 262_144;

/**
 * 少しずつ送り出す。end は、その字も含む。
 * 動画の早送りでは、受け手が途中で切る事がよくある。Readable.toWeb は、その時に受け止められないエラーを出すので使わない
 */
export function streamPart(p: string, start: number, end: number): ReadableStream<Uint8Array> {
  let file: fs.promises.FileHandle | null = null;
  let at = start;
  let over = false;
  const finish = async () => {
    over = true;
    const f = file;
    file = null;
    await f?.close();
  };
  return new ReadableStream<Uint8Array>({
    async pull(c) {
      try {
        file ??= await fs.promises.open(p, "r");
        // 開いている間に、受け手が切っていた
        if (over) return await finish();
        const buf = Buffer.allocUnsafeSlow(Math.min(CHUNK, end - at + 1));
        const { bytesRead } = await file.read(buf, 0, buf.length, at);
        if (over) return;
        at += bytesRead;
        if (bytesRead) c.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, bytesRead));
        if (!bytesRead || at > end) {
          await finish();
          c.close();
        }
      } catch (err) {
        // 切られた後の読みそこねは、誰も待っていない
        if (over) return;
        await finish();
        throw err;
      }
    },
    cancel: finish,
  });
}

const owner = (file: string) => file.replace(/\.\d+\.jpg$/, "");

/** 添えた物を、場面の絵ごと消す */
export function dropStored(ids: string[]): void {
  if (!ids.length) return;
  for (const f of fs.readdirSync(dir())) if (ids.includes(owner(f))) fs.rmSync(path.join(dir(), f), { force: true });
}

/** 送りかけのまま1日たった物と、データベースに持ち主のいない物を消す。消した数を返す */
export function sweepStore(owned: Set<string>, now = Date.now()): number {
  let n = 0;
  for (const f of fs.readdirSync(dir())) {
    if (owned.has(owner(f))) continue;
    const p = path.join(dir(), f);
    if (now - fs.statSync(p).mtimeMs < STALE_MS) continue;
    fs.rmSync(p, { force: true });
    n++;
  }
  return n;
}

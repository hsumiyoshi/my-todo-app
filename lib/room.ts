import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { FILE_KEEP_DAYS, roomShort, sizeLabel } from "./fileRules";
import { heldBytes, makeRoom, roomBytes, touchUploads } from "./fileStore";
import { ValidationError } from "./tasks";

const OLD_ONES_GO = `片付いたタスクの写真とファイルは、${FILE_KEEP_DAYS}日たつと消えて空きます`;

/**
 * ディスクの空きに入るかを確かめる(#1818)。添えられる物の限りは、ここだけ。
 * データベースも同じディスクにあるので、データベースに置く物も、ディスクに置く物も、ここで見る。
 * mine は、一緒に添える、先に送った物の番号。止まった送りかけとして消さない
 */
export function assertRoom(bytes: number, mine: string[] = []): void {
  touchUploads(mine);
  const no = roomShort(bytes, roomBytes(), undefined, heldBytes(mine));
  if (no) throw new ValidationError(`${no}。${OLD_ONES_GO}`);
  makeRoom(bytes);
}

/** 送っている途中の1切れが入るかを確かめる。bytes は1切れの大きさなので、文には出さない */
export function assertPieceRoom(bytes: number, id: string): void {
  touchUploads([id]);
  const room = roomBytes();
  if (bytes > room) throw new ValidationError(`送っている途中で、サーバーの空きが足りなくなりました(空き ${sizeLabel(room)})。いくつか外してください。${OLD_ONES_GO}`);
  makeRoom(bytes);
}

/** データベースに置いた、写真とファイルの合計。ディスクに置いた物は、行の data が空なので入らない */
export function dbMediaBytes(): number {
  return getDb().get<{ n: number }>(
    sql`SELECT (SELECT coalesce(sum(length(data)), 0) FROM attachments) + (SELECT coalesce(sum(length(data)), 0) FROM task_files) + (SELECT coalesce(sum(length(data)), 0) FROM chat_images) + (SELECT coalesce(sum(length(data)), 0) FROM chat_files) AS n`
  )!.n;
}

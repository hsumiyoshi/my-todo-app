import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { Encrypter } from "age-encryption";
import { sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { track } from "@/lib/security";

export const dynamic = "force-dynamic";

/**
 * 暗号化したバックアップ(#329)。データベースを丸ごと写し、age の公開鍵(BACKUP_AGE_RECIPIENT)で暗号にして返す。
 * 秘密鍵はハルキの手元だけにあり、アプリにも GitHub にも置かない。fly の外(GitHub Actions)へ週1回控える
 * 呼べるのは用途「backup」か「full」の鍵と、ハルキのログイン
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const recipient = process.env.BACKUP_AGE_RECIPIENT;
  if (!recipient) return NextResponse.json({ error: "BACKUP_AGE_RECIPIENT is not set" }, { status: 503 });
  // 公開鍵が壊れていたら、写しを作る前に断る(暗号にしていない写しを残さない)
  const e = new Encrypter();
  try {
    e.addRecipient(recipient);
  } catch {
    return NextResponse.json({ error: "BACKUP_AGE_RECIPIENT is invalid" }, { status: 503 });
  }
  const tmp = path.join(os.tmpdir(), `todo-backup-${randomUUID()}.db`);
  // 送り終えたら(途中で切れても、失敗しても)写しを消す
  const cleanup = () => fs.rm(tmp, { force: true }, () => {});
  let encrypted: ReadableStream<Uint8Array>;
  try {
    // VACUUM INTO は、書き込み中でも整った写しを作る(パスはこちらで作るので、外の文字は入らない)
    getDb().run(sql.raw(`VACUUM INTO '${tmp}'`));
    encrypted = await e.encrypt(Readable.toWeb(fs.createReadStream(tmp)) as ReadableStream<Uint8Array>);
  } catch (err) {
    cleanup();
    throw err;
  }
  const body = encrypted.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ flush: cleanup }));
  setTimeout(cleanup, 15 * 60_000).unref();
  track("backup", { headers: req.headers, actor });
  const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
  return new NextResponse(body, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="todo-${day}.db.age"`,
      "Cache-Control": "no-store",
    },
  });
}

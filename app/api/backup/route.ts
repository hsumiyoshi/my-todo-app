import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createGzip } from "node:zlib";
import { Readable } from "node:stream";
import { Encrypter } from "age-encryption";
import { sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { track } from "@/lib/security";
import { copyKeptInto } from "@/lib/voice/store";
import { scrubChatSecrets } from "@/lib/chat/settings";

export const dynamic = "force-dynamic";

/**
 * 暗号化したバックアップ(#329)。データベースを丸ごと写し、age の公開鍵(BACKUP_AGE_RECIPIENT)で暗号にして返す。
 * 暗号にした後は縮まないので、先に gzip で縮める(#1818。控えの置き場は500MBで、縮めないと8回分が入らない)。
 * 秘密鍵はハルキの手元だけにあり、アプリにも GitHub にも置かない。fly の外(GitHub Actions)へ週1回控える
 * 呼べるのは用途「backup」か「full」の鍵と、ハルキのログイン。
 * 聞き取り(#398)の会話は、人間が「残す」にした物だけを写しに足す(voice_kept_* の表。動いている todo.db には足さない)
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
  let body: ReadableStream<Uint8Array>;
  let kept = "error";
  try {
    // VACUUM INTO は、書き込み中でも整った写しを作る(パスはこちらで作るので、外の文字は入らない)
    getDb().run(sql.raw(`VACUUM INTO '${tmp}'`));
    // 受付のチャットの鍵(#1156)は写さない。消せなければ、写しを送らずに止める
    scrubChatSecrets(tmp);
    // 残す会話が足せなくても、タスクの台帳のバックアップは止めない(足せたかは見出しで返す)
    try {
      kept = String(copyKeptInto(tmp));
    } catch (err) {
      console.error("backup: voice kept copy failed", err);
    }
    // 開いたまま名前を消す。送り終えても、途中で切れても、止まっても、写しはディスクに残らない
    const fd = fs.openSync(tmp, "r");
    fs.rmSync(tmp, { force: true });
    const copy = fs.createReadStream("", { fd });
    const gz = createGzip();
    // pipe は、読みそこねを次へ伝えない。伝えないと、途中までの控えが「できた」事になる。受け手が切った時は、読むのも止める
    copy.on("error", (err) => gz.destroy(err));
    gz.on("close", () => copy.destroy());
    body = await e.encrypt(Readable.toWeb(copy.pipe(gz)) as ReadableStream<Uint8Array>);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  track("backup", { headers: req.headers, actor });
  const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
  return new NextResponse(body, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="todo-${day}.db.gz.age"`,
      "Cache-Control": "no-store",
      "X-Voice-Kept": kept,
    },
  });
}

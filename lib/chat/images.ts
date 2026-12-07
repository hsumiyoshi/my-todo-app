/**
 * 受付のチャットに添える写真(#1177)。人間は「受付チャットに画像を添付できるようにする」と頼んだ。
 *
 * - 写真は、頼む欄と返信の写真(#427)と同じく、画面で縮めてから本文と一緒に1回で送る(components/PhotoPicks.tsx)
 * - 写真は chat_images に置き、発言の content には {"type":"chat_image","id"} だけを置く。
 *   API に送る時に、画像(base64)へ広げる。発言の JSON を軽く保ち、画面で読む時に画像を読まない
 * - 人間が自分の発言を「タスクにする」と、その写真をタスクに写す。受付の札は、受付が
 *   「写真から読んだ用事」と印を付けた札(with_photos)だけに写す
 * - 閉じてから30日たった話の写真は消す(タスクに写した写真は、タスクの写真の決まりで残る)
 */
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { addAttachments, attachmentNote, typedImages, type CaptureImage } from "../attachments";

/** 閉じた話の写真を残す日数(写真の取り込みと同じ) */
export const CHAT_PHOTO_KEEP_DAYS = 30;

export interface ChatImageMeta {
  id: string;
  width: number | null;
  height: number | null;
}

/** 確かめた写真(id は発言に書くために先に振る) */
export interface ChatImageIn {
  id: string;
  mime: string;
  data: Buffer;
  width: number | null;
  height: number | null;
}

/** API の発言に置く写真の印 */
export interface ChatImageBlock {
  type: "chat_image";
  id: string;
}

const size = (v: number | null | undefined) => (Number.isFinite(v) ? Math.round(v as number) : null);

/** 写真を確かめる(画像の種類・1枚の大きさ・枚数。頼む欄の写真と同じ決まり)。残す前に呼ぶ */
export function checkChatImages(images: CaptureImage[]): ChatImageIn[] {
  return typedImages(images).map((img) => ({ id: randomUUID(), mime: img.mime, data: img.data, width: size(img.width), height: size(img.height) }));
}

export const imageBlocks = (images: ChatImageIn[]): ChatImageBlock[] => images.map((img) => ({ type: "chat_image", id: img.id }));

/** 発言に写真を付けて残す。発言を足すのと同じ処理の中で呼ぶ */
export function saveChatImages(messageId: number, images: ChatImageIn[], now = new Date()): void {
  const db = getDb();
  const at = now.toISOString();
  images.forEach((img, i) => {
    db.run(sql`INSERT INTO chat_images (id, message_id, position, mime, width, height, bytes, data, created_at)
      VALUES (${img.id}, ${messageId}, ${i + 1}, ${img.mime}, ${img.width}, ${img.height}, ${img.data.length}, ${img.data}, ${at})`);
  });
}

/** 発言ごとの写真(画面に出す分。中身は読まない) */
export function chatImagesOf(messageIds: number[]): Map<number, ChatImageMeta[]> {
  const out = new Map<number, ChatImageMeta[]>();
  if (!messageIds.length) return out;
  const rows = getDb().all<ChatImageMeta & { message_id: number }>(
    sql`SELECT id, message_id, width, height FROM chat_images WHERE message_id IN (${sql.join(messageIds.map((id) => sql`${id}`), sql`, `)}) ORDER BY message_id, position`
  );
  for (const r of rows) out.set(r.message_id, [...(out.get(r.message_id) ?? []), { id: r.id, width: r.width, height: r.height }]);
  return out;
}

/** 写真の中身(画面が出す時に読む) */
export function chatImage(id: string): { mime: string; bytes: number; data: Buffer } | null {
  const r = getDb().get<{ mime: string; bytes: number; data: Uint8Array }>(sql`SELECT mime, bytes, data FROM chat_images WHERE id = ${id}`);
  return r ? { mime: r.mime, bytes: r.bytes, data: Buffer.from(r.data) } : null;
}

/** 消した写真の代わりに送る文 */
export const GONE_PHOTO = "(人間が添えた写真。日がたったので消しました)";

/**
 * 発言の写真の印を、API に送る画像へ広げる。消した写真は、決まった文に置き換える
 * (同じ写真は毎回同じ文字になるので、キャッシュはそのまま効く)
 */
export function expandImages(content: unknown[]): unknown[] {
  const ids = content.filter((b): b is ChatImageBlock => (b as { type?: string } | null)?.type === "chat_image").map((b) => b.id);
  if (!ids.length) return content;
  const rows = getDb().all<{ id: string; mime: string; data: Uint8Array }>(
    sql`SELECT id, mime, data FROM chat_images WHERE id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  return content.map((b) => {
    if ((b as { type?: string } | null)?.type !== "chat_image") return b;
    const r = byId.get((b as ChatImageBlock).id);
    if (!r) return { type: "text", text: GONE_PHOTO };
    return { type: "image", source: { type: "base64", media_type: r.mime, data: Buffer.from(r.data).toString("base64") } };
  });
}

/** この話で、いちばん新しい「写真を添えた人間の発言」。受付が札に写真を付ける時の元 */
export function latestPhotoMessage(convId: number): number | null {
  const r = getDb().get<{ id: number }>(
    sql`SELECT m.id FROM chat_messages m WHERE m.conversation_id = ${convId} AND m.role = 'user'
      AND EXISTS (SELECT 1 FROM chat_images i WHERE i.message_id = m.id) ORDER BY m.id DESC LIMIT 1`
  );
  return r?.id ?? null;
}

/** 発言の写真の数 */
export function photoCount(messageId: number | null): number {
  if (!messageId) return 0;
  return getDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM chat_images WHERE message_id = ${messageId}`)?.n ?? 0;
}

/** 作るタスクの説明に足す、写真の1行(AI は get_attachments で読む)。写真が無ければ空 */
export const photoNote = (messageId: number | null) => attachmentNote(photoCount(messageId), 1);

/** 発言の写真を、作ったタスクに写す。写した数を返す */
export function copyChatImagesToTask(messageId: number | null, taskId: string): number {
  if (!messageId) return 0;
  const rows = getDb().all<{ data: Uint8Array; width: number | null; height: number | null }>(
    sql`SELECT data, width, height FROM chat_images WHERE message_id = ${messageId} ORDER BY position`
  );
  if (!rows.length) return 0;
  addAttachments(
    taskId,
    rows.map((r) => ({ data: Buffer.from(r.data), width: r.width, height: r.height })),
    "human"
  );
  return rows.length;
}

/** 閉じてから days 日たった話の写真を消す。消した数を返す */
export function purgeChatImages(now = Date.now(), days = CHAT_PHOTO_KEEP_DAYS): number {
  const before = new Date(now - days * 86_400_000).toISOString();
  const r = getDb().run(
    sql`DELETE FROM chat_images WHERE message_id IN (
      SELECT m.id FROM chat_messages m JOIN chat_conversations c ON c.id = m.conversation_id
      WHERE c.closed_at IS NOT NULL AND c.closed_at < ${before})`
  );
  return r.changes;
}

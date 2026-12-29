/**
 * 秘書の窓の発言に添える、PDF と文字のファイル(#1794)。写真(lib/chat/images.ts)と同じ作りにする。
 *
 * - 中身は chat_files に置き、発言の content には {"type":"chat_file","id","name"} だけを置く。API に送る時に、書類(document)へ広げる
 * - 秘書は、前の発言のファイルも話すたびに読み直す。長いファイルは費用がかさみ、話の長さの上限にも当たるので、
 *   送る前に Claude に長さを数えてもらい(費用はかからない)、CHAT_FILE_TOKENS を超える物は断る
 * - Claude が受け付けない PDF(パスワード付き・壊れた物)が話に残ると、続きの発言が毎回断られる。数える時に分かるので、残す前に断る
 * - 人間が発言を「タスクにする」と、ファイルもタスクに写す。秘書の札は、with_attachments の札だけに写す
 * - 閉じてから30日たった話のファイルは消す(タスクに写した物は、タスクの決まりで残る)
 */
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { chatRefusal, chatTooBig, chatTooMany, fileNote, type FileKind } from "../fileRules";
import { addFiles, checkedFiles, decodeText, type NewFile } from "../files";
import { assertRoom } from "../room";
import { ValidationError } from "../tasks";
import { pdfMark } from "./fileBody";
import { CHAT_PHOTO_KEEP_DAYS } from "./images";

/** 1回の発言に添えられるファイルの長さ(トークン)。文字だけなら約6万字、PDF なら15〜30ページほど。長い話の上限(120,000)の半分にして、続きを話せるようにする */
export const CHAT_FILE_TOKENS = 60_000;
/** 1つの話に置けるファイルの大きさ。話すたびに全部を送るので、超える時は新しい話にする(サーバーのメモリのため) */
export const CHAT_FILE_BYTES = 20_000_000;

export interface ChatFileMeta {
  id: string;
  name: string;
  kind: FileKind;
  bytes: number;
}

/** 確かめたファイル(id は発言に書くために先に振る) */
export interface ChatFileIn extends ChatFileMeta {
  data: Buffer;
}

interface ChatFileBlock {
  type: "chat_file";
  id: string;
  /** 中身を消した後も、何のファイルだったかを秘書が分かるように */
  name: string;
}

/** ファイルを確かめる(種類・1つの大きさ・数・合わせた大きさ・置き場所の空き)。残す前に呼ぶ */
export function checkChatFiles(files: NewFile[]): ChatFileIn[] {
  for (const f of files) {
    const no = chatRefusal(f.name, f.data.length);
    if (no) throw new ValidationError(no);
  }
  const many = chatTooMany(files.map((f) => ({ name: f.name, bytes: f.data.length })));
  if (many) throw new ValidationError(many);
  assertRoom(files.reduce((n, f) => n + f.data.length, 0));
  const typed = checkedFiles(files);
  // 名前が .txt でも中身が PDF の物がある。大きさは、中身の種類で見直す
  const big = typed.map((f) => chatTooBig(f.name, f.kind, f.data.length)).find((r) => r);
  if (big) throw new ValidationError(big);
  return typed.map((f) => ({ id: randomUUID(), name: f.name, kind: f.kind, bytes: f.data.length, data: f.data }));
}

export const chatFileBlocks = (files: ChatFileIn[]): ChatFileBlock[] => files.map((f) => ({ type: "chat_file", id: f.id, name: f.name }));

/** API に送る形。PDF の中身は、送る直前に差し込む(lib/chat/fileBody.ts)。同じファイルは毎回同じ文字になるので、キャッシュが効く */
export function documentBlock(f: { id: string; name: string; kind: string; data: Buffer | null }): Record<string, unknown> {
  const source =
    f.kind === "pdf" ? { type: "base64", media_type: "application/pdf", data: pdfMark(f.id) } : { type: "text", media_type: "text/plain", data: (f.data && decodeText(f.data)) ?? "" };
  return { type: "document", title: f.name, source };
}

/** 発言にファイルを付けて残す。発言を足すのと同じ処理の中で呼ぶ */
export function saveChatFiles(messageId: number, files: ChatFileIn[], now = new Date()): void {
  const at = now.toISOString();
  files.forEach((f, i) => {
    getDb().run(sql`INSERT INTO chat_files (id, message_id, position, name, kind, bytes, created_at, data)
      VALUES (${f.id}, ${messageId}, ${i + 1}, ${f.name}, ${f.kind}, ${f.bytes}, ${at}, ${f.data})`);
  });
}

/** 発言ごとのファイル(画面に出す分。中身は読まない) */
export function chatFilesOf(messageIds: number[]): Map<number, ChatFileMeta[]> {
  const out = new Map<number, ChatFileMeta[]>();
  if (!messageIds.length) return out;
  const rows = getDb().all<ChatFileMeta & { message_id: number }>(
    sql`SELECT id, message_id, name, kind, bytes FROM chat_files WHERE message_id IN (${sql.join(messageIds.map((id) => sql`${id}`), sql`, `)}) ORDER BY message_id, position`
  );
  for (const { message_id, ...f } of rows) out.set(message_id, [...(out.get(message_id) ?? []), f]);
  return out;
}

/** 1つを開く */
export function chatFile(id: string): ChatFileIn | null {
  const r = getDb().get<ChatFileMeta & { data: Uint8Array }>(sql`SELECT id, name, kind, bytes, data FROM chat_files WHERE id = ${id}`);
  return r ? { ...r, data: Buffer.from(r.data) } : null;
}

const without = (name: string, why: string) => ({ type: "text", text: `(人間が添えたファイル「${name}」。${why})` });

/** 発言のファイルの印を、API に送る書類へ広げる。消した物・Claude が受け付けなかった物は、名前だけの文にする */
export function expandFiles(content: unknown[]): unknown[] {
  return content.map((b) => {
    if ((b as { type?: string } | null)?.type !== "chat_file") return b;
    const { id, name } = b as ChatFileBlock;
    const r = getDb().get<{ name: string; kind: string; data: Uint8Array | null }>(sql`SELECT name, kind, CASE WHEN kind = 'pdf' THEN NULL ELSE data END AS data FROM chat_files WHERE id = ${id} AND readable = 1`);
    if (r) return documentBlock({ id, ...r, data: r.data && Buffer.from(r.data) });
    return without(name, getDb().get(sql`SELECT 1 FROM chat_files WHERE id = ${id}`) ? "中身を読めませんでした" : "日がたったので消しました");
  });
}

/** Claude が受け付けなかった発言のファイルに、印を付ける。次からは名前だけを送る */
export function markUnreadable(messageId: number): void {
  getDb().run(sql`UPDATE chat_files SET readable = 0 WHERE message_id = ${messageId}`);
}

/** この話に置いてあるファイルの大きさ */
export function conversationFileBytes(convId: number): number {
  return getDb().get<{ n: number }>(sql`SELECT coalesce(sum(f.bytes), 0) AS n FROM chat_files f JOIN chat_messages m ON m.id = f.message_id WHERE m.conversation_id = ${convId}`)?.n ?? 0;
}

/** この話で、いちばん新しい「写真かファイルを添えた人間の発言」。秘書が札に付ける時の元 */
export function latestAttachedMessage(convId: number): number | null {
  const r = getDb().get<{ id: number }>(
    sql`SELECT m.id FROM chat_messages m WHERE m.conversation_id = ${convId} AND m.role = 'user'
      AND (EXISTS (SELECT 1 FROM chat_images i WHERE i.message_id = m.id) OR EXISTS (SELECT 1 FROM chat_files f WHERE f.message_id = m.id)) ORDER BY m.id DESC LIMIT 1`
  );
  return r?.id ?? null;
}

const namesOf = (messageId: number | null): string[] => (messageId ? (chatFilesOf([messageId]).get(messageId) ?? []).map((f) => f.name) : []);

export const chatFileCount = (messageId: number | null): number => namesOf(messageId).length;

/** 作るタスクの説明に足す、ファイルの1行(AI は get_files で読む)。ファイルが無ければ空 */
export const chatFileNote = (messageId: number | null): string => fileNote(namesOf(messageId), 1);

/** 発言のファイルを、作ったタスクに写す */
export function copyChatFilesToTask(messageId: number | null, taskId: string): void {
  if (!messageId) return;
  const rows = getDb().all<{ name: string; data: Uint8Array }>(sql`SELECT name, data FROM chat_files WHERE message_id = ${messageId} ORDER BY position`);
  if (rows.length) addFiles(taskId, rows.map((r) => ({ name: r.name, data: Buffer.from(r.data) })), "human");
}

/** 閉じてから days 日たった話のファイルを消す。消した数を返す */
export function purgeChatFiles(now = Date.now(), days = CHAT_PHOTO_KEEP_DAYS): number {
  const before = new Date(now - days * 86_400_000).toISOString();
  return getDb().run(
    sql`DELETE FROM chat_files WHERE message_id IN (
      SELECT m.id FROM chat_messages m JOIN chat_conversations c ON c.id = m.conversation_id
      WHERE c.closed_at IS NOT NULL AND c.closed_at < ${before})`
  ).changes;
}

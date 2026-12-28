/**
 * PDF の中身を、Claude に送る直前に本文へ差し込む(#1794)。
 *
 * SDK は、送る本文を1本の長い文字にまとめる。PDF を入れたままだと、同じ中身がメモリに何重にも並び(10MB の PDF で約80MB)、
 * 話すたびに積み重なって、メモリ 512MB のサーバーが止まった(測って分かった)。
 * そこで、発言には短い印だけを入れておき、送る時に、中身を少しずつ base64 にして流す。Claude に届く本文は、印を使わない時と同じになる
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";

const MARK = "chat-file:";
/**
 * 差し込む所の印。PDF の書類の形をした所だけを見る。人間や秘書の文に同じ字があっても、JSON の中では " の前に \ が付くので、取り違えない。
 * 印だけを書いた文字のファイルも、種類が違うので取り違えない
 */
const HEAD = '"media_type":"application/pdf","data":"';
const PLACE = /"media_type":"application\/pdf","data":"chat-file:([0-9a-f-]{36})"/g;
/** base64 は3の倍数で区切る(途中に = を挟まないため) */
const PIECE = 1_500_000;

export const pdfMark = (id: string): string => MARK + id;

/** まだデータベースに残していないファイル(長さを数えている間だけ) */
const held = new Map<string, Buffer>();

/** f の間だけ、残していないファイルを送れるようにする */
export async function holding<T>(id: string, data: Buffer, f: () => Promise<T>): Promise<T> {
  held.set(id, data);
  try {
    return await f();
  } finally {
    held.delete(id);
  }
}

const sizeOf = (id: string): number | undefined => held.get(id)?.length ?? getDb().get<{ n: number }>(sql`SELECT length(data) AS n FROM chat_files WHERE id = ${id}`)?.n;

function pieceOf(id: string, at: number): Buffer {
  const kept = held.get(id);
  if (kept) return kept.subarray(at, at + PIECE);
  const r = getDb().get<{ d: Uint8Array }>(sql`SELECT substr(data, ${at + 1}, ${PIECE}) AS d FROM chat_files WHERE id = ${id}`);
  if (!r) throw new Error(`chat file is gone: ${id}`);
  return Buffer.from(r.d);
}

/** 印のある本文を、文字の所と PDF の所に分ける。length は、中身を差し込んだ後の大きさ(バイト) */
export function bodyWithPdfs(body: string): { length: number; chunks: () => Generator<Buffer> } | null {
  const parts: ({ text: Buffer } | { id: string; size: number })[] = [];
  let from = 0;
  for (const m of body.matchAll(PLACE)) {
    const at = m.index + HEAD.length;
    const size = sizeOf(m[1]);
    if (size === undefined) throw new Error(`chat file is gone: ${m[1]}`);
    parts.push({ text: Buffer.from(body.slice(from, at)) }, { id: m[1], size });
    from = at + MARK.length + m[1].length;
  }
  if (!parts.length) return null;
  parts.push({ text: Buffer.from(body.slice(from)) });
  return {
    length: parts.reduce((n, p) => n + ("text" in p ? p.text.length : Math.ceil(p.size / 3) * 4), 0),
    *chunks() {
      for (const p of parts) {
        if ("text" in p) yield p.text;
        else for (let at = 0; at < p.size; at += PIECE) yield Buffer.from(pieceOf(p.id, at).toString("base64"), "latin1");
      }
    },
  };
}

/** SDK に渡す fetch。PDF のある本文は、少しずつ作りながら送る。大きさを先に知らせるので、受ける側にはふつうの本文に見える */
export const fetchWithPdfs = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const body = typeof init?.body === "string" ? bodyWithPdfs(init.body) : null;
  if (!body) return fetch(url, init);
  const headers = new Headers(init!.headers);
  headers.set("content-length", String(body.length));
  const chunks = body.chunks();
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(c) {
        const next = chunks.next();
        if (next.done) c.close();
        else c.enqueue(next.value);
      },
    },
    { highWaterMark: 0 }
  );
  return fetch(url, { ...init, headers, body: stream, duplex: "half" } as RequestInit);
};

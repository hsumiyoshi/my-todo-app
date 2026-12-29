import type { NextRequest } from "next/server";
import type { CaptureImage } from "./attachments";
import type { BigFile, NewFile } from "./files";
import { ValidationError } from "./tasks";

/** 1回の送りの大きさの上限。写真8枚(24MB)とファイル(20MB)に、少し余りを足した。メモリに載せる前に断る。動画や zip は、先に少しずつ送る(#1794) */
export const MAX_FORM_BYTES = 46_000_000;

/**
 * 頼む欄・返信に写真を添えた送り(#427)を読む。multipart/form-data で、
 * images(写真。複数)・sizes(各写真の "幅x高さ")・files(PDF と文字のファイル。#1794)と、本文の欄を送る。
 * 動画や zip は、先に送り終えた物の番号を uploads(JSON の並び。1つに id・name・bytes・seconds・at)で送る。
 * 動画の場面の絵は scenes-0・scenes-1…(uploads の何番目か)に入れ、at(秒の並び)と同じ順に並べる。
 * multipart でなければ null(ふつうの JSON の送り)
 */
export async function readPhotoForm(req: NextRequest): Promise<{ form: FormData; images: CaptureImage[]; files: NewFile[]; big: BigFile[] } | null> {
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data")) return null;
  if (Number(req.headers.get("content-length") ?? 0) > MAX_FORM_BYTES) throw new ValidationError("送る物が大きすぎます。いくつかに分けて送ってください");
  const form = await req.formData();
  // multipart で送ると、ブラウザが文の改行を CRLF に替える。JSON の送りと同じ LF に戻す(#1811。選択肢を選んだ答えの見分けが、1行目の終わりで外れた)
  for (const [key, v] of [...form.entries()]) if (typeof v === "string" && v.includes("\r\n")) form.set(key, v.replace(/\r\n/g, "\n"));
  const pick = (key: string) => form.getAll(key).filter((f): f is File => typeof f === "object" && f !== null && "arrayBuffer" in f);
  const sizes = form.getAll("sizes").map((s) => String(s).split("x").map(Number));
  const images = await Promise.all(
    pick("images").map(async (f, i) => ({ data: Buffer.from(await f.arrayBuffer()), width: sizes[i]?.[0], height: sizes[i]?.[1] }))
  );
  const files = await Promise.all(pick("files").map(async (f) => ({ name: f.name, data: Buffer.from(await f.arrayBuffer()) })));
  const uploads = parseUploads(form.get("uploads"));
  const big = await Promise.all(
    uploads.map(async ({ at, ...u }, i) => ({
      ...u,
      scenes: await Promise.all(pick(`scenes-${i}`).map(async (f, n) => ({ at: Number(at?.[n]), data: Buffer.from(await f.arrayBuffer()) }))),
    }))
  );
  return { form, images, files, big };
}

function parseUploads(raw: FormDataEntryValue | null): { id: string; name: string; bytes: number; seconds?: number; at?: unknown[] }[] {
  if (raw === null) return [];
  let list: unknown;
  try {
    list = JSON.parse(String(raw));
  } catch {
    list = null;
  }
  const ok = (u: unknown): u is Record<string, unknown> => typeof u === "object" && u !== null && typeof (u as Record<string, unknown>).id === "string" && typeof (u as Record<string, unknown>).name === "string" && typeof (u as Record<string, unknown>).bytes === "number";
  if (!Array.isArray(list) || !list.every(ok)) throw new ValidationError("送ったファイルの一覧を読めませんでした");
  return list.map((u) => ({ id: String(u.id), name: String(u.name), bytes: Number(u.bytes), ...(typeof u.seconds === "number" ? { seconds: u.seconds } : {}), ...(Array.isArray(u.at) ? { at: u.at } : {}) }));
}

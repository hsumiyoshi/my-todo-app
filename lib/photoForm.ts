import type { NextRequest } from "next/server";
import type { CaptureImage, PhotoUpload } from "./attachments";
import { INLINE_BYTES } from "./fileRules";
import type { BigFile, NewFile } from "./files";
import { ValidationError } from "./tasks";

/**
 * 1回の送りの大きさ。全部を一度にメモリへ載せるので、載せる前に断る。
 * 画面は、これを超える分を先に少しずつ送る(#1794・#1818)ので、人間が選べる大きさの上限にはならない
 */
export const MAX_FORM_BYTES = INLINE_BYTES.files + INLINE_BYTES.photos + INLINE_BYTES.scenes + 2_000_000;

/**
 * 頼む欄・返信に写真を添えた送り(#427)を読む。multipart/form-data で、
 * images(写真。複数)・sizes(各写真の "幅x高さ")・files(PDF と文字のファイル。#1794)と、本文の欄を送る。
 * 動画や zip は、先に送り終えた物の番号を uploads(JSON の並び。1つに id・name・bytes・seconds・at)で送る。
 * 写真も、多い時は超えた分を先に送り、番号を photoUploads(JSON の並び。1つに id・bytes・width・height)で送る。
 * 動画の場面の絵は scenes-0・scenes-1…(uploads の何番目か)に入れ、at(秒の並び)と同じ順に並べる。
 * multipart でなければ null(ふつうの JSON の送り)
 */
export async function readPhotoForm(req: NextRequest): Promise<{ form: FormData; images: CaptureImage[]; photoUploads: PhotoUpload[]; files: NewFile[]; big: BigFile[] } | null> {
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
  const photoUploads = parsePhotoUploads(form.get("photoUploads"));
  const big = await Promise.all(
    uploads.map(async ({ at, ...u }, i) => ({
      ...u,
      scenes: await Promise.all(pick(`scenes-${i}`).map(async (f, n) => ({ at: Number(at?.[n]), data: Buffer.from(await f.arrayBuffer()) }))),
    }))
  );
  return { form, images, photoUploads, files, big };
}

/** 先に送った物の一覧。1つでも番号と大きさの無い物があれば、全部を断る */
function parseList(raw: FormDataEntryValue | null, what: string): Record<string, unknown>[] {
  if (raw === null) return [];
  let list: unknown;
  try {
    list = JSON.parse(String(raw));
  } catch {
    list = null;
  }
  const ok = (u: unknown): u is Record<string, unknown> => typeof u === "object" && u !== null && typeof (u as Record<string, unknown>).id === "string" && typeof (u as Record<string, unknown>).bytes === "number";
  if (!Array.isArray(list) || !list.every(ok)) throw new ValidationError(`送った${what}の一覧を読めませんでした`);
  return list;
}

function parsePhotoUploads(raw: FormDataEntryValue | null): PhotoUpload[] {
  return parseList(raw, "写真").map((u) => ({ id: String(u.id), bytes: Number(u.bytes), width: Number(u.width), height: Number(u.height) }));
}

function parseUploads(raw: FormDataEntryValue | null): { id: string; name: string; bytes: number; seconds?: number; at?: unknown[] }[] {
  return parseList(raw, "ファイル").map((u) => ({ id: String(u.id), name: String(u.name ?? ""), bytes: Number(u.bytes), ...(typeof u.seconds === "number" ? { seconds: u.seconds } : {}), ...(Array.isArray(u.at) ? { at: u.at } : {}) }));
}

import type { NextRequest } from "next/server";
import type { CaptureImage } from "./attachments";
import type { NewFile } from "./files";
import { ValidationError } from "./tasks";

/** 1回の送りの大きさの上限。写真8枚(24MB)とファイル(20MB)に、少し余りを足した。メモリに載せる前に断る */
export const MAX_FORM_BYTES = 46_000_000;

/**
 * 頼む欄・返信に写真を添えた送り(#427)を読む。multipart/form-data で、
 * images(写真。複数)・sizes(各写真の "幅x高さ")・files(PDF と文字のファイル。#1794)と、本文の欄を送る。
 * multipart でなければ null(ふつうの JSON の送り)
 */
export async function readPhotoForm(req: NextRequest): Promise<{ form: FormData; images: CaptureImage[]; files: NewFile[] } | null> {
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data")) return null;
  if (Number(req.headers.get("content-length") ?? 0) > MAX_FORM_BYTES) throw new ValidationError("送る物が大きすぎます。いくつかに分けて送ってください");
  const form = await req.formData();
  const pick = (key: string) => form.getAll(key).filter((f): f is File => typeof f === "object" && f !== null && "arrayBuffer" in f);
  const sizes = form.getAll("sizes").map((s) => String(s).split("x").map(Number));
  const images = await Promise.all(
    pick("images").map(async (f, i) => ({ data: Buffer.from(await f.arrayBuffer()), width: sizes[i]?.[0], height: sizes[i]?.[1] }))
  );
  const files = await Promise.all(pick("files").map(async (f) => ({ name: f.name, data: Buffer.from(await f.arrayBuffer()) })));
  return { form, images, files };
}

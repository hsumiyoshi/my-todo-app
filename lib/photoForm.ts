import type { NextRequest } from "next/server";
import type { CaptureImage } from "./attachments";

/**
 * 頼む欄・返信に写真を添えた送り(#427)を読む。multipart/form-data で、
 * images(写真。複数)・sizes(各写真の "幅x高さ")と、本文の欄を送る。
 * multipart でなければ null(ふつうの JSON の送り)
 */
export async function readPhotoForm(req: NextRequest): Promise<{ form: FormData; images: CaptureImage[] } | null> {
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data")) return null;
  const form = await req.formData();
  const files = form.getAll("images").filter((f): f is File => typeof f === "object" && f !== null && "arrayBuffer" in f);
  const sizes = form.getAll("sizes").map((s) => String(s).split("x").map(Number));
  const images = await Promise.all(
    files.map(async (f, i) => ({ data: Buffer.from(await f.arrayBuffer()), width: sizes[i]?.[0], height: sizes[i]?.[1] }))
  );
  return { form, images };
}

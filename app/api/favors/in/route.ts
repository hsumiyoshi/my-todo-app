import { NextRequest, NextResponse } from "next/server";
import { sniffImage, type CaptureImage } from "@/lib/attachments";
import { addItems, addMark, favorKeyMatches, MARK_WAIT_MIN, noteFavorOk, noteFavorRefused, redoIds } from "@/lib/favor/store";
import { favorSoon } from "@/lib/favor/soon";
import { ValidationError } from "@/lib/tasks";

export const dynamic = "force-dynamic";

/** 1回の送りの上限(バイト)。写真は1枚3MBまでなので、数枚を一緒に送れる */
const MAX_BODY = 12_000_000;

const keyOf = (req: NextRequest): string | null => req.headers.get("x-favor-key") ?? /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1] ?? null;

/** ショートカットは、断られた事を自分では知らせない。返事の文を、そのまま通知に出す形にする */
const say = (text: string, status = 200) => new NextResponse(text, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
function refuse(status: number, reason: string) {
  noteFavorRefused(reason);
  return say(`渡せませんでした: ${reason}`, status);
}

interface Given {
  text: string;
  mark: string;
  images: CaptureImage[];
}

/** 中身から、写真か文かを決める(ショートカットが付ける種類の名前は信じない) */
function take(out: Given, data: Buffer): void {
  if (!data.length) return;
  if (sniffImage(data)) {
    out.images.push({ data });
    return;
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    throw new ValidationError("文字か写真(JPEG・PNG)だけを渡せます。写真は「イメージを変換」で JPEG にしてください");
  }
  // 書式付きの文(RTF)は、記号だらけに見えるので受けない
  if (text.startsWith("{\\rtf")) throw new ValidationError("書式の付いた文は読めません。ショートカットに「入力からテキストを取得」を足してください");
  out.text = [out.text, text].filter(Boolean).join("\n");
}

async function read(req: NextRequest): Promise<Given> {
  const out: Given = { text: "", mark: "", images: [] };
  const type = (req.headers.get("content-type") ?? "").toLowerCase();
  if (type.startsWith("multipart/form-data") || type.startsWith("application/x-www-form-urlencoded")) {
    for (const [key, v] of (await req.formData()).entries()) {
      if (typeof v !== "string") take(out, Buffer.from(await v.arrayBuffer()));
      else if (key === "mark") out.mark = v;
      else take(out, Buffer.from(v));
    }
    return out;
  }
  const data = Buffer.from(await req.arrayBuffer());
  if (type.startsWith("application/json")) {
    let j: { text?: unknown; mark?: unknown } | null = null;
    try {
      j = JSON.parse(data.toString("utf-8"));
    } catch {
      throw new ValidationError("JSON が読めません");
    }
    out.text = typeof j?.text === "string" ? j.text : "";
    out.mark = typeof j?.mark === "string" ? j.mark : "";
    return out;
  }
  take(out, data);
  return out;
}

/**
 * 頼み事(#1826)の受け口。iPhone のショートカットが、鍵を見出し X-Favor-Key に入れて送る。送り方は docs/FAVORS.md。
 * - 本文がそのまま文か写真なら、1通として受ける。{ "mark": "買う" } なら、「頼まれた」の印だけを残す
 * - 送り先に ?as=screen を付けると、写真を画面の写しとして読む(頼み事だけを書き写し、写しは消す)
 * - すぐ返事をし、整えるのは後(lib/favor/soon.ts)
 * - 平文(http)の送りは、fly の上では断る(記録庫の受け口と同じ)
 */
export async function POST(req: NextRequest) {
  if (process.env.FLY_APP_NAME && req.headers.get("x-forwarded-proto") !== "https") return refuse(403, "https で送ってください");
  if (!favorKeyMatches(keyOf(req))) return refuse(401, "鍵が違います。アプリの「頼み事」の画面で写し直してください");
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return refuse(413, "大きすぎます。写真は1枚ずつ渡してください");
  try {
    const given = await read(req);
    if (given.mark) addMark(given.mark);
    const fresh = given.text || given.images.length || !given.mark ? addItems({ text: given.text, images: given.images, via: "phone", screen: req.nextUrl.searchParams.get("as") === "screen" }) : [];
    noteFavorOk();
    favorSoon();
    if (given.mark) return say(`残しました。${MARK_WAIT_MIN}分ほど後に、中身を聞きます`);
    return say(fresh.length ? "渡しました" : redoIds().length ? "同じ物を、もう受け取っています。秘書が読み直します" : "同じ物を、もう受け取っています");
  } catch (e) {
    if (e instanceof ValidationError) return refuse(400, e.message);
    noteFavorRefused("受け口の失敗");
    throw e;
  }
}

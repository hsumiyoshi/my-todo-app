import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { decodeText, getFile } from "@/lib/files";
import { isBig } from "@/lib/fileRules";
import { readScene, streamPart } from "@/lib/fileStore";
import { track } from "@/lib/security";
import { listZip } from "@/lib/zipList";

type Params = { params: Promise<{ id: string }> };

/** 画面でその場に出す長さ。長いログで画面が固まらないようにする(全部は「保存」で開く) */
const PREVIEW_CHARS = 100_000;

/**
 * タスクに添えたファイルの中身(#1794)。
 * - そのまま: PDF は PDF として、文字のファイルは必ずただの文字として返す(HTML や SVG を渡されても、画面として動かさない)
 * - ?view=text: 画面でその場に出す文字(JSON)
 * - ?download=1: 元のファイルを、元の名前で保存する
 * - ?view=zip: zip の中の名前と大きさ(JSON)。中身は広げない
 * - ?scene=1〜: 動画の場面の絵
 * 動画と音声は、その場で再生できる形で返し、頼まれた所だけを返す(Range)。iPhone は、これが無いと再生しない
 */
export async function GET(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const id = (await params).id;
  const f = getFile(id);
  if (!f) return NextResponse.json({ error: "not found" }, { status: 404 });
  // 書類なので、AI の鍵で読んだ時は残す(写真と同じ。#329)
  if (actor !== "human") track("attachment", { headers: req.headers, actor, detail: `file ${id}` });

  if (isBig(f.kind)) return big(req, f);

  if (req.nextUrl.searchParams.get("view") === "text") {
    const text = f.kind === "text" ? decodeText(f.data) : null;
    if (text === null) return NextResponse.json({ error: "文字のファイルではありません" }, { status: 400 });
    return NextResponse.json({ name: f.name, text: text.slice(0, PREVIEW_CHARS), cut: text.length > PREVIEW_CHARS }, { headers: { "Cache-Control": "private, no-store" } });
  }

  const save = req.nextUrl.searchParams.get("download") === "1";
  const body = save || f.kind === "pdf" ? f.data : Buffer.from(decodeText(f.data) ?? "", "utf8");
  return new NextResponse(new Uint8Array(body), {
    headers: {
      "Content-Type": save ? "application/octet-stream" : f.kind === "pdf" ? "application/pdf" : "text/plain; charset=utf-8",
      "Content-Length": String(body.length),
      "Content-Disposition": `${save ? "attachment" : "inline"}; filename="file"; filename*=UTF-8''${encodeName(f.name)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

type Big = NonNullable<ReturnType<typeof getFile>>;

function big(req: NextRequest, f: Big): NextResponse {
  const ask = req.nextUrl.searchParams;
  if (ask.get("scene") !== null) {
    const img = f.kind === "video" ? readScene(f.id, Number(ask.get("scene"))) : null;
    if (!img) return NextResponse.json({ error: "not found" }, { status: 404 });
    return new NextResponse(new Uint8Array(img), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=86400, immutable", "X-Content-Type-Options": "nosniff" } });
  }
  // データベースを控えから戻すと、中身だけが無い事がある(大きい物は控えに入れていない)
  if (!f.path) return NextResponse.json({ error: "このファイルの中身は、もう残っていません" }, { status: 404 });
  if (ask.get("view") === "zip") {
    const list = f.kind === "zip" ? listZip(f.path, f.bytes) : null;
    if (!list) return NextResponse.json({ error: "中の一覧を読めませんでした" }, { status: 400 });
    return NextResponse.json({ name: f.name, ...list }, { headers: { "Cache-Control": "private, no-store" } });
  }
  // 再生できる物だけを、その場で開く形にする。ほかは必ず保存になる(中身を、画面として動かさない)
  const play = ask.get("download") !== "1" && (f.kind === "video" || f.kind === "audio");
  const headers: Record<string, string> = {
    "Content-Type": play && f.mime ? f.mime : "application/octet-stream",
    "Content-Disposition": `${play ? "inline" : "attachment"}; filename="file"; filename*=UTF-8''${encodeName(f.name)}`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "bytes",
  };
  const range = readRange(req.headers.get("range"), f.bytes);
  if (range === "bad") return new NextResponse(null, { status: 416, headers: { "Content-Range": `bytes */${f.bytes}` } });
  const [start, end] = range ?? [0, f.bytes - 1];
  return new NextResponse(streamPart(f.path, start, end), {
    status: range ? 206 : 200,
    headers: { ...headers, "Content-Length": String(end - start + 1), ...(range ? { "Content-Range": `bytes ${start}-${end}/${f.bytes}` } : {}) },
  });
}

/** 「bytes=100-199」「bytes=100-」「bytes=-100」を読む。1つの範囲だけを扱い、ほかの書き方は全部を返す */
function readRange(raw: string | null, size: number): [number, number] | null | "bad" {
  const m = /^bytes=(\d*)-(\d*)$/.exec(raw ?? "");
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start > end ? "bad" : [start, end];
}

/** 見出しに入れる名前(RFC 5987)。encodeURIComponent が残す記号のうち、使えない物も直す */
function encodeName(name: string): string {
  return encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

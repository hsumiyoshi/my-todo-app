import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { decodeText, getFile } from "@/lib/files";
import { track } from "@/lib/security";

type Params = { params: Promise<{ id: string }> };

/** 画面でその場に出す長さ。長いログで画面が固まらないようにする(全部は「保存」で開く) */
const PREVIEW_CHARS = 100_000;

/**
 * タスクに添えたファイルの中身(#1794)。
 * - そのまま: PDF は PDF として、文字のファイルは必ずただの文字として返す(HTML や SVG を渡されても、画面として動かさない)
 * - ?view=text: 画面でその場に出す文字(JSON)
 * - ?download=1: 元のファイルを、元の名前で保存する
 */
export async function GET(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const id = (await params).id;
  const f = getFile(id);
  if (!f) return NextResponse.json({ error: "not found" }, { status: 404 });
  // 書類なので、AI の鍵で読んだ時は残す(写真と同じ。#329)
  if (actor !== "human") track("attachment", { headers: req.headers, actor, detail: `file ${id}` });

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

/** 見出しに入れる名前(RFC 5987)。encodeURIComponent が残す記号のうち、使えない物も直す */
function encodeName(name: string): string {
  return encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

import fs from "node:fs";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { humanOnly } from "@/lib/lifelog/http";
import { zipStored } from "@/lib/zip";

export const dynamic = "force-dynamic";

/** 拡張の置き場所。本番の入れ物でも public は写される(Dockerfile) */
const DIR = path.join(process.cwd(), "public", "edge-lifelog");

/**
 * 記録庫(#406)の Edge の拡張を、1つの ZIP で渡す。展開すると edge-lifelog のフォルダになり、
 * Edge の「展開して読み込み」でそのフォルダを選ぶ。人間の画面だけ
 */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const names = fs.readdirSync(DIR).filter((n) => /\.(json|js|html)$/.test(n)).sort();
  const zip = zipStored(names.map((n) => ({ name: `edge-lifelog/${n}`, data: fs.readFileSync(path.join(DIR, n)) })));
  return new NextResponse(new Uint8Array(zip), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="edge-lifelog.zip"',
      "Cache-Control": "no-store",
    },
  });
}

import { NextRequest, NextResponse } from "next/server";
import { humanOnly } from "@/lib/lifelog/http";
import { ingestKey, rotateIngestKey } from "@/lib/lifelog/store";

export const dynamic = "force-dynamic";

/** 送り手に書く鍵(#406)。人間の画面だけ。受け口の URL は画面が組み立てる */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  return NextResponse.json({ key: ingestKey() });
}

/** 鍵を作り直す(前の鍵で送られた物は断る) */
export async function POST(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  return NextResponse.json({ key: rotateIngestKey() });
}

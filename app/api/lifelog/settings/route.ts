import { NextRequest, NextResponse } from "next/server";
import { humanOnly } from "@/lib/lifelog/http";
import { ingestKey, intakeStatus, rotateIngestKey } from "@/lib/lifelog/store";

export const dynamic = "force-dynamic";

/** 送り手に書く鍵(#406)と、受け口の様子(最後に受けた送り・最後に断った送り)。人間の画面だけ。受け口の URL は画面が組み立てる */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  return NextResponse.json({ key: ingestKey(), intake: intakeStatus() });
}

/** 鍵を作り直す(前の鍵で送られた物は断る) */
export async function POST(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  return NextResponse.json({ key: rotateIngestKey() });
}

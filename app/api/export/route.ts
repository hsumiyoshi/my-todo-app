import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { track } from "@/lib/security";
import { exportAll } from "@/lib/tasks";

export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  // 全部を持ち出せる操作なので、誰がどこから書き出したかを残す(AIの鍵なら知らせる。#329)
  track("export", { headers: req.headers, actor });
  return NextResponse.json(exportAll());
}

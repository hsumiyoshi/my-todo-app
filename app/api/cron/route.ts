import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { runReminderJob } from "@/lib/reminderJob";

/** 毎時のスケジュール実行から叩かれる: 予定日の浮上 + 朝のダイジェスト通知 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const result = await runReminderJob();
  return NextResponse.json(result);
}

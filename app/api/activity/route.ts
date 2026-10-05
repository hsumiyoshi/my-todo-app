import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { activityFeed } from "@/lib/tasks";

export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const limit = Math.min(Number(req.nextUrl.searchParams.get("limit")) || 100, 200);
  return NextResponse.json({ activity: activityFeed(limit) });
}

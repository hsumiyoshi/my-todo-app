import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { countsByStatus } from "@/lib/tasks";

export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const assignee = req.nextUrl.searchParams.get("assignee_type") ?? undefined;
  return NextResponse.json({ counts: countsByStatus(assignee) });
}

import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { dependencyGraph } from "@/lib/deps";

/** 依存図。?project= で絞り、?all=1 で片付いた連なりも出す */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const params = req.nextUrl.searchParams;
  return NextResponse.json(
    dependencyGraph({ project: params.get("project") || undefined, includeDone: params.get("all") === "1" })
  );
}

import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { dependencyGraph } from "@/lib/deps";

/**
 * 依存図。?project= で絞り、?all=1 で片付いた連なりも出す。?singles=1 で、矢印の無いタスクも添える(#632)。
 * ?groups=1 で、矢印の無いタスクを計画ごとの枠にまとめて添える(#638)
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const params = req.nextUrl.searchParams;
  return NextResponse.json(
    dependencyGraph({
      project: params.get("project") || undefined,
      includeDone: params.get("all") === "1",
      singles: params.get("singles") === "1",
      groups: params.get("groups") === "1",
    })
  );
}
